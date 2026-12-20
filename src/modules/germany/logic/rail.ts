/**
 * Bahnverkehrsmeldungen. Ohne Zugang zum DB API Marketplace gibt es keine freie amtliche Störungsquelle (Bericht C 4.2);
 * die Ebene zeigt deshalb Nachrichtenmeldungen über Störungen im Bahnverkehr, die das Nachrichtenmodul bereits mit
 * sicherem Ort gespeichert hat. Sie sind als Medienmeldung gekennzeichnet, keine amtliche Lage.
 */
import type { Where } from '@/core/contracts';
import { db } from '@/core/db';
import type { GeoItem, LayerContext } from '@/core/types';
import { groupArticles } from '@/modules/news/logic/query';
import type { ArticleRow, NewsCluster } from '@/modules/news/logic/types';
import type { RailAvailability } from './types';

/** Wie die Nachrichtenebenen: Meldungen der letzten 48 Stunden */
export const RAIL_MAX_AGE_MS = 48 * 3_600_000;

/** Bahnbezug. „Autobahn", „im Zuge" und „Zugspitze" treffen nicht. */
const RAIL = /\b(?:Deutsche Bahn|DB(?: Regio| Fernverkehr| Netz| InfraGO| Cargo)?|Bahn(?:strecke|verkehr|linie|netz|chaos|streik|kunden|reisende)?|S-Bahn\p{L}*|U-Bahn\p{L}*|Regionalbahn\p{L}*|Regionalexpress|Fernverkehr|Nahverkehr|Zugverkehr|Zugausf(?:a|ä)ll\p{L}*|Zugstrecke\p{L}*|Züge|Zug|ICE|RE ?\d{1,3}|RB ?\d{1,3}|Stellwerk\p{L}*|Oberleitung\p{L}*|Gleis\p{L}*|GDL|EVG|Lokführer\p{L}*|Schienenersatzverkehr|Ersatzverkehr|Hauptbahnhof|Bahnhof|Hbf)\b/u;
/** Störung, Ausfall oder Einschränkung */
const DISRUPTION = /\b(?:gesperrt|Sperrung\p{L}*|\p{L}*[Ss]treik\p{L}*|lahm(?:gelegt|legen|legt)?|Ausfall|Ausfälle|fällt aus|fallen aus|ausgefallen|Verspätung\p{L}*|verspätet|Störung\p{L}*|gestört|Unterbrechung|unterbrochen|eingestellt|Einschränkung\p{L}*|eingeschränkt|Schienenersatzverkehr|Ersatzverkehr|Bauarbeiten|Personenunfall|entgleist|Entgleisung|Oberleitungsschaden|Weichenstörung|Signalstörung|Stellwerksstörung|Notarzteinsatz|evakuiert|Bombenentschärfung|Blindgänger|Chaos)\b/u;

/** Meldet der Text eine Störung im Bahnverkehr? Beide Merkmale müssen vorkommen. */
export const isRailDisruption = (text: string): boolean => RAIL.test(text) && DISRUPTION.test(text);
const textOf = (r: Pick<ArticleRow, 'title' | 'summary'>) => `${r.title} ${r.summary ?? ''}`;

export const RAIL_AVAILABILITY: RailAvailability = {
  official: 'unavailable',
  reason: {
    de: 'Amtliche Störungsmeldungen der Bahn gibt es nur über den DB API Marketplace mit eigenem Konto und Schlüssel; strecken-info.de hat keine offene Schnittstelle. Angezeigt werden deshalb Nachrichtenmeldungen über Bahnstörungen.',
    en: 'Official rail disruption notices are only available via the DB API Marketplace with your own account and key; strecken-info.de has no open interface. News reports about rail disruptions are shown instead.',
  },
  newsLayer: 'de-rail',
};

async function railRows(from: number, located: boolean, limit: number): Promise<ArticleRow[]> {
  const where: Where[] = [['scope', '=', 'DE'], ['published_at', '>=', from]];
  if (located) where.push(['lat', 'notnull']);
  const rows = await db.list<ArticleRow>('news_articles', { where, orderBy: [{ col: 'published_at', desc: true }], limit });
  return rows.filter((r) => isRailDisruption(textOf(r)));
}

/**
 * Ladefunktion der Ebene `de-rail`: Meldungen mit sicherem Ort, eine Markierung je Ereignis. Kennung `news:<Gruppe>` wie in
 * den Nachrichtenebenen, damit dieselbe Meldung bei mehreren aktiven Ebenen nur einmal erscheint.
 */
export async function railLayer(layerId: string, ctx: Pick<LayerContext, 'from'>): Promise<GeoItem[]> {
  const rows = await railRows(Math.max(ctx.from, Date.now() - RAIL_MAX_AGE_MS), true, 5000);
  return groupArticles(rows).filter((c) => c.lead.lat != null && c.lead.lon != null).map((c) => railItem(c, layerId));
}

export function railItem({ id, lead, articles, independent, publishers, agencies }: NewsCluster, layerId: string): GeoItem {
  return {
    id: `news:${id}`, layerId, lat: lead.lat!, lon: lead.lon!, title: lead.title, summary: lead.summary ?? undefined,
    severity: lead.breaking ? 3 : 2, category: 'rail', publishedAt: lead.dateUnknown ? undefined : lead.published_at, fetchedAt: lead.fetched_at,
    country: lead.country ?? 'DE', region: lead.region ?? undefined, url: lead.url,
    sourceId: lead.feed?.source ?? 'news-custom', sourceName: lead.publisher, groupKey: id,
    props: { icon: 'train', articleId: lead.id, place: lead.place, dateUnknown: lead.dateUnknown, articles: articles.length, independent, publishers, agencies, media: true },
  };
}

/** Liste für die Deutschland-Ansicht, auch Meldungen ohne Ort. Neueste zuerst. */
export async function loadRailNews(limit = 30, maxAgeMs = RAIL_MAX_AGE_MS): Promise<NewsCluster[]> {
  const rows = await railRows(Date.now() - maxAgeMs, false, 5000);
  return groupArticles(rows).sort((a, b) => b.lead.published_at - a.lead.published_at).slice(0, limit);
}
