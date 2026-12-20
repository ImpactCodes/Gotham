/**
 * Umgebungssuche `nearby(center, radiusM, cats)` (Anforderung 16, AK 18). Radien 100 m bis 10 km und benutzerdefiniert
 * (50 m bis 20 km). Entfernungen rechnet GOTHAM selbst; Treffer außerhalb des Radius fallen weg, auch wenn der Anbieter
 * sie liefert. „Abruf fehlgeschlagen" (`error`, `partial`) und „keine Treffer" (`empty`) bleiben getrennt.
 */
import type { GeoItem } from '@/core/types';
import { categoryDef, categoryLabel, isPoiCategory } from './categories';
import { searchPois } from './poi';
import type { NearbyOptions, NearbyResult, NearbyStatus, Place, PoiCategory } from './types';

/** Vorgegebene Radien in Metern */
export const RADII = [100, 250, 500, 1000, 2000, 5000, 10_000] as const;
export const MIN_RADIUS_M = 50;
export const MAX_RADIUS_M = 20_000;
export const DEFAULT_LIMIT_PER_CATEGORY = 200;
const MAX_LIMIT_PER_CATEGORY = 1000;
/** Höchstzahl der Overpass-Objekte einer Umgebungssuche (die Ebenen kappen bei 2000) */
const NEARBY_OVERPASS_LIMIT = 5000;

export type Center = { lat: number; lon: number } | [lon: number, lat: number];

/** Gültiger Radius in ganzen Metern; wirft `RangeError` außerhalb von 50 m bis 20 km. */
export function checkRadius(radiusM: number): number {
  if (!Number.isFinite(radiusM)) throw new RangeError('Radius fehlt');
  const r = Math.round(radiusM);
  if (r < MIN_RADIUS_M || r > MAX_RADIUS_M) throw new RangeError(`Radius ${r} m außerhalb von ${MIN_RADIUS_M} m bis ${MAX_RADIUS_M} m`);
  return r;
}
export const isValidRadius = (radiusM: number) => Number.isFinite(radiusM) && Math.round(radiusM) >= MIN_RADIUS_M && Math.round(radiusM) <= MAX_RADIUS_M;

export function toCenter(c: Center): { lat: number; lon: number } {
  const [lon, lat] = Array.isArray(c) ? c : [c.lon, c.lat];
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new RangeError('Mittelpunkt ungültig');
  return { lat, lon };
}

/** Status aus beantworteten, ausgefallenen und nur teilweise beantworteten Kategorien (Photon) */
function statusOf(categories: PoiCategory[], failed: Set<PoiCategory>, subset: Set<PoiCategory>, found: number): NearbyStatus {
  if (!failed.size) return subset.size ? 'partial' : found ? 'ok' : 'empty';
  return categories.some((c) => !failed.has(c)) ? 'partial' : 'error';
}

/**
 * Einrichtungen und Gewerbe im Umkreis. Wirft `RangeError` bei ungültigem Mittelpunkt, Radius oder ohne Kategorie und
 * `AbortError` bei Abbruch; alle Ausfälle der Anbieter stehen im Ergebnis.
 */
export async function nearby(center: Center, radiusM: number, cats: readonly PoiCategory[], o: NearbyOptions = {}): Promise<NearbyResult> {
  const c = toCenter(center);
  const r = checkRadius(radiusM);
  const categories = [...new Set(cats)].filter(isPoiCategory);
  if (!categories.length) throw new RangeError('Keine Kategorie gewählt');
  const cap = Math.max(1, Math.min(MAX_LIMIT_PER_CATEGORY, Math.round(o.limitPerCategory ?? DEFAULT_LIMIT_PER_CATEGORY)));

  // Die Overpass-Ausweichkette ersetzt die Wiederholung beim selben Server; mehr Objekte, weil Overpass nicht nach Nähe kappt
  const s = await searchPois({ kind: 'circle', lat: c.lat, lon: c.lon, radiusM: r }, categories, {
    signal: o.signal, lang: o.lang, overpassRetries: o.overpassRetries ?? 0, retryDelayMs: o.retryDelayMs, overpassLimit: NEARBY_OVERPASS_LIMIT,
  });

  const sorted = s.places.sort((a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0) || (a.name ?? '').localeCompare(b.name ?? ''));
  const counts: NearbyResult['counts'] = {};
  const truncated: NearbyResult['truncated'] = {};
  const places: Place[] = [];
  for (const p of sorted) {
    const n = (counts[p.category] = (counts[p.category] ?? 0) + 1);
    if (n <= cap) places.push(p);
    else truncated[p.category] = (truncated[p.category] ?? 0) + 1;
  }
  const failed = new Set(s.failures.flatMap((f) => f.categories));
  return {
    status: statusOf(categories, failed, new Set(s.subset), places.length), center: c, radiusM: r, categories, places, counts, truncated,
    runs: s.runs, failures: s.failures, subset: s.subset, origin: s.origin, dropped: s.dropped, fetchedAt: s.fetchedAt, stale: s.stale,
  };
}

/** Ort als Kartenobjekt (Ebenen, Hervorhebung, Fälle). Kennung `anbieter:kennung`, gleicher OSM-Datensatz per `dedupeKey`. */
export function placeItem(p: Place, layerId = 'address-nearby'): GeoItem {
  const label = categoryLabel(p.category);
  return {
    id: p.id, layerId, lat: p.lat, lon: p.lon, title: p.name ?? label,
    summary: [label, p.address].filter(Boolean).join(' · '), category: p.category, fetchedAt: p.fetchedAt,
    url: p.website ?? p.osmUrl ?? undefined, sourceId: p.sourceId,
    sourceName: p.sourceName, dedupeKey: p.osmKey ?? undefined,
    ...(p.distanceM != null ? { value: p.distanceM, unit: 'm' } : {}),
    props: {
      icon: categoryDef(p.category).icon, category: p.category, address: p.address, openingHours: p.openingHours, website: p.website,
      phone: p.phone, email: p.email, operator: p.operator, cuisine: p.cuisine, provider: p.provider, attribution: p.attribution,
      osmUrl: p.osmUrl, distanceM: p.distanceM, stale: p.stale, ...(p.cameraId ? { cameraId: p.cameraId, cameraStatus: p.cameraStatus } : {}),
    },
  };
}

/** Ergebnis als Kartenobjekte, z. B. für `showOnMap(nearbyItems(r), 'Umgebung')` */
export const nearbyItems = (r: NearbyResult): GeoItem[] => r.places.map((p) => placeItem(p));
