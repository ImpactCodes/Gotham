/** Kartenebenen Natur und Umwelt (Anforderung 07.5). */
import { sourceInterval } from '@/core/source';
import type { Bi, LayerDef } from '@/core/types';
import { isActiveCyclone, loadCyclones, loadEonet, loadFires, loadGdacs } from '@/sources/hazards.source';
import { loadGvp, loadTsunami, loadUsgs } from '@/sources/seismic.source';
import { loadOpenMeteo, rainViewerRaster, snowCoverRaster } from '@/sources/weather.source';

const WORLD: Bi = { de: 'Weltweit', en: 'Worldwide' };
const base = { category: 'nature', color: 'var(--cat-nature)' } as const;
const meteo = {
  ...base, render: 'point', cluster: false, label: true, sourceIds: ['open-meteo'] as string[], bboxDependent: true, coverage: WORLD, quality: 'derived',
  attribution: 'Weather data by Open-Meteo.com',
} as const;
const modelNote = (de: string, en: string): Bi => ({
  de: `${de} Modellwerte an bis zu 48 Rasterpunkten im Ausschnitt, alle 30 Minuten neu; keine Stationsmessung.`,
  en: `${en} Model values at up to 48 grid points in view, updated every 30 minutes; not a station reading.`,
});

export default [
  {
    ...base, id: 'earthquakes', de: 'Erdbeben', en: 'Earthquakes', order: 10, render: 'point', icon: 'quake', sourceIds: ['usgs'],
    get refreshSec() { return sourceInterval('usgs', 120); }, timeFiltered: true, persist: true, defaultOn: true, coverage: WORLD, quality: 'official', attribution: 'USGS',
    description: {
      de: 'Erdbeben der letzten 24 Stunden vom US-Erdbebendienst, alle zwei Minuten neu. Kleine Beben sind vor allem in den USA erfasst; erste Angaben sind automatisch und werden korrigiert.',
      en: 'Earthquakes of the past 24 hours from the US Geological Survey, updated every two minutes. Small quakes are mainly covered in the US; first values are automatic and get revised.',
    },
    load: ({ signal }) => loadUsgs(signal),
  },
  {
    ...base, id: 'volcanoes', de: 'Vulkane', en: 'Volcanoes', order: 20, render: 'point', icon: 'volcano', label: true, sourceIds: ['gvp'],
    get refreshSec() { return sourceInterval('gvp', 21_600); }, persist: true, coverage: WORLD, quality: 'research', attribution: 'Global Volcanism Program, Smithsonian Institution',
    description: {
      de: 'Vulkane mit neuer oder anhaltender Aktivität laut Wochenbericht. Erscheint wöchentlich, vorläufig und nicht vollständig; keine Echtzeitwarnung.',
      en: 'Volcanoes with new or ongoing activity from the weekly report. Published weekly, preliminary and not complete; not a real-time warning.',
    },
    load: ({ signal }) => loadGvp(signal),
  },
  {
    ...base, id: 'wildfires', de: 'Waldbrände', en: 'Wildfires', order: 30, render: 'point', icon: 'flame', sourceIds: ['firms', 'gdacs'],
    get refreshSec() { return sourceInterval('firms', 3600); }, persist: true,
    coverage: { de: 'Wärmepunkte: Europa, große Brände: weltweit', en: 'Hotspots: Europe, large fires: worldwide' }, quality: 'research', attribution: 'NASA FIRMS, GDACS',
    description: {
      de: 'Satelliten-Wärmepunkte der letzten 24 Stunden (NOAA-20, MODIS), etwa drei Stunden verzögert. Auch Industrieanlagen erscheinen als Wärmepunkt. Dazu große Waldbrände von GDACS.',
      en: 'Satellite hotspots of the past 24 hours (NOAA-20, MODIS), about three hours delayed. Industrial sites also show up as hotspots. Plus large forest fires from GDACS.',
    },
    load: async ({ signal }) => (await Promise.all([loadFires(signal), loadGdacs(['WF'], 'wildfires', signal)])).flat(),
  },
  {
    ...base, id: 'floods', de: 'Überschwemmungen', en: 'Floods', order: 40, render: 'point', icon: 'wave', label: true, sourceIds: ['gdacs'],
    get refreshSec() { return sourceInterval('gdacs', 900); }, persist: true, coverage: WORLD, quality: 'official', attribution: 'GDACS (EC JRC / UN OCHA)',
    description: {
      de: 'Größere Überschwemmungen laut GDACS, als Mittelpunkt des betroffenen Gebiets. Örtliche Ereignisse fehlen; für Deutschland siehe Hochwasserwarnungen.',
      en: 'Major floods reported by GDACS, shown at the centre of the affected area. Local events are missing; for Germany see flood warnings.',
    },
    load: ({ signal }) => loadGdacs(['FL'], 'floods', signal),
  },
  {
    ...base, id: 'disasters', de: 'Katastrophenlage', en: 'Disaster alerts', order: 50, render: 'point', icon: 'warning', label: true, sourceIds: ['gdacs'],
    get refreshSec() { return sourceInterval('gdacs', 900); }, persist: true, coverage: WORLD, quality: 'official', attribution: 'GDACS (EC JRC / UN OCHA)',
    description: {
      de: 'Dürren, Vulkanausbrüche und Tsunamis sowie Erdbeben der Stufen Orange und Rot laut GDACS. Fluten, Brände und Wirbelstürme haben eigene Ebenen.',
      en: 'Droughts, volcanic eruptions and tsunamis plus orange and red earthquakes from GDACS. Floods, fires and cyclones have their own layers.',
    },
    load: async ({ signal }) => (await loadGdacs(['DR', 'VO', 'TS', 'EQ'], 'disasters', signal)).filter((i) => i.category !== 'EQ' || (i.severity ?? 0) >= 3),
  },
  {
    ...base, id: 'natural-events', de: 'Naturereignisse (NASA)', en: 'Natural events (NASA)', order: 60, render: 'point', icon: 'diamond', sourceIds: ['eonet'],
    get refreshSec() { return sourceInterval('eonet', 1800); }, persist: true, coverage: { de: 'Weltweit, Brände vor allem USA', en: 'Worldwide, fires mainly US' }, quality: 'research', attribution: 'NASA EONET',
    description: {
      de: 'Offene Ereignisse der letzten 60 Tage: Brände, Stürme, Vulkane, Eisberge. Position der jüngsten Meldung. Kann Ereignisse anderer Ebenen wiederholen.',
      en: 'Open events of the past 60 days: fires, storms, volcanoes, icebergs. Position of the latest report. May repeat events from other layers.',
    },
    load: async ({ signal }) => (await loadEonet(signal)).filter((i) => !isActiveCyclone(i)),
  },
  {
    ...base, id: 'tropical-cyclones', de: 'Tropische Wirbelstürme', en: 'Tropical cyclones', order: 70, render: 'point', icon: 'wind', label: true, sourceIds: ['nhc', 'gdacs', 'eonet'],
    get refreshSec() { return sourceInterval('nhc', 1800); }, persist: true, coverage: WORLD, quality: 'official', attribution: 'NOAA NHC, GDACS, NASA EONET',
    description: {
      de: 'Aktive Wirbelstürme: Atlantik und Ostpazifik vom NHC, übrige Meere von GDACS und NASA EONET. Zeigt die letzte gemeldete Position (bis zu drei Tage alt), keine Zugbahn.',
      en: 'Active cyclones: Atlantic and eastern Pacific from the NHC, other basins from GDACS and NASA EONET. Shows the last reported position (up to three days old), no track.',
    },
    load: ({ signal }) => loadCyclones(signal),
  },
  {
    ...base, id: 'tsunami-warnings', de: 'Tsunamimeldungen', en: 'Tsunami messages', order: 80, render: 'point', icon: 'wave', label: true, sourceIds: ['noaa-tsunami'],
    get refreshSec() { return sourceInterval('noaa-tsunami', 300); }, persist: true,
    coverage: { de: 'Pazifik und Nordamerika, nicht Nordsee, Ostsee oder Mittelmeer', en: 'Pacific and North America, not the North Sea, Baltic or Mediterranean' },
    quality: 'official', attribution: 'NOAA/NWS Tsunami Warning Centers',
    description: {
      de: 'Jeweils letzte Meldung der beiden US-Warnzentralen. „Information" bedeutet, dass hier keine Tsunamiwarnung ausgelöst wurde. Das Alter der Meldung beachten.',
      en: 'Latest message of each of the two US warning centres. "Information" means it is not a tsunami warning for that area. Mind the age of the message.',
    },
    load: ({ signal }) => loadTsunami(signal),
  },
  {
    ...base, id: 'precipitation-radar', de: 'Niederschlagsradar (Welt)', en: 'Precipitation radar (world)', order: 90, render: 'raster', sourceIds: ['rainviewer'],
    get refreshSec() { return sourceInterval('rainviewer', 600); }, coverage: { de: 'Weltweit, wo Radare stehen', en: 'Worldwide where radars exist' }, quality: 'derived', attribution: 'Weather data by RainViewer',
    description: {
      de: 'Jüngstes Radarbild, alle zehn Minuten neu. Auflösung bis Zoomstufe 7, darüber vergrößert. Rückblick höchstens zwei Stunden, keine Vorhersage.',
      en: 'Latest radar frame, updated every ten minutes. Resolution up to zoom 7, enlarged beyond. Looks back two hours at most, no forecast.',
    },
    raster: rainViewerRaster,
  },
  {
    ...meteo, id: 'temperature', de: 'Temperatur', en: 'Temperature', order: 100, icon: 'dot', get refreshSec() { return sourceInterval('open-meteo', 1800); },
    description: modelNote('Lufttemperatur in 2 m Höhe.', 'Air temperature at 2 m.'), load: ({ bbox, signal }) => loadOpenMeteo('temperature', bbox, signal),
  },
  {
    ...meteo, id: 'wind', de: 'Windgeschwindigkeit', en: 'Wind speed', order: 110, icon: 'wind', get refreshSec() { return sourceInterval('open-meteo', 1800); },
    description: modelNote('Wind und Böen in 10 m Höhe.', 'Wind and gusts at 10 m.'), load: ({ bbox, signal }) => loadOpenMeteo('wind', bbox, signal),
  },
  {
    ...meteo, id: 'snowfall', de: 'Schneefall', en: 'Snowfall', order: 120, icon: 'dot', get refreshSec() { return sourceInterval('open-meteo', 1800); },
    description: modelNote('Aktueller Schneefall; Punkte ohne Schneefall werden nicht gezeigt.', 'Current snowfall; points without snowfall are hidden.'),
    load: ({ bbox, signal }) => loadOpenMeteo('snowfall', bbox, signal),
  },
  {
    ...base, id: 'snow-cover', de: 'Schneebedeckung', en: 'Snow cover', order: 130, render: 'raster', sourceIds: ['gibs'],
    get refreshSec() { return sourceInterval('gibs', 21_600); }, coverage: WORLD, quality: 'research', attribution: 'NASA EOSDIS GIBS / Worldview',
    description: {
      de: 'Schneebedeckung des Vortags aus Satellitenbildern (VIIRS, NOAA-20), täglich neu. Unter Wolken und in der Polarnacht fehlen Daten; keine Schneehöhe.',
      en: 'Snow cover of the previous day from satellite images (VIIRS, NOAA-20), updated daily. No data under clouds or in polar night; not snow depth.',
    },
    raster: snowCoverRaster,
  },
] satisfies LayerDef[] as LayerDef[];
