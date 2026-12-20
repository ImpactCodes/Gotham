/**
 * Antworten von Nominatim, Photon, Geoapify und Overpass in einheitliche Treffer übersetzen.
 * Werfen heißt „Antwort unbrauchbar", eine leere Liste heißt „keine Treffer".
 *
 * Datenschutz (Anforderung 16): Übernommen werden nur Einrichtungen und Gewerbe der gewählten Kategorien. Objekte ohne
 * passendes Merkmal (Wohnhäuser, benannte Gebäude, Grundstücke), nicht öffentliche Objekte (`access=private|no`) und
 * Objekte mit reiner Wohnnutzung fallen weg. Kontaktdaten nur als Telefon, E-Mail und Website des Objekts; Mobilnummern nie.
 */
import { tr } from '@/core/i18n';
import { SourceError } from '@/core/source';
import type { BBox } from '@/core/types';
import { classifyGeoapify, classifyTags, type Tags } from './categories';
import type { AddressHit, OverpassAttempt, Place, PoiCategory, PoiFailure } from './types';

export const OSM_ATTRIBUTION = '© OpenStreetMap-Mitwirkende, ODbL 1.0';
export const GEOAPIFY_ATTRIBUTION = 'Powered by Geoapify · © OpenStreetMap-Mitwirkende, ODbL 1.0';
export const PHOTON_ATTRIBUTION = 'Photon (komoot) · © OpenStreetMap-Mitwirkende, ODbL 1.0';

/* ── Kleinkram ────────────────────────────────────────────────────────── */
const num = (v: unknown): number | undefined => {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined);
const validLat = (v: number | undefined): v is number => v != null && Math.abs(v) <= 90;
const validLon = (v: number | undefined): v is number => v != null && Math.abs(v) <= 180;

const OSM_TYPES: Record<string, 'node' | 'way' | 'relation'> = { node: 'node', way: 'way', relation: 'relation', n: 'node', w: 'way', r: 'relation' };
const osmType = (v: unknown) => (typeof v === 'string' ? OSM_TYPES[v.toLowerCase()] : undefined);

/** Ausdehnung prüfen und auf [West, Süd, Ost, Nord] bringen */
function box(w?: number, s?: number, e?: number, n?: number): BBox | undefined {
  if (!validLon(w) || !validLon(e) || !validLat(s) || !validLat(n)) return undefined;
  return [Math.min(w, e), Math.min(s, n), Math.max(w, e), Math.max(s, n)];
}

/* ── Geocoding ────────────────────────────────────────────────────────── */
/** Nominatim `format=jsonv2` (mit `addressdetails=1`). `boundingbox` ist [Süd, Nord, West, Ost] als Text. */
export function parseNominatim(body: unknown): AddressHit[] {
  if (!Array.isArray(body)) throw new Error('Nominatim: Liste erwartet');
  return body.flatMap((r: any): AddressHit[] => {
    const lat = num(r?.lat), lon = num(r?.lon);
    if (!validLat(lat) || !validLon(lon)) return [];
    const type = osmType(r.osm_type);
    const osmId = num(r.osm_id);
    const a = r.address && typeof r.address === 'object' ? r.address : {};
    const bb = Array.isArray(r.boundingbox) ? r.boundingbox.map(num) : [];
    return [{
      id: type && osmId != null ? `nominatim:${type}/${osmId}` : `nominatim:${str(r.place_id) ?? `${lat},${lon}`}`,
      provider: 'nominatim',
      label: str(r.display_name) ?? str(r.name) ?? `${lat}, ${lon}`,
      name: str(r.name),
      lat, lon,
      bbox: box(bb[2], bb[0], bb[3], bb[1]),
      kind: str(r.addresstype) ?? str(r.type),
      country: str(a.country_code)?.toUpperCase(),
      countryName: str(a.country),
      region: str(a.state),
      county: str(a.county),
      city: str(a.city) ?? str(a.town) ?? str(a.village) ?? str(a.hamlet) ?? str(a.municipality),
      postcode: str(a.postcode),
      street: str(a.road) ?? str(a.pedestrian),
      housenumber: str(a.house_number),
      importance: num(r.importance),
      osm: type && osmId != null ? { type, id: osmId } : undefined,
      attribution: OSM_ATTRIBUTION,
    }];
  });
}

/** Photon: GeoJSON mit `[lon, lat]`; `extent` ist [West, Nord, Ost, Süd]. */
export function parsePhoton(body: any): AddressHit[] {
  if (body?.type !== 'FeatureCollection' || !Array.isArray(body.features)) throw new Error('Photon: keine FeatureCollection');
  return body.features.flatMap((f: any): AddressHit[] => {
    const [lon, lat] = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates.map(num) : [];
    if (!validLat(lat) || !validLon(lon)) return [];
    const p = f.properties ?? {};
    const type = osmType(p.osm_type);
    const osmId = num(p.osm_id);
    const street = [str(p.street), str(p.housenumber)].filter(Boolean).join(' ');
    const town = [str(p.postcode), str(p.city) ?? str(p.district)].filter(Boolean).join(' ');
    const label = [str(p.name), street, town, str(p.state), str(p.country)].filter((x, i, all) => x && all.indexOf(x) === i).join(', ');
    const ext = Array.isArray(p.extent) ? p.extent.map(num) : [];
    return [{
      id: type && osmId != null ? `photon:${type}/${osmId}` : `photon:${lat},${lon}`,
      provider: 'photon',
      label: label || `${lat}, ${lon}`,
      name: str(p.name),
      lat, lon,
      bbox: box(ext[0], ext[3], ext[2], ext[1]),
      kind: str(p.type) ?? str(p.osm_value),
      country: str(p.countrycode)?.toUpperCase(),
      countryName: str(p.country),
      region: str(p.state),
      county: str(p.county),
      city: str(p.city),
      postcode: str(p.postcode),
      street: str(p.street),
      housenumber: str(p.housenumber),
      osm: type && osmId != null ? { type, id: osmId } : undefined,
      attribution: PHOTON_ATTRIBUTION,
    }];
  });
}

/** Geoapify Geocoding mit `format=json`: `{ results: [...] }`; `bbox` ist `{ lon1, lat1, lon2, lat2 }`. */
export function parseGeoapifyGeocode(body: any): AddressHit[] {
  if (!body || typeof body !== 'object' || !Array.isArray(body.results)) throw new Error('Geoapify: results fehlt');
  return body.results.flatMap((r: any): AddressHit[] => {
    const lat = num(r?.lat), lon = num(r?.lon);
    if (!validLat(lat) || !validLon(lon)) return [];
    const b = r.bbox ?? {};
    const raw = r.datasource?.raw ?? {};
    const type = osmType(raw.osm_type);
    const osmId = num(raw.osm_id);
    return [{
      id: `geoapify:${str(r.place_id) ?? `${lat},${lon}`}`,
      provider: 'geoapify',
      label: str(r.formatted) || [str(r.address_line1), str(r.address_line2)].filter(Boolean).join(', ') || `${lat}, ${lon}`,
      name: str(r.name),
      lat, lon,
      bbox: box(num(b.lon1), num(b.lat1), num(b.lon2), num(b.lat2)),
      kind: str(r.result_type),
      country: str(r.country_code)?.toUpperCase(),
      countryName: str(r.country),
      region: str(r.state),
      county: str(r.county),
      city: str(r.city),
      postcode: str(r.postcode),
      street: str(r.street),
      housenumber: str(r.housenumber),
      importance: num(r.rank?.importance) ?? num(r.rank?.confidence),
      osm: type && osmId != null ? { type, id: Math.abs(osmId) } : undefined,
      attribution: GEOAPIFY_ATTRIBUTION,
    }];
  });
}

/* ── Overpass ─────────────────────────────────────────────────────────── */
/** Fehler der Umgebungssuche mit genauer Ausfallart; `kind` bleibt die Fehlerart des Quellenmanagers. */
export class PoiError extends SourceError {
  readonly failure: PoiFailure;
  readonly attempts: number;
  /** Overpass: alle Instanzen der Ausweichkette mit Ergebnis */
  readonly tried?: OverpassAttempt[];
  constructor(failure: PoiFailure, base: SourceError, attempts = 1, tried?: OverpassAttempt[]) {
    super(base.kind, base.sourceId, base.message, { status: base.status, retryAt: base.retryAt, cause: base.cause ?? base });
    this.name = 'PoiError';
    this.failure = failure;
    this.attempts = attempts;
    if (tried) this.tried = tried;
  }
}

export interface OsmElement { type: 'node' | 'way' | 'relation'; id: number; lat: number; lon: number; tags: Tags }

/** Herkunft eines Overpass-Ergebnisses: Instanz der Ausweichkette */
export interface OsmMeta { fetchedAt: number; stale: boolean; sourceId?: string; sourceName?: string }

/**
 * Overpass `[out:json]` mit `out center tags`. Ein Laufzeitfehler des Servers steht als `remark` in einer Antwort mit
 * HTTP 200 (oft mit unvollständigen Elementen): Das ist ein Ausfall, kein Ergebnis.
 */
export function parseOverpass(body: any): { elements: OsmElement[]; osmBase?: string } {
  if (!body || typeof body !== 'object' || !Array.isArray(body.elements)) throw new Error('Overpass: elements fehlt');
  const remark = typeof body.remark === 'string' ? body.remark : '';
  if (/runtime error/i.test(remark)) {
    const failure: PoiFailure = /timed? ?out|timeout/i.test(remark) ? 'server_timeout' : /memory/i.test(remark) ? 'overloaded' : 'server_error';
    const message = failure === 'server_timeout'
      ? tr('Overpass hat die Abfrage wegen Zeitüberschreitung abgebrochen (Server ausgelastet).', 'Overpass aborted the query after its time limit (server busy).')
      : tr(`Overpass meldet einen Laufzeitfehler: ${remark.slice(0, 160)}`, `Overpass reports a runtime error: ${remark.slice(0, 160)}`);
    throw new PoiError(failure, new SourceError(failure === 'server_timeout' ? 'timeout' : 'http', 'overpass', message));
  }
  const elements: OsmElement[] = [];
  for (const e of body.elements) {
    const type = osmType(e?.type);
    const id = num(e?.id);
    const lat = num(e?.lat ?? e?.center?.lat), lon = num(e?.lon ?? e?.center?.lon);
    if (!type || id == null || !validLat(lat) || !validLon(lon)) continue;
    const tags: Tags = {};
    if (e.tags && typeof e.tags === 'object') for (const [k, v] of Object.entries(e.tags)) if (typeof v === 'string') tags[k] = v;
    elements.push({ type, id, lat, lon, tags });
  }
  return { elements, osmBase: str(body.osm3s?.timestamp_osm_base) };
}

/* ── Datenschutz und Kontaktdaten ─────────────────────────────────────── */
const RESIDENTIAL = new Set(['house', 'residential', 'detached', 'semidetached_house', 'terrace', 'apartments', 'bungalow', 'houseboat', 'static_caravan', 'farm', 'dormitory']);

/**
 * true: Objekt darf nicht übernommen werden. Nicht öffentlich (`access=private|no`) oder Wohnnutzung ohne eigenes
 * Gewerbemerkmal (`building=house` usw. ohne `amenity`, `shop`, `tourism`, `craft`, `office`, `healthcare`, `emergency`).
 */
export function isPrivateEntry(tags: Tags): boolean {
  const access = tags.access?.trim().toLowerCase();
  if (access === 'private' || access === 'no') return true;
  const building = tags.building?.trim().toLowerCase();
  const business = ['amenity', 'shop', 'tourism', 'craft', 'office', 'healthcare', 'emergency', 'railway', 'highway', 'public_transport'].some((k) => tags[k]);
  return (!!building && RESIDENTIAL.has(building) && !business) || (tags.landuse === 'residential' && !business);
}

/** Nur http(s)-Adressen; „www.beispiel.de" bekommt https:// vorangestellt. */
export function cleanWebsite(v: unknown): string | null {
  const s = str(v)?.split(/\s*;\s*/)[0];
  if (!s) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : /^[\w-]+(\.[\w-]+)+([/?#].*)?$/.test(s) ? `https://${s}` : null;
  if (!candidate) return null;
  try {
    const u = new URL(candidate);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}
export function cleanEmail(v: unknown): string | null {
  const s = str(v)?.split(/\s*;\s*/)[0];
  return s && /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/.test(s) ? s : null;
}
export function cleanPhone(v: unknown): string | null {
  const s = str(v)?.split(/\s*;\s*/)[0];
  return s && /^[+()\d][\d\s()/.+-]{4,30}$/.test(s) ? s.replace(/\s+/g, ' ') : null;
}

/** Postanschrift aus `addr:*` */
export function osmAddress(t: Tags): string | null {
  const street = [t['addr:street'] ?? t['addr:place'], t['addr:housenumber']].filter(Boolean).join(' ');
  const town = [t['addr:postcode'], t['addr:city'] ?? t['addr:suburb']].filter(Boolean).join(' ');
  return [street, town].filter(Boolean).join(', ') || null;
}

const osmUrl = (type: string, id: number) => `https://www.openstreetmap.org/${type}/${id}`;

/**
 * OSM-Objekt als Treffer, sofern es zu einer gewählten Kategorie gehört und kein privater Eintrag ist. Die Kennung bleibt
 * `overpass:<typ>/<id>`, gleich welche Instanz geantwortet hat; `meta.sourceId` und `meta.sourceName` nennen die Instanz.
 */
export function osmPlace(e: OsmElement, wanted: readonly PoiCategory[], meta: OsmMeta):
  { place: Place } | { dropped: 'private' | 'unmatched' } {
  if (isPrivateEntry(e.tags)) return { dropped: 'private' };
  const category = classifyTags(e.tags, wanted);
  if (!category) return { dropped: 'unmatched' };
  const t = e.tags;
  return {
    place: {
      id: `overpass:${e.type}/${e.id}`, osmKey: `osm:${e.type}/${e.id}`,
      name: str(t.name) ?? str(t.brand) ?? null, category, lat: e.lat, lon: e.lon, distanceM: null,
      address: osmAddress(t), openingHours: str(t.opening_hours) ?? null,
      website: cleanWebsite(t.website ?? t['contact:website'] ?? t.url),
      phone: cleanPhone(t.phone ?? t['contact:phone']), email: cleanEmail(t.email ?? t['contact:email']),
      operator: str(t.operator) ?? null, cuisine: str(t.cuisine) ?? null,
      provider: 'overpass', sourceId: meta.sourceId ?? 'overpass', sourceName: meta.sourceName ?? 'OpenStreetMap (Overpass)', attribution: OSM_ATTRIBUTION,
      fetchedAt: meta.fetchedAt, stale: meta.stale, osmUrl: osmUrl(e.type, e.id),
    },
  };
}

/* ── Photon (Teilergebnis) ────────────────────────────────────────────── */
export interface PhotonFeature { lat: number; lon: number; props: Record<string, any> }

/** Photon-Antwort (GeoJSON) für die Umgebungssuche; Werfen heißt unbrauchbar, eine leere Liste keine Treffer. */
export function parsePhotonPlaces(body: any): PhotonFeature[] {
  if (body?.type !== 'FeatureCollection' || !Array.isArray(body.features)) throw new Error('Photon: keine FeatureCollection');
  return body.features.flatMap((f: any): PhotonFeature[] => {
    const [lon, lat] = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates.map(num) : [];
    return validLat(lat) && validLon(lon) ? [{ lat, lon, props: f.properties ?? {} }] : [];
  });
}

/**
 * Photon-Treffer als Ort. Photon nennt nur das Hauptmerkmal (`osm_key`/`osm_value`), Name und Anschrift; Öffnungszeiten,
 * Kontakt und Küche fehlen. Die Kennung bleibt `photon:<typ>/<id>`, derselbe OSM-Datensatz wie bei Overpass per `osmKey`.
 */
export function photonPlace(f: PhotonFeature, wanted: readonly PoiCategory[], meta: { fetchedAt: number; stale: boolean }):
  { place: Place } | { dropped: 'private' | 'unmatched' } {
  const p = f.props;
  const key = str(p.osm_key);
  const value = str(p.osm_value);
  const tags: Tags = { ...(key && value ? { [key]: value } : {}), name: str(p.name) };
  const extra = p.extra && typeof p.extra === 'object' ? p.extra : {};
  for (const [k, v] of Object.entries(extra)) if (typeof v === 'string' && !(k in tags)) tags[k] = v;
  if (isPrivateEntry(tags)) return { dropped: 'private' };
  const category = classifyTags(tags, wanted);
  if (!category) return { dropped: 'unmatched' };
  const type = osmType(p.osm_type);
  const osmId = num(p.osm_id);
  const osm = type && osmId != null ? { type, id: Math.abs(osmId) } : null;
  const street = [str(p.street), str(p.housenumber)].filter(Boolean).join(' ');
  const town = [str(p.postcode), str(p.city) ?? str(p.locality) ?? str(p.district)].filter(Boolean).join(' ');
  return {
    place: {
      id: osm ? `photon:${osm.type}/${osm.id}` : `photon:${f.lat},${f.lon}`, osmKey: osm ? `osm:${osm.type}/${osm.id}` : null,
      name: str(p.name) ?? null, category, lat: f.lat, lon: f.lon, distanceM: null,
      address: [street, town].filter(Boolean).join(', ') || null,
      openingHours: str(extra.opening_hours) ?? null, website: cleanWebsite(extra.website), phone: cleanPhone(extra.phone), email: cleanEmail(extra.email),
      operator: str(extra.operator) ?? null, cuisine: str(extra.cuisine) ?? null,
      provider: 'photon', sourceId: 'photon', sourceName: tr('Photon (komoot), Teilergebnis', 'Photon (komoot), partial result'), attribution: PHOTON_ATTRIBUTION,
      fetchedAt: meta.fetchedAt, stale: meta.stale, osmUrl: osm ? osmUrl(osm.type, osm.id) : null,
    },
  };
}

/* ── Geoapify Places ──────────────────────────────────────────────────── */
export interface GeoapifyFeature { lat: number; lon: number; props: Record<string, any> }

export function parseGeoapifyPlaces(body: any): GeoapifyFeature[] {
  if (body?.type !== 'FeatureCollection' || !Array.isArray(body.features)) throw new Error('Geoapify: keine FeatureCollection');
  return body.features.flatMap((f: any): GeoapifyFeature[] => {
    const p = f?.properties ?? {};
    const [glon, glat] = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates.map(num) : [];
    const lat = num(p.lat) ?? glat, lon = num(p.lon) ?? glon;
    return validLat(lat) && validLon(lon) ? [{ lat, lon, props: p }] : [];
  });
}

/** Geoapify-Treffer als Ort. Die OSM-Rohmerkmale (`datasource.raw`) gelten für Datenschutz und Zuordnung mit. */
export function geoapifyPlace(f: GeoapifyFeature, wanted: readonly PoiCategory[], meta: { fetchedAt: number; stale: boolean }):
  { place: Place } | { dropped: 'private' | 'unmatched' } {
  const p = f.props;
  const raw: Tags = {};
  const source = p.datasource?.raw;
  if (source && typeof source === 'object') for (const [k, v] of Object.entries(source)) if (typeof v === 'string') raw[k] = v;
  const categories: string[] = Array.isArray(p.categories) ? p.categories.filter((c: unknown): c is string => typeof c === 'string') : [];
  if (isPrivateEntry(raw)) return { dropped: 'private' };
  const category = classifyGeoapify(categories, wanted) ?? classifyTags(raw, wanted);
  if (!category) return { dropped: 'unmatched' };
  const type = osmType(source?.osm_type);
  const osmId = num(source?.osm_id);
  const osm = type && osmId != null ? { type, id: Math.abs(osmId) } : null;
  const contact = p.contact && typeof p.contact === 'object' ? p.contact : {};
  const address = str(p.address_line2) ?? str(p.formatted) ?? null;
  return {
    place: {
      id: `geoapify:${str(p.place_id) ?? `${f.lat},${f.lon}`}`, osmKey: osm ? `osm:${osm.type}/${osm.id}` : null,
      name: str(p.name) ?? str(raw.name) ?? str(raw.brand) ?? null, category, lat: f.lat, lon: f.lon, distanceM: null,
      address: address && address !== str(p.name) ? address : osmAddress(raw),
      openingHours: str(p.opening_hours) ?? str(raw.opening_hours) ?? null,
      website: cleanWebsite(p.website ?? raw.website ?? raw['contact:website']),
      phone: cleanPhone(contact.phone ?? raw.phone ?? raw['contact:phone']),
      email: cleanEmail(contact.email ?? raw.email ?? raw['contact:email']),
      operator: str(raw.operator) ?? null, cuisine: str(raw.cuisine) ?? null,
      provider: 'geoapify', sourceId: 'geoapify', sourceName: 'Geoapify Places', attribution: GEOAPIFY_ATTRIBUTION,
      fetchedAt: meta.fetchedAt, stale: meta.stale, osmUrl: osm ? osmUrl(osm.type, osm.id) : null,
    },
  };
}
