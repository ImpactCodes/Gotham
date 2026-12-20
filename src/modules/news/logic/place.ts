/**
 * Ort einer Meldung, nur aus dem Titel. Auf die Karte kommt sie nur mit einem eindeutigen Ort aus dem Ortsverzeichnis,
 * der als Schauplatz genannt ist („in Kiel", „Kiel: …"). „Marburger Bund" oder „Thales" sind keine Ortsangaben;
 * Land oder Region allein reichen nicht. Der Ort am Textanfang zählt nicht: Er nennt bei Agenturen und Dienststellen
 * den Sitz der Redaktion oder Wache, nicht den Ort des Geschehens.
 *
 * Regionalfeeds (N2): Das Bundesland des Feeds ist eine harte Grenze. `locate` wählt nur unter gleichnamigen Orten darin;
 * gibt es dort keinen, bekommt die Meldung keinen Punkt, auch wenn ein Namensvetter anderswo größer ist.
 */
import { locate, type LocateOptions } from '@/core/parse';
import { stripStationCode } from './cluster';
import { cleanText } from './normalize';
import type { NewsArea, NewsFeed } from './types';

export interface Place {
  /** Ort des Geschehens mit Kartenpunkt; null ohne sicheren Ort */
  name: string | null; lat: number | null; lon: number | null;
  /**
   * So gespeichert wie bisher (Spalten `country`, `region`): bei Regionalfeeds und Polizeimeldungen Land und Bundesland des
   * Feeds, sonst das Land aus dem Titel. Die Oberfläche filtert danach; für die Trennung siehe die Felder darunter (N13).
   */
  country: string | null; region: string | null;
  /** Berichtsgebiet des Feeds, unabhängig vom Inhalt; `feedRegion` kann mehrere Länder mit „/“ nennen */
  feedCountry: string | null; feedRegion: string | null;
  /** Land des Geschehens laut Titel (ISO alpha-2), auch ohne Kartenpunkt; null, wenn der Titel keines eindeutig nennt */
  sceneCountry: string | null;
}

/** Bundesländer → GeoNames-admin1, wie in `src/core/data/gazetteer.txt` (Zeilen `R DE.xx`) */
const ADMIN1: Record<string, string> = {
  'Baden-Württemberg': 'DE.01', Bayern: 'DE.02', Bremen: 'DE.03', Hamburg: 'DE.04', Hessen: 'DE.05', Niedersachsen: 'DE.06',
  'Nordrhein-Westfalen': 'DE.07', 'Rheinland-Pfalz': 'DE.08', Saarland: 'DE.09', 'Schleswig-Holstein': 'DE.10', Brandenburg: 'DE.11',
  'Mecklenburg-Vorpommern': 'DE.12', Sachsen: 'DE.13', 'Sachsen-Anhalt': 'DE.14', Thüringen: 'DE.15', Berlin: 'DE.16',
};
/** admin1-Codes einer Feedregion („Berlin/Brandenburg“ → ['DE.16', 'DE.11']); null ohne Region oder bei unbekanntem Namen */
export function regionCodes(region: string | null | undefined): string[] | null {
  if (!region) return null;
  const codes = region.split('/').map((r) => ADMIN1[r.trim()]);
  return codes.length && codes.every(Boolean) ? codes : null;
}

/** Regionalfeeds und Presseportal: `country`/`region` der Meldung stammen vom Feed, nicht aus dem Titel. */
export const isRegionalFeed = (feed: Pick<NewsFeed, 'region' | 'source'>) => !!feed.region || feed.source === 'news-presseportal';

/** Berichtsgebiet laut Feedliste: Deutschland für deutsche Feeds, das Bundesland bei Regionalfeeds, sonst unbekannt. */
export const feedOriginOf = (feed: Pick<NewsFeed, 'scope' | 'region' | 'source'>): NewsArea => ({
  country: feed.scope === 'DE' || isRegionalFeed(feed) ? 'DE' : null,
  region: feed.region ?? null,
});

/** „94 km N of Ruteng": Der genannte Ort ist nur der Bezugspunkt. */
const DISTANCE = /\d\s?(?:km|kilomet(?:er|re)s?|miles?|Meilen)\b.{0,30}\s(?:of|from|von|vor)\s/iu;

/** Feste Begriffe, in denen der Ort nicht gemeint ist */
const NOT_A_PLACE = /Emily in Paris|\bOlympia\b/u;
const NAME = String.raw`\p{Lu}[\p{L}'’-]+(?:(?: (?:am|an der|im|in der|auf|bei|ob der|vor der|de|of|la|el|al|es) | )\p{Lu}[\p{L}'’-]+){0,2}(?: \([\p{L} .-]+\))?`;
/** Kreis oder Land hinter dem Namen: „Burg / Dithmarschen“, „Burg/Dithmarschen“, „Burg in Dithmarschen“, „Burg, Kreis Dithmarschen“ */
const QUALIFIER = String.raw`(?:\s?\/\s?|\s(?:in|im Kreis|im Landkreis)\s|,\s(?:Kreis|Landkreis|Kr\.)\s)\p{Lu}[\p{L}-]+`;
const AS_SCENE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:[Ii]n|[Bb]ei|[Nn]ahe|[Nn]ear|[Oo]utside|[Aa]uf|[Vv]or|[Àà])\s+(${NAME})(${QUALIFIER})?`, 'gu');
const AT_START = new RegExp(String.raw`^(${NAME})(${QUALIFIER})?:\s`, 'u');
const AT_START_POLICE = new RegExp(String.raw`^(${NAME})(${QUALIFIER})?(?::|\s[-–]|,|\s?/)`, 'u');

/** Als Schauplatz genannte Namen, mit Zusatz („Burg / Dithmarschen“) zusätzlich in voller Länge */
function scenes(text: string, police: boolean): string[] {
  const head = stripStationCode(text);
  const first = (police ? AT_START_POLICE : AT_START).exec(head);
  const forms = (m: RegExpExecArray | RegExpMatchArray) => (m[2] ? [m[1], m[1] + m[2]] : [m[1]]);
  return [...(first ? forms(first) : []), ...[...head.matchAll(AS_SCENE)].flatMap(forms)];
}

export function placeOf(feed: Pick<NewsFeed, 'scope' | 'region' | 'source'>, title: string): Place {
  const text = cleanText(title);
  const police = feed.source === 'news-presseportal';
  const german = isRegionalFeed(feed);
  const admin1 = regionCodes(feed.region);
  const opts: LocateOptions | undefined = german ? { country: 'DE', admin1 } : undefined;
  const hit = locate(text, opts);
  const origin = feedOriginOf(feed);
  const place: Place = {
    name: null, lat: null, lon: null,
    country: german ? 'DE' : hit?.country ?? null,
    region: feed.region && !feed.region.includes('/') ? feed.region : null,
    feedCountry: origin.country, feedRegion: origin.region,
    // Bei Regionalfeeds ohne Treffer im eigenen Land: Land des Geschehens ohne Grenze bestimmen (Bericht über Dänemark)
    sceneCountry: hit?.country ?? (german ? locate(text)?.country ?? null : null),
  };
  if (hit?.precision !== 'city' || DISTANCE.test(text) || NOT_A_PLACE.test(text)) return place;
  if (!scenes(text, police).some((name) => locate(`in ${name}`, { ...opts, country: hit.country })?.name === hit.name)) return place;
  return { ...place, name: hit.name, lat: hit.lat, lon: hit.lon };
}
