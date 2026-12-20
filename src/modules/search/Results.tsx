/**
 * Darstellung der Treffer: Liste, Tabelle, Zeitleiste und die Einzelansicht eines Treffers. Exakte Treffer, Vorschläge
 * der unscharfen Suche und Treffer aus KI-Text sehen verschieden aus. Alle Texte aus dem Datenbestand sind Kindelemente.
 */
import { useEffect, useMemo, useState } from 'react';
import { Bot, CircleDashed, Copy, FolderPlus, MapPin, Sparkles, SquareArrowOutUpRight, Waypoints } from 'lucide-react';
import { askAi } from '@/core/actions';
import { fmtCoord, fmtDate, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { openMenu } from '@/core/store';
import { Badge, Button, cx, DataTable, EmptyState, ErrorState, KeyValue, LoadingState, VirtualList, type DataColumn } from '@/ui';
import { categoryLabel } from '@/modules/news/logic';
import { matchLabel, toTimelineInput, type SearchHitView, type TextPart, type TimelineInput } from './logic';
import { addHitsToCase, copyText, hitMenu, loadAllHits, openHit, openTarget, showHitsInGraph, showHitsOnMap } from './actions';
import { useSearch } from './state';

const regionNames = new Map<string, Intl.DisplayNames>();
/** Ländername zum ISO-Kürzel; unbekannte Kürzel bleiben, wie sie sind. */
export function countryName(code: string | null | undefined, locale: string): string | null {
  if (!code) return null;
  let names = regionNames.get(locale);
  if (!names) { names = new Intl.DisplayNames([locale], { type: 'region', fallback: 'code' }); regionNames.set(locale, names); }
  try { return names.of(code.toUpperCase()) ?? code; } catch { return code; }
}

/** Typ eines Treffers als Text: Objekttyp bei Objekten, Kategorie bei Nachrichten, sonst der Wert der Quelle (z. B. MIME-Typ). */
export const typeText = (hit: SearchHitView, bi: (b: { de: string; en: string }) => string): string | null =>
  (!hit.typeLabel ? null : hit.kind === 'article' && hit.type ? categoryLabel(hit.type) : bi(hit.typeLabel));

const ORIGIN: Record<string, { de: string; en: string }> = { manual: { de: 'eigene Eingabe', en: 'own entry' }, import: { de: 'Import', en: 'import' }, source: { de: 'Quelle', en: 'source' }, ai: { de: 'KI', en: 'AI' } };
/** Quelle eines Treffers als Text. Bei Objekten führt der Suchindex die Herkunft (`manual`, `import`), nicht den Anbieter. */
export const sourceText = (hit: SearchHitView, bi: (b: { de: string; en: string }) => string): string | null =>
  (!hit.source ? null : hit.kind === 'entity' && ORIGIN[hit.source] ? bi(ORIGIN[hit.source]) : hit.source);

export const Marked = ({ parts }: { parts: TextPart[] }) => <>{parts.map((p, i) => (p.match ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</>;

/** Fundart als Marke: exakt bleibt unauffällig, Vorschlag und KI-Text sind immer beschriftet. */
export function MatchMark({ hit }: { hit: SearchHitView }) {
  const t = useT();
  if (hit.origin === 'suggestion') return <Badge tone="warn" icon={CircleDashed} title={t('Ähnliche Schreibweise. Vorschlag der unscharfen Suche, kein Treffer der Abfrage.', 'Similar spelling. Suggestion of the fuzzy search, not a hit of the query.')}>{t('Vorschlag', 'Suggestion')}</Badge>;
  if (hit.isAi) return <Badge tone="ai" icon={Sparkles} title={t('Der Treffer besteht nur wegen eines KI-Texts. Der Ausschnitt ist KI-Text, kein Originaltext.', 'This hit only exists because of AI-written text. The snippet is AI text, not original text.')}>{t('KI-Text', 'AI text')}</Badge>;
  return null;
}

const selectHit = (key: string) => useSearch.setState({ selected: key });
const hitId = (h: SearchHitView) => h.key;

function HitRow({ hit, selected }: { hit: SearchHitView; selected: boolean }) {
  const t = useT();
  const meta = [hit.kind === 'entity' ? null : typeText(hit, t.bi), sourceText(hit, t.bi), [hit.place, countryName(hit.country, t.locale)].filter(Boolean).join(', ') || null].filter(Boolean);
  return (
    <div
      className={cx('sr-hit', `is-${hit.kind}`, hit.origin === 'suggestion' && 'is-suggestion', hit.isAi && 'is-ai', selected && 'is-selected')}
      data-hit={hit.key} data-origin={hit.origin} data-ai={hit.isAi || undefined} onDoubleClick={() => void openHit(hit)}
    >
      <div className="sr-hit-head">
        <span className="sr-kind">{hit.kind === 'entity' && hit.typeLabel ? t.bi(hit.typeLabel) : t.bi(hit.kindLabel)}</span>
        <strong className="sr-hit-title"><Marked parts={hit.titleParts} /></strong>
        <MatchMark hit={hit} />
        {hit.at != null && hit.dateLabel && <span className="sr-hit-date" title={`${t.bi(hit.dateLabel)} ${fmtDateTime(hit.at)}`}><span>{t.bi(hit.dateLabel)}</span> {fmtDate(hit.at)}</span>}
      </div>
      {hit.snippetParts.length > 0 && (
        <p className="sr-hit-snippet">
          {hit.isAi && <span className="sr-ai-tag">{t('KI-Text', 'AI text')}: </span>}
          <Marked parts={hit.snippetParts} />
        </p>
      )}
      {(meta.length > 0 || hit.page != null || hit.truncated) && (
        <div className="sr-hit-meta">
          {meta.map((m, i) => <span key={i}>{m}</span>)}
          {hit.page != null && <span>{t(`Seite ${hit.page}`, `page ${hit.page}`)}</span>}
          {hit.truncated && <span title={t('Der Text ist länger als der Hauptindex. Dokumente werden trotzdem vollständig durchsucht, von Berichten nur der Anfang.', 'The text is longer than the main index. Documents are still searched completely, of reports only the beginning.')}>{t('langer Text', 'long text')}</span>}
        </div>
      )}
    </div>
  );
}

/** Liste: zuerst die exakten Treffer, darunter klar abgesetzt die Vorschläge. */
export function HitList({ exact, suggestions, selected }: { exact: SearchHitView[]; suggestions: SearchHitView[]; selected: string | null }) {
  const t = useT();
  type Entry = SearchHitView | { key: string; divider: number };
  const items = useMemo<Entry[]>(() => (suggestions.length ? [...exact, { key: '::suggestions', divider: suggestions.length }, ...suggestions] : exact), [exact, suggestions]);
  return (
    <VirtualList<Entry>
      className="sr-list" items={items} getId={(e) => e.key} estimate={74} label={t('Treffer', 'Hits')}
      onOpen={(e) => { if (!('divider' in e)) selectHit(e.key); }}
      onContextMenu={(e, ev) => { if (!('divider' in e)) { selectHit(e.key); openMenu(ev, hitMenu(e)); } }}
      renderItem={(e) => ('divider' in e ? (
        <div className="sr-divider" role="separator">
          <strong>{t('Meinten Sie?', 'Did you mean?')}</strong>
          <span>{t(`${fmtNum(e.divider)} Einträge mit ähnlicher Schreibweise. Sie sind keine Treffer der Abfrage und zählen nicht mit.`, `${fmtNum(e.divider)} entries with a similar spelling. They are not hits of the query and are not counted.`)}</span>
        </div>
      ) : <HitRow hit={e} selected={e.key === selected} />)}
    />
  );
}

export function HitTable({ hits }: { hits: SearchHitView[] }) {
  const t = useT();
  const columns = useMemo<DataColumn<SearchHitView>[]>(() => [
    { id: 'match', header: t('Fundart', 'Match'), type: 'enum', width: 132, value: (h) => t.bi(matchLabel(h)), cell: (h) => (h.origin === 'exact' && !h.isAi ? t.bi(matchLabel(h)) : <MatchMark hit={h} />) },
    { id: 'title', header: t('Titel', 'Title'), grow: true, minWidth: 240, hideable: false, value: (h) => h.title, cell: (h) => <span className="sr-cell-title"><Marked parts={h.titleParts} /></span> },
    { id: 'kind', header: t('Art', 'Kind'), type: 'enum', width: 104, value: (h) => t.bi(h.kindLabel) },
    { id: 'type', header: t('Typ', 'Type'), type: 'enum', width: 130, value: (h) => typeText(h, t.bi) },
    { id: 'source', header: t('Quelle', 'Source'), type: 'enum', width: 150, value: (h) => h.source },
    { id: 'country', header: t('Land', 'Country'), type: 'enum', width: 72, mono: true, value: (h) => h.country },
    { id: 'place', header: t('Ort', 'Place'), width: 130, value: (h) => h.place },
    { id: 'at', header: t('Datum', 'Date'), type: 'time', width: 138, value: (h) => h.at },
    { id: 'atKind', header: t('Bedeutung des Datums', 'Meaning of the date'), type: 'enum', width: 150, value: (h) => (h.dateLabel ? t.bi(h.dateLabel) : null) },
    { id: 'snippet', header: t('Fundstelle', 'Passage'), width: 320, hidden: true, value: (h) => h.snippetParts.map((p) => p.text).join(''), cell: (h) => <span className="sr-cell-title"><Marked parts={h.snippetParts} /></span> },
    { id: 'refId', header: t('Kennung', 'Id'), width: 200, mono: true, hidden: true, value: (h) => h.refId },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t.locale]);
  return (
    <DataTable
      data={hits} columns={columns} getId={hitId} label={t('Treffer als Tabelle', 'Hits as table')}
      onActive={(h) => selectHit(h.key)} onOpen={(h) => void openHit(h)} rowMenu={(h) => hitMenu(h)}
      rowUnconfirmed={(h) => h.origin === 'suggestion'} rowTone={(h) => (h.origin === 'suggestion' ? 'var(--warn)' : h.isAi ? 'var(--ai)' : null)}
      emptyText={t('Keine Treffer', 'No hits')}
    />
  );
}

/* ── Zeitleiste ───────────────────────────────────────────────────────── */
const BUCKETS = 48;

/** Verteilung der Ereignisse und Meldungen über die Zeit, darunter die Einträge in zeitlicher Folge. */
export function HitTimeline() {
  const t = useT();
  const outcome = useSearch((s) => s.outcome);
  const selected = useSearch((s) => s.selected);
  const [state, setState] = useState<{ input: TimelineInput; hits: Map<string, SearchHitView>; loaded: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let current = true;
    setState(null);
    setError(null);
    loadAllHits().then(
      (all) => { if (current && all) setState({ input: toTimelineInput(all.hits), hits: new Map(all.hits.map((h) => [h.key, h])), loaded: all.hits.length, total: all.total }); },
      (e) => { if (current) setError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { current = false; };
  }, [outcome, tick]);

  const bars = useMemo(() => {
    const range = state?.input.range;
    if (!state || !range) return null;
    const span = Math.max(1, range.to - range.from);
    const counts = Array.from({ length: BUCKETS }, () => ({ event: 0, article: 0 }));
    for (const e of state.input.entries) counts[Math.min(BUCKETS - 1, Math.floor(((e.at - range.from) / span) * BUCKETS))][e.kind === 'event' ? 'event' : 'article']++;
    return { counts, max: Math.max(1, ...counts.map((c) => c.event + c.article)), from: range.from, to: range.to, span };
  }, [state]);

  if (error) return <ErrorState title={t('Suche fehlgeschlagen', 'Search failed')} detail={error} onRetry={() => setTick((n) => n + 1)} />;
  if (!state) return <LoadingState />;
  const { input } = state;
  if (!input.entries.length && !input.undated.length) {
    return <EmptyState title={t('Nichts für die Zeitleiste', 'Nothing for the timeline')} detail={t(`Unter den ${fmtNum(state.loaded)} Treffern ist kein Ereignis und keine Meldung. Objekte, Dokumente und Fälle haben nur ein Bearbeitungsdatum und stehen deshalb nicht auf der Zeitachse.`, `There is no event or news article among the ${fmtNum(state.loaded)} hits. Objects, documents and cases only have a date of change and are therefore not placed on the time axis.`)} />;
  }
  const entries = [...input.entries].reverse();
  return (
    <div className="sr-timeline">
      <p className="sr-timeline-note" role="status">
        {t(`${fmtNum(input.entries.length)} Einträge auf der Achse`, `${fmtNum(input.entries.length)} entries on the axis`)}
        {input.undated.length > 0 && <> · {t(`${fmtNum(input.undated.length)} ohne Ereignis- oder Veröffentlichungszeit`, `${fmtNum(input.undated.length)} without event or publication time`)}</>}
        {input.other > 0 && <> · {t(`${fmtNum(input.other)} Treffer anderer Art nicht dargestellt (nur Bearbeitungsdatum)`, `${fmtNum(input.other)} hits of other kinds not shown (date of change only)`)}</>}
        {state.total > state.loaded && <> · {t(`ausgewertet sind die ersten ${fmtNum(state.loaded)} von ${fmtNum(state.total)} Treffern`, `the first ${fmtNum(state.loaded)} of ${fmtNum(state.total)} hits are evaluated`)}</>}
      </p>
      {bars && (
        <div className="sr-bars" role="img" aria-label={t(`Verteilung von ${fmtDateTime(bars.from)} bis ${fmtDateTime(bars.to)}`, `Distribution from ${fmtDateTime(bars.from)} to ${fmtDateTime(bars.to)}`)}>
          <div className="sr-bars-plot">
            {bars.counts.map((c, i) => (
              <div key={i} className="sr-bar" title={`${fmtDateTime(bars.from + (bars.span / BUCKETS) * i)}: ${c.event} ${t('Ereignisse', 'events')}, ${c.article} ${t('Meldungen', 'articles')}`}>
                <i className="is-article" style={{ height: `${(c.article / bars.max) * 100}%` }} />
                <i className="is-event" style={{ height: `${(c.event / bars.max) * 100}%` }} />
              </div>
            ))}
          </div>
          <div className="sr-bars-axis"><span>{fmtDateTime(bars.from)}</span><span className="sr-legend"><i className="is-event" />{t('Ereigniszeit', 'Event time')}<i className="is-article" />{t('Veröffentlichung', 'Publication')}</span><span>{fmtDateTime(bars.to)}</span></div>
        </div>
      )}
      <div className="sr-timeline-list">
        <VirtualList
          items={entries} getId={(e) => e.id} estimate={30} label={t('Einträge in zeitlicher Folge, neueste zuerst', 'Entries in order of time, newest first')}
          onOpen={(e) => selectHit(e.id)}
          renderItem={(e) => (
            <div className={cx('sr-tl-row', e.id === selected && 'is-selected')}>
              <span className="ui-mono">{fmtDateTime(e.at)}</span>
              <span className={cx('sr-tl-basis', `is-${e.basis}`)}>{e.basis === 'event' ? t('Ereignis', 'Event') : t('Veröffentlicht', 'Published')}</span>
              <span className="ui-truncate">{e.title}</span>
            </div>
          )}
          footer={input.undated.length > 0 ? (
            <div className="sr-undated">
              <strong>{t('Ohne Zeit auf der Achse', 'Without a time on the axis')}</strong>
              {input.undated.map((e) => (
                <button key={e.id} type="button" className="sr-tl-row" onClick={() => selectHit(e.id)}>
                  <span className="ui-mono ui-faint">{e.fetchedAt != null ? `${t('abgerufen', 'fetched')} ${fmtDate(e.fetchedAt)}` : t('keine Angabe', 'not given')}</span>
                  <span className="ui-truncate">{e.title}</span>
                </button>
              ))}
            </div>
          ) : undefined}
        />
      </div>
    </div>
  );
}

/* ── Einzelansicht ────────────────────────────────────────────────────── */
export function HitDetail({ hit }: { hit: SearchHitView | null }) {
  const t = useT();
  if (!hit) return <div className="sr-detail"><EmptyState title={t('Kein Treffer gewählt', 'No hit selected')} detail={t('Ein Klick auf einen Treffer zeigt hier Herkunft, Zeit und Fundstelle. Doppelklick öffnet ihn.', 'Click a hit to see origin, time and passage here. Double-click opens it.')} /></div>;
  const target = openTarget(hit);
  const located = hit.lat != null && hit.lon != null;
  return (
    <div className="sr-detail" data-detail={hit.key}>
      <div className="sr-detail-scroll">
        <header className="sr-detail-head">
          <div className="sr-detail-tags">
            <span className="sr-kind">{t.bi(hit.kindLabel)}</span>
            <MatchMark hit={hit} />
            {hit.origin === 'exact' && !hit.isAi && <Badge tone="accent">{t('Treffer im Originaltext', 'Hit in original text')}</Badge>}
          </div>
          <h3 className="ui-selectable"><Marked parts={hit.titleParts} /></h3>
        </header>
        {hit.snippetParts.length > 0 && (
          <div className={cx('sr-passage', hit.isAi && 'is-ai')}>
            <span className="ui-caps">{hit.isAi ? t('Fundstelle in KI-Text (nicht belegt)', 'Passage in AI text (not evidence)') : t('Fundstelle', 'Passage')}{hit.page != null ? ` · ${t('Seite', 'page')} ${hit.page}` : ''}</span>
            <p className="ui-selectable"><Marked parts={hit.snippetParts} /></p>
          </div>
        )}
        {hit.origin === 'suggestion' && <p className="sr-detail-note">{t('Dieser Eintrag passt nur ungefähr zur Abfrage (ähnliche Schreibweise). Er ist ein Vorschlag und in keiner Trefferzahl enthalten.', 'This entry only roughly matches the query (similar spelling). It is a suggestion and not part of any hit count.')}</p>}
        <div className="sr-detail-facts">
          <KeyValue items={[
            { label: t('Art', 'Kind'), value: t.bi(hit.kindLabel) },
            { label: hit.kind === 'article' ? t('Kategorie', 'Category') : t('Typ', 'Type'), value: typeText(hit, t.bi) },
            { label: hit.kind === 'entity' ? t('Herkunft', 'Origin') : t('Quelle', 'Source'), value: sourceText(hit, t.bi) },
            { label: hit.dateLabel ? t.bi(hit.dateLabel) : t('Datum', 'Date'), mono: true, value: hit.at != null ? fmtDateTime(hit.at) : null },
            { label: t('Land', 'Country'), value: hit.country ? `${countryName(hit.country, t.locale)} (${hit.country})` : null },
            { label: t('Ort', 'Place'), value: hit.place },
            { label: t('Koordinaten', 'Coordinates'), mono: true, value: located ? fmtCoord(hit.lat as number, hit.lon as number) : null },
            { label: t('Kennung', 'Id'), mono: true, value: hit.refId, copy: hit.refId },
          ]} />
        </div>
      </div>
      <footer className="sr-detail-foot">
        <Button size="sm" variant="primary" icon={SquareArrowOutUpRight} disabled={!target} tooltip={target ? undefined : t('Für diese Art von Eintrag gibt es in diesem Build noch keine eigene Ansicht.', 'This build has no dedicated view for this kind of entry yet.')} onClick={() => void openHit(hit)}>{target?.label ?? t('Öffnen', 'Open')}</Button>
        {located && hit.kind !== 'event' && hit.kind !== 'location' && <Button size="sm" icon={MapPin} onClick={() => showHitsOnMap([hit])}>{t('Karte', 'Map')}</Button>}
        {hit.kind === 'entity' && <Button size="sm" icon={Waypoints} onClick={() => showHitsInGraph([hit], hit.title)}>{t('Graph', 'Graph')}</Button>}
        {['entity', 'document', 'article', 'event', 'location', 'report'].includes(hit.kind) && <Button size="sm" icon={FolderPlus} onClick={() => void addHitsToCase([hit])}>{t('Zum Fall', 'To case')}</Button>}
        {['entity', 'document', 'article', 'event', 'case', 'report'].includes(hit.kind) && (
          <Button size="sm" variant="ai" icon={Bot} onClick={() => askAi(t(`Was ist über „${hit.title}“ bekannt?`, `What is known about "${hit.title}"?`), [{ kind: hit.kind as 'entity', id: hit.refId, label: hit.title }])}>{t('KI fragen', 'Ask AI')}</Button>
        )}
        <Button size="sm" variant="ghost" icon={Copy} onClick={() => void copyText(hit.title)}>{t('Titel', 'Title')}</Button>
      </footer>
    </div>
  );
}
