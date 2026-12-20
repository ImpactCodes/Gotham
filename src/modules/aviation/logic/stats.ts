/** Aggregierte Luftverkehrsstatistik für das Panel `aviation-stats` (nur aus dem eigenen Bestand, keine Hochrechnung). */
import { fmtNum } from '@/core/format';
import { airlineByIcao } from './airlines';
import { SPECIAL_SQUAWKS } from './units';
import type { Aircraft, AircraftClass, AircraftGroup, FeedCounts } from './types';

export interface Band { label: string; from: number; to: number | null; count: number }

export interface AviationStats {
  total: number;
  airborne: number;
  ground: number;
  /** Position aus einer früheren Antwort übernommen */
  estimated: number;
  climbing: number;
  descending: number;
  level: number;
  byGroup: Record<AircraftGroup, number>;
  byKind: Record<AircraftClass, number>;
  /** Druckhöhe in Fuß, nur in der Luft */
  altitudeBands: Band[];
  /** Geschwindigkeit über Grund in Knoten, nur in der Luft */
  speedBands: Band[];
  topTypes: { code: string; count: number }[];
  topAirlines: { icao: string; name: string | null; count: number }[];
  /** Notfall-Transpondercodes 7500/7600/7700 oder Notfallmeldung */
  emergencies: Aircraft[];
  avgAltFt: number | null;
  avgGsKt: number | null;
  maxAltFt: number | null;
  /** aus der letzten Antwort entfernt (militärisch, ohne Position …) */
  filtered: FeedCounts | null;
}

const ALT_BANDS: [number, number | null][] = [[0, 10_000], [10_000, 20_000], [20_000, 30_000], [30_000, 40_000], [40_000, null]];
const SPEED_BANDS: [number, number | null][] = [[0, 150], [150, 300], [300, 450], [450, 600], [600, null]];
/** Unterhalb gilt ein Flugzeug als im Horizontalflug (ft/min) */
const LEVEL_FPM = 300;

const bands = (defs: [number, number | null][], values: number[], unit: string): Band[] =>
  defs.map(([from, to]) => ({
    label: to == null ? `≥ ${fmtNum(from)} ${unit}` : `${fmtNum(from)}–${fmtNum(to)} ${unit}`,
    from, to, count: values.filter((v) => v >= from && (to == null || v < to)).length,
  }));

const top = <K extends string>(keys: (K | null)[], n: number) => {
  const counts = new Map<K, number>();
  for (const k of keys) if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, n);
};

export const isEmergency = (a: Aircraft) => (a.squawk != null && a.squawk in SPECIAL_SQUAWKS) || (!!a.emergency && a.emergency !== 'none');

export function aviationStats(list: Aircraft[], filtered: FeedCounts | null = null, topN = 10): AviationStats {
  const air = list.filter((a) => !a.onGround);
  const alts = air.map((a) => a.altBaroFt ?? a.altGeomFt).filter((v): v is number => v != null);
  const speeds = air.map((a) => a.gsKt).filter((v): v is number => v != null);
  const rate = (a: Aircraft) => a.baroRateFpm ?? a.geomRateFpm;
  const avg = (v: number[]) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : null);
  const byGroup: Record<AircraftGroup, number> = { passenger: 0, cargo: 0, helicopter: 0, ga: 0, military: 0, drone: 0, other: 0 };
  const byKind: Record<AircraftClass, number> = { prop: 0, turboprop: 0, narrow: 0, wide: 0, cargo: 0, helicopter: 0, glider: 0, military: 0, drone: 0, unknown: 0 };
  for (const a of list) { byGroup[a.group]++; byKind[a.kind]++; }
  return {
    total: list.length, airborne: air.length, ground: list.length - air.length, estimated: list.filter((a) => a.estimated).length,
    climbing: air.filter((a) => (rate(a) ?? 0) >= LEVEL_FPM).length,
    descending: air.filter((a) => (rate(a) ?? 0) <= -LEVEL_FPM).length,
    level: air.filter((a) => rate(a) != null && Math.abs(rate(a)!) < LEVEL_FPM).length,
    byGroup, byKind,
    altitudeBands: bands(ALT_BANDS, alts, 'ft'),
    speedBands: bands(SPEED_BANDS, speeds, 'kt'),
    topTypes: top(list.map((a) => a.typeCode), topN).map(([code, count]) => ({ code, count })),
    topAirlines: top(list.map((a) => a.airline), topN).map(([icao, count]) => ({ icao, name: airlineByIcao(icao)?.name ?? null, count })),
    emergencies: list.filter(isEmergency),
    avgAltFt: avg(alts), avgGsKt: avg(speeds), maxAltFt: alts.length ? Math.max(...alts) : null,
    filtered,
  };
}
