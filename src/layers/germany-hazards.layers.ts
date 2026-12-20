/** Warnungen und Messnetze in Deutschland (Anforderungen 07.5 und 07.7). */
import { sourceInterval } from '@/core/source';
import type { Bi, LayerDef } from '@/core/types';
import { loadAirQuality } from '@/sources/air.source';
import { loadCivilWarnings, loadFloodWarningsDe } from '@/sources/hazards.source';
import { loadOdl } from '@/sources/radiation.source';
import { loadPegel } from '@/sources/water.source';
import { dwdRadarRaster, loadDwdWarnings } from '@/sources/weather.source';

const GERMANY: Bi = { de: 'Deutschland', en: 'Germany' };
const base = { category: 'germany', color: 'var(--cat-germany)', quality: 'official' } as const;

export default [
  {
    ...base, id: 'dwd-warnings', de: 'DWD-Warnungen', en: 'DWD weather warnings', order: 10, render: 'area', icon: 'warning', sourceIds: ['dwd-warnings'],
    get refreshSec() { return sourceInterval('dwd-warnings', 300); }, persist: true, defaultOn: true,
    coverage: { de: 'Deutschland mit Küste und Binnenseen', en: 'Germany including coast and lakes' }, attribution: 'Quelle: Deutscher Wetterdienst',
    description: {
      de: 'Gültige amtliche Wetterwarnungen auf Landkreisebene, auch bereits angekündigte. Abruf alle fünf Minuten; Farben nach DWD.',
      en: 'Valid official weather warnings per district, including announced ones. Fetched every five minutes; colours as used by DWD.',
    },
    load: ({ signal }) => loadDwdWarnings(signal),
  },
  {
    ...base, id: 'flood-warnings-de', de: 'Hochwasserwarnungen', en: 'Flood warnings', order: 20, render: 'area', icon: 'wave', sourceIds: ['nina'],
    get refreshSec() { return sourceInterval('nina', 300); }, persist: true, coverage: GERMANY, attribution: 'Quelle: BBK / NINA, LHP',
    description: {
      de: 'Warnungen der Hochwasserzentralen der Länder über NINA, alle fünf Minuten. Meldungen ohne Schweregrad erscheinen als „erhöht".',
      en: 'Warnings from the state flood centres via NINA, every five minutes. Messages without a severity are shown as elevated.',
    },
    load: ({ signal }) => loadFloodWarningsDe(signal),
  },
  {
    ...base, id: 'civil-warnings', de: 'Bevölkerungswarnungen (NINA)', en: 'Civil protection warnings (NINA)', order: 30, render: 'area', icon: 'megaphone', sourceIds: ['nina'],
    get refreshSec() { return sourceInterval('nina', 300); }, persist: true, defaultOn: true, coverage: GERMANY, attribution: 'Quelle: BBK / NINA',
    description: {
      de: 'Gültige Meldungen aus MoWaS und KATWARN, alle fünf Minuten. Entwarnungen werden ausgeblendet. Ersetzt keine Warn-App.',
      en: 'Valid messages from MoWaS and KATWARN, every five minutes. All-clear messages are hidden. Not a replacement for a warning app.',
    },
    load: ({ signal }) => loadCivilWarnings(signal),
  },
  {
    ...base, id: 'water-levels', de: 'Wasserstände', en: 'Water levels', order: 40, render: 'point', icon: 'wave', sourceIds: ['pegelonline'],
    get refreshSec() { return sourceInterval('pegelonline', 900); },
    coverage: { de: 'Bundeswasserstraßen und Küste, nicht kleinere Flüsse', en: 'Federal waterways and coast, not smaller rivers' }, attribution: 'Quelle: WSV, www.pegelonline.wsv.de',
    description: {
      de: 'Ungeprüfte Rohdaten der Pegel, alle 15 Minuten. Für viele Stationen gibt es keine amtliche Einstufung in niedrig, normal oder hoch.',
      en: 'Unverified raw gauge data, every 15 minutes. Many stations have no official low, normal or high classification.',
    },
    load: ({ signal }) => loadPegel(signal),
  },
  {
    ...base, id: 'air-quality', de: 'Luftqualität', en: 'Air quality', order: 50, render: 'point', icon: 'dot', sourceIds: ['uba-air'],
    get refreshSec() { return sourceInterval('uba-air', 1800); }, coverage: GERMANY, attribution: 'Umweltbundesamt, Datenquelle: Zuständige Landesbehörden und UBA',
    description: {
      de: 'Luftqualitätsindex der Messstationen, stündlich, ein bis zwei Stunden verzögert. Vorläufige Werte; unvollständige Daten sind gekennzeichnet.',
      en: 'Air quality index of monitoring stations, hourly, one to two hours delayed. Preliminary values; incomplete data is marked.',
    },
    load: ({ signal }) => loadAirQuality(signal),
  },
  {
    ...base, id: 'radiation', de: 'Strahlungsmessung', en: 'Radiation levels', order: 60, render: 'point', icon: 'radiation', sourceIds: ['bfs-odl'],
    get refreshSec() { return sourceInterval('bfs-odl', 3600); }, coverage: GERMANY, attribution: 'Quelle: Bundesamt für Strahlenschutz (BfS)',
    description: {
      de: 'Gamma-Ortsdosisleistung an rund 1.700 Sonden, stündlich. Üblich sind 0,05 bis 0,2 µSv/h, Regen erhöht den Wert kurzzeitig. Die Hervorhebung ab 0,3 ist keine amtliche Warnschwelle.',
      en: 'Ambient gamma dose rate at about 1,700 probes, hourly. 0.05 to 0.2 µSv/h is usual, rain raises it briefly. Highlighting from 0.3 is not an official threshold.',
    },
    load: ({ signal }) => loadOdl(signal),
  },
  {
    ...base, id: 'dwd-radar', de: 'Niederschlagsradar (DWD)', en: 'Precipitation radar (DWD)', order: 70, render: 'raster', sourceIds: ['dwd-radar'],
    get refreshSec() { return sourceInterval('dwd-radar', 300); }, coverage: { de: 'Deutschland und Grenzgebiete', en: 'Germany and border areas' }, attribution: 'Quelle: Deutscher Wetterdienst',
    description: {
      de: 'Radarbild des Deutschen Wetterdienstes mit 1 km Auflösung, alle fünf Minuten neu.',
      en: 'Radar image of the German Weather Service at 1 km resolution, updated every five minutes.',
    },
    raster: dwdRadarRaster,
  },
] satisfies LayerDef[] as LayerDef[];
