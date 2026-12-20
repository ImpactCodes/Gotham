/** Weltregionen für Filter und Gruppierung im Konfliktmonitor. Reine Darstellungsordnung nach ISO-Ländercodes, keine Daten. */
import { countryByIso2 } from '@/core/parse';
import type { Bi } from '@/core/types';

export type WorldRegion = 'europe' | 'mena' | 'africa' | 'asia' | 'americas' | 'unknown' | 'multi';

const codes = (s: string) => new Set(s.split(' '));
const EUROPE = codes('AD AL AM AT AX AZ BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GE GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA XK');
const MENA = codes('AE BH DZ EG EH IL IQ IR JO KW LB LY MA OM PS QA SA SY TN TR YE');
const AFRICA = codes('AO BF BI BJ BW CD CF CG CI CM CV DJ ER ET GA GH GM GN GQ GW KE KM LR LS MG ML MR MU MW MZ NA NE NG RE RW SC SD SH SL SN SO SS ST SZ TD TG TZ UG YT ZA ZM ZW');
const AMERICAS = codes('AG AI AR AW BB BL BM BO BQ BR BS BZ CA CL CO CR CU CW DM DO EC FK GD GF GL GP GT GY HN HT JM KN KY LC MF MQ MS MX NI PA PE PM PR PY SR SV SX TC TT US UY VC VE VG VI');

export const WORLD_REGION_LABEL: Record<WorldRegion, Bi> = {
  europe: { de: 'Europa', en: 'Europe' },
  mena: { de: 'Naher Osten, Nordafrika', en: 'Middle East, North Africa' },
  africa: { de: 'Afrika südlich der Sahara', en: 'Sub-Saharan Africa' },
  asia: { de: 'Asien, Pazifik', en: 'Asia, Pacific' },
  americas: { de: 'Amerika', en: 'Americas' },
  multi: { de: 'Mehrere Regionen', en: 'Several regions' },
  unknown: { de: 'Ohne Land', en: 'No country' },
};

export function regionOfCountry(iso2: string): Exclude<WorldRegion, 'multi' | 'unknown'> {
  const c = iso2.toUpperCase();
  return EUROPE.has(c) ? 'europe' : MENA.has(c) ? 'mena' : AFRICA.has(c) ? 'africa' : AMERICAS.has(c) ? 'americas' : 'asia';
}

/** Region eines Konflikts: die gemeinsame Region seiner Länder, sonst „mehrere“; ohne Land „ohne Land“. */
export function regionOf(countries: readonly string[]): WorldRegion {
  if (!countries.length) return 'unknown';
  const set = new Set(countries.map(regionOfCountry));
  return set.size === 1 ? [...set][0] : 'multi';
}

/** Ländername in der Sprache der Oberfläche; unbekannte Codes bleiben als Code stehen */
export const countryLabel = (iso2: string, en: boolean) => {
  const c = countryByIso2(iso2);
  return c ? (en ? c.en : c.de) : iso2;
};

/** Mittelpunkt eines Landes für die Kartennavigation (kein Ereignisort). Ungültige Werte ergeben null. */
export function countryCenter(iso2: string): { lat: number; lon: number } | null {
  const c = countryByIso2(iso2);
  const lat = c?.lat, lon = c?.lon;
  return lat != null && lon != null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}
