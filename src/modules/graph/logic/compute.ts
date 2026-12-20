/** Rechenteil ohne DOM und ohne Graphobjekt; läuft im Worker. */
import { UndirectedGraph } from 'graphology';
import louvain from 'graphology-communities-louvain';
import iterate from 'graphology-layout-forceatlas2/iterate';
import { adjacency, fitToHeld, gridLayout, hierarchicalLayout, radialLayout, type Coords, type Topology } from './layouts';
import { SPACING } from './model';
import { seededRandom } from './seed';

export type LayoutKind = 'force' | 'hierarchical' | 'radial' | 'grid';

export interface LayoutJob extends Coords {
  kind: 'layout'; layout: LayoutKind; topo: Topology;
  held: Uint8Array;
  /** Knotenindex der Mitte bzw. Wurzel, -1 = automatisch */
  root: number;
  /** Reihenfolge im Raster */
  order: Uint32Array;
  iterations: number;
}
export interface CommunityJob { kind: 'communities'; topo: Topology; resolution: number }
export interface BetweennessJob { kind: 'betweenness'; topo: Topology; maxSources: number }
export type Job = LayoutJob | CommunityJob | BetweennessJob;

export interface CommunityResult { community: Uint32Array; count: number; modularity: number }
export interface BetweennessResult { score: Float64Array; sampled: boolean }
export type JobResult<J extends Job> =
  J extends LayoutJob ? Coords : J extends CommunityJob ? CommunityResult : BetweennessResult;

export type Progress = (done: number, total: number, at: Coords) => void;

const SEED = 20261217;

export function runCompute<J extends Job>(job: J, onProgress?: Progress): JobResult<J> {
  const result = job.kind === 'layout' ? layout(job, onProgress) : job.kind === 'communities' ? communities(job) : betweenness(job);
  return result as JobResult<J>;
}

function layout(job: LayoutJob, onProgress?: Progress): Coords {
  if (job.layout === 'grid') return gridLayout(job.order, job.held, job);
  if (job.layout === 'force') return force(job, onProgress);
  const c = job.layout === 'radial' ? radialLayout(job.topo, job.root) : hierarchicalLayout(job.topo, job.root);
  return fitToHeld(c, job.held, job);
}

/** ForceAtlas2 mit fester Schrittzahl: Das Ergebnis hängt nicht von der Rechnergeschwindigkeit ab. */
function force({ topo, x, y, held, iterations }: LayoutJob, onProgress?: Progress): Coords {
  const { n, edges } = topo;
  const nodes = new Float32Array(n * 10);
  for (let v = 0; v < n; v++) nodes.set([x[v], y[v], 0, 0, 0, 0, 1, 1, 1, held[v]], v * 10);
  const links = new Float32Array((edges.length / 2) * 3);
  for (let i = 0; i < edges.length / 2; i++) {
    links.set([edges[i * 2] * 10, edges[i * 2 + 1] * 10, 1], i * 3);
    nodes[edges[i * 2] * 10 + 6]++;
    nodes[edges[i * 2 + 1] * 10 + 6]++;
  }
  const settings = {
    linLogMode: false, outboundAttractionDistribution: false, adjustSizes: false, edgeWeightInfluence: 1,
    scalingRatio: SPACING, strongGravityMode: true, gravity: 0.05, slowDown: 1 + Math.log(Math.max(1, n)),
    barnesHutOptimize: n > 800, barnesHutTheta: 0.8,
  };
  const read = (): Coords => ({
    x: Float64Array.from({ length: n }, (_, v) => (held[v] ? x[v] : nodes[v * 10])),
    y: Float64Array.from({ length: n }, (_, v) => (held[v] ? y[v] : nodes[v * 10 + 1])),
  });
  let last = performance.now();
  for (let i = 1; i <= iterations; i++) {
    iterate(settings, nodes, links);
    if (onProgress && i < iterations && performance.now() - last > 250) {
      onProgress(i, iterations, read());
      last = performance.now();
    }
  }
  const c = read();
  if (!c.x.every(Number.isFinite) || !c.y.every(Number.isFinite)) throw new Error('ForceAtlas2: ungültige Koordinaten');
  return c;
}

function communities({ topo, resolution }: CommunityJob): CommunityResult {
  const { n, edges } = topo;
  const raw = new Uint32Array(n).map((_, v) => v);
  let modularity = 0;
  if (edges.length) {
    const g = new UndirectedGraph<object, { weight: number }>();
    for (let v = 0; v < n; v++) g.addNode(String(v));
    for (let i = 0; i < edges.length; i += 2) {
      g.updateEdge(String(edges[i]), String(edges[i + 1]), (a) => ({ weight: (a.weight ?? 0) + 1 }));
    }
    const r = louvain.detailed(g, { getEdgeWeight: 'weight', resolution, rng: seededRandom(SEED) });
    for (let v = 0; v < n; v++) raw[v] = r.communities[v];
    modularity = r.modularity;
  }
  // Stabile Nummern: größter Cluster = 0, bei Gleichstand der mit dem kleinsten Knoten
  const groups = new Map<number, { size: number; first: number }>();
  raw.forEach((k, v) => {
    const g = groups.get(k);
    if (g) g.size++;
    else groups.set(k, { size: 1, first: v });
  });
  const rank = new Map([...groups].sort(([, a], [, b]) => b.size - a.size || a.first - b.first).map(([k], i) => [k, i]));
  return { community: raw.map((k) => rank.get(k)!), count: groups.size, modularity };
}

/** Brandes, ungerichtet und normiert auf 0..1. Über `maxSources` Knoten wird mit festen Stichproben geschätzt. */
function betweenness({ topo, maxSources }: BetweennessJob): BetweennessResult {
  const { n } = topo;
  const { start, list } = adjacency(topo);
  const score = new Float64Array(n);
  if (n < 3) return { score, sampled: false };
  const sources = Array.from({ length: n }, (_, v) => v);
  const sampled = n > maxSources;
  if (sampled) {
    const rnd = seededRandom(SEED);
    for (let i = 0; i < maxSources; i++) {
      const j = i + Math.floor(rnd() * (n - i));
      [sources[i], sources[j]] = [sources[j], sources[i]];
    }
    sources.length = maxSources;
  }
  const dist = new Int32Array(n);
  const paths = new Float64Array(n);
  const delta = new Float64Array(n);
  const queue = new Uint32Array(n);
  for (const s of sources) {
    dist.fill(-1);
    paths.fill(0);
    delta.fill(0);
    dist[s] = 0;
    paths[s] = 1;
    queue[0] = s;
    let size = 1;
    for (let i = 0; i < size; i++) {
      const v = queue[i];
      for (let k = start[v]; k < start[v + 1]; k++) {
        const w = list[k];
        if (dist[w] < 0) { dist[w] = dist[v] + 1; queue[size++] = w; }
        if (dist[w] === dist[v] + 1) paths[w] += paths[v];
      }
    }
    for (let i = size - 1; i > 0; i--) {
      const w = queue[i];
      for (let k = start[w]; k < start[w + 1]; k++) {
        const v = list[k];
        if (dist[v] === dist[w] - 1) delta[v] += (paths[v] / paths[w]) * (1 + delta[w]);
      }
      score[w] += delta[w];
    }
  }
  const scale = n / sources.length / ((n - 1) * (n - 2));
  return { score: score.map((s) => s * scale), sampled };
}
