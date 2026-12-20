/**
 * EMODnet Human Activities: öffentliche Daten der EU zu menschlicher Nutzung der Meere (Lizenz CC BY 4.0), Paket SEA2.
 * WFS (GeoJSON) für Windparks, Öl- und Gasanlagen, Wracks und Hafenstatistik; WMS für die Schiffsverkehrsdichte, deren Kacheln
 * die Karte selbst lädt. Geprüft am 18.12.2026 (GetCapabilities, DescribeFeatureType, echte Abfragen), Proben
 * `docs/research/samples/emodnet_*`. Alles zu EMODnet steht in dieser Datei, `src/layers/emodnet.layers.ts` und
 * `src/modules/maritime/logic/emodnet*.ts`; zum Herausnehmen genügt es, diese Dateien und den CSP-Eintrag zu löschen.
 */
import { tr } from '@/core/i18n';
import { fetchSource, type SourceResult } from '@/core/source';
import type { BBox, SourceDef } from '@/core/types';
import {
  DENSITY_LAYER, readDensityCapabilities, readFeatures, readLegend, type DensityInfo, type FeaturePage, type LegendStop,
} from '@/modules/maritime/logic/emodnet-parse';
import { assertPng } from './nature-util';

export const EMODNET_SOURCE = 'emodnet-human-activities';
export const EMODNET_WFS = 'https://ows.emodnet-humanactivities.eu/wfs';
export const EMODNET_WMS = 'https://ows.emodnet-humanactivities.eu/wms';
const DAY = 86_400;

export interface FetchOptions { signal?: AbortSignal; cacheTtlSec?: number }

export interface FeatureQuery {
  /** Ausschnitt in Grad (CRS:84). Der Dienst erlaubt Ausschnitt und Filter nicht zugleich. */
  bbox?: BBox;
  /** CQL-Filter des Dienstes (GeoServer), z. B. `vesseltype='Total'` */
  cql?: string;
  /** nur diese Felder (spart Übertragung) */
  properties?: readonly string[];
  /** Obergrenze der Treffer */
  count?: number;
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/** Adresse einer WFS-Abfrage (GeoJSON, Koordinaten Länge/Breite) */
export function featureUrl(typeName: string, q: FeatureQuery = {}): string {
  if (q.bbox && q.cql) throw new RangeError('Ausschnitt und Filter schließen sich beim Dienst aus');
  const p: [string, string][] = [
    ['service', 'WFS'], ['version', '2.0.0'], ['request', 'GetFeature'], ['typeNames', `emodnet:${typeName}`], ['outputFormat', 'application/json'],
    ['srsName', 'CRS:84'],
  ];
  if (q.count) p.push(['count', String(Math.max(1, Math.floor(q.count)))]);
  if (q.properties?.length) p.push(['propertyName', q.properties.join(',')]);
  if (q.bbox) p.push(['bbox', `${q.bbox.map(round).join(',')},CRS:84`]);
  if (q.cql) p.push(['cql_filter', q.cql]);
  return `${EMODNET_WFS}?${p.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
}

/** Objekte eines Datensatzes; `read` prüft und wandelt jedes Objekt, unbrauchbare fallen weg */
export const fetchFeatures = <T>(typeName: string, q: FeatureQuery, read: (f: any) => T | null, opts: FetchOptions = {}): Promise<SourceResult<FeaturePage<T>>> =>
  fetchSource(EMODNET_SOURCE, {
    url: featureUrl(typeName, q), expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? DAY, timeoutMs: 60_000,
    validate: (b) => readFeatures(b, read),
  });

/** Jahrgänge und Beschreibung der Dichte-Ebene (GetCapabilities, rund 90 kB, eine Woche zwischengespeichert) */
export const fetchDensityInfo = (opts: FetchOptions = {}): Promise<SourceResult<DensityInfo>> =>
  fetchSource(EMODNET_SOURCE, {
    url: `${EMODNET_WMS}?service=WMS&version=1.3.0&request=GetCapabilities`, expect: 'xml', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 7 * DAY,
    timeoutMs: 60_000, validate: (b: string) => readDensityCapabilities(b),
  });

/** Kachelvorlage der Dichte für MapLibre (`{bbox-epsg-3857}`), fester Jahrgang */
export const densityTiles = (year: number) =>
  `${EMODNET_WMS}?service=WMS&version=1.3.0&request=GetMap&layers=${DENSITY_LAYER}&styles=&format=image/png&transparent=true&width=256&height=256&crs=EPSG:3857&time=${year}-01-01T00:00:00.000Z&bbox={bbox-epsg-3857}`;

/** Deutsche Bucht bis Kieler Bucht (Kachel z 7, x 67, y 41), in EPSG:3857 */
const PROBE_BBOX = '939258.204,6887893.493,1252344.271,7200979.561';

/**
 * Eine Probekachel über den Kern: Liefert der Dienst für den Jahrgang ein Bild oder eine Fehlermeldung (HTTP 200 mit XML,
 * z. B. `InvalidDimensionValue`)? Die Karte selbst lädt die Kacheln später ohne den Kern.
 */
export const probeDensityTile = (year: number, opts: FetchOptions = {}) =>
  fetchSource(EMODNET_SOURCE, {
    url: densityTiles(year).replace('{bbox-epsg-3857}', PROBE_BBOX), expect: 'bytes', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? DAY,
    validate: (b: Uint8Array) => assertPng(b),
  });

/** Farbstufen der Dichte laut Dienst (GetLegendGraphic als JSON) */
export const fetchDensityLegend = (opts: FetchOptions = {}): Promise<SourceResult<LegendStop[]>> =>
  fetchSource(EMODNET_SOURCE, {
    url: `${EMODNET_WMS}?service=WMS&version=1.3.0&request=GetLegendGraphic&format=application/json&layer=${DENSITY_LAYER}`, expect: 'json',
    signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 7 * DAY, validate: readLegend,
  });

const defs: SourceDef[] = [
  {
    id: EMODNET_SOURCE, name: 'EMODnet Human Activities', publisher: 'European Marine Observation and Data Network (EMODnet), Europäische Kommission',
    category: 'maritime', access: 'free',
    purpose: {
      de: 'Schiffsverkehrsdichte (Jahresmittel), Hafenstatistik der EU-Häfen, Offshore-Windparks, Öl- und Gasanlagen, Schiffswracks',
      en: 'Vessel traffic density (annual average), port statistics of EU ports, offshore wind farms, oil and gas installations, shipwrecks',
    },
    homepage: 'https://emodnet.ec.europa.eu/en/human-activities', docsUrl: `${EMODNET_WMS}?service=WMS&version=1.3.0&request=GetCapabilities`,
    license: 'CC BY 4.0', attribution: 'EMODnet Human Activities (CC BY 4.0)',
    accessNote: {
      de: 'Ohne Schlüssel, öffentlicher Dienst der EU. Keine Live-Daten: Die Dichte ist ein Jahresmittel (zuletzt 2017–2024), die Hafenzahlen sind Jahressummen aus Eurostat, Windparks und Anlagen werden jährlich, die Wracks (UK Hydrographic Office, Open Government Licence v3) vierteljährlich aktualisiert. Abrufe werden einen Tag, Dienstbeschreibung und Legende eine Woche zwischengespeichert.',
      en: 'No key, public EU service. No live data: the density is an annual average (currently 2017–2024), port figures are annual Eurostat totals, wind farms and installations are updated yearly, the wrecks (UK Hydrographic Office, Open Government Licence v3) quarterly. Requests are cached for a day, the service description and legend for a week.',
    },
    intervalSec: 7 * DAY, minIntervalSec: 3600, timeoutMs: 60_000,
    async test() {
      const { data } = await fetchFeatures('windfarmspoly', { count: 1, properties: ['name', 'the_geom'] }, (f) => f, { cacheTtlSec: 0 });
      const n = data.matched;
      return {
        ok: true, count: n ?? data.items.length,
        message: n != null ? tr(`Dienst antwortet: ${n} Windparkflächen`, `Service answers: ${n} wind farm areas`) : tr('Dienst antwortet', 'Service answers'),
      };
    },
  },
];
export default defs;
