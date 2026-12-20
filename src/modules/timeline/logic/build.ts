import type { Row, TableName } from '@/core/contracts';
import { db } from '@/core/db';
import { rpc } from '@/core/rpc';
import {
  articleEntry, caseItemEntry, claimEntry, condense, eventEntry, isPlaced, relationEntry,
  type Mark, type PlacedEntry, type TimelineEntry,
} from './model';

/** Halboffen: `from` gehört dazu, `to` nicht. */
export interface TimeRange { from: number; to: number }
export interface TimelineOptions {
  /** Standard: Ereignisse und Nachrichten, dazu der Fall, wenn `caseId` gesetzt ist */
  include?: { events?: boolean; news?: boolean };
  /** Ereignisse nur aus diesen Ebenen */
  layerIds?: string[];
  caseId?: string;
  /** Höchstzahl geladener Einträge je Quelle (neueste zuerst); das Histogramm zählt immer alle */
  limit?: number;
  buckets?: number;
  /** Höchstzahl Markierungen je Spur */
  marksPerLane?: number;
}

/** `news` zählt Meldungen: Veröffentlichungen mit gemeinsamer Herkunft (cluster_id) gelten je Abschnitt als eine. */
export interface Bucket { t: number; events: number; news: number; caseItems: number; total: number }
export interface Lane { id: string; kind: 'layer' | 'news' | 'case'; key: string; count: number; marks: Mark[] }
export type TimelinePart = 'events' | 'news' | 'case';

export interface Timeline {
  range: TimeRange;
  bucketMs: number;
  histogram: Bucket[];
  lanes: Lane[];
  entries: PlacedEntry[];
  /** Ohne Ereignis- und Veröffentlichungszeit: gehören in eine eigene Liste, nicht auf die Achse. */
  undated: TimelineEntry[];
  /** Gesetzt, wenn eine Quelle mehr Einträge hat als geladen: ältester geladener Zeitpunkt. */
  loadedFrom: Partial<Record<TimelinePart, number>>;
  /** Ausgefallene Teile; die übrigen sind trotzdem gültig. */
  errors: Partial<Record<TimelinePart, Error>>;
}

interface Part { entries: TimelineEntry[]; counts?: { t: number; n: number }[]; loadedFrom?: number }

/** Ohne Ereignis- und Veröffentlichungszeit: kein Platz auf der Achse. Der Kern führt solche Zeilen unter ihrer ersten Sichtung. */
const isUndatedRow = (r: Row) => r.event_time == null && r.published_at == null;

async function loadEvents({ from, to }: TimeRange, buckets: number, limit: number, layerIds?: string[]): Promise<Part> {
  const [rows, counts] = await Promise.all([
    rpc('events.query', { from, to: to - 1, layerIds, limit }),
    rpc('events.histogram', { from, to, buckets, layerIds }), // zählt nur Ereignisse mit eigener Zeit
  ]);
  const complete = rows.length < limit;
  const undated = complete ? rows.filter(isUndatedRow) : await db.list('events', {
    where: [
      ['event_time', 'isnull'], ['published_at', 'isnull'], ['first_seen_at', '>=', from], ['first_seen_at', '<', to],
      ...(layerIds ? [['layer_id', 'in', layerIds] as [string, 'in', string[]]] : []),
    ],
    orderBy: [{ col: 'first_seen_at', desc: true }], limit: 50_000,
  });
  const dated = rows.filter((r) => !isUndatedRow(r)).map(eventEntry);
  return {
    entries: [...dated, ...undated.slice(0, limit).map(eventEntry)], counts,
    loadedFrom: complete ? undefined : Math.min(...rows.map((r) => r.event_time ?? r.published_at ?? r.first_seen_at ?? r.fetched_at)),
  };
}

async function loadNews({ from, to }: TimeRange, bucketMs: number, limit: number): Promise<Part> {
  const [rows, volume] = await Promise.all([
    db.list('news_articles', {
      where: [['published_at', '>=', from], ['published_at', '<', to]], orderBy: [{ col: 'published_at', desc: true }], limit,
    }),
    rpc('news.volume', { from, to, bucketMs, byCountry: false }),
  ]);
  return {
    // Die Achse zählt Meldungen, nicht Veröffentlichungen: dieselbe Agenturmeldung in zehn Zeitungen ist eine (Befund 10).
    entries: rows.map(articleEntry), counts: volume.map((v) => ({ t: v.t, n: v.stories })),
    loadedFrom: rows.length < limit ? undefined : rows.at(-1)?.published_at,
  };
}

const byIds = async (table: TableName, ids: string[]): Promise<Row[]> =>
  (ids.length ? db.list(table, { where: [['id', 'in', ids.slice(0, 10_000)]], limit: 10_000 }) : []);

/** Alle Einträge eines Falls, auch außerhalb des Zeitraums (gefiltert wird später). */
async function loadCase(caseId: string): Promise<TimelineEntry[]> {
  const items = await db.list('case_items', { where: [['case_id', '=', caseId]], limit: 10_000 });
  const refs = (kind: string) => items.filter((i) => i.kind === kind && i.ref_id).map((i) => i.ref_id as string);
  const [events, articles, claims, graph] = await Promise.all([
    byIds('events', refs('event')), byIds('news_articles', refs('article')),
    db.list('claims', { where: [['case_id', '=', caseId], ['status', '!=', 'rejected']], limit: 10_000 }),
    rpc('graph.case', { caseId }),
  ]);
  const names = new Map(graph.nodes.map((n) => [n.id, n.name]));
  const found = new Set([...events, ...articles].map((r) => r.id));
  const out = [
    ...events.map(eventEntry), ...articles.map(articleEntry),
    ...claims.map(claimEntry),
    ...graph.edges
      .filter((e) => e.valid_from != null || e.valid_to != null)
      .map((e) => relationEntry(e, `${names.get(e.from_id)} – ${e.label || e.type} – ${names.get(e.to_id)}`)),
    ...items.filter((i) => !found.has(i.ref_id)).map(caseItemEntry),
  ];
  for (const e of out) e.inCase = true;
  return out;
}

/** Baut die Zeitleiste für einen Zeitraum. Fällt ein Teil aus, steht er in `errors`; fallen alle aus, wird geworfen. */
export async function buildTimeline(range: TimeRange, opts: TimelineOptions = {}): Promise<Timeline> {
  const from = Math.floor(range.from);
  const to = Math.ceil(range.to);
  if (!(to > from)) throw new Error('Zeitraum ist leer');
  const buckets = Math.min(1000, Math.max(1, Math.floor(opts.buckets ?? 120)));
  const bucketMs = Math.ceil((to - from) / buckets); // wie events.histogram im Kern
  const limit = opts.limit ?? 5000;
  const r = { from, to };

  const jobs: [TimelinePart, Promise<Part>][] = [];
  if (opts.include?.events ?? true) jobs.push(['events', loadEvents(r, buckets, limit, opts.layerIds)]);
  if (opts.include?.news ?? true) jobs.push(['news', loadNews(r, bucketMs, limit)]);
  if (opts.caseId) jobs.push(['case', loadCase(opts.caseId).then((entries) => ({ entries }))]);

  const result: Timeline = {
    range: r, bucketMs, lanes: [], entries: [], undated: [], loadedFrom: {}, errors: {},
    histogram: Array.from({ length: buckets }, (_, i) => ({ t: from + i * bucketMs, events: 0, news: 0, caseItems: 0, total: 0 })),
  };
  const all = new Map<string, TimelineEntry>();
  const bucketAt = (t: number) => result.histogram[Math.floor((t - from) / bucketMs)];
  const inRange = (t: number) => t >= from && t < to;

  const settled = await Promise.allSettled(jobs.map(([, p]) => p));
  const loaded = (part: TimelinePart) => settled[jobs.findIndex(([p]) => p === part)]?.status === 'fulfilled';
  settled.forEach((s, i) => {
    const part = jobs[i][0];
    if (s.status === 'rejected') {
      result.errors[part] = s.reason instanceof Error ? s.reason : new Error(String(s.reason));
      return;
    }
    const { entries, counts, loadedFrom } = s.value;
    if (loadedFrom != null) result.loadedFrom[part] = loadedFrom;
    for (const c of counts ?? []) {
      const b = bucketAt(c.t);
      if (b) b[part === 'news' ? 'news' : 'events'] += c.n;
    }
    for (const e of entries) {
      const known = all.get(e.id);
      if (known) { known.inCase ||= e.inCase; continue; }
      if (e.at != null && !inRange(e.at)) continue;
      all.set(e.id, e);
      // Ereignisse und Nachrichten hat der Kern bereits gezählt, sofern diese Teile geladen wurden
      const counted = part !== 'case' || (e.kind === 'event' ? loaded('events') && (opts.layerIds?.includes(e.row.layer_id) ?? true)
        : e.kind === 'article' && loaded('news'));
      if (!counted && e.at != null) bucketAt(e.at).caseItems++;
    }
  });
  if (jobs.length && Object.keys(result.errors).length === jobs.length) throw Object.values(result.errors)[0];

  for (const b of result.histogram) b.total = b.events + b.news + b.caseItems;
  const list = [...all.values()];
  result.entries = list.filter(isPlaced).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  result.undated = list.filter((e) => e.at == null).sort((a, b) => (b.fetchedAt ?? 0) - (a.fetchedAt ?? 0) || (a.id < b.id ? -1 : 1));
  result.lanes = toLanes(result.entries, from, to, opts.marksPerLane ?? 80);
  return result;
}

const KIND_ORDER = { case: 0, layer: 1, news: 2 } as const;

/** Spuren nach Kategorie: Fall zuerst, dann Ebenen, dann Nachrichten; innerhalb nach Anzahl. */
export function toLanes(entries: PlacedEntry[], from: number, to: number, marksPerLane: number): Lane[] {
  const byLane = new Map<string, PlacedEntry[]>();
  for (const e of entries) {
    if (e.at < from || e.at >= to) continue;
    const list = byLane.get(e.lane);
    if (list) list.push(e);
    else byLane.set(e.lane, [e]);
  }
  return [...byLane].map(([id, list]): Lane => {
    const sep = id.indexOf(':');
    return { id, kind: id.slice(0, sep) as Lane['kind'], key: id.slice(sep + 1), count: list.length, marks: condense(list, from, to, marksPerLane) };
  }).sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.count - a.count || (a.id < b.id ? -1 : 1));
}

/** Ältester gespeicherter Zeitpunkt, Grenze für „Alle" und die Wiedergabe. null = noch nichts gespeichert. */
export async function earliestStored(): Promise<number | null> {
  const first = (table: 'events' | 'news_articles', col: string) =>
    db.list(table, { where: [[col, 'notnull']], orderBy: [{ col }], limit: 1 }).then((r) => r[0]?.[col] as number | undefined);
  const times = await Promise.all([first('events', 'event_time'), first('events', 'published_at'), first('news_articles', 'published_at')]);
  const known = times.filter((t) => t != null);
  return known.length ? Math.min(...known) : null;
}
