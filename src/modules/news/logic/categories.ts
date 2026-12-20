/** Kategorien und Prioritäten. */
import { tr } from '@/core/i18n';
import type { Bi } from '@/core/types';
import { cleanText } from './normalize';
import type { CategoryDef, NewsFeed } from './types';

export const CATEGORIES: CategoryDef[] = [
  { id: 'federal', de: 'Bundespolitik', en: 'Federal politics' },
  { id: 'state', de: 'Landespolitik', en: 'State politics' },
  { id: 'parliament', de: 'Parlament', en: 'Parliament' },
  { id: 'schleswig-holstein', de: 'Schleswig-Holstein', en: 'Schleswig-Holstein' },
  { id: 'society', de: 'Gesellschaft', en: 'Society' },
  { id: 'economy', de: 'Wirtschaft', en: 'Economy' },
  { id: 'traffic', de: 'Verkehr', en: 'Traffic' },
  { id: 'weather', de: 'Wetter', en: 'Weather' },
  { id: 'police', de: 'Polizeimeldung', en: 'Police report' },
  { id: 'fire', de: 'Feuerwehr', en: 'Fire service' },
  { id: 'politics', de: 'Internationale Politik', en: 'World politics' },
  { id: 'geopolitics', de: 'Geopolitik', en: 'Geopolitics' },
  { id: 'conflict', de: 'Konflikte', en: 'Conflicts' },
  { id: 'diplomacy', de: 'Diplomatie', en: 'Diplomacy' },
  { id: 'trade', de: 'Handel', en: 'Trade' },
  { id: 'energy', de: 'Energie', en: 'Energy' },
  { id: 'disaster', de: 'Katastrophen', en: 'Disasters' },
  { id: 'science', de: 'Wissenschaft', en: 'Science' },
  { id: 'technology', de: 'Technologie', en: 'Technology' },
  { id: 'general', de: 'Allgemein', en: 'General' },
];
const names = new Map(CATEGORIES.map((c) => [c.id, c]));
export const categoryLabel = (id: string) => { const c = names.get(id); return c ? tr(c.de, c.en) : id; };

const FIRE = /^(?:FW|FFW|KFV|LFV)\b[-\s\p{L}]*:/u;
const POLICE = /^(?:POL|BPOL\p{L}*|LKA|BKA|HZA|ZOLL)\b[-\s\p{L}]*:/u;
const TRAFFIC = /\b(?:Vollsperrung|Streckensperrung|Autobahnsperrung|Bahnstreik|(?:A|B) ?\d{1,3}\b.{0,40}\bgesperrt)/u;
const WEATHER = /\b(?:Unwetterwarnung|Wetterwarnung|Sturmflutwarnung|Glatteiswarnung|Deutscher Wetterdienst|DWD warnt)/u;
const PARLIAMENT = /\b(?:Bundestag|Bundesrat|Landtag|Bürgerschaft|Abgeordnetenhaus)\b.{0,60}\b(?:beschließt|beschlossen|verabschiedet|billigt|stimmt|lehnt|votiert)\b/u;

/** Feeds, deren Meldungen nach eindeutigen Merkmalen im Titel genauer eingeordnet werden. */
const REFINABLE = new Set(['federal', 'state', 'schleswig-holstein', 'society', 'general']);

export function categorize(feed: Pick<NewsFeed, 'category' | 'scope'>, title: string): string {
  if (feed.category === 'police' || feed.category === 'fire') return FIRE.test(title) ? 'fire' : POLICE.test(title) ? 'police' : feed.category;
  if (feed.scope !== 'DE' || !REFINABLE.has(feed.category)) return feed.category;
  if (PARLIAMENT.test(title)) return 'parliament';
  if (WEATHER.test(title)) return 'weather';
  if (TRAFFIC.test(title)) return 'traffic';
  return feed.category;
}

/** Nur als Kennzeichnung der Redaktion am Titelanfang, also mit Trennzeichen dahinter. */
const BREAKING_LABEL = /^(?:\+{2,}\s*)?(?:eilmeldung|eil|breaking(?: news)?|alerte info|urgent)\s*(?::|\+{2,}|\||[–—]| - )/iu;
const BREAKING_TAG = /^(?:eilmeldung|eilmeldungen|breaking(?: news)?|breakingnews)$/i;
const OFFICIAL = /^(?:Red alert for|Amtliche (?:Unwetter|Gefahren)\p{L}*|(?:Extreme )?Unwetterwarnung Stufe [34])/iu;

export const BREAKING_MS = 3 * 3_600_000;
export const IMPORTANT_ORIGINS = 3;

export interface Priority { level: 0 | 1 | 2; reason: Bi | null }

/**
 * Reizwörter im Text zählen nicht. Eilmeldung heißt: Die Redaktion hat sie so gekennzeichnet und sie ist nachweislich neu.
 * Ohne bekanntes Datum gibt es keine Eilmeldung. „Wichtig“ ab drei Herkünften ohne erkennbare gemeinsame Quelle
 * (`countIndependent`); die Begründung nennt sie „Redaktionen“, nicht „unabhängige Quellen“.
 */
export function priorityOf(a: { title: string; tags?: string[]; publishedAt: number | null; independent?: number }, now = Date.now()): Priority {
  const title = cleanText(a.title);
  const fresh = a.publishedAt != null && now - a.publishedAt <= BREAKING_MS;
  if (fresh && (BREAKING_LABEL.test(title) || a.tags?.some((t) => BREAKING_TAG.test(cleanText(t))))) {
    return { level: 2, reason: { de: 'Von der Redaktion als Eilmeldung gekennzeichnet', en: 'Marked as breaking by the publisher' } };
  }
  // Mehrere Redaktionen sind keine Bestätigung: Übernahmen ohne Kennzeichnung lassen sich nicht sicher erkennen (N11)
  if ((a.independent ?? 1) >= IMPORTANT_ORIGINS) {
    return { level: 1, reason: { de: `${a.independent} Redaktionen berichten`, en: `${a.independent} newsrooms report this` } };
  }
  if (OFFICIAL.test(title)) return { level: 1, reason: { de: 'Amtliche Warnung', en: 'Official warning' } };
  return { level: 0, reason: null };
}
