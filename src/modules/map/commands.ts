/** Befehle der Karte für die Palette: Modus, Projektion, Werkzeuge, Ausschnitte, Export, Import und je Ebene ein Schalter. */
import { Bookmark, Building2, ChartNoAxesColumn, Download, FileJson, FileUp, Globe, House, Image, Layers, Layers2, MapPinPlus, Radius, RotateCcw, Ruler, Search } from 'lucide-react';
import { tr } from '@/core/i18n';
import { register, registry } from '@/core/registry-store';
import { getSetting, setSetting } from '@/core/settings';
import { toast } from '@/core/store';
import type { CommandDef } from '@/core/types';
import { usePlayback } from '@/modules/timeline/logic';
import type { MapMode } from '@/core/settings';
import { getTimelineOpen, setTimelineOpen, useMapUi, withEngine } from './state';

const GROUP = { de: 'Karte', en: 'Map' };
const LAYER_GROUP = { de: 'Kartenebenen', en: 'Map layers' };
const MODE_NAMES: Record<MapMode, string> = { tactical: 'Tactical Dark', streets: 'Dark Streets', standard: 'Standard Map', satellite: 'Satellite', terrain: 'Terrain', topographic: 'Topographic' };
const MAP_MODES = Object.keys(MODE_NAMES) as MapMode[];
/** Erst beim Ausführen laden: Diese Datei gehört zum Start, die Karten-Engine nicht. */
const actions = () => import('./actions');

const commands: CommandDef[] = [
  ...MAP_MODES.map((mode): CommandDef => ({
    id: `map.mode.${mode}`, de: `Kartenmodus: ${MODE_NAMES[mode]}`, en: `Map mode: ${MODE_NAMES[mode]}`, icon: Layers2, group: GROUP, keywords: 'Grundkarte basemap Modus mode',
    run: () => withEngine((e) => e.setMode(mode)),
  })),
  {
    id: 'map.globe', de: '3D-Globus ein- oder ausschalten', en: 'Toggle 3D globe', icon: Globe, group: GROUP, keywords: '2D 3D Projektion projection',
    run: () => withEngine((e) => e.setGlobe(!e.state.getState().basemap.globe)),
  },
  {
    id: 'map.buildings', de: '3D-Gebäude ein- oder ausschalten', en: 'Toggle 3D buildings', icon: Building2, group: GROUP, keywords: 'Gebäude buildings',
    run: () => withEngine((e) => e.setBuildings(!e.state.getState().basemap.buildings)),
  },
  { id: 'map.home', de: 'Karte: Startansicht Deutschland', en: 'Map: home view Germany', icon: House, group: GROUP, keywords: 'Start home Mitteleuropa', run: () => withEngine((e) => e.home()) },
  { id: 'map.view.save', de: 'Kartenausschnitt speichern …', en: 'Save map view …', icon: Bookmark, group: GROUP, keywords: 'Ausschnitt Lesezeichen bookmark', run: () => withEngine(() => { useMapUi.setState({ panel: 'views' }); }) },
  { id: 'map.view.open', de: 'Gespeicherten Kartenausschnitt öffnen …', en: 'Open saved map view …', icon: Bookmark, group: GROUP, keywords: 'Ausschnitt Lesezeichen bookmark', run: () => withEngine(() => { useMapUi.setState({ panel: 'views' }); }) },
  { id: 'map.export.png', de: 'Karte als PNG exportieren', en: 'Export map as PNG', icon: Image, group: GROUP, keywords: 'Bild Screenshot image', run: () => withEngine(async (e) => (await actions()).exportPng(e)) },
  { id: 'map.export.geojson', de: 'Kartenobjekte als GeoJSON exportieren (Ausschnitt)', en: 'Export map objects as GeoJSON (view)', icon: FileJson, group: GROUP, keywords: 'Export Daten data', run: () => withEngine(async (e) => (await actions()).exportGeoJson(e, true)) },
  { id: 'map.export.geojson-all', de: 'Kartenobjekte als GeoJSON exportieren (alle)', en: 'Export map objects as GeoJSON (all)', icon: Download, group: GROUP, keywords: 'Export Daten data', run: () => withEngine(async (e) => (await actions()).exportGeoJson(e, false)) },
  { id: 'map.import.geojson', de: 'GeoJSON-Datei in die Karte importieren …', en: 'Import GeoJSON file into the map …', icon: FileUp, group: GROUP, keywords: 'Import Datei file', run: () => withEngine(async (e) => (await actions()).pickGeoJson(e)) },
  { id: 'map.measure.distance', de: 'Karte: Entfernung messen', en: 'Map: measure distance', icon: Ruler, group: GROUP, keywords: 'messen Strecke measure', run: () => withEngine((e) => e.setDraw('distance')) },
  { id: 'map.measure.radius', de: 'Karte: Umkreis auswählen', en: 'Map: select by radius', icon: Radius, group: GROUP, keywords: 'Radius Kreis circle', run: () => withEngine((e) => e.setDraw('radius')) },
  { id: 'map.marker', de: 'Karte: Markierung setzen', en: 'Map: place marker', icon: MapPinPlus, group: GROUP, keywords: 'Marker Notiz note', run: () => withEngine(async (e) => (await actions()).placeMarker(e)) },
  { id: 'map.search', de: 'Karte: Ort oder Koordinaten suchen', en: 'Map: find place or coordinates', icon: Search, group: GROUP, keywords: 'Ortssuche Adresse address', run: () => withEngine(() => { useMapUi.setState({ panel: 'search' }); }) },
  {
    id: 'map.timeline', de: 'Zeitleiste der Karte ein- oder ausblenden', en: 'Toggle map timeline', icon: ChartNoAxesColumn, group: GROUP, keywords: 'Zeit Wiedergabe playback',
    run: () => withEngine(() => { if (getTimelineOpen()) usePlayback.getState().pause(); setTimelineOpen(!getTimelineOpen()); }),
  },
  { id: 'map.live', de: 'Karte: zurück zum aktuellen Stand', en: 'Map: back to the current state', icon: RotateCcw, group: GROUP, keywords: 'Jetzt live now', run: () => usePlayback.getState().goLive() },
];
export default commands;

const known = new Set<string>();
/**
 * Je registrierter Ebene ein Schalter. Die Ebenen stehen erst nach dem Laden aller Definitionsdateien fest, deshalb folgt
 * die Anmeldung einen Schritt später; die Karte ruft die Funktion beim Einbau noch einmal auf.
 */
export function registerLayerCommands(): void {
  const fresh = [...registry.layers.values()].filter((def) => !known.has(def.id));
  if (!fresh.length) return;
  for (const def of fresh) known.add(def.id);
  register('commands', fresh.map((def): CommandDef => ({
    id: `map.layer.${def.id}`, de: `Ebene ein/aus: ${def.de}`, en: `Toggle layer: ${def.en}`, icon: Layers, group: LAYER_GROUP, keywords: `Ebene layer ${def.category} ${def.sourceIds.join(' ')}`,
    run: () => {
      const active = getSetting('map.activeLayers');
      const on = !active.includes(def.id);
      setSetting('map.activeLayers', on ? [...active, def.id] : active.filter((id) => id !== def.id));
      toast('info', on ? tr(`Ebene eingeschaltet: ${def.de}`, `Layer switched on: ${def.en}`) : tr(`Ebene ausgeschaltet: ${def.de}`, `Layer switched off: ${def.en}`));
    },
  })), 'src/modules/map/commands.ts (Ebenen)');
}
queueMicrotask(registerLayerCommands);
