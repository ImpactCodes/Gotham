/** Reine Geometrie der Karte: Strecken, Flächen, Kreise, Ausschnitte, Formate. Ohne Karte und ohne DOM nutzbar. */
import type { BBox } from '@/core/types';

export type LngLat = [lon: number, lat: number];
export type Units = 'metric' | 'nautical' | 'imperial';

/** Mittlerer Erdradius in Metern (IUGG) */
export const EARTH_RADIUS = 6_371_008.8;
const RAD = Math.PI / 180;

export const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;
export const clampLat = (lat: number) => Math.max(-90, Math.min(90, lat));
export const validLngLat = (p: unknown): p is LngLat =>
  Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[1]) <= 90 && Math.abs(p[0]) <= 180;

/** Großkreisentfernung in Metern */
export function distance(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Längen der Teilstrecken und Gesamtlänge eines Linienzugs in Metern */
export function pathLength(path: LngLat[]): { total: number; segments: number[] } {
  const segments = path.slice(1).map((p, i) => distance(path[i], p));
  return { total: segments.reduce((s, d) => s + d, 0), segments };
}

/** Anfangskurs von a nach b in Grad, 0 = Nord, im Uhrzeigersinn */
export function bearing(a: LngLat, b: LngLat): number {
  const dLon = (b[0] - a[0]) * RAD;
  const y = Math.sin(dLon) * Math.cos(b[1] * RAD);
  const x = Math.cos(a[1] * RAD) * Math.sin(b[1] * RAD) - Math.sin(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.cos(dLon);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** Zielpunkt nach `meters` auf dem Großkreis mit Anfangskurs `bearingDeg` */
export function destination(from: LngLat, meters: number, bearingDeg: number): LngLat {
  const d = meters / EARTH_RADIUS;
  const b = bearingDeg * RAD;
  const lat1 = from[1] * RAD;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lon2 = from[0] * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return [wrapLon(lon2 / RAD), lat2 / RAD];
}

/** Punkt auf der Strecke a → b, t von 0 bis 1. Kurze Strecken linear, über den Datumswechsel auf dem kürzeren Weg. */
export function lerp(a: LngLat, b: LngLat, t: number): LngLat {
  let dLon = b[0] - a[0];
  if (dLon > 180) dLon -= 360;
  else if (dLon < -180) dLon += 360;
  return [wrapLon(a[0] + dLon * t), a[1] + (b[1] - a[1]) * t];
}

/**
 * Fläche eines Rings auf der Kugel in Quadratmetern (Verfahren nach Chamberlain und Duquette, wie in der GeoJSON-Praxis üblich).
 * Der Ring darf offen oder geschlossen sein; die Umlaufrichtung spielt keine Rolle. Ringe über den Datumswechsel werden abgewickelt;
 * Ringe, die einen Pol umschließen, sind nicht vorgesehen.
 */
export function ringArea(ring: LngLat[]): number {
  const pts = ring.length > 1 && ring[0][0] === ring.at(-1)![0] && ring[0][1] === ring.at(-1)![1] ? ring.slice(0, -1) : ring;
  if (pts.length < 3) return 0;
  // Längen fortlaufend abwickeln, damit ein Sprung von +180 auf -180 nicht als Erdumrundung zählt
  const lon = [pts[0][0]];
  for (let i = 1; i < pts.length; i++) lon.push(lon[i - 1] + wrapLon(pts[i][0] - pts[i - 1][0]));
  const n = pts.length;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const lower = lon[i], upper = i + 2 < n ? lon[i + 2] : lon[(i + 2) % n] + (lon[n - 1] + wrapLon(pts[0][0] - pts[n - 1][0]) - lon[0]);
    sum += (upper - lower) * RAD * Math.sin(pts[(i + 1) % n][1] * RAD);
  }
  return Math.abs((sum * EARTH_RADIUS * EARTH_RADIUS) / 2);
}

/** Fläche eines Polygons (erster Ring außen, weitere Ringe sind Löcher) oder Multipolygons in Quadratmetern */
export function geometryArea(g: GeoJSON.Geometry): number {
  const poly = (rings: number[][][]) => rings.reduce((a, r, i) => a + (i ? -1 : 1) * ringArea(r as LngLat[]), 0);
  if (g.type === 'Polygon') return Math.max(0, poly(g.coordinates));
  if (g.type === 'MultiPolygon') return g.coordinates.reduce((a, p) => a + Math.max(0, poly(p)), 0);
  if (g.type === 'GeometryCollection') return g.geometries.reduce((a, x) => a + geometryArea(x), 0);
  return 0;
}

/** Kreis als geschlossenes Polygon */
export function circlePolygon(center: LngLat, radiusM: number, steps = 64): GeoJSON.Polygon {
  const ring: LngLat[] = [];
  for (let i = 0; i < steps; i++) ring.push(destination(center, radiusM, (i * 360) / steps));
  ring.push(ring[0]);
  return { type: 'Polygon', coordinates: [ring] };
}

/** Liegt der Punkt im Ring? Ebenes Verfahren, für Ausschnitte unterhalb kontinentaler Größe ausreichend. */
export function inRing(p: LngLat, ring: LngLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function inGeometry(p: LngLat, g: GeoJSON.Geometry): boolean {
  const poly = (rings: number[][][]) => inRing(p, rings[0] as LngLat[]) && !rings.slice(1).some((h) => inRing(p, h as LngLat[]));
  if (g.type === 'Polygon') return poly(g.coordinates);
  if (g.type === 'MultiPolygon') return g.coordinates.some(poly);
  if (g.type === 'GeometryCollection') return g.geometries.some((x) => inGeometry(p, x));
  return false;
}

/** Ruft `fn` für jede Koordinate einer Geometrie auf. */
export function eachCoord(g: GeoJSON.Geometry, fn: (c: LngLat) => void): void {
  const walk = (c: any): void => { if (typeof c?.[0] === 'number') fn(c as LngLat); else if (Array.isArray(c)) c.forEach(walk); };
  if (g.type === 'GeometryCollection') g.geometries.forEach((x) => eachCoord(x, fn));
  else walk(g.coordinates);
}

/** Umschließendes Rechteck; null bei leerer Geometrie */
export function geometryBBox(g: GeoJSON.Geometry): BBox | null {
  const b: BBox = [Infinity, Infinity, -Infinity, -Infinity];
  eachCoord(g, ([x, y]) => { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); });
  return Number.isFinite(b[0]) ? b : null;
}

/** Repräsentativer Punkt: bei Punkten der Punkt selbst, bei Linien die Streckenmitte, sonst die Mitte des umschließenden Rechtecks */
export function anchorOf(g: GeoJSON.Geometry): LngLat | null {
  if (g.type === 'Point') return validLngLat(g.coordinates) ? (g.coordinates.slice(0, 2) as LngLat) : null;
  if (g.type === 'LineString' && g.coordinates.length) {
    const path = g.coordinates as LngLat[];
    const { total, segments } = pathLength(path);
    let rest = total / 2;
    for (let i = 0; i < segments.length; i++) {
      if (rest <= segments[i]) return lerp(path[i], path[i + 1], segments[i] ? rest / segments[i] : 0);
      rest -= segments[i];
    }
    return path[0];
  }
  const b = geometryBBox(g);
  return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : null;
}

/** Kartenausschnitt als BBox für die Ebenen-Laufzeit. Über den Datumswechsel ist West größer als Ost. */
export function viewBBox(west: number, south: number, east: number, north: number): BBox {
  const s = clampLat(Math.min(south, north)), n = clampLat(Math.max(south, north));
  if (!Number.isFinite(west) || !Number.isFinite(east) || east - west >= 360) return [-180, s, 180, n];
  const round = (v: number) => Math.round(v * 1e5) / 1e5;
  return [round(wrapLon(west)), round(s), round(east === 180 ? 180 : wrapLon(east)), round(n)];
}

/* ── Formate ──────────────────────────────────────────────────────────── */
const nf = (locale: string, digits: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: digits, minimumFractionDigits: 0 });
const digitsFor = (v: number) => (v >= 100 ? 0 : v >= 10 ? 1 : 2);

export function formatDistance(m: number, units: Units = 'metric', locale = 'de-DE'): string {
  if (!Number.isFinite(m)) return '–';
  if (units === 'nautical') { const nm = m / 1852; return `${nf(locale, digitsFor(nm)).format(nm)} NM`; }
  if (units === 'imperial') {
    const ft = m / 0.3048;
    if (ft < 1000) return `${nf(locale, 0).format(ft)} ft`;
    const mi = m / 1609.344;
    return `${nf(locale, digitsFor(mi)).format(mi)} mi`;
  }
  if (m < 1000) return `${nf(locale, m < 10 ? 1 : 0).format(m)} m`;
  const km = m / 1000;
  return `${nf(locale, digitsFor(km)).format(km)} km`;
}

export function formatArea(m2: number, units: Units = 'metric', locale = 'de-DE'): string {
  if (!Number.isFinite(m2)) return '–';
  if (units === 'nautical') { const v = m2 / (1852 * 1852); return `${nf(locale, digitsFor(v)).format(v)} NM²`; }
  if (units === 'imperial') {
    const acres = m2 / 4046.8564224;
    if (acres < 640) return `${nf(locale, digitsFor(acres)).format(acres)} ac`;
    const mi2 = m2 / 2_589_988.110336;
    return `${nf(locale, digitsFor(mi2)).format(mi2)} mi²`;
  }
  if (m2 < 10_000) return `${nf(locale, 0).format(m2)} m²`;
  if (m2 < 1_000_000) { const ha = m2 / 10_000; return `${nf(locale, digitsFor(ha)).format(ha)} ha`; }
  const km2 = m2 / 1_000_000;
  return `${nf(locale, digitsFor(km2)).format(km2)} km²`;
}

export type CoordFormat = 'decimal' | 'dms';
/** „51,20000° N  10,40000° E" oder „51° 12′ 00″ N  10° 24′ 00″ E" */
export function formatCoord([lon, lat]: LngLat, format: CoordFormat = 'decimal', locale = 'de-DE'): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  if (format === 'decimal') {
    const f = new Intl.NumberFormat(locale, { minimumFractionDigits: 5, maximumFractionDigits: 5 });
    return `${f.format(Math.abs(lat))}° ${ns}  ${f.format(Math.abs(lon))}° ${ew}`;
  }
  const dms = (v: number) => {
    let sec = Math.round(Math.abs(v) * 3600);
    const d = Math.floor(sec / 3600); sec -= d * 3600;
    const m = Math.floor(sec / 60); sec -= m * 60;
    return `${d}° ${String(m).padStart(2, '0')}′ ${String(sec).padStart(2, '0')}″`;
  };
  return `${dms(lat)} ${ns}  ${dms(lon)} ${ew}`;
}

/**
 * Liest Koordinaten aus einer Eingabe: „52.52, 13.405", „52,52 13,405", „52°31'12"N 13°24'18"E", „N 52.52 E 13.405".
 * Reihenfolge Breite vor Länge, außer die Himmelsrichtungen sagen es anders. null, wenn die Eingabe keine Koordinate ist.
 */
export function parseCoordinates(input: string): LngLat | null {
  const text = input.trim().replace(/[′’‘`]/g, "'").replace(/[″“”]/g, '"').replace(/''/g, '"');
  if (!text || /[a-df-mo-rt-vx-zäöü]{2}/i.test(text.replace(/\b(?:lat|lon|lng|nord|süd|sued|ost|west|north|south|east)\b/gi, ''))) return null;
  const re = /([NSEWO])?\s*(-?\d+(?:[.,]\d+)?)\s*°?\s*(?:(\d+(?:[.,]\d+)?)\s*'\s*)?(?:(\d+(?:[.,]\d+)?)\s*"\s*)?([NSEWO])?/gi;
  const parts: { value: number; dir: string }[] = [];
  // Ein Komma zwischen zwei Zahlen mit Dezimalpunkt trennt die Werte; sonst kann es das Dezimalzeichen sein
  const prepared = /\d\.\d/.test(text) ? text.replace(/,/g, ' ') : text.replace(/(\d),\s+(-?\d)/g, '$1 $2').replace(/;/g, ' ');
  for (const m of prepared.matchAll(re)) {
    if (m[2] == null) continue;
    const n = (s?: string) => (s == null ? 0 : Number(s.replace(',', '.')));
    const deg = n(m[2]);
    const value = (Math.abs(deg) + n(m[3]) / 60 + n(m[4]) / 3600) * (deg < 0 || m[2].startsWith('-') ? -1 : 1);
    parts.push({ value, dir: (m[1] ?? m[5] ?? '').toUpperCase().replace('O', 'E') });
  }
  if (parts.length !== 2 || parts.some((p) => !Number.isFinite(p.value))) return null;
  const signed = (p: { value: number; dir: string }) => (p.dir === 'S' || p.dir === 'W' ? -Math.abs(p.value) : p.value);
  let [a, b] = parts;
  if ((a.dir === 'E' || a.dir === 'W') && b.dir !== 'E' && b.dir !== 'W') [a, b] = [b, a];
  const lat = signed(a), lon = signed(b);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lon, lat] : null;
}

/* ── Maßstab ──────────────────────────────────────────────────────────── */
/** Meter je CSS-Pixel bei Web-Mercator (512er-Kachelraster wie in MapLibre) */
export const metersPerPixel = (lat: number, zoom: number) => (Math.cos(lat * RAD) * 2 * Math.PI * EARTH_RADIUS) / (512 * 2 ** zoom);

export interface ScaleBar { px: number; meters: number; label: string }
/** Glatte Länge (1, 2, 5 × 10ⁿ) für einen Maßstabsbalken von höchstens `maxPx` Breite */
export function scaleBar(lat: number, zoom: number, maxPx = 120, units: Units = 'metric', locale = 'de-DE'): ScaleBar {
  const mpp = metersPerPixel(lat, zoom);
  const unit = units === 'nautical' ? 1852 : units === 'imperial' ? (mpp * maxPx >= 1609.344 ? 1609.344 : 0.3048) : mpp * maxPx >= 1000 ? 1000 : 1;
  const max = (mpp * maxPx) / unit;
  const pow = 10 ** Math.floor(Math.log10(max));
  const nice = [5, 2, 1].map((f) => f * pow).find((v) => v <= max) ?? pow;
  const meters = nice * unit;
  const name = units === 'nautical' ? 'NM' : units === 'imperial' ? (unit > 1 ? 'mi' : 'ft') : unit === 1000 ? 'km' : 'm';
  return { px: meters / mpp, meters, label: `${nf(locale, 3).format(nice)} ${name}` };
}
