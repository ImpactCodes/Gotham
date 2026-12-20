/** Befehle des Schiffsradars für die Palette. Die Funktionen werden erst beim Ausführen geladen. */
import { Anchor, AppWindow, Layers, MapPinned, Search, Ship, SlidersHorizontal, Waves } from 'lucide-react';
import { bus } from '@/core/bus';
import { openView, useMap } from '@/core/store';
import type { CommandDef } from '@/core/types';
import { bboxTarget, EMBED_REGIONS } from './logic';

const group = { de: 'Schiffsradar', en: 'Vessel radar' };
const MODES: [id: 'auto' | 'embed' | 'native', de: string, en: string][] = [
  ['auto', 'automatisch (nativ; ohne Abdeckung VesselFinder im eigenen Fenster)', 'automatic (native; without coverage VesselFinder in a separate window)'],
  ['embed', 'eingebettete VesselFinder-Karte (ausdrückliche Wahl)', 'embedded VesselFinder map (explicit choice)'],
  ['native', 'native Symbole (Daten nur für finnische Gewässer)', 'native symbols (data for Finnish waters only)'],
];

export default [
  {
    id: 'maritime.open', de: 'Schiffsradar öffnen (MARITIME)', en: 'Open vessel radar (MARITIME)', icon: Ship, group, shortcut: 'view.maritime', keywords: 'schiffe schifffahrt ais vessel ships hafen radar',
    run: () => openView('maritime'),
  },
  {
    id: 'maritime.search', de: 'Schiffsradar: Schiff suchen', en: 'Vessel radar: search vessel', icon: Search, group, keywords: 'name mmsi imo rufzeichen zielhafen call sign destination',
    run: async () => (await import('./state')).focusSeaSearch(),
  },
  {
    id: 'maritime.vf.view', de: 'Schiffsradar: Live-Schiffe bei VesselFinder öffnen (Kartenausschnitt)', en: 'Vessel radar: open live ships at VesselFinder (map view)', icon: AppWindow, group,
    keywords: 'vesselfinder live schiffe fenster ausschnitt live ships window',
    run: async () => (await import('./state')).openLive(bboxTarget(useMap.getState().bbox)),
  },
  ...EMBED_REGIONS.map((r): CommandDef => ({
    id: `maritime.vf.${r.id}`, de: `Schiffsradar: VesselFinder öffnen – ${r.de}`, en: `Vessel radar: open VesselFinder – ${r.en}`, icon: AppWindow, group,
    keywords: 'vesselfinder live schiffe fenster revier live ships window area',
    run: async () => (await import('./state')).openLive(r.id, r.de),
  })),
  ...MODES.map(([id, de, en]): CommandDef => ({
    id: `maritime.mode.${id}`, de: `Schiffsradar: Betriebsart ${de}`, en: `Vessel radar: mode ${en}`, icon: SlidersHorizontal, group, keywords: 'betriebsart einbettung vesselfinder nativ digitraffic mode embed',
    run: async () => { openView('maritime'); (await import('./state')).chooseMode(id); },
  })),
  ...EMBED_REGIONS.map((r): CommandDef => ({
    id: `maritime.region.${r.id}`, de: `Schiffsradar: Revier ${r.de}`, en: `Vessel radar: area ${r.en}`, icon: MapPinned, group, keywords: 'revier region gewässer hafen förde bucht area waters',
    run: async () => { openView('maritime'); (await import('./state')).goToRegion(r.id); },
  })),
  {
    id: 'maritime.region.native', de: 'Schiffsradar: Finnische Gewässer (native Symbole)', en: 'Vessel radar: Finnish waters (native symbols)', icon: MapPinned, group, keywords: 'helsinki finnland digitraffic nativ finland',
    run: async () => { openView('maritime'); (await import('./state')).goToNative(); },
  },
  {
    id: 'maritime.ports', de: 'Schiffsradar: Hafenübersicht', en: 'Vessel radar: ports', icon: Anchor, group, keywords: 'häfen hafen portwatch locode ports',
    run: async () => { openView('maritime'); (await import('./state')).useSeaUi.setState({ tab: 'ports' }); },
  },
  {
    id: 'maritime.weather', de: 'Schiffsradar: Seewetter (Seegang)', en: 'Vessel radar: sea state', icon: Waves, group, keywords: 'seegang wellen wetter wave weather marine',
    run: async () => { openView('maritime'); (await import('./state')).useSeaUi.setState({ tab: 'weather' }); },
  },
  {
    id: 'maritime.layers', de: 'Schiffsradar: Ebenen und Legenden (EMODnet)', en: 'Vessel radar: layers and legends (EMODnet)', icon: Layers, group,
    keywords: 'emodnet dichte verkehrsdichte windpark windparks öl gas plattform wracks hafenstatistik density wind farms wrecks legende',
    run: async () => { openView('maritime'); (await import('./state')).useSeaUi.setState({ tab: 'layers' }); },
  },
  {
    id: 'maritime.ports.panel', de: 'Panel „Häfen“ im Dashboard zeigen', en: 'Show the “Ports” panel in the dashboard', icon: Anchor, group, keywords: 'häfen panel dashboard',
    run: () => { openView('global'); bus.emit('panel:focus', { panelId: 'ports' }); },
  },
] satisfies CommandDef[];
