/**
 * Messen und Zeichnen als reiner Zustandsautomat. Die Engine speist Klicks und Zeigerbewegungen ein und zeichnet `drawPreview`.
 *
 *   distance  Strecke messen            Klicks setzen Punkte, Doppelklick oder Enter beendet (ab 2 Punkten)
 *   area      Fläche messen             wie oben, ab 3 Punkten
 *   radius    Umkreis wählen            erster Klick Mittelpunkt, zweiter Klick Rand; das Ergebnis nennt die Objekte im Kreis
 *   point     Markierung setzen         ein Klick
 *   line      Linie zeichnen            wie distance
 *   polygon   Fläche zeichnen           wie area
 *   circle    Kreis zeichnen            wie radius
 *
 * Jedes Werkzeug lässt sich auch an einem Ort beginnen (`{ type: 'tool', tool, start }`, zum Beispiel aus dem Kontextmenü
 * „hier messen“): Der Startpunkt zählt wie ein erster Klick.
 */
import { circlePolygon, distance, formatArea, formatDistance, geometryBBox, lerp, pathLength, ringArea, type LngLat, type Units } from './geo';
import type { BBox } from '@/core/types';

export type DrawTool = 'distance' | 'area' | 'radius' | 'point' | 'line' | 'polygon' | 'circle';
export const DRAW_TOOLS: DrawTool[] = ['distance', 'area', 'radius', 'point', 'line', 'polygon', 'circle'];
/** Messwerkzeuge liefern nur ein Ergebnis; Zeichenwerkzeuge liefern etwas, das sich als eigene Markierung speichern lässt. */
export const isMeasureTool = (t: DrawTool) => t === 'distance' || t === 'area' || t === 'radius';

type Shape = 'point' | 'line' | 'polygon' | 'circle';
const SHAPE: Record<DrawTool, Shape> = { distance: 'line', area: 'polygon', radius: 'circle', point: 'point', line: 'line', polygon: 'polygon', circle: 'circle' };
const MIN: Record<Shape, number> = { point: 1, line: 2, polygon: 3, circle: 2 };

export interface DrawResult {
  tool: DrawTool;
  shape: Shape;
  geometry: GeoJSON.Point | GeoJSON.LineString | GeoJSON.Polygon;
  /** gesetzte Punkte; beim Kreis Mittelpunkt und Randpunkt */
  vertices: LngLat[];
  /** Linienlänge oder Umfang in Metern */
  lengthM: number;
  /** Teilstrecken in Metern (Linie und Fläche) */
  segments: number[];
  /** Fläche in Quadratmetern (Fläche und Kreis) */
  areaM2: number;
  center?: LngLat;
  radiusM?: number;
  bbox: BBox | null;
}

export interface DrawState {
  tool: DrawTool | null;
  vertices: LngLat[];
  /** Zeigerposition für die Vorschau */
  cursor: LngLat | null;
  /** abgeschlossenes Ergebnis; bleibt sichtbar, bis ein Werkzeug gewählt oder gelöscht wird */
  result: DrawResult | null;
}
export const DRAW_IDLE: DrawState = { tool: null, vertices: [], cursor: null, result: null };

export type DrawAction =
  | { type: 'tool'; tool: DrawTool | null; start?: LngLat }
  | { type: 'click'; at: LngLat }
  | { type: 'move'; at: LngLat | null }
  | { type: 'finish' }
  | { type: 'undo' }
  | { type: 'cancel' }
  | { type: 'clear' };

const same = (a: LngLat, b: LngLat) => a[0] === b[0] && a[1] === b[1];
/** Brauchbarer Startpunkt? Längen jenseits von ±180° sind erlaubt (Klick auf eine Weltkopie), wie bei gesetzten Punkten. */
export const validStart = (p: unknown): p is LngLat =>
  Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[1]) <= 90;

/** Ergebnis aus gesetzten Punkten; null, solange es zu wenige sind */
export function resultOf(tool: DrawTool, vertices: LngLat[]): DrawResult | null {
  const shape = SHAPE[tool];
  if (vertices.length < MIN[shape]) return null;
  if (shape === 'point') {
    return { tool, shape, geometry: { type: 'Point', coordinates: vertices[0] }, vertices: [vertices[0]], lengthM: 0, segments: [], areaM2: 0, center: vertices[0], bbox: [...vertices[0], ...vertices[0]] as BBox };
  }
  if (shape === 'circle') {
    const [center, edge] = vertices;
    const radiusM = distance(center, edge);
    if (!(radiusM > 0)) return null;
    const geometry = circlePolygon(center, radiusM);
    return {
      tool, shape, geometry, vertices: [center, edge], lengthM: 2 * Math.PI * radiusM, segments: [radiusM], areaM2: Math.PI * radiusM * radiusM,
      center, radiusM, bbox: geometryBBox(geometry),
    };
  }
  if (shape === 'line') {
    const { total, segments } = pathLength(vertices);
    const geometry: GeoJSON.LineString = { type: 'LineString', coordinates: vertices };
    return { tool, shape, geometry, vertices, lengthM: total, segments, areaM2: 0, bbox: geometryBBox(geometry) };
  }
  const ring = [...vertices, vertices[0]];
  const { total, segments } = pathLength(ring);
  const geometry: GeoJSON.Polygon = { type: 'Polygon', coordinates: [ring] };
  return { tool, shape, geometry, vertices, lengthM: total, segments, areaM2: ringArea(ring), bbox: geometryBBox(geometry) };
}

export function drawReduce(s: DrawState, a: DrawAction): DrawState {
  switch (a.type) {
    case 'tool': {
      const next: DrawState = { tool: a.tool, vertices: [], cursor: null, result: a.tool ? null : s.result };
      // Startpunkt wie ein erster Klick; ein unbrauchbarer Startpunkt beginnt das Werkzeug ohne Punkt
      return a.tool && validStart(a.start) ? drawReduce(next, { type: 'click', at: [a.start[0], a.start[1]] }) : next;
    }
    case 'clear': return { ...DRAW_IDLE, tool: s.tool };
    case 'cancel': return s.vertices.length ? { ...s, vertices: [], cursor: null } : { ...s, tool: null, cursor: null };
    case 'undo': return s.vertices.length ? { ...s, vertices: s.vertices.slice(0, -1) } : s;
    case 'move': return s.tool ? { ...s, cursor: a.at } : s;
    case 'click': {
      if (!s.tool) return s;
      // Ein Doppelklick liefert zwei Klicks am selben Ort: den zweiten nicht als neuen Punkt werten
      if (s.vertices.length && same(s.vertices.at(-1)!, a.at)) return s;
      const vertices = [...s.vertices, a.at];
      const shape = SHAPE[s.tool];
      if (shape === 'point' || (shape === 'circle' && vertices.length === 2)) {
        const result = resultOf(s.tool, vertices);
        return result ? { tool: s.tool, vertices: [], cursor: null, result } : { ...s, vertices: s.vertices };
      }
      return { ...s, vertices, result: null };
    }
    case 'finish': {
      if (!s.tool) return s;
      const result = resultOf(s.tool, s.vertices);
      return result ? { tool: s.tool, vertices: [], cursor: null, result } : s;
    }
  }
}

/** Beschriftung eines Ergebnisses, zum Beispiel „12,4 km" oder „3,2 km² · Umfang 7,9 km" */
export function describeResult(r: DrawResult, units: Units = 'metric', locale = 'de-DE', en = false): string {
  if (r.shape === 'point') return '';
  if (r.shape === 'line') return formatDistance(r.lengthM, units, locale);
  if (r.shape === 'circle') return `Radius ${formatDistance(r.radiusM!, units, locale)} · ${formatArea(r.areaM2, units, locale)}`;
  return `${formatArea(r.areaM2, units, locale)} · ${en ? 'Perimeter' : 'Umfang'} ${formatDistance(r.lengthM, units, locale)}`;
}

/** GeoJSON für die Zeichenebene: Fläche, Linie, Stützpunkte und Maßangaben (`kind`: fill | line | vertex | label). */
export function drawPreview(s: DrawState, units: Units = 'metric', locale = 'de-DE', en = false): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  const add = (kind: string, geometry: GeoJSON.Geometry, properties: Record<string, unknown> = {}) => features.push({ type: 'Feature', geometry, properties: { kind, ...properties } });
  const label = (at: LngLat, text: string, main = false) => { if (text) add('label', { type: 'Point', coordinates: at }, { text, main }); };

  const live = s.tool ? (s.cursor && s.vertices.length && !same(s.vertices.at(-1)!, s.cursor) ? [...s.vertices, s.cursor] : s.vertices) : [];
  const tool = s.tool ?? s.result?.tool;
  const shown: DrawResult | null = s.tool && live.length ? resultOf(s.tool, live) : s.result;
  const pending = !!(s.tool && live.length);

  if (shown) {
    if (shown.shape === 'polygon' || shown.shape === 'circle') add('fill', shown.geometry);
    if (shown.shape !== 'point') add('line', shown.shape === 'line' ? shown.geometry : { type: 'LineString', coordinates: (shown.geometry as GeoJSON.Polygon).coordinates[0] }, { pending });
    if (shown.shape === 'circle') {
      add('line', { type: 'LineString', coordinates: shown.vertices }, { pending, radius: true });
      label(lerp(shown.vertices[0], shown.vertices[1], 0.5), formatDistance(shown.radiusM!, units, locale));
      label(shown.vertices[0], formatArea(shown.areaM2, units, locale), true);
    } else if (shown.shape === 'line') {
      if (shown.segments.length > 1) shown.segments.forEach((m, i) => label(lerp(shown.vertices[i], shown.vertices[i + 1], 0.5), formatDistance(m, units, locale)));
      label(shown.vertices.at(-1)!, formatDistance(shown.lengthM, units, locale), true);
    } else if (shown.shape === 'polygon') {
      const b = shown.bbox;
      if (b) label([(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], describeResult(shown, units, locale, en), true);
    }
  } else if (s.tool && live.length === 2 && SHAPE[s.tool] === 'polygon') {
    add('line', { type: 'LineString', coordinates: live }, { pending: true });
  }
  const vertices = pending ? s.vertices : shown?.vertices ?? [];
  for (const v of vertices) add('vertex', { type: 'Point', coordinates: v }, { measure: tool ? isMeasureTool(tool) : false });
  return { type: 'FeatureCollection', features };
}
