import { SPACING } from './model';
import { Spots } from './spots';

/** Graph als Zahlenfelder; Knotenindex = Rang der sortierten Kennung, damit das Ergebnis nicht von der Ladereihenfolge abhängt. */
export interface Topology {
  n: number;
  /** Paare [Start, Ziel] ohne Schleifen */
  edges: Uint32Array;
}
export interface Coords { x: Float64Array; y: Float64Array }

/** Nachbarlisten im CSR-Format. `direction` 0: beide Richtungen, 1: nur ausgehend, ohne Doppelte. */
export function adjacency({ n, edges }: Topology, direction: 0 | 1 = 0): { start: Uint32Array; list: Uint32Array } {
  const sets: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < edges.length; i += 2) {
    sets[edges[i]].push(edges[i + 1]);
    if (!direction) sets[edges[i + 1]].push(edges[i]);
  }
  const start = new Uint32Array(n + 1);
  const flat: number[] = [];
  for (let v = 0; v < n; v++) {
    const sorted = [...new Set(sets[v])].sort((a, b) => a - b);
    for (const w of sorted) flat.push(w);
    start[v + 1] = flat.length;
  }
  return { start, list: Uint32Array.from(flat) };
}

/** Zusammenhangskomponenten, größte zuerst. */
function components({ start, list }: ReturnType<typeof adjacency>, n: number): number[][] {
  const seen = new Uint8Array(n);
  const out: number[][] = [];
  for (let s = 0; s < n; s++) {
    if (seen[s]) continue;
    seen[s] = 1;
    const comp = [s];
    for (let i = 0; i < comp.length; i++) {
      for (let k = start[comp[i]]; k < start[comp[i] + 1]; k++) {
        if (!seen[list[k]]) { seen[list[k]] = 1; comp.push(list[k]); }
      }
    }
    out.push(comp.sort((a, b) => a - b));
  }
  return out.sort((a, b) => b.length - a.length || a[0] - b[0]);
}

/** Ordnet Teilbilder zeilenweise an und zentriert das Ganze um (0, 0). */
function packBlocks(blocks: number[][], c: Coords): void {
  const gap = SPACING * 2;
  const boxes = blocks.map((nodes) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const v of nodes) {
      x0 = Math.min(x0, c.x[v]); x1 = Math.max(x1, c.x[v]);
      y0 = Math.min(y0, c.y[v]); y1 = Math.max(y1, c.y[v]);
    }
    return { nodes, x0, y0, w: x1 - x0 + gap, h: y1 - y0 + gap };
  });
  const area = boxes.reduce((s, b) => s + b.w * b.h, 0);
  const width = Math.max(Math.sqrt(area) * 1.3, ...boxes.slice(0, 1).map((b) => b.w));
  let x = 0, y = 0, rowHeight = 0, right = 0;
  for (const b of boxes) {
    if (x > 0 && x + b.w > width) { x = 0; y += rowHeight; rowHeight = 0; }
    for (const v of b.nodes) { c.x[v] += x - b.x0; c.y[v] += y - b.y0; }
    x += b.w;
    right = Math.max(right, x);
    rowHeight = Math.max(rowHeight, b.h);
  }
  const cx = (right - gap) / 2;
  const cy = (y + rowHeight - gap) / 2;
  for (const b of boxes) for (const v of b.nodes) { c.x[v] -= cx; c.y[v] -= cy; }
}

/** Einzelne Knoten ohne Beziehung bilden zusammen ein Rasterfeld statt vieler eigener Zeilen. */
function splitIsolated(comps: number[][], c: Coords): { connected: number[][]; blocks: number[][] } {
  const connected = comps.filter((k) => k.length > 1);
  const single = comps.filter((k) => k.length === 1).map((k) => k[0]);
  const cols = Math.ceil(Math.sqrt(single.length * 1.6));
  single.forEach((v, i) => { c.x[v] = (i % cols) * SPACING; c.y[v] = Math.floor(i / cols) * SPACING; });
  return { connected, blocks: single.length ? [...connected, single] : connected };
}

/** Positionen mit Mindestabstand bei fester Reihenfolge, möglichst nah an den Wunschwerten (isotone Regression). */
function spread(want: number[], gap: number): number[] {
  const sums: number[] = [];
  const counts: number[] = [];
  want.forEach((w, i) => {
    sums.push(w - i * gap);
    counts.push(1);
    while (sums.length > 1 && sums.at(-2)! / counts.at(-2)! > sums.at(-1)! / counts.at(-1)!) {
      const s = sums.pop()!;
      const k = counts.pop()!;
      sums[sums.length - 1] += s;
      counts[counts.length - 1] += k;
    }
  });
  const out: number[] = [];
  sums.forEach((s, b) => { for (let k = 0; k < counts[b]; k++) out.push(s / counts[b] + out.length * gap); });
  return out;
}

/**
 * Ebene je Knoten. Kreisfrei: längster Weg, jede Beziehung zeigt nach unten.
 * Mit Kreisen: Abstand von den Startknoten, sonst entstünden beliebig lange Ketten.
 */
function assignLevels(comp: number[], down: ReturnType<typeof adjacency>, both: ReturnType<typeof adjacency>, root: number, level: Int32Array): void {
  const bfs = (from: number[], adj: ReturnType<typeof adjacency>) => {
    for (const v of from) level[v] = 0;
    for (let i = 0; i < from.length; i++) {
      for (let k = adj.start[from[i]]; k < adj.start[from[i] + 1]; k++) {
        const w = adj.list[k];
        if (level[w] < 0) { level[w] = level[from[i]] + 1; from.push(w); }
      }
    }
  };
  if (comp.includes(root)) return bfs([root], both);

  const indeg = new Map<number, number>(comp.map((v) => [v, 0]));
  for (const v of comp) for (let k = down.start[v]; k < down.start[v + 1]; k++) indeg.set(down.list[k], indeg.get(down.list[k])! + 1);
  const sources = comp.filter((v) => !indeg.get(v));
  const queue = [...sources];
  for (const v of queue) level[v] = 0;
  for (let i = 0; i < queue.length; i++) {
    for (let k = down.start[queue[i]]; k < down.start[queue[i] + 1]; k++) {
      const w = down.list[k];
      level[w] = Math.max(level[w], level[queue[i]] + 1);
      indeg.set(w, indeg.get(w)! - 1);
      if (!indeg.get(w)) queue.push(w);
    }
  }
  if (queue.length === comp.length) return;

  for (const v of comp) level[v] = -1;
  if (sources.length) bfs(sources, down);
  const outdeg = (v: number) => down.start[v + 1] - down.start[v];
  for (const v of [...comp].sort((a, b) => outdeg(b) - outdeg(a) || a - b)) if (level[v] < 0) bfs([v], down);
}

export function hierarchicalLayout(topo: Topology, root = -1): Coords {
  const c: Coords = { x: new Float64Array(topo.n), y: new Float64Array(topo.n) };
  const both = adjacency(topo);
  const down = adjacency(topo, 1);
  const level = new Int32Array(topo.n).fill(-1);
  const { connected, blocks } = splitIsolated(components(both, topo.n), c);
  const rowGap = SPACING * 1.8;

  for (const comp of connected) {
    assignLevels(comp, down, both, root, level);
    const rows: number[][] = [];
    for (const v of comp) (rows[level[v]] ??= []).push(v);
    const maxPerRow = Math.max(14, Math.ceil(Math.sqrt(comp.length) * 2.5));
    for (const row of rows) row.forEach((v, i) => { c.x[v] = (i - (row.length - 1) / 2) * SPACING; });

    // Schwerpunktverfahren: abwechselnd nach Eltern und Kindern ausrichten
    for (let pass = 0; pass < 8; pass++) {
      const up = pass % 2 === 1;
      for (let r = 0; r < rows.length; r++) {
        const row = rows[up ? rows.length - 1 - r : r];
        const want = new Map<number, number>();
        for (const v of row) {
          let sum = 0, count = 0;
          for (let k = both.start[v]; k < both.start[v + 1]; k++) {
            const w = both.list[k];
            if (up ? level[w] > level[v] : level[w] < level[v]) { sum += c.x[w]; count++; }
          }
          want.set(v, count ? sum / count : c.x[v]);
        }
        row.sort((a, b) => want.get(a)! - want.get(b)! || a - b);
        const xs = spread(row.map((v) => want.get(v)!), SPACING);
        row.forEach((v, i) => { c.x[v] = xs[i]; });
      }
    }
    // Überbreite Ebenen umbrechen
    let y = 0;
    for (const row of rows) {
      const lines = Math.ceil(row.length / maxPerRow);
      if (lines > 1) {
        row.forEach((v, i) => {
          const line = Math.floor(i / maxPerRow);
          const inLine = Math.min(maxPerRow, row.length - line * maxPerRow);
          c.x[v] = ((i % maxPerRow) - (inLine - 1) / 2) * SPACING;
          c.y[v] = y + line * SPACING;
        });
      } else for (const v of row) c.y[v] = y;
      y += (lines - 1) * SPACING + rowGap;
    }
  }
  packBlocks(blocks, c);
  c.y.forEach((y, v) => { c.y[v] = -y; }); // Sigma: größeres y liegt weiter oben
  return c;
}

export function radialLayout(topo: Topology, root = -1): Coords {
  const c: Coords = { x: new Float64Array(topo.n), y: new Float64Array(topo.n) };
  const adj = adjacency(topo);
  const degree = (v: number) => adj.start[v + 1] - adj.start[v];
  const { connected, blocks } = splitIsolated(components(adj, topo.n), c);
  const depth = new Int32Array(topo.n).fill(-1);
  const leaves = new Float64Array(topo.n);

  for (const comp of connected) {
    const center = comp.includes(root) ? root : comp.reduce((best, v) => (degree(v) > degree(best) ? v : best));
    const order = [center];
    const children = new Map<number, number[]>();
    const perRing: number[] = [1];
    depth[center] = 0;
    for (let i = 0; i < order.length; i++) {
      const v = order[i];
      const own: number[] = [];
      for (let k = adj.start[v]; k < adj.start[v + 1]; k++) {
        const w = adj.list[k];
        if (depth[w] >= 0) continue;
        depth[w] = depth[v] + 1;
        perRing[depth[w]] = (perRing[depth[w]] ?? 0) + 1;
        own.push(w);
        order.push(w);
      }
      children.set(v, own);
    }
    for (let i = order.length - 1; i >= 0; i--) {
      leaves[order[i]] = Math.max(1, children.get(order[i])!.reduce((s, w) => s + leaves[w], 0));
    }
    const radius = [0];
    for (let d = 1; d < perRing.length; d++) radius[d] = Math.max(radius[d - 1] + SPACING * 1.6, (perRing[d] * SPACING) / (2 * Math.PI));
    const from = new Map<number, number>([[center, 0]]);
    for (const v of order) {
      let angle = from.get(v)!;
      const share = (Math.PI * 2) / leaves[center];
      const mid = angle + (leaves[v] * share) / 2;
      c.x[v] = Math.cos(mid) * radius[depth[v]];
      c.y[v] = Math.sin(mid) * radius[depth[v]];
      for (const w of children.get(v)!) { from.set(w, angle); angle += leaves[w] * share; }
    }
  }
  packBlocks(blocks, c);
  return c;
}

/** Raster in Reihenfolge `order`; Plätze festgehaltener Knoten bleiben frei. */
export function gridLayout(order: Uint32Array, held: Uint8Array, at: Coords): Coords {
  const c: Coords = { x: at.x.slice(), y: at.y.slice() };
  const { x: cx, y: cy } = heldCenter(held, at);
  const spots = new Spots(SPACING * 0.75);
  held.forEach((h, v) => { if (h) spots.add(at.x[v], at.y[v]); });
  const free = order.filter((v) => !held[v]);
  const cols = Math.max(1, Math.ceil(Math.sqrt(free.length * 1.6)));
  const rows = Math.ceil(free.length / cols);
  let cell = 0;
  for (const v of free) {
    for (;; cell++) {
      const x = cx + ((cell % cols) - (cols - 1) / 2) * SPACING;
      const y = cy - (Math.floor(cell / cols) - (rows - 1) / 2) * SPACING; // erste Zeile oben
      if (!spots.isFree(x, y)) continue;
      c.x[v] = x;
      c.y[v] = y;
      cell++;
      break;
    }
  }
  return c;
}

function heldCenter(held: Uint8Array, at: Coords): { x: number; y: number } {
  let x = 0, y = 0, n = 0;
  held.forEach((h, v) => { if (h) { x += at.x[v]; y += at.y[v]; n++; } });
  return n ? { x: x / n, y: y / n } : { x: 0, y: 0 };
}

/** Schiebt ein berechnetes Bild an die festgehaltenen Knoten heran und räumt deren Plätze frei. */
export function fitToHeld(c: Coords, held: Uint8Array, at: Coords): Coords {
  if (!held.includes(1)) return c;
  const target = heldCenter(held, at);
  const now = heldCenter(held, c);
  const heldSpots = new Spots(SPACING * 0.75);
  const all = new Spots(SPACING * 0.75);
  held.forEach((h, v) => {
    c.x[v] = h ? at.x[v] : c.x[v] + target.x - now.x;
    c.y[v] = h ? at.y[v] : c.y[v] + target.y - now.y;
    if (h) heldSpots.add(c.x[v], c.y[v]);
    all.add(c.x[v], c.y[v]);
  });
  held.forEach((h, v) => {
    if (h || heldSpots.isFree(c.x[v], c.y[v])) return;
    const p = all.claim(c.x[v], c.y[v]);
    c.x[v] = p.x;
    c.y[v] = p.y;
  });
  return c;
}
