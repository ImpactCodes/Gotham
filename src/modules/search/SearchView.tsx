/**
 * GLOBAL SEARCH (Anforderung 17): Suchfeld mit Autovervollständigung, Filter, Facetten, gespeicherte Abfragen, Verlauf.
 * Vier Ausgänge bleiben getrennt sichtbar: Abfrage fehlerhaft, Suche fehlgeschlagen, keine Treffer, Treffer.
 */
import './search.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, BookmarkPlus, CircleHelp, Download, FilterX, FolderPlus, History, List, MapPin, Pencil, Play, Rows3, Search, Table2, Trash2, Waypoints, X } from 'lucide-react';
import { registerExporter } from '@/core/actions';
import { bus } from '@/core/bus';
import { fmtAgo, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { useSetting } from '@/core/settings';
import { onAction } from '@/core/shortcuts';
import { toast, toastError, useMap, useUi } from '@/core/store';
import {
  Badge, Button, confirmDialog, cx, Dialog, EmptyState, ErrorState, Field, Icon, IconButton, LoadingState, MultiSelect, NumberInput, Popover, Section, Segmented, Split,
  Switch, TextInput, useNow, type Option,
} from '@/ui';
import { categoryLabel } from '@/modules/news/logic';
import { OBJECT_TYPES } from '@/modules/objects/logic';
import { history, KIND_LABEL, saved, SEARCH_FIELDS, SEARCH_KINDS, type HistoryEntry, type SavedSearch, type SearchKind, type SearchPage } from './logic';
import { exportHits, openAllInGraph, openAllOnMap, saveSearchToCase } from './actions';
import { QueryField } from './QueryField';
import { countryName, HitDetail, HitList, HitTable, HitTimeline } from './Results';
import {
  areaBbox, filtersActive, NO_FILTERS, resetFilters, search, searchFor, setFilters, setText, takeMapSection, toFilters, toRequest, useSearch, type AreaMode, type ResultMode,
} from './state';

/** Die fünf Beispielanfragen aus Anforderung 17, als Einstieg in die Syntax */
const EXAMPLES = ['"Deutsche Bahn" AND Infrastruktur', 'type:organization country:DE', 'source:Bundestag after:2025-01-01', 'type:event location:Flensburg', '"Hochwasser" OR "Sturmflut"'];

/* ── Syntaxhilfe ──────────────────────────────────────────────────────── */
function SyntaxHelp({ onPick }: { onPick: (q: string) => void }) {
  const t = useT();
  const rows: [string, string][] = [
    ['wort1 wort2', t('beide Wörter (UND ist der Standard)', 'both words (AND is the default)')],
    ['"genaue Wortgruppe"', t('Wörter in genau dieser Folge', 'words in exactly this order')],
    ['a OR b · a AND b · NOT c · -c', t('Boolesche Operatoren, auch ODER, UND, NICHT; Klammern erlaubt', 'Boolean operators; parentheses allowed')],
    ['wort*', t('Wortanfang', 'word prefix')],
    ['type:organization', t('Objekttyp oder Art des Eintrags', 'object type or kind of entry')],
    ['country:DE', t('Land als ISO-Kürzel', 'country as ISO code')],
    ['source:Bundestag', t('Quelle oder Herausgeber', 'source or publisher')],
    ['location:Flensburg', t('Ort oder Region', 'place or region')],
    ['after:2025-01-01', t('ab diesem Tag', 'from this day on')],
    ['before:2025-07-01', t('vor diesem Tag, der Tag selbst zählt nicht', 'before this day, the day itself excluded')],
  ];
  return (
    <div className="sr-help">
      <h3>{t('Suchsyntax', 'Search syntax')}</h3>
      <dl>
        {rows.map(([code, text]) => <div key={code}><dt><code>{code}</code></dt><dd>{text}</dd></div>)}
      </dl>
      <p>{t('ß und ss, Umlaute in zerlegter Schreibweise sowie Groß- und Kleinschreibung werden gleich behandelt. Felder:', 'ß and ss, decomposed umlauts and upper and lower case are treated alike. Fields:')} <code>{SEARCH_FIELDS.join(' ')}</code></p>
      <h3>{t('Beispiele', 'Examples')}</h3>
      <ul className="sr-examples">
        {EXAMPLES.map((q) => <li key={q}><button type="button" onClick={() => onPick(q)}><code>{q}</code></button></li>)}
      </ul>
    </div>
  );
}

/* ── Filterleiste ─────────────────────────────────────────────────────── */
function AreaFilter() {
  const t = useT();
  const f = useSearch((s) => s.filters);
  const mapReady = useMap((s) => s.ready);
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const bbox = areaBbox(f);
  const box = (b: readonly number[]) => `${b[1].toFixed(2)}…${b[3].toFixed(2)}° N · ${b[0].toFixed(2)}…${b[2].toFixed(2)}° O`;
  return (
    <>
      <Button ref={anchor} size="sm" icon={MapPin} active={!!bbox} caret aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {bbox ? (f.area === 'map' ? t('Gebiet: Kartenausschnitt', 'Area: map section') : t(`Gebiet: ${f.radiusKm} km Umkreis`, `Area: ${f.radiusKm} km radius`)) : t('Gebiet', 'Area')}
      </Button>
      {open && (
        <Popover anchor={() => anchor.current} onClose={() => setOpen(false)} label={t('Geografischer Filter', 'Geographic filter')}>
          <div className="sr-area">
            <Segmented<AreaMode>
              size="sm" label={t('Geografischer Filter', 'Geographic filter')} value={f.area}
              onChange={(area) => (area === 'map' ? takeMapSection() : setFilters({ area }))}
              options={[{ value: 'off', label: t('Aus', 'Off') }, { value: 'map', label: t('Kartenausschnitt', 'Map section') }, { value: 'radius', label: t('Umkreis', 'Radius') }]}
            />
            {f.area === 'map' && (
              <>
                <p className="ui-mono">{f.bbox ? box(f.bbox) : '–'}</p>
                <p className="ui-dim">{mapReady
                  ? t('Festgehalten ist der Ausschnitt der Karte zum Zeitpunkt der Auswahl.', 'The map section at the time of selection is kept.')
                  : t('Die Karte ist in diesem Fenster nicht geöffnet. Verwendet wird ihr zuletzt bekannter Ausschnitt.', 'The map is not open in this window. Its last known section is used.')}</p>
                <Button size="sm" onClick={takeMapSection}>{t('Aktuellen Ausschnitt übernehmen', 'Take current section')}</Button>
              </>
            )}
            {f.area === 'radius' && (
              <>
                <div className="sr-area-grid">
                  <Field label={t('Breite', 'Latitude')}>{(p) => <NumberInput {...p} value={f.lat} min={-90} max={90} step={0.1} unit="°" onChange={(lat) => setFilters({ lat })} />}</Field>
                  <Field label={t('Länge', 'Longitude')}>{(p) => <NumberInput {...p} value={f.lon} min={-180} max={180} step={0.1} unit="°" onChange={(lon) => setFilters({ lon })} />}</Field>
                  <Field label={t('Umkreis', 'Radius')}>{(p) => <NumberInput {...p} value={f.radiusKm} min={1} max={5000} step={10} unit="km" onChange={(km) => setFilters({ radiusKm: km ?? 50 })} />}</Field>
                </div>
                <p className="ui-dim">{bbox ? t(`Gesucht wird im umschließenden Rechteck: ${box(bbox)}`, `The enclosing rectangle is searched: ${box(bbox)}`) : t('Breite und Länge fehlen noch. Der Filter wirkt erst mit beiden.', 'Latitude and longitude are still missing. The filter applies once both are given.')}</p>
              </>
            )}
            {f.area === 'off' && <p className="ui-dim">{t('Treffer werden nicht nach Ort eingeschränkt. Einträge ohne Koordinaten fallen bei aktivem Filter heraus.', 'Hits are not restricted by place. Entries without coordinates drop out while the filter is active.')}</p>}
          </div>
        </Popover>
      )}
    </>
  );
}

function FilterBar() {
  const t = useT();
  const f = useSearch((s) => s.filters);
  const [country, setCountry] = useState(f.country);
  const [source, setSource] = useState(f.source);
  useEffect(() => { setCountry(f.country); setSource(f.source); }, [f.country, f.source]);
  const kinds = useMemo<Option<SearchKind>[]>(() => SEARCH_KINDS.map((k) => ({ value: k, label: t.bi(KIND_LABEL[k]) })), [t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const types = useMemo<Option[]>(() => Object.entries(OBJECT_TYPES).map(([value, label]) => ({ value, label: t.bi(label) })), [t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const active = filtersActive(f);
  const fuzzyDefault = useSetting('search.fuzzy');
  const commit = () => { if (country.trim().toUpperCase() !== f.country || source.trim() !== f.source) setFilters({ country: country.trim().toUpperCase(), source: source.trim() }); };
  const onEnter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') commit(); };
  return (
    <div className="sr-filters" role="group" aria-label={t('Filter', 'Filters')}>
      <MultiSelect size="sm" label={t('Art', 'Kind')} placeholder={t('Alle Arten', 'All kinds')} options={kinds} value={f.kinds} onChange={(v) => setFilters({ kinds: v })} />
      <MultiSelect size="sm" label={t('Objekttyp', 'Object type')} placeholder={t('Alle Objekttypen', 'All object types')} options={types} value={f.types} onChange={(v) => setFilters({ types: v })} />
      <label className="sr-filter">
        <span>{t('Quelle', 'Source')}</span>
        <TextInput className="sr-in-source" value={source} onChange={setSource} onBlur={commit} onKeyDown={onEnter} placeholder={t('z. B. Bundestag', 'e.g. Bundestag')} />
      </label>
      <label className="sr-filter">
        <span>{t('Land', 'Country')}</span>
        <TextInput className="sr-in-country" mono maxLength={2} value={country} onChange={(v) => setCountry(v.toUpperCase())} onBlur={commit} onKeyDown={onEnter} placeholder="DE" title={countryName(country, t.locale) ?? undefined} />
      </label>
      <label className="sr-filter">
        <span>{t('Von', 'From')}</span>
        <TextInput type="date" value={f.from} max={f.to || undefined} onChange={(from) => setFilters({ from })} />
      </label>
      <label className="sr-filter">
        <span>{t('Bis', 'To')}</span>
        <TextInput type="date" value={f.to} min={f.from || undefined} onChange={(to) => setFilters({ to })} title={t('einschließlich dieses Tages', 'including this day')} />
      </label>
      <AreaFilter />
      <Switch label={t('Unscharf', 'Fuzzy')} checked={f.fuzzy ?? fuzzyDefault} onChange={(fuzzy) => setFilters({ fuzzy })} />
      <Switch label={t('KI-Texte', 'AI texts')} checked={f.includeAi} onChange={(includeAi) => setFilters({ includeAi })} />
      {active > 0 && <Button size="sm" variant="ghost" icon={FilterX} onClick={resetFilters}>{t(`${active} Filter zurücksetzen`, `Reset ${active} filters`)}</Button>}
    </div>
  );
}

/* ── Seitenleiste: Facetten, gespeicherte Abfragen, Verlauf ───────────── */
function Facets({ page }: { page: SearchPage }) {
  const t = useT();
  const f = useSearch((s) => s.filters);
  const group = (title: string, values: Record<string, number>, isOn: (k: string) => boolean, toggle: (k: string) => void, label: (k: string) => string) => {
    const list = Object.entries(values).sort((a, b) => b[1] - a[1]).slice(0, 12);
    if (!list.length) return null;
    return (
      <div className="sr-facet">
        <h4>{title}</h4>
        {list.map(([k, n]) => (
          <button key={k} type="button" className={cx('sr-facet-row', isOn(k) && 'is-on')} aria-pressed={isOn(k)} onClick={() => toggle(k)}>
            <span className="ui-truncate">{label(k) || t('ohne Angabe', 'not given')}</span><b>{fmtNum(n)}</b>
          </button>
        ))}
        {Object.keys(values).length > list.length && <p className="ui-faint">{t(`und ${Object.keys(values).length - list.length} weitere`, `and ${Object.keys(values).length - list.length} more`)}</p>}
      </div>
    );
  };
  const flip = <T extends string>(list: T[], k: T) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);
  const kindLabel = (k: string) => (KIND_LABEL[k as SearchKind] ? t.bi(KIND_LABEL[k as SearchKind]) : k);
  const typeLabel = (k: string) => (OBJECT_TYPES[k] ? t.bi(OBJECT_TYPES[k]) : categoryLabel(k));
  const any = Object.keys(page.facets.kind).length + Object.keys(page.facets.source).length + Object.keys(page.facets.type).length > 0;
  if (!any) return <p className="sr-side-empty">{t('Keine Facetten: Die Abfrage hat keinen exakten Treffer.', 'No facets: the query has no exact hit.')}</p>;
  return (
    <>
      <p className="sr-side-note">{t('Zahlen beschreiben nur exakte Treffer. Klick setzt den Filter.', 'Figures describe exact hits only. Click sets the filter.')}</p>
      {group(t('Art', 'Kind'), page.facets.kind, (k) => f.kinds.includes(k as SearchKind), (k) => setFilters({ kinds: flip(f.kinds, k as SearchKind) }), kindLabel)}
      {group(t('Typ', 'Type'), page.facets.type, (k) => f.types.includes(k), (k) => setFilters({ types: flip(f.types, k) }), typeLabel)}
      {group(t('Quelle', 'Source'), page.facets.source, (k) => f.source.toLowerCase() === k.toLowerCase(), (k) => setFilters({ source: f.source.toLowerCase() === k.toLowerCase() ? '' : k }), (k) => registry.sources.get(k)?.name ?? k)}
    </>
  );
}

interface Stored { saved: SavedSearch[]; history: HistoryEntry[]; error: string | null; loading: boolean }

function useStored(): Stored & { reload: () => void } {
  const [state, setState] = useState<Stored>({ saved: [], history: [], error: null, loading: true });
  const reload = useCallback(() => {
    Promise.all([saved.list(), history.list({ limit: 40, distinct: true })]).then(
      ([s, h]) => setState({ saved: s, history: h, error: null, loading: false }),
      (e) => setState((old) => ({ ...old, loading: false, error: e instanceof Error ? e.message : String(e) })),
    );
  }, []);
  useEffect(() => {
    reload();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = bus.on('data:changed', ({ table }) => {
      if (table !== 'saved_searches' && table !== 'search_history' && table !== '*') return;
      timer ??= setTimeout(() => { timer = undefined; reload(); }, 200);
    });
    return () => { off(); clearTimeout(timer); };
  }, [reload]);
  return { ...state, reload };
}

function NameDialog({ title, initial, confirm, onDone, onClose }: { title: string; initial: string; confirm: string; onDone: (name: string) => Promise<void>; onClose: () => void }) {
  const t = useT();
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try { await onDone(name.trim()); onClose(); } catch (e) { toastError(title, e); setBusy(false); }
  };
  return (
    <Dialog
      title={title} size="sm" onClose={onClose}
      footer={<><Button onClick={onClose}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => void submit()}>{confirm}</Button></>}
    >
      <Field label={t('Name', 'Name')} required>{(p) => <TextInput {...p} data-autofocus="" value={name} maxLength={200} onChange={setName} onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} />}</Field>
    </Dialog>
  );
}

function Sidebar({ page, stored, onRename }: { page: SearchPage | null; stored: Stored & { reload: () => void }; onRename: (s: SavedSearch) => void }) {
  const t = useT();
  const now = useNow(60_000);
  const runSaved = (s: SavedSearch) => void searchFor(s.request.text, toFilters(s.request));
  const removeSaved = async (s: SavedSearch) => {
    if (!(await confirmDialog({ title: t('Gespeicherte Abfrage löschen?', 'Delete saved search?'), text: s.name, confirm: t('Löschen', 'Delete'), danger: true }))) return;
    try { await saved.remove(s.id); } catch (e) { toastError(t('Nicht gelöscht', 'Not deleted'), e); }
  };
  const clearHistory = async () => {
    if (!(await confirmDialog({ title: t('Suchverlauf löschen?', 'Clear search history?'), text: t('Alle früheren Abfragen werden entfernt. Gespeicherte Abfragen bleiben.', 'All earlier queries are removed. Saved searches remain.'), confirm: t('Verlauf löschen', 'Clear history'), danger: true }))) return;
    try { const n = await history.clear(); toast('ok', t(`${n} Einträge entfernt`, `${n} entries removed`)); } catch (e) { toastError(t('Nicht gelöscht', 'Not deleted'), e); }
  };
  return (
    <aside className="sr-side" aria-label={t('Facetten, gespeicherte Abfragen und Verlauf', 'Facets, saved searches and history')}>
      {page && <Section title={t('Facetten', 'Facets')}><Facets page={page} /></Section>}
      <Section title={t('Gespeicherte Abfragen', 'Saved searches')} count={stored.saved.length} icon={Bookmark}>
        {stored.error ? <ErrorState compact title={t('Nicht lesbar', 'Not readable')} detail={stored.error} onRetry={stored.reload} />
          : stored.loading ? <LoadingState compact />
          : !stored.saved.length ? <p className="sr-side-empty">{t('Noch keine. „Speichern“ legt die aktuelle Abfrage samt Filtern ab.', 'None yet. "Save" stores the current query including its filters.')}</p>
          : (
            <ul className="sr-stored" data-saved>
              {stored.saved.map((s) => (
                <li key={s.id}>
                  <button type="button" className="sr-stored-main" onClick={() => runSaved(s)} title={s.request.text}>
                    <Icon icon={Play} size="sm" />
                    <span><b className="ui-truncate">{s.name}</b><small className="ui-truncate ui-mono">{s.request.text || t('nur Filter', 'filters only')}</small></span>
                  </button>
                  <IconButton size="sm" icon={Pencil} label={t(`${s.name} umbenennen`, `Rename ${s.name}`)} onClick={() => onRename(s)} />
                  <IconButton size="sm" icon={Trash2} danger label={t(`${s.name} löschen`, `Delete ${s.name}`)} onClick={() => void removeSaved(s)} />
                </li>
              ))}
            </ul>
          )}
      </Section>
      <Section
        title={t('Verlauf', 'History')} count={stored.history.length} icon={History}
        actions={stored.history.length > 0 ? <IconButton size="sm" icon={Trash2} label={t('Verlauf löschen', 'Clear history')} onClick={() => void clearHistory()} /> : undefined}
      >
        {!stored.error && !stored.loading && !stored.history.length && <p className="sr-side-empty">{t('Noch keine Abfrage gestellt.', 'No query run yet.')}</p>}
        <ul className="sr-stored" data-history>
          {stored.history.map((h) => (
            <li key={h.id}>
              <button type="button" className="sr-stored-main" onClick={() => void searchFor(h.query)} title={h.query}>
                <span><b className="ui-truncate ui-mono">{h.query}</b><small>{h.hits == null ? '' : `${fmtNum(h.hits)} ${t('Treffer', 'hits')} · `}{fmtAgo(Math.min(h.at, now), now)}</small></span>
              </button>
              <IconButton size="sm" icon={X} label={t('Aus dem Verlauf entfernen', 'Remove from history')} onClick={() => void history.remove(h.id).catch((e) => toastError(t('Nicht entfernt', 'Not removed'), e))} />
            </li>
          ))}
        </ul>
      </Section>
    </aside>
  );
}

/* ── Zusammenfassung und Ergebnisfläche ───────────────────────────────── */
function Summary({ page }: { page: SearchPage }) {
  const t = useT();
  const mode = useSearch((s) => s.mode);
  const loading = useSearch((s) => s.loading);
  const [busy, setBusy] = useState<string | null>(null);
  const act = (id: string, fn: () => Promise<void>) => async () => { setBusy(id); try { await fn(); } catch (e) { toastError(t('Fehlgeschlagen', 'Failed'), e); } finally { setBusy(null); } };
  return (
    <div className="sr-summary">
      <div className="sr-counts" role="status" data-total={page.total} data-fuzzy={page.fuzzyTotal} data-ai={page.aiTotal ?? ''}>
        <span className="sr-count is-exact"><b>{fmtNum(page.total)}</b> {page.total === 1 ? t('exakter Treffer', 'exact hit') : t('exakte Treffer', 'exact hits')}</span>
        {page.aiTotal != null && page.aiTotal > 0 && (
          <span className="sr-count is-ai" title={t('Diese Treffer gibt es nur wegen KI-geschriebener Texte. Sie sind in der Zahl der exakten Treffer enthalten.', 'These hits only exist because of AI-written text. They are included in the number of exact hits.')}>
            {t('davon', 'of which')} <b>{fmtNum(page.textTotal ?? 0)}</b> {t('im Originaltext', 'in original text')}, <b>{fmtNum(page.aiTotal)}</b> {t('nur in KI-Text', 'in AI text only')}
          </span>
        )}
        {page.fuzzyTotal > 0 && (
          <span className="sr-count is-fuzzy" title={t('Vorschläge der unscharfen Suche. Sie stehen getrennt unter den Treffern und zählen nicht mit.', 'Suggestions of the fuzzy search. They are listed separately below the hits and are not counted.')}>
            + <b>{fmtNum(page.fuzzyTotal)}</b> {t('ähnliche Schreibweise (nicht mitgezählt)', 'similar spelling (not counted)')}
          </span>
        )}
        <span className="ui-faint">{fmtNum(page.tookMs)} ms</span>
      </div>
      <div className="sr-actions">
      <Segmented<ResultMode>
        size="sm" label={t('Darstellung der Treffer', 'Result display')} value={mode} onChange={(m) => useSearch.setState({ mode: m })}
        options={[{ value: 'list', label: t('Liste', 'List'), icon: List }, { value: 'table', label: t('Tabelle', 'Table'), icon: Table2 }, { value: 'timeline', label: t('Zeitleiste', 'Timeline'), icon: Rows3 }]}
      />
      <Button size="sm" icon={MapPin} loading={busy === 'map'} disabled={!page.total} onClick={act('map', openAllOnMap)} tooltip={t('Treffer mit Koordinaten auf der Karte zeigen (höchstens 500)', 'Show hits with coordinates on the map (at most 500)')}>{t('Karte', 'Map')}</Button>
      <Button size="sm" icon={Waypoints} loading={busy === 'graph'} disabled={!page.total} onClick={act('graph', openAllInGraph)} tooltip={t('Objekte unter den Treffern im Graphen öffnen', 'Open the objects among the hits in the graph')}>{t('Graph', 'Graph')}</Button>
      <Button size="sm" icon={FolderPlus} onClick={() => void saveSearchToCase()} tooltip={t('Abfrage samt Filtern im aktiven Fall ablegen', 'Store query and filters in the active case')}>{t('In den Fall', 'To case')}</Button>
      <Button size="sm" icon={Download} loading={busy === 'csv'} disabled={!page.total} shortcut="Ctrl+E" onClick={act('csv', exportHits)}>CSV</Button>
      </div>
      {page.pages > 1 && (
        <span className="sr-pager">
          <Button size="sm" disabled={page.page === 0 || loading} onClick={() => void search(page.page - 1, { record: false })}>{t('Zurück', 'Back')}</Button>
          <span className="ui-mono">{t(`Seite ${page.page + 1} von ${fmtNum(page.pages)}`, `Page ${page.page + 1} of ${fmtNum(page.pages)}`)}</span>
          <Button size="sm" disabled={!page.hasMore || loading} onClick={() => void search(page.page + 1, { record: false })}>{t('Weiter', 'Next')}</Button>
        </span>
      )}
    </div>
  );
}

function Problems({ page }: { page: SearchPage }) {
  const t = useT();
  if (!page.warnings.length) return null;
  return <ul className="sr-warnings">{page.warnings.map((w, i) => <li key={i}>{t.bi(w.message)}</li>)}</ul>;
}

function Body() {
  const t = useT();
  const outcome = useSearch((s) => s.outcome);
  const loading = useSearch((s) => s.loading);
  const mode = useSearch((s) => s.mode);
  const selected = useSearch((s) => s.selected);
  const tableHits = useMemo(() => (outcome && (outcome.state === 'ok' || outcome.state === 'empty') ? [...outcome.exact, ...outcome.suggestions] : []), [outcome]);

  if (!outcome) {
    return loading ? <LoadingState title={t('Suche läuft', 'Searching')} /> : (
      <div className="sr-intro" data-state="idle">
        <Icon icon={Search} size="xl" />
        <p>{t('Durchsucht werden Objekte, Dokumente, Nachrichten, Ereignisse, Fälle, Notizen, Orte und Berichte dieser Installation.', 'Objects, documents, news, events, cases, notes, places and reports of this installation are searched.')}</p>
        <SyntaxHelp onPick={(q) => void searchFor(q)} />
      </div>
    );
  }
  if (outcome.state === 'idle') return <div className="sr-intro" data-state="idle"><EmptyState icon={Search} title={t('Kein Suchbegriff', 'No search term')} detail={t('Die Abfrage enthält weder ein Wort noch einen Filter. Es wurde nichts gesucht.', 'The query holds neither a word nor a filter. Nothing was searched.')} /><SyntaxHelp onPick={(q) => void searchFor(q)} /></div>;
  if (outcome.state === 'invalid') {
    return (
      <div className="sr-invalid" role="alert" data-state="invalid">
        <h3>{t('Die Abfrage ist fehlerhaft und wurde nicht ausgeführt', 'The query is invalid and was not run')}</h3>
        <ul>{outcome.problems.map((p, i) => <li key={i} className={p.level === 'error' ? 'is-error' : 'is-warning'}>{t.bi(p.message)}</li>)}</ul>
        <p className="ui-dim">{t('Das ist kein Suchergebnis: Ob es Treffer gäbe, ist nicht bekannt.', 'This is not a search result: whether there would be hits is unknown.')}</p>
      </div>
    );
  }
  if (outcome.state === 'error') {
    const kind = { database: t('Fehler des Suchindex oder der Datenbank', 'Search index or database error'), unreachable: t('Der Kern antwortet nicht', 'The core does not answer'), internal: t('Interner Fehler', 'Internal error') }[outcome.error.kind];
    return <div data-state="error" className="sr-fill"><ErrorState title={t('Suche fehlgeschlagen', 'Search failed')} detail={<>{kind}: {outcome.error.message} <span className="ui-mono">({outcome.error.code})</span><br />{t('Das heißt nicht, dass es keine Treffer gibt.', 'This does not mean there are no hits.')}</>} onRetry={() => void search(0, { record: false })} retrying={loading} /></div>;
  }
  const page = outcome;
  let main: React.ReactNode;
  if (page.state === 'empty' && !page.suggestions.length) {
    main = (
      <div data-state="empty" className="sr-fill">
        <EmptyState
          title={t('Keine Treffer', 'No hits')}
          detail={<>{t('Die Suche lief fehlerfrei, im Datenbestand passt nichts zur Abfrage.', 'The search ran without error, nothing in the data matches the query.')}{page.parsed && <><br /><span className="ui-mono">{page.parsed}</span></>}</>}
          actions={filtersActive(useSearch.getState().filters) > 0 ? <Button icon={FilterX} onClick={resetFilters}>{t('Filter zurücksetzen', 'Reset filters')}</Button> : undefined}
        />
      </div>
    );
  } else if (mode === 'table') main = <HitTable hits={tableHits} />;
  else if (mode === 'timeline') main = <HitTimeline />;
  else {
    main = (
      <>
        {page.state === 'empty' && <div className="sr-none" role="status" data-state="empty"><strong>{t('Keine Treffer', 'No hits')}</strong> {t('für diese Abfrage. Darunter stehen Einträge mit ähnlicher Schreibweise.', 'for this query. Below are entries with a similar spelling.')}</div>}
        <div className="sr-fill"><HitList exact={page.exact} suggestions={page.suggestions} selected={selected} /></div>
      </>
    );
  }
  return (
    <div className="sr-results" data-state={page.state} aria-busy={loading || undefined}>
      <Summary page={page} />
      <Problems page={page} />
      {main}
    </div>
  );
}

/* ── Ansicht ──────────────────────────────────────────────────────────── */
export default function SearchView() {
  const t = useT();
  const text = useSearch((s) => s.text);
  const loading = useSearch((s) => s.loading);
  const outcome = useSearch((s) => s.outcome);
  const selected = useSearch((s) => s.selected);
  const focusTick = useSearch((s) => s.focusTick);
  const sizes = useUi((s) => s.panels.sizes);
  const stored = useStored();
  const [dialog, setDialog] = useState<{ kind: 'save' } | { kind: 'rename'; item: SavedSearch } | null>(null);
  const [help, setHelp] = useState(false);
  const helpAnchor = useRef<HTMLButtonElement>(null);
  const page = outcome && (outcome.state === 'ok' || outcome.state === 'empty') ? outcome : null;
  const hit = useMemo(() => (page && selected ? [...page.exact, ...page.suggestions].find((h) => h.key === selected) ?? null : null), [page, selected]);
  const canSave = !!text.trim() || filtersActive(useSearch.getState().filters) > 0;

  useEffect(() => {
    const focus = () => useSearch.setState((s) => ({ focusTick: s.focusTick + 1 }));
    focus();
    // „Zum Fall“ braucht den aktiven Fall: die zuletzt geöffneten Fälle wiederherstellen, falls das noch niemand getan hat
    void import('@/modules/cases/state').then((m) => m.ensureRestored());
    const off = [
      // `search:open` wartet bis zu 30 s auf diese Ansicht (Bus), dann läuft die Abfrage sofort
      bus.on('search:open', ({ query }) => { void searchFor(query, NO_FILTERS); focus(); }),
      onAction('search.open', focus),
      onAction('search.global', focus),
      registerExporter('search', { formats: [{ id: 'csv', de: 'Treffer als CSV', en: 'Hits as CSV' }], run: exportHits }),
    ];
    return () => off.forEach((stop) => stop());
  }, []);

  const runSavedById = async (id: string) => {
    const s = stored.saved.find((x) => x.id === id) ?? (await saved.list()).find((x) => x.id === id);
    if (s) void searchFor(s.request.text, toFilters(s.request));
  };

  return (
    <div className="sr-view" data-search>
      <header className="sr-head">
        <QueryField value={text} onChange={setText} onSubmit={() => void search(0)} onSaved={(id) => void runSavedById(id)} loading={loading} focusTick={focusTick} shortcut="Ctrl+Shift+F" />
        <Button variant="primary" icon={Search} loading={loading} onClick={() => void search(0)}>{t('Suchen', 'Search')}</Button>
        <Button icon={BookmarkPlus} disabled={!canSave} tooltip={canSave ? t('Abfrage samt Filtern unter einem Namen speichern', 'Save query and filters under a name') : t('Es gibt noch nichts zu speichern.', 'There is nothing to save yet.')} onClick={() => setDialog({ kind: 'save' })}>{t('Speichern', 'Save')}</Button>
        <IconButton ref={helpAnchor} icon={CircleHelp} variant="outline" label={t('Suchsyntax', 'Search syntax')} aria-expanded={help} aria-haspopup="dialog" onClick={() => setHelp((h) => !h)} />
        {page && page.aiTotal != null && page.aiTotal > 0 && <Badge tone="ai">{t('enthält KI-Treffer', 'includes AI hits')}</Badge>}
      </header>
      <FilterBar />
      <div className="sr-main">
        <Split
          direction="row" sizes={sizes}
          onSizes={(next) => useUi.getState().setPanels({ sizes: { ...useUi.getState().panels.sizes, ...next } })}
          items={[
            { id: 'search/side', min: 200, share: 19, node: <Sidebar page={page} stored={stored} onRename={(item) => setDialog({ kind: 'rename', item })} /> },
            { id: 'search/main', min: 420, share: 56, node: <Body /> },
            { id: 'search/detail', min: 260, share: 25, node: <HitDetail hit={hit} /> },
          ]}
        />
      </div>
      {help && <Popover anchor={() => helpAnchor.current} placement="bottom-end" label={t('Suchsyntax', 'Search syntax')} onClose={() => setHelp(false)}><SyntaxHelp onPick={(q) => { setHelp(false); void searchFor(q); }} /></Popover>}
      {dialog?.kind === 'save' && (
        <NameDialog
          title={t('Abfrage speichern', 'Save search')} initial={text.trim().slice(0, 80)} confirm={t('Speichern', 'Save')} onClose={() => setDialog(null)}
          onDone={async (name) => { const s = useSearch.getState(); await saved.save(name, toRequest(s.text, s.filters)); toast('ok', t(`Gespeichert: ${name}`, `Saved: ${name}`)); }}
        />
      )}
      {dialog?.kind === 'rename' && (
        <NameDialog
          title={t('Gespeicherte Abfrage umbenennen', 'Rename saved search')} initial={dialog.item.name} confirm={t('Umbenennen', 'Rename')} onClose={() => setDialog(null)}
          onDone={async (name) => { await saved.rename(dialog.item.id, name); }}
        />
      )}
    </div>
  );
}
