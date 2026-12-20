/**
 * Nachbildung des Kerns für Tests der Adresslogik (wird nur aus *.test.ts importiert): `fakeDb` aus der Objektlogik plus
 * Änderungsprotokoll und Rückgängig/Wiederholen nach den Regeln von `crates/gotham-core/src/audit.rs`:
 * - jede Änderung an Recherchetabellen landet mit Vorher/Nachher in `audit_logs`, `group_id` = mitgegebene Gruppe, sonst
 *   eine eigene je Aufruf (auch `cases.create`);
 * - `audit.undo` nimmt die Gruppe des jüngsten nicht zurückgenommenen Eintrags des Nutzers in umgekehrter Reihenfolge
 *   zurück; eine neue Änderung des Nutzers verwirft den Wiederholen-Stapel (undone = 2);
 * - Quellendatensätze und Schreibvorgänge des Systems stehen nicht im Protokoll.
 */
import type { Row } from '@/core/contracts';
import type { RpcHandlers } from '@/core/testing';
import { fakeDb, type FakeDb } from '@/modules/objects/logic/test-db';

const AUDITED = new Set([
  'entities', 'entity_properties', 'relationships', 'claims', 'evidence', 'cases', 'case_items', 'notes', 'locations', 'documents', 'annotations',
  'watchlists', 'graph_layouts', 'map_layouts', 'reports',
]);

export interface AuditCore extends FakeDb {
  /** Zahl der Gruppen im Protokoll, die der Nutzer rückgängig machen könnte */
  userGroups(): string[];
}

export function auditCore(seed: Record<string, Row[]> = {}): AuditCore {
  const db = fakeDb(seed) as AuditCore;
  const base = db.handlers;
  let auto = 0;
  let seq = db.rows('audit_logs').length;
  let caseNo = db.rows('cases').length;
  const copy = (r: Row | undefined | null) => (r ? JSON.parse(JSON.stringify(r)) as Row : null);
  const find = (table: string, id: unknown) => db.rows(table).find((r) => r.id === id);

  const record = (table: string, action: 'insert' | 'update' | 'delete', before: Row | null, after: Row | null, group: string, actor: string) => {
    if (!AUDITED.has(table) || actor === 'system') return;
    if (actor === 'user') for (const e of db.rows('audit_logs')) if (e.undone === 1) e.undone = 2;
    const row = after ?? before!;
    db.rows('audit_logs').push({
      id: ++seq, at: db.now, actor, action, table_name: table, row_id: String(row.id), case_id: table === 'cases' ? row.id : row.case_id ?? null,
      label: `${action} ${table}: ${row.name ?? row.title ?? row.label ?? row.id}`, before_json: before, after_json: after, group_id: group, undone: 0,
    });
  };
  const upsert = (table: string, row: Row, group: string, actor: string): Row => {
    const before = copy(row.id != null ? find(table, row.id) : null);
    const out = (base['repo.upsert'] as (a: unknown) => Row)({ table, row, group, actor });
    const after = copy(find(table, out.id));
    if (!before) record(table, 'insert', null, after, group, actor);
    else if (JSON.stringify(before) !== JSON.stringify(after)) record(table, 'update', before, after, group, actor);
    return out;
  };
  const put = (table: string, row: Row) => {
    const rows = db.rows(table);
    const at = rows.findIndex((r) => r.id === row.id);
    if (at >= 0) rows[at] = copy(row)!; else rows.push(copy(row)!);
  };
  const drop = (table: string, id: unknown) => {
    db.tables[table] = db.rows(table).filter((r) => r.id !== id);
    if (table === 'entities') {
      db.tables.entity_properties = db.rows('entity_properties').filter((p) => p.entity_id !== id);
      db.tables.relationships = db.rows('relationships').filter((r) => r.from_id !== id && r.to_id !== id);
    }
    if (table === 'cases') db.tables.case_items = db.rows('case_items').filter((i) => i.case_id !== id);
  };
  const step = (undo: boolean): { label: string } | null => {
    const log = db.rows('audit_logs');
    const pick = undo
      ? [...log].reverse().find((e) => e.actor === 'user' && e.undone === 0 && e.group_id)
      : log.find((e) => e.actor === 'user' && e.undone === 1 && e.group_id);
    if (!pick) return null;
    const entries = log.filter((e) => e.group_id === pick.group_id && e.undone === (undo ? 0 : 1)).sort((a, b) => (undo ? b.id - a.id : a.id - b.id));
    for (const e of entries) {
      if (undo) {
        if (e.action === 'insert') drop(e.table_name, e.after_json.id);
        else put(e.table_name, e.before_json);
      } else if (e.action === 'delete') drop(e.table_name, e.before_json.id);
      else put(e.table_name, e.after_json);
    }
    for (const e of entries) e.undone = undo ? 1 : 0;
    return { label: entries[undo ? entries.length - 1 : 0].label };
  };

  const handlers: RpcHandlers = {
    ...base,
    'repo.upsert': ({ table, row, group, actor }) => upsert(table, row, group || `auto-${++auto}`, actor ?? 'user'),
    'repo.upsert_many': ({ table, rows, group, actor }) => {
      const g = group || `auto-${++auto}`;
      for (const row of rows) upsert(table, row, g, actor ?? 'user');
      return { count: rows.length };
    },
    'repo.delete': ({ table, id, group, actor }) => {
      const before = copy(find(table, id));
      const r = (base['repo.delete'] as (a: unknown) => { deleted: number })({ table, id, group, actor });
      if (before && r.deleted) record(table, 'delete', before, null, group || `auto-${++auto}`, actor ?? 'user');
      return r;
    },
    'cases.create': (a) => upsert('cases', {
      case_no: `GTH-2026-${String(++caseNo).padStart(4, '0')}`, title: a.title, description: a.description ?? null, question: a.question ?? null,
      priority: a.priority ?? 'normal', tags_json: a.tags ?? [], status: 'open', archived_at: null,
    }, `case-${++auto}`, 'user'),
    'audit.undo': () => step(true),
    'audit.redo': () => step(false),
  };
  db.handlers = handlers;
  db.userGroups = () => [...new Set(db.rows('audit_logs').filter((e) => e.actor === 'user' && e.undone === 0).map((e) => e.group_id as string))];
  return db;
}
