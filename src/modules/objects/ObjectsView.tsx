/**
 * OBJECT EXPLORER (Anforderung 19 und 22): Tabelle aller Objekte mit Spaltenauswahl, Mehrfachfiltern und Sortierung,
 * daneben die Akte des gewählten Objekts; dazu Dublettenvorschläge und die Liste der Verschmelzungen. Gefiltert,
 * sortiert und gezählt wird im Kern, geladen wird seitenweise.
 */
import './objects.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Columns3, Download, FilterX, FolderPlus, GitCompareArrows, MapPin, Merge, Plus, RefreshCw, RotateCcw, Sparkles, Split as SplitIcon, Trash2, TriangleAlert, Waypoints } from 'lucide-react';
import { registerExporter } from '@/core/actions';
import { bus } from '@/core/bus';
import { fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { onAction } from '@/core/shortcuts';
import { toastError, useUi } from '@/core/store';
import {
  Badge, Button, cx, DataTable, EmptyState, ErrorState, Icon, LoadingState, MenuButton, MultiSelect, OptionList, Popover, SearchField, Select, Split, Tabs, TextInput, type DataColumn, type Option, type TableLayout,
} from '@/ui';
import {
  BASE_COLUMNS, findDuplicates, listMerges, MAX_COMPARE, OBJECT_TYPES, PROPERTY_LABELS, propertyColumn, queryObjects, typeCounts,
  type DuplicatePair, type ObjectColumn, type ObjectFilter, type ObjectTableRow,
} from './logic';
import { compareObjects, deleteObjectsAsk, doUnmerge, exportObjects, objectMenu, objectsInGraph, objectsOnMap, objectsToCase } from './actions';
import { ObjectDialogs } from './dialogs';
import { ObjectFile } from './ObjectFile';
import { ObjectLine, openObject, originLabel } from './parts';
import { activeFilters, clearSelection, DEFAULT_SORT, NO_FILTER, setObjectFilter, showObjectDialog, useObjectsUi, type ObjectsTab } from './state';

const PAGE = 200;
/** Standardspalten. Die Spalte „Unterscheidung“ nennt Typ, Land und Kennungen; die LEI steht deshalb nicht noch einmal daneben. */
const DEFAULT_COLUMNS = ['name', 'type', 'country', 'distinction', 'origin', 'updated_at'];
const DATA_TABLES = new Set(['entities', 'entity_properties', '*']);

/* ── Tabelle laden ────────────────────────────────────────────────────── */
interface TableState { rows: ObjectTableRow[]; total: number | null; hasMore: boolean; status: 'loading' | 'ok' | 'error'; error: string | null }

function useObjectTable(filter: ObjectFilter, sort: { column: string; desc: boolean }, propertyKeys: string[]) {
  const [state, setState] = useState<TableState>({ rows: [], total: null, hasMore: false, status: 'loading', error: null });
  const run = useRef(0);
  const loaded = useRef(0);
  const key = JSON.stringify([filter, sort, propertyKeys]);
  const load = useCallback(async (mode: 'reset' | 'more' | 'refresh') => {
    const id = ++run.current;
    const [f, s, keys] = JSON.parse(key) as [ObjectFilter, { column: string; desc: boolean }, string[]];
    if (mode === 'reset') setState((old) => ({ ...old, status: 'loading', error: null }));
    try {
      // Nachladen nach einer Änderung holt so viele Zeilen wie schon geladen waren, damit die Liste nicht springt
      const page = mode === 'more' ? Math.floor(loaded.current / PAGE) : 0;
      const pageSize = mode === 'refresh' ? Math.min(1000, Math.max(PAGE, loaded.current)) : PAGE;
      const r = await queryObjects({ filter: f, sort: [s], page, pageSize, propertyKeys: keys, count: mode !== 'more' });
      if (id !== run.current) return;
      setState((old) => {
        const rows = mode === 'more' ? [...old.rows, ...r.rows.filter((x) => !old.rows.some((o) => o.id === x.id))] : r.rows;
        loaded.current = mode === 'more' ? (page + 1) * PAGE : rows.length;
        return { rows, total: mode === 'more' ? old.total : r.total, hasMore: r.hasMore, status: 'ok', error: null };
      });
    } catch (e) {
      if (id === run.current) setState((old) => ({ ...old, status: 'error', error: e instanceof Error ? e.message : String(e) }));
    }
  }, [key]);
  useEffect(() => {
    loaded.current = 0;
    void load('reset');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = bus.on('data:changed', (p) => { if (DATA_TABLES.has(p.table)) timer ??= setTimeout(() => { timer = undefined; void load('refresh'); }, 150); });
    return () => { off(); clearTimeout(timer); };
  }, [load]);
  return { ...state, more: () => void load('more'), reload: () => void load('reset') };
}

/* ── Filterleiste ─────────────────────────────────────────────────────── */
type Tri = 'any' | 'yes' | 'no';
const triOf = (v: boolean | undefined): Tri => (v === undefined ? 'any' : v ? 'yes' : 'no');
const boolOf = (v: Tri): boolean | undefined => (v === 'any' ? undefined : v === 'yes');

function Filters() {
  const t = useT();
  const filter = useObjectsUi((s) => s.filter);
  const focusTick = useObjectsUi((s) => s.focusTick);
  const field = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(filter.nameContains ?? '');
  const [countries, setCountries] = useState((filter.countries ?? []).join(', '));
  const [alias, setAlias] = useState(filter.aliasContains ?? '');
  const [counts, setCounts] = useState<Record<string, number>>({});
  useEffect(() => { if (focusTick) { field.current?.focus(); field.current?.select(); } }, [focusTick]);
  useEffect(() => { setName(filter.nameContains ?? ''); setCountries((filter.countries ?? []).join(', ')); setAlias(filter.aliasContains ?? ''); }, [filter.nameContains, filter.countries, filter.aliasContains]);
  // Tippen wartet kurz, Auswahlfelder wirken sofort
  useEffect(() => {
    const id = setTimeout(() => { if ((filter.nameContains ?? '') !== name.trim()) setObjectFilter({ nameContains: name.trim() || undefined }); }, 260);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);
  useEffect(() => {
    let alive = true;
    const load = () => typeCounts().then((list) => { if (alive) setCounts(Object.fromEntries(list.map((c) => [c.type, c.count]))); }, () => undefined);
    void load();
    const off = bus.on('data:changed', (p) => { if (p.table === 'entities' || p.table === '*') void load(); });
    return () => { alive = false; off(); };
  }, []);
  const commitText = () => {
    const list = countries.split(/[,\s]+/).map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c));
    setObjectFilter({ countries: list.length ? list : undefined, aliasContains: alias.trim() || undefined });
  };
  const onEnter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') commitText(); };

  const types = useMemo<Option[]>(() => Object.entries(OBJECT_TYPES).map(([value, label]) => ({ value, label: t.bi(label), count: counts[value] ?? 0 })), [t.locale, counts]); // eslint-disable-line react-hooks/exhaustive-deps
  const origins: Option[] = ['manual', 'import', 'source', 'ai'].map((value) => ({ value, label: originLabel(value, t) }));
  const ids: Option[] = [
    { value: 'wikidata', label: t('mit Wikidata-ID', 'with Wikidata id') }, { value: 'lei', label: t('mit LEI', 'with LEI') },
    { value: '!wikidata', label: t('ohne Wikidata-ID', 'without Wikidata id') }, { value: '!lei', label: t('ohne LEI', 'without LEI') },
  ];
  const tri = (yes: string, no: string, any: string): Option<Tri>[] => [{ value: 'any', label: any }, { value: 'yes', label: yes }, { value: 'no', label: no }];
  const active = activeFilters(filter);

  return (
    <div className="ob-filters" role="group" aria-label={t('Objekte filtern', 'Filter objects')}>
      <SearchField inputRef={field} value={name} onChange={setName} label={t('Bezeichnung enthält', 'Name contains')} placeholder={t('Bezeichnung enthält …', 'Name contains …')} shortcut="Ctrl+F" />
      <MultiSelect size="sm" label={t('Kategorie', 'Category')} placeholder={t('Alle Kategorien', 'All categories')} options={types} value={filter.types ?? []} onChange={(v) => setObjectFilter({ types: v.length ? v : undefined })} />
      <label className="ob-filter"><span>{t('Land', 'Country')}</span><TextInput className="ob-in-country" mono value={countries} onChange={(v) => setCountries(v.toUpperCase())} onBlur={commitText} onKeyDown={onEnter} placeholder="DE, FR" /></label>
      <MultiSelect size="sm" label={t('Herkunft', 'Origin')} placeholder={t('Jede Herkunft', 'Any origin')} options={origins} value={filter.origins ?? []} onChange={(v) => setObjectFilter({ origins: v.length ? v : undefined })} />
      <MultiSelect size="sm" label={t('Kennungen', 'Identifiers')} placeholder={t('Kennungen egal', 'Any identifiers')} options={ids} value={filter.hasExternalId ?? []} onChange={(v) => setObjectFilter({ hasExternalId: v.length ? v : undefined })} />
      <Select size="sm" label={t('Koordinaten', 'Coordinates')} options={tri(t('mit Koordinaten', 'with coordinates'), t('ohne Koordinaten', 'without coordinates'), t('Koordinaten egal', 'Any coordinates'))} value={triOf(filter.located)} onChange={(v) => setObjectFilter({ located: boolOf(v) })} />
      <Select size="sm" label={t('KI-Zusammenfassung', 'AI summary')} options={tri(t('mit KI-Zusammenfassung', 'with AI summary'), t('ohne KI-Zusammenfassung', 'without AI summary'), t('KI-Text egal', 'Any AI text'))} value={triOf(filter.hasAiSummary)} onChange={(v) => setObjectFilter({ hasAiSummary: boolOf(v) })} />
      <label className="ob-filter"><span>{t('Alias', 'Alias')}</span><TextInput className="ob-in-alias" value={alias} onChange={setAlias} onBlur={commitText} onKeyDown={onEnter} placeholder={t('enthält …', 'contains …')} /></label>
      {active > 0 && <Button size="sm" variant="ghost" icon={FilterX} onClick={() => useObjectsUi.setState({ filter: NO_FILTER })}>{t(`${active} Filter zurücksetzen`, `Reset ${active} filters`)}</Button>}
    </div>
  );
}

/* ── Spaltenauswahl ───────────────────────────────────────────────────── */
function ColumnPicker({ columns, onColumns }: { columns: string[]; onColumns: (ids: string[]) => void }) {
  const t = useT();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const columnOptions = useMemo<Option[]>(() => [
    ...BASE_COLUMNS.map((c) => ({ value: c.id, label: t.bi(c.label), group: t('Stammdaten', 'Master data'), disabled: c.id === 'name' })),
    ...Object.keys(PROPERTY_LABELS).map((k) => ({ value: `prop:${k}`, label: t.bi(PROPERTY_LABELS[k]), group: t('Eigenschaften (geltende Werte)', 'Properties (current values)') })),
  ], [t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (id: string) => onColumns(columns.includes(id) ? columns.filter((c) => c !== id) : [...columns, id]);
  return (
    <>
      <Button ref={anchor} size="sm" icon={Columns3} caret aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{t('Spalten', 'Columns')}</Button>
      {open && (
        <Popover anchor={() => anchor.current} placement="bottom-end" label={t('Spalten auswählen', 'Choose columns')} onClose={() => setOpen(false)}>
          <div className="ob-column-pick">
            <OptionList multiple searchable label={t('Sichtbare Spalten', 'Visible columns')} options={columnOptions} selected={new Set(columns)} onPick={pick} />
            <footer><Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => onColumns(DEFAULT_COLUMNS)}>{t('Standard', 'Default')}</Button></footer>
          </div>
        </Popover>
      )}
    </>
  );
}

/* ── Tabelle ──────────────────────────────────────────────────────────── */
function ObjectTable() {
  const t = useT();
  const filter = useObjectsUi((s) => s.filter);
  const sort = useObjectsUi((s) => s.sort);
  const stored = useObjectsUi((s) => s.columns);
  const selected = useObjectsUi((s) => s.selected);
  const epoch = useObjectsUi((s) => s.selectionEpoch);
  const activeId = useObjectsUi((s) => s.activeId);
  const sizes = useUi((s) => s.panels.sizes);
  const columnIds = stored ?? DEFAULT_COLUMNS;
  const propertyKeys = useMemo(() => columnIds.filter((c) => c.startsWith('prop:')).map((c) => c.slice(5)), [columnIds]);
  const table = useObjectTable(filter, sort, propertyKeys);
  const chosen = useMemo(() => table.rows.filter((r) => selected.includes(r.id)), [table.rows, selected]);
  const defs = useMemo<ObjectColumn[]>(() => columnIds.map((id) => BASE_COLUMNS.find((c) => c.id === id) ?? (id.startsWith('prop:') ? propertyColumn(id.slice(5)) : null)).filter((c): c is ObjectColumn => !!c), [columnIds]);

  useEffect(() => registerExporter('objects', { formats: [{ id: 'csv', de: 'Geladene Objekte als CSV', en: 'Loaded objects as CSV' }], run: () => exportObjects(table.rows, defs, table.total) }), [table.rows, table.total, defs]);

  const columns = useMemo<DataColumn<ObjectTableRow>[]>(() => defs.map((c): DataColumn<ObjectTableRow> => {
    const base = { id: c.id, header: t.bi(c.label), sortable: c.sortable, filterable: false };
    if (c.id === 'name') return { ...base, grow: true, minWidth: 200, hideable: false, value: (r) => r.name, cell: (r) => <span className="ob-cell-name"><strong>{r.name}</strong>{r.hasAiSummary && <Icon icon={Sparkles} size="sm" className="ob-ai-icon" />}</span> };
    if (c.id === 'type') return { ...base, width: 132, value: (r) => r.type, format: (v: string) => (OBJECT_TYPES[v] ? t.bi(OBJECT_TYPES[v]) : v) };
    if (c.id === 'country') return { ...base, width: 64, mono: true, value: (r) => r.country };
    if (c.id === 'distinction') return { ...base, width: 310, value: (r) => r.distinction.join(' · '), cell: (r) => <span title={r.distinction.join(' · ')}>{r.distinction.join(' · ')}</span> };
    if (c.id === 'aliases') return { ...base, width: 200, value: (r) => r.aliases.join(' · ') };
    if (c.id === 'description') return { ...base, width: 260, value: (r) => r.description };
    if (c.id === 'origin') return { ...base, width: 112, value: (r) => r.origin, format: (v: string) => originLabel(v, t) };
    if (c.id === 'updated_at') return { ...base, type: 'time', width: 134, value: (r) => r.updatedAt };
    if (c.id === 'created_at') return { ...base, type: 'time', width: 134, value: (r) => r.createdAt };
    if (c.id === 'id') return { ...base, width: 280, mono: true, value: (r) => r.id };
    if (c.id.startsWith('ext:')) return { ...base, width: c.id === 'ext:lei' ? 190 : 110, mono: true, value: (r) => r.externalIds.filter((x) => x.register === c.id.slice(4)).map((x) => x.value).join(', ') || null };
    return { ...base, width: 180, value: (r) => (r.properties[c.id.slice(5)] ?? []).join(' | ') || null };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [defs, t.locale]);

  const onLayout = (l: TableLayout) => {
    const first = l.sorting[0];
    const next = first ? { column: first.id, desc: first.desc } : DEFAULT_SORT;
    if (next.column !== sort.column || next.desc !== sort.desc) useObjectsUi.setState({ sort: next });
  };
  const withoutId = (filter.hasExternalId ?? []).some((x) => x.startsWith('!'));
  const narrowed = activeFilters(filter) > 0;
  const n = chosen.length;

  const tableNode = (
    <div className="ob-table-pane">
      <div className="ob-actions" role="toolbar" aria-label={t('Aktionen', 'Actions')}>
        <Button size="sm" variant="primary" icon={Plus} onClick={() => showObjectDialog({ kind: 'create' })}>{t('Neues Objekt', 'New object')}</Button>
        <MenuButton size="sm" icon={Download} label={t('Importieren', 'Import')} items={[
          { label: t('Aus Wikidata …', 'From Wikidata …'), run: () => showObjectDialog({ kind: 'import', source: 'wikidata' }) },
          { label: t('Aus GLEIF (LEI) …', 'From GLEIF (LEI) …'), run: () => showObjectDialog({ kind: 'import', source: 'gleif' }) },
        ]} />
        <span className="ob-sel" role="status">{n ? t(`${n} ausgewählt`, `${n} selected`) : ''}</span>
        <Button size="sm" icon={GitCompareArrows} disabled={n < 2} tooltip={n < 2 ? t(`2 bis ${MAX_COMPARE} Objekte auswählen`, `Select 2 to ${MAX_COMPARE} objects`) : undefined} onClick={() => compareObjects(chosen.map((r) => r.id))}>{t('Vergleichen', 'Compare')}</Button>
        <Button size="sm" icon={Merge} disabled={n !== 2} tooltip={n !== 2 ? t('Genau zwei Objekte auswählen', 'Select exactly two objects') : undefined} onClick={() => showObjectDialog({ kind: 'merge', winnerId: chosen[0].id, loserId: chosen[1].id })}>{t('Verschmelzen …', 'Merge …')}</Button>
        <MenuButton size="sm" label={t('Auswahl', 'Selection')} disabled={!n} items={() => [
          { label: t('Zum aktiven Fall hinzufügen', 'Add to active case'), icon: FolderPlus, run: () => void objectsToCase(chosen) },
          { label: t('Auf der Karte zeigen', 'Show on map'), icon: MapPin, run: () => objectsOnMap(chosen) },
          { label: t('Im Graphen öffnen', 'Open in graph'), icon: Waypoints, run: () => objectsInGraph(chosen) },
          { separator: true },
          { label: n === 1 ? t('Löschen', 'Delete') : t(`${n} Objekte löschen`, `Delete ${n} objects`), icon: Trash2, danger: true, run: () => void deleteObjectsAsk(chosen).then((ok) => { if (ok) clearSelection(); }) },
        ]} />
        <span className="ui-spacer" />
        <ColumnPicker columns={columnIds} onColumns={(ids) => useObjectsUi.setState({ columns: ids.includes('name') ? ids : ['name', ...ids] })} />
        <Button size="sm" icon={Download} shortcut="Ctrl+E" disabled={!table.rows.length} onClick={() => void exportObjects(table.rows, defs, table.total).catch((e) => toastError(t('Export fehlgeschlagen', 'Export failed'), e))}>CSV</Button>
      </div>
      <div className="ob-table">
        <DataTable
          key={`${columnIds.join('|')}#${epoch}`} hideToolbar selectable data={table.rows} columns={columns} getId={(r) => r.id} label={t('Objekte', 'Objects')}
          onSelected={(ids) => useObjectsUi.setState({ selected: ids })}
          onActive={(r) => useObjectsUi.setState({ activeId: r.id })} onOpen={(r) => void openObject(r.id)} rowMenu={objectMenu}
          rowTone={(r) => (r.origin === 'ai' ? 'var(--ai)' : null)} rowUnconfirmed={(r) => r.origin === 'ai'}
          layout={{ sorting: [{ id: sort.column, desc: sort.desc }] }} onLayout={onLayout}
          loading={table.status === 'loading'} error={table.status === 'error' ? table.error : null} onRetry={table.reload}
          emptyText={narrowed ? t('Kein Objekt passt zu den Filtern', 'No object matches the filters') : t('Es gibt noch keine Objekte. „Neues Objekt“ oder „Importieren“ legt das erste an.', 'There are no objects yet. "New object" or "Import" creates the first one.')}
          total={table.total ?? undefined} onEndReached={table.hasMore ? table.more : undefined}
          footer={(
            <div className="ob-foot" role="status" data-loaded={table.rows.length} data-total={table.total ?? ''}>
              <span><b>{fmtNum(table.rows.length)}</b> {t('geladen', 'loaded')}{table.total != null ? t(` von ${fmtNum(table.total)} passenden Objekten`, ` of ${fmtNum(table.total)} matching objects`) : ''}</span>
              {withoutId && <span className="ob-flag">{t('„ohne Kennung“ wird je Seite nachgeprüft: Die Gesamtzahl ist nicht bekannt.', '"without identifier" is checked per page: the total is unknown.')}</span>}
              {table.hasMore && <Button size="sm" variant="ghost" onClick={table.more}>{t('Weitere laden', 'Load more')}</Button>}
              <span className="ui-spacer" />
              <span className="ui-faint">{t('Sortiert und gefiltert im Kern · Klick: Akte rechts · Doppelklick: eigenes Fenster', 'Sorted and filtered in the core · click: file on the right · double click: own window')}</span>
            </div>
          )}
        />
      </div>
    </div>
  );
  return (
    <>
      <Filters />
      <div className="ob-main">
        <Split
          direction="row" sizes={sizes}
          onSizes={(next) => useUi.getState().setPanels({ sizes: { ...useUi.getState().panels.sizes, ...next } })}
          items={[
            { id: 'objects/table', min: 420, share: 60, node: tableNode },
            { id: 'objects/file', min: 380, share: 40, node: <div className="ob-side">{activeId ? <ObjectFile key={activeId} id={activeId} onClose={() => useObjectsUi.setState({ activeId: null })} /> : <EmptyState title={t('Kein Objekt gewählt', 'No object selected')} detail={t('Ein Klick auf eine Zeile zeigt hier die Objektakte mit allen Angaben und ihrer Herkunft.', 'Click a row to see the object file with all statements and their origin here.')} />}</div> },
          ]}
        />
      </div>
    </>
  );
}

/* ── Dubletten ────────────────────────────────────────────────────────── */
const VERDICT: Record<DuplicatePair['verdict'], { tone: 'accent' | 'warn' | 'neutral'; de: string; en: string }> = {
  likely: { tone: 'accent', de: 'Gleiche Registerkennung', en: 'Same register identifier' },
  possible: { tone: 'neutral', de: 'Möglich: Namen passen, nichts widerspricht', en: 'Possible: names match, nothing contradicts' },
  doubtful: { tone: 'warn', de: 'Zweifelhaft: etwas spricht dagegen', en: 'Doubtful: something speaks against it' },
};

function Duplicates() {
  const t = useT();
  const entityId = useObjectsUi((s) => s.duplicatesFor);
  const [state, setState] = useState<{ status: 'idle' | 'loading' | 'ok' | 'error'; pairs: DuplicatePair[]; error: string | null; at: number | null }>({ status: 'idle', pairs: [], error: null, at: null });
  const run = useCallback(() => {
    setState((s) => ({ ...s, status: 'loading', error: null }));
    findDuplicates({ entityId: entityId ?? undefined, limit: 200 }).then(
      (pairs) => setState({ status: 'ok', pairs, error: null, at: Date.now() }),
      (e) => setState((s) => ({ ...s, status: 'error', error: e instanceof Error ? e.message : String(e) })),
    );
  }, [entityId]);
  // Für ein einzelnes Objekt läuft die Suche sofort; über den ganzen Bestand erst auf Wunsch (sie kann dauern)
  useEffect(() => { if (entityId) run(); else setState({ status: 'idle', pairs: [], error: null, at: null }); }, [entityId, run]);
  // Nach Verschmelzen oder Trennen stimmen die Paare nicht mehr
  useEffect(() => bus.on('data:changed', (p) => { if (p.table === 'entities' || p.table === '*') setState((s) => (s.status === 'ok' ? { ...s, status: 'idle' } : s)); }), []);

  const mark = (w: 'for' | 'against' | 'neutral') => (w === 'for' ? '+' : w === 'against' ? '−' : '○');
  return (
    <div className="ob-dupes" data-duplicates>
      <div className="ob-dupes-bar">
        <Button variant="primary" icon={RefreshCw} loading={state.status === 'loading'} onClick={run}>{entityId ? t('Erneut prüfen', 'Check again') : t('Bestand auf Dubletten prüfen', 'Check all objects for duplicates')}</Button>
        {entityId && <Button onClick={() => useObjectsUi.setState({ duplicatesFor: null })}>{t('Ganzen Bestand prüfen', 'Check all objects')}</Button>}
        <p>{t('Vorschläge, keine Entscheidungen: Nichts wird automatisch verschmolzen. Der Wert ordnet die Verdachtsfälle, er ist keine gemessene Wahrscheinlichkeit. Gleiche Namen allein beweisen keine Identität.', 'Suggestions, not decisions: nothing is merged automatically. The value ranks the suspected cases, it is not a measured probability. Equal names alone do not prove identity.')}</p>
      </div>
      <div className="ob-dupes-body">
        {state.status === 'error' ? <ErrorState title={t('Dublettensuche fehlgeschlagen', 'Duplicate search failed')} detail={state.error} onRetry={run} />
          : state.status === 'loading' ? <LoadingState title={t('Bestand wird verglichen', 'Comparing objects')} />
          : state.status === 'idle' ? <EmptyState icon={Merge} title={t('Noch nicht geprüft', 'Not checked yet')} detail={t('Die Suche vergleicht Namen, Kennungen, Rechtsform und Land. Bei sehr vielen gleichnamigen Objekten lässt der Kern Paare aus.', 'The search compares names, identifiers, legal form and country. With very many objects of the same name the core leaves out pairs.')} />
          : !state.pairs.length ? <EmptyState title={t('Kein Verdacht auf Dubletten', 'No suspected duplicates')} detail={state.at ? t(`Geprüft ${fmtDateTime(state.at)}.`, `Checked ${fmtDateTime(state.at)}.`) : undefined} />
          : (
            <ul className="ob-pairs">
              {state.pairs.map((p) => (
                <li key={`${p.a.id}:${p.b.id}`} className={cx('ob-pair', `is-${p.verdict}`)} data-pair data-verdict={p.verdict}>
                  <div className="ob-pair-head">
                    <Badge tone={VERDICT[p.verdict].tone}>{t(VERDICT[p.verdict].de, VERDICT[p.verdict].en)}</Badge>
                    <span className="ob-score" title={t('Ordnungswert des Kerns von 0 bis 1. Gesetzt, nicht gemessen.', 'Ranking value of the core from 0 to 1. Set, not measured.')}>{t('Wert', 'Value')} <b>{p.score.toFixed(2).replace('.', t.locale === 'de-DE' ? ',' : '.')}</b></span>
                    {p.nameOnly && <Badge tone="warn" icon={TriangleAlert}>{t('nur der Name stimmt überein', 'only the name matches')}</Badge>}
                    {p.conflictExpected && <Badge tone="critical" icon={SplitIcon}>{t('Verschmelzen würde einen Widerspruch melden', 'merging would report a contradiction')}</Badge>}
                  </div>
                  <div className="ob-pair-objects">
                    <ObjectLine object={p.a} strong onOpen={() => useObjectsUi.setState({ activeId: p.a.id, tab: 'table' })} />
                    <ObjectLine object={p.b} strong onOpen={() => useObjectsUi.setState({ activeId: p.b.id, tab: 'table' })} />
                  </div>
                  <ul className="ob-reasons">
                    {p.reasons.map((r) => <li key={r.code} className={`is-${r.weight}`}><span aria-hidden>{mark(r.weight)}</span><span>{t.bi(r.text)}</span><span className="ui-sr">{r.weight === 'for' ? t('spricht dafür', 'speaks for it') : r.weight === 'against' ? t('spricht dagegen', 'speaks against it') : t('schwächt ab', 'weakens')}</span></li>)}
                  </ul>
                  <div className="ob-pair-actions">
                    <Button size="sm" icon={GitCompareArrows} onClick={() => compareObjects([p.a.id, p.b.id])}>{t('Vergleichen', 'Compare')}</Button>
                    <Button size="sm" icon={Merge} onClick={() => showObjectDialog({ kind: 'merge', winnerId: p.a.id, loserId: p.b.id })}>{t('Verschmelzen …', 'Merge …')}</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
      </div>
    </div>
  );
}

/* ── Verschmelzungen ──────────────────────────────────────────────────── */
type MergeRow = Awaited<ReturnType<typeof listMerges>>[number];

function Merges() {
  const t = useT();
  const [state, setState] = useState<{ status: 'loading' | 'ok' | 'error'; rows: MergeRow[]; error: string | null }>({ status: 'loading', rows: [], error: null });
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    listMerges().then((rows) => setState({ status: 'ok', rows, error: null }), (e) => setState((s) => ({ ...s, status: 'error', error: e instanceof Error ? e.message : String(e) })));
  }, []);
  useEffect(() => { load(); return bus.on('data:changed', (p) => { if (p.table === 'entities' || p.table === 'merge_log' || p.table === '*') load(); }); }, [load]);
  const unmerge = async (id: string) => { setBusy(id); await doUnmerge(id); setBusy(null); };
  if (state.status === 'error') return <ErrorState title={t('Verschmelzungen nicht lesbar', 'Merges not readable')} detail={state.error} onRetry={load} />;
  if (state.status === 'loading') return <LoadingState />;
  if (!state.rows.length) return <EmptyState title={t('Keine offene Verschmelzung', 'No open merge')} detail={t('Hier stehen alle Verschmelzungen, die sich wieder trennen lassen.', 'All merges that can be undone are listed here.')} />;
  return (
    <div className="ob-merges" data-merge-list>
      <table className="ob-plain-table">
        <thead><tr><th>{t('Zeitpunkt', 'Time')}</th><th>{t('Aufgegangen', 'Merged record')}</th><th>{t('In', 'Into')}</th><th /></tr></thead>
        <tbody>
          {state.rows.map((m) => (
            <tr key={m.mergeId}>
              <td className="ui-mono">{fmtDateTime(m.at)}</td>
              <td>{m.loserName ?? <span className="ui-mono ui-faint">{m.loserId.slice(0, 8)}</span>}</td>
              <td><button type="button" className="ui-link" onClick={() => useObjectsUi.setState({ activeId: m.winnerId, tab: 'table' })}>{m.winnerName ?? m.winnerId.slice(0, 8)}</button></td>
              <td><Button size="sm" icon={SplitIcon} loading={busy === m.mergeId} onClick={() => void unmerge(m.mergeId)}>{t('Trennen', 'Unmerge')}</Button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="ob-none">{t('Ist ein Objekt mehrfach verschmolzen worden, muss die spätere Verschmelzung zuerst getrennt werden.', 'If an object was merged several times, the later merge has to be undone first.')}</p>
    </div>
  );
}

/* ── Ansicht ──────────────────────────────────────────────────────────── */
export default function ObjectsView() {
  const t = useT();
  const tab = useObjectsUi((s) => s.tab);
  useEffect(() => {
    // „Zum Fall“ braucht den aktiven Fall: die zuletzt geöffneten Fälle wiederherstellen, falls das noch niemand getan hat
    void import('@/modules/cases/state').then((m) => m.ensureRestored());
    return onAction('search.open', () => { useObjectsUi.setState((s) => ({ tab: 'table', focusTick: s.focusTick + 1 })); });
  }, []);
  const tabs = [
    { id: 'table', label: t('Objekte', 'Objects') },
    { id: 'duplicates', label: t('Dubletten', 'Duplicates') },
    { id: 'merges', label: t('Verschmelzungen', 'Merges') },
  ];
  return (
    <div className="ob-view" data-objects={tab}>
      <div className="ob-view-tabs"><Tabs variant="line" label="Object Explorer" items={tabs} value={tab} onChange={(id) => useObjectsUi.setState({ tab: id as ObjectsTab })} /></div>
      {tab === 'table' && <ObjectTable />}
      {tab === 'duplicates' && <Duplicates />}
      {tab === 'merges' && <Merges />}
      <ObjectDialogs />
    </div>
  );
}
