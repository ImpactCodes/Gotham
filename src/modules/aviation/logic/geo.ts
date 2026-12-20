/** Kugelgeometrie für Abfragebereiche und Positionsschätzung. Erdradius wie in `core/format` (6371 km). */
import { distanceKm } from '@/core/format';
import type { BBox } from '@/core/types';
import { kmToNm } from './units';

const R_M = 6_371_000;
const RAD = Math.PI / 180;

export const distanceNm = (aLat: number, aLon: number, bLat: number, bLon: number) => kmToNm(distanceKm(aLat, aLon, bLat, bLon));

/** Längengrad auf -180 … 180 */
export const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

/** Zielpunkt nach `meters` in Richtung `bearingDeg` (Großkreis) */
export function destination(lat: number, lon: number, meters: number, bearingDeg: number): { lat: number; lon: number } {
  const d = meters / R_M;
  const b = bearingDeg * RAD;
  const φ1 = lat * RAD;
  const λ1 = lon * RAD;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(d) + Math.cos(φ1) * Math.sin(d) * Math.cos(b));
  const λ2 = λ1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(φ1), Math.cos(d) - Math.sin(φ1) * Math.sin(φ2));
  return { lat: φ2 / RAD, lon: wrapLon(λ2 / RAD) };
}

/** Breite eines Ausschnitts in Längengraden, auch über die Datumsgrenze */
export const lonSpan = ([w, , e]: BBox) => (e >= w ? e - w : e - w + 360);

/** Mitte eines Ausschnitts, auch über die Datumsgrenze */
export function bboxCenter(b: BBox): { lat: number; lon: number } {
  const span = Math.min(360, lonSpan(b));
  return { lat: (b[1] + b[3]) / 2, lon: wrapLon(b[0] + span / 2) };
}

/** Ecken und Kantenmitten: Der weiteste dieser Punkte bestimmt den nötigen Radius */
export function bboxProbes(b: BBox): [lat: number, lon: number][] {
  const [w, s, , n] = b;
  const span = Math.min(360, lonSpan(b));
  const xs = [w, w + span / 2, w + span].map(wrapLon);
  const ys = [s, (s + n) / 2, n];
  return ys.flatMap((y) => xs.map((x) => [y, x] as [number, number]));
}

/** Größte Entfernung vom Punkt zu den Prüfpunkten des Ausschnitts (NM) */
export function reachNm(lat: number, lon: number, b: BBox): number {
  if (lonSpan(b) >= 180 || b[3] - b[1] >= 180) return Infinity;
  return Math.max(...bboxProbes(b).map(([y, x]) => distanceNm(lat, lon, y, x)));
}
