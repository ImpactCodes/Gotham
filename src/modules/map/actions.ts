/** Aktionen der Kartenoberfläche, die Werkzeugleiste, Kontextmenü, Objektfenster und Befehlspalette gemeinsam nutzen. */
import { Bot, Copy, Crosshair, ExternalLink, FolderPlus, List, MapPinPlus, Pencil, Radius, Ruler, ScanSearch, Star, StickyNote, Trash2, ZoomIn } from 'lucide-react';
import { addToCase, askAi, openExternal } from '@/core/actions';
import { fmtNum } from '@/core/format';
import { locale, tr } from '@/core/i18n';
import { setLayer } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { getSetting } from '@/core/settings';
import { openWindow, toast, toastError, useSelection, type MenuItem } from '@/core/store';
import type { GeoItem, LayerDef } from '@/core/types';
import { confirmDialog } from '@/ui';
import {
  deleteLocation, formatCoord, importGeoJson, listLocations, locationIdOf, OWN_LAYERS, parseGeoJson, setLocationFavorite, GEOJSON_MAX_BYTES,
  type DrawTool, type LngLat, type MapEngine, type MapHit, type MapPointerEvent,
} from './logic';
import { getCoordFormat, useMapUi } from './state';

const WINDOW_W = 340;

/** Kurzform für Menüs und Meldungen, in dem Format, das unten in der Karte gewählt ist */
export const coordText = (at: LngLat) => formatCoord(at, getCoordFormat(), locale()).replace(/\s{2,}/g, ' ');
/** Dezimalgrad mit Punkt, Breite vor Länge: lässt sich überall einfügen, auch in die Ortssuche */
export const coordPlain = ([lon, lat]: LngLat) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`;

export async function copyCoords(at: LngLat): Promise<void> {
  try {
    await navigator.clipboard.writeText(coordPlain(at));
    toast('ok', tr(`Koordinaten kopiert: ${coordPlain(at)}`, `Coordinates copied: ${coordPlain(at)}`));
  } catch {
    toast('warn', tr(`Kopieren nicht möglich. Koordinaten: ${coordPlain(at)}`, `Could not copy. Coordinates: ${coordPlain(at)}`));
  }
}

/** Fensterart der Ebene, sofern ihr Modul in diesem Build vorhanden ist; sonst das allgemeine Objektfenster */
const windowKind = (def?: LayerDef) => (def?.inspector && registry.windows.has(def.inspector) ? def.inspector : 'geoitem');

/** Öffnet das Detailfenster eines Kartenobjekts neben der angeklickten Stelle. Dasselbe Objekt öffnet kein zweites Fenster. */
export function openItem(item: GeoItem, def = registry.layers.get(item.layerId), client?: { x: number; y: number }): void {
  const host = (document.querySelector('.ui-window-layer') ?? document.querySelector('main'))?.getBoundingClientRect();
  let place: { x?: number; y?: number } = {};
  if (client && host) {
    const right = client.x + 22 + WINDOW_W <= host.right;
    place = { x: Math.round((right ? client.x + 22 : client.x - 22 - WINDOW_W) - host.left), y: Math.round(Math.max(8, client.y - host.top - 60)) };
  }
  openWindow(windowKind(def), { item }, { id: `geo:${item.id}`, ...place });
}

export const selectItem = (item: GeoItem) => useSelection.getState().select({ kind: 'geoitem', id: item.id, label: item.title, item });

/** Legt ein Kartenobjekt samt Inhalt im aktiven Fall ab. */
export const itemToCase = (item: GeoItem) => addToCase({ kind: 'geoitem', id: item.id, label: item.title, data: item });

export const aiAvailable = () => registry.panels.has('ai');
/** Bereitet eine Frage an GOTHAM AI vor; gesendet wird erst nach Bestätigung im KI-Bereich. */
export function askAboutItem(item: GeoItem): void {
  const layer = registry.layers.get(item.layerId);
  askAi(
    tr(`Ordne dieses Kartenobjekt ein: „${item.title}“. Was ist gesichert, was ist offen, und welche Quellen belegen es?`,
      `Assess this map object: “${item.title}”. What is confirmed, what is open, and which sources support it?`),
    [{ kind: 'geoitem', id: item.id, label: item.title, data: { ...item, layer: layer ? tr(layer.de, layer.en) : item.layerId } }],
  );
}
export function askAboutPlace(at: LngLat): void {
  askAi(tr(`Was ist über die aktuelle Lage an diesem Ort bekannt? Koordinaten (Breite, Länge): ${coordPlain(at)}`,
    `What is known about the current situation at this place? Coordinates (latitude, longitude): ${coordPlain(at)}`));
}

/**
 * Startet ein Werkzeug mit einem ersten Punkt. Die Engine nimmt Punkte nur als Klick auf die Karte an, deshalb wird hier
 * ein Klickereignis der Karte an der gewünschten Stelle ausgelöst (Wunsch an die Engine: siehe Übergabe).
 */
export function startToolAt(engine: MapEngine, tool: DrawTool, at: LngLat): void {
  engine.setDraw(tool);
  engine.map.fire('click', { lngLat: { lng: at[0], lat: at[1] }, point: engine.map.project(at), originalEvent: new MouseEvent('click') });
}

/** Punkt setzen und danach sofort benennen und speichern. */
export function placeMarker(engine: MapEngine, kind: 'marker' | 'place' | 'note' = 'marker'): void {
  useMapUi.setState({ placing: kind });
  engine.setDraw('point');
}

/** Objekte einer Gruppe als Liste zeigen. */
export async function listCluster(engine: MapEngine, hit: Extract<MapHit, { kind: 'cluster' }>): Promise<void> {
  try {
    const items = await engine.clusterItems(hit, 200);
    const name = hit.def ? tr(hit.def.de, hit.def.en) : tr('Ergebnis', 'Result');
    useMapUi.setState({ list: { title: tr(`Gruppe · ${name}`, `Group · ${name}`), items, more: Math.max(0, hit.count - items.length) } });
  } catch (e) {
    toastError(tr('Gruppe nicht gelesen', 'Group not read'), e);
  }
}

async function removeOwn(item: GeoItem, id: string): Promise<void> {
  const ok = await confirmDialog({
    title: tr('Eintrag löschen?', 'Delete entry?'),
    text: tr(`„${item.title}“ wird aus den eigenen Daten entfernt. Das lässt sich mit Strg+Z rückgängig machen.`, `“${item.title}” is removed from your own data. You can undo this with Ctrl+Z.`),
    confirm: tr('Löschen', 'Delete'), danger: true,
  });
  if (!ok) return;
  try { await deleteLocation(id); toast('ok', tr('Eintrag gelöscht', 'Entry deleted')); } catch (e) { toastError(tr('Nicht gelöscht', 'Not deleted'), e); }
}

/** Eigene Markierung, Ort, Region oder Notiz bearbeiten. */
export async function editOwn(id: string): Promise<void> {
  try {
    const found = (await listLocations()).find((l) => l.id === id);
    if (!found) return void toast('warn', tr('Der Eintrag existiert nicht mehr.', 'The entry no longer exists.'));
    useMapUi.setState({ save: { edit: found } });
  } catch (e) { toastError(tr('Eintrag nicht gelesen', 'Entry not read'), e); }
}
export async function toggleOwnFavorite(item: GeoItem, id: string): Promise<void> {
  try { await setLocationFavorite(id, !item.props?.favorite); } catch (e) { toastError(tr('Favorit nicht gespeichert', 'Favourite not saved'), e); }
}

/** Menüeinträge für ein Objekt: im Kontextmenü der Karte und im Objektfenster dieselben. */
export function itemMenu(engine: MapEngine | null, item: GeoItem, def?: LayerDef, client?: { x: number; y: number }): MenuItem[] {
  const own = locationIdOf(item);
  const out: MenuItem[] = [
    { label: tr('Objekt öffnen', 'Open object'), icon: ScanSearch, run: () => { selectItem(item); openItem(item, def, client); } },
  ];
  if (item.url) out.push({ label: tr('Original öffnen', 'Open original'), icon: ExternalLink, run: () => void openExternal(item.url!) });
  if (engine) out.push({ label: tr('Auf Objekt zoomen', 'Zoom to object'), icon: ZoomIn, run: () => engine.flyTo({ lon: item.lon, lat: item.lat, zoom: Math.max(engine.state.getState().view.zoom, 10) }) });
  out.push({ label: tr('In Akte ablegen', 'Add to case'), icon: FolderPlus, run: () => void itemToCase(item) });
  if (aiAvailable()) out.push({ label: tr('GOTHAM AI fragen', 'Ask GOTHAM AI'), icon: Bot, run: () => askAboutItem(item) });
  if (own) {
    out.push(
      { separator: true },
      { label: tr('Favorit', 'Favourite'), icon: Star, checked: !!item.props?.favorite, run: () => void toggleOwnFavorite(item, own) },
      { label: tr('Bearbeiten …', 'Edit …'), icon: Pencil, run: () => void editOwn(own) },
      { label: tr('Löschen …', 'Delete …'), icon: Trash2, danger: true, run: () => void removeOwn(item, own) },
    );
  }
  return out;
}

/** Kontextmenü der Karte: zuerst das Objekt oder die Gruppe unter dem Zeiger, dann der Ort. */
export function contextMenu(engine: MapEngine, e: MapPointerEvent): MenuItem[] {
  const top = e.hits[0];
  const at = e.lngLat;
  const items: MenuItem[] = [];
  if (top?.kind === 'item') items.push(...itemMenu(engine, top.item, top.def, e.client), { separator: true });
  else if (top?.kind === 'cluster') {
    items.push(
      { label: tr(`Gruppe aufklappen (${fmtNum(top.count)})`, `Expand group (${fmtNum(top.count)})`), icon: ZoomIn, run: () => void engine.expandCluster(top).catch((err) => toastError(tr('Gruppe nicht geöffnet', 'Group not opened'), err)) },
      { label: tr('Objekte der Gruppe auflisten', 'List objects of group'), icon: List, run: () => void listCluster(engine, top) },
      { separator: true },
    );
  }
  items.push(
    { label: tr(`Koordinaten kopieren · ${coordText(at)}`, `Copy coordinates · ${coordText(at)}`), icon: Copy, run: () => void copyCoords(at) },
    { label: tr('Hier messen', 'Measure from here'), icon: Ruler, shortcut: 'M', run: () => startToolAt(engine, 'distance', at) },
    { label: tr('Umkreis ab hier', 'Radius from here'), icon: Radius, shortcut: 'R', run: () => startToolAt(engine, 'radius', at) },
    { label: tr('Markierung setzen …', 'Place marker …'), icon: MapPinPlus, shortcut: 'N', run: () => useMapUi.setState({ save: { at, kind: 'marker' } }) },
    { label: tr('Notiz anlegen …', 'Add note …'), icon: StickyNote, run: () => useMapUi.setState({ save: { at, kind: 'note' } }) },
    { separator: true },
    { label: tr('Karte hier zentrieren', 'Centre map here'), icon: Crosshair, run: () => engine.flyTo({ lon: at[0], lat: at[1] }) },
  );
  if (top?.kind !== 'item') {
    items.push({ label: tr('Ort in Akte ablegen', 'Add place to case'), icon: FolderPlus, run: () => void addToCase({ kind: 'location', label: coordText(at), data: { lon: at[0], lat: at[1], title: coordText(at) } }) });
    if (aiAvailable()) items.push({ label: tr('GOTHAM AI zu diesem Ort fragen', 'Ask GOTHAM AI about this place'), icon: Bot, run: () => askAboutPlace(at) });
  }
  return items;
}

/* ── Export und Import ────────────────────────────────────────────────── */
export async function exportPng(engine: MapEngine): Promise<void> {
  try { await engine.savePng(); } catch (e) { toastError(tr('PNG nicht erzeugt', 'PNG not created'), e); }
}
export async function exportGeoJson(engine: MapEngine, onlyInView: boolean): Promise<void> {
  const drawn = Object.values(engine.state.getState().layers).reduce((n, l) => n + l.drawn, 0);
  if (!drawn && !engine.state.getState().draw.result) return void toast('info', tr('Auf der Karte liegen keine Objekte, die sich exportieren lassen.', 'There are no objects on the map to export.'));
  try { await engine.saveGeoJson(undefined, { onlyInView, includeDrawing: true }); } catch (e) { toastError(tr('GeoJSON nicht erzeugt', 'GeoJSON not created'), e); }
}

/** Liest GeoJSON-Dateien ein, blendet die Ebene ein und rückt den Inhalt ins Bild. */
export async function importFiles(files: File[], engine: MapEngine | null): Promise<void> {
  const usable = files.filter((f) => /\.(geo)?json$/i.test(f.name) || /json/.test(f.type));
  if (!usable.length) return void toast('warn', tr('Nur GeoJSON-Dateien (.geojson, .json) lassen sich importieren.', 'Only GeoJSON files (.geojson, .json) can be imported.'));
  let box: [number, number, number, number] | null = null;
  for (const file of usable) {
    try {
      if (file.size > GEOJSON_MAX_BYTES) throw new Error(tr(`Die Datei ist größer als ${GEOJSON_MAX_BYTES / 1048576} MB.`, `The file is larger than ${GEOJSON_MAX_BYTES / 1048576} MB.`));
      const text = await file.text();
      const saved = await importGeoJson(file.name, text);
      const walk = (c: any): void => {
        if (typeof c[0] === 'number') box = box ? [Math.min(box[0], c[0]), Math.min(box[1], c[1]), Math.max(box[2], c[0]), Math.max(box[3], c[1])] : [c[0], c[1], c[0], c[1]];
        else c.forEach(walk);
      };
      const visit = (g: GeoJSON.Geometry): void => (g.type === 'GeometryCollection' ? g.geometries.forEach(visit) : walk(g.coordinates));
      parseGeoJson(text).collection.features.forEach((f) => visit(f.geometry));
      toast('ok', saved.skipped
        ? tr(`${file.name}: ${fmtNum(saved.featureCount)} Objekte übernommen, ${fmtNum(saved.skipped)} ohne gültige Koordinaten übersprungen.`, `${file.name}: ${fmtNum(saved.featureCount)} features imported, ${fmtNum(saved.skipped)} without valid coordinates skipped.`)
        : tr(`${file.name}: ${fmtNum(saved.featureCount)} Objekte übernommen.`, `${file.name}: ${fmtNum(saved.featureCount)} features imported.`));
    } catch (e) {
      toastError(tr(`${file.name} nicht importiert`, `${file.name} not imported`), e);
    }
  }
  if (!box) return;
  setLayer(OWN_LAYERS.geojson, true);
  const [w, s, e, n] = box as [number, number, number, number];
  if (engine) { if (w === e && s === n) engine.flyTo({ lon: w, lat: s, zoom: Math.max(getSetting('map.view').zoom, 9) }); else engine.fitBounds([w, s, e, n], 80); }
}

/** Öffnet die Dateiauswahl des Systems für GeoJSON. */
export function pickGeoJson(engine: MapEngine | null): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.geojson,.json,application/geo+json,application/json';
  input.multiple = true;
  input.onchange = () => { if (input.files?.length) void importFiles([...input.files], engine); };
  input.click();
}
