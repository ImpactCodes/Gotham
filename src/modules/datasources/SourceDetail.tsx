/**
 * Detailbereich einer Quelle (Anforderung 29): Beschreibung, Zugang und Schlüssel, Lizenz und Pflichtangabe, Intervall,
 * Zeitlimit, Wiederholungen, Zwischenspeicher, Kontingent, letzter Erfolg und Fehler, Datensätze, Ebenen, Verbindungstest
 * und Fehlerprotokoll. Fremde Texte (Meldungen der Anbieter) stehen als Text da.
 */
import { useEffect, useState } from 'react';
import { ExternalLink, KeyRound, RotateCcw, UserRound, X } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtAgo, fmtDateTime, fmtNum } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { toast } from '@/core/store';
import { Badge, Button, Checkbox, confirmDialog, cx, EmptyState, ErrorState, Icon, IconButton, KeyValue, LoadingState, Meter, NumberInput, Switch, useNow } from '@/ui';
import {
  INTERVAL_MAX_SEC, resetSource, resetSourceChoice, setEnabled, setIntervalSec, setTimeoutMs, sourceLog, scrub, TIMEOUT_MAX_MS, TIMEOUT_MIN_MS, type CheckResult, type SourceView,
} from './logic';
import { errorText, useLoad } from './load';
import { AccessBadge, CHOICE_LABEL, choiceKind, choiceText, CheckButton, CheckLine, fmtInterval, HealthMark } from './present';
import { SecretDialog, SecretState, useSecrets } from './Secrets';

/** Ein- und Ausschalten mit den Regeln aus Anforderung 29: nicht nutzbar bleibt aus, kostenpflichtig nur nach Bestätigung */
export async function toggleSource(s: Pick<SourceView, 'id' | 'name' | 'access' | 'enabled' | 'secrets'>, on: boolean, t: (de: string, en: string) => string): Promise<void> {
  if (on && s.access === 'paid' && !(await confirmDialog({
    title: t(`${s.name} einschalten?`, `Switch on ${s.name}?`), confirm: t('Einschalten', 'Switch on'),
    text: t('Diese Quelle ist kostenpflichtig. Abrufe können beim Anbieter Kosten verursachen, sobald Zugangsdaten hinterlegt sind.', 'This source is paid. Requests may cause costs with the provider once credentials are stored.'),
  }))) return;
  const r = await setEnabled(s.id, on);
  if (!r.ok) return void toast('error', `${s.name}: ${t(r.reason.de, r.reason.en)}`);
  const missing = s.secrets.filter((x) => x.required && !x.present).map((x) => x.name);
  if (on && missing.length) toast('warn', t(`${s.name} ist eingeschaltet, fragt aber erst ab, wenn ${missing.join(', ')} hinterlegt ist.`, `${s.name} is on but requests nothing until ${missing.join(', ')} is stored.`));
}

/**
 * Hebt eine eigene Wahl auf: Der Schalter steht danach auf dem Standard der Quelle und folgt ihm künftig. Ändert sich dabei
 * der Zustand (z. B. eine selbst eingeschaltete Schlüsselquelle geht aus), fragt die App vorher nach.
 */
export async function resetChoice(s: Pick<SourceView, 'id' | 'name' | 'enabled' | 'defaultEnabled'>): Promise<void> {
  const std = s.defaultEnabled ? tr('an', 'on') : tr('aus', 'off');
  if (s.enabled !== s.defaultEnabled && !(await confirmDialog({
    title: tr(`${s.name} auf Standard zurücksetzen?`, `Reset ${s.name} to default?`), confirm: tr('Zurücksetzen', 'Reset'),
    text: s.defaultEnabled
      ? tr('Die Quelle wird dadurch eingeschaltet und folgt künftig dem Standard der App.', 'The source will be switched on and will follow the app default from now on.')
      : tr('Die Quelle wird dadurch ausgeschaltet und folgt künftig dem Standard der App. Ebenen und Ansichten, die sie nutzen, bekommen dann keine neuen Daten von ihr.', 'The source will be switched off and will follow the app default from now on. Layers and views using it then get no new data from it.'),
  }))) return;
  try {
    await resetSourceChoice(s.id);
    toast('ok', tr(`${s.name} folgt wieder dem Standard (${std}).`, `${s.name} follows the default again (${std}).`));
  } catch (e) {
    toast('error', `${s.name}: ${tr('Nicht zurückgesetzt', 'Not reset')}: ${errorText(e)}`);
  }
}

/** Wer den Schalter gesetzt hat, Standard der Quelle und Zurücksetzen */
function SwitchOrigin({ s }: { s: SourceView }) {
  const t = useT();
  const kind = choiceKind(s.enabledBy);
  const [busy, setBusy] = useState(false);
  if (s.access === 'unavailable') return null;
  const std = s.defaultEnabled ? t('an', 'on') : t('aus', 'off');
  return (
    <div className={cx('dsm-origin', `is-${kind}`)} data-choice={kind}>
      <p>
        <b>{kind === 'user' && <Icon icon={UserRound} size="sm" />}{t.bi(CHOICE_LABEL[kind])}</b>
        <span>{kind === 'user' ? `${s.enabled ? t('Von Hand eingeschaltet', 'Switched on by hand') : t('Von Hand ausgeschaltet', 'Switched off by hand')}${t(`; Standard wäre ${std}. Die Wahl bleibt, auch wenn sich der Standard ändert.`, `; the default would be ${std}. The choice stays even if the default changes.`)}` : choiceText(kind, std)}</span>
      </p>
      {kind === 'user' && (
        <Button
          size="sm" variant="ghost" icon={RotateCcw} loading={busy}
          tooltip={t('Die eigene Wahl aufheben: Die Quelle folgt wieder dem Standard der App.', 'Drop the own choice: the source follows the app default again.')}
          onClick={async () => { setBusy(true); try { await resetChoice(s); } finally { setBusy(false); } }}
        >{t('Auf Standard zurücksetzen', 'Reset to default')}</Button>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="dsm-sec"><h4>{title}</h4>{children}</section>;
}

function Timing({ s }: { s: SourceView }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const fail = (r: { ok: boolean; reason?: { de: string; en: string } }) => { if (!r.ok && r.reason) toast('error', t(r.reason.de, r.reason.en)); };
  const onDemand = s.interval.defaultSec === 0;
  const changed = s.interval.userSec != null || s.timeout.userMs != null;
  return (
    <Section title={t('Abruf', 'Fetching')}>
      <div className="dsm-grid">
        <label className="dsm-field">
          <span>{t('Intervall', 'Interval')}</span>
          {onDemand ? <em>{t('nur auf Anforderung', 'on demand only')}</em> : (
            <NumberInput
              aria-label={t('Intervall in Sekunden', 'Interval in seconds')} value={s.interval.userSec ?? s.interval.defaultSec} min={Math.max(1, s.interval.minSec)} max={INTERVAL_MAX_SEC} unit="s"
              onChange={(v) => void setIntervalSec(s.id, v == null || v === s.interval.defaultSec ? null : Math.round(v)).then(fail)}
            />
          )}
          <small>{t(`Standard ${fmtInterval(s.interval.defaultSec)}${s.interval.minSec ? `, mindestens ${fmtInterval(s.interval.minSec)}` : ''}; wirksam ${fmtInterval(s.interval.effectiveSec)}`, `Default ${fmtInterval(s.interval.defaultSec)}${s.interval.minSec ? `, at least ${fmtInterval(s.interval.minSec)}` : ''}; effective ${fmtInterval(s.interval.effectiveSec)}`)}</small>
        </label>
        <label className="dsm-field">
          <span>{t('Zeitlimit je Abruf', 'Timeout per request')}</span>
          <NumberInput
            aria-label={t('Zeitlimit in Sekunden', 'Timeout in seconds')} value={Math.round(s.timeout.effectiveMs / 1000)} min={TIMEOUT_MIN_MS / 1000} max={TIMEOUT_MAX_MS / 1000} unit="s"
            onChange={(v) => void setTimeoutMs(s.id, v == null || v * 1000 === s.timeout.defaultMs ? null : Math.round(v) * 1000).then(fail)}
          />
          <small>{t(`Standard ${s.timeout.defaultMs / 1000} s`, `Default ${s.timeout.defaultMs / 1000} s`)}</small>
        </label>
      </div>
      <KeyValue items={[
        { label: t('Wiederholungen', 'Retries'), value: t(`${s.retries.count}, mit wachsendem Abstand; Retry-After wird beachtet (vom Kern fest vorgegeben)`, `${s.retries.count}, with increasing delay; Retry-After is honoured (fixed by the core)`) },
        { label: t('Zwischenspeicher', 'Cache'), value: t(`Antworten mindestens ${fmtInterval(s.cache.defaultTtlSec)}; bei Ausfall dient der letzte gute Stand als „ältere Daten“`, `Responses at least ${fmtInterval(s.cache.defaultTtlSec)}; on failure the last good copy serves as “older data”`) },
        { label: t('Doppelte Abrufe', 'Duplicate requests'), value: t('Gleichzeitige gleiche Anfragen teilen sich einen Abruf; gleiche Datensätze zählen einmal', 'Simultaneous identical requests share one fetch; identical records count once') },
      ]} />
      {changed && <Button size="sm" variant="ghost" icon={RotateCcw} loading={busy} onClick={async () => { setBusy(true); try { fail(await resetSource(s.id)); } finally { setBusy(false); } }}>{t('Intervall und Zeitlimit auf Standard', 'Interval and timeout to default')}</Button>}
    </Section>
  );
}

function Quota({ s }: { s: SourceView }) {
  const t = useT();
  const r = s.rateLimit;
  return (
    <Section title={t('Abruflimit', 'Rate limit')}>
      {r.dailyQuota != null
        ? <Meter label={t('Heute', 'Today')} value={r.usedToday} max={r.dailyQuota} text={t(`${fmtNum(r.usedToday)} von ${fmtNum(r.dailyQuota)}`, `${fmtNum(r.usedToday)} of ${fmtNum(r.dailyQuota)}`)} />
        : <p className="dsm-muted">{t(`Kein bekanntes Tageskontingent. Heute ${fmtNum(r.usedToday)} Abrufe.`, `No known daily quota. ${fmtNum(r.usedToday)} requests today.`)}</p>}
      {r.resetsAt && <p className="dsm-muted">{t(`Zurückgesetzt am ${fmtDateTime(r.resetsAt)}`, `Resets at ${fmtDateTime(r.resetsAt)}`)}</p>}
      {r.pausedUntil && <p className="dsm-warn">{t(`Der Anbieter verlangt eine Pause bis ${fmtDateTime(r.pausedUntil)} (HTTP 429 / Retry-After).`, `The provider requires a pause until ${fmtDateTime(r.pausedUntil)} (HTTP 429 / Retry-After).`)}</p>}
    </Section>
  );
}

function Log({ id }: { id: string }) {
  const t = useT();
  const [problems, setProblems] = useState(true);
  const log = useLoad(() => sourceLog({ sourceId: id, problemsOnly: problems, limit: 100 }), ['sources', 'source_log']);
  useEffect(() => { log.reload(); }, [problems]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Section title={t('Fehlerprotokoll', 'Error log')}>
      <Checkbox label={t('Nur Fehler und Warnungen', 'Errors and warnings only')} checked={problems} onChange={setProblems} />
      {log.error ? <ErrorState compact detail={log.error} onRetry={log.reload} />
        : !log.data ? <LoadingState compact />
        : !log.data.length ? <p className="dsm-muted">{problems ? t('Keine Fehler protokolliert.', 'No errors logged.') : t('Noch kein Abruf protokolliert.', 'No request logged yet.')}</p>
        : (
          <ul className="dsm-log">
            {log.data.map((e) => (
              <li key={e.id} className={`lv-${e.level}`}>
                <time>{fmtDateTime(e.at)}</time>
                <span>{e.level.toUpperCase()}{e.status != null ? ` · HTTP ${e.status}` : ''}{e.durationMs != null ? ` · ${fmtNum(e.durationMs)} ms` : ''}{e.count != null ? ` · ${fmtNum(e.count)}` : ''}</span>
                {e.message && <p>{e.message}</p>}
              </li>
            ))}
          </ul>
        )}
    </Section>
  );
}

function Keys({ s }: { s: SourceView }) {
  const t = useT();
  const secrets = useSecrets();
  const [open, setOpen] = useState<string | null>(null);
  if (!s.secrets.length) return null;
  return (
    <Section title={t('Zugangsdaten', 'Credentials')}>
      <ul className="dsm-keys">
        {s.secrets.map((x) => {
          const row = secrets.data?.find((r) => r.name === x.name);
          return (
            <li key={x.name}>
              <code>{x.name}</code>
              <small>{x.required ? t('Pflicht', 'required') : t('optional', 'optional')}</small>
              {row ? <SecretState row={row} /> : <Badge>{x.present ? t('hinterlegt', 'stored') : t('nicht hinterlegt', 'not stored')}</Badge>}
              <span className="ui-spacer" />
              <Button size="sm" icon={KeyRound} onClick={() => setOpen(x.name)}>{x.present ? t('Ändern', 'Change') : t('Eintragen', 'Enter')}</Button>
            </li>
          );
        })}
      </ul>
      <p className="dsm-muted">{t(`Gesendet nur an ${[...new Set(s.secrets.flatMap((x) => x.hosts))].join(', ') || '–'}.`, `Sent only to ${[...new Set(s.secrets.flatMap((x) => x.hosts))].join(', ') || '–'}.`)}</p>
      {open && <SecretDialog name={open} onClose={() => setOpen(null)} />}
    </Section>
  );
}

export function SourceDetail({ s, onClose }: { s: SourceView | null; onClose?: () => void }) {
  const t = useT();
  const now = useNow(30_000);
  const [lastCheck, setLastCheck] = useState<CheckResult | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setLastCheck(null), [s?.id]);
  if (!s) return <div className="dsm-detail is-empty"><EmptyState title={t('Keine Quelle gewählt', 'No source selected')} detail={t('Eine Zeile anklicken oder mit den Pfeiltasten wählen.', 'Click a row or choose one with the arrow keys.')} /></div>;
  const link = (url: string | null, label: string) => url && <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => void openExternal(url)}>{label}</Button>;
  const toggle = async (on: boolean) => { setBusy(true); try { await toggleSource(s, on, t); } finally { setBusy(false); } };
  return (
    <div className="dsm-detail" aria-label={t(`Details zu ${s.name}`, `Details of ${s.name}`)}>
      <header className="dsm-detail-head">
        <div>
          <h3>{s.name}</h3>
          <p><span>{s.publisher}</span> · <code>{s.id}</code></p>
        </div>
        {onClose && <IconButton icon={X} size="sm" label={t('Auswahl aufheben', 'Clear selection')} onClick={onClose} />}
      </header>
      <div className="dsm-detail-body">
        <div className="dsm-statusline">
          <HealthMark health={s.health} />
          <AccessBadge access={s.access} />
          <Badge>{t.bi(s.categoryLabel)}</Badge>
          <span className="ui-spacer" />
          <Switch
            label={s.enabled ? t('Aktiv', 'Active') : t('Aus', 'Off')} checked={s.enabled} disabled={s.access === 'unavailable' || busy}
            onChange={(on) => void toggle(on)}
          />
        </div>
        <SwitchOrigin s={s} />
        <p className="dsm-purpose">{t.bi(s.purpose)}</p>
        {s.accessNote && (
          <p className={s.access === 'unavailable' ? 'dsm-note is-blocked' : 'dsm-note'}>
            <b>{s.access === 'unavailable' ? t('Warum nicht nutzbar', 'Why not usable') : s.access === 'key' || s.access === 'paid' ? t('Einrichtung', 'Setup') : t('Hinweis', 'Note')}</b>
            {t.bi(s.accessNote)}
          </p>
        )}

        <Keys s={s} />

        <Section title={t('Verbindungstest', 'Connection test')}>
          <CheckButton source={s} onResult={setLastCheck} />
          {lastCheck && <CheckLine result={lastCheck} />}
        </Section>

        <Section title={t('Zustand', 'State')}>
          <KeyValue items={[
            { label: t('Letzter Erfolg', 'Last success'), value: s.lastOkAt ? <>{fmtDateTime(s.lastOkAt)} <span className="ui-faint">{fmtAgo(s.lastOkAt, now)}</span></> : null, mono: true },
            { label: t('Letzter Fehler', 'Last failure'), value: s.lastErrAt ? <>{fmtDateTime(s.lastErrAt)} <span className="ui-faint">{fmtAgo(s.lastErrAt, now)}</span></> : null, mono: true },
            { label: t('Fehlerart', 'Failure kind'), value: s.lastKindLabel },
            { label: t('Meldung', 'Message'), value: scrub(s.lastError) },
            { label: t('Dauer des letzten Abrufs', 'Duration of last request'), value: s.lastDurationMs != null ? `${fmtNum(s.lastDurationMs)} ms` : null, mono: true },
            { label: t('Gespeicherte Datensätze', 'Stored records'), value: fmtNum(s.importedCount), mono: true },
          ]} />
          {s.lastStale && <p className="dsm-warn">{t('Zuletzt kamen nur ältere Daten aus dem Zwischenspeicher.', 'Last time only older data from the cache was available.')}</p>}
        </Section>

        <Timing s={s} />
        <Quota s={s} />

        <Section title={t('Lizenz und Pflichtangabe', 'Licence and attribution')}>
          <KeyValue items={[
            { label: t('Lizenz', 'Licence'), value: s.license },
            { label: t('Pflichtangabe', 'Attribution'), value: s.attribution },
          ]} />
          <div className="dsm-links">
            {link(s.homepage || null, t('Startseite', 'Homepage'))}
            {link(s.docsUrl, t('Dokumentation', 'Documentation'))}
            {link(s.termsUrl, t('Nutzungsbedingungen', 'Terms'))}
          </div>
        </Section>

        {s.layers.length > 0 && (
          <Section title={t(`Kartenebenen (${s.layers.length})`, `Map layers (${s.layers.length})`)}>
            <ul className="dsm-chips">{s.layers.map((l) => <li key={l.id}>{t.bi(l.name)}</li>)}</ul>
          </Section>
        )}

        <Log id={s.id} />
      </div>
    </div>
  );
}
