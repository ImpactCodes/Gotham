/** Vom Feedeintrag zur gespeicherten Meldung: normalisieren, Dubletten erkennen, gruppieren, einordnen. */
import { bus } from '@/core/bus';
import type { Row } from '@/core/contracts';
import { db } from '@/core/db';
import { loadGazetteer, type FeedItem } from '@/core/parse';
import { rpc } from '@/core/rpc';
import { detectAgencies } from './agency';
import { categorize, IMPORTANT_ORIGINS, priorityOf } from './categories';
import { ClusterIndex, countIndependent, type ClusterInput } from './cluster';
import { feedById } from './feeds';
import { cleanText, normalizeUrl, sha1 } from './normalize';
import { placeOf } from './place';
import type { ArticleRow, NewsFeed } from './types';

const HOUR = 3_600_000;
const FUTURE_TOLERANCE_MS = 15 * 60_000;
const CORPUS_MS = 48 * HOUR;
const MAX_ITEMS = 200;
const SUMMARY_CHARS = 1200;

/**
 * Die Tabelle verlangt ein Datum. Fehlt es, steht dort wie im Rust-Kern der Abrufzeitpunkt; bei bekanntem Datum sorgt
 * `toArticle` dafür, dass beide Werte nie gleich sind.
 */
export const isDateUnknown = (a: Pick<ArticleRow, 'published_at' | 'fetched_at'>) => a.published_at === a.fetched_at;

export interface Draft { row: ArticleRow; tags: string[]; publishedAt: number | null }

/** Braucht das geladene Ortsverzeichnis. `null`, wenn Titel oder Adresse fehlen. Daten in der Zukunft gelten als unbekannt. */
export async function toArticle(item: FeedItem, feed: NewsFeed, fetchedAt: number): Promise<Draft | null> {
  const title = cleanText(item.title);
  const url = item.url ? normalizeUrl(item.url, feed.url) : null;
  if (!title || !url) return null;
  const summary = cleanText(item.summary);
  const t = item.publishedAt;
  const publishedAt = t == null || !Number.isFinite(t) || t <= 0 || t > fetchedAt + FUTURE_TOLERANCE_MS ? null : Math.min(t, fetchedAt);
  const place = placeOf(feed, title);
  return {
    tags: item.categories, publishedAt,
    row: {
      id: await sha1(url), feed_id: feed.id, publisher: feed.publisher, title,
      summary: summary ? (summary.length > SUMMARY_CHARS ? `${summary.slice(0, SUMMARY_CHARS).trimEnd()}…` : summary) : null,
      url, published_at: publishedAt ?? fetchedAt, fetched_at: publishedAt === fetchedAt ? fetchedAt + 1 : fetchedAt,
      scope: feed.scope, category: categorize(feed, title), lang: feed.lang,
      region: place.region, country: place.country, lat: place.lat, lon: place.lon, place: place.name,
      priority: priorityOf({ title, tags: item.categories, publishedAt }, fetchedAt).level,
      cluster_id: null, agency: detectAgencies(`${title}\n${summary}`, item.author).join(',') || null,
    },
  };
}

export const toClusterInput = (r: ArticleRow): ClusterInput => ({
  id: r.id, publisher: r.publisher, title: r.title, summary: r.summary, lang: r.lang,
  publishedAt: isDateUnknown(r) ? null : r.published_at, place: r.place, agency: r.agency, group: feedById(r.feed_id)?.group ?? null,
});

export class NewsIngest {
  private index = new ClusterIndex();
  private loaded: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      await loadGazetteer();
      const rows = await db.list<ArticleRow>('news_articles', {
        where: [['published_at', '>=', Date.now() - CORPUS_MS]], orderBy: [{ col: 'published_at' }], limit: 30_000,
      });
      for (const r of rows) if (!feedById(r.feed_id)?.notices) this.index.insert(toClusterInput(r), r.cluster_id ?? r.id, r.fetched_at);
    })().catch((e) => { this.loaded = null; throw e; });
    return this.loaded;
  }

  /** Läuft nacheinander, damit gleichzeitig eintreffende Feeds dieselbe Gruppe finden. Liefert die Zahl neuer Meldungen. */
  store(items: FeedItem[], feed: NewsFeed, fetchedAt: number, maxAgeMs: number): Promise<number> {
    const run = this.queue.then(() => this.process(items, feed, fetchedAt, maxAgeMs));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async process(items: FeedItem[], feed: NewsFeed, fetchedAt: number, maxAgeMs: number): Promise<number> {
    await this.load();
    this.index.prune(Date.now() - CORPUS_MS);
    const newest = [...items].sort((a, b) => (b.publishedAt ?? Infinity) - (a.publishedAt ?? Infinity)).slice(0, feed.maxItems ?? MAX_ITEMS);
    const drafts = new Map<string, Draft>();
    for (const item of newest) {
      const d = await toArticle(item, feed, fetchedAt);
      // Ältere Meldungen würde die Aufbewahrungsregel sofort wieder löschen
      if (d && !drafts.has(d.row.id) && (d.publishedAt == null || fetchedAt - d.publishedAt < maxAgeMs)) drafts.set(d.row.id, d);
    }
    if (!drafts.size) return 0;
    const known = new Map((await db.list<ArticleRow>('news_articles', { where: [['id', 'in', [...drafts.keys()]]], limit: drafts.size })).map((r) => [r.id, r]));

    const writes: Row[] = [];
    const fresh: ArticleRow[] = [];
    const touched = new Set<string>();
    const sorted = [...drafts.values()].sort((a, b) => a.row.published_at - b.row.published_at);
    for (const d of sorted) {
      const old = known.get(d.row.id);
      if (old) {
        const change = changesOf(old, d, feed);
        if (change) writes.push({ id: old.id, url: old.url, title: old.title, ...change });
        continue;
      }
      d.row.cluster_id = !feed.notices && d.row.published_at >= Date.now() - CORPUS_MS ? this.index.assign(toClusterInput(d.row), fetchedAt) : d.row.id;
      touched.add(d.row.cluster_id);
      fresh.push(d.row);
    }
    try {
      const raised = await this.raise(touched, fresh);
      if (!fresh.length && !writes.length) return 0;
      const { inserted, insertedIds } = await rpc('news.upsert_many', { articles: [...fresh, ...raised, ...writes] });
      if (insertedIds.length) bus.emit('news:new', { ids: insertedIds });
      if (writes.length || raised.length) bus.emit('data:changed', { table: 'news_articles' });
      return inserted;
    } catch (e) {
      // Nicht gespeicherte Meldungen dürfen beim nächsten Abruf nicht als bekannt gelten
      for (const r of fresh) this.index.remove(r.id);
      throw e;
    }
  }

  /** Hebt Gruppen mit mehreren unabhängigen Quellen auf „wichtig", auch deren schon gespeicherte Meldungen. */
  private async raise(clusterIds: Set<string>, fresh: ArticleRow[]): Promise<Row[]> {
    const own = new Set(fresh.map((r) => r.id));
    const stored: string[] = [];
    for (const id of clusterIds) {
      const members = this.index.inputs(id);
      if (members.length < IMPORTANT_ORIGINS || countIndependent(members) < IMPORTANT_ORIGINS) continue;
      for (const r of fresh) if (r.cluster_id === id) r.priority = Math.max(r.priority, 1);
      stored.push(...members.filter((m) => !own.has(m.id)).map((m) => m.id));
    }
    if (!stored.length) return [];
    // Der Kern verlangt auch bei Teiländerungen Titel und Adresse
    const rows = await db.list<ArticleRow>('news_articles', { where: [['id', 'in', stored], ['priority', '=', 0]], limit: stored.length });
    return rows.map((r) => ({ id: r.id, url: r.url, title: r.title, priority: 1 }));
  }
}

function changesOf(old: ArticleRow, d: Draft, feed: NewsFeed): Row | null {
  const { row } = d;
  const out: Row = {};
  const sameFeed = old.feed_id === row.feed_id;
  if (sameFeed && row.title !== old.title) out.title = row.title;
  if (row.summary && (sameFeed ? row.summary !== old.summary : !old.summary)) out.summary = row.summary;
  if (isDateUnknown(old) && d.publishedAt != null) Object.assign(out, { published_at: row.published_at, fetched_at: row.fetched_at });
  if (row.agency && !old.agency) out.agency = row.agency;
  if (!feed.general && feedById(old.feed_id)?.general) Object.assign(out, { feed_id: feed.id, category: row.category, region: old.region ?? row.region, country: old.country ?? row.country });
  if (old.lat == null && row.lat != null) Object.assign(out, { lat: row.lat, lon: row.lon, place: row.place });
  if (row.priority === 2 && old.priority < 2) out.priority = 2;
  return Object.keys(out).length ? out : null;
}
