/**
 * Länder-Signale für das spätere Hotspot-Paket (L-ANA, Anforderung 25): Zahlen je Land aus UCDP, US-Reisewarnungen und
 * EASA-Bulletins, jeweils mit Quelle und Stand. Keine Gewichtung und keine Bewertung; die nimmt das Hotspot-Paket vor.
 */
import { isAbort } from '@/core/source';
import { fetchCzibs } from '@/sources/airspace.source';
import { loadUcdpRecent } from '@/sources/conflict.source';
import { fetchUsTravel, type TravelLevel } from '@/sources/travel.source';
import { failedStatus, okStatus, type FetchStatus } from './shared';

export interface CountrySignal {
  country: string;
  /** UCDP Candidate (zeitversetzt): Ereignisse und Todesopfer der neuesten Monate */
  ucdp: { events: number; deaths: number; coversTo: number | null } | null;
  travelLevel: TravelLevel | null;
  airspaceBulletins: string[];
}

export async function conflictSignals(signal?: AbortSignal): Promise<{ countries: CountrySignal[]; sources: FetchStatus[] }> {
  const sources: FetchStatus[] = [];
  const settle = async <T>(id: string, run: () => Promise<T & { fetchedAt: number; stale: boolean }>, count: (v: T) => number): Promise<T | null> => {
    try {
      const v = await run();
      sources.push(okStatus(id, count(v), v.fetchedAt, v.stale));
      return v;
    } catch (e) {
      if (isAbort(e)) throw e;
      sources.push(failedStatus(id, e));
      return null;
    }
  };
  const [ucdp, travel, czib] = await Promise.all([
    settle('ucdp', () => loadUcdpRecent(2, signal), (v) => v.events.length),
    settle('us-travel', () => fetchUsTravel(signal), (v) => v.data.advisories.length),
    settle('easa-czib', () => fetchCzibs(signal), (v) => v.data.length),
  ]);
  const map = new Map<string, CountrySignal>();
  const at = (c: string) => map.get(c) ?? map.set(c, { country: c, ucdp: null, travelLevel: null, airspaceBulletins: [] }).get(c)!;
  for (const e of ucdp?.events ?? []) {
    if (!e.country) continue;
    const s = at(e.country);
    s.ucdp = { events: (s.ucdp?.events ?? 0) + 1, deaths: (s.ucdp?.deaths ?? 0) + e.deaths.best, coversTo: ucdp!.coversTo };
  }
  for (const a of travel?.data.advisories ?? []) at(a.country).travelLevel = a.level;
  for (const c of czib?.data ?? []) if (c.active && c.country) at(c.country).airspaceBulletins.push(c.number);
  return { countries: [...map.values()], sources };
}
