/**
 * Nachbildung der `repo.*`-Befehle des Kerns im Arbeitsspeicher, nur für Tests (wird aus *.test.ts importiert).
 * Sie kennt Bedingungen, Sortierung, Seiten, Teilaktualisierung nach Primärschlüssel und zählt die Schreibgruppen.
 */
import type { ListQuery, Row, Where } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import type { RpcHandlers } from '@/core/testing';

const INT_KEYS = new Set(['search_history', 'source_log', 'audit_logs']);

const text = (v: unknown) => (v == null ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
function like(value: unknown, pattern: string): boolean {
  const s = text(value);
  if (s == null) return false;
  const re = new RegExp(`^${pattern.split('').map((c) => (c === '%' ? '.*' : c === '_' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`, 'is');
  return re.test(s);
}

export function matches(row: Row, where: Where[] = []): boolean {
  return where.every(([col, op, val]) => {
    const v = row[col] ?? null;
    switch (op) {
      case '=': return val == null ? v == null : v === val;
      case '!=': return val == null ? v != null : v != null && v !== val;
      case '<': return v != null && v < val;
      case '<=': return v != null && v <= val;
      case '>': return v != null && v > val;
      case '>=': return v != null && v >= val;
      case 'like': return like(v, String(val));
      case 'in': return Array.isArray(val) && val.includes(v);
      case 'isnull': return v == null;
      case 'notnull': return v != null;
      default: throw new CoreError({ code: 'invalid', message: `unknown operator ${op}` });
    }
  });
}

export interface FakeDb {
  tables: Record<string, Row[]>;
  /** alle Schreibaufrufe in Reihenfolge */
  writes: { cmd: string; table: string; row?: Row; group?: string; actor?: string }[];
  handlers: RpcHandlers;
  rows(table: string): Row[];
  /** Zeit für `created_at`/`updated_at`; Tests stellen sie vor */
  now: number;
}

/** `seed`: Tabellenname → Zeilen. Fehlende Zeitstempel und Kennungen ergänzt die Nachbildung wie der Kern. */
export function fakeDb(seed: Record<string, Row[]> = {}): FakeDb {
  let counter = 0;
  const db: FakeDb = {
    tables: Object.fromEntries(Object.entries(seed).map(([t, rows]) => [t, rows.map((r) => ({ ...r }))])),
    writes: [], now: 1_800_000_000_000,
    rows: (table) => (db.tables[table] ??= []),
    handlers: {},
  };
  const upsert = (table: string, row: Row): Row => {
    const rows = db.rows(table);
    const existing = row.id == null ? undefined : rows.find((r) => r.id === row.id);
    if (existing) {
      const { id: _id, created_at: _c, added_at: _a, ...patch } = row;
      Object.assign(existing, patch);
      if ('updated_at' in existing) existing.updated_at = db.now;
      return { ...existing };
    }
    if (table === 'case_items' && row.ref_id != null && rows.some((r) => r.case_id === row.case_id && r.kind === row.kind && r.ref_id === row.ref_id)) {
      throw new CoreError({ code: 'conflict', message: 'UNIQUE constraint failed: case_items' });
    }
    const id = row.id ?? (INT_KEYS.has(table) ? rows.length + 1 : `${table}-${++counter}`);
    const full: Row = { ...row, id };
    if (!['search_history', 'source_log', 'source_records', 'evidence', 'entity_properties', 'case_items', 'saved_searches'].includes(table)) full.updated_at ??= db.now;
    if (table === 'case_items') full.added_at ??= db.now;
    else if (!['search_history', 'source_log', 'source_records'].includes(table)) full.created_at ??= db.now;
    if (table === 'entities') { full.aliases_json ??= []; full.external_ids_json ??= {}; full.origin ??= 'manual'; full.merged_into ??= null; }
    rows.push(full);
    return { ...full };
  };
  const list = (q: ListQuery): Row[] => {
    let rows = db.rows(q.table).filter((r) => matches(r, q.where));
    for (const o of [...(q.orderBy ?? [])].reverse()) {
      rows = [...rows].sort((a, b) => {
        const [x, y] = [a[o.col], b[o.col]];
        const c = x == null && y == null ? 0 : x == null ? -1 : y == null ? 1 : typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
        return o.desc ? -c : c;
      });
    }
    return rows.slice(q.offset ?? 0, (q.offset ?? 0) + (q.limit ?? 500)).map((r) => ({ ...r }));
  };
  db.handlers = {
    'repo.list': (q) => list(q),
    'repo.count': ({ table, where }) => db.rows(table).filter((r) => matches(r, where)).length,
    'repo.get': ({ table, id }) => { const r = db.rows(table).find((x) => x.id === id); return r ? { ...r } : null; },
    'repo.upsert': ({ table, row, group, actor }) => { db.writes.push({ cmd: 'upsert', table, row, group, actor }); return upsert(table, row); },
    'repo.upsert_many': ({ table, rows, group, actor }) => {
      for (const row of rows) { db.writes.push({ cmd: 'upsert', table, row, group, actor }); upsert(table, row); }
      return { count: rows.length };
    },
    'repo.delete': ({ table, id, group }) => {
      const rows = db.rows(table);
      const at = rows.findIndex((r) => r.id === id);
      if (at < 0) return { deleted: 0 };
      rows.splice(at, 1);
      db.writes.push({ cmd: 'delete', table, row: { id }, group });
      // wie im Schema (001_init.sql): Eigenschaften und Beziehungen hängen mit ON DELETE CASCADE am Objekt;
      // wie im Kern (repo.rs `orphaned_evidence`): Fundstellen, deren Ziele alle mitgehen, gehen in derselben Gruppe mit
      if (table === 'entities') {
        const rels = new Set(db.rows('relationships').filter((r) => r.from_id === id || r.to_id === id).map((r) => r.id));
        const cited = new Set(db.rows('entity_properties').filter((p) => p.entity_id !== id && p.evidence_id != null).map((p) => p.evidence_id));
        const own = (e: Row) => e.claim_id == null && (e.entity_id != null || e.relationship_id != null)
          && (e.entity_id == null || e.entity_id === id) && (e.relationship_id == null || rels.has(e.relationship_id)) && !cited.has(e.id);
        for (const e of db.rows('evidence').filter(own)) db.writes.push({ cmd: 'delete', table: 'evidence', row: { id: e.id }, group });
        db.tables.evidence = db.rows('evidence').filter((e) => !own(e));
        db.tables.entity_properties = db.rows('entity_properties').filter((r) => r.entity_id !== id);
        db.tables.relationships = db.rows('relationships').filter((r) => r.from_id !== id && r.to_id !== id);
      }
      return { deleted: 1 };
    },
    'repo.delete_where': ({ table, where }) => {
      const rows = db.rows(table);
      const keep = rows.filter((r) => !matches(r, where));
      const deleted = rows.length - keep.length;
      db.tables[table] = keep;
      return { deleted };
    },
    'secrets.status': () => [],
    'settings.all': () => ({}),
    'settings.set': () => null,
  };
  return db;
}
