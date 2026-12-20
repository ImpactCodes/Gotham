/**
 * Öffentliche Schnittstelle der Kartenlogik. Die Oberfläche (Paket U2) importiert ausschließlich von hier.
 * Vollständige Beschreibung mit Beispielen: `docs/handover/L-MAP.md`.
 *
 *   const engine = createMapEngine(el);            // wirft MapEngineError ohne WebGL
 *   const basemap = useEngine(engine, (s) => s.basemap);
 *   engine.setMode('satellite'); engine.setGlobe(true); engine.setDraw('distance');
 *   engine.on('contextmenu', (e) => openMenu({ clientX: e.client.x, clientY: e.client.y }, menuFor(e.hits, e.lngLat)));
 *   engine.setDraw('distance', { start: e.lngLat });   // Werkzeug an einem Ort beginnen (Kontextmenü „hier messen“)
 *   engine.suspend(); … engine.resume();              // unsichtbare Karte ruhen lassen, ohne Zeichnung und Ergebnisebene zu verlieren
 *   engine.destroy();
 *
 * Zähler je Ebene (sichtbar/gesamt) liefert die Laufzeit: `useLayer(id)` aus `@/core/layer-runtime`.
 * Zeiger, Ausschnitt und Zeitfenster stehen zusätzlich in `useMap` aus `@/core/store`.
 */
import { useStore } from 'zustand';
import type { MapEngine, MapEngineState } from './engine';

export { createMapEngine, MapEngineError } from './engine';
export type { BasemapState, DrawnLayer, MapEngine, MapEngineEvents, MapEngineOptions, MapEngineState, MapHit, MapPointerEvent, ViewState } from './engine';

/** Zustand der Engine in Komponenten lesen: `useEngine(engine, (s) => s.scale)` */
export const useEngine = <T>(engine: MapEngine, selector: (s: MapEngineState) => T): T => useStore(engine.state, selector);

export { MAP_MODES, MODE_PROVIDERS, DETAIL_PROVIDER, SLOTS, slotBefore, providerFor, BUILDINGS_MIN_ZOOM, LOCAL_ATTRIBUTION } from './style';
export type { BasemapAvailability, ProviderState, Slot } from './style';
export { BASEMAP_PROVIDERS, basemapProvider, type BasemapProvider } from '@/sources/basemaps.source';

export { DRAW_TOOLS, describeResult, isMeasureTool } from './draw';
export type { DrawResult, DrawState, DrawTool } from './draw';

export {
  bearing, circlePolygon, destination, distance, formatArea, formatCoord, formatDistance, geometryArea, parseCoordinates, pathLength, ringArea, scaleBar,
} from './geo';
export type { CoordFormat, LngLat, ScaleBar, Units } from './geo';

export { aircraftIcon, ICON_NAMES, ICONS, type ExtraIcon, type IconName } from './icons';
export { ESTIMATE_AFTER_MS, MAX_EXTRAPOLATE_MS } from './motion';
export { HEAT_KEY } from './overlays';

export { hasGeocoder, registerGeocoder, searchPlaces } from './geocode';
export type { GeocodeOptions, Geocoder, PlaceHit, PlaceSearch } from './geocode';

export {
  deleteImport, deleteLocation, deleteView, GEOJSON_MAX_BYTES, GEOJSON_MAX_FEATURES, importGeoJson, listImports, listLocations, listViews, locationIdOf, OWN_LAYERS,
  parseGeoJson, renameImport, saveDrawing, saveLocation, saveView, setImportVisible, setLocationFavorite,
} from './own';
export type { ImportedLayer, OwnKind, OwnLocation, OwnLocationInput, SavedView, ViewData } from './own';
