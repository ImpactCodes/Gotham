/**
 * Statistik (Anforderungen 27 und 29, Bericht D Abschnitt 4): Inflation (HICP) von Eurostat mit der EZB als Ersatz,
 * Wirtschaftsleistung von der Weltbank (API v2), Wachstum samt Prognosen vom IWF (DataMapper). Destatis GENESIS braucht ein
 * Konto, für das es keinen Schlüsselplatz gibt.
 */
import { tr } from '@/core/i18n';
import { fetchSource, type SourceResult } from '@/core/source';
import type { SourceDef } from '@/core/types';
import { counted, DAY_SEC, unavailableSource } from '@/modules/economy/logic/defs';
import { parseEcbCsv, parseEurostat, parseImf, parseWorldBank, type EcbRow, type Parsed, type WorldBankRow } from '@/modules/economy/logic/parse';

const EUROSTAT = 'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data';
const ECB = 'https://data-api.ecb.europa.eu/service/data';
const WORLD_BANK = 'https://api.worldbank.org/v2';
const IMF = 'https://www.imf.org/external/datamapper/api/v1';

export interface FetchOptions { signal?: AbortSignal; cacheTtlSec?: number }

const code = (s: string, re: RegExp, what: string) => {
  if (!re.test(s)) throw new RangeError(`Ungültige ${what}: ${s}`);
  return s;
};
const geoCode = (s: string) => code(s, /^[A-Z0-9_]{2,12}$/, 'Gebietskennung');
const month = (s: string) => code(s, /^\d{4}-\d{2}$/, 'Monatsangabe');

/* ── Eurostat ─────────────────────────────────────────────────────────── */
/**
 * HICP-Jahresrate (prc_hicp_minr, ECOICOP 2, seit 2026; der alte Datensatz prc_hicp_manr endet 2025-12) für ein Gebiet,
 * ab `since` (YYYY-MM) oder die letzten `last` Monate; ohne beides die ganze Reihe.
 */
export const fetchEurostatHicp = (geo: string, opts: FetchOptions & { since?: string | null; last?: number } = {}) =>
  fetchSource('eurostat', {
    url: `${EUROSTAT}/prc_hicp_minr?format=JSON&lang=EN&geo=${geoCode(geo)}&coicop18=TOTAL&unit=RCH_A${opts.since ? `&sinceTimePeriod=${month(opts.since)}` : ''}${opts.last ? `&lastTimePeriod=${Math.max(1, Math.trunc(opts.last))}` : ''}`,
    expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 6 * 3600, timeoutMs: 30_000, validate: (b) => parseEurostat(b),
  });

/* ── EZB (HICP als Ersatz) ────────────────────────────────────────────── */
/** HICP-Jahresrate aus dem EZB-Datenfluss HICP; `area` DE, U2 (Euroraum) usw. */
export const fetchEcbHicp = (area: string, opts: FetchOptions & { since?: string | null } = {}): Promise<SourceResult<EcbRow[]>> =>
  fetchSource('ecb-data', {
    url: `${ECB}/HICP/M.${geoCode(area)}.N.000000.4D0.ANR?format=csvdata&detail=dataonly${opts.since ? `&startPeriod=${month(opts.since)}` : ''}`,
    expect: 'csv', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 6 * 3600, timeoutMs: 30_000, validate: (b) => parseEcbCsv(b),
  });

/* ── Weltbank ─────────────────────────────────────────────────────────── */
/** Jahreswerte eines Indikators für ein Land (ISO3), alle Jahre in einem Abruf */
export const fetchWorldBankIndicator = (iso3: string, indicator: string, opts: FetchOptions = {}) =>
  fetchSource('worldbank', {
    url: `${WORLD_BANK}/country/${code(iso3, /^[A-Z]{3}$/, 'Länderkennung')}/indicator/${code(indicator, /^[A-Z0-9.]{3,40}$/i, 'Indikatorkennung')}?format=json&per_page=100`,
    expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? DAY_SEC, validate: (b) => parseWorldBank(b),
  });

/** Ein Indikator für alle Länder und Ländergruppen in einem Zeitraum von Jahren; Seiten bis höchstens 5 */
export async function fetchWorldBankAll(indicator: string, fromYear: number, toYear: number, opts: FetchOptions = {}):
  Promise<{ rows: WorldBankRow[]; fetchedAt: number; stale: boolean; lastUpdated: number | null }> {
  const rows: WorldBankRow[] = [];
  let fetchedAt = Infinity, stale = false, lastUpdated: number | null = null;
  for (let page = 1; page <= 5; page++) {
    const r = await fetchSource('worldbank', {
      url: `${WORLD_BANK}/country/all/indicator/${code(indicator, /^[A-Z0-9.]{3,40}$/i, 'Indikatorkennung')}?format=json&per_page=20000&date=${Math.trunc(fromYear)}:${Math.trunc(toYear)}&page=${page}`,
      expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? DAY_SEC, timeoutMs: 45_000, validate: (b) => parseWorldBank(b),
    });
    rows.push(...r.data.rows);
    fetchedAt = Math.min(fetchedAt, r.fetchedAt);
    stale ||= r.stale;
    lastUpdated ??= r.data.lastUpdated;
    if (page >= r.data.pages) return { rows, fetchedAt, stale, lastUpdated };
  }
  return { rows, fetchedAt, stale, lastUpdated };
}

/* ── IWF DataMapper ───────────────────────────────────────────────────── */
/** Jahreswerte eines WEO-Indikators; Jahre ab `firstProjectionYear` sind Prognosen */
export const fetchImfIndicator = (indicator: string, country: string, firstProjectionYear: number, opts: FetchOptions = {}): Promise<SourceResult<Parsed>> =>
  fetchSource('imf-datamapper', {
    url: `${IMF}/${code(indicator, /^[A-Z0-9_]{3,30}$/, 'Indikatorkennung')}/${code(country, /^[A-Z]{3}$/, 'Länderkennung')}`, expect: 'json', signal: opts.signal,
    cacheTtlSec: opts.cacheTtlSec ?? DAY_SEC, validate: (b) => parseImf(b, indicator, country, firstProjectionYear),
  });

/* ── Definitionen ─────────────────────────────────────────────────────── */
const defs: SourceDef[] = [
  {
    id: 'eurostat', name: 'Eurostat', publisher: 'Statistisches Amt der Europäischen Union', category: 'economy', access: 'free',
    purpose: { de: 'Harmonisierte Inflationsraten (HICP) für Deutschland und den Euroraum', en: 'Harmonised inflation rates (HICP) for Germany and the euro area' },
    homepage: 'https://ec.europa.eu/eurostat', docsUrl: 'https://wikis.ec.europa.eu/display/EUROSTATHELP/API+Statistics+-+data+query', termsUrl: 'https://ec.europa.eu/eurostat/about-us/policies/copyright',
    license: 'CC BY 4.0', attribution: 'Quelle: Eurostat (prc_hicp_minr), CC BY 4.0',
    accessNote: {
      de: 'Ohne Schlüssel (JSON-stat). Monatswerte etwa zweieinhalb Wochen nach Monatsende (Novemberwerte am 17.12.2026, Bericht D); die Antwort nennt den Zeitpunkt der letzten Aktualisierung. Seit 2026 ECOICOP 2: Datensatz prc_hicp_minr statt prc_hicp_manr.',
      en: 'No key (JSON-stat). Monthly values about two and a half weeks after month end (November on 17 Dec 2026, report D); the response states the time of the last update. Since 2026 ECOICOP 2: dataset prc_hicp_minr instead of prc_hicp_manr.',
    },
    intervalSec: DAY_SEC, minIntervalSec: 3600, timeoutMs: 30_000,
    async test() {
      const { data } = await fetchEurostatHicp('DE', { last: 1, cacheTtlSec: 0 });
      const p = data.byGeo.DE?.points.at(-1);
      return { ok: true, count: data.byGeo.DE?.points.length ?? 0, message: p ? tr(`HICP Deutschland ${p.period}: ${p.v} %`, `HICP Germany ${p.period}: ${p.v} %`) : tr('Antwort gültig, kein Wert', 'Valid answer, no value') };
    },
  },
  {
    id: 'worldbank', name: 'Weltbank Indikatoren', publisher: 'Weltbank', category: 'economy', access: 'free',
    purpose: { de: 'Bruttoinlandsprodukt je Land (Jahreswerte)', en: 'Gross domestic product per country (annual values)' },
    homepage: 'https://data.worldbank.org/', docsUrl: 'https://datahelpdesk.worldbank.org/knowledgebase/articles/889392', termsUrl: 'https://www.worldbank.org/en/about/legal/terms-of-use-for-datasets',
    license: 'CC BY 4.0', attribution: 'Quelle: Weltbank, World Development Indicators (CC BY 4.0)',
    accessNote: {
      de: 'Ohne Schlüssel. Jahreswerte; das letzte Jahr erscheint im Lauf des Folgejahres (Probe: Stand 11.11.2026, letzter Wert 2025). Fehler meldet die API mit HTTP 200 im Inhalt; die App erkennt sie.',
      en: 'No key. Annual values; the latest year appears during the following year (sample: updated 11 Nov 2026, latest value 2025). The API reports errors with HTTP 200 in the body; the app detects them.',
    },
    intervalSec: 7 * DAY_SEC, minIntervalSec: 3600, timeoutMs: 45_000,
    async test() {
      const { data } = await fetchWorldBankIndicator('DEU', 'NY.GDP.MKTP.CD', { cacheTtlSec: 0 });
      return counted(data.rows.length, { de: 'Jahreswerte BIP Deutschland', en: 'annual GDP values Germany' });
    },
  },
  {
    id: 'imf-datamapper', name: 'IWF DataMapper', publisher: 'Internationaler Währungsfonds', category: 'economy', access: 'free',
    purpose: { de: 'Reales Wachstum je Land aus dem World Economic Outlook, mit Prognosen', en: 'Real growth per country from the World Economic Outlook, with projections' },
    homepage: 'https://www.imf.org/external/datamapper/', docsUrl: 'https://www.imf.org/external/datamapper/api/help', termsUrl: 'https://www.imf.org/en/About/copyright-and-terms',
    license: 'IWF-Nutzungsbedingungen (Wiederverwendung mit Quellenangabe)', attribution: 'Quelle: IWF, World Economic Outlook (DataMapper)',
    accessNote: {
      de: 'Ohne Schlüssel. Jahreswerte aus dem World Economic Outlook (Ausgaben April und Oktober); die Reihe enthält Prognosen bis fünf Jahre voraus, die App kennzeichnet sie. Der alte Dienst dataservices.imf.org ist abgeschaltet (Bericht D). Stand 18.12.2026: Die Schutzschicht des IWF (Akamai) beantwortet die Programmkennung der App mit HTTP 403 „Access Denied"; das wird nicht umgangen, der Verbindungstest zeigt dann „Vom Anbieter gesperrt".',
      en: 'No key. Annual values from the World Economic Outlook (April and October editions); the series contains projections up to five years ahead, the app marks them. The old dataservices.imf.org is shut down (report D). As of 18 Dec 2026 the IMF protection layer (Akamai) answers the app\'s client identifier with HTTP 403 "Access Denied"; this is not circumvented, the connection test then shows "Blocked by provider".',
    },
    intervalSec: 7 * DAY_SEC, minIntervalSec: 3600, timeoutMs: 30_000,
    async test() {
      const { data } = await fetchImfIndicator('NGDP_RPCH', 'DEU', new Date().getUTCFullYear(), { cacheTtlSec: 0 });
      return counted(data.points.length, { de: 'Jahreswerte Wachstum Deutschland', en: 'annual growth values Germany' }, { de: ' (mit Prognosen)', en: ' (with projections)' });
    },
  },
  unavailableSource({
    id: 'destatis-genesis', name: 'Destatis GENESIS', publisher: 'Statistisches Bundesamt', homepage: 'https://www-genesis.destatis.de/',
    license: 'Datenlizenz Deutschland – Namensnennung 2.0', category: 'economy',
    purpose: { de: 'Amtliche Statistik Deutschland (Preise, Außenhandel, Produktion)', en: 'Official statistics Germany (prices, foreign trade, production)' },
    note: {
      de: 'Datenabrufe brauchen ein Konto mit Token (Bericht D: nur „whoami" antwortet ohne Anmeldung). Im Kern ist dafür kein Schlüsselplatz angelegt; Inflation kommt deshalb von Eurostat und EZB.',
      en: 'Data requests need an account with a token (report D: only "whoami" answers without login). The core has no key slot for it; inflation therefore comes from Eurostat and the ECB.',
    },
  }),
];
export default defs;
