/**
 * Energie (Anforderungen 27 und 07.6, Bericht D Abschnitt 2): Day-Ahead-Strompreise und Stromversorgung in Deutschland von
 * Energy-Charts (Fraunhofer ISE) und SMARD (Bundesnetzagentur), beide ohne Schlüssel; ENTSO-E nur mit eigenem Schlüssel als
 * Ersatz. Kraftwerkskapazität aus der WRI Global Power Plant Database, nur je Land summiert. Gasspeicher (AGSI) braucht einen
 * Schlüssel, für den es keinen Schlüsselplatz gibt.
 */
import { tr } from '@/core/i18n';
import { fetchSource, type SourceResult } from '@/core/source';
import type { SourceDef } from '@/core/types';
import { counted, DAY_SEC, unavailableSource } from '@/modules/economy/logic/defs';
import {
  parseEnergyChartsPower, parseEnergyChartsPrice, parseEnergyChartsSignal, parseEntsoePrices, parsePowerPlants, parseSmardIndex, parseSmardSeries,
  powerPlantColumns, type Parsed,
} from '@/modules/economy/logic/parse';
import { isoDay } from '@/modules/economy/logic/period';
import type { Frequency, PowerCountry } from '@/modules/economy/logic/types';

const ENERGY_CHARTS = 'https://api.energy-charts.info';
const SMARD = 'https://www.smard.de/app/chart_data';
const ENTSOE = 'https://web-api.tp.entsoe.eu/api';
export const GPPD_URL = 'https://raw.githubusercontent.com/wri/global-power-plant-database/master/output_database/global_power_plant_database.csv';

export interface FetchOptions { signal?: AbortSignal; cacheTtlSec?: number }

/** Gebotszone Deutschland/Luxemburg: Kennung bei Energy-Charts und SMARD, EIC-Code bei ENTSO-E */
export const DE_LU = { bzn: 'DE-LU', smardRegion: 'DE-LU', eic: '10Y1001A1001A82H' } as const;
/** SMARD-Filter „Großhandelspreis Day-Ahead" (Bericht D, geprüft mit Viertelstunden- und Stundenwerten) */
export const SMARD_PRICE_FILTER = 4169;

export type SmardResolution = 'quarterhour' | 'hour' | 'day' | 'week' | 'month' | 'year';
export const SMARD_FREQUENCY: Record<SmardResolution, Frequency> = {
  quarterhour: 'quarterhour', hour: 'hour', day: 'daily', week: 'weekly', month: 'monthly', year: 'annual',
};

const day = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new RangeError(`Ungültiges Datum: ${s}`);
  return s;
};
const region = (s: string) => {
  if (!/^[A-Z]{2}(-[A-Z]{2})?$/.test(s)) throw new RangeError(`Ungültiges Gebiet: ${s}`);
  return s;
};

/* ── Energy-Charts ────────────────────────────────────────────────────── */
/** Day-Ahead-Preise einer Gebotszone (Viertelstunden), Tage einschließlich */
export const fetchEnergyChartsPrice = (bzn: string, start: string, end: string, opts: FetchOptions = {}) =>
  fetchSource('energy-charts', {
    url: `${ENERGY_CHARTS}/price?bzn=${region(bzn)}&start=${day(start)}&end=${day(end)}`, expect: 'json', signal: opts.signal,
    cacheTtlSec: opts.cacheTtlSec ?? 900, validate: (b) => parseEnergyChartsPrice(b),
  });

/** Öffentliche Nettostromerzeugung, Last und Handel je Art (MW), Tage einschließlich */
export const fetchEnergyChartsPower = (country: string, start: string, end: string, opts: FetchOptions = {}) =>
  fetchSource('energy-charts', {
    url: `${ENERGY_CHARTS}/public_power?country=${region(country.toUpperCase()).toLowerCase()}&start=${day(start)}&end=${day(end)}`, expect: 'json',
    signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 900, timeoutMs: 30_000, validate: (b) => parseEnergyChartsPower(b),
  });

/** Ökostrom-Ampel (Anteil erneuerbarer Energien, Signal 0–2) */
export const fetchEnergyChartsSignal = (country: string, opts: FetchOptions = {}) =>
  fetchSource('energy-charts', {
    url: `${ENERGY_CHARTS}/signal?country=${region(country.toUpperCase()).toLowerCase()}`, expect: 'json', signal: opts.signal,
    cacheTtlSec: opts.cacheTtlSec ?? 900, validate: (b) => parseEnergyChartsSignal(b),
  });

/* ── SMARD ────────────────────────────────────────────────────────────── */
/** Beginn der Dateiabschnitte einer Reihe; ändert sich beim Beginn eines neuen Abschnitts */
export const fetchSmardIndex = (filter: number, area: string, res: SmardResolution, opts: FetchOptions = {}): Promise<SourceResult<number[]>> =>
  fetchSource('smard', {
    url: `${SMARD}/${Math.trunc(filter)}/${region(area)}/index_${res}.json`, expect: 'json', signal: opts.signal,
    cacheTtlSec: opts.cacheTtlSec ?? 3 * 3600, validate: (b) => parseSmardIndex(b),
  });

/** Ein Dateiabschnitt (bei Stunden- und Viertelstundenwerten eine Woche) */
export const fetchSmardChunk = (filter: number, area: string, res: SmardResolution, ts: number, opts: FetchOptions = {}): Promise<SourceResult<Parsed>> =>
  fetchSource('smard', {
    url: `${SMARD}/${Math.trunc(filter)}/${region(area)}/${Math.trunc(filter)}_${area}_${res}_${Math.trunc(ts)}.json`, expect: 'json', signal: opts.signal,
    cacheTtlSec: opts.cacheTtlSec ?? 3600, validate: (b) => parseSmardSeries(b, SMARD_FREQUENCY[res]),
  });

/* ── ENTSO-E (mit Schlüssel) ──────────────────────────────────────────── */
const entsoeTime = (t: number) => new Date(t).toISOString().slice(0, 16).replace(/[-:T]/g, '');

/** Day-Ahead-Preise (A44) einer Gebotszone; Zeitraum höchstens ein Jahr (Dokumentation) */
export const fetchEntsoePrices = (eic: string, from: number, to: number, opts: FetchOptions = {}) => {
  if (!/^[0-9A-Z-]{16}$/.test(eic)) throw new RangeError(`Ungültiger EIC-Code: ${eic}`);
  return fetchSource('entsoe', {
    url: `${ENTSOE}?documentType=A44&in_Domain=${eic}&out_Domain=${eic}&periodStart=${entsoeTime(from)}&periodEnd=${entsoeTime(to)}&securityToken={{secret:entsoe}}`,
    expect: 'xml', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 1800, timeoutMs: 45_000, validate: (b) => parseEntsoePrices(b),
  });
};

/* ── WRI Global Power Plant Database ──────────────────────────────────── */
/** Kraftwerkskapazität je Land (Datei etwa 12 MB, Stand 2021, wird 30 Tage zwischengespeichert) */
export const fetchPowerPlants = (opts: FetchOptions = {}): Promise<SourceResult<PowerCountry[]>> =>
  fetchSource('wri-gppd', {
    url: GPPD_URL, expect: 'csv', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 30 * DAY_SEC, timeoutMs: 120_000, validate: (b) => parsePowerPlants(b),
  });

/**
 * Nur der Anfang der Datei (Kopfzeile) für den Verbindungstest. GitHub liefert gzip-komprimiert, und ein Teilbereich davon ist kein
 * vollständiger gzip-Strom: Ohne `Accept-Encoding: identity` scheitert das Entpacken im Kern („error decoding response body",
 * Live-Prüfung 18.12.2026).
 */
export const fetchPowerPlantHead = (opts: FetchOptions = {}) =>
  fetchSource('wri-gppd', {
    url: GPPD_URL, headers: { Range: 'bytes=0-2047', 'Accept-Encoding': 'identity' }, expect: 'csv', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 0, timeoutMs: 120_000,
    validate: (b) => powerPlantColumns(b),
  });

/* ── Definitionen ─────────────────────────────────────────────────────── */
const defs: SourceDef[] = [
  {
    id: 'energy-charts', name: 'Energy-Charts', publisher: 'Fraunhofer ISE', category: 'infrastructure', access: 'free',
    purpose: { de: 'Day-Ahead-Strompreis, Stromerzeugung, Last und Ökostrom-Ampel für Deutschland', en: 'Day-ahead power price, generation, load and green power signal for Germany' },
    homepage: 'https://www.energy-charts.info/', docsUrl: 'https://api.energy-charts.info/', license: 'CC BY 4.0 (je Antwort in license_info)',
    attribution: 'Energy-Charts, Fraunhofer ISE (CC BY 4.0); Preise: Bundesnetzagentur | SMARD.de',
    accessNote: {
      de: 'Ohne Schlüssel. Viertelstundenwerte nahezu in Echtzeit; Day-Ahead-Preise für den Folgetag nach der Auktion gegen 13 Uhr MEZ. Abruf alle 15 Minuten; eine Grenze nennt der Anbieter nicht. Geprüft ist nur Deutschland (DE-LU).',
      en: 'No key. Quarter-hour values near real time; day-ahead prices for the next day after the auction around 13:00 CET. Requested every 15 minutes; the provider states no limit. Only Germany (DE-LU) is verified.',
    },
    intervalSec: 900, minIntervalSec: 300, timeoutMs: 30_000,
    async test() {
      const { data } = await fetchEnergyChartsSignal('DE', { cacheTtlSec: 0 });
      return counted(data.times.length, { de: 'Werte der Ökostrom-Ampel', en: 'green power signal values' });
    },
  },
  {
    id: 'smard', name: 'SMARD', publisher: 'Bundesnetzagentur', category: 'infrastructure', access: 'free',
    purpose: { de: 'Großhandelspreis Day-Ahead Deutschland/Luxemburg, auch über lange Zeiträume', en: 'Day-ahead wholesale price Germany/Luxembourg, also over long periods' },
    homepage: 'https://www.smard.de/', docsUrl: 'https://www.smard.de/home/downloadcenter/download-marktdaten/', license: 'CC BY 4.0',
    attribution: 'Bundesnetzagentur | SMARD.de (CC BY 4.0)',
    accessNote: {
      de: 'Ohne Schlüssel. Werte in Dateiabschnitten (bei Stunden und Viertelstunden je eine Woche); veröffentlicht einige Stunden nach dem Zeitraum, Preise für den Folgetag nach der Auktion. Für lange Zeiträume wählt die App eine gröbere Auflösung, damit höchstens 16 Abschnitte geladen werden.',
      en: 'No key. Values in file chunks (one week each for hours and quarter-hours); published a few hours after the period, next-day prices after the auction. For long ranges the app picks a coarser resolution so that at most 16 chunks are loaded.',
    },
    intervalSec: 3600, minIntervalSec: 300, timeoutMs: 30_000,
    async test() {
      const { data } = await fetchSmardIndex(SMARD_PRICE_FILTER, DE_LU.smardRegion, 'hour', { cacheTtlSec: 0 });
      const last = data.at(-1);
      return { ok: true, count: data.length, message: tr(`${data.length} Wochenabschnitte, letzter ab ${last ? isoDay(last) : '–'}`, `${data.length} weekly chunks, last from ${last ? isoDay(last) : '–'}`) };
    },
  },
  {
    id: 'entsoe', name: 'ENTSO-E Transparency Platform', publisher: 'ENTSO-E', category: 'infrastructure', access: 'key', secrets: ['entsoe'],
    purpose: { de: 'Day-Ahead-Preise als Ersatzquelle (optional, mit eigenem Schlüssel)', en: 'Day-ahead prices as fallback (optional, own key)' },
    homepage: 'https://transparency.entsoe.eu/', docsUrl: 'https://transparencyplatform.zendesk.com/hc/en-us/articles/15692855254548', license: 'ENTSO-E-Nutzungsbedingungen (Wiederverwendung mit Quellenangabe)',
    attribution: 'ENTSO-E Transparency Platform',
    accessNote: {
      de: 'Optional. Kostenloses Token nach Registrierung und Anfrage per E-Mail bei ENTSO-E, als „entsoe" hinterlegen. Ohne Token HTTP 401 (Bericht D). Antwortformat (XML) nur nach Dokumentation umgesetzt, nicht mit Token geprüft.',
      en: 'Optional. Free token after registration and an e-mail request to ENTSO-E, store as "entsoe". Without a token HTTP 401 (report D). Response format (XML) implemented from documentation only, not verified with a token.',
    },
    intervalSec: 3600, minIntervalSec: 60, timeoutMs: 45_000,
    async test() {
      const now = Date.now();
      const start = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
      const { data } = await fetchEntsoePrices(DE_LU.eic, start, start + 86_400_000, { cacheTtlSec: 0 });
      return counted(data.points.length, { de: 'Preise DE-LU', en: 'prices DE-LU' }, { de: ' (heute)', en: ' (today)' });
    },
  },
  {
    id: 'wri-gppd', name: 'Global Power Plant Database', publisher: 'World Resources Institute', category: 'infrastructure', access: 'free',
    purpose: { de: 'Kraftwerkskapazität je Land und Energieträger (nur Summen)', en: 'Power plant capacity per country and fuel (totals only)' },
    homepage: 'https://datasets.wri.org/dataset/globalpowerplantdatabase', docsUrl: 'https://github.com/wri/global-power-plant-database',
    license: 'CC BY 4.0', attribution: 'World Resources Institute, Global Power Plant Database v1.3 (CC BY 4.0)',
    accessNote: {
      de: 'Ohne Schlüssel, eine CSV-Datei von etwa 12 MB (Bericht D), Stand 2021 und nicht mehr gepflegt. Geladen nur, wenn die Ebene eingeschaltet wird, danach 30 Tage zwischengespeichert. Die App zeigt nur Summen je Land, keine einzelnen Kraftwerke (Anforderung 07.6).',
      en: 'No key, one CSV file of about 12 MB (report D), as of 2021 and no longer maintained. Loaded only when the layer is switched on, then cached for 30 days. The app only shows totals per country, no individual plants (requirement 07.6).',
    },
    intervalSec: 30 * DAY_SEC, minIntervalSec: DAY_SEC, timeoutMs: 120_000,
    async test() {
      const { data } = await fetchPowerPlantHead();
      return { ok: true, count: data.length, message: tr(`Datei erreichbar, ${data.length} Spalten`, `File reachable, ${data.length} columns`) };
    },
  },
  unavailableSource({
    id: 'agsi', name: 'AGSI+ Gasspeicher', publisher: 'Gas Infrastructure Europe', homepage: 'https://agsi.gie.eu/', docsUrl: 'https://agsi.gie.eu/api',
    license: 'GIE-Nutzungsbedingungen', category: 'infrastructure', purpose: { de: 'Füllstände der Gasspeicher (Energieversorgungslage)', en: 'Gas storage levels (energy supply situation)' },
    note: {
      de: 'Braucht einen kostenlosen Schlüssel (ohne: „access denied, Invalid or missing API key", Bericht D). Im Kern ist dafür kein Schlüsselplatz angelegt (secrets.json); deshalb nicht angebunden. Nach Anlage eines Platzes „agsi" für agsi.gie.eu ist die Anbindung möglich.',
      en: 'Needs a free key (without: "access denied, Invalid or missing API key", report D). The core has no key slot for it (secrets.json), so it is not connected. Once a slot "agsi" for agsi.gie.eu exists it can be connected.',
    },
  }),
];
export default defs;
