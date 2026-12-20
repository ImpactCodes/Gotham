/** Fehlerprotokoll der Quellen (`source_log`): je Abruf Zeit, Status, Dauer, Zahl der Datensätze und Meldung. */
import type { Row, Where } from '@/core/contracts';
import { db } from '@/core/db';
import { registry } from '@/core/registry-store';

export interface LogEntry {
  id: number; sourceId: string; sourceName: string;
  at: number;
  level: 'info' | 'warn' | 'error' | string;
  /** HTTP-Status, wenn der Anbieter geantwortet hat */
  status: number | null;
  durationMs: number | null;
  count: number | null;
  message: string | null;
}

/** Schlüssel stehen nie im Protokoll des Kerns. Sollte doch ein Platzhalter oder Token in einer Meldung landen, wird er hier unkenntlich. */
export function scrub(message: string | null | undefined): string | null {
  if (message == null) return null;
  return message
    .replace(/\{\{secret:[^}]*\}\}/g, '•••')
    .replace(/((?:api[_-]?key|apikey|api_token|token|access_token|key|secret|password|authorization)\s*[=:]\s*)(?:bearer\s+)?[^\s&"',;]+/gi, '$1•••');
}

const entry = (r: Row): LogEntry => ({
  id: r.id, sourceId: r.source_id, sourceName: registry.sources.get(r.source_id)?.name ?? r.source_id, at: r.at, level: r.level,
  status: r.status ?? null, durationMs: r.duration_ms ?? null, count: r.count ?? null, message: scrub(r.message),
});

export interface LogQuery {
  sourceId?: string;
  /** nur Fehler und Warnungen */
  problemsOnly?: boolean;
  from?: number; to?: number;
  limit?: number; offset?: number;
}

/** Protokolleinträge, neueste zuerst. Leere Liste = nichts protokolliert; Fehler des Kerns werden geworfen. */
export async function sourceLog(q: LogQuery = {}): Promise<LogEntry[]> {
  const where: Where[] = [];
  if (q.sourceId) where.push(['source_id', '=', q.sourceId]);
  if (q.problemsOnly) where.push(['level', 'in', ['error', 'warn']]);
  if (q.from != null) where.push(['at', '>=', q.from]);
  if (q.to != null) where.push(['at', '<', q.to]);
  const rows = await db.list('source_log', { where, orderBy: [{ col: 'id', desc: true }], limit: Math.min(5000, Math.max(1, q.limit ?? 200)), offset: q.offset ?? 0 });
  return rows.map(entry);
}

/** Letzter gelungener und letzter fehlgeschlagener Abruf einer Quelle laut Protokoll */
export async function lastRequests(sourceId: string): Promise<{ ok: LogEntry | null; failed: LogEntry | null }> {
  const [ok, failed] = await Promise.all([
    db.list('source_log', { where: [['source_id', '=', sourceId], ['level', '=', 'info']], orderBy: [{ col: 'id', desc: true }], limit: 1 }),
    db.list('source_log', { where: [['source_id', '=', sourceId], ['level', '=', 'error']], orderBy: [{ col: 'id', desc: true }], limit: 1 }),
  ]);
  return { ok: ok[0] ? entry(ok[0]) : null, failed: failed[0] ? entry(failed[0]) : null };
}

/** Zahl der Fehler je Quelle seit `since`, für die Übersicht */
export async function failureCounts(since: number): Promise<Map<string, number>> {
  const rows = await db.list('source_log', { where: [['level', '=', 'error'], ['at', '>=', since]], limit: 50_000 });
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.source_id, (out.get(r.source_id) ?? 0) + 1);
  return out;
}
