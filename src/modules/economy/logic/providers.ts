/**
 * Anbieter je Reihe: welche Quelle in welcher Reihenfolge, für welche Zeiträume, mit welcher Auflösung.
 * Jeder Anbieter liefert die Werte ab einem Startfenster; den Zuschnitt auf den Zeitraum übernimmt `series.ts`.
 */
import { isAbort, SourceError, useSources, type SourceResult } from '@/core/source';
import { DE_LU, fetchEnergyChartsPrice, fetchEntsoePrices, fetchSmardChunk, fetchSmardIndex, SMARD_FREQUENCY, SMARD_PRICE_FILTER, type SmardResolution } from '@/sources/energy.source';
import {
  fetchEcbFx, fetchFredCsv, fetchFredInfo, fetchFredObservations, fetchFrankfurter, fetchPinkSheet, fetchTwelveData, fredBlock, type FxCurrency,
} from '@/sources/markets.source';
import { fetchEcbHicp, fetchEurostatHicp, fetchImfIndicator, fetchWorldBankIndicator } from '@/sources/statistics.source';
import { fetchChokepointHistory, fetchComtradeTotals } from '@/sources/trade.source';
import { chokepointPoints, ecbPoints, pinkSheetSeries, type Parsed } from './parse';
import { addMonths, addYears, DAY, isoDay, periodOf } from './period';
import type { Fetched, Frequency, Point, Range } from './types';

/** Startfenster: kurze Zeiträume, bis fünf Jahre, ganze Historie. Ein breiteres Fenster deckt engere ab. */
export type Window = 'short' | 'recent' | 'max';
export const WINDOWS: readonly Window[] = ['short', 'recent', 'max'];
export const windowFor = (r: Range): Window => (r === 'MAX' ? 'max' : r === '1Y' || r === '5Y' ? 'recent' : 'short');
/** Fenster reichen über den Zeitraum hinaus: Verzögerung der Daten und Vorwert für die Veränderung */
export function windowStart(w: Window, now: number): number | null {
  return w === 'short' ? addMonths(now, -6) : w === 'recent' ? addYears(now, -7) : null;
}

export interface ProviderContext {
  range: Range; window: Window; from: number | null; now: number; signal?: AbortSignal; ttlSec: number;
  /** vom Nutzer ausgelöstes Neuladen: Anbieter dürfen einen Rückzug nach einer Sperre einmal überspringen */
  fresh?: boolean;
}

export interface Provider {
  sourceId: string;
  /** nur diese Zeiträume; ohne Angabe alle */
  ranges?: readonly Range[];
  /** true: Ergebnis hängt nur vom Startfenster ab · false: eigener Abruf je Zeitraum (Auflösung wechselt) */
  windowed: boolean;
  fetch(ctx: ProviderContext): Promise<Fetched>;
}

/** Quelle ist aktiv und hat ihre Schlüssel; unbekannter Zustand (noch nicht geladen) zählt als nutzbar */
export function sourceUsable(id: string): boolean {
  const s = useSources.getState().byId[id];
  return !s || (s.enabled && !s.missingSecrets.length);
}

const fetched = <T>(r: SourceResult<T>, p: Parsed, resolution: Frequency, providerUpdatedAt: number | null = null): Fetched => ({
  points: p.points, missing: p.missing, resolution, fetchedAt: r.fetchedAt, stale: r.stale,
  staleReason: r.staleReason, providerUpdatedAt,
});

/* ── FRED ─────────────────────────────────────────────────────────────── */
/**
 * Mit Schlüssel „fred" (Quelle „FRED API" aktiv) der offizielle Weg über die API, sonst fredgraph.csv. Die CSV-Dateien sperrt
 * FRED für Programme (siehe `markets.source.ts`); scheitert die API, wird die CSV nur versucht, wenn kein Rückzug läuft.
 */
export const fred = (fredId: string, f: Frequency): Provider => ({
  sourceId: 'fred', windowed: true,
  async fetch(ctx) {
    const from = ctx.from != null ? isoDay(ctx.from) : null;
    const api = useSources.getState().byId['fred-api'];
    let apiError: unknown = null;
    if (api?.enabled && !api.missingSecrets.length) {
      try {
        const r = await fetchFredObservations(fredId, f, { from, signal: ctx.signal, cacheTtlSec: ctx.ttlSec });
        let updated: number | null = null;
        // Aktualisierungszeitpunkt bei FRED; ein Fehler dort kostet nur diese Angabe
        try {
          updated = (await fetchFredInfo(fredId, { signal: ctx.signal })).data.lastUpdated;
        } catch (e) {
          if (isAbort(e)) throw e;
        }
        return { ...fetched(r, r.data, f, updated), sourceId: 'fred-api' };
      } catch (e) {
        if (isAbort(e)) throw e;
        apiError = e;
      }
      // Ersatz über die CSV nur ohne laufenden Rückzug; sonst zählt der Fehler der API (er sagt mehr über den Schlüssel)
      if (fredBlock()) throw apiError;
    }
    try {
      const r = await fetchFredCsv(fredId, f, { from, signal: ctx.signal, cacheTtlSec: ctx.ttlSec, force: ctx.fresh });
      return fetched(r, r.data, f);
    } catch (e) {
      if (isAbort(e) || apiError == null) throw e;
      throw apiError;
    }
  },
});

/* ── Wechselkurse ─────────────────────────────────────────────────────── */
export const ecbFx = (cur: FxCurrency): Provider => ({
  sourceId: 'ecb-data', windowed: true,
  async fetch(ctx) {
    const r = await fetchEcbFx({ from: ctx.from != null ? isoDay(ctx.from) : null, signal: ctx.signal, cacheTtlSec: ctx.ttlSec });
    return fetched(r, ecbPoints(r.data, (row) => row.currency === cur, 'business-daily'), 'business-daily');
  },
});

/** Erster Tag der EZB-Referenzkurse */
const EURO_START = Date.UTC(1999, 0, 4);
export const frankfurterFx = (cur: FxCurrency): Provider => ({
  sourceId: 'frankfurter', windowed: true,
  async fetch(ctx) {
    const r = await fetchFrankfurter(cur, { from: isoDay(ctx.from ?? EURO_START), signal: ctx.signal, cacheTtlSec: ctx.ttlSec });
    return fetched(r, r.data, 'business-daily');
  },
});

const TWELVE_COUNT: Partial<Record<Range, number>> = { '1D': 30, '1W': 24 * 8, '1M': 24 * 33 };
export const twelveData = (symbol: string): Provider => ({
  sourceId: 'twelvedata', windowed: false, ranges: ['1D', '1W', '1M'],
  async fetch(ctx) {
    const r = await fetchTwelveData(symbol, TWELVE_COUNT[ctx.range] ?? 30, { signal: ctx.signal, cacheTtlSec: ctx.ttlSec });
    return fetched(r, r.data, 'hour');
  },
});

/* ── Weltbank Pink Sheet ──────────────────────────────────────────────── */
export const pinkSheet = (match: { exact?: string; prefix?: string }): Provider => ({
  sourceId: 'worldbank-commodities', windowed: true,
  async fetch(ctx) {
    const s = await fetchPinkSheet({ signal: ctx.signal });
    const p = pinkSheetSeries(s.value, match);
    return { points: p.points, missing: p.missing, resolution: 'monthly', fetchedAt: s.fetchedAt, stale: s.stale, providerUpdatedAt: s.value.updated };
  },
});

/* ── Inflation ────────────────────────────────────────────────────────── */
export const eurostatHicp = (geo: string): Provider => ({
  sourceId: 'eurostat', windowed: true,
  async fetch(ctx) {
    const r = await fetchEurostatHicp(geo, { since: ctx.from != null ? periodOf(ctx.from, 'monthly') : null, signal: ctx.signal, cacheTtlSec: ctx.ttlSec });
    return fetched(r, r.data.byGeo[geo] ?? { points: [], missing: [] }, 'monthly', r.data.updated);
  },
});

export const ecbHicp = (area: string): Provider => ({
  sourceId: 'ecb-data', windowed: true,
  async fetch(ctx) {
    const r = await fetchEcbHicp(area, { since: ctx.from != null ? periodOf(ctx.from, 'monthly') : null, signal: ctx.signal, cacheTtlSec: ctx.ttlSec });
    return fetched(r, ecbPoints(r.data, (row) => (row.refArea ? row.refArea === area : row.key.split('.')[2] === area), 'monthly'), 'monthly');
  },
});

/* ── Strom ────────────────────────────────────────────────────────────── */
export const energyChartsPrice = (bzn: string): Provider => ({
  sourceId: 'energy-charts', windowed: false, ranges: ['1D', '1W'],
  async fetch(ctx) {
    const back = ctx.range === '1D' ? 2 : 8;
    const r = await fetchEnergyChartsPrice(bzn, isoDay(ctx.now - back * DAY), isoDay(ctx.now + DAY), { signal: ctx.signal, cacheTtlSec: ctx.ttlSec });
    return fetched(r, r.data, 'quarterhour');
  },
});

/** Auflösungen je Zeitraum in Vorzugsreihenfolge; genommen wird die erste mit höchstens `SMARD_MAX_CHUNKS` Abschnitten */
export const SMARD_PLAN: Record<Range, SmardResolution[]> = {
  '1D': ['quarterhour', 'hour'], '1W': ['quarterhour', 'hour'], '1M': ['hour', 'day'], '3M': ['day', 'week'],
  '1Y': ['day', 'week', 'month'], '5Y': ['week', 'month'], MAX: ['month', 'year'],
};
export const SMARD_MAX_CHUNKS = 16;

/** Beginn des benötigten Datenbereichs: Zeitraum plus ein Vorwert */
function smardFrom(range: Range, now: number): number {
  switch (range) {
    case '1D': return now - 2 * DAY;
    case '1W': return now - 8 * DAY;
    case '1M': return addMonths(now, -1) - 2 * DAY;
    case '3M': return addMonths(now, -3) - 7 * DAY;
    case '1Y': return addYears(now, -1) - 31 * DAY;
    case '5Y': return addYears(now, -5) - 62 * DAY;
    default: return -Infinity;
  }
}

export const smardPrice = (filter: number, area: string): Provider => ({
  sourceId: 'smard', windowed: false,
  async fetch(ctx) {
    const from = smardFrom(ctx.range, ctx.now);
    for (const res of SMARD_PLAN[ctx.range]) {
      const index = await fetchSmardIndex(filter, area, res, { signal: ctx.signal });
      const ts = index.data;
      if (!ts.length) continue;
      const first = Math.max(0, ts.findIndex((t, i) => (ts[i + 1] ?? Infinity) > from));
      const chunks = ts.slice(first);
      if (chunks.length > SMARD_MAX_CHUNKS) continue;
      const parts = await Promise.all(chunks.map((t) => fetchSmardChunk(filter, area, res, t, { signal: ctx.signal, cacheTtlSec: ctx.ttlSec })));
      const byT = new Map<number, Point>();
      const missing = new Set<string>();
      for (const p of parts) {
        for (const pt of p.data.points) byT.set(pt.t, pt);
        for (const m of p.data.missing) missing.add(m);
      }
      for (const pt of byT.values()) missing.delete(pt.period);
      const stalePart = parts.find((p) => p.stale);
      return {
        points: [...byT.values()].sort((a, b) => a.t - b.t), missing: [...missing].sort(), resolution: SMARD_FREQUENCY[res],
        fetchedAt: Math.min(...parts.map((p) => p.fetchedAt), index.fetchedAt), stale: !!stalePart || index.stale, staleReason: stalePart?.staleReason ?? index.staleReason,
      };
    }
    throw new SourceError('bad_payload', 'smard', `Zeitraum ${ctx.range} bräuchte mehr als ${SMARD_MAX_CHUNKS} Dateiabschnitte`);
  },
});

const ENTSOE_SPAN: Partial<Record<Range, number>> = { '1D': 2 * DAY, '1W': 8 * DAY, '1M': 33 * DAY };
export const entsoePrice = (eic: string): Provider => ({
  sourceId: 'entsoe', windowed: false, ranges: ['1D', '1W', '1M'],
  async fetch(ctx) {
    const day0 = Date.UTC(new Date(ctx.now).getUTCFullYear(), new Date(ctx.now).getUTCMonth(), new Date(ctx.now).getUTCDate());
    const r = await fetchEntsoePrices(eic, day0 - (ENTSOE_SPAN[ctx.range] ?? 2 * DAY), day0 + 2 * DAY, { signal: ctx.signal, cacheTtlSec: ctx.ttlSec });
    return fetched(r, r.data, r.data.resolution);
  },
});

/* ── Handel ───────────────────────────────────────────────────────────── */
export const comtradeTotal = (reporter: number, flow: 'X' | 'M'): Provider => ({
  sourceId: 'comtrade-preview', windowed: true,
  async fetch(ctx) {
    const last = new Date(ctx.now).getUTCFullYear() - 1;
    const n = ctx.window === 'max' ? 12 : 7;
    const r = await fetchComtradeTotals(reporter, flow, Array.from({ length: n }, (_, i) => last - n + 1 + i), { signal: ctx.signal, cacheTtlSec: ctx.ttlSec });
    return fetched(r, r.data, 'annual');
  },
});

/** PortWatch beginnt 2019 */
const PORTWATCH_FIRST_YEAR = 2019;
export const chokepoint = (portId: string): Provider => ({
  sourceId: 'imf-portwatch', windowed: true,
  async fetch(ctx) {
    const year = new Date(ctx.now).getUTCFullYear();
    const fromYear = ctx.window === 'short' ? year - 1 : ctx.window === 'recent' ? year - 7 : PORTWATCH_FIRST_YEAR;
    const r = await fetchChokepointHistory(portId, Math.max(PORTWATCH_FIRST_YEAR, fromYear), { signal: ctx.signal, cacheTtlSec: ctx.ttlSec });
    const p = chokepointPoints(r.days, portId);
    return { points: p.points, missing: p.missing, resolution: 'daily', fetchedAt: r.fetchedAt, stale: r.stale };
  },
});

/* ── Gesamtwirtschaft ─────────────────────────────────────────────────── */
export const worldBank = (iso3: string, indicator: string): Provider => ({
  sourceId: 'worldbank', windowed: true,
  async fetch(ctx) {
    const r = await fetchWorldBankIndicator(iso3, indicator, { signal: ctx.signal, cacheTtlSec: ctx.ttlSec });
    const rows = r.data.rows.filter((x) => x.iso3 === iso3);
    const points = rows.filter((x) => x.value != null).map((x) => ({ t: x.t, v: x.value!, period: x.year })).sort((a, b) => a.t - b.t);
    const first = points[0]?.period;
    // Jahre vor dem ersten Wert und nach dem letzten sind nicht „fehlend", sondern (noch) nicht erhoben
    const lastP = points.at(-1)?.period;
    const missing = rows.filter((x) => x.value == null && first && lastP && x.year > first && x.year < lastP).map((x) => x.year).sort();
    return fetched(r, { points, missing }, 'annual', r.data.lastUpdated);
  },
});

export const imf = (indicator: string, country: string): Provider => ({
  sourceId: 'imf-datamapper', windowed: true,
  async fetch(ctx) {
    // Jahre ab dem laufenden sind Prognosen des World Economic Outlook
    const r = await fetchImfIndicator(indicator, country, new Date(ctx.now).getUTCFullYear(), { signal: ctx.signal, cacheTtlSec: ctx.ttlSec });
    return fetched(r, r.data, 'annual');
  },
});

/** Anbieter je Reihe des Katalogs, erste = Hauptquelle */
export const PROVIDERS: Record<string, Provider[]> = {
  sp500: [fred('SP500', 'business-daily')],
  nasdaq: [fred('NASDAQCOM', 'business-daily')],
  djia: [fred('DJIA', 'business-daily')],
  nikkei225: [fred('NIKKEI225', 'business-daily')],
  'fx-eur-usd': [ecbFx('USD'), frankfurterFx('USD')],
  'fx-eur-gbp': [ecbFx('GBP'), frankfurterFx('GBP')],
  'fx-eur-chf': [ecbFx('CHF'), frankfurterFx('CHF')],
  'fx-eur-jpy': [ecbFx('JPY'), frankfurterFx('JPY')],
  'fx-eur-cny': [ecbFx('CNY'), frankfurterFx('CNY')],
  'fx-eur-usd-hourly': [twelveData('EUR/USD')],
  gold: [pinkSheet({ exact: 'Gold' })],
  silver: [pinkSheet({ exact: 'Silver' })],
  brent: [fred('DCOILBRENTEU', 'business-daily')],
  wti: [fred('DCOILWTICO', 'business-daily')],
  'gas-henry-hub': [fred('DHHNGSP', 'business-daily')],
  'gas-europe': [pinkSheet({ exact: 'Natural gas, Europe' })],
  'power-de': [energyChartsPrice(DE_LU.bzn), smardPrice(SMARD_PRICE_FILTER, DE_LU.smardRegion), entsoePrice(DE_LU.eic)],
  copper: [fred('PCOPPUSDM', 'monthly')],
  aluminium: [fred('PALUMUSDM', 'monthly')],
  'iron-ore': [pinkSheet({ prefix: 'Iron ore' })],
  'steel-ppi-us': [fred('WPU101', 'monthly')],
  'hicp-de': [eurostatHicp('DE'), ecbHicp('DE')],
  'hicp-ea': [eurostatHicp('EA'), ecbHicp('U2')],
  'trade-de-exports': [comtradeTotal(276, 'X')],
  'trade-de-imports': [comtradeTotal(276, 'M')],
  'transits-suez': [chokepoint('chokepoint1')],
  'transits-panama': [chokepoint('chokepoint2')],
  'gdp-de': [worldBank('DEU', 'NY.GDP.MKTP.CD')],
  'gdp-growth-de': [imf('NGDP_RPCH', 'DEU')],
};
