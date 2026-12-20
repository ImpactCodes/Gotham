/**
 * Gemeinsame Regeln für gespeicherte Adressen (`saved.ts`) und die Übernahme in Fallakten (`to-case.ts`):
 * wann zwei Treffer dieselbe Anschrift sind, welche Kennungen eines Anbieters dauerhaft sind, und eine Schreibreihenfolge,
 * damit zwei schnelle Klicks keine Dubletten anlegen.
 */
import { fold } from '@/modules/objects/logic/model';
import { distanceM } from './poi';
import type { AddressHit, GeoProvider, Place } from './types';

/** Zwei Punkte gelten als dieselbe Stelle, wenn sie höchstens so weit auseinanderliegen (Meter). */
export const SAME_PLACE_M = 15;

export const GEO_PROVIDERS: readonly GeoProvider[] = ['geoapify', 'nominatim', 'photon'];
export const isGeoProvider = (v: unknown): v is GeoProvider => typeof v === 'string' && (GEO_PROVIDERS as readonly string[]).includes(v);

export const validCoord = (lat: unknown, lon: unknown): boolean =>
  typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

export const metersBetween = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => distanceM(a, b);

/** Teile einer Anschrift, soweit der Anbieter sie nennt */
export interface AddressParts {
  label: string;
  name?: string | null;
  street?: string | null; housenumber?: string | null; postcode?: string | null; city?: string | null;
  osm?: { type: string; id: number } | null;
}

const houseNo = (s: string | null | undefined) => (s ? s.toLowerCase().replace(/\s+/g, '') : '');
const has = (s: string | null | undefined): s is string => typeof s === 'string' && s.trim() !== '';

/**
 * Gleiche Anschrift? Dasselbe OSM-Objekt ist immer gleich. Zwei verschiedene Namen (zwei Geschäfte im selben Haus) sind nie
 * gleich. Sonst entscheiden Straße und Hausnummer (dazu Postleitzahl oder Ort, wenn beide sie nennen); ohne diese Teile
 * die vollständige Anzeige. Die Entfernung prüft der Aufrufer.
 */
export function sameAddress(a: AddressParts, b: AddressParts): boolean {
  if (a.osm && b.osm && a.osm.type === b.osm.type && a.osm.id === b.osm.id) return true;
  if (has(a.name) && has(b.name) && fold(a.name) !== fold(b.name)) return false;
  if (has(a.street) && has(a.housenumber) && has(b.street) && has(b.housenumber)) {
    if (fold(a.street) !== fold(b.street) || houseNo(a.housenumber) !== houseNo(b.housenumber)) return false;
    if (has(a.postcode) && has(b.postcode)) return a.postcode.replace(/\s+/g, '') === b.postcode.replace(/\s+/g, '');
    if (has(a.city) && has(b.city)) return fold(a.city) === fold(b.city);
    return true;
  }
  return has(a.label) && has(b.label) && fold(a.label) === fold(b.label);
}

/** Kennung aus Koordinaten (`52.5,13.4`), die ein Anbieter mangels eigener Kennung bildet: nicht dauerhaft */
const COORD_ID = /^-?\d+(?:\.\d+)?,\s*-?\d+(?:\.\d+)?$/;
const after = (id: string) => id.slice(id.indexOf(':') + 1);

/**
 * Dauerhafte Kennungen eines Geocoder-Treffers als Register → Wert (`{ osm: 'way/123' }`). Die interne `place_id` von
 * Nominatim gilt nur für eine Instanz und zählt nicht; Geoapify vergibt eine eigene `place_id`.
 */
export function hitExternalIds(hit: AddressHit): Record<string, string> {
  const out: Record<string, string> = {};
  if (hit.osm && Number.isFinite(hit.osm.id)) out.osm = `${hit.osm.type}/${hit.osm.id}`;
  if (hit.provider === 'geoapify' && hit.id.startsWith('geoapify:')) {
    const v = after(hit.id);
    if (v && !COORD_ID.test(v)) out.geoapify = v;
  }
  return out;
}

/** Dauerhafte Kennungen eines Orts der Umgebungssuche (`{ osm: 'node/123' }`, `{ geoapify: '…' }`, `{ webcam: '…' }`) */
export function placeExternalIds(p: Place): Record<string, string> {
  const out: Record<string, string> = {};
  if (p.osmKey?.startsWith('osm:')) out.osm = after(p.osmKey);
  if (p.provider === 'geoapify' && p.id.startsWith('geoapify:')) {
    const v = after(p.id);
    if (v && !COORD_ID.test(v)) out.geoapify = v;
  }
  if (p.provider === 'webcams' && p.cameraId) out.webcam = p.cameraId;
  return out;
}

/** Kennung eines Datensatzes beim Anbieter ohne Präfix der App (`overpass:node/1` → `node/1`) */
export const nativeIdOf = (id: string) => after(id);

/** Kurzname eines Treffers: Name, sonst Straße mit Hausnummer und Ort, sonst die Anzeige des Anbieters */
export function hitTitle(hit: AddressHit): string {
  if (has(hit.name)) return hit.name.trim();
  const street = [hit.street, hit.housenumber].filter(has).join(' ');
  if (street) return [street, hit.city].filter(has).join(', ');
  return hit.label.trim();
}

/* ── Schreibreihenfolge ───────────────────────────────────────────────── */
let queue: Promise<unknown> = Promise.resolve();
/**
 * Führt Schreibvorgänge der Adresssuche nacheinander aus: Zwei schnelle Klicks auf „Speichern“ oder „In Fall übernehmen“
 * sehen jeweils das Ergebnis des vorigen und legen nichts doppelt an. Ein Fehler hält die Schlange nicht an.
 */
export function serialWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}
