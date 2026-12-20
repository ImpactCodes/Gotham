import { db } from '@/core/db';
import type { Where } from '@/core/contracts';
import type { GeoItem, LayerContext, LayerDef } from '@/core/types';
import { groupArticles } from '@/modules/news/logic/query';
import { FEEDS } from '@/modules/news/logic/feeds';
import type { ArticleRow } from '@/modules/news/logic/types';

const MAX_AGE_MS = 48 * 3_600_000;
const POLICE = ['police', 'fire'];

/** Liest die bereits gespeicherten Meldungen mit sicherem Ort; eine Markierung je Ereignis. */
async function load(layerId: string, where: Where[], ctx: LayerContext, keep: (r: ArticleRow) => boolean): Promise<GeoItem[]> {
  const rows = await db.list<ArticleRow>('news_articles', {
    where: [...where, ['lat', 'notnull'], ['published_at', '>=', Math.max(ctx.from, Date.now() - MAX_AGE_MS)]],
    orderBy: [{ col: 'published_at', desc: true }], limit: 5000,
  });
  return groupArticles(rows.filter(keep)).map(({ id, lead, articles, independent, publishers, agencies }) => ({
    id: `news:${id}`, layerId, lat: lead.lat!, lon: lead.lon!, title: lead.title, summary: lead.summary ?? undefined,
    severity: lead.breaking ? 3 : lead.priority >= 1 ? 2 : 1, category: lead.category,
    publishedAt: lead.dateUnknown ? undefined : lead.published_at, fetchedAt: lead.fetched_at,
    country: lead.country ?? undefined, region: lead.region ?? undefined, url: lead.url,
    sourceId: lead.feed?.source ?? 'news-custom', sourceName: lead.publisher, groupKey: id,
    props: { articleId: lead.id, place: lead.place, dateUnknown: lead.dateUnknown, articles: articles.length, independent, publishers, agencies },
  }));
}

const sourcesOf = (keep: (f: (typeof FEEDS)[number]) => boolean) => [...new Set(FEEDS.filter(keep).map((f) => f.source))];
const shared = { render: 'point', refreshSec: 60, timeFiltered: true, persist: true, quality: 'media', inspector: 'article' } as const;
const PLACED = {
  de: 'Nur Meldungen, deren Ort eindeutig aus dem Titel hervorgeht. Alle übrigen stehen im Ticker.',
  en: 'Only articles whose place is unambiguous from the headline. All others appear in the ticker.',
};

export default [
  {
    ...shared, id: 'news-de', de: 'Nachrichten Deutschland', en: 'News Germany', category: 'germany', order: 10, icon: 'document', color: '#4c90f0',
    sourceIds: sourcesOf((f) => f.scope === 'DE' && f.source !== 'news-presseportal'),
    coverage: { de: 'Deutschland', en: 'Germany' }, description: PLACED,
    load: (ctx) => load('news-de', [['scope', '=', 'DE']], ctx, (r) => !POLICE.includes(r.category)),
  },
  {
    ...shared, id: 'news-police', de: 'Polizei- und Feuerwehrmeldungen', en: 'Police and fire reports', category: 'germany', order: 11, icon: 'shield', color: '#8abbff',
    sourceIds: ['news-presseportal'], quality: 'official', attribution: 'Presseportal / jeweilige Dienststelle',
    coverage: { de: 'Deutschland', en: 'Germany' },
    description: { de: 'Öffentliche Pressemitteilungen der Dienststellen mit eindeutigem Ort.', en: 'Public press releases of the authorities with an unambiguous place.' },
    load: (ctx) => load('news-police', [['category', 'in', POLICE]], ctx, () => true),
  },
  {
    ...shared, id: 'news-world', de: 'Nachrichten Welt', en: 'World news', category: 'geopolitics', order: 10, icon: 'document', color: '#13c9ba',
    sourceIds: sourcesOf((f) => f.scope === 'WORLD'),
    coverage: { de: 'Weltweit', en: 'Worldwide' }, description: PLACED,
    load: (ctx) => load('news-world', [['scope', '=', 'WORLD']], ctx, () => true),
  },
] satisfies LayerDef[];
