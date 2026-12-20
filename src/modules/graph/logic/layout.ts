import { indexGraph, type Group } from './analysis';
import type { LayoutKind } from './compute';
import type { Coords } from './layouts';
import { SPACING, type GothamGraph, type Positions, type Visibility } from './model';
import { runJob } from './run-job';
import { seedPoint } from './seed';

export interface LayoutOptions {
  visible?: Visibility;
  /** Mitte (radial) bzw. oberster Knoten (hierarchisch); Standard: automatisch */
  root?: string;
  /** Nur diese Knoten bewegen, z. B. frisch hinzugefügte; startet von den aktuellen Positionen */
  only?: Iterable<string>;
  /** Auch von Hand verschobene Knoten neu anordnen. Fixierte bleiben immer stehen. */
  ignoreManual?: boolean;
  /** Raster nach Gruppen ordnen */
  groups?: Group[];
  signal?: AbortSignal;
  onProgress?: (done: number, total: number, positions: Positions) => void;
}

const iterationsFor = (n: number) => (n <= 500 ? 600 : n <= 2000 ? 400 : n <= 6000 ? 250 : 120);

/** Berechnet neue Positionen, ohne den Graphen zu ändern. Enthalten sind nur Knoten, die sich bewegen dürfen. */
export async function computeLayout(graph: GothamGraph, layout: LayoutKind, opts: LayoutOptions = {}): Promise<Positions> {
  const { ids, index, topo } = indexGraph(graph, { visible: opts.visible, includeProposed: true });
  const only = opts.only && new Set(opts.only);
  const held = Uint8Array.from(ids, (id) => {
    const a = graph.getNodeAttributes(id);
    return a.fixed || (a.manual && !opts.ignoreManual) || (only && !only.has(id)) ? 1 : 0;
  });
  if (!held.includes(0)) return new Map();

  const at: Coords = { x: new Float64Array(ids.length), y: new Float64Array(ids.length) };
  let hx = 0, hy = 0, heldCount = 0;
  ids.forEach((id, v) => {
    const a = graph.getNodeAttributes(id);
    at.x[v] = a.x;
    at.y[v] = a.y;
    if (held[v]) { hx += a.x; hy += a.y; heldCount++; }
  });
  if (layout === 'force' && !only) {
    // Fester Startwert je Kennung: gleiche Eingabe, gleiches Bild
    const radius = SPACING * Math.sqrt(ids.length);
    ids.forEach((id, v) => {
      if (held[v]) return;
      const p = seedPoint(id, radius);
      at.x[v] = p.x + (heldCount ? hx / heldCount : 0);
      at.y[v] = p.y + (heldCount ? hy / heldCount : 0);
    });
  }
  const toPositions = (c: Coords): Positions => {
    const out: Positions = new Map();
    ids.forEach((id, v) => { if (!held[v]) out.set(id, { x: c.x[v], y: c.y[v] }); });
    return out;
  };
  const { onProgress } = opts;
  const result = await runJob(
    {
      kind: 'layout', layout, topo, held, ...at,
      root: index.get(opts.root ?? '') ?? -1,
      order: gridOrder(graph, ids, index, opts.groups),
      iterations: iterationsFor(ids.length),
    },
    { signal: opts.signal, onProgress: onProgress && ((done, total, c) => onProgress(done, total, toPositions(c))) },
  );
  return toPositions(result);
}

function gridOrder(graph: GothamGraph, ids: string[], index: Map<string, number>, groups: Group[] = []): Uint32Array {
  const rank = new Map<string, number>();
  groups.forEach((g, i) => { for (const id of g.nodes) rank.set(id, i); });
  const key = (id: string) => {
    const a = graph.getNodeAttributes(id);
    return { rank: rank.get(id) ?? groups.length, type: a.entityType, label: a.label };
  };
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const sorted = ids.map((id) => ({ id, ...key(id) }))
    .sort((a, b) => a.rank - b.rank || cmp(a.type, b.type) || cmp(a.label, b.label) || cmp(a.id, b.id));
  return Uint32Array.from(sorted, (s) => index.get(s.id)!);
}
