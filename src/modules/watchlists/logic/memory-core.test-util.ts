/**
 * Kleiner Nachbau des Rust-Kerns im Speicher für die Tests der Pakete Watchlists, Hotspots und Berichte: `repo.*` mit Filtern,
 * Sortierung und Eindeutigkeit von `alerts.dedupe_key`, `news.volume`, `events.query` und `graph.case` mit Belegzählung wie
 * im Kern (gleiche Herkunft zählt einmal). Nur aus *.test.ts importieren.
 */
import type { GraphData, ListQuery, Row, Where } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { rpcMock, type RpcHandlers } from '@/core/testing';

export class MemoryCore {
  tables = new Map<string, Map<string, Row>>();
  calls: { cmd: string; args: any }[] = [];
  private seq = 0;
  now = () => Date.now();

  table(name: string): Map<string, Row> {
    let t = this.tables.get(name);
    if (!t) { t = new Map(); this.tables.set(name, t); }
    return t;
  }
  rows(name: string): Row[] { return [...this.table(name).values()]; }
  insert(name: string, ...rows: Row[]): void {
    for (const r of rows) this.upsert(name, r);
  }

  upsert(name: string, row: Row): Row {
    const t = this.table(name);
    const id = row.id ?? `${name}-${++this.seq}`;
    const existing = t.get(String(id));
    if (name === 'alerts' && !existing && row.dedupe_key && this.rows('alerts').some((a) => a.dedupe_key === row.dedupe_key)) {
      throw new CoreError({ code: 'conflict', message: 'UNIQUE constraint failed: alerts.dedupe_key' });
    }
    if (name === 'case_items' && !existing && row.ref_id && this.rows('case_items').some((a) => a.case_id === row.case_id && a.kind === row.kind && a.ref_id === row.ref_id)) {
      throw new CoreError({ code: 'conflict', message: 'UNIQUE constraint failed: case_items' });
    }
    const now = this.now();
    const next: Row = existing ? { ...existing, ...row, id, updated_at: now } : { created_at: now, updated_at: now, ...row, id };
    if (name === 'case_items' && next.added_at == null) next.added_at = now;
    t.set(String(id), next);
    return { ...next };
  }

  list(q: ListQuery): Row[] {
    let rows = this.rows(q.table).filter((r) => (q.where ?? []).every((w) => match(r, w)));
    for (const o of [...(q.orderBy ?? [])].reverse()) {
      rows = [...rows].sort((a, b) => {
        const x = a[o.col], y = b[o.col];
        const c = x == null ? (y == null ? 0 : -1) : y == null ? 1 : x < y ? -1 : x > y ? 1 : 0;
        return o.desc ? -c : c;
      });
    }
    return rows.slice(q.offset ?? 0, (q.offset ?? 0) + (q.limit ?? 500)).map((r) => ({ ...r }));
  }

  graphCase(caseId: string): GraphData {
    const ids = new Set(this.rows('case_items').filter((i) => i.case_id === caseId && i.kind === 'entity' && i.ref_id).map((i) => i.ref_id));
    const nodes = this.rows('entities').filter((e) => ids.has(e.id));
    const edges = this.rows('relationships').filter((r) => ids.has(r.from_id) && ids.has(r.to_id) && r.status !== 'rejected').map((r) => {
      const ev = this.rows('evidence').filter((e) => e.relationship_id === r.id);
      return { ...r, evidenceCount: ev.length, evidenceIndependent: new Set(ev.map((e) => e.origin_key ?? e.document_id ?? e.article_id ?? e.url ?? e.id)).size };
    });
    return { nodes, edges, truncated: false };
  }

  handlers(extra: RpcHandlers = {}): RpcHandlers {
    return {
      'repo.get': ({ table, id }) => { const r = this.table(table).get(String(id)); return r ? { ...r } : null; },
      'repo.list': (q) => this.list(q),
      'repo.count': ({ table, where }) => this.list({ table, where, limit: 1e9 }).length,
      'repo.upsert': ({ table, row }) => this.upsert(table, row),
      'repo.upsert_many': ({ table, rows }) => { rows.forEach((r) => this.upsert(table, r)); return { count: rows.length }; },
      'repo.delete': ({ table, id }) => ({ deleted: this.table(table).delete(String(id)) ? 1 : 0 }),
      'repo.delete_where': ({ table, where }) => {
        let deleted = 0;
        for (const r of this.list({ table, where, limit: 1e9 })) if (this.table(table).delete(String(r.id))) deleted++;
        return { deleted };
      },
      'news.volume': ({ from, to, bucketMs, country, byCountry }) => {
        const groups = new Map<string, Row[]>();
        for (const a of this.rows('news_articles')) {
          if (a.published_at < from || a.published_at >= to) continue;
          if (country && String(a.country ?? '').toUpperCase() !== country.toUpperCase()) continue;
          const b = Math.floor((a.published_at - from) / bucketMs);
          const key = `${b}\n${byCountry === false ? '' : a.country ?? ''}`;
          const list = groups.get(key);
          if (list) list.push(a); else groups.set(key, [a]);
        }
        return [...groups].map(([key, list]) => {
          const [b, c] = key.split('\n');
          return {
            t: from + Number(b) * bucketMs, country: byCountry === false ? null : (c || null), n: list.length,
            stories: new Set(list.map((a) => a.cluster_id ?? a.id)).size, publishers: new Set(list.map((a) => a.publisher)).size,
          };
        });
      },
      'events.query': (q) => {
        const time = (e: Row) => e.event_time ?? e.published_at ?? e.first_seen_at ?? e.fetched_at;
        return this.rows('events').filter((e) => (!q.layerIds || q.layerIds.includes(e.layer_id))
          && (q.from == null || time(e) >= q.from) && (q.to == null || time(e) <= q.to)
          && (q.country == null || e.country === q.country) && (q.minSeverity == null || (e.severity ?? 0) >= q.minSeverity)
          && (!q.open || e.ended_at == null)).slice(0, q.limit ?? 5000);
      },
      'graph.case': ({ caseId }) => this.graphCase(caseId),
      ...extra,
    };
  }

  /** rpc-Ersatz für `vi.mock('@/core/rpc')`: zeichnet Aufrufe auf */
  rpc(extra: RpcHandlers = {}) {
    const mock = rpcMock(this.handlers(extra));
    return (cmd: string, args: any) => { this.calls.push({ cmd, args }); return mock(cmd as never, args); };
  }
}

function match(r: Row, [col, op, value]: Where): boolean {
  const v = r[col];
  switch (op) {
    case '=': return value == null ? v == null : v === value;
    case '!=': return value == null ? v != null : v !== value;
    case '<': return v != null && v < value;
    case '<=': return v != null && v <= value;
    case '>': return v != null && v > value;
    case '>=': return v != null && v >= value;
    case 'in': return Array.isArray(value) && value.includes(v);
    case 'like': return typeof v === 'string' && new RegExp(`^${String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`, 'i').test(v);
    case 'isnull': return v == null;
    case 'notnull': return v != null;
  }
}
