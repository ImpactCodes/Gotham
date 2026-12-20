/** Regionen- und Stadtfilter der Kameraoberflächen. Reine Darstellungsordnung, keine Daten. */
import type { Bi } from '@/core/types';
import type { CameraKind, CameraStatus } from './logic';

export type RegionId = 'all' | 'fav' | 'de' | 'europe' | 'americas' | 'asia' | 'africa';

const codes = (s: string) => new Set(s.split(' '));
const EUROPE = codes('AD AL AT AX BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM TR UA VA XK');
const AMERICAS = codes('AG AI AR AW BB BL BM BO BQ BR BS BZ CA CL CO CR CU CW DM DO EC FK GD GF GL GP GT GY HN HT JM KN KY LC MF MQ MS MX NI PA PE PM PR PY SR SV SX TC TT US UY VC VE VG VI');
const AFRICA = codes('AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG EH ER ET GA GH GM GN GQ GW KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RE RW SC SD SH SL SN SO SS ST SZ TD TG TN TZ UG YT ZA ZM ZW');

export const REGIONS: readonly ({ id: RegionId } & Bi)[] = [
  { id: 'all', de: 'Alle', en: 'All' },
  { id: 'fav', de: 'Favoriten', en: 'Favourites' },
  { id: 'de', de: 'Deutschland', en: 'Germany' },
  { id: 'europe', de: 'Europa', en: 'Europe' },
  { id: 'americas', de: 'Amerika', en: 'Americas' },
  { id: 'asia', de: 'Asien · Pazifik', en: 'Asia · Pacific' },
  { id: 'africa', de: 'Afrika', en: 'Africa' },
];
export const isRegion = (v: string): v is RegionId => REGIONS.some((r) => r.id === v);

/** Erdteil eines Landes; ohne Landangabe gehört eine Kamera nur zu „Alle". Europa schließt Deutschland ein. */
export function continentOf(country?: string): Exclude<RegionId, 'all' | 'fav' | 'de'> | null {
  if (!country) return null;
  const c = country.toUpperCase();
  return EUROPE.has(c) ? 'europe' : AMERICAS.has(c) ? 'americas' : AFRICA.has(c) ? 'africa' : 'asia';
}
export function inRegion(region: RegionId, camera: { id: string; country?: string }, favorites: ReadonlySet<string>): boolean {
  if (region === 'all') return true;
  if (region === 'fav') return favorites.has(camera.id);
  if (region === 'de') return camera.country?.toUpperCase() === 'DE';
  return continentOf(camera.country) === region;
}

/* ── Priorisierte Städte (Anforderung 08.3) ───────────────────────────── */
export const PRIORITY_DE = ['Flensburg', 'Schleswig', 'Kiel', 'Lübeck', 'Hamburg', 'Bremen', 'Rostock', 'Hannover', 'Berlin', 'Frankfurt', 'Köln', 'Düsseldorf', 'München', 'Stuttgart', 'Leipzig', 'Dresden'];
export const PRIORITY_INT = ['New York', 'Washington', 'London', 'Paris', 'Tokio', 'Los Angeles', 'Amsterdam', 'Rom', 'Wien', 'Zürich', 'Istanbul', 'Dubai', 'Sydney', 'Singapur', 'Seoul', 'Toronto'];

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss').trim();
/** Andere Schreibweisen derselben Stadt, wie sie Anbieter liefern */
const ALIASES: Record<string, string> = {
  munich: 'München', muenchen: 'München', cologne: 'Köln', koeln: 'Köln', dusseldorf: 'Düsseldorf', duesseldorf: 'Düsseldorf', lubeck: 'Lübeck', luebeck: 'Lübeck',
  hanover: 'Hannover', 'frankfurt am main': 'Frankfurt', 'new york city': 'New York', 'washington, d.c.': 'Washington', 'washington d.c.': 'Washington', 'washington dc': 'Washington',
  tokyo: 'Tokio', rome: 'Rom', roma: 'Rom', vienna: 'Wien', zurich: 'Zürich', zuerich: 'Zürich', singapore: 'Singapur',
};
const KNOWN = new Map([...PRIORITY_DE, ...PRIORITY_INT].map((c) => [fold(c), c]));
/** Einheitlicher Stadtname für den Filter; unbekannte Städte bleiben, wie der Anbieter sie nennt. */
export const cityName = (raw?: string): string => {
  const name = raw?.trim();
  if (!name) return '';
  const key = fold(name);
  return ALIASES[key] ?? KNOWN.get(key) ?? name;
};

/* ── Beschriftungen ───────────────────────────────────────────────────── */
export const KIND: Record<CameraKind, Bi & { short: Bi }> = {
  live: { de: 'Livevideo', en: 'Live video', short: { de: 'Live', en: 'Live' } },
  still: { de: 'Standbild', en: 'Still image', short: { de: 'Bild', en: 'Still' } },
  timelapse: { de: 'Zeitraffer', en: 'Time-lapse', short: { de: 'Zeitraffer', en: 'Time-lapse' } },
  external: { de: 'Nur extern', en: 'External only', short: { de: 'Extern', en: 'External' } },
};

/** Farbe je Status nach 08.2 als Token; `unknown` und `external` sind dort nicht vorgesehen und bleiben neutral. */
export const STATUS_COLOR: Record<CameraStatus, string> = {
  live: 'var(--live)', still: 'var(--info)', timelapse: 'var(--series-5)', delayed: 'var(--warn)',
  offline: 'var(--line-control)', external: 'var(--text)', unknown: 'var(--text-3)',
};
