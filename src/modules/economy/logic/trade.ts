/** Handelsdaten für die Wirtschaftsansicht: größte Handelspartner (UN Comtrade) und Lage an den Engpässen (IMF PortWatch). */
import { fetchChokepoints, fetchComtradePartners, fetchRecentChokepointDays } from '@/sources/trade.source';
import { chokepointStats, type ChokepointStats } from './items';
import type { Chokepoint, TradePartner } from './types';

/**
 * Größte Handelspartner eines Landes in einem Jahr (Standard: Deutschland, M49 276). Eine leere Liste heißt: Das Land hat für
 * dieses Jahr noch nichts gemeldet. Namen liefert die Vorschau nur mit `includeDesc`; fehlen sie, bleibt der M49-Code.
 */
export async function tradePartners(opts: { reporter?: number; flow?: 'X' | 'M'; year: number; limit?: number; signal?: AbortSignal }):
  Promise<{ partners: TradePartner[]; totalUsd: number; fetchedAt: number; stale: boolean }> {
  const r = await fetchComtradePartners(opts.reporter ?? 276, opts.flow ?? 'X', opts.year, { signal: opts.signal });
  const totalUsd = r.data.reduce((s, p) => s + p.valueUsd, 0);
  return { partners: r.data.slice(0, opts.limit ?? 15), totalUsd, fetchedAt: r.fetchedAt, stale: r.stale };
}

/** Alle Engpässe mit Durchfahrten der letzten sieben Tage und Vergleich zu den sieben Tagen davor */
export async function chokepointOverview(signal?: AbortSignal): Promise<{ list: (Chokepoint & { stats: ChokepointStats })[]; fetchedAt: number; stale: boolean }> {
  const [cps, days] = await Promise.all([fetchChokepoints({ signal }), fetchRecentChokepointDays(1000, { signal })]);
  return {
    list: cps.data.list.map((cp) => ({ ...cp, stats: chokepointStats(days.data.days, cp.portId) })).sort((a, b) => (b.stats.avg7 ?? -1) - (a.stats.avg7 ?? -1)),
    fetchedAt: Math.min(cps.fetchedAt, days.fetchedAt), stale: cps.stale || days.stale,
  };
}
