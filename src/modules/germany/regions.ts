/**
 * Gebiete der Deutschland-Ansicht: Kartenausschnitt und Bundesländer für die Filter der Listen. Schleswig-Holstein und
 * Norddeutschland stehen vorn (Anforderung 30, Layouts GERMANY und NORTH GERMANY). Reine Darstellungsordnung, keine Daten.
 */
import { inBBox } from '@/core/layer-runtime';
import type { BBox, Bi } from '@/core/types';

export type RegionId = 'de' | 'north' | 'sh' | 'hh' | 'kiel' | 'flensburg' | 'luebeck';

export interface Region extends Bi {
  id: RegionId;
  short: Bi;
  bbox: BBox;
  /** Bundesländer, deren Regionalfeeds zu diesem Gebiet gehören; leer = nur über den Kartenort */
  states: string[];
  /** Länderkürzel, wie DWD sie in `GC_STATE` liefert (Niedersachsen als NI und NS); leer = nur über den Ausschnitt */
  stateCodes: string[];
  /** Ortsnamen, die in Meldungen ohne Koordinaten das Gebiet kennzeichnen */
  places: string[];
}

export const REGIONS: readonly Region[] = [
  { id: 'de', de: 'Deutschland', en: 'Germany', short: { de: 'DE', en: 'DE' }, bbox: [5.6, 47.0, 15.3, 55.2], states: [], stateCodes: [], places: [] },
  {
    id: 'north', de: 'Norddeutschland', en: 'Northern Germany', short: { de: 'Nord', en: 'North' }, bbox: [6.4, 51.5, 14.7, 55.2],
    states: ['Schleswig-Holstein', 'Hamburg', 'Bremen', 'Niedersachsen', 'Mecklenburg-Vorpommern'], stateCodes: ['SH', 'HH', 'HB', 'NI', 'NS', 'MV'], places: [],
  },
  { id: 'sh', de: 'Schleswig-Holstein', en: 'Schleswig-Holstein', short: { de: 'SH', en: 'SH' }, bbox: [7.8, 53.35, 11.4, 55.1], states: ['Schleswig-Holstein'], stateCodes: ['SH'], places: [] },
  { id: 'hh', de: 'Hamburg', en: 'Hamburg', short: { de: 'Hamburg', en: 'Hamburg' }, bbox: [9.7, 53.38, 10.35, 53.75], states: ['Hamburg'], stateCodes: ['HH'], places: ['Hamburg'] },
  { id: 'kiel', de: 'Kiel und Kieler Förde', en: 'Kiel and Kiel Fjord', short: { de: 'Kiel', en: 'Kiel' }, bbox: [9.95, 54.24, 10.38, 54.5], states: [], stateCodes: [], places: ['Kiel', 'Laboe', 'Heikendorf', 'Altenholz', 'Kronshagen'] },
  { id: 'flensburg', de: 'Flensburg und Flensburger Förde', en: 'Flensburg and Flensburg Fjord', short: { de: 'Flensburg', en: 'Flensburg' }, bbox: [9.25, 54.7, 10.05, 54.93], states: [], stateCodes: [], places: ['Flensburg', 'Glücksburg', 'Harrislee', 'Handewitt'] },
  { id: 'luebeck', de: 'Lübeck und Lübecker Bucht', en: 'Lübeck and Lübeck Bay', short: { de: 'Lübeck', en: 'Lübeck' }, bbox: [10.5, 53.78, 11.05, 54.08], states: [], stateCodes: [], places: ['Lübeck', 'Travemünde', 'Bad Schwartau', 'Timmendorfer Strand'] },
];

export const regionById = (id: string): Region => REGIONS.find((r) => r.id === id) ?? REGIONS[0];
export const isRegionId = (v: unknown): v is RegionId => typeof v === 'string' && REGIONS.some((r) => r.id === v);

/** Liegt ein Punkt im Gebiet? Für ganz Deutschland gilt der Ausschnitt nur grob; Objekte der deutschen Ebenen liegen ohnehin darin. */
export const inRegion = (r: Region, lon: number | null | undefined, lat: number | null | undefined) =>
  lon != null && lat != null && Number.isFinite(lon) && Number.isFinite(lat) && inBBox(r.bbox, lon, lat);

/**
 * Gehört ein Kartenobjekt zum Gebiet? Liefert die Quelle das Bundesland als Kürzel (DWD `props.state`), entscheidet das;
 * sonst der Ausschnitt (am Rand können Nachbarregionen hineinragen, z. B. das Ruhrgebiet bei „Norddeutschland“).
 */
export function itemInRegion(r: Region, i: { lon: number; lat: number; props?: Record<string, unknown> }): boolean {
  if (r.id === 'de') return true;
  const code = typeof i.props?.state === 'string' && /^[A-Za-z]{2}$/.test(i.props.state) ? i.props.state.toUpperCase() : null;
  if (code && r.stateCodes.length) return r.stateCodes.includes(code);
  return inRegion(r, i.lon, i.lat);
}

/** Nennt ein Bundesland-Feld (Regionalfeed, auch „Berlin/Brandenburg“) eines der Länder des Gebiets? */
export function stateMatches(r: Region, value: string | null | undefined): boolean {
  if (!value || !r.states.length) return false;
  const parts = value.split('/').map((s) => s.trim().toLowerCase());
  return r.states.some((s) => parts.includes(s.toLowerCase()));
}

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
/** Nennt der Ortsname eines der Orte des Gebiets? */
export const placeMatches = (r: Region, place: string | null | undefined) => !!place && r.places.some((p) => fold(place).includes(fold(p)));
