/**
 * Kartenebenen aus EMODnet Human Activities (07.4 „Schiffsverkehrsdichte“ und „Hafenstatistiken“, dazu Offshore-Windparks,
 * Öl- und Gasanlagen und Schiffswracks), Paket SEA2. Öffentliche EU-Daten unter CC BY 4.0, keine Live-Positionen: Jede Ebene
 * nennt ihren Datenstand. Zum Herausnehmen diese Datei, `src/sources/emodnet.source.ts` und `logic/emodnet*.ts` löschen.
 */
import type { LayerDef } from '@/core/types';
import { EMODNET_ATTRIBUTION, densityRaster, platformLayer, portTrafficLayer, WRECK_LIMIT, windFarmLayer, wreckLayer } from '@/modules/maritime/logic/emodnet';
import { EMODNET_SOURCE } from '@/sources/emodnet.source';

const DAY = 86_400;
const EU_SEAS = { de: 'Europäische Meere (EU-Gewässer und Nachbargebiete)', en: 'European seas (EU waters and neighbouring areas)' };

const common = { category: 'maritime', sourceIds: [EMODNET_SOURCE] as string[], timeless: true, attribution: EMODNET_ATTRIBUTION } as const;

export default [
  {
    ...common, id: 'maritime-density-annual', de: 'Schiffsverkehrsdichte (Jahresmittel)', en: 'Ship traffic density (annual average)', order: 160,
    render: 'raster', icon: 'wave', color: 'var(--cat-maritime)', refreshSec: 0, quality: 'official', coverage: EU_SEAS,
    description: {
      de: 'Wie lange sich Schiffe mit AIS in jeder 1-km-Zelle aufhielten, in Stunden je km² und Monat, gemittelt über ein Jahr (EMODnet, aus gekauften AIS-Daten von CLS, ORBCOMM und vesseltracker.com). Gezeigt wird der jüngste Jahrgang ohne vom Anbieter genannte Datenlücken; Jahr und verfügbare Jahrgänge stehen in der Legende. Keine Live-Positionen.',
      en: 'How long AIS-equipped ships stayed in each 1 km cell, in hours per km² per month, averaged over a year (EMODnet, from purchased AIS data by CLS, ORBCOMM and vesseltracker.com). The newest vintage without data gaps named by the provider is shown; year and available vintages are in the legend. No live positions.',
    },
    raster: () => densityRaster(),
  },
  {
    ...common, id: 'maritime-port-traffic', de: 'Hafenstatistiken EU (Schiffsankünfte)', en: 'EU port statistics (vessel arrivals)', order: 170,
    render: 'point', icon: 'anchor', color: 'var(--series-3)', label: true, refreshSec: DAY, quality: 'official',
    coverage: { de: 'Haupthäfen der EU, Norwegens, Montenegros, der Türkei und des Vereinigten Königreichs', en: 'Main ports of the EU, Norway, Montenegro, Türkiye and the UK' },
    description: {
      de: 'Zahl der Schiffe, die einen Hafen im Jahr anliefen, mit Bruttoraumzahl, aus der Seeverkehrsstatistik von Eurostat (über EMODnet, Quartalsmeldungen je Jahr summiert). Bezugsjahr ist das jüngste vollständig gemeldete Jahr; ein jüngeres, erst teilweise gemeldetes Jahr steht dabei. Jahreszahlen, keine Tageswerte.',
      en: 'Number of ships calling at a port in a year, with gross tonnage, from Eurostat maritime transport statistics (via EMODnet, quarterly reports summed per year). The reference year is the newest fully reported year; a newer, partly reported year is shown alongside. Annual figures, not daily values.',
    },
    load: (ctx) => portTrafficLayer(ctx),
  },
  {
    ...common, id: 'maritime-windfarms', de: 'Offshore-Windparks', en: 'Offshore wind farms', order: 180,
    render: 'area', icon: 'wind', color: 'var(--series-3)', label: true, refreshSec: DAY, quality: 'official', coverage: EU_SEAS,
    description: {
      de: 'Flächen der Offshore-Windparks mit Status (in Betrieb, im Bau, genehmigt, geplant, rückgebaut), Leistung, Zahl der Anlagen und Startjahr (EMODnet, jährlich aktualisiert; das Jahr der letzten Änderung steht je Park dabei).',
      en: 'Offshore wind farm areas with status (operational, under construction, approved, planned, dismantled), capacity, number of turbines and start year (EMODnet, updated yearly; each farm shows the year of its last update).',
    },
    load: (ctx) => windFarmLayer(ctx),
  },
  {
    ...common, id: 'maritime-oil-gas', de: 'Offshore-Öl- und Gasanlagen', en: 'Offshore oil and gas installations', order: 190,
    render: 'point', icon: 'flame', color: 'var(--series-6)', label: true, refreshSec: DAY, quality: 'official', coverage: EU_SEAS,
    description: {
      de: 'Plattformen und Unterwasseranlagen der Öl- und Gasförderung mit Status, Betreiber, Förderprodukt und Wassertiefe (EMODnet, Quellen u. a. OSPAR, nationale Behörden und für einige Länder MarineTraffic; jährlich aktualisiert). Dieselbe Anlage kann aus zwei Quellen doppelt erscheinen.',
      en: 'Oil and gas platforms and subsea installations with status, operator, product and water depth (EMODnet, sources include OSPAR, national authorities and for some countries MarineTraffic; updated yearly). The same installation may appear twice from two sources.',
    },
    load: (ctx) => platformLayer(ctx),
  },
  {
    ...common, id: 'maritime-wrecks', de: 'Schiffswracks', en: 'Shipwrecks', order: 200,
    render: 'point', icon: 'cross', color: 'var(--critical)', label: false, refreshSec: DAY, bboxDependent: true, minZoom: 8, quality: 'official',
    coverage: { de: 'Weltweit, Daten des UK Hydrographic Office', en: 'Worldwide, UK Hydrographic Office data' },
    attribution: `${EMODNET_ATTRIBUTION}; UK Hydrographic Office (Open Government Licence v3.0)`,
    description: {
      de: `Wracks und Wrackreste aus Seekarten des UK Hydrographic Office (über EMODnet, vierteljährlich aktualisiert) mit Kategorie, Tiefe, Typ und, wo bekannt, Name und Datum des Untergangs. „Nicht mehr nachgewiesen“ heißt: bei Vermessungen nicht gefunden. Ab Zoomstufe 8, höchstens ${WRECK_LIMIT.toLocaleString('de-DE')} je Ausschnitt. Nicht zur Navigation.`,
      en: `Wrecks and remains from UK Hydrographic Office charts (via EMODnet, updated quarterly) with category, depth, type and, where known, name and date of sinking. "Dead" means not found in surveys. From zoom level 8, at most ${WRECK_LIMIT.toLocaleString('en-GB')} per view. Not for navigation.`,
    },
    load: (ctx) => wreckLayer(ctx),
  },
] satisfies LayerDef[] as LayerDef[];
