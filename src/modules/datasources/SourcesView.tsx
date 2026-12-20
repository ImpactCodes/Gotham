/**
 * DATA SOURCES (Anforderung 29): alle registrierten Quellen in einer virtualisierten Tabelle mit Suche, Spaltenfiltern
 * und Sortierung, Zugangsfilter, Sammelprüfung, Detailbereich je Quelle, die Anbieter aus Anforderung 29 und das
 * Fehlerprotokoll aller Quellen. Strg+E exportiert die Quellenliste (CSV) oder die Anbietertabelle (Markdown).
 */
import './sources.css';
import { useEffect, useMemo, useRef } from 'react';
import { Eraser, ExternalLink, ListChecks, PlugZap, Power, RotateCcw, ScrollText, Square, Table2, TriangleAlert } from 'lucide-react';
import { openExternal, registerExporter } from '@/core/actions';
import { saveText, toCsv } from '@/core/export';
import { fmtNum } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { setCustom, useCustom } from '@/core/settings';
import { toast, useUi, type MenuItem } from '@/core/store';
import { Button, confirmDialog, DataTable, ErrorState, LoadingState, Meter, Segmented, Split, Switch, Tabs, ToggleChip, type DataColumn, type DataTableHandle, type TableLayout } from '@/ui';
import { ACCESS_ORDER, clearCache, filterSources, providerTableMarkdown, scrub, sourceStats, useSourceList, type SourceView } from './logic';
import { errorText } from './load';
import { LogTable } from './LogTable';
import { ACCESS_SHORT, AccessBadge, CHOICE_LABEL, ChoiceMark, choiceKind, CheckLine, fmtInterval, HealthMark } from './present';
import { Providers } from './Providers';
import { resetChoice, SourceDetail, toggleSource } from './SourceDetail';
import { abortCheckAll, runCheckAll, useSourcesUi, type AccessFilter, type SourcesTab } from './state';

const PROBLEM = new Set(['error', 'stale', 'quota', 'paused', 'needs_key']);
const LAYOUT_KEY = 'sources.table';
const NO_LAYOUT: Partial<TableLayout> = {};
const SIZE_KEYS = { table: 'dsm/table', detail: 'dsm/detail' } as const;

function EnabledCell({ s }: { s: SourceView }) {
  const t = useT();
  if (s.access === 'unavailable') return <span className="ui-faint">–</span>;
  return (
    <span onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <Switch hideLabel label={t(`${s.name} aktiv`, `${s.name} active`)} checked={s.enabled} onChange={(on) => void toggleSource(s, on, t)} />
    </span>
  );
}

function useColumns(): DataColumn<SourceView>[] {
  const t = useT();
  return useMemo<DataColumn<SourceView>[]>(() => [
    { id: 'health', header: t('Zustand', 'State'), type: 'enum', value: (s) => t.bi(s.healthLabel), cell: (s) => <HealthMark health={s.health} />, width: 168 },
    { id: 'name', header: t('Quelle', 'Source'), value: (s) => `${s.name} ${s.id}`, cell: (s) => <span className="dsm-namecell"><b>{s.name}</b><small>{s.id}</small></span>, width: 230, hideable: false },
    { id: 'category', header: t('Kategorie', 'Category'), type: 'enum', value: (s) => t.bi(s.categoryLabel), width: 150 },
    { id: 'access', header: t('Zugang', 'Access'), type: 'enum', value: (s) => t.bi(ACCESS_SHORT[s.access]), cell: (s) => <AccessBadge access={s.access} />, width: 118 },
    { id: 'enabled', header: t('Aktiv', 'Active'), type: 'enum', value: (s) => (s.access === 'unavailable' ? t('nicht nutzbar', 'not usable') : s.enabled ? t('an', 'on') : t('aus', 'off')), cell: (s) => <EnabledCell s={s} />, width: 74, searchable: false },
    // Wer den Schalter gesetzt hat (eigene Wahl oder Standard der App); filterbar, um eigene Wahlen zu finden
    { id: 'choice', header: t('Schalter', 'Switch'), type: 'enum', value: (s) => (s.access === 'unavailable' ? '–' : t.bi(CHOICE_LABEL[choiceKind(s.enabledBy)])), cell: (s) => <ChoiceMark source={s} />, width: 116, searchable: false },
    { id: 'interval', header: t('Intervall', 'Interval'), type: 'number', value: (s) => s.interval.effectiveSec, format: (v) => fmtInterval(v), width: 96 },
    { id: 'timeout', header: t('Zeitlimit', 'Timeout'), type: 'number', value: (s) => s.timeout.effectiveMs / 1000, format: (v) => `${fmtNum(v)} s`, width: 84, hidden: true },
    { id: 'lastOk', header: t('Letzter Erfolg', 'Last success'), type: 'time', value: (s) => s.lastOkAt, width: 138 },
    { id: 'lastErr', header: t('Letzter Fehler', 'Last failure'), type: 'time', value: (s) => s.lastErrAt, width: 138 },
    { id: 'error', header: t('Fehlermeldung', 'Error message'), value: (s) => scrub(s.lastError) ?? '', width: 240 },
    { id: 'imported', header: t('Datensätze', 'Records'), type: 'number', value: (s) => s.importedCount, width: 96 },
    { id: 'today', header: t('Abrufe heute', 'Requests today'), type: 'number', value: (s) => s.rateLimit.usedToday, width: 104, hidden: true },
    { id: 'quota', header: t('Tageskontingent', 'Daily quota'), type: 'number', value: (s) => s.rateLimit.dailyQuota, width: 120, hidden: true },
    { id: 'license', header: t('Lizenz', 'Licence'), value: (s) => s.license, width: 200, hidden: true },
    { id: 'attribution', header: t('Pflichtangabe', 'Attribution'), value: (s) => s.attribution, width: 220, hidden: true },
    { id: 'publisher', header: t('Herausgeber', 'Publisher'), value: (s) => s.publisher, width: 180, hidden: true },
  ], [t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
}

function CheckBar() {
  const t = useT();
  const check = useSourcesUi((s) => s.check);
  if (!check) return null;
  const failed = check.results.filter((r) => r.state === 'failed');
  return (
    <div className="dsm-checkbar" role="status">
      {check.running ? (
        <>
          <Meter label={t('Sammelprüfung', 'Batch check')} value={check.done} max={Math.max(1, check.total)} text={t(`${fmtNum(check.done)} von ${fmtNum(check.total)}`, `${fmtNum(check.done)} of ${fmtNum(check.total)}`)} warnAt={2} critAt={2} />
          <Button size="sm" icon={Square} onClick={abortCheckAll}>{t('Abbrechen', 'Abort')}</Button>
          {check.results[0] && <span className="dsm-checkbar-last">{check.results[0].name}: {check.results[0].message}</span>}
        </>
      ) : check.summary && (
        <>
          <b>{check.aborted ? t('Sammelprüfung abgebrochen', 'Batch check aborted') : t('Sammelprüfung fertig', 'Batch check finished')}</b>
          <span className="dsm-sum is-ok">{fmtNum(check.summary.ok)} {t('in Ordnung', 'OK')}</span>
          <span className="dsm-sum">{fmtNum(check.summary.empty)} {t('ohne Treffer', 'no results')}</span>
          <span className={failed.length ? 'dsm-sum is-error' : 'dsm-sum'}>{fmtNum(check.summary.failed)} {t('fehlgeschlagen', 'failed')}</span>
          <span className="dsm-sum">{fmtNum(check.summary.skipped)} {t('übersprungen', 'skipped')}</span>
          <span className="ui-faint">{fmtNum(Math.round((check.tookMs ?? 0) / 1000))} s</span>
          <span className="ui-spacer" />
          <Button size="sm" variant="ghost" onClick={() => useSourcesUi.setState({ check: null })}>{t('Ausblenden', 'Dismiss')}</Button>
        </>
      )}
      {!check.running && failed.length > 0 && (
        <ul className="dsm-checklist">
          {failed.map((r) => (
            <li key={r.id}>
              <button type="button" className="ui-link" onClick={() => useSourcesUi.setState({ selectedId: r.id, tab: 'sources', access: 'all', problemsOnly: false })}>{r.name}</button>
              <CheckLine result={r} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SourceTable({ sources }: { sources: SourceView[] }) {
  const t = useT();
  const columns = useColumns();
  const access = useSourcesUi((s) => s.access);
  const problemsOnly = useSourcesUi((s) => s.problemsOnly);
  const selectedId = useSourcesUi((s) => s.selectedId);
  const layout = useCustom<Partial<TableLayout>>(LAYOUT_KEY, NO_LAYOUT);
  const stats = useMemo(() => sourceStats(sources), [sources]);
  const problems = useMemo(() => sources.filter((s) => PROBLEM.has(s.health)).length, [sources]);
  const data = useMemo(() => {
    const list = filterSources(sources, access === 'all' ? {} : { access: [access] });
    return problemsOnly ? list.filter((s) => PROBLEM.has(s.health)) : list;
  }, [sources, access, problemsOnly]);
  const selected = sources.find((s) => s.id === selectedId) ?? null;
  const ref = useRef<DataTableHandle<SourceView>>(null);
  // Auswahl von außen (Anbieter, Sammelprüfung, Befehl): Zeile ins Bild holen. Klicks in der Tabelle springen nicht.
  const fromTable = useRef(false);
  useEffect(() => {
    if (fromTable.current) { fromTable.current = false; return; }
    if (selectedId) requestAnimationFrame(() => ref.current?.scrollTo(selectedId));
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (id: string) => { fromTable.current = id !== useSourcesUi.getState().selectedId; useSourcesUi.setState({ selectedId: id }); };
  const tableShare = useUi((s) => s.panels.sizes[SIZE_KEYS.table]);
  const detailShare = useUi((s) => s.panels.sizes[SIZE_KEYS.detail]);

  const menu = (s: SourceView): MenuItem[] => [
    ...(s.access !== 'unavailable' ? [{ label: s.enabled ? t('Ausschalten', 'Switch off') : t('Einschalten', 'Switch on'), icon: Power, run: () => void toggleSource(s, !s.enabled, t) }] : []),
    ...(s.access !== 'unavailable' && choiceKind(s.enabledBy) === 'user' ? [{ label: t('Auf Standard zurücksetzen', 'Reset to default'), icon: RotateCcw, run: () => void resetChoice(s) }] : []),
    { label: t('Details zeigen', 'Show details'), icon: Table2, run: () => useSourcesUi.setState({ selectedId: s.id }) },
    ...(s.homepage ? [{ label: t('Startseite des Anbieters', 'Provider homepage'), icon: ExternalLink, run: () => void openExternal(s.homepage) }] : []),
    ...(s.termsUrl ? [{ label: t('Nutzungsbedingungen', 'Terms of use'), icon: ExternalLink, run: () => void openExternal(s.termsUrl!) }] : []),
  ];

  const accessOptions: { value: AccessFilter; label: string }[] = [
    { value: 'all', label: `${t('Alle', 'All')} ${fmtNum(stats.total)}` },
    ...ACCESS_ORDER.map((a) => ({ value: a as AccessFilter, label: `${t.bi(ACCESS_SHORT[a])} ${fmtNum(stats.byAccess[a])}` })),
  ];

  const table = (
    <div className="dsm-tablewrap">
      <DataTable
        data={data} columns={columns} getId={(s) => s.id} label={t('Datenquellen', 'Data sources')}
        layout={layout} onLayout={(l) => setCustom(LAYOUT_KEY, l)}
        ref={ref} onActive={(s) => pick(s.id)} onOpen={(s) => pick(s.id)}
        rowMenu={(s) => menu(s)}
        rowTone={(s) => (s.health === 'error' ? 'var(--critical)' : s.health === 'stale' || s.health === 'quota' || s.health === 'paused' ? 'var(--warn)' : s.health === 'needs_key' ? 'var(--info)' : null)}
        rowUnconfirmed={(s) => s.access === 'unavailable'}
        emptyText={problemsOnly ? t('Keine gestörte Quelle in dieser Auswahl.', 'No failing source in this selection.') : t('Keine Quelle in dieser Auswahl.', 'No source in this selection.')}
        toolbar={<>
          <Segmented<AccessFilter> size="sm" label={t('Zugang', 'Access')} value={access} onChange={(v) => useSourcesUi.setState({ access: v })} options={accessOptions} />
          <ToggleChip label={t(`Nur gestörte (${problems})`, `Failing only (${problems})`)} pressed={problemsOnly} onChange={(on) => useSourcesUi.setState({ problemsOnly: on })} />
        </>}
      />
    </div>
  );
  return (
    <Split
      direction="row" className="dsm-split"
      items={[
        { id: SIZE_KEYS.table, min: 520, share: 2.1, node: table },
        { id: SIZE_KEYS.detail, min: 340, share: 1, node: <SourceDetail s={selected} onClose={selected ? () => useSourcesUi.setState({ selectedId: null }) : undefined} /> },
      ]}
      sizes={tableShare && detailShare ? { [SIZE_KEYS.table]: tableShare, [SIZE_KEYS.detail]: detailShare } : undefined}
      onSizes={(next) => useUi.getState().setPanels({ sizes: { ...useUi.getState().panels.sizes, ...next } })}
    />
  );
}

async function exportList(sources: SourceView[]): Promise<void> {
  const rows = sources.map((s) => ({
    id: s.id, name: s.name, publisher: s.publisher, category: tr(s.categoryLabel.de, s.categoryLabel.en), access: tr(ACCESS_SHORT[s.access].de, ACCESS_SHORT[s.access].en),
    enabled: s.enabled ? 1 : 0, enabled_by: s.access === 'unavailable' ? '' : choiceKind(s.enabledBy), default_enabled: s.defaultEnabled ? 1 : 0, health: tr(s.healthLabel.de, s.healthLabel.en), interval_sec: s.interval.effectiveSec, timeout_s: s.timeout.effectiveMs / 1000,
    last_ok: s.lastOkAt ? new Date(s.lastOkAt).toISOString() : '', last_error_at: s.lastErrAt ? new Date(s.lastErrAt).toISOString() : '', last_error: scrub(s.lastError) ?? '',
    records: s.importedCount, requests_today: s.rateLimit.usedToday, daily_quota: s.rateLimit.dailyQuota ?? '', license: s.license, attribution: s.attribution, homepage: s.homepage,
    access_note: s.accessNote ? tr(s.accessNote.de, s.accessNote.en) : '',
  }));
  await saveText(`datenquellen-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows, { delimiter: ';' }));
}

export default function SourcesView() {
  const t = useT();
  const { status, sources, error, reload } = useSourceList();
  const tab = useSourcesUi((s) => s.tab);
  const check = useSourcesUi((s) => s.check);
  const stats = useMemo(() => sourceStats(sources), [sources]);

  useEffect(() => registerExporter('sources', {
    formats: [{ id: 'csv', de: 'Quellenliste (CSV)', en: 'Source list (CSV)' }, { id: 'md', de: 'Anbieter aus Anforderung 29 (Markdown)', en: 'Providers of requirement 29 (Markdown)' }],
    run: async (id) => { if (id === 'csv') await exportList(sources); else await saveText(`anbieter-${new Date().toISOString().slice(0, 10)}.md`, providerTableMarkdown()); },
  }), [sources]);

  const clear = async () => {
    if (!(await confirmDialog({ title: t('Zwischenspeicher leeren?', 'Clear cache?'), text: t('Gespeicherte Antworten aller Anbieter werden gelöscht. Die nächsten Abrufe gehen wieder an die Anbieter und zählen gegen deren Kontingente.', 'Stored responses of all providers are deleted. The next requests go to the providers again and count against their quotas.'), confirm: t('Leeren', 'Clear') }))) return;
    try { const r = await clearCache(); toast('ok', t(`${fmtNum(r.removed)} gespeicherte Antworten entfernt.`, `${fmtNum(r.removed)} stored responses removed.`)); } catch (e) { toast('error', `${t('Nicht geleert', 'Not cleared')}: ${errorText(e)}`); }
  };

  const problems = stats.byHealth.error + stats.byHealth.stale + stats.byHealth.quota + stats.byHealth.paused;
  return (
    <div className="dsm-view">
      <header className="dsm-head">
        <h2><PlugZap aria-hidden /> {t('Datenquellen', 'Data sources')}</h2>
        {status === 'ok' && (
          <dl className="dsm-headstats" aria-label={t('Quellen in Zahlen', 'Sources in numbers')}>
            <div><dt>{t('Registriert', 'Registered')}</dt><dd>{fmtNum(stats.total)}</dd></div>
            <div className="is-ok"><dt>{t('Aktiv', 'Active')}</dt><dd>{fmtNum(stats.enabled)}</dd></div>
            <div><dt>{t('In Ordnung', 'OK')}</dt><dd>{fmtNum(stats.byHealth.ok)}</dd></div>
            <div className={problems ? 'is-critical' : undefined}><dt>{t('Gestört', 'Failing')}</dt><dd>{fmtNum(problems)}</dd></div>
            <div className={stats.byHealth.needs_key ? 'is-info' : undefined}><dt>{t('Schlüssel fehlt', 'Key missing')}</dt><dd>{fmtNum(stats.byHealth.needs_key)}</dd></div>
            <div><dt>{t('Datensätze', 'Records')}</dt><dd>{fmtNum(stats.imported)}</dd></div>
          </dl>
        )}
        <span className="ui-spacer" />
        <Button size="sm" icon={ListChecks} loading={!!check?.running} onClick={() => void runCheckAll('enabled')} tooltip={t('Ruft jede aktive Quelle mit wenig Daten ab, höchstens vier gleichzeitig. Quellen ohne Schlüssel und nicht nutzbare Quellen werden übersprungen.', 'Requests every active source with little data, at most four at a time. Sources without a key and unusable sources are skipped.')}>
          {t('Alle aktiven prüfen', 'Check all active')}
        </Button>
        <Button size="sm" icon={Eraser} onClick={() => void clear()}>{t('Zwischenspeicher leeren', 'Clear cache')}</Button>
      </header>
      <Tabs
        label={t('Bereiche des Quellenmanagers', 'Source manager sections')} value={tab} onChange={(v) => useSourcesUi.setState({ tab: v as SourcesTab })} panelId="dsm-tab"
        items={[
          { id: 'sources', label: t('Quellen', 'Sources'), icon: Table2, count: stats.total },
          { id: 'providers', label: t('Anbieter (Anforderung 29)', 'Providers (requirement 29)'), icon: TriangleAlert },
          { id: 'log', label: t('Fehlerprotokoll', 'Error log'), icon: ScrollText },
        ]}
      />
      <CheckBar />
      <div className="dsm-body" role="tabpanel" id={`dsm-tab-${tab}`}>
        {status === 'error' ? <ErrorState title={t('Quellen nicht lesbar', 'Sources not readable')} detail={error?.message} onRetry={reload} />
          : status === 'loading' ? <LoadingState title={t('Quellen werden gelesen', 'Reading sources')} />
          : tab === 'providers' ? <Providers />
          : tab === 'log' ? <LogTable />
          : <SourceTable sources={sources} />}
      </div>
    </div>
  );
}
