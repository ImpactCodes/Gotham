/**
 * Eigene Kartendaten (Anforderung 07.8), gespeichert über den Kern:
 *   locations    eigene Markierungen (`kind: marker`), gespeicherte Orte (`place`), Regionen (`region`), Kartennotizen (`note`)
 *   map_layers   importierte GeoJSON-Dateien
 *   map_layouts  gespeicherte Kartenausschnitte
 *   cases, case_items   Recherchefälle mit ihren verorteten Inhalten (nur lesend)
 */
import type { Row } from '@/core/contracts';
import { db } from '@/core/db';
import { tr } from '@/core/i18n';
import type { MapMode } from '@/core/settings';
import type { GeoItem } from '@/core/types';
import type { DrawResult } from './draw';
import { anchorOf, eachCoord, validLngLat } from './geo';

export const OWN_LAYERS = {
  markers: 'own-markers', cases: 'own-cases', places: 'own-places', geojson: 'own-geojson', regions: 'own-regions', notes: 'own-notes',
} as const;
export const OWN_LAYER_IDS: string[] = Object.values(OWN_LAYERS);
/** Tabellen, nach deren Änderung die eigenen Ebenen neu geladen werden */
export const OWN_TABLES: Record<string, string[]> = {
  locations: [OWN_LAYERS.markers, OWN_LAYERS.places, OWN_LAYERS.regions, OWN_LAYERS.notes, OWN_LAYERS.cases],
  map_layers: [OWN_LAYERS.geojson],
  cases: [OWN_LAYERS.cases],
  case_items: [OWN_LAYERS.cases],
};

export const OWN_SOURCE = 'local';
const sourceName = () => tr('Eigene Daten', 'Own data');

/* ── Orte, Markierungen, Regionen, Notizen ────────────────────────────── */
export type OwnKind = 'marker' | 'place' | 'region' | 'note';
export interface OwnLocation {
  id: string; name: string; kind: OwnKind; lat: number; lon: number;
  address?: string; note?: string; color?: string; icon?: string; favorite: boolean;
  geometry?: GeoJSON.Geometry; caseId?: string; createdAt: number; updatedAt: number;
}
export interface OwnLocationInput {
  id?: string; name: string; kind: OwnKind; lat: number; lon: number;
  address?: string | null; note?: string | null; color?: string | null; icon?: string | null; favorite?: boolean;
  geometry?: GeoJSON.Geometry | null; caseId?: string | null;
}

const opt = <T>(v: T | null | undefined): T | undefined => v ?? undefined;
const KINDS: OwnKind[] = ['marker', 'place', 'region', 'note'];

export function toLocation(r: Row): OwnLocation {
  return {
    id: r.id, name: r.name, kind: KINDS.includes(r.kind) ? r.kind : 'marker', lat: r.lat, lon: r.lon, address: opt(r.address), note: opt(r.note),
    color: opt(r.color), icon: opt(r.icon), favorite: !!r.favorite, geometry: opt(r.geometry_json), caseId: opt(r.case_id),
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

const LAYER_OF: Record<OwnKind, string> = { marker: OWN_LAYERS.markers, place: OWN_LAYERS.places, region: OWN_LAYERS.regions, note: OWN_LAYERS.notes };
const ICON_OF: Record<OwnKind, string> = { marker: 'pin', place: 'star', region: 'flag', note: 'note' };

export function locationItem(l: OwnLocation, layer = LAYER_OF[l.kind]): GeoItem {
  return {
    id: `location:${l.id}`, layerId: layer, lat: l.lat, lon: l.lon, title: l.name, summary: l.note ?? l.address,
    geometry: l.geometry && l.geometry.type !== 'Point' ? l.geometry : undefined, category: l.kind, color: l.color,
    eventTime: l.createdAt, fetchedAt: l.updatedAt, sourceId: OWN_SOURCE, sourceName: sourceName(),
    props: { locationId: l.id, kind: l.kind, icon: l.icon ?? ICON_OF[l.kind], favorite: l.favorite, address: l.address, note: l.note, caseId: l.caseId },
  };
}

export async function listLocations(kind?: OwnKind): Promise<OwnLocation[]> {
  const rows = await db.list('locations', { where: kind ? [['kind', '=', kind]] : undefined, orderBy: [{ col: 'updated_at', desc: true }], limit: 20_000 });
  return rows.filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon)).map(toLocation);
}

/** Legt an oder ändert (mit `id`). Meldet die Änderung auf dem Bus; die eigenen Ebenen laden daraufhin neu. */
export async function saveLocation(input: OwnLocationInput): Promise<OwnLocation> {
  const name = input.name.trim();
  if (!name) throw new Error(tr('Bitte einen Namen angeben.', 'Please enter a name.'));
  if (!validLngLat([input.lon, input.lat])) throw new Error(tr('Ungültige Koordinaten.', 'Invalid coordinates.'));
  const row: Row = { name, kind: input.kind, lat: input.lat, lon: input.lon };
  if (input.id) row.id = input.id;
  for (const [key, col] of [['address', 'address'], ['note', 'note'], ['color', 'color'], ['icon', 'icon'], ['caseId', 'case_id']] as const) {
    if (input[key] !== undefined) row[col] = input[key] || null;
  }
  if (input.favorite !== undefined) row.favorite = input.favorite ? 1 : 0;
  if (input.geometry !== undefined) row.geometry_json = input.geometry;
  return toLocation(await db.save('locations', row));
}
export const deleteLocation = (id: string) => db.remove('locations', id);
export const setLocationFavorite = (id: string, favorite: boolean) => db.save('locations', { id, favorite: favorite ? 1 : 0 }).then(toLocation);

/** Kennung des Datensatzes hinter einem Kartenobjekt der eigenen Ebenen; null bei fremden Objekten */
export const locationIdOf = (item: GeoItem): string | null => (item.id.startsWith('location:') ? item.id.slice(9) : null);

/** Speichert ein Zeichenergebnis: Punkt als Markierung, Linie als Markierung mit Geometrie, Fläche und Kreis als Region. */
export function saveDrawing(result: DrawResult, meta: { name: string; note?: string; color?: string; kind?: OwnKind; caseId?: string }): Promise<OwnLocation> {
  const at = result.shape === 'point' || result.shape === 'circle' ? result.center! : anchorOf(result.geometry);
  if (!at) throw new Error(tr('Die Zeichnung hat keine Geometrie.', 'The drawing has no geometry.'));
  const kind = meta.kind ?? (result.shape === 'polygon' || result.shape === 'circle' ? 'region' : 'marker');
  return saveLocation({
    name: meta.name, kind, lon: at[0], lat: at[1], note: meta.note, color: meta.color, caseId: meta.caseId,
    geometry: result.shape === 'point' ? null : result.geometry,
  });
}

/* ── Recherchefälle ───────────────────────────────────────────────────── */
/** Verortete Inhalte offener Fälle: Orte mit Fallbezug und abgelegte Objekte mit Koordinaten. */
export async function loadCaseItems(): Promise<GeoItem[]> {
  const [cases, locations, entries] = await Promise.all([
    db.list('cases', { where: [['archived_at', 'isnull']], limit: 5000 }),
    db.list('locations', { where: [['case_id', 'notnull']], limit: 20_000 }),
    db.list('case_items', { where: [['kind', 'in', ['location', 'event', 'webcam']]], limit: 20_000 }),
  ]);
  const byId = new Map(cases.map((c) => [c.id as string, c]));
  const label = (c: Row) => `${c.case_no} ${c.title}`;
  const out: GeoItem[] = [];
  for (const r of locations) {
    const c = byId.get(r.case_id);
    if (!c || !Number.isFinite(r.lat) || !Number.isFinite(r.lon)) continue;
    const item = locationItem(toLocation(r), OWN_LAYERS.cases);
    out.push({ ...item, id: `case-${item.id}`, summary: [label(c), item.summary].filter(Boolean).join(' · '), groupKey: c.id, props: { ...item.props, icon: 'document', caseNo: c.case_no, caseTitle: c.title } });
  }
  for (const r of entries) {
    const c = byId.get(r.case_id);
    const p = r.payload_json as Partial<GeoItem> | null;
    if (!c || !p || !validLngLat([p.lon, p.lat])) continue;
    out.push({
      id: `case-item:${r.id}`, layerId: OWN_LAYERS.cases, lat: p.lat!, lon: p.lon!, title: r.label, summary: label(c), category: r.kind, url: opt(p.url),
      eventTime: opt(p.eventTime), fetchedAt: r.added_at, sourceId: OWN_SOURCE, sourceName: sourceName(), groupKey: c.id,
      props: { caseId: c.id, caseNo: c.case_no, caseTitle: c.title, caseItemId: r.id, refId: r.ref_id, origin: p.sourceName },
    });
  }
  return out;
}

/* ── Importierte GeoJSON-Dateien ──────────────────────────────────────── */
export const GEOJSON_MAX_BYTES = 12 * 1024 * 1024;
export const GEOJSON_MAX_FEATURES = 50_000;

export interface ParsedGeoJson { collection: GeoJSON.FeatureCollection; features: number; skipped: number }

const GEOMETRY_TYPES = new Set(['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon', 'GeometryCollection']);
function validGeometry(g: any): g is GeoJSON.Geometry {
  if (!g || typeof g !== 'object' || !GEOMETRY_TYPES.has(g.type)) return false;
  if (g.type === 'GeometryCollection') return Array.isArray(g.geometries) && g.geometries.length > 0 && g.geometries.every(validGeometry);
  if (!Array.isArray(g.coordinates)) return false;
  let ok = true, n = 0;
  try { eachCoord(g, (c) => { n++; if (!validLngLat(c)) ok = false; }); } catch { return false; }
  return ok && n > 0;
}

/**
 * Prüft eine GeoJSON-Datei (FeatureCollection, einzelnes Feature oder Geometrie). Objekte ohne gültige WGS84-Koordinaten werden
 * übersprungen und gezählt. Wirft bei unlesbarem Inhalt, bei einer Datei ohne verwertbare Objekte und bei Überschreitung der Grenzen.
 */
export function parseGeoJson(text: string): ParsedGeoJson {
  if (text.length > GEOJSON_MAX_BYTES) throw new Error(tr(`Die Datei ist größer als ${GEOJSON_MAX_BYTES / 1048576} MB.`, `The file is larger than ${GEOJSON_MAX_BYTES / 1048576} MB.`));
  let raw: any;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error(tr('Die Datei enthält kein gültiges JSON.', 'The file is not valid JSON.')); }
  const input: any[] = raw?.type === 'FeatureCollection' && Array.isArray(raw.features) ? raw.features
    : raw?.type === 'Feature' ? [raw]
    : GEOMETRY_TYPES.has(raw?.type) ? [{ type: 'Feature', properties: {}, geometry: raw }]
    : (() => { throw new Error(tr('Die Datei ist kein GeoJSON (FeatureCollection, Feature oder Geometrie erwartet).', 'The file is not GeoJSON (FeatureCollection, Feature or geometry expected).')); })();
  if (input.length > GEOJSON_MAX_FEATURES) throw new Error(tr(`Die Datei enthält mehr als ${GEOJSON_MAX_FEATURES} Objekte.`, `The file has more than ${GEOJSON_MAX_FEATURES} features.`));
  const features: GeoJSON.Feature[] = [];
  let skipped = 0;
  for (const f of input) {
    if (f?.type !== 'Feature' || !validGeometry(f.geometry)) { skipped++; continue; }
    const properties = f.properties && typeof f.properties === 'object' && !Array.isArray(f.properties) ? f.properties : {};
    features.push({ type: 'Feature', ...(typeof f.id === 'string' || typeof f.id === 'number' ? { id: f.id } : {}), geometry: f.geometry, properties });
  }
  if (!features.length) {
    throw new Error(skipped
      ? tr('Kein Objekt mit gültigen Koordinaten (WGS84, Länge vor Breite) gefunden.', 'No feature with valid coordinates (WGS84, longitude first) found.')
      : tr('Die Datei enthält keine Objekte.', 'The file contains no features.'));
  }
  return { collection: { type: 'FeatureCollection', features }, features: features.length, skipped };
}

export interface ImportedLayer { id: string; name: string; visible: boolean; featureCount: number; color?: string; createdAt: number }
const toImported = (r: Row): ImportedLayer => ({ id: r.id, name: r.name, visible: !!r.visible, featureCount: r.feature_count ?? 0, color: opt(r.style_json?.color), createdAt: r.created_at });

/** Importierte Dateien ohne ihren Inhalt */
export async function listImports(): Promise<ImportedLayer[]> {
  return (await db.list('map_layers', { orderBy: [{ col: 'created_at', desc: true }], limit: 500 })).map(toImported);
}
/** Prüft und speichert eine GeoJSON-Datei als eigene Ebene. */
export async function importGeoJson(name: string, text: string, color?: string): Promise<ImportedLayer & { skipped: number }> {
  const parsed = parseGeoJson(text);
  const row = await db.save('map_layers', {
    name: name.replace(/\.(geo)?json$/i, '').trim() || tr('Import', 'Import'), geojson_json: parsed.collection, style_json: color ? { color } : null,
    visible: 1, feature_count: parsed.features,
  });
  return { ...toImported(row), skipped: parsed.skipped };
}
export const setImportVisible = (id: string, visible: boolean) => db.save('map_layers', { id, visible: visible ? 1 : 0 }).then(toImported);
export const renameImport = (id: string, name: string) => db.save('map_layers', { id, name }).then(toImported);
export const deleteImport = (id: string) => db.remove('map_layers', id);

const TITLE_KEYS = ['name', 'title', 'Name', 'NAME', 'label', 'bezeichnung', 'Bezeichnung', 'id'];
/** Kartenobjekte einer gespeicherten Datei */
export function importItems(r: Row): GeoItem[] {
  const features: GeoJSON.Feature[] = r.geojson_json?.features ?? [];
  const out: GeoItem[] = [];
  features.forEach((f, n) => {
    const at = f.geometry && anchorOf(f.geometry);
    if (!at || !validLngLat(at)) return;
    const p = (f.properties ?? {}) as Record<string, unknown>;
    const key = TITLE_KEYS.find((k) => typeof p[k] === 'string' || typeof p[k] === 'number');
    const text = (k: string) => (typeof p[k] === 'string' && p[k] ? (p[k] as string) : undefined);
    out.push({
      id: `geojson:${r.id}:${n}`, layerId: OWN_LAYERS.geojson, lon: at[0], lat: at[1], title: key ? String(p[key]) : `${r.name} #${n + 1}`,
      summary: text('description') ?? text('beschreibung') ?? r.name, geometry: f.geometry.type === 'Point' ? undefined : f.geometry,
      category: f.geometry.type, color: opt(r.style_json?.color), fetchedAt: r.created_at, sourceId: OWN_SOURCE, sourceName: r.name,
      props: { ...p, importId: r.id, file: r.name },
    });
  });
  return out;
}
export async function loadImportItems(): Promise<GeoItem[]> {
  return (await db.list('map_layers', { where: [['visible', '=', 1]], orderBy: [{ col: 'created_at' }], limit: 500 })).flatMap(importItems);
}

/* ── Gespeicherte Kartenausschnitte ───────────────────────────────────── */
export interface ViewData {
  center: [lon: number, lat: number]; zoom: number; bearing: number; pitch: number;
  mode?: MapMode; globe?: boolean; buildings?: boolean;
  /** aktive Ebenen zum Zeitpunkt des Speicherns; werden nur auf Wunsch wiederhergestellt */
  layers?: string[];
}
export interface SavedView { id: string; name: string; caseId?: string; data: ViewData; createdAt: number; updatedAt: number }

/** Prüft gespeicherte Daten; null bei unbrauchbarem Inhalt */
export function toView(r: Row): SavedView | null {
  const d = r.data_json;
  if (!d || !validLngLat(d.center) || !Number.isFinite(d.zoom)) return null;
  return {
    id: r.id, name: r.name, caseId: opt(r.case_id), createdAt: r.created_at, updatedAt: r.updated_at,
    data: {
      center: [d.center[0], d.center[1]], zoom: d.zoom, bearing: Number.isFinite(d.bearing) ? d.bearing : 0, pitch: Number.isFinite(d.pitch) ? d.pitch : 0,
      mode: typeof d.mode === 'string' ? d.mode : undefined, globe: typeof d.globe === 'boolean' ? d.globe : undefined,
      buildings: typeof d.buildings === 'boolean' ? d.buildings : undefined, layers: Array.isArray(d.layers) ? d.layers.filter((x: unknown) => typeof x === 'string') : undefined,
    },
  };
}
export async function listViews(caseId?: string): Promise<SavedView[]> {
  const rows = await db.list('map_layouts', { where: caseId ? [['case_id', '=', caseId]] : undefined, orderBy: [{ col: 'updated_at', desc: true }], limit: 1000 });
  return rows.map(toView).filter((v): v is SavedView => !!v);
}
export async function saveView(name: string, data: ViewData, o: { id?: string; caseId?: string } = {}): Promise<SavedView> {
  if (!name.trim()) throw new Error(tr('Bitte einen Namen angeben.', 'Please enter a name.'));
  const row = await db.save('map_layouts', { ...(o.id ? { id: o.id } : {}), name: name.trim(), case_id: o.caseId ?? null, data_json: data });
  return toView(row)!;
}
export const deleteView = (id: string) => db.remove('map_layouts', id);
