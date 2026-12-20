import type { Bi } from '@/core/types';
import { db } from '@/core/db';
import type { Topology } from './layouts';
import { objectTypeLabel, type GothamGraph, type NodeAttrs, type RelationStatus, type Visibility } from './model';
import { runJob, type RunOptions } from './run-job';

/* ── Filter ───────────────────────────────────────────────────────────── */
export interface GraphFilter {
  /** fehlt = alle, leere Liste = keine */
  entityTypes?: string[];
  relTypes?: string[];
  statuses?: RelationStatus[];
  /** Beziehungen, deren Gültigkeit den Zeitraum berührt */
  period?: { from: number; to: number };
  /** Beziehungen ohne Gültigkeitsangabe bei aktivem Zeitraum; Standard: anzeigen */
  undated?: 'keep' | 'drop';
  /** Knoten ohne sichtbare Beziehung ausblenden */
  hideIsolated?: boolean;
}
export interface FilterResult extends Visibility {
  /** Beziehungen ohne Zeitangabe, über die der Zeitfilter nichts aussagen kann */
  undatedEdges: number;
}

/** Berechnet die sichtbare Teilmenge; der Graph selbst bleibt unverändert. */
export function filterGraph(graph: GothamGraph, f: GraphFilter = {}): FilterResult {
  const allows = <T>(list: T[] | undefined) => {
    const set = list && new Set(list);
    return (v: T) => !set || set.has(v);
  };
  const entityOk = allows(f.entityTypes);
  const relOk = allows(f.relTypes);
  const statusOk = allows(f.statuses);
  const result: FilterResult = { nodes: new Set(), edges: new Set(), undatedEdges: 0 };
  graph.forEachNode((id, a) => { if (!a.hidden && entityOk(a.entityType)) result.nodes.add(id); });
  const linked = new Set<string>();
  graph.forEachEdge((id, e, source, target) => {
    if (!result.nodes.has(source) || !result.nodes.has(target) || !relOk(e.relType) || !statusOk(e.status)) return;
    if (f.period) {
      if (e.validFrom == null && e.validTo == null) {
        if (f.undated === 'drop') return;
        result.undatedEdges++;
      } else if ((e.validFrom ?? -Infinity) > f.period.to || (e.validTo ?? Infinity) < f.period.from) return;
    }
    result.edges.add(id);
    linked.add(source).add(target);
  });
  if (f.hideIsolated) result.nodes = linked;
  return result;
}

/** Vorkommende Werte samt Anzahl, für die Filterauswahl. */
export function facets(graph: GothamGraph) {
  const entityTypes: Record<string, number> = {};
  const relTypes: Record<string, number> = {};
  const statuses: Record<RelationStatus, number> = { confirmed: 0, proposed: 0, rejected: 0 };
  graph.forEachNode((_, a) => { entityTypes[a.entityType] = (entityTypes[a.entityType] ?? 0) + 1; });
  graph.forEachEdge((_, e) => { relTypes[e.relType] = (relTypes[e.relType] ?? 0) + 1; statuses[e.status]++; });
  return { entityTypes, relTypes, statuses };
}

/* ── Kennzahlen ───────────────────────────────────────────────────────── */
export interface MetricOptions extends RunOptions {
  visible?: Visibility;
  /** Ungeprüfte Vorschläge mitzählen; Standard: nein, sonst verfälschen sie das Ergebnis */
  includeProposed?: boolean;
}
export interface IndexedGraph { ids: string[]; index: Map<string, number>; topo: Topology }

/** Überführt den (sichtbaren) Graphen in Zahlenfelder, sortiert nach Kennung. */
export function indexGraph(
  graph: GothamGraph,
  { visible, includeProposed }: Pick<MetricOptions, 'visible' | 'includeProposed'>,
): IndexedGraph {
  const ids = graph.filterNodes((id, a) => (visible ? visible.nodes.has(id) : !a.hidden)).sort();
  const index = new Map(ids.map((id, i) => [id, i]));
  const pairs: [number, number][] = [];
  graph.forEachEdge((id, e, source, target) => {
    const s = index.get(source);
    const t = index.get(target);
    if (s == null || t == null || s === t) return;
    if ((visible && !visible.edges.has(id)) || (!includeProposed && e.proposed)) return;
    pairs.push([s, t]);
  });
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return { ids, index, topo: { n: ids.length, edges: Uint32Array.from(pairs.flat()) } };
}

export interface Degree { in: number; out: number; total: number; neighbors: number; /** Anteil der direkt verbundenen Knoten, 0..1 */ centrality: number }

export function degrees(graph: GothamGraph, opts: Pick<MetricOptions, 'visible' | 'includeProposed'> = {}): Map<string, Degree> {
  const { ids, topo } = indexGraph(graph, opts);
  const list = ids.map(() => ({ in: 0, out: 0, near: new Set<number>() }));
  for (let i = 0; i < topo.edges.length; i += 2) {
    const s = topo.edges[i];
    const t = topo.edges[i + 1];
    list[s].out++;
    list[t].in++;
    list[s].near.add(t);
    list[t].near.add(s);
  }
  return new Map(list.map((d, i) => [ids[i], {
    in: d.in, out: d.out, total: d.in + d.out, neighbors: d.near.size,
    centrality: ids.length > 1 ? d.near.size / (ids.length - 1) : 0,
  }]));
}

/** Vermittlungszentralität 0..1. `sampled` = bei sehr großen Graphen geschätzt. */
export async function betweenness(graph: GothamGraph, opts: MetricOptions = {}): Promise<{ scores: Map<string, number>; sampled: boolean }> {
  const { ids, topo } = indexGraph(graph, opts);
  const r = await runJob({ kind: 'betweenness', topo, maxSources: 5000 }, opts);
  return { scores: new Map(ids.map((id, i) => [id, r.score[i]])), sampled: r.sampled };
}

export interface Clusters { byNode: Map<string, number>; count: number; modularity: number }

/** Louvain-Cluster; 0 ist der größte. Gleicher Graph ergibt gleiche Nummern. */
export async function clusters(graph: GothamGraph, opts: MetricOptions & { resolution?: number } = {}): Promise<Clusters> {
  const { ids, topo } = indexGraph(graph, opts);
  const r = await runJob({ kind: 'communities', topo, resolution: opts.resolution ?? 1 }, opts);
  return { byNode: new Map(ids.map((id, i) => [id, r.community[i]])), count: r.count, modularity: r.modularity };
}

/* ── Gruppierung ──────────────────────────────────────────────────────── */
export type Grouping =
  | { by: 'none' }
  | { by: 'type' | 'country' | 'origin' | 'cluster' }
  | { by: 'property'; key: string };

export interface Group {
  id: string; label: Bi; nodes: string[];
  /** Knoten ohne Angabe zu diesem Merkmal */
  missing: boolean;
  /** umschließender Kreis */
  x: number; y: number; radius: number;
}

const MISSING: Bi = { de: 'Ohne Angabe', en: 'Not specified' };
const MIXED: Bi = { de: 'Mehrere Werte', en: 'Multiple values' };

/** Wert einer Eigenschaft je Objekt. `null` = mehrere verschiedene Werte. */
async function propertyValues(ids: string[], key: string): Promise<Map<string, string | null>> {
  const values = new Map<string, string | null>();
  for (let i = 0; i < ids.length; i += 5000) {
    const rows = await db.list('entity_properties', {
      where: [['entity_id', 'in', ids.slice(i, i + 5000)], ['key', '=', key]], limit: 50_000,
    });
    for (const r of rows) {
      const value = String(r.value).trim();
      const old = values.get(r.entity_id);
      values.set(r.entity_id, old === undefined || old === value ? value : null);
    }
  }
  return values;
}

/** Teilt die sichtbaren Knoten in Gruppen, größte zuerst, „ohne Angabe" zuletzt. */
export async function groupNodes(graph: GothamGraph, grouping: Grouping, opts: MetricOptions = {}): Promise<Group[]> {
  if (grouping.by === 'none') return [];
  const ids = graph.filterNodes((id, a) => (opts.visible ? opts.visible.nodes.has(id) : !a.hidden)).sort();
  let read: (id: string, a: NodeAttrs) => { key: string; label: Bi } | null;
  const same = (v: string | null | undefined) => (v ? { key: v, label: { de: v, en: v } } : null);
  if (grouping.by === 'type') read = (_, a) => ({ key: a.entityType, label: objectTypeLabel(a.entityType) });
  else if (grouping.by === 'cluster') {
    const { byNode } = await clusters(graph, opts);
    read = (id) => {
      const k = byNode.get(id);
      return k == null ? null : { key: String(k), label: { de: `Cluster ${k + 1}`, en: `Cluster ${k + 1}` } };
    };
  } else if (grouping.by === 'property') {
    const values = await propertyValues(ids, grouping.key);
    read = (id) => (values.get(id) === null ? { key: '\u0000mixed', label: MIXED } : same(values.get(id)));
  } else {
    const field = grouping.by;
    read = (_, a) => same(a[field]);
  }
  const groups = new Map<string, Group>();
  for (const id of ids) {
    if (!graph.hasNode(id)) continue; // während des Ladens entfernt
    const v = read(id, graph.getNodeAttributes(id));
    const key = v?.key ?? '';
    const group = groups.get(key);
    if (group) group.nodes.push(id);
    else groups.set(key, { id: key, label: v?.label ?? MISSING, missing: !v, nodes: [id], x: 0, y: 0, radius: 0 });
  }
  const list = [...groups.values()].sort((a, b) => Number(a.missing) - Number(b.missing) || b.nodes.length - a.nodes.length || (a.id < b.id ? -1 : 1));
  updateGroupBounds(graph, list);
  return list;
}

/** Umrisse nach Positionsänderungen nachführen. */
export function updateGroupBounds(graph: GothamGraph, groups: Group[]): void {
  for (const g of groups) {
    const at = g.nodes.filter((id) => graph.hasNode(id)).map((id) => graph.getNodeAttributes(id));
    if (!at.length) continue;
    g.x = at.reduce((s, p) => s + p.x, 0) / at.length;
    g.y = at.reduce((s, p) => s + p.y, 0) / at.length;
    g.radius = Math.max(...at.map((p) => Math.hypot(p.x - g.x, p.y - g.y) + p.size));
  }
}

