/**
 * Märkte (Anforderung 27, Bericht D Abschnitt 1): Aktienindizes, Rohstoffe und Stahlpreisindex über FRED (CSV ohne Schlüssel),
 * Wechselkurse der EZB (Frankfurter als Ersatz), Gold, Silber, Erdgas Europa und Eisenerz monatlich aus dem Pink Sheet der
 * Weltbank (Entscheidung 1 des Nutzers). Mit eigenem Schlüssel: FRED-API (Aktualisierungszeitpunkt) und Twelve Data (EUR/USD
 * stündlich). Yahoo (inoffiziell), Stooq, Bundesbank, LBMA und Anbieter ohne Schlüsselplatz stehen mit Grund am Ende.
 */
import { tr } from '@/core/i18n';
import { unzip } from '@/core/parse/zip';
import { fetchSource, isAbort, SourceError, toSourceError, useSources, type SourceResult } from '@/core/source';
import type { SourceDef } from '@/core/types';
import { counted, DAY_SEC, payloadError, unavailableSource } from '@/modules/economy/logic/defs';
import {
  parseEcbCsv, parseFredCsv, parseFredInfo, parseFredObservations, parseFrankfurter, parsePinkSheet, parsePinkSheetLink, parseTwelveData, ProviderStatusError,
  type EcbRow, type Parsed, type PinkSheet,
} from '@/modules/economy/logic/parse';
import { DAY, isoDay } from '@/modules/economy/logic/period';
import type { Frequency } from '@/modules/economy/logic/types';

const FRED_CSV = 'https://fred.stlouisfed.org/graph/fredgraph.csv';
const FRED_API = 'https://api.stlouisfed.org/fred';
const ECB = 'https://data-api.ecb.europa.eu/service/data';
const FRANKFURTER = 'https://api.frankfurter.dev/v1';
const WB_COMMODITY_PAGE = 'https://www.worldbank.org/en/research/commodity-markets';
const THEDOCS = 'https://thedocs.worldbank.org';
const TWELVE = 'https://api.twelvedata.com';

export interface FetchOptions { signal?: AbortSignal; cacheTtlSec?: number }

/** Währungen der EZB-Referenzkurse im Katalog (je 1 Euro) */
export const FX_CURRENCIES = ['USD', 'GBP', 'CHF', 'JPY', 'CNY'] as const;
export type FxCurrency = (typeof FX_CURRENCIES)[number];

const FRED_ID = /^[A-Z0-9_]{2,40}$/;
const checkFredId = (id: string) => {
  if (!FRED_ID.test(id)) throw new RangeError(`Ungültige FRED-Kennung: ${id}`);
  return id;
};

/* ── FRED ─────────────────────────────────────────────────────────────── */
/**
 * FRED sperrt fredgraph.csv für Programme (live geprüft 18. und 19.12.2026): curl bekommt nach rund 8 s von Akamai HTTP 403
 * „Access Denied", die Verbindung des Kerns bleibt ohne Antwort (Zeitüberschreitung nach 25 s, auch über HTTP/1.1). Das wird
 * nicht umgangen. Damit die Wirtschaftsansicht nicht bei jedem Start je Reihe 60 s wartet (30 s Zeitlimit, eine Wiederholung):
 * kurzes Zeitlimit ohne Wiederholung, bis zum ersten Erfolg nur ein Abruf zur Zeit, und nach Sperre oder Zeitüberschreitung ein
 * Rückzug von `FRED_RETREAT_MS`, in dem keine Reihe FRED abruft und alle „Vom Anbieter gesperrt" mit Grund melden. Der Rückzug
 * überdauert einen Neustart (localStorage). Der Verbindungstest und „Neu laden" versuchen es trotzdem, aber nur einmal je Rückzug.
 * Mit eigenem Schlüssel („fred") laufen die Reihen über die offizielle API (`fetchFredObservations`), die Programmen antwortet.
 */
export const FRED_CSV_TIMEOUT_MS = 12_000;
export const FRED_RETREAT_MS = 6 * 3600_000;
const FRED_BLOCK_KEY = 'gotham.fred.csv.blocked';

export interface FredBlock {
  /** Zeitpunkt des gescheiterten Abrufs */
  at: number;
  /** bis dahin kein weiterer Abruf ohne ausdrücklichen Wunsch */
  until: number;
  /** `denied`: Sperrseite oder HTTP 403 · `timeout`: keine Antwort im Zeitlimit */
  cause: 'denied' | 'timeout';
  status: number | null;
}

let fredBlockState: FredBlock | null | undefined;
/** Zählt neue Sperren in dieser Sitzung; ein erzwungener Abruf wartet nicht erneut, wenn seit seinem Aufruf eine neue kam */
let fredBlockSeq = 0;
/** Ein Abruf ist in dieser Sitzung gelungen: danach dürfen Reihen wieder gleichzeitig laden */
let fredHealthy = false;
let fredQueue: Promise<void> = Promise.resolve();

const store = (): Storage | null => {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
};
const validBlock = (b: unknown): b is FredBlock => {
  const x = b as FredBlock | null;
  return !!x && Number.isFinite(x.at) && Number.isFinite(x.until) && (x.cause === 'denied' || x.cause === 'timeout');
};

/** Laufender Rückzug von fredgraph.csv oder null */
export function fredBlock(now = Date.now()): FredBlock | null {
  if (fredBlockState === undefined) {
    try {
      const raw = JSON.parse(store()?.getItem(FRED_BLOCK_KEY) ?? 'null');
      fredBlockState = validBlock(raw) ? raw : null;
    } catch {
      fredBlockState = null;
    }
  }
  return fredBlockState && fredBlockState.until > now ? fredBlockState : null;
}

function setFredBlock(b: FredBlock | null) {
  if (b) fredBlockSeq++;
  fredBlockState = b;
  try {
    if (b) store()?.setItem(FRED_BLOCK_KEY, JSON.stringify(b));
    else store()?.removeItem(FRED_BLOCK_KEY);
  } catch { /* Speicher nicht verfügbar: der Rückzug gilt dann nur für diese Sitzung */ }
}

/** Vergisst Rückzug und Sitzungszustand (Tests). `keepStored` bildet einen Neustart nach: der gespeicherte Rückzug bleibt. */
export function resetFredBlock(opts: { keepStored?: boolean } = {}) {
  if (!opts.keepStored) setFredBlock(null);
  fredBlockState = undefined;
  fredHealthy = false;
  fredQueue = Promise.resolve();
}

function fredBlockedError(b: FredBlock, cause?: unknown): SourceError {
  const seen = b.cause === 'timeout'
    ? { de: `keine Antwort binnen ${FRED_CSV_TIMEOUT_MS / 1000} s`, en: `no answer within ${FRED_CSV_TIMEOUT_MS / 1000} s` }
    : { de: `HTTP ${b.status ?? 403} „Access Denied"`, en: `HTTP ${b.status ?? 403} "Access Denied"` };
  return new SourceError('blocked', 'fred', tr(
    `FRED lehnt Abrufe von fredgraph.csv durch Programme ab (Akamai; zuletzt ${seen.de}). Die Sperre wird nicht umgangen; bis zum nächsten Versuch ruft die App FRED nicht ab. Mit eigenem FRED-API-Schlüssel („fred", Quelle „FRED API") laufen die Reihen über die offizielle API.`,
    `FRED refuses fredgraph.csv requests from programs (Akamai; last ${seen.en}). The block is not bypassed; the app does not request FRED until the next attempt. With your own FRED API key ("fred", source "FRED API") the series use the official API.`,
  ), { status: b.status ?? undefined, retryAt: b.until, cause });
}

/** Der Quellenmanager zeigt den Zustand „Vom Anbieter gesperrt" mit Grund, auch wenn im Rückzug nichts abgerufen wurde */
function showBlocked(err: SourceError, at: number) {
  useSources.setState((s) => {
    const cur = s.byId.fred;
    if (!cur) return s;
    const lastErrAt = Math.max(cur.lastErrAt ?? 0, at);
    return { byId: { ...s.byId, fred: { ...cur, lastErrAt, lastError: err.message, lastKind: 'blocked' } } };
  });
}

async function fredAttempt<T>(run: () => Promise<SourceResult<T>>): Promise<SourceResult<T>> {
  let r: SourceResult<T>;
  try {
    r = await run();
  } catch (e) {
    if (isAbort(e)) throw e;
    const err = toSourceError(e, 'fred');
    if (err.kind !== 'blocked' && err.kind !== 'timeout' && err.status !== 403) throw err;
    const now = Date.now();
    const b: FredBlock = { at: now, until: now + FRED_RETREAT_MS, cause: err.kind === 'timeout' ? 'timeout' : 'denied', status: err.status ?? null };
    fredHealthy = false;
    setFredBlock(b);
    const blocked = fredBlockedError(b, err);
    showBlocked(blocked, now);
    throw blocked;
  }
  // Ältere Werte aus dem Zwischenspeicher, weil FRED gerade sperrt: Werte bleiben sichtbar, der Rückzug beginnt trotzdem
  const why = r.stale ? r.staleReason : undefined;
  if (why && (why.kind === 'blocked' || why.kind === 'timeout' || why.status === 403)) {
    const now = Date.now();
    fredHealthy = false;
    setFredBlock({ at: now, until: now + FRED_RETREAT_MS, cause: why.kind === 'timeout' ? 'timeout' : 'denied', status: why.status ?? null });
  } else if (!r.stale) {
    fredHealthy = true;
    if (fredBlockState) setFredBlock(null);
  }
  return r;
}

/**
 * Rückzug und Reihenfolge für fredgraph.csv. `force` (Verbindungstest, „Neu laden") versucht es trotz Rückzug, außer ein
 * anderer erzwungener Abruf ist seit dem eigenen Aufruf schon an der Sperre gescheitert.
 */
async function fredGuarded<T>(run: () => Promise<SourceResult<T>>, force: boolean): Promise<SourceResult<T>> {
  const seqAtCall = fredBlockSeq;
  const early = fredBlock();
  if (early && !force) {
    const err = fredBlockedError(early);
    showBlocked(err, early.at);
    throw err;
  }
  if (fredHealthy) return fredAttempt(run);
  // Bis ein Abruf gelungen ist, einer nach dem anderen: Scheitert der erste an der Sperre, warten die übrigen nicht je 12 s
  const before = fredQueue;
  let release!: () => void;
  fredQueue = new Promise<void>((resolve) => { release = resolve; });
  try {
    await before;
    const b = fredBlock();
    if (b && (!force || fredBlockSeq > seqAtCall)) {
      const err = fredBlockedError(b);
      showBlocked(err, b.at);
      throw err;
    }
    return await fredAttempt(run);
  } finally {
    release();
  }
}

/**
 * Beobachtungen einer FRED-Reihe ab `from` (YYYY-MM-DD; ohne: ganze Historie) über fredgraph.csv (ohne Schlüssel). Fehlende
 * Werte („." oder leer) kommen als `missing`. Sperre und Rückzug: siehe `FRED_CSV_TIMEOUT_MS`.
 */
export const fetchFredCsv = (fredId: string, frequency: Frequency, opts: FetchOptions & { from?: string | null; force?: boolean } = {}): Promise<SourceResult<Parsed>> => {
  const url = `${FRED_CSV}?id=${checkFredId(fredId)}${opts.from ? `&cosd=${opts.from}` : ''}`;
  return fredGuarded(() => fetchSource('fred', {
    url, expect: 'csv', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec, timeoutMs: FRED_CSV_TIMEOUT_MS, retries: 0,
    validate: (b) => parseFredCsv(b, fredId, frequency),
  }), !!opts.force);
};

/** Metadaten einer Reihe über die FRED-API (nur mit Schlüssel „fred"): Zeitpunkt der letzten Aktualisierung bei FRED */
export const fetchFredInfo = (fredId: string, opts: FetchOptions = {}) =>
  fetchSource('fred-api', {
    url: `${FRED_API}/series?series_id=${checkFredId(fredId)}&api_key={{secret:fred}}&file_type=json`, expect: 'json', signal: opts.signal,
    cacheTtlSec: opts.cacheTtlSec ?? 6 * 3600, validate: (b) => parseFredInfo(b),
  });

/**
 * Beobachtungen über die offizielle FRED-API (`series/observations`, nur mit Schlüssel „fred"), ab `from` (YYYY-MM-DD).
 * Format nach der Dokumentation von FRED gebaut; mit Schlüssel nicht live geprüft (kein Schlüssel vorhanden). Ohne Schlüssel
 * antwortet die API Programmen mit HTTP 400 „api_key is not set" (19.12.2026), sie ist also nicht wie fredgraph.csv gesperrt.
 */
export const fetchFredObservations = (fredId: string, frequency: Frequency, opts: FetchOptions & { from?: string | null } = {}): Promise<SourceResult<Parsed>> =>
  fetchSource('fred-api', {
    url: `${FRED_API}/series/observations?series_id=${checkFredId(fredId)}&api_key={{secret:fred}}&file_type=json${opts.from ? `&observation_start=${opts.from}` : ''}`,
    expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec, timeoutMs: 30_000, validate: (b) => parseFredObservations(b, frequency),
  });

/* ── EZB ──────────────────────────────────────────────────────────────── */
/** Referenzkurse aller Katalogwährungen in einem Abruf, ab `from` (YYYY-MM-DD; ohne: seit 1999) */
export const fetchEcbFx = (opts: FetchOptions & { from?: string | null } = {}): Promise<SourceResult<EcbRow[]>> =>
  fetchSource('ecb-data', {
    url: `${ECB}/EXR/D.${FX_CURRENCIES.join('+')}.EUR.SP00.A?format=csvdata&detail=dataonly${opts.from ? `&startPeriod=${opts.from}` : ''}`,
    expect: 'csv', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec, timeoutMs: 45_000, validate: (b) => parseEcbCsv(b),
  });

/** Die zwei jüngsten Kurse für USD und JPY (Abruf wie im Bericht D) */
export const fetchEcbFxLatest = (opts: FetchOptions = {}): Promise<SourceResult<EcbRow[]>> =>
  fetchSource('ecb-data', {
    url: `${ECB}/EXR/D.USD+JPY.EUR.SP00.A?lastNObservations=2&format=csvdata`, expect: 'csv', signal: opts.signal,
    cacheTtlSec: opts.cacheTtlSec, validate: (b) => parseEcbCsv(b),
  });

/* ── Frankfurter (EZB-Kurse, Ersatz) ──────────────────────────────────── */
export const fetchFrankfurter = (currency: FxCurrency, opts: FetchOptions & { from?: string | null } = {}): Promise<SourceResult<Parsed>> =>
  fetchSource('frankfurter', {
    url: opts.from ? `${FRANKFURTER}/${opts.from}..?base=EUR&symbols=${currency}` : `${FRANKFURTER}/latest?base=EUR&symbols=${currency}`,
    expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec, validate: (b) => parseFrankfurter(b, currency),
  });

/* ── Weltbank Pink Sheet ──────────────────────────────────────────────── */
/** Seite „Commodity Markets": nennt die aktuelle Monatsdatei, deren Pfad sich monatlich ändert */
export const fetchPinkSheetPath = (opts: FetchOptions = {}): Promise<SourceResult<string>> =>
  fetchSource('worldbank-commodities', {
    url: WB_COMMODITY_PAGE, expect: 'text', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? DAY_SEC, timeoutMs: 30_000,
    validate: (b) => parsePinkSheetLink(b).slice(THEDOCS.length),
  });

let sheet: { path: string; value: PinkSheet; fetchedAt: number; stale: boolean } | null = null;
let sheetLoading: Promise<{ value: PinkSheet; fetchedAt: number; stale: boolean }> | null = null;

/**
 * Monatspreise aus der Excel-Datei des Pink Sheet (Gold, Silber, Erdgas Europa, Eisenerz u. a.). Die Datei wird je Pfad
 * einmal geladen und entpackt; der Kern hält sie eine Woche vor.
 */
export async function fetchPinkSheet(opts: FetchOptions = {}): Promise<{ value: PinkSheet; fetchedAt: number; stale: boolean }> {
  const { data: path, stale: pageStale } = await fetchPinkSheetPath(opts);
  if (sheet?.path === path) return { value: sheet.value, fetchedAt: sheet.fetchedAt, stale: sheet.stale || pageStale };
  sheetLoading ??= (async () => {
    try {
      const r = await fetchSource('worldbank-commodities', {
        url: `${THEDOCS}${path}`, expect: 'bytes', cacheTtlSec: opts.cacheTtlSec ?? 7 * DAY_SEC, timeoutMs: 90_000,
        validate: (b: Uint8Array) => {
          if (b[0] !== 0x50 || b[1] !== 0x4b) throw new Error('keine Excel-Datei (ZIP)');
          return b;
        },
      });
      let value: PinkSheet;
      try {
        value = parsePinkSheet(await unzip(r.data, { maxBytes: 200 * 1024 * 1024 }));
      } catch (e) {
        throw payloadError('worldbank-commodities', e);
      }
      sheet = { path, value, fetchedAt: r.fetchedAt, stale: r.stale };
      return { value, fetchedAt: r.fetchedAt, stale: r.stale || pageStale };
    } finally {
      sheetLoading = null;
    }
  })();
  return sheetLoading;
}
/** Für Tests */
export const resetPinkSheet = () => { sheet = null; sheetLoading = null; };

/* ── Twelve Data (mit Schlüssel) ──────────────────────────────────────── */
/** Zeitreihe eines Devisenpaars, z. B. „EUR/USD", stündlich; `count` Werte, neueste zuerst beim Anbieter */
export const fetchTwelveData = (symbol: string, count: number, opts: FetchOptions = {}): Promise<SourceResult<Parsed>> => {
  if (!/^[A-Z]{3}\/[A-Z]{3}$/.test(symbol)) throw new RangeError(`Ungültiges Devisenpaar: ${symbol}`);
  return fetchSource('twelvedata', {
    url: `${TWELVE}/time_series?symbol=${encodeURIComponent(symbol)}&interval=1h&outputsize=${Math.max(1, Math.min(5000, Math.round(count)))}&timezone=UTC&apikey={{secret:twelvedata}}`,
    expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 1800,
    validate: (b) => {
      try {
        return parseTwelveData(b);
      } catch (e) {
        if (!(e instanceof ProviderStatusError)) throw e;
        // Twelve Data meldet Fehler teils mit HTTP 200 im Inhalt
        if (e.code === 429) throw new SourceError('rate_limited', 'twelvedata', tr('Twelve Data begrenzt die Abrufe (Minuten- oder Tageskontingent).', 'Twelve Data is limiting requests (per-minute or daily credits).'), { status: 429, retryAt: Date.now() + 60_000 });
        if (e.code === 401 || e.code === 403) throw new SourceError('http', 'twelvedata', tr(`Twelve Data lehnt den Schlüssel ab: ${e.message}`, `Twelve Data rejects the key: ${e.message}`), { status: e.code });
        throw new Error(`Twelve Data ${e.code}: ${e.message}`);
      }
    },
  });
};

/* ── Definitionen ─────────────────────────────────────────────────────── */
const FRED_TERMS = 'https://fred.stlouisfed.org/legal/';
const EXR: SourceDef['purpose'] = { de: 'Referenzkurse des Euro (EZB)', en: 'Euro reference exchange rates (ECB)' };
const NO_INDEX = {
  de: 'DAX, Euro Stoxx und Gold/Silber täglich gibt es ohne Schlüssel nur über inoffizielle Schnittstellen (Bericht D).',
  en: 'DAX, Euro Stoxx and daily gold/silver are only available keyless through unofficial interfaces (report D).',
};

const defs: SourceDef[] = [
  {
    id: 'fred', name: 'FRED (CSV)', publisher: 'Federal Reserve Bank of St. Louis', category: 'economy', access: 'free',
    purpose: { de: 'Aktienindizes, Öl, Erdgas Henry Hub, Kupfer, Aluminium und US-Stahlpreisindex', en: 'Stock indices, oil, Henry Hub gas, copper, aluminium and US steel price index' },
    homepage: 'https://fred.stlouisfed.org/', docsUrl: 'https://fred.stlouisfed.org/docs/api/fred/', termsUrl: FRED_TERMS,
    license: 'FRED-Nutzungsbedingungen; Reihen mit Rechten Dritter (S&P Dow Jones Indices, Nasdaq, Nikkei) nur persönlich und nichtkommerziell',
    attribution: 'Quelle: FRED, Federal Reserve Bank of St. Louis',
    accessNote: {
      de: 'Ohne Schlüssel über fredgraph.csv. Tageswerte erscheinen am Folgetag, Monatsreihen mit mehreren Wochen Verzögerung; abgerufen wird höchstens alle 3 Stunden je Reihe, Monatsreihen einmal am Tag. Der S&P 500 reicht bei FRED nur 10 Jahre zurück. Gesperrt für Programme (geprüft 18. und 19.12.2026): Akamai antwortet auf fredgraph.csv mit HTTP 403 „Access Denied", die Verbindung des Kerns bleibt ohne Antwort (auch über HTTP/1.1). Das wird nicht umgangen. Die App versucht es mit 12 s Zeitlimit ohne Wiederholung und ruft nach einer Sperre 6 Stunden lang nichts ab (Zustand „Vom Anbieter gesperrt", auch nach einem Neustart); der Verbindungstest versucht es sofort. Mit eigenem kostenlosem Schlüssel („fred", Quelle „FRED API" einschalten) laufen alle FRED-Reihen über die offizielle API.',
      en: 'No key, via fredgraph.csv. Daily values appear the next day, monthly series several weeks later; each series is requested at most every 3 hours, monthly series once a day. FRED only has 10 years of the S&P 500. Blocked for programs (checked 18 and 19 Dec 2026): Akamai answers fredgraph.csv with HTTP 403 "Access Denied", the core\'s connection gets no answer (also over HTTP/1.1). This is not bypassed. The app tries with a 12 s time limit without retry and after a block requests nothing for 6 hours (state "Blocked by provider", also after a restart); the connection test tries immediately. With your own free key ("fred", enable source "FRED API") all FRED series use the official API.',
    },
    intervalSec: 3 * 3600, minIntervalSec: 600, timeoutMs: FRED_CSV_TIMEOUT_MS,
    async test() {
      const { data } = await fetchFredCsv('SP500', 'business-daily', { from: isoDay(Date.now() - 14 * DAY), cacheTtlSec: 0, force: true });
      return counted(data.points.length, { de: 'Tageswerte S&P 500', en: 'S&P 500 daily values' }, { de: ' (letzte 14 Tage)', en: ' (last 14 days)' });
    },
  },
  {
    id: 'fred-api', name: 'FRED API', publisher: 'Federal Reserve Bank of St. Louis', category: 'economy', access: 'key', secrets: ['fred'],
    purpose: { de: 'FRED-Reihen über die offizielle API und Zeitpunkt der letzten Aktualisierung (optional, mit Schlüssel)', en: 'FRED series via the official API and time of the last update (optional, with key)' },
    homepage: 'https://fred.stlouisfed.org/docs/api/api_key.html', docsUrl: 'https://fred.stlouisfed.org/docs/api/fred/series_observations.html', termsUrl: FRED_TERMS,
    license: 'FRED-API-Nutzungsbedingungen', attribution: 'Quelle: FRED, Federal Reserve Bank of St. Louis',
    accessNote: {
      de: 'Optional, aber ohne sie gibt es derzeit keine FRED-Reihen: Die CSV-Dateien sperrt FRED für Programme (Quelle „FRED (CSV)"). Mit kostenlosem Schlüssel (Konto bei FRED, als „fred" hinterlegen, Quelle einschalten) holt die App die Werte über series/observations und zeigt, wann FRED die Reihe zuletzt aktualisiert hat. Ohne Schlüssel antwortet die API mit HTTP 400 „api_key is not set" (19.12.2026), ist also erreichbar. Antwortformat nach Dokumentation, mit Schlüssel nicht geprüft. Grenze laut Dokumentation 120 Abrufe je Minute.',
      en: 'Optional, but without it there are currently no FRED series: FRED blocks the CSV files for programs (source "FRED (CSV)"). With a free key (FRED account, stored as "fred", source enabled) the app fetches the values via series/observations and shows when FRED last updated the series. Without a key the API answers HTTP 400 "api_key is not set" (19 Dec 2026), so it is reachable. Response format per documentation, not verified with a key. Limit per documentation 120 requests per minute.',
    },
    intervalSec: DAY_SEC, minIntervalSec: 60, timeoutMs: 20_000,
    async test() {
      const { data } = await fetchFredInfo('SP500', { cacheTtlSec: 0 });
      return { ok: true, count: 1, message: tr(`S&P 500 zuletzt aktualisiert: ${data.lastUpdated ? new Date(data.lastUpdated).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'unbekannt'}`, `S&P 500 last updated: ${data.lastUpdated ? new Date(data.lastUpdated).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'unknown'}`) };
    },
  },
  {
    id: 'ecb-data', name: 'EZB-Datenportal', publisher: 'Europäische Zentralbank', category: 'economy', access: 'free',
    purpose: { de: 'Referenzkurse des Euro und HICP-Inflationsraten (Ersatz für Eurostat)', en: 'Euro reference rates and HICP inflation rates (fallback for Eurostat)' },
    homepage: 'https://data.ecb.europa.eu/', docsUrl: 'https://data.ecb.europa.eu/help/api/overview', termsUrl: 'https://www.ecb.europa.eu/services/disclaimer/html/index.en.html',
    license: 'Freie Weiterverwendung mit Quellenangabe (EZB)', attribution: 'Quelle: Europäische Zentralbank (EZB-Datenportal)',
    accessNote: {
      de: 'Ohne Schlüssel. Referenzkurse an TARGET-Geschäftstagen gegen 16 Uhr MEZ, keine Werte an Wochenenden und Feiertagen. Die HICP-Reihen stehen seit 2026 im Datenfluss HICP (der alte Fluss ICP endet 2025-12). Eine Abrufgrenze nennt die EZB nicht.',
      en: 'No key. Reference rates on TARGET business days around 16:00 CET, none on weekends and holidays. HICP series are in flow HICP since 2026 (the old ICP flow ends 2025-12). The ECB states no request limit.',
    },
    intervalSec: 3 * 3600, minIntervalSec: 300, timeoutMs: 45_000,
    async test() {
      const { data } = await fetchEcbFxLatest({ cacheTtlSec: 0 });
      const usd = data.filter((r) => r.currency === 'USD' && r.value != null).at(-1);
      return { ok: true, count: data.length, message: tr(`${data.length} Kurse empfangen${usd ? `, EUR/USD ${usd.value} (${usd.period})` : ''}`, `${data.length} rates received${usd ? `, EUR/USD ${usd.value} (${usd.period})` : ''}`) };
    },
  },
  {
    id: 'frankfurter', name: 'Frankfurter', publisher: 'Frankfurter (Open Source, Daten der EZB)', category: 'economy', access: 'free',
    purpose: { de: `${EXR.de}, Ersatz bei Ausfall des EZB-Portals`, en: `${EXR.en}, fallback when the ECB portal fails` },
    homepage: 'https://frankfurter.dev/', docsUrl: 'https://frankfurter.dev/', license: 'Open Source (MIT); Daten der EZB mit Quellenangabe',
    attribution: 'Kurse: Europäische Zentralbank, über frankfurter.dev',
    accessNote: {
      de: 'Ohne Schlüssel. Gibt die Referenzkurse der EZB unverändert weiter; nur Ersatz, wenn das EZB-Portal nicht antwortet. Eine Abrufgrenze ist nicht genannt.',
      en: 'No key. Passes on the ECB reference rates unchanged; used only as a fallback when the ECB portal does not answer. No request limit stated.',
    },
    intervalSec: 3 * 3600, minIntervalSec: 300, timeoutMs: 20_000,
    async test() {
      const { data } = await fetchFrankfurter('USD', { cacheTtlSec: 0 });
      const last = data.points.at(-1);
      return { ok: true, count: data.points.length, message: last ? tr(`EUR/USD ${last.v} (${last.period})`, `EUR/USD ${last.v} (${last.period})`) : tr('Antwort gültig, kein Kurs', 'Valid answer, no rate') };
    },
  },
  {
    id: 'worldbank-commodities', name: 'Weltbank Pink Sheet', publisher: 'Weltbank (Commodity Markets)', category: 'economy', access: 'free',
    purpose: { de: 'Monatliche Rohstoffpreise: Gold, Silber, Erdgas Europa, Eisenerz', en: 'Monthly commodity prices: gold, silver, natural gas Europe, iron ore' },
    homepage: WB_COMMODITY_PAGE, docsUrl: WB_COMMODITY_PAGE, termsUrl: 'https://www.worldbank.org/en/about/legal/terms-of-use-for-datasets',
    license: 'CC BY 4.0 (Weltbank)', attribution: 'World Bank Commodity Price Data (The Pink Sheet), CC BY 4.0',
    accessNote: {
      de: 'Ohne Schlüssel. Monatsdurchschnitte, keine Tageskurse; die Weltbank veröffentlicht sie Anfang des Folgemonats (Datei vom 02.12.2026 im Bericht D). Der Pfad der Excel-Datei ändert sich jeden Monat und wird von der Seite „Commodity Markets" gelesen. Tageskurse für Gold und Silber gibt es ohne Schlüssel nur inoffiziell (Entscheidung 1: nicht verwenden).',
      en: 'No key. Monthly averages, no daily prices; the World Bank publishes them early in the following month (file of 2 Dec 2026 in report D). The path of the Excel file changes monthly and is read from the "Commodity Markets" page. Daily gold and silver prices are only available unofficially without a key (decision 1: not used).',
    },
    intervalSec: 7 * DAY_SEC, minIntervalSec: 3600, timeoutMs: 90_000,
    async test() {
      const { data } = await fetchPinkSheetPath({ cacheTtlSec: 0 });
      return { ok: true, count: 1, message: tr(`Monatsdatei gefunden: ${data.split('/').pop()}`, `Monthly file found: ${data.split('/').pop()}`) };
    },
  },
  {
    id: 'twelvedata', name: 'Twelve Data', publisher: 'Twelve Data', category: 'economy', access: 'key', secrets: ['twelvedata'],
    purpose: { de: 'EUR/USD stündlich (optional, mit eigenem Schlüssel)', en: 'EUR/USD hourly (optional, own key)' },
    homepage: 'https://twelvedata.com/', docsUrl: 'https://twelvedata.com/docs', termsUrl: 'https://twelvedata.com/terms', license: 'Nutzungsbedingungen von Twelve Data',
    attribution: 'Daten: Twelve Data', dailyQuota: 800,
    accessNote: {
      de: 'Optional, kostenloser Schlüssel nach Anmeldung (als „twelvedata" hinterlegen). Laut Dokumentation 8 Abrufe je Minute und 800 am Tag; Indizes wie der DAX sind in der Gratisstufe nicht enthalten. Ohne Schlüssel HTTP 401 (Bericht D). Antwortformat nicht mit Schlüssel geprüft.',
      en: 'Optional, free key after sign-up (store as "twelvedata"). Per documentation 8 requests per minute and 800 per day; indices such as the DAX are not in the free tier. Without a key HTTP 401 (report D). Response format not verified with a key.',
    },
    intervalSec: 3600, minIntervalSec: 120, timeoutMs: 20_000,
    async test() {
      const { data } = await fetchTwelveData('EUR/USD', 2, { cacheTtlSec: 0 });
      return counted(data.points.length, { de: 'Stundenwerte EUR/USD', en: 'EUR/USD hourly values' });
    },
  },
  unavailableSource({
    id: 'yahoo-finance', name: 'Yahoo Finance (inoffiziell)', publisher: 'Yahoo', homepage: 'https://finance.yahoo.com/', license: 'Nutzungsbedingungen von Yahoo',
    category: 'economy', purpose: { de: 'DAX, Indizes, Gold und Silber täglich', en: 'DAX, indices, gold and silver daily' },
    note: {
      de: 'Nicht verwendet (Entscheidung 1 des Nutzers). Die Schnittstelle ist inoffiziell, die Bedingungen verbieten automatischen Abruf, und sie drosselt nach wenigen Abrufen mit HTTP 429 (Bericht D).',
      en: 'Not used (user decision 1). The interface is unofficial, the terms forbid automated access, and it throttles with HTTP 429 after a few requests (report D).',
    },
  }),
  unavailableSource({
    id: 'stooq', name: 'Stooq', publisher: 'Stooq', homepage: 'https://stooq.com/', license: 'Nicht geprüft', category: 'economy',
    purpose: { de: 'DAX und Indizes als CSV', en: 'DAX and indices as CSV' },
    note: {
      de: 'Gesperrt: Stooq zeigt Programmen eine JavaScript-Prüfung („verify your browser") statt Daten (Bericht D). Prüfungen werden nicht umgangen.',
      en: 'Blocked: Stooq shows programs a JavaScript check ("verify your browser") instead of data (report D). Checks are not bypassed.',
    },
  }),
  unavailableSource({
    id: 'bundesbank', name: 'Bundesbank Zeitreihen', publisher: 'Deutsche Bundesbank', homepage: 'https://api.statistiken.bundesbank.de/',
    license: 'Frei mit Quellenangabe (laut Bundesbank)', category: 'economy', purpose: { de: 'Wechselkurse, Gold, Kapitalmarkt', en: 'Exchange rates, gold, capital markets' },
    note: {
      de: 'Gesperrt: Die API antwortet Programmen mit einer „Enodia"-Prüfseite (HTTP 400) statt Daten (Bericht D). Prüfungen werden nicht umgangen; Wechselkurse kommen deshalb von der EZB.',
      en: 'Blocked: the API answers programs with an "Enodia" check page (HTTP 400) instead of data (report D). Checks are not bypassed; exchange rates therefore come from the ECB.',
    },
  }),
  unavailableSource({
    id: 'lbma', name: 'LBMA Preise', publisher: 'London Bullion Market Association', homepage: 'https://www.lbma.org.uk/prices-and-data',
    license: 'Lizenzpflichtig', category: 'economy', purpose: { de: 'Gold- und Silberpreis täglich', en: 'Gold and silver price daily' },
    note: {
      de: 'Gesperrt und lizenzpflichtig: HTTP 403 (Cloudflare) für Programme, die Preisdaten der LBMA sind lizenziert (Bericht D). FRED führt den LBMA-Goldpreis nicht mehr (HTTP 404). Gold und Silber kommen monatlich von der Weltbank.',
      en: 'Blocked and licensed: HTTP 403 (Cloudflare) for programs, LBMA price data is licensed (report D). FRED no longer carries the LBMA gold price (HTTP 404). Gold and silver come monthly from the World Bank.',
    },
  }),
  unavailableSource({
    id: 'alphavantage', name: 'Alpha Vantage', publisher: 'Alpha Vantage', homepage: 'https://www.alphavantage.co/', license: 'Nutzungsbedingungen von Alpha Vantage',
    category: 'economy', purpose: { de: 'Aktien- und Rohstoffkurse', en: 'Stock and commodity prices' },
    note: {
      de: `${NO_INDEX.de} Alpha Vantage braucht einen Schlüssel (laut Dokumentation 25 Abrufe am Tag); dafür ist kein Schlüsselplatz im Kern angelegt, und Indizes wie der DAX sind nicht geprüft.`,
      en: `${NO_INDEX.en} Alpha Vantage needs a key (per documentation 25 requests per day); there is no key slot in the core for it, and indices such as the DAX are not verified.`,
    },
  }),
  unavailableSource({
    id: 'finnhub', name: 'Finnhub', publisher: 'Finnhub', homepage: 'https://finnhub.io/', license: 'Nutzungsbedingungen von Finnhub', category: 'economy',
    purpose: { de: 'Aktienkurse', en: 'Stock prices' },
    note: {
      de: 'Braucht einen Schlüssel (HTTP 401 ohne, Bericht D); Indizes und Devisen sind laut Dokumentation überwiegend kostenpflichtig. Kein Schlüsselplatz im Kern, keine bezahlten Dienste (Vorgabe des Nutzers).',
      en: 'Needs a key (HTTP 401 without, report D); indices and forex are mostly paid per documentation. No key slot in the core, no paid services (user requirement).',
    },
  }),
  unavailableSource({
    id: 'fmp', name: 'Financial Modeling Prep', publisher: 'Financial Modeling Prep', homepage: 'https://site.financialmodelingprep.com/', license: 'Nutzungsbedingungen von FMP',
    category: 'economy', purpose: { de: 'Aktien- und Indexkurse', en: 'Stock and index prices' },
    note: {
      de: 'Braucht einen Schlüssel (HTTP 401 ohne, Bericht D); die Gratisstufe deckt laut Dokumentation nur wenige Kennungen ab. Kein Schlüsselplatz im Kern, keine bezahlten Dienste (Vorgabe des Nutzers).',
      en: 'Needs a key (HTTP 401 without, report D); per documentation the free tier covers only a few symbols. No key slot in the core, no paid services (user requirement).',
    },
  }),
];
export default defs;
