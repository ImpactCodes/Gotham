/**
 * Nachrichtenarchiv: gespeicherte Artikel nach Zeitraum, Region, Kategorie und Quelle, dazu Volltextsuche des Kerns.
 * Jede Zeile ist ein Artikel; die Gruppe dazu erscheint rechts in der Detailansicht.
 */
import './news.css';
import { useEffect, useMemo, useRef } from 'react';
import { Copy, ExternalLink, FilterX, PictureInPicture2, RefreshCw } from 'lucide-react';
import { create } from 'zustand';
import { bus } from '@/core/bus';
import type { Where } from '@/core/contracts';
import { db } from '@/core/db';
import { saveText, toCsv } from '@/core/export';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { getSetting } from '@/core/settings';
import { toast, type MenuItem } from '@/core/store';
import { tr } from '@/core/i18n';
import { Button, DataTable, IconButton, MultiSelect, SearchField, Segmented, Select, TextInput, useNow, type DataColumn, type Option } from '@/ui';
import { allFeeds, CATEGORIES, categoryLabel, present, type ArticleRow, type NewsArticle } from './logic';
import { copyLink, openOriginal, openReport } from './actions';
import { LevelBadge, WhenText } from './parts';
import { levelLabel, levelOfArticle, scopeShort, shortSource } from './present';
import { selectReport } from './state';

type Range = '24h' | '7d' | '30d' | 'all' | 'custom';
interface ArchiveFilter { text: string; range: Range; from: string; to: string; region: string; categories: string[]; publishers: string[] }
const EMPTY: ArchiveFilter = { text: '', range: '7d', from: '', to: '', region: 'all', categories: [], publishers: [] };
const PAGE = 400;
const SEARCH_LIMIT = 500;
const DAY = 86_400_000;

interface ArchiveState {
  filter: ArchiveFilter;
  rows: NewsArticle[];
  /** Fundstellen der Volltextsuche je Artikel, Treffer zwischen \u0001 und \u0002 */
  snippets: Record<string, string>;
  /** Artikel, die zum Filter passen; null, solange unbekannt */
  total: number | null;
  /** Die Suche hat mehr Treffer als geladen werden */
  capped: boolean;
  fuzzy: number;
  loading: boolean;
  error: string | null;
  done: boolean;
}
/** Außerhalb der Komponente, damit Filter und Treffer beim Wechsel der Reiter erhalten bleiben */
const useArchive = create<ArchiveState>(() => ({ filter: EMPTY, rows: [], snippets: {}, total: null, capped: false, fuzzy: 0, loading: true, error: null, done: false }));

function bounds(f: ArchiveFilter, now = Date.now()): { from?: number; to?: number } {
  if (f.range === 'all') return {};
  if (f.range === 'custom') {
    const from = f.from ? new Date(`${f.from}T00:00:00`).getTime() : NaN;
    const to = f.to ? new Date(`${f.to}T00:00:00`).getTime() + DAY : NaN;
    return { from: Number.isFinite(from) ? from : undefined, to: Number.isFinite(to) ? to : undefined };
  }
  return { from: now - { '24h': DAY, '7d': 7 * DAY, '30d': 30 * DAY }[f.range] };
}

function whereOf(f: ArchiveFilter): Where[] {
  const where: Where[] = [];
  const { from, to } = bounds(f);
  if (from !== undefined) where.push(['published_at', '>=', from]);
  if (to !== undefined) where.push(['published_at', '<', to]);
  if (f.region.startsWith('scope:')) where.push(['scope', '=', f.region.slice(6)]);
  else if (f.region.startsWith('region:')) where.push(['region', '=', f.region.slice(7)]);
  if (f.categories.length) where.push(['category', 'in', f.categories]);
  if (f.publishers.length) where.push(['publisher', 'in', f.publishers]);
  return where;
}

let run = 0;
/** Lädt die erste Seite neu oder hängt die nächste an. */
async function load(more = false): Promise<void> {
  const state = useArchive.getState();
  if (more && (state.loading || state.done || state.filter.text.trim())) return;
  const id = ++run;
  const f = state.filter;
  const text = f.text.trim();
  useArchive.setState({ loading: true, error: null });
  try {
    const where = whereOf(f);
    let rows: ArticleRow[];
    let patch: Partial<ArchiveState>;
    if (text) {
      const { from, to } = bounds(f);
      const res = await rpc('search.query', { text, kinds: ['article'], limit: SEARCH_LIMIT, after: from, before: to, fuzzy: getSetting('search.fuzzy'), includeAi: false, tzOffsetMin: -new Date().getTimezoneOffset() });
      const hits = res.hits.filter((h) => h.kind === 'article');
      const ids = hits.map((h) => h.refId);
      rows = ids.length ? await db.list<ArticleRow>('news_articles', { where: [['id', 'in', ids], ...where], orderBy: [{ col: 'published_at', desc: true }], limit: SEARCH_LIMIT }) : [];
      const kept = new Set(rows.map((r) => r.id));
      patch = {
        snippets: Object.fromEntries(hits.map((h) => [h.refId, h.snippet])), total: rows.length, done: true,
        capped: res.total + res.fuzzyTotal > hits.length, fuzzy: hits.filter((h) => h.fuzzy && kept.has(h.refId)).length,
      };
    } else {
      const offset = more ? state.rows.length : 0;
      const [page, total] = await Promise.all([
        db.list<ArticleRow>('news_articles', { where, orderBy: [{ col: 'published_at', desc: true }], limit: PAGE, offset }),
        more && state.total != null ? state.total : db.count('news_articles', where),
      ]);
      rows = page;
      patch = { snippets: {}, total, done: page.length < PAGE, capped: false, fuzzy: 0 };
    }
    if (id !== run) return;
    const now = Date.now();
    const next = rows.map((r) => present(r, now));
    useArchive.setState({ ...patch, rows: more && !text ? [...state.rows, ...next] : next, loading: false });
  } catch (e) {
    if (id === run) useArchive.setState({ loading: false, error: e instanceof Error ? e.message : String(e) });
  }
}

const groupOf = (a: NewsArticle) => a.cluster_id ?? a.id;

/** Export der Ansicht (Strg+E): die geladenen Artikel des Archivs mit den gesetzten Filtern als CSV. */
export async function exportArchive(): Promise<void> {
  if (!useArchive.getState().rows.length && !useArchive.getState().done) await load();
  const { rows } = useArchive.getState();
  if (!rows.length) return void toast('info', tr('Das Archiv enthält für diese Filter keine Artikel.', 'The archive holds no articles for these filters.'));
  const iso = (t: number) => new Date(t).toISOString();
  const csv = toCsv(rows.map((a) => ({
    veroeffentlicht: a.dateUnknown ? '' : iso(a.published_at), abgerufen: iso(a.fetched_at), quelle: a.publisher, agentur: a.agency ?? '', feed: a.feed?.name ?? a.feed_id,
    bereich: a.scope, kategorie: categoryLabel(a.category), region: a.region ?? '', land: a.country ?? '', ort: a.place ?? '', lat: a.lat ?? '', lon: a.lon ?? '',
    prioritaet: levelLabel(levelOfArticle(a)), titel: a.title, zusammenfassung: a.summary ?? '', adresse: a.url, gruppe: groupOf(a),
  })));
  await saveText(`nachrichtenarchiv-${iso(Date.now()).slice(0, 10)}.csv`, csv);
}

const regionNames = new Map<string, Intl.DisplayNames>();
/** Ländername statt ISO-Kürzel; unbekannte Kürzel bleiben, wie sie sind. */
function countryName(code: string | null, locale: string): string | null {
  if (!code) return null;
  let names = regionNames.get(locale);
  if (!names) { names = new Intl.DisplayNames([locale], { type: 'region', fallback: 'code' }); regionNames.set(locale, names); }
  try { return names.of(code.toUpperCase()) ?? code; } catch { return code; }
}

function articleMenu(a: NewsArticle, t: (de: string, en: string) => string): MenuItem[] {
  return [
    { label: t('Original öffnen', 'Open original'), icon: ExternalLink, run: () => openOriginal(a) },
    { label: t('Link kopieren', 'Copy link'), icon: Copy, run: () => void copyLink(a.url) },
    { separator: true },
    { label: t('Alle Berichte zur Meldung in eigenem Fenster', 'All articles on this report in a separate window'), icon: PictureInPicture2, run: () => openReport(groupOf(a), true) },
  ];
}

/** Fundstelle mit hervorgehobenen Treffern; die Markierungen des Kerns werden zu Elementen, nie zu HTML. */
function Snippet({ text }: { text: string }) {
  const parts = text.split(/[\u0001\u0002]/);
  return <span className="nw-hit">{parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}</span>;
}

/** Überschrift; steht der Treffer der Suche nur im Text, folgt die Fundstelle. */
function TitleCell({ title, snippet }: { title: string; snippet?: string }) {
  if (!snippet || !snippet.includes('\u0001')) return <span>{title}</span>;
  const plain = snippet.replace(/[\u0001\u0002]/g, '').trim();
  if (plain === title.trim()) return <span><Snippet text={snippet} /></span>;
  return <span>{title} <span className="ui-faint">· <Snippet text={snippet} /></span></span>;
}

export default function Archive() {
  const t = useT();
  const now = useNow(60_000);
  const { filter, rows, snippets, total, capped, fuzzy, loading, error, done } = useArchive();
  const first = useRef(true);
  const searching = !!filter.text.trim();
  const set = (patch: Partial<ArchiveFilter>) => useArchive.setState({ filter: { ...filter, ...patch } });

  // Tippen in der Suche wartet kurz, alle anderen Filter wirken sofort
  const key = JSON.stringify({ ...filter, text: undefined });
  useEffect(() => { void load(); }, [key]);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const id = setTimeout(() => void load(), 320);
    return () => clearTimeout(id);
  }, [filter.text]);
  // Neue Meldungen nur nachladen, solange die erste Seite gezeigt wird: Wer weiter unten liest, soll nicht springen
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      const s = useArchive.getState();
      if (s.rows.length > PAGE || s.filter.text.trim()) return;
      timer ??= setTimeout(() => { timer = undefined; void load(); }, 2500);
    };
    const off = [bus.on('news:new', later), bus.on('data:changed', ({ table }) => { if (table === '*') later(); })];
    return () => { clearTimeout(timer); off.forEach((stop) => stop()); };
  }, []);

  const feeds = useMemo(() => allFeeds(), []);
  const regions = useMemo<Option[]>(() => {
    const states = [...new Set(feeds.map((f) => f.region).filter((r): r is string => !!r && !r.includes('/')))].sort((a, b) => a.localeCompare(b, 'de'));
    return [
      { value: 'all', label: t('Alle Regionen', 'All regions') },
      { value: 'scope:DE', label: t('Deutschland', 'Germany') },
      { value: 'scope:WORLD', label: t('Welt', 'World') },
      ...states.map((s) => ({ value: `region:${s}`, label: s, group: t('Bundesland', 'Federal state') })),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feeds, t.locale]);
  const categories = useMemo<Option[]>(() => CATEGORIES.map((c) => ({ value: c.id, label: categoryLabel(c.id) })), [t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const publishers = useMemo<Option[]>(
    () => [...new Set(feeds.map((f) => f.publisher))].sort((a, b) => a.localeCompare(b, 'de')).map((p) => ({ value: p, label: p })),
    [feeds],
  );

  const columns = useMemo<DataColumn<NewsArticle>[]>(() => [
    {
      id: 'published', header: t('Veröffentlicht', 'Published'), type: 'time', width: 140, mono: true, hideable: false,
      value: (a) => a.published_at, cell: (a) => <WhenText article={a} now={now} />,
    },
    { id: 'source', header: t('Quelle', 'Source'), type: 'enum', width: 124, value: (a) => a.publisher, format: shortSource, cell: (a) => <span title={a.publisher}>{shortSource(a.publisher)}</span> },
    { id: 'scope', header: t('Bereich', 'Scope'), type: 'enum', width: 98, value: (a) => a.scope, format: scopeShort, mono: true },
    { id: 'category', header: t('Kategorie', 'Category'), type: 'enum', width: 142, value: (a) => a.category, format: categoryLabel },
    { id: 'place', header: t('Ort, Region', 'Place, region'), width: 160, value: (a) => [a.place, a.region].filter(Boolean).join(', ') || countryName(a.country, t.locale) },
    {
      id: 'title', header: t('Überschrift', 'Headline'), grow: true, minWidth: 260, hideable: false, value: (a) => a.title,
      cell: (a) => (
        <span className="nw-cell-title">
          {levelOfArticle(a) > 0 && <LevelBadge level={levelOfArticle(a)} />}
          <TitleCell title={a.title} snippet={snippets[a.id]} />
        </span>
      ),
    },
    { id: 'priority', header: t('Priorität', 'Priority'), type: 'enum', width: 104, hidden: true, value: (a) => String(levelOfArticle(a)), format: (v: string) => levelLabel(Number(v) as 0 | 1 | 2) },
    { id: 'agency', header: t('Agentur', 'Agency'), type: 'enum', width: 110, hidden: true, value: (a) => a.agency?.split(',').filter(Boolean) ?? [] },
    { id: 'fetched', header: t('Abgerufen', 'Retrieved'), type: 'time', width: 140, mono: true, hidden: true, value: (a) => a.fetched_at },
    { id: 'feed', header: 'Feed', type: 'enum', width: 180, hidden: true, value: (a) => a.feed?.name ?? a.feed_id },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t.locale, snippets, Math.floor(now / 3_600_000)]);

  const changed = JSON.stringify(filter) !== JSON.stringify(EMPTY);
  return (
    <div className="nw-room-pane" data-archive>
      <div className="nw-filters" role="search" aria-label={t('Archiv filtern', 'Filter archive')}>
        <SearchField
          value={filter.text} onChange={(text) => set({ text })} loading={loading && searching}
          label={t('Archiv durchsuchen', 'Search archive')} placeholder={t('Suche: Wörter, "Phrase", -ausschließen, wort*', 'Search: words, "phrase", -exclude, word*')}
          onSubmit={() => void load()}
        />
        <span className="nw-filter-group">
          <span>{t('Zeitraum', 'Period')}</span>
          <Segmented<Range>
            size="sm" label={t('Zeitraum', 'Period')} value={filter.range} onChange={(range) => set({ range })}
            options={[{ value: '24h', label: '24 h' }, { value: '7d', label: t('7 T', '7 d') }, { value: '30d', label: t('30 T', '30 d') }, { value: 'all', label: t('Alle', 'All') }, { value: 'custom', label: t('Von–bis', 'From–to') }]}
          />
          {filter.range === 'custom' && (
            <>
              <TextInput type="date" aria-label={t('Von', 'From')} value={filter.from} max={filter.to || undefined} onChange={(from) => set({ from })} />
              <TextInput type="date" aria-label={t('Bis', 'To')} value={filter.to} min={filter.from || undefined} onChange={(to) => set({ to })} />
            </>
          )}
        </span>
        <Select size="sm" label={t('Region', 'Region')} options={regions} value={filter.region} onChange={(region) => set({ region })} />
        <MultiSelect size="sm" label={t('Kategorie', 'Category')} placeholder={t('Alle Kategorien', 'All categories')} options={categories} value={filter.categories} onChange={(v) => set({ categories: v })} />
        <MultiSelect size="sm" label={t('Quelle', 'Source')} placeholder={t('Alle Quellen', 'All sources')} options={publishers} value={filter.publishers} onChange={(v) => set({ publishers: v })} />
        {changed && <Button size="sm" variant="ghost" icon={FilterX} onClick={() => useArchive.setState({ filter: EMPTY })}>{t('Zurücksetzen', 'Reset')}</Button>}
        <span className="ui-spacer" />
        <IconButton size="sm" icon={RefreshCw} loading={loading} label={t('Archiv neu lesen', 'Re-read archive')} onClick={() => void load()} />
      </div>
      <div className="nw-archive-table">
        <DataTable
          hideToolbar data={rows} columns={columns} getId={(a) => a.id} label={t('Nachrichtenarchiv', 'News archive')}
          loading={loading} error={error} onRetry={() => void load()}
          emptyText={searching || changed ? t('Kein Artikel passt zu Suche und Filtern', 'No article matches search and filters') : t('Im Archiv liegen noch keine Meldungen', 'The archive holds no reports yet')}
          onActive={(a) => selectReport(groupOf(a))} onOpen={(a) => openReport(groupOf(a), true)}
          rowMenu={(a) => articleMenu(a, t)}
          rowTone={(a) => (levelOfArticle(a) === 2 ? 'var(--critical)' : levelOfArticle(a) === 1 ? 'var(--warn)' : null)}
          total={total ?? undefined} onEndReached={done || searching ? undefined : () => void load(true)}
          footer={(
            <div className="nw-archive-foot" role="status">
              <span><b>{fmtNum(rows.length)}</b> {t('Artikel geladen', 'articles loaded')}{total != null && total > rows.length ? t(` von ${fmtNum(total)}`, ` of ${fmtNum(total)}`) : ''}</span>
              <span>{t('in', 'in')} <b>{fmtNum(new Set(rows.map(groupOf)).size)}</b> {t('Meldungen (Gruppen)', 'reports (groups)')}</span>
              {searching && fuzzy > 0 && <span>{t(`davon ${fmtNum(fuzzy)} ähnliche Schreibweise`, `${fmtNum(fuzzy)} of them similar spelling`)}</span>}
              {capped && <span className="ui-faint">{t(`Suche auf ${SEARCH_LIMIT} Treffer begrenzt, bitte eingrenzen`, `Search limited to ${SEARCH_LIMIT} hits, please narrow down`)}</span>}
              <span className="ui-spacer" />
              <span className="ui-faint">{t('Klick: Details rechts · Doppelklick: eigenes Fenster', 'Click: details on the right · double click: separate window')}</span>
            </div>
          )}
        />
      </div>
    </div>
  );
}
