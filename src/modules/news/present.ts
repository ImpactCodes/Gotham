/** Darstellungshilfen der Nachrichtenoberfläche: Kurznamen, Priorität, Zeiten, Auswahl für das Laufband. Keine Abrufe. */
import { fmtDate, fmtDateTime, fmtTime } from '@/core/format';
import { tr } from '@/core/i18n';
import type { GeoItem } from '@/core/types';
import { CATEGORIES, priorityOf, type NewsArticle, type NewsCluster, type NewsScope } from './logic';

/* ── Quellen ──────────────────────────────────────────────────────────── */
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
export const shortSource = (publisher: string) => SHORT[publisher] ?? publisher;

/* ── Kategorien je Laufband (Anforderung 11) ──────────────────────────── */
const known = new Set(CATEGORIES.map((c) => c.id));
export const SCOPE_CATEGORIES: Record<NewsScope, string[]> = {
  DE: ['federal', 'state', 'parliament', 'schleswig-holstein', 'society', 'economy', 'traffic', 'weather', 'police', 'fire'].filter((c) => known.has(c)),
  WORLD: ['politics', 'geopolitics', 'conflict', 'diplomacy', 'trade', 'economy', 'energy', 'disaster', 'science', 'technology'].filter((c) => known.has(c)),
};
export const scopeLabel = (scope: NewsScope) => (scope === 'DE' ? tr('Deutschland', 'Germany') : tr('Welt', 'World'));
export const scopeShort = (scope: string) => (scope === 'DE' ? 'DE' : tr('WELT', 'WORLD'));

/* ── Priorität ────────────────────────────────────────────────────────── */
/** 0 normal · 1 wichtig · 2 Eilmeldung, die noch aktuell ist */
export type Level = 0 | 1 | 2;

export function levelOfArticle(a: NewsArticle): Level {
  return a.breaking ? 2 : a.priority >= 1 ? 1 : 0;
}
export function levelOf(c: NewsCluster): Level {
  let level: Level = 0;
  for (const a of c.articles) {
    const l = levelOfArticle(a);
    if (l === 2) return 2;
    if (l > level) level = l;
  }
  return level;
}
export const levelLabel = (level: Level) => [tr('Normal', 'Normal'), tr('Wichtig', 'Important'), tr('Eilmeldung', 'Breaking')][level];
export const levelShort = (level: Level) => ['', tr('WICHTIG', 'KEY'), tr('EIL', 'BREAKING')][level];

/**
 * Begründung der Einstufung in neutralen Worten. Mehrere Berichte sind keine Bestätigung: Übernahmen und gemeinsame
 * Erstquellen lassen sich aus den Feeds nicht sicher erkennen.
 */
export function levelReason(c: NewsCluster): string | null {
  const level = levelOf(c);
  if (level === 2) return tr('Von der Redaktion als Eilmeldung gekennzeichnet, höchstens 3 Stunden alt', 'Marked as breaking by the publisher, at most 3 hours old');
  if (level === 0) return null;
  if (c.articles.some((a) => a.priority >= 2)) return tr('Vor mehr als 3 Stunden als Eilmeldung gekennzeichnet', 'Marked as breaking more than 3 hours ago');
  if (c.articles.some((a) => priorityOf({ title: a.title, publishedAt: null, independent: 1 }).level === 1)) return tr('Amtliche Warnung', 'Official warning');
  return tr(`${c.publishers.length} Redaktionen berichten`, `${c.publishers.length} newsrooms report this`);
}

/** „3 Redaktionen“; nie „bestätigt“ oder „unabhängig“. */
export const outletsLabel = (n: number) => (n === 1 ? tr('1 Redaktion', '1 newsroom') : tr(`${n} Redaktionen`, `${n} newsrooms`));
export const articlesLabel = (n: number) => (n === 1 ? tr('1 Artikel', '1 article') : tr(`${n} Artikel`, `${n} articles`));
export const reportsLabel = (n: number) => (n === 1 ? tr('1 Meldung', '1 report') : tr(`${n} Meldungen`, `${n} reports`));

/* ── Zeiten ───────────────────────────────────────────────────────────── */
export interface When {
  /** Kurzform für Zeilen: Uhrzeit, an anderen Tagen mit Datum */
  text: string;
  /** Veröffentlichungsdatum unbekannt: `text` ist dann ein Hinweis, keine Zeit */
  unknown: boolean;
  iso: string | undefined;
  /** Beide Zeiten ausgeschrieben, getrennt nach Veröffentlichung und Abruf */
  full: string;
}

const dayAndMonth = (t: number) => { const d = fmtDate(t); return d.includes('.') ? d.slice(0, 6) : d.slice(0, 5); };

export function whenOf(a: Pick<NewsArticle, 'published_at' | 'fetched_at' | 'dateUnknown'>, now: number): When {
  const fetched = tr(`Abgerufen: ${fmtDateTime(a.fetched_at)}`, `Retrieved: ${fmtDateTime(a.fetched_at)}`);
  if (a.dateUnknown) {
    return { text: tr('ohne Datum', 'undated'), unknown: true, iso: undefined, full: `${tr('Veröffentlichungsdatum unbekannt', 'Publication date unknown')} · ${fetched}` };
  }
  const t = a.published_at;
  const sameDay = fmtDate(t) === fmtDate(now);
  return {
    text: sameDay ? fmtTime(t) : `${dayAndMonth(t)} ${fmtTime(t)}`, unknown: false, iso: new Date(t).toISOString(),
    full: `${tr('Veröffentlicht', 'Published')}: ${fmtDateTime(t)} · ${fetched}`,
  };
}

/* ── Karte ────────────────────────────────────────────────────────────── */
const POLICE = ['police', 'fire'];

/** Die Meldung als Kartenobjekt, in derselben Form wie die Ebenen `news-*`. null ohne sicheren Ort. */
export function toGeoItem(c: NewsCluster): GeoItem | null {
  const a = [c.lead, ...c.articles].find((x) => x.lat != null && x.lon != null && Number.isFinite(x.lat) && Number.isFinite(x.lon));
  if (!a) return null;
  return {
    id: `news:${c.id}`,
    layerId: POLICE.includes(a.category) ? 'news-police' : a.scope === 'DE' ? 'news-de' : 'news-world',
    lat: a.lat!, lon: a.lon!, title: c.lead.title, summary: c.lead.summary ?? undefined,
    severity: levelOf(c) === 2 ? 3 : levelOf(c) === 1 ? 2 : 1, category: c.lead.category,
    publishedAt: c.lead.dateUnknown ? undefined : c.lead.published_at, fetchedAt: c.lead.fetched_at,
    country: a.country ?? undefined, region: a.region ?? undefined, url: c.lead.url,
    sourceId: c.lead.feed?.source ?? 'news-custom', sourceName: c.lead.publisher, groupKey: c.id,
    props: { articleId: c.lead.id, place: a.place, dateUnknown: c.lead.dateUnknown, articles: c.articles.length, publishers: c.publishers, agencies: c.agencies },
  };
}
export const placeOfCluster = (c: NewsCluster) => [c.lead, ...c.articles].find((a) => a.place && a.lat != null)?.place ?? null;

/* ── Laufband ─────────────────────────────────────────────────────────── */
const titleKey = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Auswahl für ein Laufband: jede Meldung (Gruppe) höchstens einmal, auch wortgleiche Titel verschiedener Gruppen nur
 * einmal. Keine Kategorie stellt mehr als ein Viertel, solange andere Meldungen vorliegen; sonst füllen die
 * zurückgestellten auf. Aktuelle Eilmeldungen stehen vorn, danach die neuesten zuerst.
 */
export function tickerItems(clusters: readonly NewsCluster[], max = 40): NewsCluster[] {
  const seen = new Set<string>();
  const unique = clusters.filter((c) => {
    const key = titleKey(c.lead.title);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const cap = Math.max(1, Math.ceil(max / 4));
  const perCategory = new Map<string, number>();
  const picked: NewsCluster[] = [];
  const held: NewsCluster[] = [];
  for (const c of unique) {
    const n = perCategory.get(c.lead.category) ?? 0;
    if (levelOf(c) === 2 || n < cap) { picked.push(c); perCategory.set(c.lead.category, n + 1); } else held.push(c);
    if (picked.length >= max) break;
  }
  const all = [...picked, ...held.slice(0, Math.max(0, max - picked.length))];
  const at = (c: NewsCluster) => c.lead.published_at;
  return all.sort((a, b) => Number(levelOf(b) === 2) - Number(levelOf(a) === 2) || at(b) - at(a));
}

/** Ändert sich nur, wenn das Laufband anders aussähe: So bleibt die Animation bei gleichem Inhalt ungestört. */
export const signatureOf = (items: readonly NewsCluster[]) =>
  items.map((c) => `${c.id}|${c.lead.id}|${c.lead.title}|${levelOf(c)}|${c.publishers.length}|${c.lead.category}|${c.lead.published_at}`).join('\n');

export const countArticles = (clusters: readonly NewsCluster[]) => clusters.reduce((n, c) => n + c.articles.length, 0);
