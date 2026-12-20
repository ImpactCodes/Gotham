/**
 * Einhängepunkt für die Orts- und Adresssuche der Karte. Der Geocoder selbst kommt aus dem Paket S-DE (`address.geocode`);
 * bis dahin findet die Suche nur eingegebene Koordinaten und meldet für alles andere „nicht verfügbar".
 */
import type { BBox } from '@/core/types';
import { parseCoordinates } from './geo';

export interface PlaceHit {
  id: string;
  /** Anzeigename, zum Beispiel „Holstenstraße 1, 24103 Kiel" */
  label: string;
  lon: number; lat: number;
  /** Ausdehnung des Treffers, falls bekannt: Die Karte zoomt darauf statt auf den Punkt */
  bbox?: BBox;
  /** Art des Treffers in Worten des Anbieters (Adresse, Ort, Land …) */
  kind?: string;
  /** Quelle für die Anzeige */
  source: string;
}
export interface GeocodeOptions { signal?: AbortSignal; limit?: number; lang?: 'de' | 'en'; near?: [lon: number, lat: number]; bbox?: BBox }
/** Wirft bei Fehlern (am besten `SourceError`); eine leere Liste bedeutet „keine Treffer". */
export type Geocoder = (query: string, o: GeocodeOptions) => Promise<PlaceHit[]>;

let geocoder: Geocoder | null = null;
/** Meldet den Geocoder an (Paket S-DE). Rückgabe meldet ihn wieder ab. */
export function registerGeocoder(fn: Geocoder): () => void {
  geocoder = fn;
  return () => { if (geocoder === fn) geocoder = null; };
}
export const hasGeocoder = () => geocoder !== null;

export type PlaceSearch =
  | { status: 'ok'; hits: PlaceHit[] }
  | { status: 'empty' }
  /** kein Geocoder angemeldet und die Eingabe ist keine Koordinate */
  | { status: 'unavailable' }
  | { status: 'error'; error: unknown };

/** Sucht Orte. Koordinaten werden immer lokal erkannt; Namen und Adressen nur mit angemeldetem Geocoder. */
export async function searchPlaces(query: string, o: GeocodeOptions = {}): Promise<PlaceSearch> {
  const q = query.trim();
  if (!q) return { status: 'empty' };
  const at = parseCoordinates(q);
  if (at) return { status: 'ok', hits: [{ id: `coord:${at[0]},${at[1]}`, label: q, lon: at[0], lat: at[1], kind: 'coordinate', source: 'Eingabe' }] };
  if (!geocoder) return { status: 'unavailable' };
  try {
    const hits = await geocoder(q, o);
    return hits.length ? { status: 'ok', hits } : { status: 'empty' };
  } catch (error) {
    if ((error as { name?: string } | null)?.name === 'AbortError') throw error;
    return { status: 'error', error };
  }
}
