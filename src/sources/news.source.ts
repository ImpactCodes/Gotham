/** Ein Eintrag je Anbieter, damit Sperren, Limits und Abschaltung nur dessen Feeds betreffen. */
import { tr } from '@/core/i18n';
import { fetchSource } from '@/core/source';
import type { SourceDef } from '@/core/types';
import { CUSTOM_SOURCE, customFeeds, FEEDS, readFeed } from '@/modules/news/logic/feeds';
import type { NewsFeed } from '@/modules/news/logic/types';

async function testFeed(feed: NewsFeed) {
  const { data } = await fetchSource(feed.source, { url: feed.url, expect: 'xml', cacheTtlSec: 0, validate: readFeed(feed) });
  return {
    ok: true, count: data.length,
    message: data.length ? tr(`${feed.name}: ${data.length} Meldungen`, `${feed.name}: ${data.length} articles`) : tr(`${feed.name}: erreichbar, derzeit keine Meldungen`, `${feed.name}: reachable, no articles at present`),
  };
}

const NAMES: Record<string, string> = { 'news-tagesschau': 'tagesschau.de', 'news-presseportal': 'Presseportal (Polizei und Feuerwehr)' };
const bySource = new Map<string, NewsFeed[]>();
for (const f of FEEDS) bySource.set(f.source, [...(bySource.get(f.source) ?? []), f]);

const providers = [...bySource].map(([id, feeds]): SourceDef => {
  const first = feeds[0];
  const name = NAMES[id] ?? first.publisher;
  return {
    id, name, publisher: first.publisher,
    purpose: { de: `Nachrichten aus ${feeds.length} ${feeds.length === 1 ? 'Feed' : 'Feeds'}`, en: `News from ${feeds.length} ${feeds.length === 1 ? 'feed' : 'feeds'}` },
    homepage: first.homepage, license: first.terms, attribution: name,
    access: 'free', category: 'news', intervalSec: 180, minIntervalSec: 60, timeoutMs: 20_000,
    test: () => testFeed(first),
  };
});

const custom: SourceDef = {
  id: CUSTOM_SOURCE, name: 'Eigene Feeds', publisher: '–',
  purpose: { de: 'Vom Nutzer hinzugefügte RSS- und Atom-Feeds', en: 'RSS and Atom feeds added by the user' },
  homepage: '', license: 'Es gelten die Bedingungen des jeweiligen Anbieters.', attribution: 'Jeweiliger Anbieter',
  access: 'free', category: 'news', intervalSec: 180, minIntervalSec: 60, timeoutMs: 20_000,
  test: async () => {
    const feeds = customFeeds();
    if (!feeds.length) return { ok: true, count: 0, message: tr('Noch keine eigenen Feeds angelegt.', 'No custom feeds added yet.') };
    return testFeed(feeds[0]);
  },
};

export default [...providers, custom] satisfies SourceDef[];
