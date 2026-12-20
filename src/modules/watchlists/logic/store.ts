/** Watchlists und Alarme in der Datenbank (`watchlists`, `alerts`). */
import type { Row, Where } from '@/core/contracts';
import { db } from '@/core/db';
import { rpc } from '@/core/rpc';
import { bus } from '@/core/bus';
import { termProblems } from './match';
import { parseRegion } from './regions';
import { parseSources } from './filters';
import { PRIORITIES, type AlertRow, type WatchPriority, type Watchlist, type WatchlistInput, type WatchState } from './types';

/** Grenzen: kürzer als eine Minute hilft nicht (Feeds kommen frühestens alle drei Minuten), länger als 30 Tage liest zu viel */
export const MIN_INTERVAL_SEC = 60;
export const MAX_WINDOW_HOURS = 720;

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export function toWatchlist(r: Row): Watchlist {
  return {
    id: r.id, name: r.name, include: strings(r.include_json), exclude: strings(r.exclude_json), regions: strings(r.regions_json),
    sources: strings(r.sources_json), windowHours: Number(r.window_hours) || 24, intervalSec: Number(r.interval_sec) || 900,
    priority: (PRIORITIES.includes(r.priority) ? r.priority : 'normal') as WatchPriority, notify: !!r.notify, aiBriefing: !!r.ai_briefing,
    enabled: !!r.enabled, lastRunAt: r.last_run_at ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export function readState(r: Row): WatchState | null {
  const s = r.state_json;
  return s && typeof s === 'object' && s.v === 1 && s.stories && typeof s.stories === 'object' ? (s as WatchState) : null;
}

/** Prüft eine Eingabe; leere Liste = gültig */
export function validateWatchlist(w: WatchlistInput): string[] {
  const out: string[] = [];
  if (!w.name?.trim()) out.push('Name fehlt');
  out.push(...termProblems(w.include ?? []), ...termProblems(w.exclude ?? []));
  for (const r of w.regions ?? []) if (!parseRegion(r)) out.push(`Unbekannte Region „${r}“ (Land wie DE, Bundesland wie DE-SH oder bbox:W,S,O,N)`);
  const f = parseSources(w.sources ?? []);
  for (const s of f.invalid) out.push(`Unbekannter Quellenfilter „${s}“`);
  if (w.windowHours != null && !(w.windowHours >= 1 && w.windowHours <= MAX_WINDOW_HOURS)) out.push(`Zeitraum muss zwischen 1 und ${MAX_WINDOW_HOURS} Stunden liegen`);
  if (w.intervalSec != null && !(w.intervalSec >= MIN_INTERVAL_SEC)) out.push(`Intervall mindestens ${MIN_INTERVAL_SEC} Sekunden`);
  if (w.priority != null && !PRIORITIES.includes(w.priority)) out.push(`Unbekannte Priorität „${w.priority}“`);
  return out;
}

export class WatchlistInvalid extends Error {
  constructor(public problems: string[]) { super(problems.join('; ')); this.name = 'WatchlistInvalid'; }
}

const clean = (list: readonly string[] | undefined) => [...new Set((list ?? []).map((s) => s.trim()).filter(Boolean))];

/** Legt an oder ändert. Geänderte Suchbedingungen setzen den Vergleichsstand zurück, damit „neu“ wieder stimmt. */
export async function saveWatchlist(input: WatchlistInput): Promise<Watchlist> {
  const problems = validateWatchlist(input);
  if (problems.length) throw new WatchlistInvalid(problems);
  const before = input.id ? await db.get('watchlists', input.id) : null;
  const row: Row = {
    ...(input.id ? { id: input.id } : {}), name: input.name.trim(), include_json: clean(input.include), exclude_json: clean(input.exclude),
    regions_json: clean(input.regions).map((r) => parseRegion(r)!.code), sources_json: clean(input.sources),
    window_hours: Math.round(input.windowHours ?? 24), interval_sec: Math.round(input.intervalSec ?? 900), priority: input.priority ?? 'normal',
    notify: input.notify === false ? 0 : 1, ai_briefing: input.aiBriefing ? 1 : 0, enabled: input.enabled === false ? 0 : 1,
  };
  if (before) {
    const changed = ['include_json', 'exclude_json', 'regions_json', 'sources_json', 'window_hours'].some((k) => JSON.stringify(before[k]) !== JSON.stringify(row[k]));
    if (changed) Object.assign(row, { state_json: null });
  }
  return toWatchlist(await db.save('watchlists', row));
}

export async function listWatchlists(): Promise<Watchlist[]> {
  return (await db.list('watchlists', { orderBy: [{ col: 'name' }], limit: 1000 })).map(toWatchlist);
}
export async function getWatchlist(id: string): Promise<Watchlist | null> {
  const r = await db.get('watchlists', id);
  return r ? toWatchlist(r) : null;
}

/** Löscht die Watchlist samt ihrer Alarme. */
export async function deleteWatchlist(id: string): Promise<void> {
  await rpc('repo.delete_where', { table: 'alerts', where: [['watchlist_id', '=', id]] });
  await db.remove('watchlists', id);
  bus.emit('data:changed', { table: 'alerts' });
}

export interface AlertQuery { watchlistId?: string; unread?: boolean; since?: number; limit?: number }
export async function listAlerts(q: AlertQuery = {}): Promise<AlertRow[]> {
  const where: Where[] = [];
  if (q.watchlistId) where.push(['watchlist_id', '=', q.watchlistId]);
  if (q.unread) where.push(['read_at', 'isnull']);
  if (q.since != null) where.push(['created_at', '>=', q.since]);
  return db.list<AlertRow>('alerts', { where, orderBy: [{ col: 'created_at', desc: true }], limit: Math.min(q.limit ?? 200, 5000) });
}
export const countUnread = (watchlistId?: string) =>
  db.count('alerts', [['read_at', 'isnull'], ...(watchlistId ? [['watchlist_id', '=', watchlistId] as Where] : [])]);

export async function markRead(ids: string[], at = Date.now()): Promise<void> {
  if (!ids.length) return;
  await db.saveMany('alerts', ids.map((id) => ({ id, read_at: at })), { actor: 'system' });
}
