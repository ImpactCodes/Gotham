/** Geprüfte Feedliste und eigene Feeds des Nutzers. */
import { tr } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { getSetting, setSetting } from '@/core/settings';
import { fetchSource } from '@/core/source';
import { parseFeed } from '@/core/parse';
import { normalizeUrl, sha1 } from './normalize';
import data from './feeds.data.json';
import type { NewsFeed } from './types';

/** Kurzformen langer Verlagsnamen für enge Zeilen; der volle Name steht in Tooltip und Detailansicht. */
const SHORT: Record<string, string> = {
  'ARD-aktuell / tagesschau.de': 'tagesschau',
  'Schleswig-Holsteinischer Zeitungsverlag': 'shz',
  'Madsack/KN': 'KN',
  Deutschlandradio: 'DLF',
  'DER SPIEGEL': 'SPIEGEL',
  'ZEIT ONLINE': 'ZEIT',
  'heise medien': 'heise',
  'Deutsche Welle': 'DW',
  'BBC News': 'BBC',
  'United Nations': 'UN News',
  'The Guardian': 'Guardian',
  'The New York Times': 'NYT',
  'The Washington Post': 'Wash. Post',
  'Europäische Zentralbank': 'EZB',
  'Federal Reserve': 'Fed',
  'Bank of England': 'BoE',
  'Bank for International Settlements': 'BIS',
  'World Trade Organization': 'WTO',
  'Europäische Kommission': 'EU-Kommission',
  'International Crisis Group': 'Crisis Group',
  'EC JRC / UN': 'GDACS',
};
/** Kurzform eines Verlagsnamens; unbekannte Namen bleiben, wie sie sind. */
export const publisherShort = (publisher: string): string => SHORT[publisher] ?? publisher;

export const FEEDS: readonly NewsFeed[] = (data as NewsFeed[]).map((f) => ({ ...f, short: f.short ?? publisherShort(f.publisher) }));
export const CUSTOM_SOURCE = 'news-custom';
const builtin = new Map(FEEDS.map((f) => [f.id, f]));

function readCustom(value: unknown): NewsFeed | null {
  const f = value as Partial<NewsFeed> | null;
  const url = typeof f?.url === 'string' ? normalizeUrl(f.url) : null;
  if (!f || !url || typeof f.id !== 'string' || typeof f.name !== 'string') return null;
  return {
    id: f.id, name: f.name, publisher: f.publisher || f.name, short: publisherShort(f.publisher || f.name), source: CUSTOM_SOURCE, url,
    scope: f.scope === 'DE' ? 'DE' : 'WORLD', category: f.category || 'general', lang: f.lang || 'de',
    region: f.region, homepage: f.homepage || new URL(url).origin, terms: f.terms ?? '', custom: true,
  };
}
export const customFeeds = (): NewsFeed[] => getSetting('news.customFeeds').flatMap((f) => readCustom(f) ?? []);
export const allFeeds = (): NewsFeed[] => [...FEEDS, ...customFeeds()];
export const feedById = (id: string): NewsFeed | undefined => builtin.get(id) ?? customFeeds().find((f) => f.id === id);

export const isFeedEnabled = (id: string) => !getSetting('news.disabledFeeds').includes(id);
export function setFeedEnabled(id: string, on: boolean) {
  const rest = getSetting('news.disabledFeeds').filter((x) => x !== id);
  setSetting('news.disabledFeeds', on ? rest : [...rest, id]);
}

/** Liest die Antwort eines Feeds; wirft, wenn es kein Feed ist. */
export const readFeed = (feed: Pick<NewsFeed, 'url' | 'scope' | 'zone'>) => (xml: string) =>
  parseFeed(xml, { baseUrl: feed.url, zone: feed.zone ?? (feed.scope === 'DE' ? 'Europe/Berlin' : undefined) });

/** Nimmt einen Feed erst auf, wenn er sich abrufen und lesen lässt. */
export async function addCustomFeed(input: { url: string; name: string; scope: NewsFeed['scope']; category?: string; lang?: string }): Promise<NewsFeed> {
  const url = normalizeUrl(input.url);
  if (!url) throw new Error(tr('Die Adresse ist ungültig.', 'The address is invalid.'));
  if (allFeeds().some((f) => normalizeUrl(f.url) === url)) throw new Error(tr('Dieser Feed ist bereits vorhanden.', 'This feed already exists.'));
  const feed = readCustom({ ...input, id: `custom-${(await sha1(url)).slice(0, 12)}`, url, name: input.name.trim() || new URL(url).hostname })!;
  await rpc('net.allow_host', { host: new URL(url).hostname, reason: `Feed: ${feed.name}` });
  await fetchSource(CUSTOM_SOURCE, { url, expect: 'xml', cacheTtlSec: 0, validate: readFeed(feed) });
  setSetting('news.customFeeds', [...getSetting('news.customFeeds'), feed]);
  return feed;
}
export const removeCustomFeed = (id: string) => setSetting('news.customFeeds', getSetting('news.customFeeds').filter((f) => (f as NewsFeed | null)?.id !== id));
