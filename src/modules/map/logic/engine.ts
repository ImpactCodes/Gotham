/**
 * Karten-Engine: MapLibre-Karte mit acht Modi, Datenebenen der Laufzeit, Auswahl, Messen und Zeichnen, Export.
 * Kein JSX: Die Oberfläche (Paket U2) nutzt ausschließlich diese Schnittstelle, siehe `index.ts`.
 */
import 'maplibre-gl/dist/maplibre-gl.css';
import { Map as MlMap, setWorkerUrl, type GeoJSONSource, type LayerSpecification, type MapMouseEvent, type RasterTileSource, type SourceSpecification } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { bus } from '@/core/bus';
import { saveBytes, saveText, toGeoJson } from '@/core/export';
import { locale, tr } from '@/core/i18n';
import { getLayer, subscribeLayers, type LayerState } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { DEFAULTS, getCustom, getSetting, setCustom, setSetting, useSettings, type MapMode } from '@/core/settings';
import { useSources } from '@/core/source';
import { useMap, useSelection } from '@/core/store';
import type { BBox, Bi, GeoItem, LayerDef } from '@/core/types';
import { basemapProvider } from '@/sources/basemaps.source';
import { DRAW_IDLE, drawPreview, drawReduce, type DrawAction, type DrawState, type DrawTool } from './draw';
import { FONT_MONO, FONT_TEXT } from './fonts';
import { createRenderGate } from './gate';
import { scaleBar, viewBBox, type LngLat, type ScaleBar } from './geo';
import { ICON_NAMES, ICON_PIXEL_RATIO, iconId, iconImage, isIconName } from './icons';
import { countryLabels, EMPTY, graticule, loadCities, loadLand, type LandData } from './localdata';
import { Mover, movesOnMap } from './motion';
import { buildData, buildSpec, HEAT_KEY, heatLayerIds, itemsInRing, layerOf, sourceId, specKey, type OverlayOptions, type OverlaySpec } from './overlays';
import { onPaletteChange, uiPalette, withAlpha, type UiPalette } from './palette';
import type { ViewData } from './own';
import {
  basemapAvailability, BUILDINGS_MIN_ZOOM, buildStyle, DETAIL_PROVIDER, GRATICULE_LAYER, LAND_COVER_LAYER, LOCAL_ATTRIBUTION, MODE_PROVIDERS, NE_GEOMETRY_LAYERS, NE_LABEL_LAYERS,
  REFINE_ZOOM, slotBefore, type BasemapAvailability, type BuiltStyle, type LocalSources, type ProviderState, type Slot,
} from './style';

setWorkerUrl(workerUrl);

/* ── Öffentliche Typen ────────────────────────────────────────────────── */
export type MapHit =
  | { kind: 'item'; item: GeoItem; layerId: string; def?: LayerDef }
  | { kind: 'cluster'; layerId: string; def?: LayerDef; clusterId: number; count: number; lngLat: LngLat };

export interface MapPointerEvent {
  lngLat: LngLat;
  /** Pixel relativ zur Karte */
  point: { x: number; y: number };
  /** Pixel im Fenster, für Menüs und Fenster */
  client: { x: number; y: number };
  /** Treffer unter dem Zeiger, oberster zuerst */
  hits: MapHit[];
  original: MouseEvent;
}
export interface MapEngineEvents { click: MapPointerEvent; contextmenu: MapPointerEvent }

export interface BasemapState extends BasemapAvailability {
  mode: MapMode; globe: boolean; buildings: boolean;
  providers: Record<string, ProviderState>;
  /** 3D-Gebäude: off · ok · zoom (erst ab Zoom 14 sichtbar) · unavailable (Datengrundlage fehlt, mit Grund) */
  buildingsStatus: 'off' | 'ok' | 'zoom' | 'unavailable';
  buildingsNote?: Bi;
}
export interface ViewState { center: LngLat; zoom: number; bearing: number; pitch: number; bbox: BBox }
export interface DrawnLayer { drawn: number; truncated: boolean; error?: string }

export interface MapEngineState {
  /** Karte geladen und bedienbar */
  ready: boolean;
  /** Karte ruht (`suspend()`): Sie zeichnet nicht und ruft nichts ab, ihr Zustand bleibt erhalten */
  suspended: boolean;
  /** schwerer Fehler der Karte (zum Beispiel verlorener Grafikkontext) */
  error: Bi | null;
  basemap: BasemapState;
  view: ViewState;
  scale: ScaleBar;
  cursor: LngLat | null;
  hover: MapHit | null;
  draw: DrawState;
  /** Objekte im Kreis nach der Radiusauswahl */
  drawItems: GeoItem[];
  /** temporäre Ergebnisebene aus `map:highlight` */
  highlight: { title?: string; count: number } | null;
  /** temporäre Markierung aus `map:flyTo` oder `showPin` */
  pin: { lon: number; lat: number; label?: string } | null;
  /** je gezeichneter Ebene: Anzahl, Kappung durch `performance.maxMarkers`, Zeichenfehler */
  layers: Record<string, DrawnLayer>;
  /** Ebenen, die als Heatmap laufen */
  heat: string[];
  /** Pflichtangaben für Grundkarte und aktive Ebenen; die Oberfläche muss sie dauerhaft zeigen */
  attribution: string[];
}

export interface MapEngineOptions {
  /**
   * Hauptkarte (Standard): meldet Ausschnitt und Zeiger an `useMap`, setzt `useMap.ready`, abonniert `map:*` auf dem Bus und
   * speichert Ausschnitt und Modus in den Einstellungen. Nebenkarten (`false`) tun das nicht.
   */
  primary?: boolean;
  /** Startausschnitt statt des gespeicherten */
  view?: Partial<ViewData>;
  /** Klick wählt das oberste Objekt aus und zoomt in Gruppen (Standard: true) */
  selectOnClick?: boolean;
}

export interface MapEngine {
  readonly map: MlMap;
  /** Zustand; in Komponenten: `useEngine(engine, (s) => s.basemap)` */
  readonly state: StoreApi<MapEngineState>;
  setMode(mode: MapMode): void;
  setGlobe(on: boolean): void;
  setBuildings(on: boolean): void;
  /** Anbieter für einen Modus wählen (Kennungen aus `MODE_PROVIDERS`) */
  setProvider(mode: MapMode, providerId: string): void;
  /**
   * Werkzeug wählen oder mit `null` beenden. Mit `start` beginnt es an diesem Ort, als wäre dort der erste Punkt geklickt worden
   * (Kontextmenü „hier messen“, „Umkreis ab hier“): bei Strecke, Fläche, Linie und Polygon der erste Punkt, bei Umkreis und Kreis
   * der Mittelpunkt, bei `point` sofort das Ergebnis. Ein unbrauchbarer Startpunkt wird übergangen.
   */
  setDraw(tool: DrawTool | null, o?: { start?: LngLat }): void;
  /** Zeichnung steuern: Punkt zurück, abschließen, abbrechen, Ergebnis löschen */
  draw(action: 'undo' | 'finish' | 'cancel' | 'clear'): void;
  setHeatmap(layerId: string, on: boolean): void;
  on<K extends keyof MapEngineEvents>(type: K, fn: (e: MapEngineEvents[K]) => void): () => void;
  /** Treffer an einem Punkt der Karte (Pixel relativ zur Karte), oberster zuerst */
  hitsAt(point: { x: number; y: number }, tolerance?: number): MapHit[];
  /** Objekte einer Gruppe, höchstens `limit` */
  clusterItems(hit: Extract<MapHit, { kind: 'cluster' }>, limit?: number): Promise<GeoItem[]>;
  /** In eine Gruppe hineinzoomen, bis sie sich auflöst */
  expandCluster(hit: Extract<MapHit, { kind: 'cluster' }>): Promise<void>;
  flyTo(to: { lon: number; lat: number; zoom?: number; bearing?: number; pitch?: number }): void;
  fitBounds(bbox: BBox, padding?: number): void;
  zoomBy(delta: number): void;
  resetNorth(): void;
  /** zurück zur Startansicht: Deutschland in Mitteleuropa */
  home(): void;
  showPin(pin: { lon: number; lat: number; label?: string } | null): void;
  highlight(items: GeoItem[], title?: string): void;
  /** aktueller Ausschnitt samt Modus, zum Speichern mit `saveView` */
  currentView(): ViewData;
  applyView(view: ViewData, o?: { restoreLayers?: boolean }): void;
  /** Kartenbild als PNG, auf Wunsch mit Quellenangaben und Maßstab am unteren Rand */
  exportPng(o?: { attribution?: boolean }): Promise<Blob>;
  /** PNG in den Exportordner schreiben; liefert den Pfad oder null */
  savePng(name?: string): Promise<string | null>;
  /** sichtbare Objekte der genannten (sonst aller gezeichneten) Ebenen als GeoJSON-Text */
  exportGeoJson(o?: { layerIds?: string[]; onlyInView?: boolean; includeDrawing?: boolean }): string;
  saveGeoJson(name?: string, o?: { layerIds?: string[]; onlyInView?: boolean; includeDrawing?: boolean }): Promise<string | null>;
  /** nach Größenänderung des Behälters aufrufen, falls der ResizeObserver nicht greift */
  resize(): void;
  /**
   * Karte ruhen lassen, ohne sie abzubauen (zum Beispiel, solange sie neben einem maximierten Bereich unsichtbar ist): kein Zeichnen,
   * keine Kachel- und Stilabrufe, keine Timer. Zeichnung, Ergebnisebene, Markierung, Auswahl, Ebenen und Grafikspeicher bleiben.
   * Aufrufe an die Engine bleiben erlaubt und wirken spätestens beim Fortsetzen; Kamerafahrten springen ohne Animation.
   * Die Hauptkarte setzt `useMap.ready` solange auf false. Mehrfacher Aufruf ist unschädlich.
   */
  suspend(): void;
  /** Ruhende Karte fortsetzen: Größe anpassen, Versäumtes nachziehen (Ebenen, Stil, Ausschnitt), wieder zeichnen. */
  resume(): void;
  destroy(): void;
}

/** Wird geworfen, wenn die Karte gar nicht starten kann (kein WebGL). `bi` enthält den Grund für die Anzeige. */
export class MapEngineError extends Error {
  readonly bi: Bi;
  constructor(bi: Bi, cause?: unknown) {
    super(bi.de, { cause });
    this.name = 'MapEngineError';
    this.bi = bi;
  }
}

/* ── Interna ──────────────────────────────────────────────────────────── */
const HIGHLIGHT = '$highlight';
const NO_HEAT: string[] = [];
const HIGHLIGHT_DEF: LayerDef = {
  id: HIGHLIGHT, de: 'Ergebnis', en: 'Result', category: 'own', render: 'point', icon: 'ring', color: 'var(--accent)', cluster: true, label: true,
  sourceIds: [], refreshSec: 0, coverage: { de: '', en: '' }, quality: 'derived', description: { de: '', en: '' },
};

interface Drawn { def: LayerDef; key: string; spec: OverlaySpec; items: Map<string, GeoItem>; source: GeoItem[]; raster?: string; mover?: Mover; truncated: boolean }

function sameHit(a: MapHit | null, b: MapHit | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.kind === 'item') return b.kind === 'item' && a.item === b.item;
  return b.kind === 'cluster' && a.clusterId === b.clusterId && a.layerId === b.layerId;
}

const fc = (features: GeoJSON.Feature[] = []): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });
const plainText = (html: string) => html.replace(/<[^>]*>/g, '').replace(/&copy;/g, '©').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

export function createMapEngine(el: HTMLElement, opts: MapEngineOptions = {}): MapEngine {
  const primary = opts.primary ?? true;
  const selectOnClick = opts.selectOnClick ?? true;
  const offs: (() => void)[] = [];
  const listeners: { [K in keyof MapEngineEvents]: Set<(e: MapEngineEvents[K]) => void> } = { click: new Set(), contextmenu: new Set() };
  let destroyed = false;
  let styleReady = false;
  /* Ruhen (suspend): Solange `suspended` gilt, fasst die Engine die Karte nicht an und merkt sich, was nachzuholen ist. */
  let suspended = false;
  let restyleDue = false;
  let localDue = false;
  const stale = new Set<string>(); // Ebenen, deren Daten sich während des Ruhens geändert haben
  /** Ohne Fläche (ausgeblendeter Behälter) rechnet MapLibre mit 400 × 300 Pixeln: Ein solcher Ausschnitt wird weder gemeldet noch gespeichert. */
  const hasSize = () => el.clientWidth > 0 && el.clientHeight > 0;
  let ui: UiPalette = uiPalette();

  /* Einstellungen: Die Hauptkarte folgt den gespeicherten Werten und schreibt sie zurück. */
  const stored = getSetting('map.view');
  const cfg = {
    mode: (opts.view?.mode ?? getSetting('map.mode')) as MapMode,
    globe: opts.view?.globe ?? getSetting('map.globe'),
    buildings: opts.view?.buildings ?? getSetting('map.buildings3d'),
    labels: getSetting('map.labels'),
    graticule: getSetting('map.graticule'),
    lang: getSetting('general.language'),
    providers: getSetting('map.providers'),
  };
  if (!(cfg.mode in MODE_PROVIDERS)) cfg.mode = 'tactical';
  const start = {
    center: (opts.view?.center ?? [stored.lon, stored.lat]) as LngLat,
    zoom: opts.view?.zoom ?? stored.zoom, bearing: opts.view?.bearing ?? stored.bearing, pitch: opts.view?.pitch ?? stored.pitch,
  };

  const local: LocalSources = { land: EMPTY, borders: EMPTY, coast: EMPTY, countries: countryLabels(), cities: EMPTY, graticule: graticule() };
  let landDetail: LandData['detail'] | null = null;
  let remote: { providerId: string; url: string; style: any } | null = null;
  let remoteAbort: AbortController | null = null;
  const providerStates: Record<string, ProviderState> = {};
  const streak = new Map<string, number>(); // Fehler in Folge je Anbieter

  const disabledProviders = () => {
    const byId = useSources.getState().byId;
    return new Set(Object.keys(byId).filter((id) => basemapProvider(id) && !byId[id].enabled));
  };
  /** Anbieter mit TileJSON, die zuletzt nicht antworteten: bis zur nächsten erfolgreichen Probe nur noch dort im Stil, wo der Modus von ihnen abhängt */
  const unreachable = new Set<string>();
  const build = (): BuiltStyle => buildStyle({ ...cfg, local, remote, disabled: disabledProviders(), unreachable });
  let built = build();
  for (const p of built.providers) providerStates[p.id] = { status: 'loading' };

  const units = () => getSetting('map.units');
  const viewOf = (m: MlMap): ViewState => {
    const c = m.getCenter(), b = m.getBounds();
    return { center: [c.lng, c.lat], zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch(), bbox: viewBBox(b.getWest(), b.getSouth(), b.getEast(), b.getNorth()) };
  };
  const basemapState = (): BasemapState => {
    const a = basemapAvailability(built, providerStates, typeof navigator === 'undefined' || navigator.onLine !== false);
    const detail = providerStates[DETAIL_PROVIDER];
    const usesDetail = built.providers.some((p) => p.id === DETAIL_PROVIDER);
    let buildingsStatus: BasemapState['buildingsStatus'] = 'off';
    let buildingsNote: Bi | undefined;
    if (cfg.buildings) {
      if (!usesDetail && unreachable.has(DETAIL_PROVIDER)) {
        buildingsStatus = 'unavailable';
        buildingsNote = { de: 'Gebäudedaten sind nicht erreichbar (OpenFreeMap).', en: 'Building data cannot be reached (OpenFreeMap).' };
      } else if (!usesDetail) {
        buildingsStatus = 'unavailable';
        buildingsNote = { de: 'OpenFreeMap ist im Quellenmanager deaktiviert; ohne diese Quelle gibt es keine Gebäudedaten.', en: 'OpenFreeMap is disabled in the source manager; there is no building data without it.' };
      } else if (detail?.status === 'error') {
        buildingsStatus = 'unavailable';
        buildingsNote = { de: 'Gebäudedaten sind nicht erreichbar (OpenFreeMap).', en: 'Building data cannot be reached (OpenFreeMap).' };
      } else if ((map?.getZoom() ?? start.zoom) < BUILDINGS_MIN_ZOOM) {
        buildingsStatus = 'zoom';
        buildingsNote = { de: `Gebäude erscheinen ab Zoomstufe ${BUILDINGS_MIN_ZOOM}.`, en: `Buildings appear from zoom level ${BUILDINGS_MIN_ZOOM}.` };
      } else buildingsStatus = 'ok';
    }
    return { ...a, mode: cfg.mode, globe: cfg.globe, buildings: cfg.buildings, providers: { ...providerStates }, buildingsStatus, buildingsNote };
  };

  let map!: MlMap;
  el.style.backgroundColor = built.palette.bg;
  try {
    map = new MlMap({
      container: el, style: built.style, center: start.center, zoom: start.zoom, bearing: start.bearing, pitch: start.pitch,
      attributionControl: false, maxPitch: 75, minZoom: 0.6, renderWorldCopies: true, fadeDuration: 120, localIdeographFontFamily: 'sans-serif',
      canvasContextAttributes: { antialias: false, preserveDrawingBuffer: false },
    });
  } catch (e) {
    throw new MapEngineError({
      de: 'Die Karte konnte nicht gestartet werden: Die Grafikbeschleunigung (WebGL 2) steht nicht zur Verfügung.',
      en: 'The map could not be started: graphics acceleration (WebGL 2) is not available.',
    }, e);
  }

  const state = createStore<MapEngineState>(() => ({
    ready: false, error: null, basemap: basemapState(),
    view: { ...start, bbox: useMap.getState().bbox },
    scale: scaleBar(start.center[1], start.zoom, 120, units(), locale()),
    cursor: null, hover: null, draw: DRAW_IDLE, drawItems: [], highlight: null, pin: null, layers: {},
    heat: heatLayerIds(getCustom<unknown>(HEAT_KEY, NO_HEAT)), attribution: built.attribution, suspended: false,
  }));
  const gate = createRenderGate(map);
  const set = (p: Partial<MapEngineState>) => { if (!destroyed) state.setState(p); };
  const refreshBasemap = () => set({ basemap: basemapState() });

  /* ── Datenebenen ────────────────────────────────────────────────────── */
  const drawn = new Map<string, Drawn>();
  const wanted = new Map<string, LayerState>(); // letzter Zustand je Ebene, auch für den Neuaufbau nach einem Stilwechsel
  let highlightItems: GeoItem[] = [];
  const movers = new Map<string, Mover>();      // überdauern einen Stilwechsel, damit bewegte Objekte danach nicht springen

  const defOf = (id: string): LayerDef | undefined => (id === HIGHLIGHT ? HIGHLIGHT_DEF : registry.layers.get(id));
  const optionsFor = (id: string): OverlayOptions => ({
    clustering: getSetting('map.clustering'), heat: state.getState().heat.includes(id), opacity: getSetting('map.layerOpacity')[id] ?? 1,
    maxMarkers: getSetting('performance.maxMarkers'), bbox: state.getState().view.bbox, ui,
  });
  const geo = (id: string) => map.getSource(id) as GeoJSONSource | undefined;

  function removeDrawn(id: string) {
    const d = drawn.get(id);
    if (!d) return;
    drawn.delete(id);
    if (!styleReady) return;
    for (const l of d.spec.layers) if (map.getLayer(l.spec.id)) map.removeLayer(l.spec.id);
    for (const s of d.spec.sources) if (map.getSource(s.id)) map.removeSource(s.id);
  }
  function noteLayer(id: string, info: DrawnLayer | null) {
    const layers = { ...state.getState().layers };
    if (info) layers[id] = info; else delete layers[id];
    set({ layers });
  }

  function attach(def: LayerDef, key: string, spec: OverlaySpec): Drawn {
    for (const s of spec.sources) map.addSource(s.id, s.spec);
    for (const l of spec.layers) map.addLayer(l.spec, slotBefore(l.slot));
    const d: Drawn = { def, key, spec, items: new Map(), source: [], truncated: false };
    drawn.set(def.id, d);
    updateAttribution();
    return d;
  }

  /** Zeichnet eine Ebene nach ihrem Laufzeitzustand. Fehler bleiben auf diese Ebene beschränkt. */
  function syncLayer(id: string, force = false) {
    if (destroyed || !styleReady) return;
    if (suspended) { stale.add(id); return; }
    const st = wanted.get(id);
    const def = defOf(id);
    try {
      const show = !!st && !!def && def.render !== 'custom' && (def.render === 'raster' ? !!st.raster : st.items.length > 0);
      if (!show) {
        movers.delete(id);
        if (drawn.has(id)) { removeDrawn(id); updateAttribution(); }
        noteLayer(id, null);
        return;
      }
      const o = optionsFor(id);
      let d = drawn.get(id);
      if (def.render === 'raster') {
        const key = specKey(def, o, st.raster);
        const tiles = st.raster!.tiles.join('|');
        if (!d || d.key !== key || force) {
          removeDrawn(id);
          d = attach(def, key, buildSpec(def, o, st.raster));
          d.raster = tiles;
        }
        if (d.raster !== tiles) { (map.getSource(sourceId(id, 'r')) as RasterTileSource | undefined)?.setTiles(st.raster!.tiles); d.raster = tiles; }
        noteLayer(id, { drawn: 0, truncated: false });
        return;
      }
      // Nur Ebenen mit sich bewegenden Objekten (Flugzeuge, Schiffe) bekommen flüssige Übergänge, nicht jede ungruppierte
      const moving = movesOnMap(def, st.items, { heat: o.heat, hadMover: movers.has(id) });
      const mover = moving ? movers.get(id) ?? new Mover() : undefined;
      if (mover) movers.set(id, mover); else movers.delete(id);
      if (mover?.update(st.items, Date.now())) startMotion();
      const data = buildData(def, st.items, o, mover?.position);
      const use = { shapes: data.shapes.length > 0, est: moving || data.points.some((f) => f.properties!.est === true), fav: data.points.some((f) => f.properties!.fav === true) };
      const key = specKey(def, o, undefined, use);
      if (!d || d.key !== key || force) {
        removeDrawn(id);
        d = attach(def, key, buildSpec(def, o, undefined, use));
      }
      d.mover = mover;
      d.items = new Map(st.items.map((i) => [i.id, i]));
      d.source = st.items;
      d.truncated = data.truncated;
      void geo(sourceId(id, 'p'))?.setData(fc(data.points));
      if (use.shapes) void geo(sourceId(id, 's'))?.setData(fc(data.shapes));
      noteLayer(id, { drawn: data.drawn, truncated: data.truncated });
    } catch (e) {
      console.error(`Karte: Ebene ${id} nicht gezeichnet`, e);
      try { removeDrawn(id); } catch { /* Reste räumt der nächste Stilwechsel ab */ }
      noteLayer(id, { drawn: 0, truncated: false, error: e instanceof Error ? e.message : String(e) });
    }
  }
  const syncAll = (force = false) => { for (const id of new Set([...wanted.keys(), ...drawn.keys()])) syncLayer(id, force); syncSelection(); };

  function updateAttribution() {
    const extra: string[] = [];
    for (const [id, d] of drawn) {
      if (id === HIGHLIGHT) continue;
      const text = wanted.get(id)?.raster?.attribution ?? d.def.attribution;
      if (text) extra.push(plainText(text));
    }
    // Anbieter, die gerade nichts liefern, werden nicht genannt
    const base = [...LOCAL_ATTRIBUTION, ...built.providers.filter((p) => providerStates[p.id]?.status !== 'error').map((p) => basemapProvider(p.id)!.attribution)];
    const all = [...new Set([...base, ...extra])];
    const before = state.getState().attribution;
    if (all.length !== before.length || all.some((a, i) => a !== before[i])) set({ attribution: all });
  }

  /* ── Bewegung ───────────────────────────────────────────────────────── */
  let motionTimer: ReturnType<typeof setInterval> | undefined;
  function stopMotion() { clearInterval(motionTimer); motionTimer = undefined; }
  function startMotion() {
    if (motionTimer || destroyed || suspended) return;
    motionTimer = setInterval(() => {
      if (document.hidden || !styleReady) return;
      const now = Date.now();
      let active = false;
      let selectionMoved = false;
      const selected = new Set(useSelection.getState().items.map((s) => s.item?.id ?? s.id));
      for (const [id, d] of drawn) {
        if (!d.mover) continue;
        const moved = d.mover.frame(now);
        if (moved.length) {
          void geo(sourceId(id, 'p'))?.updateData({
            update: moved.map((m) => ({ id: m.id, newGeometry: { type: 'Point', coordinates: m.position }, addOrUpdateProperties: [{ key: 'est', value: m.estimated }] })),
          });
          if (!selectionMoved) selectionMoved = moved.some((m) => selected.has(m.id));
        }
        active ||= d.mover.active(now);
      }
      if (selectionMoved) syncSelection();
      if (!active) stopMotion();
    }, getSetting('performance.reducedRefresh') ? 500 : 100);
  }

  /* ── Auswahl, Zeiger, Markierung ────────────────────────────────────── */
  const positionOf = (item: GeoItem): LngLat => drawn.get(item.layerId)?.mover?.position(item.id) ?? [item.lon, item.lat];
  const findItem = (id: string): GeoItem | undefined => { for (const d of drawn.values()) { const i = d.items.get(id); if (i) return i; } return undefined; };

  function markFeatures(items: GeoItem[]): GeoJSON.Feature[] {
    return items.flatMap((i): GeoJSON.Feature[] => [
      { type: 'Feature', geometry: { type: 'Point', coordinates: positionOf(i) }, properties: {} },
      ...(i.geometry && i.geometry.type !== 'Point' ? [{ type: 'Feature' as const, geometry: i.geometry, properties: {} }] : []),
    ]);
  }
  function syncSelection() {
    if (!styleReady || suspended) return;
    const items = useSelection.getState().items.flatMap((s) => { const i = findItem(s.item?.id ?? s.id) ?? s.item; return i && Number.isFinite(i.lat) && Number.isFinite(i.lon) ? [i] : []; });
    void geo('sel')?.setData(fc(markFeatures(items)));
  }
  function syncHover() {
    if (!styleReady || suspended) return;
    const h = state.getState().hover;
    const at = h?.kind === 'item' ? markFeatures([h.item]) : [];
    void geo('hover')?.setData(fc(at));
  }
  function syncPin() {
    if (!styleReady || suspended) return;
    const p = state.getState().pin;
    void geo('pin')?.setData(fc(p ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: { label: p.label ?? '' } }] : []));
  }
  function syncDraw() {
    if (!styleReady || suspended) return;
    void geo('draw')?.setData(drawPreview(state.getState().draw, units(), locale(), cfg.lang === 'en'));
  }

  /** Quellen und Ebenen der Engine selbst; nach jedem Stilwechsel neu. */
  function addEngineLayers() {
    const src = (id: string) => { if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: fc() } satisfies SourceSpecification); };
    const add = (slot: Slot, spec: LayerSpecification) => { if (!map.getLayer(spec.id)) map.addLayer(spec, slotBefore(slot)); };
    ['draw', 'sel', 'hover', 'pin'].forEach(src);
    const kind = (k: string) => ['==', ['get', 'kind'], k] as any;
    add('slot-draw', { id: 'draw-fill', type: 'fill', source: 'draw', filter: kind('fill'), paint: { 'fill-color': ui.draw, 'fill-opacity': 0.12 } });
    add('slot-draw', { id: 'draw-line', type: 'line', source: 'draw', filter: kind('line'), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ui.draw, 'line-width': 2, 'line-dasharray': [2, 1.5] } });
    add('slot-draw', { id: 'draw-vertex', type: 'circle', source: 'draw', filter: kind('vertex'), paint: { 'circle-radius': 4, 'circle-color': ui.overlay, 'circle-stroke-color': ui.draw, 'circle-stroke-width': 2 } });
    add('slot-draw', {
      id: 'draw-label', type: 'symbol', source: 'draw', filter: kind('label'),
      layout: { 'text-field': ['get', 'text'], 'text-font': [FONT_MONO], 'text-size': ['case', ['get', 'main'], 12.5, 11], 'text-offset': ['case', ['get', 'main'], ['literal', [0, -1.3]], ['literal', [0, 0.9]]], 'text-allow-overlap': true, 'text-ignore-placement': true },
      paint: { 'text-color': ['case', ['get', 'main'], ui.text, ui.draw], 'text-halo-color': ui.overlay, 'text-halo-width': 2 },
    });
    add('slot-top', { id: 'pin-icon', type: 'symbol', source: 'pin',
      layout: { 'icon-image': iconId('pin'), 'icon-size': 1.2, 'icon-anchor': 'bottom', 'icon-offset': [0, 6], 'icon-allow-overlap': true, 'text-field': ['get', 'label'], 'text-font': [FONT_TEXT], 'text-size': 12, 'text-anchor': 'top', 'text-offset': [0, 0.3], 'text-optional': true },
      paint: { 'icon-color': ui.accent, 'icon-halo-color': ui.overlay, 'icon-halo-width': 1.5, 'text-color': ui.text, 'text-halo-color': ui.overlay, 'text-halo-width': 1.5 } });
    const point = ['==', ['geometry-type'], 'Point'] as any;
    add('slot-top', { id: 'hover-shape', type: 'line', source: 'hover', filter: ['!', point], paint: { 'line-color': ui.selection, 'line-width': 1.5, 'line-opacity': 0.7 } });
    add('slot-top', { id: 'hover-ring', type: 'circle', source: 'hover', filter: point, paint: { 'circle-radius': 12, 'circle-color': withAlpha(ui.selection, 0.08), 'circle-stroke-color': ui.selection, 'circle-stroke-width': 1, 'circle-stroke-opacity': 0.7 } });
    add('slot-top', { id: 'sel-shape', type: 'line', source: 'sel', filter: ['!', point], paint: { 'line-color': ui.selection, 'line-width': 2.5 } });
    // 08.2: weißer Ring für die Auswahl
    add('slot-top', { id: 'sel-ring', type: 'circle', source: 'sel', filter: point, paint: { 'circle-radius': 13, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': ui.selection, 'circle-stroke-width': 2 } });
  }

  function addIcons() {
    for (const name of ICON_NAMES) {
      if (map.hasImage(iconId(name))) continue;
      try { map.addImage(iconId(name), iconImage(name), { sdf: true, pixelRatio: ICON_PIXEL_RATIO }); } catch (e) { console.error(`Karte: Symbol ${name} nicht geladen`, e); }
    }
  }

  /* ── Grundkarte ─────────────────────────────────────────────────────── */
  /** Blendet die lokalen Umrisse und Namen aus, sobald der Anbieter des Modus genauere liefert, und wieder ein, wenn er ausfällt. */
  function applyAvailability() {
    if (!styleReady) return;
    const okFor = (id: string | null) => !!id && providerStates[id]?.status === 'ok';
    const refined = okFor(built.refines);
    try {
      for (const id of NE_GEOMETRY_LAYERS) if (map.getLayer(id)) map.setLayerZoomRange(id, 0, refined ? REFINE_ZOOM : 24);
      if (map.getLayer(LAND_COVER_LAYER)) map.setLayoutProperty(LAND_COVER_LAYER, 'visibility', refined ? 'visible' : 'none');
      const ownLabels = cfg.labels && !okFor(built.labelsFrom);
      for (const id of NE_LABEL_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', ownLabels ? 'visible' : 'none');
    } catch (e) { console.error('Karte: Grundkarte nicht angepasst', e); }
  }

  function setProvider(id: string, next: ProviderState) {
    const before = providerStates[id];
    if (before?.status === next.status && before.error === next.error) return;
    providerStates[id] = next;
    applyAvailability();
    updateAttribution();
    refreshBasemap();
  }
  const providerOfSource = (sid: string | undefined) => (sid ? built.providers.find((p) => p.sourceIds.includes(sid))?.id : undefined);

  function pushLocal() {
    if (!styleReady) return;
    if (suspended) { localDue = true; return; }
    const put = (id: string, data: GeoJSON.GeoJSON) => void geo(id)?.setData(data);
    put('ne-land', local.land); put('ne-borders', local.borders); put('ne-coast', local.coast); put('ne-countries', local.countries); put('ne-cities', local.cities);
  }
  let landWanted: LandData['detail'] = '50m';
  /** Umrisse 1:50 Mio. für die Übersicht, 1:10 Mio. ab Zoom 5,5 (zurück erst unter 4,5, damit es an der Grenze nicht flackert) */
  async function loadLocal(detail: LandData['detail']) {
    landWanted = detail;
    if (landDetail === detail) return;
    try {
      const land = await loadLand(detail);
      if (destroyed || landWanted !== detail || landDetail === detail) return;
      landDetail = detail;
      Object.assign(local, { land: land.land, borders: land.borders, coast: land.coast, countries: countryLabels(land.areaKm2) });
      pushLocal();
    } catch (e) {
      console.error('Karte: lokale Grundkarte nicht geladen', e);
      set({ error: { de: 'Die lokalen Kartendaten konnten nicht geladen werden.', en: 'The local map data could not be loaded.' } });
    }
  }

  /**
   * Eine fehlgeschlagene TileJSON lädt MapLibre nicht von selbst neu. Deshalb fragt die Engine sie in größeren Abständen erneut an
   * (nach 2 Minuten, dann alle 5 Minuten, sofort bei wiederkehrendem Netz) und baut den Stil erst nach einer Antwort wieder auf.
   */
  let probeTimer: ReturnType<typeof setTimeout> | undefined;
  let probes = 0;
  function scheduleProbe(delayMs = probes ? 300_000 : 120_000) {
    if (destroyed || suspended || probeTimer || !unreachable.size) return;
    probeTimer = setTimeout(() => { probeTimer = undefined; void probe(); }, delayMs);
  }
  async function probe() {
    if (destroyed || suspended || !unreachable.size) return;
    probes++;
    if (document.hidden || navigator.onLine === false) return scheduleProbe();
    let back = false;
    for (const id of [...unreachable]) {
      try {
        const res = await fetch(basemapProvider(id)!.tilejson!, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(10_000) });
        if (res.ok) { unreachable.delete(id); back = true; }
      } catch { /* weiter nicht erreichbar */ }
    }
    if (destroyed) return;
    if (back) restyle();
    scheduleProbe();
  }

  /** Stil eines Anbieters der Art `style` holen (basemap.de). Fehler führen zur lokalen Grundkarte mit Grund. */
  async function loadRemoteStyle(): Promise<void> {
    if (suspended) return; // wird beim Fortsetzen nachgeholt
    const p = built.primary ? basemapProvider(built.primary) : undefined;
    remoteAbort?.abort();
    if (!p || p.kind !== 'style' || !p.styleUrl || remote?.providerId === p.id) return;
    const ctl = (remoteAbort = new AbortController());
    const timer = setTimeout(() => ctl.abort(), 12_000);
    try {
      const res = await fetch(p.styleUrl, { signal: ctl.signal, credentials: 'omit' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const style = await res.json();
      if (destroyed || ctl.signal.aborted) return;
      remote = { providerId: p.id, url: p.styleUrl, style };
      restyle();
    } catch (e) {
      if (destroyed || (ctl.signal.aborted && remoteAbort !== ctl)) return;
      setProvider(p.id, { status: 'error', error: ctl.signal.aborted ? tr('Zeitüberschreitung', 'timed out') : e instanceof Error ? e.message : String(e) });
    } finally { clearTimeout(timer); }
  }

  function restyle() {
    if (destroyed) return;
    // Ein neuer Stil lädt Quellen nach: erst beim Fortsetzen
    if (suspended) { restyleDue = true; refreshBasemap(); return; }
    try { built = build(); } catch (e) {
      // Ein unbrauchbarer Stil des Anbieters darf die Karte nicht stören
      console.error('Karte: Stil nicht aufgebaut', e);
      const bad = remote?.providerId;
      remote = null;
      built = build();
      if (bad) providerStates[bad] = { status: 'error', error: e instanceof Error ? e.message : String(e) };
    }
    for (const id of Object.keys(providerStates)) if (!built.providers.some((p) => p.id === id) && !built.skipped.includes(id)) delete providerStates[id];
    for (const p of built.providers) if (providerStates[p.id]?.status !== 'ok') providerStates[p.id] = { status: 'loading' };
    streak.clear();
    styleReady = false;
    drawn.clear(); // Quellen und Ebenen verschwinden mit dem alten Stil
    el.style.backgroundColor = built.palette.bg;
    map.setStyle(built.style, { diff: false });
    refreshBasemap();
    void loadRemoteStyle();
  }

  const projection = () => (cfg.globe ? 'globe' : 'mercator');
  function applyProjection() {
    try { map.setProjection({ type: projection() }); } catch (e) { console.error('Karte: Projektion nicht gewechselt', e); }
  }

  function onStyleLoad() {
    if (destroyed) return;
    styleReady = true;
    try {
      // Der Globus wurde umgeschaltet, während dieser Stil noch lud (Moduswechsel und Globus kurz nacheinander, zum Beispiel applyView)
      if ((built.style.projection as { type?: unknown } | undefined)?.type !== projection()) applyProjection();
      addIcons();
      addEngineLayers();
      applyAvailability();
      syncAll(true);
      syncDraw(); syncPin(); syncHover();
      updateAttribution();
    } catch (e) { console.error('Karte: Stil nicht vollständig eingerichtet', e); }
    refreshBasemap();
  }

  /* ── Ansicht melden ─────────────────────────────────────────────────── */
  let viewTimer: ReturnType<typeof setTimeout> | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let lastView = 0;
  function reportView() {
    viewTimer = undefined;
    if (destroyed || !hasSize()) return;
    lastView = Date.now();
    const view = viewOf(map);
    const before = state.getState();
    const wasZoomed = before.basemap.buildings && (before.view.zoom < BUILDINGS_MIN_ZOOM) !== (view.zoom < BUILDINGS_MIN_ZOOM);
    set({ view, scale: scaleBar(view.center[1], view.zoom, 120, units(), locale()) });
    if (wasZoomed) refreshBasemap();
    if (primary) useMap.getState().setMap({ bbox: view.bbox, zoom: view.zoom, center: view.center });
  }
  const scheduleView = () => { if (!suspended) viewTimer ??= setTimeout(reportView, Math.max(0, lastView + 120 - Date.now())); };
  /** Mitte, Zoom, Drehung und Neigung hängen nicht von der Fläche ab: Ein fälliges Speichern gilt auch, wenn die Karte inzwischen ausgeblendet ist. */
  function saveView() {
    saveTimer = undefined;
    if (destroyed) return;
    const v = viewOf(map);
    const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
    setSetting('map.view', { lon: round(v.center[0], 5), lat: round(v.center[1], 5), zoom: round(v.zoom, 2), bearing: round(v.bearing, 1), pitch: round(v.pitch, 1) });
  }
  function onMoveEnd() {
    clearTimeout(viewTimer);
    reportView();
    // Ruhend oder ohne Fläche: Nachladen, Neuzeichnen und Speichern folgen beim Fortsetzen (resume → resize → moveend)
    if (suspended || !hasSize()) return;
    const z = map.getZoom();
    if (z >= 5.5) void loadLocal('10m'); else if (z < 4.5) void loadLocal('50m');
    // gekappte Ebenen bevorzugen den neuen Ausschnitt
    for (const [id, d] of drawn) if (d.truncated) syncLayer(id);
    if (!primary) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveView, 700);
  }

  /* ── Treffer ────────────────────────────────────────────────────────── */
  function hitsAt(point: { x: number; y: number }, tolerance = 5): MapHit[] {
    if (!styleReady) return [];
    const layers = [...drawn.values()].flatMap((d) => d.spec.hit).filter((id) => map.getLayer(id));
    if (!layers.length) return [];
    let features;
    try {
      features = map.queryRenderedFeatures([[point.x - tolerance, point.y - tolerance], [point.x + tolerance, point.y + tolerance]], { layers });
    } catch (e) { console.error('Karte: Trefferabfrage fehlgeschlagen', e); return []; }
    const out: MapHit[] = [];
    const seen = new Set<string>();
    for (const f of features) {
      const lid = layerOf(f.layer.id);
      const d = lid ? drawn.get(lid) : undefined;
      if (!lid || !d) continue;
      const def = lid === HIGHLIGHT ? undefined : d.def;
      const p = f.properties ?? {};
      if (p.cluster) {
        const key = `c:${lid}:${p.cluster_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const c = (f.geometry as GeoJSON.Point).coordinates;
        out.push({ kind: 'cluster', layerId: lid, def, clusterId: p.cluster_id, count: p.point_count, lngLat: [c[0], c[1]] });
        continue;
      }
      const item = d.items.get(p.id);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push({ kind: 'item', item, layerId: lid === HIGHLIGHT ? item.layerId : lid, def: def ?? registry.layers.get(item.layerId) });
    }
    // Punkte vor Flächen: Das kleinere Ziel ist gemeint
    return out.sort((a, b) => Number(a.kind === 'item' && !!a.item.geometry && a.item.geometry.type !== 'Point') - Number(b.kind === 'item' && !!b.item.geometry && b.item.geometry.type !== 'Point'));
  }
  const pointerEvent = (e: MapMouseEvent): MapPointerEvent => ({
    lngLat: [e.lngLat.lng, e.lngLat.lat], point: { x: e.point.x, y: e.point.y },
    client: { x: e.originalEvent.clientX, y: e.originalEvent.clientY }, hits: hitsAt(e.point), original: e.originalEvent,
  });
  const emit = <K extends keyof MapEngineEvents>(type: K, e: MapEngineEvents[K]) => {
    for (const fn of [...listeners[type]]) { try { fn(e); } catch (err) { console.error(`Karte: Ereignis ${type}`, err); } }
  };

  async function clusterItems(hit: Extract<MapHit, { kind: 'cluster' }>, limit = 200): Promise<GeoItem[]> {
    const d = drawn.get(hit.layerId);
    const leaves = (await geo(sourceId(hit.layerId, 'p'))?.getClusterLeaves(hit.clusterId, limit, 0)) ?? [];
    return leaves.flatMap((f) => { const i = d?.items.get(f.properties?.id); return i ? [i] : []; });
  }
  async function expandCluster(hit: Extract<MapHit, { kind: 'cluster' }>): Promise<void> {
    const zoom = await geo(sourceId(hit.layerId, 'p'))?.getClusterExpansionZoom(hit.clusterId);
    if (destroyed || zoom == null) return;
    move({ center: hit.lngLat, zoom: Math.min(zoom + 0.2, 18) });
  }

  /* ── Zeichnen ───────────────────────────────────────────────────────── */
  function dispatchDraw(a: DrawAction) {
    const before = state.getState().draw;
    const next = drawReduce(before, a);
    if (next === before) return;
    let drawItems = state.getState().drawItems;
    if (next.result !== before.result) {
      drawItems = [];
      if (next.result?.tool === 'radius') {
        const ring = next.result.geometry.type === 'Polygon' ? (next.result.geometry.coordinates[0] as LngLat[]) : [];
        const seen = new Set<string>();
        for (const [id, d] of drawn) if (id !== HIGHLIGHT) for (const i of itemsInRing(d.source, ring)) if (!seen.has(i.id)) { seen.add(i.id); drawItems.push(i); }
      }
    }
    set({ draw: next, drawItems });
    if (next.tool !== before.tool) {
      map.getCanvas().style.cursor = next.tool ? 'crosshair' : '';
      if (next.tool) { map.doubleClickZoom.disable(); set({ hover: null }); syncHover(); } else map.doubleClickZoom.enable();
    }
    syncDraw();
  }

  /* ── Bewegen ────────────────────────────────────────────────────────── */
  /** Eine ruhende Karte zeichnet nicht, also springt sie statt zu fahren */
  const animated = () => !suspended && getSetting('appearance.animations');
  function move(o: { center?: LngLat; zoom?: number; bearing?: number; pitch?: number }) {
    if (animated()) map.flyTo({ ...o, duration: 900, essential: true }); else map.jumpTo(o);
  }
  const engine: MapEngine = {
    map, state,
    setMode(mode) {
      if (!(mode in MODE_PROVIDERS) || mode === cfg.mode) return;
      cfg.mode = mode;
      if (primary) setSetting('map.mode', mode);
      restyle();
    },
    setGlobe(on) {
      if (on === cfg.globe) return;
      cfg.globe = on;
      if (primary) setSetting('map.globe', on);
      // Lädt gerade ein Stil, nimmt MapLibre die Projektion nicht an: Dann setzt sie onStyleLoad
      if (styleReady) applyProjection();
      refreshBasemap();
    },
    setBuildings(on) {
      if (on === cfg.buildings) return;
      cfg.buildings = on;
      if (primary) setSetting('map.buildings3d', on);
      restyle();
    },
    setProvider(mode, providerId) {
      if (!MODE_PROVIDERS[mode]?.includes(providerId) || cfg.providers[mode] === providerId) return;
      cfg.providers = { ...cfg.providers, [mode]: providerId };
      if (primary) setSetting('map.providers', cfg.providers);
      if (mode === cfg.mode) restyle();
    },
    setDraw: (tool, o) => dispatchDraw({ type: 'tool', tool, start: o?.start }),
    draw: (action) => dispatchDraw({ type: action }),
    setHeatmap(layerId, on) {
      const heat = state.getState().heat;
      if (heat.includes(layerId) === on) return;
      const next = on ? [...heat, layerId] : heat.filter((x) => x !== layerId);
      set({ heat: next });
      if (primary) setCustom(HEAT_KEY, next);
      syncLayer(layerId);
    },
    on(type, fn) { listeners[type].add(fn); return () => { listeners[type].delete(fn); }; },
    hitsAt, clusterItems, expandCluster,
    flyTo: ({ lon, lat, zoom, bearing, pitch }) => move({ center: [lon, lat], ...(zoom != null ? { zoom } : {}), ...(bearing != null ? { bearing } : {}), ...(pitch != null ? { pitch } : {}) }),
    fitBounds(bbox, padding = 60) {
      const [w, s, e, n] = bbox;
      if (![w, s, e, n].every(Number.isFinite)) return;
      map.fitBounds([[w, s], [e < w ? e + 360 : e, n]], { padding, maxZoom: 13, duration: animated() ? 900 : 0, essential: true });
    },
    zoomBy: (delta) => { if (animated()) map.easeTo({ zoom: map.getZoom() + delta, duration: 200 }); else map.jumpTo({ zoom: map.getZoom() + delta }); },
    resetNorth: () => { if (animated()) map.easeTo({ bearing: 0, pitch: 0, duration: 400 }); else map.jumpTo({ bearing: 0, pitch: 0 }); },
    home() { const v = DEFAULTS['map.view']; move({ center: [v.lon, v.lat], zoom: v.zoom, bearing: 0, pitch: 0 }); },
    showPin(pin) { set({ pin }); syncPin(); },
    highlight(items, title) {
      highlightItems = items.filter((i) => Number.isFinite(i.lat) && Number.isFinite(i.lon));
      if (highlightItems.length) wanted.set(HIGHLIGHT, { status: 'ok', items: highlightItems, total: highlightItems.length, visible: highlightItems.length, stale: false, historic: false });
      else wanted.delete(HIGHLIGHT);
      set({ highlight: highlightItems.length ? { title, count: highlightItems.length } : null });
      syncLayer(HIGHLIGHT);
    },
    currentView() {
      const v = viewOf(map);
      return { center: v.center, zoom: v.zoom, bearing: v.bearing, pitch: v.pitch, mode: cfg.mode, globe: cfg.globe, buildings: cfg.buildings, layers: [...getSetting('map.activeLayers')] };
    },
    applyView(view, o = {}) {
      if (view.mode) engine.setMode(view.mode);
      if (view.globe != null) engine.setGlobe(view.globe);
      if (view.buildings != null) engine.setBuildings(view.buildings);
      if (o.restoreLayers && view.layers) setSetting('map.activeLayers', view.layers.filter((id) => registry.layers.has(id)));
      move({ center: view.center, zoom: view.zoom, bearing: view.bearing, pitch: view.pitch });
    },
    exportPng,
    async savePng(name) {
      const blob = await exportPng({ attribution: true });
      return saveBytes(name ?? `karte-${stamp()}.png`, await blob.arrayBuffer());
    },
    exportGeoJson,
    saveGeoJson: (name, o) => saveText(name ?? `karte-${stamp()}.geojson`, exportGeoJson(o)),
    resize: () => map.resize(),
    suspend() {
      if (destroyed || suspended) return;
      // Eine laufende Kamerafahrt endet hier; der erreichte Ausschnitt wird noch gemeldet und gespeichert
      try { map.stop(); } catch (e) { console.error('Karte: Bewegung nicht angehalten', e); }
      if (saveTimer) { clearTimeout(saveTimer); saveView(); }
      clearTimeout(viewTimer); viewTimer = undefined;
      suspended = true;
      stopMotion();
      clearTimeout(probeTimer); probeTimer = undefined;
      remoteAbort?.abort(); remoteAbort = null;
      clearTimeout(watchdog);
      cancelAnimationFrame(pointerFrame); pointerFrame = 0; lastPointer = null;
      gate.close();
      if (primary) useMap.getState().setMap({ ready: false, cursor: null });
      set({ suspended: true, hover: null, cursor: null });
    },
    resume() {
      if (destroyed || !suspended) return;
      suspended = false;
      gate.open();
      set({ suspended: false });
      // Der Behälter kann inzwischen eine andere Größe haben; das meldet auch den Ausschnitt neu
      try { map.resize(); } catch (e) { console.error('Karte: Größe nicht angepasst', e); }
      if (restyleDue) {
        restyleDue = false; localDue = false; stale.clear();
        restyle(); // baut Ebenen, Zeichnung und Markierungen nach dem Laden des Stils neu auf
      } else {
        if (localDue) { localDue = false; pushLocal(); }
        const ids = [...stale];
        stale.clear();
        for (const id of ids) syncLayer(id);
        syncSelection(); syncDraw(); syncPin(); syncHover();
        if ([...drawn.values()].some((d) => d.mover)) startMotion();
        void loadRemoteStyle();
      }
      map.getCanvas().style.cursor = state.getState().draw.tool ? 'crosshair' : '';
      if (unreachable.size) scheduleProbe(1500);
      if (!state.getState().ready) armWatchdog();
      else if (primary) useMap.getState().setMap({ ready: true });
      map.triggerRepaint();
    },
    destroy() {
      if (destroyed) return;
      // Ein noch ausstehendes Speichern des Ausschnitts nicht verlieren
      if (saveTimer) { clearTimeout(saveTimer); try { saveView(); } catch (e) { console.error('Karte: Ausschnitt nicht gespeichert', e); } }
      destroyed = true;
      suspended = false;
      gate.open();
      offs.forEach((off) => off());
      stopMotion();
      clearTimeout(probeTimer);
      remoteAbort?.abort();
      clearTimeout(viewTimer); clearTimeout(saveTimer);
      cancelAnimationFrame(pointerFrame);
      for (const set of Object.values(listeners)) set.clear();
      drawn.clear(); wanted.clear(); movers.clear();
      if (primary) useMap.getState().setMap({ ready: false, cursor: null });
      state.setState({ ready: false, hover: null, cursor: null });
      try { map.remove(); } catch (e) { console.error('Karte: Abbau fehlgeschlagen', e); }
    },
  };

  /* ── Export ─────────────────────────────────────────────────────────── */
  const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

  function exportPng(o: { attribution?: boolean } = {}): Promise<Blob> {
    return new Promise((resolve, reject) => {
      if (destroyed) return reject(new Error(tr('Die Karte ist geschlossen.', 'The map is closed.')));
      if (suspended) return reject(new Error(tr('Die Karte ruht gerade und liefert kein Bild.', 'The map is suspended and does not render an image.')));
      const timer = setTimeout(() => reject(new Error(tr('Die Karte hat kein Bild geliefert.', 'The map did not render an image.'))), 8000);
      // Der Zeichenpuffer ist nur innerhalb des Zeichendurchlaufs gültig, deshalb direkt im Ereignis kopieren
      void map.once('render').then(() => {
        clearTimeout(timer);
        try {
          const src = map.getCanvas();
          const out = document.createElement('canvas');
          out.width = src.width; out.height = src.height;
          const ctx = out.getContext('2d');
          if (!ctx) throw new Error(tr('Zeichenfläche nicht verfügbar', 'Canvas not available'));
          ctx.fillStyle = built.palette.bg;
          ctx.fillRect(0, 0, out.width, out.height);
          ctx.drawImage(src, 0, 0);
          if (o.attribution ?? true) {
            const k = src.width / Math.max(1, src.clientWidth);
            const s = state.getState();
            const pad = 6 * k, h = 20 * k;
            ctx.font = `${11 * k}px Inter, 'Inter Variable', 'Segoe UI', sans-serif`;
            ctx.textBaseline = 'middle';
            let line = s.attribution.join(' · ');
            const max = out.width - s.scale.px * k - 6 * pad;
            while (line.length > 4 && ctx.measureText(line).width > max) line = `${line.slice(0, -2)}…`;
            ctx.fillStyle = withAlpha(ui.overlay, 0.78);
            ctx.fillRect(0, out.height - h, out.width, h);
            ctx.fillStyle = ui.text;
            ctx.textAlign = 'right';
            ctx.fillText(line, out.width - pad, out.height - h / 2);
            ctx.textAlign = 'left';
            ctx.fillRect(pad, out.height - h / 2 + 3 * k, s.scale.px * k, 1.5 * k);
            ctx.fillText(s.scale.label, pad + s.scale.px * k + pad, out.height - h / 2);
          }
          out.toBlob((b) => (b ? resolve(b) : reject(new Error(tr('PNG nicht erzeugt', 'PNG not created')))), 'image/png');
        } catch (e) { reject(e instanceof Error ? e : new Error(String(e))); }
      });
      map.triggerRepaint();
    });
  }

  function exportGeoJson(o: { layerIds?: string[]; onlyInView?: boolean; includeDrawing?: boolean } = {}): string {
    const [w, s, e, n] = state.getState().view.bbox;
    const inside = (i: GeoItem) => i.lat >= s && i.lat <= n && (e >= w ? i.lon >= w && i.lon <= e : i.lon >= w || i.lon <= e);
    const items: GeoItem[] = [];
    for (const [id, d] of drawn) {
      if (id === HIGHLIGHT ? !o.layerIds?.includes(id) : o.layerIds && !o.layerIds.includes(id)) continue;
      for (const i of d.source) if (!o.onlyInView || inside(i)) items.push(i);
    }
    const text = toGeoJson(items);
    const result = state.getState().draw.result;
    if (!o.includeDrawing || !result) return text;
    const data = JSON.parse(text) as GeoJSON.FeatureCollection;
    data.features.push({ type: 'Feature', geometry: result.geometry, properties: { kind: result.tool, lengthM: result.lengthM, areaM2: result.areaM2, radiusM: result.radiusM } });
    return JSON.stringify(data, null, 2);
  }

  /* ── Ereignisse der Karte ───────────────────────────────────────────── */
  let pointerFrame = 0;
  let lastPointer: MapMouseEvent | null = null;
  function onPointer() {
    pointerFrame = 0;
    const e = lastPointer;
    if (!e || destroyed) return;
    const at: LngLat = [e.lngLat.lng, e.lngLat.lat];
    const s = state.getState();
    if (primary) useMap.getState().setMap({ cursor: at });
    if (s.draw.tool) { set({ cursor: at }); dispatchDraw({ type: 'move', at }); return; }
    const hit = map.isMoving() ? null : hitsAt(e.point)[0] ?? null;
    if (sameHit(hit, s.hover)) return set({ cursor: at });
    set({ cursor: at, hover: hit });
    map.getCanvas().style.cursor = hit ? 'pointer' : '';
    syncHover();
  }
  map.on('mousemove', (e) => { if (suspended) return; lastPointer = e; pointerFrame ||= requestAnimationFrame(onPointer); });
  map.on('mouseout', () => {
    lastPointer = null;
    if (primary) useMap.getState().setMap({ cursor: null });
    if (state.getState().hover) { set({ hover: null }); syncHover(); }
    set({ cursor: null });
    if (state.getState().draw.tool) dispatchDraw({ type: 'move', at: null });
  });
  map.on('click', (e) => {
    const at: LngLat = [e.lngLat.lng, e.lngLat.lat];
    if (state.getState().draw.tool) return dispatchDraw({ type: 'click', at });
    const ev = pointerEvent(e);
    if (selectOnClick) {
      const top = ev.hits[0];
      const add = e.originalEvent.ctrlKey || e.originalEvent.metaKey || e.originalEvent.shiftKey;
      if (top?.kind === 'item') {
        useSelection.getState().select({ kind: 'geoitem', id: top.item.id, label: top.item.title, item: top.item }, add);
        bus.emit('map:select', { item: top.item });
      } else if (top?.kind === 'cluster') void expandCluster(top).catch((err) => console.error('Karte: Gruppe nicht geöffnet', err));
      else if (!add) useSelection.getState().select(null);
    }
    emit('click', ev);
  });
  map.on('dblclick', (e) => {
    if (!state.getState().draw.tool) return;
    e.preventDefault();
    dispatchDraw({ type: 'finish' });
  });
  map.on('contextmenu', (e) => {
    if (state.getState().draw.tool) { e.preventDefault(); return dispatchDraw({ type: 'finish' }); }
    emit('contextmenu', pointerEvent(e));
  });
  const onKey = (e: KeyboardEvent) => {
    if (!state.getState().draw.tool) return;
    const action = e.key === 'Escape' ? 'cancel' : e.key === 'Enter' ? 'finish' : e.key === 'Backspace' ? 'undo' : null;
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    dispatchDraw({ type: action });
  };
  map.getCanvasContainer().addEventListener('keydown', onKey);
  offs.push(() => map.getCanvasContainer().removeEventListener('keydown', onKey));

  map.on('move', scheduleView);
  map.on('moveend', onMoveEnd);
  map.on('style.load', onStyleLoad);
  // Symbole bei Bedarf nachliefern, zum Beispiel wenn während eines Stilwechsels noch Kacheln des alten Stils fertig werden
  map.setMissingStyleImageResolver((id) => {
    const name = id.startsWith('gi-') ? id.slice(3) : '';
    if (isIconName(name) && !map.hasImage(id)) { try { map.addImage(id, iconImage(name), { sdf: true, pixelRatio: ICON_PIXEL_RATIO }); } catch { /* Symbol bleibt leer */ } }
  });
  map.on('sourcedata', (e) => {
    const id = providerOfSource(e.sourceId);
    if (!id || (e.tile as { state?: string } | undefined)?.state !== 'loaded') return;
    streak.set(id, 0);
    setProvider(id, { status: 'ok' });
  });
  map.on('error', (e) => {
    const sid = (e as { sourceId?: string }).sourceId;
    const id = providerOfSource(sid);
    const message = e.error?.message ?? String(e.error ?? '');
    if (!id) {
      const lid = sid ? layerOf(sid) : null;
      if (lid && drawn.has(lid)) noteLayer(lid, { ...(state.getState().layers[lid] ?? { drawn: 0, truncated: false }), error: message });
      else console.error('Karte', e.error ?? e);
      return;
    }
    const n = (streak.get(id) ?? 0) + 1;
    streak.set(id, n);
    // Einzelne fehlende Kacheln sind normal; erst ohne jeden Erfolg oder nach einer Fehlerserie gilt der Anbieter als ausgefallen
    if (providerStates[id]?.status !== 'ok' || n >= 6) {
      const status = (e.error as { status?: number } | undefined)?.status;
      setProvider(id, { status: 'error', error: status ? `HTTP ${status}` : message.length > 90 ? `${message.slice(0, 88)}…` : message });
      if (basemapProvider(id)?.tilejson && basemapProvider(id)?.kind !== 'style') { unreachable.add(id); scheduleProbe(); }
    }
  });
  const canvas = map.getCanvas();
  const lost = (ev: Event) => { ev.preventDefault(); set({ error: { de: 'Der Grafikkontext der Karte ging verloren. Die Karte wird wiederhergestellt.', en: 'The map lost its graphics context. It is being restored.' } }); };
  const restored = () => set({ error: null });
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', restored);
  offs.push(() => { canvas.removeEventListener('webglcontextlost', lost); canvas.removeEventListener('webglcontextrestored', restored); });

  /* ── Anbindung an Kern und Bus ──────────────────────────────────────── */
  for (const id of getSetting('map.activeLayers')) { const st = getLayer(id); if (st.status !== 'off') wanted.set(id, st); }
  offs.push(subscribeLayers((now, before) => {
    for (const id of new Set([...Object.keys(now), ...Object.keys(before)])) {
      if (now[id] === before[id]) continue;
      if (now[id]) wanted.set(id, now[id]); else wanted.delete(id);
      syncLayer(id);
    }
    syncSelection();
  }));
  offs.push(useSelection.subscribe((s, p) => { if (s.items !== p.items) syncSelection(); }));
  offs.push(useSources.subscribe((s, p) => {
    const changed = Object.keys(s.byId).some((id) => basemapProvider(id) && s.byId[id]?.enabled !== p.byId[id]?.enabled);
    if (changed) restyle();
  }));
  offs.push(useSettings.subscribe((s, p) => {
    const v = s.values, o = p.values;
    if (v === o) return;
    if (v['map.clustering'] !== o['map.clustering'] || v['map.layerOpacity'] !== o['map.layerOpacity'] || v['performance.maxMarkers'] !== o['performance.maxMarkers']) syncAll();
    if (v['map.units'] !== o['map.units']) { reportView(); syncDraw(); }
    let style = false;
    if (v['general.language'] !== cfg.lang) { cfg.lang = v['general.language']; style = true; }
    if (v['map.labels'] !== cfg.labels) { cfg.labels = v['map.labels']; style = true; }
    if (v['map.graticule'] !== cfg.graticule) {
      cfg.graticule = v['map.graticule'];
      if (styleReady && map.getLayer(GRATICULE_LAYER)) map.setLayoutProperty(GRATICULE_LAYER, 'visibility', cfg.graticule ? 'visible' : 'none');
    }
    if (primary) {
      // Änderungen aus den Einstellungen oder einem anderen Fenster übernehmen
      if (v['map.mode'] !== cfg.mode && v['map.mode'] in MODE_PROVIDERS) { cfg.mode = v['map.mode']; style = true; }
      if (v['map.buildings3d'] !== cfg.buildings) { cfg.buildings = v['map.buildings3d']; style = true; }
      if (v['map.providers'] !== cfg.providers) { cfg.providers = v['map.providers']; style = true; }
      if (v['map.globe'] !== cfg.globe) engine.setGlobe(v['map.globe']);
      // Fehlt der Schlüssel (kein Standardwert, zurückgesetzt), gilt dasselbe wie eine leere Liste
      const heat = heatLayerIds((v as Record<string, unknown>)[HEAT_KEY]);
      if (heat !== state.getState().heat && heat.join('\n') !== state.getState().heat.join('\n')) { set({ heat }); syncAll(); }
    }
    if (style) restyle();
  }));
  offs.push(onPaletteChange(() => { ui = uiPalette(); restyle(); }));
  const onOnline = () => {
    refreshBasemap();
    if (navigator.onLine !== false && unreachable.size) { clearTimeout(probeTimer); probeTimer = undefined; scheduleProbe(1500); }
  };
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOnline);
  offs.push(() => { window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOnline); });

  void loadLocal(start.zoom >= 5.5 ? '10m' : '50m');
  void loadCities().then((cities) => { if (destroyed) return; local.cities = cities; pushLocal(); }).catch((e) => console.error('Karte: Ortsnamen nicht geladen', e));
  void loadRemoteStyle();

  // Lädt die Karte gar nicht (zum Beispiel wegen eines abgelehnten Stils), soll das sichtbar sein statt einer leeren Fläche
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  function armWatchdog() {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      if (!state.getState().ready) set({ error: { de: 'Die Karte lädt nicht. Einzelheiten stehen im Protokoll.', en: 'The map does not load. See the log for details.' } });
    }, 20_000);
  }
  armWatchdog();
  offs.push(() => clearTimeout(watchdog));

  void map.once('load').then(() => {
    if (destroyed) return;
    clearTimeout(watchdog);
    reportView();
    set({ ready: true });
    if (!primary) return;
    if (!suspended) useMap.getState().setMap({ ready: true }); // sonst meldet resume() die Karte bereit
    // Erst jetzt abonnieren: Aufträge, die vor dem Laden kamen, hält der Bus bis zu 30 s vor
    offs.push(
      bus.on('map:flyTo', ({ lon, lat, zoom, marker, label }) => {
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
        engine.flyTo({ lon, lat, zoom });
        if (marker) engine.showPin({ lon, lat, label });
      }),
      bus.on('map:fitBounds', ({ bbox, padding }) => engine.fitBounds(bbox, padding)),
      bus.on('map:highlight', ({ items, title }) => engine.highlight(items, title)),
    );
  });
  return engine;
}
