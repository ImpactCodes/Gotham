/**
 * Zusammenführen großer Ergebnisse (Wunsch 5 und 6 aus U7): 4.000 neue Knoten blockierten den Hauptthread 3,4 s in
 * `mergeGraphData`. Jetzt: schnellere Platzsuche mit bitgleichem Ergebnis und eine schrittweise Fassung, die den Hauptthread
 * zwischendurch freigibt. Die Referenz unten ist das alte Verfahren (Zellen mit Zeichenketten-Schlüssel) zum Vergleich.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphData, Row } from '@/core/contracts';
import { buildGraph, mergeGraphData, mergeGraphDataAsync, searchAround, SPACING, type GothamGraph } from './index';
import { hash } from './seed';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));
beforeEach(() => { rpc.mockReset(); });

const node = (id: string): Row => ({ id, type: 'organization', name: id, country: 'DE', origin: 'manual' });
const edge = (id: string, from: string, to: string, p: Row = {}): Row => ({ id, from_id: from, to_id: to, type: 'owns', status: 'confirmed', ...p });
const pad = (i: number) => String(i).padStart(5, '0');

/** 500 vorhandene Knoten um eine Mitte, dazu `n` neue: an drei Naben, eine Kette weiter außen und einer ohne Beziehung */
function scenario(n: number) {
  const base = Array.from({ length: 500 }, (_, i) => node(`b${pad(i)}`));
  const graph = buildGraph({ nodes: base, edges: base.slice(1).map((b, i) => edge(`be${pad(i)}`, base[0].id, b.id)), truncated: false });
  const fresh = Array.from({ length: n }, (_, i) => node(`m${pad(i)}`));
  const edges = fresh.map((f, i) => (i % 10 === 9 ? edge(`fe${pad(i)}`, fresh[i - 1].id, f.id) : edge(`fe${pad(i)}`, base[i % 3].id, f.id)));
  edges.push(edge('dangling', 'm00000', 'gibt-es-nicht'));
  const data: GraphData = { nodes: [...fresh, node('einzeln'), node('b00001')], edges, truncated: false };
  return { graph, data, around: [base[0].id as string] };
}

const positions = (g: GothamGraph) => g.mapNodes((id, a) => [id, a.x, a.y] as const);

/* ── Referenz: das Verfahren vor FIX1 ─────────────────────────────────── */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
class OldSpots {
  private cells = new Map<string, number[]>();
  constructor(private minDist: number) {}
  add(x: number, y: number) {
    const key = `${Math.floor(x / this.minDist)},${Math.floor(y / this.minDist)}`;
    const cell = this.cells.get(key);
    if (cell) cell.push(x, y);
    else this.cells.set(key, [x, y]);
  }
  isFree(x: number, y: number) {
    const cx = Math.floor(x / this.minDist);
    const cy = Math.floor(y / this.minDist);
    const limit = this.minDist * this.minDist * 0.999;
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cy - 1; j <= cy + 1; j++) {
        const cell = this.cells.get(`${i},${j}`);
        if (!cell) continue;
        for (let k = 0; k < cell.length; k += 2) if ((cell[k] - x) ** 2 + (cell[k + 1] - y) ** 2 < limit) return false;
      }
    }
    return true;
  }
  claim(x: number, y: number, angle = 0) {
    let px = x;
    let py = y;
    for (let k = 1; !this.isFree(px, py); k++) {
      const r = this.minDist * 0.6 * Math.sqrt(k);
      px = x + Math.cos(angle + k * GOLDEN_ANGLE) * r;
      py = y + Math.sin(angle + k * GOLDEN_ANGLE) * r;
    }
    this.add(px, py);
    return { x: px, y: py };
  }
}
/** Alte Platzierung (`placeNew` vor FIX1) für einen Graphen mit Knoten */
function oldPlacement(graph: GothamGraph, data: GraphData, around: string[]) {
  const byId = (a: Row, b: Row) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const fresh = new Map<string, Row>();
  for (const row of [...data.nodes].sort(byId)) if (!graph.hasNode(row.id)) fresh.set(row.id, row);
  const known = (id: string) => graph.hasNode(id) || fresh.has(id);
  const edges = data.edges.filter((e) => known(e.from_id) && known(e.to_id)).sort(byId);
  const placed = new Map<string, { x: number; y: number }>();
  const spots = new OldSpots(SPACING * 0.75);
  graph.forEachNode((id, a) => { placed.set(id, { x: a.x, y: a.y }); spots.add(a.x, a.y); });
  const neighbors = new Map<string, string[]>([...fresh.keys()].map((id) => [id, []]));
  for (const e of edges) { neighbors.get(e.from_id)?.push(e.to_id); neighbors.get(e.to_id)?.push(e.from_id); }
  const center = (ids: Iterable<string>) => {
    let x = 0, y = 0, n = 0;
    for (const id of ids) { const p = placed.get(id); if (p) { x += p.x; y += p.y; n++; } }
    return n ? { x: x / n, y: y / n } : null;
  };
  const fallback = center(around) ?? center(graph.nodes())!;
  const out: [string, number, number][] = [];
  let open = [...fresh.keys()];
  while (open.length) {
    const ring = open.map((id) => ({ id, c: center(neighbors.get(id)!) })).filter((r) => r.c);
    if (!ring.length) ring.push({ id: open[0], c: fallback });
    for (const r of ring) {
      const p = spots.claim(r.c!.x, r.c!.y, (hash(r.id) / 4294967296) * Math.PI * 2);
      placed.set(r.id, p);
      out.push([r.id, p.x, p.y]);
    }
    open = open.filter((id) => !placed.has(id));
  }
  return out;
}

describe('Zusammenführen großer Ergebnisse (U7, Wunsch 5)', () => {
  it('liefert bitgleich dieselben Positionen wie das alte Verfahren', () => {
    const { graph, data, around } = scenario(1500);
    const expected = oldPlacement(graph, data, around);
    const r = mergeGraphData(graph, data, around);
    expect(r.addedNodes).toHaveLength(1501);
    expect(r.addedNodes.map((id) => [id, graph.getNodeAttribute(id, 'x'), graph.getNodeAttribute(id, 'y')])).toEqual(expected);
  });

  it('schrittweise und am Stück: gleiche Positionen, gleiches Ergebnis', async () => {
    const a = scenario(1200);
    const b = scenario(1200);
    const sync = mergeGraphData(a.graph, a.data, a.around);
    const sliced = await mergeGraphDataAsync(b.graph, b.data, b.around, { sliceMs: 1 });
    expect(sliced).toEqual(sync);
    expect(positions(b.graph)).toEqual(positions(a.graph));
    expect(sync).toMatchObject({ danglingEdges: 1, hiddenHits: [] });
  });

  it('4.000 neue Knoten: der Hauptthread kommt zwischendurch dran, kein Stück dauert lange', async () => {
    const { graph, data, around } = scenario(4000);
    let last = performance.now();
    let longest = 0;
    let pauses = 0;
    const r = await mergeGraphDataAsync(graph, data, around, {
      yieldTo: async () => {
        const now = performance.now();
        longest = Math.max(longest, now - last);
        pauses++;
        await new Promise((resolve) => setTimeout(resolve, 0));
        last = performance.now();
      },
    });
    longest = Math.max(longest, performance.now() - last);
    expect(r.addedNodes).toHaveLength(4001);
    expect(pauses).toBeGreaterThan(3);
    // vorher ein einziges Stück von rund 3.000 ms (gemessen 3.058 ms in diesem Aufbau)
    expect(longest).toBeLessThan(250);
  });

  it('searchAround gibt den Hauptthread frei: ein Zeitgeber läuft, bevor das Ergebnis da ist', async () => {
    const { graph, data } = scenario(4000);
    rpc.mockResolvedValue({ ...data, omitted: 0 });
    let ticked = false;
    setTimeout(() => { ticked = true; }, 0);
    const r = await searchAround(graph, ['b00000']);
    expect(ticked).toBe(true);
    expect(r.addedNodes).toHaveLength(4001);
  });

  it('Graph ändert sich während der Pausen: kein Fehler, nichts doppelt, fehlende Enden gezählt', async () => {
    const { graph, data, around } = scenario(300);
    let once = false;
    const r = await mergeGraphDataAsync(graph, data, around, {
      sliceMs: 1,
      yieldTo: async () => {
        if (once) return;
        once = true;
        // ein anderer Lauf legt einen der neuen Knoten an und blendet ihn aus; ein Ende einer Beziehung verschwindet
        graph.addNode('m00005', { label: 'anders', entityType: 'organization', x: 1, y: 1, size: 1, fixed: false, manual: false, hidden: true, country: null, lat: null, lon: null, origin: 'manual', row: {} });
        graph.dropNode('b00002');
      },
    });
    expect(r.addedNodes).not.toContain('m00005');
    expect(r.hiddenHits).toContain('m00005');
    expect(graph.getNodeAttributes('m00005')).toMatchObject({ x: 1, y: 1, label: 'm00005' });
    // jede Beziehung an b00002 (jede dritte der Nabe, ohne Kettenglieder) zählt jetzt als ohne Ende
    const lost = data.edges.filter((e) => e.from_id === 'b00002' || e.to_id === 'b00002').length;
    expect(r.danglingEdges).toBe(1 + lost);
    expect(r.addedEdges.some((id) => data.edges.find((e) => e.id === id)!.from_id === 'b00002')).toBe(false);
  });

  it('Abbruch vor dem Schreiben lässt den Graphen unverändert', async () => {
    const { graph, data, around } = scenario(300);
    const before = graph.order;
    const ctl = new AbortController();
    const p = mergeGraphDataAsync(graph, data, around, { sliceMs: 1, signal: ctl.signal, yieldTo: async () => { ctl.abort(); } });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(graph.order).toBe(before);
  });
});

describe('Größen nach dem Zusammenführen (U7, Wunsch 6)', () => {
  it('meldet die Größen ohne Hinweis „nur size": Sigma 4 ordnet dann neu ein statt nur nachzuzeichnen', () => {
    const { graph, data, around } = scenario(20);
    const hints: ({ attributes?: string[] } | null | undefined)[] = [];
    graph.on('eachNodeAttributesUpdated', (e: { hints?: { attributes?: string[] } | null }) => hints.push(e.hints));
    mergeGraphData(graph, data, around);
    // Sigma liest `e.hints?.attributes`; fehlt es, gilt die Lage als geändert (kein „can't be repaint")
    expect(hints).toHaveLength(1);
    expect(hints[0]?.attributes).toBeUndefined();
    expect(graph.getNodeAttribute('b00000', 'size')).toBe(18);
    expect(graph.getNodeAttribute('einzeln', 'size')).toBe(4);
  });
});
