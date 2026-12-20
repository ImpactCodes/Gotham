/**
 * Handel und Verkehrswege (Anforderungen 27 und 07.6, Bericht D Abschnitte 3 und 4): Jahreshandel über die öffentliche Vorschau
 * von UN Comtrade (ohne Schlüssel), Durchfahrten an Handelsengpässen aus IMF PortWatch und Schienennetz-Kacheln von
 * OpenRailwayMap. PortWatch ist bereits als Quelle `imf-portwatch` in `maritime.source.ts` angelegt; die Abrufe hier laufen über
 * dieselbe Quelle, es gibt keine zweite Definition.
 */
import { tr } from '@/core/i18n';
import { fetchSource, SourceError, type SourceResult } from '@/core/source';
import type { SourceDef } from '@/core/types';
import { DAY_SEC, unavailableSource } from '@/modules/economy/logic/defs';
import {
  parseChokepointDays, parseChokepoints, parseComtradePartners, parseComtradeTotals, type Parsed,
} from '@/modules/economy/logic/parse';
import type { Chokepoint, ChokepointDay, TradePartner } from '@/modules/economy/logic/types';

const COMTRADE = 'https://comtradeapi.un.org/public/v1';
const PORTWATCH = 'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services';
export const RAIL_TILES = 'https://tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png';
/** Kennung von IMF PortWatch (definiert in `maritime.source.ts`) */
export const PORTWATCH_SOURCE = 'imf-portwatch';

export interface FetchOptions { signal?: AbortSignal; cacheTtlSec?: number }

/** M49-Ländercode, wie UN Comtrade ihn verwendet (276 = Deutschland) */
const m49 = (n: number) => {
  if (!Number.isInteger(n) || n < 0 || n > 999) throw new RangeError(`Ungültiger Ländercode: ${n}`);
  return n;
};
const years = (list: number[]) => {
  const ok = [...new Set(list.map(Math.trunc))].filter((y) => y >= 1962 && y <= 2100).sort((a, b) => a - b);
  if (!ok.length || ok.length > 12) throw new RangeError('1 bis 12 Jahre je Reihe');
  return ok;
};

/* ── UN Comtrade (Vorschau) ───────────────────────────────────────────── */
const totalsUrl = (reporter: number, flow: 'X' | 'M', year: number) =>
  `${COMTRADE}/preview/C/A/HS?reporterCode=${reporter}&period=${year}&cmdCode=TOTAL&flowCode=${flow === 'M' ? 'M' : 'X'}&partnerCode=0`;

/**
 * Alle Abrufe der Comtrade-Vorschau laufen nacheinander, auch aus verschiedenen Ansichten (Ausfuhr, Einfuhr, Handelspartner):
 * Gleichzeitige Abrufe beantwortet die Vorschau mit HTTP 429 (U10, 19.12.2026), obwohl der Kern höchstens einen je Sekunde startet.
 * Wer abbricht, bevor er dran ist, verlässt die Schlange, ohne die Reihenfolge der anderen zu ändern.
 */
let comtradeTail: Promise<void> = Promise.resolve();
async function comtradeTurn<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const before = comtradeTail;
  let release!: () => void;
  comtradeTail = new Promise<void>((resolve) => { release = resolve; });
  try {
    await new Promise<void>((resolve, reject) => {
      const stop = () => reject(new DOMException('Aborted', 'AbortError'));
      if (signal?.aborted) return stop();
      signal?.addEventListener('abort', stop, { once: true });
      before.then(() => { signal?.removeEventListener('abort', stop); resolve(); });
    });
    return await run();
  } finally {
    void before.then(release);
  }
}
/** Für Tests */
export const resetComtradeQueue = () => { comtradeTail = Promise.resolve(); };

const comtradeFetch = <T>(req: Parameters<typeof fetchSource<T>>[1]): Promise<SourceResult<T>> =>
  comtradeTurn(() => fetchSource('comtrade-preview', req), req.signal);

/**
 * Jahressummen der Ausfuhr (X) oder Einfuhr (M) eines Landes gegenüber der Welt, US-Dollar. Die Vorschau nimmt nur **einen** Zeitraum je
 * Abruf (Live-Prüfung 18.12.2026: HTTP 400 „Maximum number of periods for preview is 1"), deshalb ein Abruf je Jahr, nacheinander;
 * jedes Jahr hat seinen eigenen Cache-Eintrag. Scheitert ein Jahr, scheitert die Reihe mit dessen Fehler (keine Lücke ohne Grund).
 */
export async function fetchComtradeTotals(reporter: number, flow: 'X' | 'M', list: number[], opts: FetchOptions = {}): Promise<SourceResult<Parsed>> {
  const code = m49(reporter);
  const results: SourceResult<Parsed>[] = [];
  for (const year of years(list)) {
    results.push(await comtradeFetch<Parsed>({
      url: totalsUrl(code, flow, year), expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? DAY_SEC, timeoutMs: 45_000,
      validate: (b) => parseComtradeTotals(b, flow),
    }));
  }
  const last = results.at(-1)!;
  const stale = results.find((r) => r.stale);
  return {
    ...last,
    data: {
      points: results.flatMap((r) => r.data.points).sort((a, b) => a.t - b.t),
      missing: results.flatMap((r) => r.data.missing),
    },
    fetchedAt: Math.min(...results.map((r) => r.fetchedAt)),
    stale: !!stale,
    staleReason: stale?.staleReason,
  };
}

/** Handelspartner eines Jahres, größte zuerst (Vorschau: höchstens 500 Zeilen) */
export const fetchComtradePartners = (reporter: number, flow: 'X' | 'M', year: number, opts: FetchOptions = {}): Promise<SourceResult<TradePartner[]>> => {
  const url = `${COMTRADE}/preview/C/A/HS?reporterCode=${m49(reporter)}&period=${years([year])[0]}&cmdCode=TOTAL&flowCode=${flow === 'M' ? 'M' : 'X'}&includeDesc=true`;
  return comtradeFetch<TradePartner[]>({
    url, expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? DAY_SEC, timeoutMs: 45_000, validate: (b) => parseComtradePartners(b, flow),
  });
};

/* ── IMF PortWatch: Handelsengpässe ───────────────────────────────────── */
const DAILY_FIELDS = 'date,year,month,day,portid,portname,n_total,n_tanker,n_container,n_dry_bulk,n_general_cargo,n_roro,n_cargo,capacity';

/** Verzeichnis der Engpässe (Suezkanal = chokepoint1, Panamakanal = chokepoint2, …) */
export const fetchChokepoints = (opts: FetchOptions = {}): Promise<SourceResult<{ list: Chokepoint[]; more: boolean }>> =>
  fetchSource(PORTWATCH_SOURCE, {
    url: `${PORTWATCH}/PortWatch_chokepoints_database/FeatureServer/0/query?where=1%3D1&outFields=portid,portname,lat,lon,vessel_count_total&resultRecordCount=500&returnGeometry=false&f=json`,
    expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? DAY_SEC, timeoutMs: 60_000, validate: (b) => parseChokepoints(b),
  });

/** Die jüngsten Tageswerte aller Engpässe (neueste zuerst), für Lagebild und Vergleich der letzten Wochen */
export const fetchRecentChokepointDays = (count = 1000, opts: FetchOptions = {}): Promise<SourceResult<{ days: ChokepointDay[]; more: boolean }>> =>
  fetchSource(PORTWATCH_SOURCE, {
    url: `${PORTWATCH}/Daily_Chokepoints_Data/FeatureServer/0/query?where=1%3D1&outFields=${DAILY_FIELDS}&orderByFields=date%20DESC&resultRecordCount=${Math.max(1, Math.min(2000, Math.trunc(count)))}&returnGeometry=false&f=json`,
    expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 6 * 3600, timeoutMs: 60_000, validate: (b) => parseChokepointDays(b),
  });

/** Alle Tageswerte eines Engpasses ab `fromYear`, Seite für Seite (höchstens 10 Seiten zu 2000) */
export async function fetchChokepointHistory(portId: string, fromYear: number, opts: FetchOptions = {}): Promise<{ days: ChokepointDay[]; fetchedAt: number; stale: boolean }> {
  if (!/^chokepoint\d{1,3}$/.test(portId)) throw new RangeError(`Ungültige Engpass-Kennung: ${portId}`);
  const where = encodeURIComponent(`portid='${portId}' AND year>=${Math.trunc(fromYear)}`);
  const days: ChokepointDay[] = [];
  let offset = 0, fetchedAt = Infinity, stale = false;
  for (let page = 0; page < 10; page++) {
    const r = await fetchSource(PORTWATCH_SOURCE, {
      url: `${PORTWATCH}/Daily_Chokepoints_Data/FeatureServer/0/query?where=${where}&outFields=${DAILY_FIELDS}&orderByFields=date%20ASC&resultOffset=${offset}&resultRecordCount=2000&returnGeometry=false&f=json`,
      expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 6 * 3600, timeoutMs: 60_000, validate: (b) => parseChokepointDays(b),
    });
    days.push(...r.data.days);
    fetchedAt = Math.min(fetchedAt, r.fetchedAt);
    stale ||= r.stale;
    if (!r.data.more) return { days, fetchedAt, stale };
    offset += r.data.read;
  }
  throw new SourceError('bad_payload', PORTWATCH_SOURCE, tr('Mehr als 10 Seiten Tageswerte: Antwort unplausibel.', 'More than 10 pages of daily values: implausible response.'));
}

/* ── OpenRailwayMap ───────────────────────────────────────────────────── */
/** Prüft beim Einschalten der Ebene eine Kachel über den Kern (Plan, Risiken: der Server antwortete einmal 200, einmal 403) */
export async function checkRailTiles(opts: FetchOptions = {}): Promise<number> {
  const { data } = await fetchSource('openrailwaymap', {
    url: RAIL_TILES.replace('{z}', '5').replace('{x}', '16').replace('{y}', '10'), expect: 'bytes', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 3600,
    validate: (b: Uint8Array) => {
      if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) throw new Error('kein PNG');
      return b.length;
    },
  });
  return data;
}

/* ── Definitionen ─────────────────────────────────────────────────────── */
const defs: SourceDef[] = [
  {
    id: 'comtrade-preview', name: 'UN Comtrade (Vorschau)', publisher: 'Vereinte Nationen, Statistikabteilung', category: 'economy', access: 'free',
    purpose: { de: 'Jahreswerte von Aus- und Einfuhr und die größten Handelspartner', en: 'Annual exports and imports and the largest trading partners' },
    homepage: 'https://comtradeplus.un.org/', docsUrl: 'https://comtradedeveloper.un.org/', termsUrl: 'https://uncomtrade.org/docs/policy-on-use-and-dissemination/',
    license: 'UN-Comtrade-Nutzungsbedingungen (frei mit Quellenangabe)', attribution: 'Quelle: UN Comtrade Database, United Nations',
    accessNote: {
      de: 'Ohne Schlüssel nur die öffentliche Vorschau: höchstens 500 Zeilen je Abruf, Jahreswerte. Länder melden mit ein bis zwei Jahren Verzögerung. Die vollständige API braucht einen Abonnementschlüssel (HTTP 401, Bericht D).',
      en: 'Without a key only the public preview: at most 500 rows per request, annual values. Countries report one to two years late. The full API needs a subscription key (HTTP 401, report D).',
    },
    intervalSec: 7 * DAY_SEC, minIntervalSec: 3600, timeoutMs: 45_000,
    async test() {
      const { data } = await fetchComtradeTotals(276, 'X', [2023], { cacheTtlSec: 0 });
      const p = data.points[0];
      return { ok: true, count: data.points.length, message: p ? tr(`Ausfuhr Deutschland 2023: ${(p.v / 1e9).toFixed(1)} Mrd. US-$`, `Exports Germany 2023: USD ${(p.v / 1e9).toFixed(1)} bn`) : tr('Antwort gültig, kein Wert', 'Valid answer, no value') };
    },
  },
  {
    id: 'openrailwaymap', name: 'OpenRailwayMap', publisher: 'OpenRailwayMap', category: 'infrastructure', access: 'free',
    purpose: { de: 'Schienennetz weltweit als Kartenkacheln (öffentliche Verkehrsverbindungen)', en: 'Railway network worldwide as map tiles (public transport links)' },
    homepage: 'https://www.openrailwaymap.org/', docsUrl: 'https://wiki.openstreetmap.org/wiki/OpenRailwayMap/API', license: 'Daten ODbL (OpenStreetMap), Kacheln CC BY-SA 2.0',
    attribution: 'Daten © OpenStreetMap contributors, Kacheln: OpenRailwayMap (CC BY-SA 2.0)',
    accessNote: {
      de: 'Ohne Schlüssel. Die Kacheln lädt der Webview; beim Einschalten prüft die App eine Kachel über den Kern. Der Server verlangt eine erkennbare Programmkennung und antwortete bei der Prüfung einmal mit 200, einmal mit 403 (Bericht D, Plan); deshalb ist die Ebene standardmäßig aus. Gemeinschaftsdaten, keine Fahrpläne.',
      en: 'No key. The webview loads the tiles; when switched on, the app checks one tile via the core. The server requires an identifiable client and answered once with 200, once with 403 during verification (report D, plan); the layer is therefore off by default. Community data, no timetables.',
    },
    intervalSec: DAY_SEC, minIntervalSec: 60, timeoutMs: 15_000,
    async test() {
      const bytes = await checkRailTiles({ cacheTtlSec: 0 });
      return { ok: true, count: 1, message: tr(`Kachelserver antwortet (${bytes} Bytes)`, `Tile server answers (${bytes} bytes)`) };
    },
  },
  unavailableSource({
    id: 'comtrade-api', name: 'UN Comtrade (vollständige API)', publisher: 'Vereinte Nationen, Statistikabteilung', homepage: 'https://comtradedeveloper.un.org/',
    license: 'UN-Comtrade-Nutzungsbedingungen', category: 'economy', purpose: { de: 'Monatlicher Warenhandel nach Warengruppen und Partnern', en: 'Monthly goods trade by commodity and partner' },
    note: {
      de: 'Braucht einen Abonnementschlüssel (kostenlose Stufe laut Dokumentation 500 Abrufe am Tag; ohne Schlüssel HTTP 401, Bericht D). Im Kern ist dafür kein Schlüsselplatz angelegt; genutzt wird die öffentliche Vorschau.',
      en: 'Needs a subscription key (free tier per documentation 500 requests per day; without a key HTTP 401, report D). The core has no key slot for it; the public preview is used instead.',
    },
  }),
  unavailableSource({
    id: 'wto-api', name: 'WTO Timeseries', publisher: 'Welthandelsorganisation', homepage: 'https://apiportal.wto.org/', license: 'WTO-Nutzungsbedingungen',
    category: 'economy', purpose: { de: 'Handels- und Zollindikatoren', en: 'Trade and tariff indicators' },
    note: {
      de: 'Braucht einen Abonnementschlüssel (HTTP 401 „missing subscription key", Bericht D). Im Kern ist dafür kein Schlüsselplatz angelegt.',
      en: 'Needs a subscription key (HTTP 401 "missing subscription key", report D). The core has no key slot for it.',
    },
  }),
];
export default defs;
