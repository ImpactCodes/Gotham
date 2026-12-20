/** Lesezugriff auf gespeicherte Meldungen. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { bus } from '@/core/bus';
import type { Where } from '@/core/contracts';
import { db } from '@/core/db';
import { useSetting } from '@/core/settings';
import { BREAKING_MS } from './categories';
import { countIndependent } from './cluster';
import { feedById } from './feeds';
import { isDateUnknown, toClusterInput } from './ingest';
import { feedOriginOf, isRegionalFeed } from './place';
import type { ArticleRow, NewsArea, NewsArticle, NewsCluster, NewsFeed, NewsScope } from './types';

/** Berichtsgebiet des Feeds; ist der Feed nicht mehr bekannt (eigener Feed entfernt), steht die Region nur bei Regionalfeeds in der Zeile. */
function originOf(r: ArticleRow, feed: NewsFeed | undefined): NewsArea {
  if (feed) return feedOriginOf(feed);
  return { country: r.region || r.scope === 'DE' ? 'DE' : null, region: r.region };
}
/** Ort des Geschehens: bei Regionalfeeds nur mit Kartenort bekannt, sonst steht das Land aus dem Titel in der Zeile. */
function sceneOf(r: ArticleRow, feed: NewsFeed | undefined): NewsArea {
  if (!(feed ? isRegionalFeed(feed) : !!r.region)) return { country: r.country, region: null };
  return r.lat != null && r.lon != null ? { country: r.country, region: r.region } : { country: null, region: null };
}

export function present(r: ArticleRow, now = Date.now()): NewsArticle {
  const dateUnknown = isDateUnknown(r);
  const feed = feedById(r.feed_id);
  return {
    ...r, dateUnknown, breaking: r.priority >= 2 && !dateUnknown && now - r.published_at <= BREAKING_MS, feed,
    feedOrigin: originOf(r, feed), scene: sceneOf(r, feed),
  };
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** Neueste zuerst; bei gleicher Zeit die zuerst abgerufene, dann nach Kennung. So zeigen Liste und Fenster dieselbe Leitmeldung. */
const newestFirst = (a: ArticleRow, b: ArticleRow) => b.published_at - a.published_at || a.fetched_at - b.fetched_at || byId(a, b);

/**
 * Fasst Meldungen je Gruppe zusammen; Reihenfolge nach der jeweils neuesten Meldung, bei gleicher Zeit fest (siehe `newestFirst`).
 * Gezählt wird über die übergebenen Zeilen; `loadNews` ergänzt die Zahlen um Meldungen der Gruppe außerhalb des Filters.
 */
export function groupArticles(rows: ArticleRow[], now = Date.now()): NewsCluster[] {
  const groups = new Map<string, NewsArticle[]>();
  for (const r of rows) {
    const key = r.cluster_id ?? r.id;
    const list = groups.get(key);
    if (list) list.push(present(r, now)); else groups.set(key, [present(r, now)]);
  }
  return [...groups].map(([id, list]): NewsCluster => {
    const articles = list.sort(newestFirst);
    const publishers = [...new Set(articles.map((a) => a.publisher))];
    return {
      id, articles, lead: articles.find((a) => a.breaking) ?? articles[0],
      independent: countIndependent(articles.map(toClusterInput)),
      publishers,
      agencies: [...new Set(articles.flatMap((a) => a.agency?.split(',') ?? []))],
      allPublishers: publishers, size: articles.length,
    };
  }).sort((a, b) => newestFirst(a.articles[0], b.articles[0]) || byId(a, b));
}

const MEMBER_CHUNK = 500;
/**
 * Zählt Herkünfte und Redaktionen über die ganze Gruppe, nicht nur über die geladenen, gefilterten Meldungen (N13): In einer
 * Kategorieansicht hätte eine „wichtige“ Gruppe sonst nur eine Quelle. `articles` und `publishers` bleiben beim Filter.
 * Auch für eigene Abfragen nutzbar (z. B. Kartenebenen, die nur Meldungen mit Ort laden). Eine Datenbankabfrage je 500 Gruppen.
 */
export async function wholeGroups(clusters: NewsCluster[]): Promise<NewsCluster[]> {
  const ids = clusters.map((c) => c.id);
  const members = new Map<string, ArticleRow[]>();
  for (let i = 0; i < ids.length; i += MEMBER_CHUNK) {
    const part = ids.slice(i, i + MEMBER_CHUNK);
    for (const r of await db.list<ArticleRow>('news_articles', { where: [['cluster_id', 'in', part]], limit: 50_000 })) {
      const key = r.cluster_id ?? r.id;
      const list = members.get(key);
      if (list) list.push(r); else members.set(key, [r]);
    }
  }
  return clusters.map((c) => {
    const all = new Map<string, ArticleRow>(c.articles.map((a) => [a.id, a]));
    for (const r of members.get(c.id) ?? []) if (!all.has(r.id)) all.set(r.id, r);
    if (all.size === c.articles.length) return c;
    const list = [...all.values()];
    return {
      ...c, independent: countIndependent(list.map(toClusterInput)),
      allPublishers: [...new Set([...c.publishers, ...list.map((r) => r.publisher)])], size: list.length,
    };
  });
}

/** Alle Meldungen zum selben Ereignis. `id` ist eine Meldung oder eine Gruppe; `null`, wenn es sie nicht gibt. */
export async function clusterOf(id: string): Promise<NewsCluster | null> {
  const article = await db.get<ArticleRow>('news_articles', id);
  const clusterId = article?.cluster_id ?? id;
  const rows = await db.list<ArticleRow>('news_articles', { where: [['cluster_id', '=', clusterId]], orderBy: [{ col: 'published_at', desc: true }], limit: 500 });
  return groupArticles(rows.length ? rows : article ? [article] : [])[0] ?? null;
}

export interface NewsQuery { scope?: NewsScope; category?: string; limit: number }

export async function loadNews({ scope, category, limit }: NewsQuery, hidden: string[] = []): Promise<NewsCluster[]> {
  const where: Where[] = [];
  if (scope) where.push(['scope', '=', scope]);
  // Schleswig-Holstein ist zugleich Region: auch Polizei- und Verkehrsmeldungen von dort gehören dazu
  if (category === 'schleswig-holstein') where.push(['region', '=', 'Schleswig-Holstein']);
  else if (category) where.push(['category', '=', category]);
  const rows = await db.list<ArticleRow>('news_articles', { where, orderBy: [{ col: 'published_at', desc: true }], limit: Math.min(50_000, limit * 3 + hidden.length * 50) });
  return wholeGroups(groupArticles(rows.filter((r) => r.category === category || !hidden.includes(r.category))).slice(0, limit));
}

export interface NewsState {
  clusters: NewsCluster[];
  loading: boolean;            // erster Ladevorgang
  error: Error | null;         // Lesen fehlgeschlagen; eine leere Liste ohne Fehler heißt „keine Meldungen"
  reload: () => void;
}

export function useNews({ scope, category, limit }: NewsQuery): NewsState {
  const hidden = useSetting('news.hiddenCategories');
  const [state, setState] = useState<Omit<NewsState, 'reload'>>({ clusters: [], loading: true, error: null });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let current = true;
    loadNews({ scope, category, limit }, hidden).then(
      (clusters) => { if (current) setState({ clusters, loading: false, error: null }); },
      (e) => { if (current) setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e : new Error(String(e)) })); },
    );
    return () => { current = false; };
  }, [scope, category, limit, hidden, version]);

  useEffect(() => {
    // Beim Start treffen viele Feeds kurz nacheinander ein
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => { timer ??= setTimeout(() => { timer = undefined; reload(); }, 1500); };
    const off = [bus.on('news:new', later), bus.on('data:changed', ({ table }) => { if (table === 'news_articles' || table === '*') later(); })];
    // Eilmeldungen verlieren ihren Status auch ohne neue Meldungen
    const tick = setInterval(reload, 60_000);
    return () => { clearTimeout(timer); clearInterval(tick); off.forEach((stop) => stop()); };
  }, [reload]);

  return useMemo(() => ({ ...state, reload }), [state, reload]);
}
