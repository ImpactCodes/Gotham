import { MultiDirectedGraph } from 'graphology';
import type { GraphData, NeighborData, Row } from '@/core/contracts';
import { SPACING, type EdgeAttrs, type GothamGraph, type NodeAttrs, type RelationStatus } from './model';
import { hash, seedPoint } from './seed';
import { Spots } from './spots';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Nur ausdrücklich bestätigte Beziehungen gelten als geprüft. */
const toStatus = (v: unknown): RelationStatus => (v === 'confirmed' || v === 'rejected' ? v : 'proposed');

type Content<T, K extends keyof T> = Omit<T, K>;
const nodeContent = (row: Row): Content<NodeAttrs, 'x' | 'y' | 'size' | 'fixed' | 'manual' | 'hidden'> => ({
  label: row.name || row.id,
  entityType: row.type || 'custom',
  country: row.country ?? null,
  lat: num(row.lat), lon: num(row.lon),
  origin: row.origin ?? 'manual',
  row,
});
const edgeAttrs = (row: Row): EdgeAttrs => {
  const status = toStatus(row.status);
  return {
    label: row.label || row.type || '',
    relType: row.type ?? '',
    status, proposed: status !== 'confirmed',
    confidence: num(row.confidence),
    validFrom: num(row.valid_from), validTo: num(row.valid_to),
    origin: row.origin ?? 'manual',
    rationale: row.rationale ?? null,
    evidenceCount: num(row.evidenceCount), evidenceIndependent: num(row.evidenceIndependent),
    row,
  };
};

const byId = (a: Row, b: Row) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export interface MergeResult {
  addedNodes: string[]; addedEdges: string[];
  /** Treffer, die der Nutzer zuvor ausgeblendet hat; sie bleiben ausgeblendet. */
  hiddenHits: string[];
  /** Beziehungen, deren Endpunkte nicht geladen sind */
  danglingEdges: number;
  truncated: boolean;
  /** Nachbarn, die der Kern am Limit ausgelassen hat (immer dieselben: die mit den kleinsten Kennungen bleiben) */
  omitted: number;
}

type MergeInput = GraphData & Partial<Pick<NeighborData, 'omitted'>>;
type Placed = { id: string; x: number; y: number };

interface Prepared { data: MergeInput; fresh: Map<string, Row>; edges: Row[]; danglingEdges: number }

/** Neue Knoten und Beziehungen mit bekannten Enden; liest den Graphen nur. */
function prepare(graph: GothamGraph, data: MergeInput): Prepared {
  const fresh = new Map<string, Row>();
  for (const row of [...data.nodes].sort(byId)) if (!graph.hasNode(row.id)) fresh.set(row.id, row);
  let danglingEdges = 0;
  const known = (id: string) => graph.hasNode(id) || fresh.has(id);
  const edges = data.edges.filter((e) => {
    if (known(e.from_id) && known(e.to_id)) return true;
    danglingEdges++;
    return false;
  }).sort(byId);
  return { data, fresh, edges, danglingEdges };
}

/**
 * Schreibt alles auf einmal in den Graphen. Bei der schrittweisen Fassung kann sich der Graph seit `prepare` geändert haben:
 * Ein inzwischen vorhandener Knoten wird zusammengeführt statt neu angelegt, eine Beziehung ohne Ende zählt als `danglingEdges`.
 */
function apply(graph: GothamGraph, prep: Prepared, positions: Placed[]): MergeResult {
  const { data } = prep;
  const result: MergeResult = { addedNodes: [], addedEdges: [], hiddenHits: [], danglingEdges: prep.danglingEdges, truncated: data.truncated, omitted: data.omitted ?? 0 };
  for (const row of [...data.nodes].sort(byId)) {
    if (prep.fresh.has(row.id) && !graph.hasNode(row.id)) continue;
    if (graph.getNodeAttribute(row.id, 'hidden')) result.hiddenHits.push(row.id);
    graph.mergeNodeAttributes(row.id, nodeContent(row));
  }
  for (const p of positions) {
    if (graph.hasNode(p.id)) continue;
    graph.addNode(p.id, { ...nodeContent(prep.fresh.get(p.id)!), x: p.x, y: p.y, size: 0, fixed: false, manual: false, hidden: false });
    result.addedNodes.push(p.id);
  }
  for (const row of prep.edges) {
    if (!graph.hasNode(row.from_id) || !graph.hasNode(row.to_id)) {
      result.danglingEdges++;
      continue;
    }
    const attrs = edgeAttrs(row);
    if (graph.hasEdge(row.id)) {
      const moved = graph.source(row.id) !== row.from_id || graph.target(row.id) !== row.to_id;
      if (attrs.status !== 'rejected' && !moved) {
        graph.replaceEdgeAttributes(row.id, attrs);
        continue;
      }
      graph.dropEdge(row.id);
    }
    if (attrs.status === 'rejected') continue;
    graph.addEdgeWithKey(row.id, row.from_id, row.to_id, attrs);
    result.addedEdges.push(row.id);
  }
  if (data.truncated) {
    graph.setAttribute('truncated', true);
    graph.setAttribute('omitted', (graph.getAttribute('omitted') ?? 0) + result.omitted);
  }
  updateSizes(graph);
  return result;
}

/**
 * Führt neue Ergebnisse in den Graphen ein. Vorhandene Knoten behalten Position, Fixierung und Sichtbarkeit;
 * neue landen auf freien Plätzen neben ihren Nachbarn (sonst neben `around`). Läuft am Stück; für große Ergebnisse
 * auf dem Hauptthread `mergeGraphDataAsync` verwenden (gleiches Ergebnis).
 */
export function mergeGraphData(graph: GothamGraph, data: MergeInput, around: string[] = []): MergeResult {
  const prep = prepare(graph, data);
  const steps = placeNew(graph, prep.fresh, prep.edges, around);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return apply(graph, prep, step.value);
}

export interface MergeOptions {
  /** Höchstdauer eines Rechenschritts am Stück (ms), danach bekommt der Hauptthread die Kontrolle zurück. Standard 12. */
  sliceMs?: number;
  /** Bricht vor dem Schreiben ab (`AbortError`); der Graph bleibt dann unverändert. */
  signal?: AbortSignal;
  /** Für Tests: wie zwischen den Schritten gewartet wird */
  yieldTo?: () => Promise<void>;
}

/** Gibt den Hauptthread frei: `scheduler.yield()` (WebView2/Chromium), sonst ein Zeitgeber. */
const yieldToMain = (): Promise<void> => {
  const s = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  return s?.yield ? s.yield() : new Promise((resolve) => setTimeout(resolve, 0));
};

/**
 * Wie `mergeGraphData`, aber die Platzsuche für neue Knoten läuft in kurzen Schritten (Standard je 12 ms) und gibt
 * dazwischen den Hauptthread frei; geschrieben wird der Graph erst am Ende, in einem Zug. Positionen und Ergebnis sind
 * dieselben wie bei `mergeGraphData`, solange sich der Graph währenddessen nicht ändert.
 */
export async function mergeGraphDataAsync(graph: GothamGraph, data: MergeInput, around: string[] = [], opts: MergeOptions = {}): Promise<MergeResult> {
  const slice = Math.max(1, opts.sliceMs ?? 12);
  const pause = opts.yieldTo ?? yieldToMain;
  const stop = () => { if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError'); };
  stop();
  const prep = prepare(graph, data);
  const steps = placeNew(graph, prep.fresh, prep.edges, around);
  let started = performance.now();
  let step = steps.next();
  while (!step.done) {
    if (performance.now() - started >= slice) {
      await pause();
      stop();
      started = performance.now();
    }
    step = steps.next();
  }
  stop();
  return apply(graph, prep, step.value);
}

/** Positionen der neuen Knoten. Ein Schritt je platziertem Knoten; die Lage der vorhandenen wird beim ersten Schritt gelesen. */
function* placeNew(graph: GothamGraph, fresh: Map<string, Row>, edges: Row[], around: string[]): Generator<void, Placed[], void> {
  if (!graph.order) {
    const radius = SPACING * Math.sqrt(fresh.size);
    return [...fresh.keys()].map((id) => ({ id, ...seedPoint(id, radius) }));
  }
  const placed = new Map<string, { x: number; y: number }>();
  const spots = new Spots(SPACING * 0.75);
  // Kopie der Lage: Verschiebt der Nutzer einen Knoten, während die schrittweise Fassung wartet, rechnet sie mit dem Stand vom Start
  graph.forEachNode((id, a) => {
    placed.set(id, { x: a.x, y: a.y });
    spots.add(a.x, a.y);
  });
  const neighbors = new Map<string, string[]>([...fresh.keys()].map((id) => [id, []]));
  for (const e of edges) {
    neighbors.get(e.from_id)?.push(e.to_id);
    neighbors.get(e.to_id)?.push(e.from_id);
  }
  const center = (ids: Iterable<string>) => {
    let x = 0, y = 0, n = 0;
    for (const id of ids) {
      const p = placed.get(id);
      if (p) { x += p.x; y += p.y; n++; }
    }
    return n ? { x: x / n, y: y / n } : null;
  };
  const fallback = center(around) ?? center(graph.nodes())!;
  const out: Placed[] = [];
  // Ringweise nach außen: erst Nachbarn vorhandener Knoten, dann deren Nachbarn
  let open = [...fresh.keys()];
  while (open.length) {
    const ring = open.map((id) => ({ id, c: center(neighbors.get(id)!) })).filter((r) => r.c);
    if (!ring.length) ring.push({ id: open[0], c: fallback });
    for (const r of ring) {
      const p = spots.claim(r.c!.x, r.c!.y, (hash(r.id) / 4294967296) * Math.PI * 2);
      placed.set(r.id, p);
      out.push({ id: r.id, ...p });
      yield;
    }
    open = open.filter((id) => !placed.has(id));
  }
  return out;
}

/**
 * Größe nach Grad. Ohne Hinweis `attributes: ['size']`: Mit diesem Hinweis zeichnet Sigma 4 nur nach und wirft für Knoten,
 * die im selben Zug hinzukamen, „can't be repaint" (Wunsch 6 aus U7); ohne ihn ordnet Sigma die Knoten neu ein.
 */
function updateSizes(graph: GothamGraph): void {
  graph.updateEachNodeAttributes((id, a) => ({ ...a, size: Math.min(18, 4 + 1.6 * Math.sqrt(graph.degree(id))) }));
}

/** Zeilen aus `entities` und `relationships` → Graph. Mehrere Kanten zwischen denselben Knoten sind erlaubt. */
export function buildGraph(data: GraphData): GothamGraph {
  const graph: GothamGraph = new MultiDirectedGraph<NodeAttrs, EdgeAttrs, { truncated: boolean }>();
  graph.setAttribute('truncated', data.truncated);
  mergeGraphData(graph, data);
  return graph;
}
