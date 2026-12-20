/** Kleine Helfer der Natur- und Warnquellen. */
import type { Severity } from '@/core/types';

export interface Feature { id?: string | number; geometry: GeoJSON.Geometry | null; properties: Record<string, any> }

/** Wirft bei allem, was keine FeatureCollection ist. Eine leere Liste bleibt gültig. */
export function features(body: any): Feature[] {
  if (body?.type !== 'FeatureCollection' || !Array.isArray(body.features)) throw new Error('keine FeatureCollection');
  return body.features;
}

export function array(body: any, what: string): any[] {
  if (!Array.isArray(body)) throw new Error(`${what}: Liste erwartet`);
  return body;
}

/** Zeitangabe in ms. Angaben ohne Zeitzone gelten als UTC. */
export function utc(s: unknown): number | undefined {
  if (typeof s !== 'string' || !s.trim()) return undefined;
  const text = s.trim();
  const iso = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text) ? `${text.replace(' ', 'T')}Z` : text;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : t;
}

/** Zahl oder undefined; leere Angaben werden nicht zu 0. */
export function num(v: unknown): number | undefined {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** Entfernt Markup aus Kurztexten der Anbieter, ohne es auszuführen. */
export function plain(html: unknown): string | undefined {
  if (typeof html !== 'string') return undefined;
  const doc = new DOMParser().parseFromString(html.replace(/<(?:br|\/p|\/div|\/li)\b[^>]*>/gi, '\n'), 'text/html');
  return text(doc.body.textContent?.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n'));
}

export function xml(body: string, root: string): Document {
  const doc = new DOMParser().parseFromString(body.trim(), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length || doc.documentElement.localName !== root) throw new Error(`kein gültiges XML (${root} erwartet)`);
  return doc;
}
/** Text des ersten Kindelements mit diesem Namen, unabhängig vom Namensraum */
export const child = (el: Element, name: string): string | undefined =>
  text([...el.children].find((c) => c.localName === name)?.textContent);

type Ring = number[][];
function ringCentroid(ring: Ring): { area: number; lon: number; lat: number } {
  let area = 0, x = 0, y = 0;
  const [ox, oy] = ring[0];
  for (let i = 0; i < ring.length - 1; i++) {
    const ax = ring[i][0] - ox, ay = ring[i][1] - oy, bx = ring[i + 1][0] - ox, by = ring[i + 1][1] - oy;
    const cross = ax * by - bx * ay;
    area += cross; x += (ax + bx) * cross; y += (ay + by) * cross;
  }
  return area ? { area: Math.abs(area), lon: ox + x / (3 * area), lat: oy + y / (3 * area) } : { area: 0, lon: ox, lat: oy };
}

/** Repräsentativer Punkt: Schwerpunkt der größten Teilfläche, sonst der erste Stützpunkt. */
export function anchor(g: GeoJSON.Geometry | null | undefined): { lat: number; lon: number } | null {
  if (!g) return null;
  if (g.type === 'GeometryCollection') return g.geometries.map(anchor).find(Boolean) ?? null;
  if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
    const rings = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map((p) => p?.[0]).filter((r) => Array.isArray(r) && r.length > 2);
    const best = rings.map(ringCentroid).sort((a, b) => b.area - a.area)[0];
    return best && Number.isFinite(best.lat) && Number.isFinite(best.lon) ? { lat: best.lat, lon: best.lon } : null;
  }
  let c: any = g.coordinates;
  while (Array.isArray(c?.[0])) c = c[0];
  return Number.isFinite(c?.[0]) && Number.isFinite(c?.[1]) ? { lon: c[0], lat: c[1] } : null;
}

/** CAP-Schweregrad der Warndienste */
export const capSeverity = (s: unknown): Severity =>
  (({ minor: 1, moderate: 2, severe: 3, extreme: 4 }) as Record<string, Severity>)[String(s).toLowerCase()] ?? 1;

/** Führt Aufgaben mit begrenzter Gleichzeitigkeit aus. */
export async function pool<T, R>(list: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => {
    while (next < list.length) { const i = next++; out[i] = await run(list[i]); }
  }));
  return out;
}

/** Prüft, dass wirklich ein PNG ankam (Kartendienste melden Fehler auch mit HTTP 200 als XML). */
export function assertPng(bytes: Uint8Array): number {
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) throw new Error('kein PNG');
  return bytes.length;
}
