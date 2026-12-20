/**
 * Zwischenspeicher der Umgebungssuche im Speicher dieses Fensters.
 *
 * Ausschnitte der Kartenebenen werden auf ein festes Raster (0,02°, rund 2 km × 1,4 km in Deutschland) gerundet und je Kachel
 * gespeichert: Kleine Kartenbewegungen treffen den Speicher, beim Verschieben fehlt nur ein Randstreifen, und nur dieser wird
 * neu gefragt. Umkreise der Umgebungssuche werden unter einem gerundeten Schlüssel gespeichert. Frisch sind Einträge
 * 30 Minuten; bis 24 Stunden bleiben sie als Reserve, falls danach kein Anbieter antwortet (dann als veraltet gekennzeichnet).
 */
import type { BBox } from '@/core/types';
import type { OsmElement } from './parse';

export const POI_CACHE_TTL_MS = 30 * 60_000;
export const POI_CACHE_KEEP_MS = 24 * 3_600_000;
/** Rasterweite der Kacheln in Grad */
export const TILE_DEG = 0.02;
const MAX_TILES = 4000;
const MAX_KEYED = 300;

/** Welche Overpass-Instanz geantwortet hat */
export interface OverpassSource { instance: string; host: string; sourceId: string; operator: string; osmBase: number | null }

export interface TileEntry {
  at: number;
  elements: OsmElement[];
  source: OverpassSource;
  /** Die Antwort hatte die Höchstzahl erreicht: Die Kachel kann unvollständig sein */
  truncated: boolean;
}

export interface TileRange { x0: number; y0: number; x1: number; y1: number }

const EPS = 1e-9;
const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
const tileX = (lon: number) => Math.floor(lon / TILE_DEG + EPS);
const tileY = (lat: number) => Math.floor(lat / TILE_DEG + EPS);

/** Kacheln, die den Ausschnitt abdecken (Grenzen eingeschlossen) */
export function tileRange([w, s, e, n]: BBox): TileRange {
  return { x0: tileX(w), y0: tileY(s), x1: Math.max(tileX(w), Math.ceil(e / TILE_DEG - EPS) - 1), y1: Math.max(tileY(s), Math.ceil(n / TILE_DEG - EPS) - 1) };
}

/** Rechteck der Kacheln [West, Süd, Ost, Nord] */
export const rangeBBox = (r: TileRange): BBox =>
  [round6(r.x0 * TILE_DEG), round6(r.y0 * TILE_DEG), round6((r.x1 + 1) * TILE_DEG), round6((r.y1 + 1) * TILE_DEG)];

export const rangeSize = (r: TileRange) => (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);

const tiles = new Map<string, TileEntry>();
const tileKey = (group: string, x: number, y: number) => `${group}|${x}|${y}`;

function touch<V>(map: Map<string, V>, key: string, value: V, max: number) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value as string);
}

export type PlacedTile = TileEntry & { x: number; y: number };

export interface TileRead {
  /** frische Kacheln */
  fresh: PlacedTile[];
  /** fehlend oder älter als 30 min */
  missing: { x: number; y: number }[];
  /** ältere Einträge der fehlenden Kacheln, als Reserve */
  reserve: PlacedTile[];
}

/** Liest alle Kacheln eines Bereichs. `group` trennt Kategorienmengen (eine Ebene, eine Auswahl). */
export function readTiles(group: string, r: TileRange, now = Date.now()): TileRead {
  const out: TileRead = { fresh: [], missing: [], reserve: [] };
  for (let x = r.x0; x <= r.x1; x++) {
    for (let y = r.y0; y <= r.y1; y++) {
      const t = tiles.get(tileKey(group, x, y));
      if (t && now - t.at < POI_CACHE_TTL_MS) out.fresh.push({ ...t, x, y });
      else {
        out.missing.push({ x, y });
        if (t && now - t.at < POI_CACHE_KEEP_MS) out.reserve.push({ ...t, x, y });
      }
    }
  }
  return out;
}

export const inRange = (r: TileRange, c: { x: number; y: number }) => c.x >= r.x0 && c.x <= r.x1 && c.y >= r.y0 && c.y <= r.y1;

/** Kleinstes Rechteck aus Kacheln, das alle fehlenden enthält */
export function hullOf(cells: { x: number; y: number }[]): TileRange | null {
  if (!cells.length) return null;
  return {
    x0: Math.min(...cells.map((c) => c.x)), x1: Math.max(...cells.map((c) => c.x)),
    y0: Math.min(...cells.map((c) => c.y)), y1: Math.max(...cells.map((c) => c.y)),
  };
}

/** Verteilt die Antwort für ein Kachelrechteck auf seine Kacheln; Objekte auf dem Rand außerhalb gehören zur Nachbarkachel. */
export function writeTiles(group: string, r: TileRange, elements: OsmElement[], source: OverpassSource, truncated: boolean, at: number) {
  const buckets = new Map<string, OsmElement[]>();
  for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) buckets.set(tileKey(group, x, y), []);
  for (const e of elements) buckets.get(tileKey(group, tileX(e.lon), tileY(e.lat)))?.push(e);
  for (const [key, list] of buckets) touch(tiles, key, { at, elements: list, source, truncated }, MAX_TILES);
}

/* ── Schlüssel (Umkreise, Photon) ─────────────────────────────────────── */
interface Keyed { at: number; value: unknown }
const keyed = new Map<string, Keyed>();

/** Eintrag unter einem Schlüssel: `fresh` bis 30 min, danach bis 24 h als Reserve */
export function readKeyed<T>(key: string, now = Date.now(), ttlMs = POI_CACHE_TTL_MS): { value: T; at: number; fresh: boolean } | null {
  const k = keyed.get(key);
  if (!k || now - k.at >= POI_CACHE_KEEP_MS) return null;
  return { value: k.value as T, at: k.at, fresh: now - k.at < ttlMs };
}

export function writeKeyed<T>(key: string, value: T, at = Date.now()) {
  touch(keyed, key, { at, value }, MAX_KEYED);
}

/** Leert den Zwischenspeicher, z. B. nach „Aktualisieren" einer Ebene oder in Tests */
export function clearPoiCache() {
  tiles.clear();
  keyed.clear();
}
