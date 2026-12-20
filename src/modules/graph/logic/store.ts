import type { Row } from '@/core/contracts';
import { db } from '@/core/db';
import { rpc } from '@/core/rpc';
import type { GraphFilter, Grouping } from './analysis';
import { buildGraph } from './build';
import type { Point } from './model';
import { GraphView } from './view';

interface SavedNode { x: number; y: number; fixed?: boolean; manual?: boolean; hidden?: boolean }
interface SavedView { version: 1; nodes: Record<string, SavedNode>; grouping: Grouping; filter: GraphFilter }

export interface GraphViewInfo { id: string; name: string; caseId: string | null; updatedAt: number }
export interface LoadedGraphView extends GraphViewInfo {
  view: GraphView; filter: GraphFilter;
  /** Gespeicherte Objekte, die es nicht mehr gibt */
  missing: string[];
  /** Seit dem Speichern zusammengeführte Objekte: alte → neue Kennung */
  merged: Map<string, string>;
}

const info = (r: Row): GraphViewInfo => ({ id: r.id, name: r.name, caseId: r.case_id ?? null, updatedAt: r.updated_at });

export async function listGraphViews(caseId?: string): Promise<GraphViewInfo[]> {
  const rows = await db.list('graph_layouts', { where: caseId ? [['case_id', '=', caseId]] : [], orderBy: [{ col: 'updated_at', desc: true }] });
  return rows.map(info);
}

/** Speichert Anordnung, Gruppierung und Filter. Die Objekte selbst bleiben in der Datenbank und werden beim Öffnen frisch gelesen. */
export async function saveGraphView(view: GraphView, o: { id?: string; name: string; caseId?: string | null; filter?: GraphFilter }): Promise<GraphViewInfo> {
  const nodes: SavedView['nodes'] = {};
  view.graph.forEachNode((id, a) => {
    nodes[id] = { x: a.x, y: a.y, ...(a.fixed && { fixed: true }), ...(a.manual && { manual: true }), ...(a.hidden && { hidden: true }) };
  });
  const data: SavedView = { version: 1, nodes, grouping: view.grouping, filter: o.filter ?? {} };
  const row: Row = { name: o.name, data_json: data };
  if (o.id) row.id = o.id;
  if (o.caseId !== undefined) row.case_id = o.caseId;
  return info(await db.save('graph_layouts', row));
}

export const deleteGraphView = (id: string) => db.remove('graph_layouts', id);

export async function loadGraphView(id: string): Promise<LoadedGraphView> {
  const row = await db.get('graph_layouts', id);
  if (!row) throw new Error('Gespeicherte Graphansicht nicht gefunden');
  const saved = row.data_json as Partial<SavedView> | null;
  if (saved?.version !== 1 || typeof saved.nodes !== 'object' || !saved.nodes) throw new Error('Gespeicherte Graphansicht ist beschädigt oder zu neu');
  const ids = Object.keys(saved.nodes);
  // depth 0: nur diese Objekte und die Beziehungen zwischen ihnen
  const graph = buildGraph(ids.length
    ? await rpc('graph.neighbors', { ids, depth: 0, includeProposed: true })
    : { nodes: [], edges: [], truncated: false });

  const merged = await resolveMerged(ids.filter((n) => !graph.hasNode(n)));
  const valid = (p: Point) => Number.isFinite(p.x) && Number.isFinite(p.y);
  const place = (target: string, n: SavedNode) => {
    if (graph.hasNode(target) && valid(n)) {
      graph.mergeNodeAttributes(target, { x: n.x, y: n.y, fixed: !!n.fixed, manual: !!n.manual, hidden: !!n.hidden });
    }
  };
  for (const [from, to] of merged) place(to, saved.nodes[from]);
  for (const n of ids) place(n, saved.nodes[n]); // die eigene Position geht vor
  return {
    ...info(row), view: new GraphView(graph, saved.grouping), filter: saved.filter ?? {}, merged,
    missing: ids.filter((n) => !graph.hasNode(n) && !graph.hasNode(merged.get(n) ?? '')),
  };
}

/** Folgt `merged_into` bis zum verbliebenen Objekt. */
async function resolveMerged(ids: string[]): Promise<Map<string, string>> {
  const next = new Map<string, string>();
  let open = ids;
  for (let round = 0; open.length && round < 16; round++) {
    const rows = await db.list('entities', { where: [['id', 'in', open.slice(0, 10_000)], ['merged_into', 'notnull']], limit: 10_000 });
    for (const r of rows) next.set(r.id, r.merged_into);
    open = rows.map((r) => r.merged_into as string).filter((id) => !next.has(id));
  }
  const out = new Map<string, string>();
  for (const id of ids) {
    let to = next.get(id);
    for (let i = 0; to && next.has(to) && i < 16; i++) to = next.get(to);
    if (to) out.set(id, to);
  }
  return out;
}
