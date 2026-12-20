/**
 * Verkehrsstörungen und Baustellen der Bundesautobahnen. Ein Abruf je Autobahn und Dienst, höchstens vier gleichzeitig.
 * Fallen einzelne Autobahnen aus, bleibt der Rest sichtbar und `useAutobahnStatus` nennt die Lücke; fällt mehr als die
 * Hälfte aus, meldet die Ebene „Abruf fehlgeschlagen" mit Grund.
 */
import { create } from 'zustand';
import { tr } from '@/core/i18n';
import { isAbort, SourceError, toSourceError } from '@/core/source';
import type { GeoItem, LayerContext } from '@/core/types';
import { fetchAutobahnRoads, fetchAutobahnService } from '@/sources/traffic-de.source';
import { trafficItem } from './parse';
import type { AutobahnStatus, RoadFailure, TrafficEvent, TrafficKind, TrafficStats } from './types';

export const AUTOBAHN_PARALLEL = 4;
/** Ab diesem Anteil ausgefallener Abrufe gilt die Ebene als ausgefallen */
export const MAX_FAILED_SHARE = 0.5;

/** Letzter Ladevorgang je Ebene: Zahl der Autobahnen und Abrufe, ausgefallene Autobahnen */
export const useAutobahnStatus = create<Record<string, AutobahnStatus>>(() => ({}));

async function pool<T, R>(list: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => {
    while (next < list.length) { const i = next++; out[i] = await run(list[i]); }
  }));
  return out;
}

/** Bei gleicher Kennung gewinnt die Sperrung vor der Warnung vor der Baustelle. */
const RANK: Record<TrafficKind, number> = { closure: 0, warning: 1, roadworks: 2 };

export interface TrafficLoad { events: TrafficEvent[]; status: AutobahnStatus }

/** Meldungen der gewählten Dienste aller Autobahnen. Wirft, wenn die Liste der Autobahnen oder mehr als die Hälfte fehlt. */
export async function loadTrafficEvents(kinds: TrafficKind[], signal?: AbortSignal): Promise<TrafficLoad> {
  const roads = await fetchAutobahnRoads(signal);
  const tasks = roads.data.flatMap((road) => kinds.map((kind) => ({ road, kind })));
  let stale = roads.stale;
  type Outcome = { events: TrafficEvent[] } | { error: SourceError; road: string; kind: TrafficKind };
  const results = await pool(tasks, AUTOBAHN_PARALLEL, async ({ road, kind }): Promise<Outcome> => {
    try {
      const r = await fetchAutobahnService(road, kind, signal);
      if (r.stale) stale = true;
      return { events: r.data };
    } catch (e) {
      if (isAbort(e)) throw e;
      return { error: toSourceError(e, 'autobahn'), road, kind };
    }
  });
  const failed: (RoadFailure & { error: SourceError })[] = [];
  const byId = new Map<string, TrafficEvent>();
  for (const r of results) {
    if ('error' in r) { failed.push({ road: r.road, kind: r.kind, message: r.error.message, failKind: r.error.kind, error: r.error }); continue; }
    for (const e of r.events) {
      const prev = byId.get(e.id);
      if (!prev || RANK[e.kind] < RANK[prev.kind]) byId.set(e.id, e);
    }
  }
  const status: AutobahnStatus = {
    at: Date.now(), kinds, roads: roads.data.length, requests: tasks.length, stale,
    failed: failed.map(({ road, kind, message, failKind }) => ({ road, kind, message, failKind })),
  };
  if (tasks.length && failed.length === tasks.length) throw failed[0].error;
  if (tasks.length && failed.length / tasks.length > MAX_FAILED_SHARE) {
    const first = failed[0].error;
    throw new SourceError(first.kind, 'autobahn', tr(
      `${failed.length} von ${tasks.length} Abrufen der Autobahn-API fehlgeschlagen (${first.message})`,
      `${failed.length} of ${tasks.length} Autobahn API requests failed (${first.message})`,
    ), { status: first.status, retryAt: first.retryAt });
  }
  return { events: [...byId.values()], status };
}

/** Ladefunktion der Ebenen `de-traffic` und `de-roadworks` */
export async function trafficLayer(layerId: string, kinds: TrafficKind[], ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  try {
    const { events, status } = await loadTrafficEvents(kinds, ctx.signal);
    useAutobahnStatus.setState({ [layerId]: status });
    return events.map((e) => trafficItem(e, layerId));
  } catch (e) {
    if (!isAbort(e)) {
      const prev = useAutobahnStatus.getState()[layerId];
      if (prev) useAutobahnStatus.setState({ [layerId]: { ...prev, stale: true } });
    }
    throw e;
  }
}

/** Kennzahlen für die Deutschland-Ansicht aus den Objekten der Verkehrsebenen */
export function trafficStats(items: readonly GeoItem[], top = 5): TrafficStats {
  const byRoad = new Map<string, number>();
  const stats: TrafficStats = { total: 0, warnings: 0, closures: 0, roadworks: 0, blocked: 0, future: 0, jams: 0, byRoad: [], longestDelays: [] };
  const delays: TrafficStats['longestDelays'] = [];
  const seen = new Set<string>();
  for (const i of items) {
    if (i.sourceId !== 'autobahn' || seen.has(i.id)) continue;
    seen.add(i.id);
    const p = (i.props ?? {}) as Partial<{ kind: TrafficKind; road: string; blocked: boolean; future: boolean; delayMin: number | null; trafficType: string | null }>;
    stats.total++;
    if (p.kind === 'warning') stats.warnings++;
    else if (p.kind === 'closure') stats.closures++;
    else if (p.kind === 'roadworks') stats.roadworks++;
    if (p.blocked) stats.blocked++;
    if (p.future) stats.future++;
    if (p.kind === 'warning' && ((p.delayMin ?? 0) > 0 || /TRAFFIC|QUEUE|JAM/i.test(p.trafficType ?? ''))) stats.jams++;
    if (p.road) byRoad.set(p.road, (byRoad.get(p.road) ?? 0) + 1);
    if (p.delayMin != null && p.delayMin > 0) delays.push({ id: i.id, road: p.road ?? '', title: i.title, delayMin: p.delayMin });
  }
  stats.byRoad = [...byRoad].map(([road, count]) => ({ road, count }))
    .sort((a, b) => b.count - a.count || a.road.localeCompare(b.road, 'de', { numeric: true })).slice(0, 10);
  stats.longestDelays = delays.sort((a, b) => b.delayMin - a.delayMin).slice(0, top);
  return stats;
}
