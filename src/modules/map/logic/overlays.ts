/**
 * Übersetzt Ebenen der Laufzeit in MapLibre-Quellen und -Ebenen. Reine Funktionen: Die Engine wendet das Ergebnis an.
 *
 * Entscheidung: Symbole zeichnet MapLibre selbst (Symbol-Ebene mit SDF-Bildern), nicht deck.gl. Gründe: ein WebGL-Kontext und eine
 * Zeichenschleife, Globus und Gelände ohne Sonderweg, Treffer über `queryRenderedFeatures`, PNG-Export aus einer Zeichenfläche,
 * Clustering im Worker der Quelle. Farbe, Drehung und Größe kommen je Objekt aus den Eigenschaften und laufen auf der Grafikkarte.
 */
import type { LayerSpecification, SourceSpecification } from 'maplibre-gl';
import type { BBox, GeoItem, LayerDef, RasterSpec } from '@/core/types';
import { FONT_MONO, FONT_TEXT } from './fonts';
import { inRing, validLngLat, type LngLat } from './geo';
import { iconId, isIconName, type IconName } from './icons';
import { resolveColor, type UiPalette } from './palette';
import type { Slot } from './style';

export interface OverlayOptions {
  /** Schalter „Marker gruppieren" (`map.clustering`) */
  clustering: boolean;
  /** Ebene als Heatmap zeichnen */
  heat: boolean;
  /** Deckkraft 0 bis 1 (`map.layerOpacity`) */
  opacity: number;
  /** Obergrenze gezeichneter Objekte je Ebene (`performance.maxMarkers`) */
  maxMarkers: number;
  /** aktueller Ausschnitt: bei Überschreitung der Obergrenze haben Objekte darin Vorrang */
  bbox: BBox;
  ui: UiPalette;
}

/** Einstellung mit den Ebenen, die als Heatmap laufen. Die Engine liest sie als freien Schlüssel, ob `settings.ts` einen Standardwert führt oder nicht. */
export const HEAT_KEY = 'map.heatLayers';
/**
 * Macht aus dem gespeicherten Wert eine Liste von Ebenenkennungen. Fehlt der Wert oder ist er beschädigt, ist die Liste leer.
 * Eine saubere Liste kommt unverändert zurück (gleiche Referenz).
 */
export function heatLayerIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((id, i): id is string => typeof id === 'string' && id !== '' && value.indexOf(id) === i);
  return ids.length === value.length ? (value as string[]) : ids;
}

export const sourceId = (layerId: string, part: 'p' | 's' | 'r') => `L:${layerId}:${part}`;
export const layerId = (id: string, part: string) => `L:${id}:${part}`;
/** Kennung der Datenebene aus einer MapLibre-Kennung; null bei fremden Ebenen */
export const layerOf = (mapLayerId: string): string | null => (mapLayerId.startsWith('L:') ? mapLayerId.slice(2, mapLayerId.lastIndexOf(':')) : null);

/* ── Clustering ───────────────────────────────────────────────────────── */
export interface ClusterOptions { cluster: boolean; clusterRadius: number; clusterMaxZoom: number; clusterMinPoints: number }
/**
 * Gruppiert wird bei Punktebenen (außer `cluster: false`) und bei Flächenebenen mit `cluster: true` (deren Punktobjekte),
 * sofern der Schalter an ist und die Ebene nicht als Heatmap läuft. Ab Zoom 12 stehen alle Objekte einzeln.
 */
export function clusterOptions(def: Pick<LayerDef, 'render' | 'cluster'>, o: Pick<OverlayOptions, 'clustering' | 'heat'>): ClusterOptions {
  const wanted = def.render === 'point' ? def.cluster !== false : def.render === 'area' && def.cluster === true;
  return { cluster: wanted && o.clustering && !o.heat, clusterRadius: 46, clusterMaxZoom: 11, clusterMinPoints: 3 };
}

/* ── Objekte → GeoJSON ────────────────────────────────────────────────── */
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export function iconOf(item: GeoItem, def: Pick<LayerDef, 'icon'>): IconName {
  const own = item.props?.icon;
  return isIconName(own) ? own : def.icon ?? 'dot';
}
/** Kurs in Grad für die Drehung des Symbols: `props.heading`, ersatzweise `props.track` */
export const headingOf = (item: GeoItem): number => num(item.props?.heading) ?? num(item.props?.track) ?? 0;

function labelOf(item: GeoItem): string {
  if (item.value != null && Number.isFinite(item.value)) {
    const v = Math.abs(item.value) >= 100 ? Math.round(item.value) : Math.round(item.value * 10) / 10;
    return `${v}${item.unit ? ` ${item.unit}` : ''}`;
  }
  return item.title.length > 42 ? `${item.title.slice(0, 40)}…` : item.title;
}

const inView = ([w, s, e, n]: BBox, lon: number, lat: number) => lat >= s && lat <= n && (e >= w ? lon >= w && lon <= e : lon >= w || lon <= e);

/** Wählt bei zu vielen Objekten die im Ausschnitt zuerst, dort die mit höherem Schweregrad. Reihenfolge bleibt sonst erhalten. */
export function limitItems(items: GeoItem[], max: number, bbox: BBox): { items: GeoItem[]; truncated: boolean } {
  if (items.length <= max) return { items, truncated: false };
  const inside: GeoItem[] = [], outside: GeoItem[] = [];
  for (const i of items) (inView(bbox, i.lon, i.lat) ? inside : outside).push(i);
  if (inside.length > max) inside.sort((a, b) => (b.severity ?? 0) - (a.severity ?? 0));
  return { items: [...inside, ...outside].slice(0, max), truncated: true };
}

const isShape = (g: GeoJSON.Geometry | undefined): g is GeoJSON.Geometry => !!g && g.type !== 'Point' && g.type !== 'MultiPoint';

export interface OverlayData {
  points: GeoJSON.Feature<GeoJSON.Point>[];
  shapes: GeoJSON.Feature[];
  /** gezeichnete Objekte */
  drawn: number;
  /** wegen der Obergrenze nicht alle gezeichnet */
  truncated: boolean;
}

/**
 * GeoJSON für eine Ebene. `position` liefert für bewegte Objekte den gerade angezeigten Ort (flüssige Übergänge).
 * Flächenebenen zeichnen Objekte mit Geometrie als Fläche oder Linie; ohne Geometrie bleiben sie Punkte.
 */
export function buildData(def: LayerDef, all: GeoItem[], o: OverlayOptions, position?: (id: string) => LngLat | undefined): OverlayData {
  const { items, truncated } = limitItems(all, Math.max(1, o.maxMarkers), o.bbox);
  const base = resolveColor(def.color, o.ui.text2);
  const values = o.heat || def.render === 'heat' ? items.map((i) => Math.abs(i.value ?? NaN)).filter(Number.isFinite) : [];
  const maxValue = values.length ? Math.max(...values.slice(0, 50_000)) || 1 : 0;
  const points: OverlayData['points'] = [];
  const shapes: OverlayData['shapes'] = [];
  for (const item of items) {
    const sev = item.severity ?? 0;
    const color = item.color ? resolveColor(item.color, base) : base;
    const shape = isShape(item.geometry);
    if (shape) shapes.push({ type: 'Feature', id: item.id, geometry: item.geometry!, properties: { id: item.id, lid: def.id, color, sev } });
    const at = position?.(item.id) ?? [item.lon, item.lat];
    if (!validLngLat(at)) continue;
    const area = shape && def.render === 'area';
    if (area && !def.label) continue;
    points.push({
      type: 'Feature', id: item.id, geometry: { type: 'Point', coordinates: at },
      properties: {
        id: item.id, lid: def.id, icon: area ? '' : iconId(iconOf(item, def)), color, sev,
        halo: sev >= 3 ? o.ui.sev[sev] : o.ui.overlay, rot: headingOf(item), size: 0.78 + 0.08 * sev,
        ...(def.label ? { label: labelOf(item) } : {}),
        ...(item.props?.favorite === true ? { fav: true } : {}),
        ...(item.props?.estimated === true ? { est: true } : {}),
        ...(num(item.props?.farScale) ? { far: Math.max(0.2, Math.min(1, num(item.props?.farScale)!)) } : {}),
        ...(maxValue ? { w: Math.max(0.05, Math.min(1, Math.abs(item.value ?? 0) / maxValue)) } : {}),
      },
    });
  }
  return { points, shapes, drawn: items.length, truncated };
}

/* ── Ebenenaufbau ─────────────────────────────────────────────────────── */
/** Was die Daten einer Ebene tatsächlich brauchen: Unnötige Quellen und Ebenen werden gar nicht erst angelegt. */
export interface OverlayUse { shapes: boolean; est: boolean; fav: boolean }
const USE_ALL: OverlayUse = { shapes: true, est: true, fav: true };

export interface OverlaySpec {
  sources: { id: string; spec: SourceSpecification }[];
  layers: { slot: Slot; spec: LayerSpecification }[];
  /** Ebenen, die auf Zeiger und Klick reagieren */
  hit: string[];
}

/**
 * Symbolgröße nach Zoom. `far` (aus `props.farScale`) verkleinert Objekte weit herausgezoomt bis Zoom 5, ab Zoom 8 gilt die volle
 * Größe; ohne `far` ist der Verlauf wie bisher (0,8 bei Zoom 2, 0,9 bei Zoom 5, 1 bei Zoom 8). Für Ebenen ohne Gruppierung mit
 * vielen Punkten (Webcams, Anforderung des Nutzers vom 19.12.2026).
 */
const iconSize = ['interpolate', ['linear'], ['zoom'],
  2, ['*', ['coalesce', ['get', 'far'], 0.8], ['get', 'size']],
  5, ['*', ['coalesce', ['get', 'far'], 0.9], ['get', 'size']],
  8, ['get', 'size'], 15, ['*', 1.25, ['get', 'size']]] as any;

/** Quellen und Ebenen einer Datenebene ohne Daten (die setzt die Engine mit `setData`). */
export function buildSpec(def: Pick<LayerDef, 'id' | 'render' | 'cluster' | 'label' | 'color'>, o: Pick<OverlayOptions, 'clustering' | 'heat' | 'opacity' | 'ui'>, raster?: RasterSpec, use: OverlayUse = USE_ALL): OverlaySpec {
  const out: OverlaySpec = { sources: [], layers: [], hit: [] };
  const opacity = Math.max(0, Math.min(1, o.opacity));
  const id = def.id;

  if (def.render === 'raster') {
    if (!raster?.tiles?.length) return out;
    out.sources.push({ id: sourceId(id, 'r'), spec: {
      type: 'raster', tiles: raster.tiles, tileSize: raster.tileSize ?? 256,
      ...(raster.minzoom != null ? { minzoom: raster.minzoom } : {}), ...(raster.maxzoom != null ? { maxzoom: raster.maxzoom } : {}), ...(raster.bounds ? { bounds: raster.bounds } : {}),
    } });
    out.layers.push({ slot: 'slot-raster', spec: { id: layerId(id, 'raster'), type: 'raster', source: sourceId(id, 'r'), paint: { 'raster-opacity': (raster.opacity ?? 0.8) * opacity, 'raster-fade-duration': 200 } } });
    return out;
  }
  if (def.render === 'custom') return out;

  const color = resolveColor(def.color, o.ui.text2);
  const heat = o.heat || def.render === 'heat';
  const cluster = clusterOptions(def, o);
  const P = sourceId(id, 'p'), S = sourceId(id, 's');
  const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
  if (use.shapes) out.sources.push({ id: S, spec: { type: 'geojson', data: empty, tolerance: 0.2 } });
  out.sources.push(
    { id: P, spec: { type: 'geojson', data: empty, ...(cluster.cluster ? { ...cluster, clusterProperties: { sev: ['max', ['get', 'sev']] } } : {}) } },
  );

  const fill = layerId(id, 'fill'), line = layerId(id, 'line');
  if (use.shapes) out.layers.push(
    { slot: 'slot-area', spec: { id: fill, type: 'fill', source: S, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.16 * opacity } } },
    { slot: 'slot-area', spec: {
      id: line, type: 'line', source: S, layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-opacity': 0.9 * opacity, 'line-width': ['case', ['==', ['geometry-type'], 'LineString'], 2.2, 1.3] },
    } },
  );
  if (use.shapes) out.hit.push(fill, line);

  if (heat) {
    const h = o.ui.heat;
    out.layers.push(
      { slot: 'slot-heat', spec: {
        id: layerId(id, 'heat'), type: 'heatmap', source: P,
        paint: {
          'heatmap-weight': ['coalesce', ['get', 'w'], 1],
          'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 0, 0.6, 9, 2.2],
          'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 0, 5, 6, 18, 12, 34],
          'heatmap-opacity': 0.85 * opacity,
          'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(0,0,0,0)', 0.12, h[1], 0.32, h[2], 0.55, h[3], 0.78, h[4], 1, h[5]],
        },
      } },
      // unsichtbare Treffpunkte, damit Objekte unter der Heatmap anklickbar bleiben
      { slot: 'slot-point', spec: { id: layerId(id, 'hit'), type: 'circle', source: P, minzoom: 7, paint: { 'circle-radius': 7, 'circle-opacity': 0, 'circle-stroke-width': 0 } } },
    );
    out.hit.push(layerId(id, 'hit'));
    return out;
  }

  const single = cluster.cluster ? (['!', ['has', 'point_count']] as any) : undefined;
  if (cluster.cluster) {
    const ring = ['match', ['get', 'sev'], 4, o.ui.sev[4], 3, o.ui.sev[3], color] as any;
    out.layers.push(
      { slot: 'slot-point', spec: {
        id: layerId(id, 'cluster'), type: 'circle', source: P, filter: ['has', 'point_count'],
        paint: {
          'circle-color': o.ui.cluster, 'circle-opacity': 0.92 * opacity, 'circle-stroke-color': ring, 'circle-stroke-width': 1.6, 'circle-stroke-opacity': opacity,
          'circle-radius': ['step', ['get', 'point_count'], 11, 10, 13.5, 100, 17, 1000, 21, 10_000, 25],
        },
      } },
      { slot: 'slot-point', spec: {
        id: layerId(id, 'count'), type: 'symbol', source: P, filter: ['has', 'point_count'],
        layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': [FONT_MONO], 'text-size': 10.5, 'text-allow-overlap': true, 'text-ignore-placement': true },
        paint: { 'text-color': o.ui.clusterText, 'text-opacity': opacity },
      } },
    );
    out.hit.push(layerId(id, 'cluster'));
  }
  if (use.est) out.layers.push(
    { slot: 'slot-point', spec: {
      id: layerId(id, 'est'), type: 'circle', source: P, filter: ['==', ['get', 'est'], true],
      paint: { 'circle-radius': 11, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': o.ui.warn, 'circle-stroke-width': 1.1, 'circle-stroke-opacity': 0.8 * opacity },
    } },
  );
  out.layers.push(
    { slot: 'slot-point', spec: {
      id: layerId(id, 'pt'), type: 'symbol', source: P, ...(single ? { filter: single } : {}),
      layout: {
        'icon-image': ['get', 'icon'], 'icon-size': iconSize, 'icon-rotate': ['get', 'rot'], 'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true, 'icon-ignore-placement': true, 'symbol-sort-key': ['get', 'sev'],
        ...(def.label ? {
          'text-field': ['step', ['zoom'], '', def.cluster === false ? 4 : 6, ['get', 'label']], 'text-font': [FONT_TEXT], 'text-size': 11, 'text-anchor': 'top',
          'text-offset': [0, 0.95], 'text-optional': true, 'text-max-width': 9,
        } : {}),
      },
      paint: {
        'icon-color': ['get', 'color'], 'icon-halo-color': ['get', 'halo'], 'icon-halo-width': 1.2,
        'icon-opacity': ['case', ['==', ['get', 'est'], true], 0.55 * opacity, opacity],
        ...(def.label ? { 'text-color': o.ui.text, 'text-halo-color': o.ui.overlay, 'text-halo-width': 1.2, 'text-opacity': opacity } : {}),
      },
    } },
  );
  if (use.fav) out.layers.push(
    { slot: 'slot-point', spec: {
      id: layerId(id, 'fav'), type: 'symbol', source: P, filter: single ? ['all', single, ['==', ['get', 'fav'], true]] : ['==', ['get', 'fav'], true],
      layout: { 'icon-image': iconId('star'), 'icon-size': 0.42, 'icon-offset': [16, -16], 'icon-allow-overlap': true, 'icon-ignore-placement': true },
      paint: { 'icon-color': o.ui.favorite, 'icon-halo-color': o.ui.overlay, 'icon-halo-width': 1.5, 'icon-opacity': opacity },
    } },
  );
  out.hit.push(layerId(id, 'pt'));
  return out;
}

/** Kennzeichen, ob sich der Ebenenaufbau geändert hat (dann werden Quellen und Ebenen neu angelegt, sonst nur Daten gesetzt). */
export function specKey(def: Pick<LayerDef, 'id' | 'render' | 'cluster' | 'label' | 'color'>, o: Pick<OverlayOptions, 'clustering' | 'heat' | 'opacity'>, raster?: RasterSpec, use: OverlayUse = USE_ALL): string {
  return JSON.stringify([def.render, def.cluster, def.label, def.color, o.clustering, o.heat, o.opacity, use.shapes, use.est, use.fav, raster ? [raster.tileSize, raster.minzoom, raster.maxzoom, raster.bounds, raster.opacity] : null]);
}

/* ── Auswahl im Umkreis ───────────────────────────────────────────────── */
/** Objekte, deren Bezugspunkt im Ring liegt (Radiusauswahl, eigene Regionen) */
export function itemsInRing(items: Iterable<GeoItem>, ring: LngLat[]): GeoItem[] {
  const out: GeoItem[] = [];
  for (const i of items) if (inRing([i.lon, i.lat], ring)) out.push(i);
  return out;
}
