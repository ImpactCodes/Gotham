/** Gespeicherte Abfragen (`saved_searches`) und Suchhistorie (`search_history`) im Kern. */
import { db } from '@/core/db';
import type { Row } from '@/core/contracts';
import { bus } from '@/core/bus';
import { rpc } from '@/core/rpc';
import { runSearch, SEARCH_KINDS, type RunOptions } from './run';
import type { HistoryEntry, SavedSearch, SearchKind, SearchOutcome, SearchRequest } from './types';

/** Was von einer Abfrage gespeichert wird: Text und Filter, nicht Seite oder Protokolloption. */
type StoredFilters = Omit<SearchRequest, 'text' | 'page' | 'record'>;

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** Liest gespeicherte Filter tolerant: Unbekanntes und falsch Getyptes entfällt, statt die Abfrage zu verfälschen. */
function readFilters(raw: unknown): StoredFilters {
  const f = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: StoredFilters = {};
  if (Array.isArray(f.kinds)) {
    const kinds = f.kinds.filter((k): k is SearchKind => SEARCH_KINDS.includes(k as SearchKind));
    if (kinds.length) out.kinds = kinds;
  }
  if (Array.isArray(f.types)) {
    const types = f.types.filter((t): t is string => typeof t === 'string' && !!t.trim());
    if (types.length) out.types = types;
  }
  out.country = str(f.country); out.source = str(f.source);
  out.from = num(f.from); out.to = num(f.to);
  if (Array.isArray(f.bbox) && f.bbox.length === 4 && f.bbox.every((x) => num(x) != null)) out.bbox = f.bbox as StoredFilters['bbox'];
  if (typeof f.fuzzy === 'boolean') out.fuzzy = f.fuzzy;
  if (typeof f.includeAi === 'boolean') out.includeAi = f.includeAi;
  out.pageSize = num(f.pageSize);
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as StoredFilters;
}

const toSaved = (r: Row): SavedSearch => ({ id: r.id, name: r.name, request: { ...readFilters(r.filters_json), text: r.query ?? '' }, createdAt: r.created_at });

export const saved = {
  async list(): Promise<SavedSearch[]> {
    return (await db.list('saved_searches', { orderBy: [{ col: 'created_at', desc: true }], limit: 1000 })).map(toSaved);
  },
  /** Speichert eine Abfrage unter einem Namen; mit `id` wird die vorhandene überschrieben. */
  async save(name: string, request: SearchRequest, id?: string): Promise<SavedSearch> {
    const label = name.trim();
    if (!label) throw new Error('Name der gespeicherten Abfrage fehlt');
    if (!request.text.trim() && !Object.keys(readFilters(request)).length) throw new Error('Leere Abfrage wird nicht gespeichert');
    const row: Row = { name: label.slice(0, 200), query: request.text.trim(), filters_json: readFilters(request) };
    if (id) row.id = id;
    return toSaved(await db.save('saved_searches', row));
  },
  async rename(id: string, name: string): Promise<SavedSearch> {
    if (!name.trim()) throw new Error('Name der gespeicherten Abfrage fehlt');
    return toSaved(await db.save('saved_searches', { id, name: name.trim().slice(0, 200) }));
  },
  remove: (id: string) => db.remove('saved_searches', id),
  /** Führt eine gespeicherte Abfrage aus. null = es gibt sie nicht mehr. */
  async run(id: string, opts: RunOptions & { page?: number } = {}): Promise<SearchOutcome | null> {
    const row = await db.get('saved_searches', id);
    return row ? runSearch({ ...toSaved(row).request, page: opts.page ?? 0 }, opts) : null;
  },
};

export const history = {
  /** Neueste zuerst. `distinct` zeigt jede Abfrage nur einmal, mit ihrem letzten Lauf. */
  async list(opts: { limit?: number; distinct?: boolean } = {}): Promise<HistoryEntry[]> {
    const limit = Math.min(1000, Math.max(1, opts.limit ?? 50));
    const rows = await db.list('search_history', { orderBy: [{ col: 'id', desc: true }], limit: opts.distinct ? Math.min(5000, limit * 5) : limit });
    const entries = rows.map((r): HistoryEntry => ({ id: r.id, query: r.query, hits: r.hits ?? null, at: r.at }));
    if (!opts.distinct) return entries;
    const seen = new Set<string>();
    return entries.filter((e) => !seen.has(e.query) && !!seen.add(e.query)).slice(0, limit);
  },
  async remove(id: number): Promise<void> {
    await rpc('repo.delete_where', { table: 'search_history', where: [['id', '=', id]] });
    bus.emit('data:changed', { table: 'search_history' });
  },
  /** Löscht die ganze Historie und liefert die Zahl der entfernten Einträge. */
  async clear(): Promise<number> {
    const { deleted } = await rpc('repo.delete_where', { table: 'search_history', where: [['id', '>', 0]] });
    bus.emit('data:changed', { table: 'search_history' });
    return deleted;
  },
};
