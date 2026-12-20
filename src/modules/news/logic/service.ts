/** Holt die Feeds. Läuft nur im führenden Fenster; jeder Feed ist eine eigene Aufgabe mit eigenem Fehlerzustand. */
import { registerJob, runJob } from '@/core/scheduler';
import { getSetting, useSettings } from '@/core/settings';
import type { FeedItem } from '@/core/parse';
import { addImported, fetchSource, isAbort, toSourceError, type SourceResult } from '@/core/source';
import type { ServiceDef } from '@/core/types';
import { allFeeds, isFeedEnabled, readFeed } from './feeds';
import { NewsIngest } from './ingest';
import { setFeedState } from './status';
import type { NewsFeed } from './types';

const STAGGER_MS = 350;
const DAY = 86_400_000;
const jobId = (feedId: string) => `news:${feedId}`;

/** Institutionen veröffentlichen selten; häufigere Abrufe brächten nichts. */
const SLOW = new Set(['nasa', 'esa', 'eso', 'ecb', 'fed', 'boe', 'bis', 'wto', 'eu-commission', 'eu-council', 'eurostat', 'uk-mod', 'uk-fcdo', 'iaea', 'crisisgroup', 'un'].map((s) => `news-${s}`));
export function feedInterval(feed: NewsFeed): number {
  const base = Math.max(60, getSetting('news.refreshSec'));
  if (SLOW.has(feed.source)) return Math.max(1800, base);
  return feed.scope === 'DE' ? base : base * 2;
}

/** Wichtige Sammelfeeds zuerst, danach abwechselnd nach Anbieter, damit kein Server alle Anfragen auf einmal bekommt. */
export function fetchOrder(feeds: readonly NewsFeed[]): NewsFeed[] {
  const seen = new Map<string, number>();
  const rank = feeds.map((feed) => {
    const n = seen.get(feed.source) ?? 0;
    seen.set(feed.source, n + 1);
    return { feed, n: feed.general || feed.region === 'Schleswig-Holstein' ? -1 : n };
  });
  return rank.sort((a, b) => a.n - b.n).map((r) => r.feed);
}

async function run(feed: NewsFeed, ingest: NewsIngest, signal: AbortSignal) {
  let res: SourceResult<FeedItem[]>;
  try {
    res = await fetchSource(feed.source, { url: feed.url, expect: 'xml', signal, validate: readFeed(feed) });
  } catch (e) {
    if (isAbort(e) || signal.aborted) throw e;
    const error = toSourceError(e, feed.source);
    setFeedState(feed.id, { status: 'error', at: Date.now(), error: { kind: error.kind, message: error.message } });
    throw error;
  }
  try {
    const maxAge = Math.max(1, getSetting('privacy.newsDays')) * DAY;
    const added = await ingest.store(res.data, feed, res.fetchedAt, maxAge);
    if (added) await addImported(feed.source, added);
  } catch (e) {
    setFeedState(feed.id, { status: 'error', at: Date.now(), error: { kind: 'storage', message: e instanceof Error ? e.message : String(e) } });
    throw e;
  }
  setFeedState(feed.id, { status: res.data.length ? 'ok' : 'empty', at: res.fetchedAt, count: res.data.length, stale: res.stale, error: null });
}

function start(): () => void {
  const ingest = new NewsIngest();
  const stops = new Map<string, () => void>();
  const sync = () => {
    const feeds = new Map(allFeeds().map((f) => [f.id, f]));
    for (const [id, stop] of stops) if (!feeds.has(id)) { stop(); stops.delete(id); }
    const begin = Date.now();
    fetchOrder([...feeds.values()].filter((f) => !stops.has(f.id))).forEach((feed, n) => {
      const readyAt = begin + n * STAGGER_MS;
      stops.set(feed.id, registerJob({
        id: jobId(feed.id), sourceId: feed.source, background: true,
        intervalSec: () => feedInterval(feed),
        when: () => Date.now() >= readyAt && isFeedEnabled(feed.id),
        run: (signal) => run(feed, ingest, signal),
      }));
    });
  };
  sync();
  const unsubscribe = useSettings.subscribe((s, prev) => { if (s.values['news.customFeeds'] !== prev.values['news.customFeeds']) sync(); });
  return () => { unsubscribe(); for (const stop of stops.values()) stop(); stops.clear(); };
}

/** Sofortiger Abruf eines Feeds; wirkt nur im führenden Fenster. */
export const refreshFeed = (feedId: string) => runJob(jobId(feedId));

export default [{ id: 'news-feeds', leaderOnly: true, start }] satisfies ServiceDef[];
