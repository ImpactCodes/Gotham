/**
 * Diagnostics: Systemangaben, Startschritte, Zustand der Quellen, Protokoll des Kerns und ein Diagnosebericht als Text.
 * Der Bericht enthält keine Schlüssel und keine Endziffern; Meldungen laufen durch `scrub` der Quellenverwaltung.
 */
import { useMemo, useState } from 'react';
import { ClipboardCopy, FileDown, PlugZap, RefreshCw } from 'lucide-react';
import { fmtDateTime, fmtNum } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { saveText } from '@/core/export';
import { openView, toast } from '@/core/store';
import { Button, ErrorState, KeyValue, LoadingState, Segmented } from '@/ui';
import { useBoot } from '@/shell/boot';
import { scrub, sourceStats, useSourceList, HEALTH_LABEL, type SourceView } from '@/modules/datasources/logic';
import { HealthMark } from '@/modules/datasources/present';
import { coreLogs, systemInfo, useLoad } from '../data';
import { Group, Stats } from '../parts';
import type { SystemInfo } from '@/core/contracts';

type Level = 'all' | 'warn' | 'error';
type LogRow = { at: number; level: string; scope: string; message: string };

const PROBLEMS = new Set(['error', 'stale', 'quota', 'paused']);
const STEP_STATUS: Record<string, [string, string]> = {
  pending: ['ausstehend', 'pending'], running: ['läuft', 'running'], done: ['fertig', 'done'], warn: ['mit Hinweis', 'with notice'], failed: ['fehlgeschlagen', 'failed'], skipped: ['übersprungen', 'skipped'],
};

function reportText(info: SystemInfo | null, sources: SourceView[], logs: LogRow[]): string {
  const s = sourceStats(sources);
  const lines = [
    `Palantir GOTHAM – ${tr('Diagnosebericht', 'Diagnostic report')} ${new Date().toISOString()}`,
    '',
    `${tr('Version', 'Version')}: ${info?.appVersion ?? '–'} · ${info?.runtime ?? '–'} · ${tr('Schema', 'schema')} ${info?.schemaVersion ?? '–'}`,
    `${tr('System', 'System')}: ${info?.os ?? '–'} · ${info?.cpuCount ?? '–'} ${tr('Kerne', 'cores')} · RAM ${info?.memUsedMb ?? '–'}/${info?.memTotalMb ?? '–'} MB · ${tr('Kern', 'core')} ${info?.processMemMb ?? '–'} MB`,
    `${tr('Datenbank', 'Database')}: ${info ? Math.round(info.dbSizeBytes / 1048576) : '–'} MB · ${tr('verschlüsselt', 'encrypted')}: ${info?.encryptedAtRest ? tr('ja', 'yes') : tr('nein', 'no')}`,
    `${tr('Registriert', 'Registered')}: ${registry.views.size} ${tr('Ansichten', 'views')}, ${registry.panels.size} Panels, ${registry.layers.size} ${tr('Ebenen', 'layers')}, ${registry.sources.size} ${tr('Quellen', 'sources')}`,
    ...(registry.problems.length ? ['', tr('Registrierungsprobleme:', 'Registration problems:'), ...registry.problems.map((p) => `- ${p}`)] : []),
    '',
    `${tr('Quellen', 'Sources')}: ${s.total} · ${tr('aktiv', 'active')} ${s.enabled} · ${tr('frei', 'free')} ${s.byAccess.free} · ${tr('Schlüssel', 'key')} ${s.byAccess.key} · ${tr('nicht nutzbar', 'not usable')} ${s.byAccess.unavailable}`,
    ...(Object.keys(HEALTH_LABEL) as (keyof typeof HEALTH_LABEL)[]).map((h) => `  ${tr(HEALTH_LABEL[h].de, HEALTH_LABEL[h].en)}: ${s.byHealth[h]}`),
    '',
    tr('Gestörte Quellen:', 'Failing sources:'),
    ...sources.filter((v) => PROBLEMS.has(v.health)).map((v) => `- ${v.id}: ${tr(v.healthLabel.de, v.healthLabel.en)}${v.lastErrAt ? ` (${new Date(v.lastErrAt).toISOString()})` : ''}${v.lastError ? ` – ${scrub(v.lastError)}` : ''}`),
    '',
    tr('Protokoll des Kerns (neueste zuerst):', 'Core log (newest first):'),
    ...logs.slice(0, 200).map((l) => `${new Date(l.at).toISOString()} ${l.level.toUpperCase().padEnd(5)} ${l.scope}: ${scrub(l.message)}`),
  ];
  return lines.join('\n');
}

function BootSteps() {
  const t = useT();
  const steps = useBoot((s) => s.steps);
  if (!steps.length) return <p className="set-pad set-note">{t('Kein Startprotokoll in diesem Fenster.', 'No startup log in this window.')}</p>;
  return (
    <table className="set-table">
      <thead><tr><th>{t('Schritt', 'Step')}</th><th>{t('Ergebnis', 'Result')}</th><th className="is-num">{t('Dauer', 'Duration')}</th></tr></thead>
      <tbody>
        {steps.map((s) => (
          <tr key={s.id}>
            <td>{s.label}</td>
            <td className={s.status === 'failed' ? undefined : 'is-dim'}>{t(...STEP_STATUS[s.status])}{s.error ? `: ${s.error}` : s.detail ? `: ${t.bi(s.detail)}` : ''}</td>
            <td className="is-num">{s.ms == null ? '–' : `${fmtNum(s.ms)} ms`}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SourceStates({ sources }: { sources: SourceView[] }) {
  const t = useT();
  const s = sourceStats(sources);
  const failing = sources.filter((v) => PROBLEMS.has(v.health)).sort((a, b) => (b.lastErrAt ?? 0) - (a.lastErrAt ?? 0));
  return (
    <>
      <Stats label={t('Zustand der Quellen', 'Source states')} items={[
        { label: t('In Ordnung', 'OK'), value: fmtNum(s.byHealth.ok), tone: 'ok' },
        { label: t('Noch nicht abgerufen', 'Not fetched yet'), value: fmtNum(s.byHealth.idle), tone: 'muted' },
        { label: t('Fehlgeschlagen', 'Failed'), value: fmtNum(s.byHealth.error), tone: s.byHealth.error ? 'critical' : undefined },
        { label: t('Ältere Daten', 'Older data'), value: fmtNum(s.byHealth.stale), tone: s.byHealth.stale ? 'warn' : undefined },
        { label: t('Kontingent, Pause', 'Quota, pause'), value: fmtNum(s.byHealth.quota + s.byHealth.paused), tone: s.byHealth.quota + s.byHealth.paused ? 'warn' : undefined },
        { label: t('Schlüssel fehlt', 'Key missing'), value: fmtNum(s.byHealth.needs_key) },
        { label: t('Ausgeschaltet', 'Switched off'), value: fmtNum(s.byHealth.disabled), tone: 'muted' },
        { label: t('Nicht nutzbar', 'Not usable'), value: fmtNum(s.byHealth.unavailable), tone: 'muted' },
      ]} />
      {failing.length > 0 && (
        <div className="set-scroll">
          <table className="set-table">
            <thead><tr><th>{t('Quelle', 'Source')}</th><th>{t('Zustand', 'State')}</th><th>{t('Letzter Fehler', 'Last error')}</th></tr></thead>
            <tbody>
              {failing.map((v) => (
                <tr key={v.id}>
                  <td>{v.name}<br /><span className="is-dim is-mono">{v.id}</span></td>
                  <td><HealthMark health={v.health} /></td>
                  <td><span className="is-mono is-dim">{fmtDateTime(v.lastErrAt)}</span><br />{scrub(v.lastError) ?? '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export default function DiagnosticsSection() {
  const t = useT();
  const info = useLoad(systemInfo);
  const logs = useLoad(() => coreLogs(500));
  const { sources, status, error, reload } = useSourceList();
  const [level, setLevel] = useState<Level>('all');
  const shown = useMemo(() => (logs.data ?? []).filter((l) => level === 'all' || (level === 'error' ? l.level === 'error' : l.level === 'error' || l.level === 'warn')), [logs.data, level]);
  const text = () => reportText(info.data, sources, logs.data ?? []);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text()); toast('ok', t('Diagnosebericht kopiert.', 'Diagnostic report copied.')); } catch { toast('error', t('Kopieren nicht möglich.', 'Copy failed.')); }
  };
  const d = info.data;
  return (
    <>
      <Group title={t('System', 'System')} actions={<>
        <Button size="sm" icon={ClipboardCopy} onClick={() => void copy()}>{t('Bericht kopieren', 'Copy report')}</Button>
        <Button size="sm" icon={FileDown} onClick={() => void saveText(`gotham-diagnose-${new Date().toISOString().slice(0, 10)}.txt`, text())}>{t('Bericht speichern', 'Save report')}</Button>
      </>}>
        <div className="set-pad">
          {info.error ? <ErrorState compact title={t('Systemangaben nicht lesbar', 'System details not readable')} detail={info.error} onRetry={info.reload} />
            : !d ? <LoadingState compact />
            : (
              <KeyValue items={[
                { label: t('Version', 'Version'), value: `${d.appVersion} · ${d.runtime === 'tauri' ? 'Desktop-App' : t('Entwicklungsbrücke', 'development bridge')}`, mono: true },
                { label: t('Betriebssystem', 'Operating system'), value: `${d.os} · ${d.cpuCount} ${t('Kerne', 'cores')}`, mono: true },
                { label: t('Arbeitsspeicher', 'Memory'), value: `${fmtNum(d.memUsedMb)} / ${fmtNum(d.memTotalMb)} MB · ${t('Kern', 'core')} ${fmtNum(d.processMemMb)} MB`, mono: true },
                { label: t('Kern gestartet', 'Core started'), value: fmtDateTime(d.startedAt), mono: true },
                { label: t('Registriert', 'Registered'), value: t(`${registry.views.size} Ansichten, ${registry.panels.size} Panels, ${registry.windows.size} Fensterarten, ${registry.layers.size} Ebenen, ${registry.sources.size} Quellen, ${registry.commands.size} Befehle`, `${registry.views.size} views, ${registry.panels.size} panels, ${registry.windows.size} window kinds, ${registry.layers.size} layers, ${registry.sources.size} sources, ${registry.commands.size} commands`) },
                { label: t('Registrierungsprobleme', 'Registration problems'), value: registry.problems.length ? registry.problems.join(' · ') : t('keine', 'none') },
              ]} />
            )}
        </div>
      </Group>

      <Group title={t('Start dieses Fensters', 'Start of this window')}><BootSteps /></Group>

      <Group title={t('Quellen', 'Sources')} actions={<Button size="sm" icon={PlugZap} onClick={() => openView('sources')}>{t('Quellenmanager', 'Source manager')}</Button>}>
        {status === 'error' ? <div className="set-pad"><ErrorState compact detail={error?.message} onRetry={reload} /></div>
          : status === 'loading' ? <div className="set-pad"><LoadingState compact /></div>
          : <SourceStates sources={sources} />}
      </Group>

      <Group title={t('Protokoll des Kerns', 'Core log')} actions={<>
        <Segmented<Level> size="sm" label={t('Stufe', 'Level')} value={level} onChange={setLevel} options={[{ value: 'all', label: t('Alle', 'All') }, { value: 'warn', label: t('Warnungen', 'Warnings') }, { value: 'error', label: t('Fehler', 'Errors') }]} />
        <Button size="sm" icon={RefreshCw} loading={logs.loading} onClick={logs.reload}>{t('Neu laden', 'Reload')}</Button>
      </>}>
        {logs.error ? <div className="set-pad"><ErrorState compact detail={logs.error} onRetry={logs.reload} /></div>
          : !logs.data ? <div className="set-pad"><LoadingState compact /></div>
          : !shown.length ? <p className="set-pad set-note">{level === 'all' ? t('Das Protokoll ist leer.', 'The log is empty.') : t('Keine Einträge dieser Stufe.', 'No entries of this level.')}</p>
          : (
            <ul className="set-log" aria-label={t('Protokolleinträge, neueste zuerst', 'Log entries, newest first')}>
              {shown.map((l, i) => (
                <li key={`${l.at}-${i}`}>
                  <time dateTime={new Date(l.at).toISOString()}>{fmtDateTime(l.at)}</time>
                  <span className={`lv-${l.level}`}>{l.level.toUpperCase()}</span>
                  <span className="ui-truncate">{l.scope}</span>
                  <span>{scrub(l.message)}</span>
                </li>
              ))}
            </ul>
          )}
      </Group>
    </>
  );
}
