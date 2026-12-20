import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphData, Row } from '@/core/contracts';
import {
  betweenness, buildGraph, clusters, degrees, filterGraph, GraphView, groupNodes, layout, loadGraphView, mergeGraphData,
  relationshipEvidence, saveGraphView, searchAround, shortestPath, showPath, toGraphJson, toGraphML, toSvg, type LayoutKind, type Positions,
} from './index';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));
beforeEach(() => { rpc.mockReset(); });

const node = (id: string, p: Row = {}): Row => ({ id, type: 'organization', name: `Name ${id}`, country: 'DE', origin: 'manual', ...p });
const edge = (id: string, from: string, to: string, p: Row = {}): Row => ({ id, from_id: from, to_id: to, type: 'owns', status: 'confirmed', ...p });
const data = (nodes: Row[], edges: Row[] = []): GraphData => ({ nodes, edges, truncated: false });

/** Zwei dichte Gruppen, verbunden über c */
const sample = () => data(
  ['a1', 'a2', 'a3', 'b1', 'b2', 'b3', 'c', 'solo'].map((id) => node(id, { type: id[0] === 'b' ? 'company' : 'organization' })),
  [
    edge('e1', 'a1', 'a2'), edge('e2', 'a2', 'a3'), edge('e3', 'a1', 'a3'), edge('e4', 'b1', 'b2'), edge('e5', 'b2', 'b3'), edge('e6', 'b1', 'b3'),
    edge('e7', 'a1', 'c'), edge('e8', 'c', 'b1'), edge('e9', 'a2', 'b2', { status: 'proposed', type: 'knows', origin: 'ai' }),
    edge('e10', 'a1', 'a2', { type: 'funds', valid_from: 100, valid_to: 200 }),
  ],
);
const place = (p: Positions) => JSON.stringify([...p]);

describe('Aufbau und Zusammenführen', () => {
  it('erlaubt Mehrfachkanten, markiert Vorschläge und lässt Abgelehntes und Unvollständiges weg', () => {
    const d = sample();
    d.edges.push(edge('r', 'a1', 'b1', { status: 'rejected' }), edge('x', 'a1', 'fehlt'));
    const g = buildGraph(d);
    expect(g.edges('a1', 'a2').sort()).toEqual(['e1', 'e10']);
    expect(g.getEdgeAttributes('e9')).toMatchObject({ proposed: true, status: 'proposed' });
    expect(g.getEdgeAttribute('e1', 'proposed')).toBe(false);
    expect(g.hasEdge('r')).toBe(false);
    expect(g.size).toBe(10);
  });

  it('fügt neue Nachbarn ohne Positionssprünge und ohne Überdeckung ein', async () => {
    const g = buildGraph(sample());
    const before = g.mapNodes((id, a) => [id, a.x, a.y]);
    const extra = Array.from({ length: 30 }, (_, i) => `n${i}`);
    rpc.mockResolvedValue(data([node('a1', { name: 'Neu' }), ...extra.map((id) => node(id))], extra.map((id) => edge(`k${id}`, 'a1', id))));
    const r = await searchAround(g, ['a1'], { entityTypes: ['company'] });
    expect(rpc).toHaveBeenCalledWith('graph.neighbors', expect.objectContaining({ ids: ['a1'], entityTypes: ['company'], includeProposed: true }));
    expect(r.addedNodes).toHaveLength(30);
    expect(g.mapNodes((id, a) => [id, a.x, a.y]).slice(0, 8)).toEqual(before);
    expect(g.getNodeAttribute('a1', 'label')).toBe('Neu');
    const at = extra.map((id) => g.getNodeAttributes(id));
    at.forEach((p, i) => at.slice(i + 1).forEach((q) => expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(44)));
  });

  it('entfernt eine inzwischen abgelehnte Beziehung', () => {
    const g = buildGraph(sample());
    mergeGraphData(g, data([], [edge('e9', 'a2', 'b2', { status: 'rejected' })]));
    expect(g.hasEdge('e9')).toBe(false);
  });

  it('unterscheidet „keine Verbindung" von „nicht weit genug gesucht" (Befund N8)', async () => {
    rpc.mockResolvedValue({ nodes: [], edges: [], truncated: true, exhausted: false, depthUsed: 6 });
    expect(await shortestPath('a', 'z')).toMatchObject({ found: false, exhausted: false });
    rpc.mockResolvedValue({ nodes: [], edges: [], truncated: false, exhausted: true, depthUsed: 6 });
    expect(await shortestPath('a', 'z')).toMatchObject({ found: false, exhausted: true });
    // ein älterer Kern nennt nur `truncated`
    rpc.mockResolvedValue({ nodes: [], edges: [], truncated: true });
    expect((await shortestPath('a', 'z')).exhausted).toBe(false);
  });

  it('übernimmt „Weg nicht gefunden" nicht als „Graph unvollständig"', async () => {
    const g = buildGraph(sample());
    rpc.mockResolvedValue({ nodes: [], edges: [], truncated: true, exhausted: false, depthUsed: 6 });
    const r = await showPath(g, 'a1', 'solo');
    expect(r).toMatchObject({ found: false, exhausted: false });
    expect(r.merge.truncated).toBe(false);
    expect(g.getAttribute('truncated')).toBe(false);
  });

  it('reicht Zeitpunkt und Zeitraum durch und meldet Wege ohne zeitliche Überlappung (Befund N7)', async () => {
    rpc.mockResolvedValue({
      ...data([node('a'), node('b'), node('c')], [edge('1', 'a', 'b', { valid_to: 100 }), edge('2', 'b', 'c', { valid_from: 200 })]),
      exhausted: true, usesProposed: false, temporalOverlap: false,
    });
    expect(await shortestPath('a', 'c', { at: 150 })).toMatchObject({ found: true, temporalOverlap: false, usesProposed: false });
    expect(rpc).toHaveBeenLastCalledWith('graph.shortest_path', expect.objectContaining({ from: 'a', to: 'c', at: 150 }));
    await shortestPath('a', 'c', { validFrom: 1, validTo: 9 });
    expect(rpc).toHaveBeenLastCalledWith('graph.shortest_path', expect.objectContaining({ validFrom: 1, validTo: 9 }));
    rpc.mockResolvedValue(data([]));
    expect((await shortestPath('a', 'z')).temporalOverlap).toBeNull();
    const g = buildGraph(sample());
    rpc.mockResolvedValue(data([]));
    await searchAround(g, ['a1'], { at: 150 });
    expect(rpc).toHaveBeenLastCalledWith('graph.neighbors', expect.objectContaining({ ids: ['a1'], at: 150 }));
  });

  it('nennt, wie viele Nachbarn am Limit ausgelassen wurden, und die Belege je Beziehung (Befunde N8, N10)', async () => {
    const g = buildGraph(sample());
    expect(g.getEdgeAttributes('e1')).toMatchObject({ evidenceCount: null, evidenceIndependent: null });
    rpc.mockResolvedValue({
      ...data([node('a1'), node('n1')], [edge('k1', 'a1', 'n1', { evidenceCount: 3, evidenceIndependent: 2 }), edge('k2', 'a1', 'n1', { evidenceCount: 0, evidenceIndependent: 0 })]),
      truncated: true, omitted: 7, depthUsed: 1, limitedBy: ['limit'],
    });
    const r = await searchAround(g, ['a1']);
    expect(r).toMatchObject({ truncated: true, omitted: 7 });
    expect(g.getAttribute('truncated')).toBe(true);
    expect(g.getAttribute('omitted')).toBe(7);
    expect(g.getEdgeAttributes('k1')).toMatchObject({ evidenceCount: 3, evidenceIndependent: 2, proposed: false });
    // bestätigt, aber ohne Beleg: erkennbar
    expect(g.getEdgeAttributes('k2')).toMatchObject({ status: 'confirmed', evidenceCount: 0 });
  });

  it('liefert den kürzesten Weg geordnet und trennt „kein Weg" von Fehlern', async () => {
    rpc.mockResolvedValue(data([node('a'), node('b'), node('c')], [edge('2', 'c', 'b', { status: 'proposed' }), edge('1', 'a', 'b')]));
    expect(await shortestPath('a', 'c')).toMatchObject({ found: true, nodes: ['a', 'b', 'c'], edges: ['1', '2'], usesProposed: true });
    rpc.mockResolvedValue(data([]));
    expect((await shortestPath('a', 'z')).found).toBe(false);
    rpc.mockRejectedValue(new Error('db'));
    await expect(shortestPath('a', 'z')).rejects.toThrow('db');
  });
});

describe('Layouts', () => {
  const kinds: LayoutKind[] = ['force', 'hierarchical', 'radial', 'grid'];
  it.each(kinds)('%s: gleiches Ergebnis unabhängig von der Ladereihenfolge, fixierte Knoten stehen', async (kind) => {
    const shuffled = sample();
    shuffled.nodes.reverse();
    shuffled.edges.reverse();
    const graphs = [buildGraph(sample()), buildGraph(shuffled)];
    const out = await Promise.all(graphs.map((g) => {
      g.mergeNodeAttributes('a1', { x: 500, y: -300, fixed: true });
      g.mergeNodeAttributes('b1', { x: 10, y: 20, manual: true });
      return layout(g, kind);
    }));
    expect(place(out[0])).toBe(place(out[1]));
    expect([...out[0].keys()]).toEqual(['a2', 'a3', 'b2', 'b3', 'c', 'solo']);
    const all = [...out[0].values(), { x: 500, y: -300 }, { x: 10, y: 20 }];
    all.forEach((p, i) => all.slice(i + 1).forEach((q) => expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(5)));
  });

  it('hierarchisch: Beziehungen zeigen nach unten; radial: gewählte Mitte, Ringe nach Abstand', async () => {
    const g = buildGraph(data(['a', 'b', 'c', 'd'].map((id) => node(id)), [edge('1', 'a', 'b'), edge('2', 'a', 'c'), edge('3', 'b', 'd'), edge('4', 'a', 'd')]));
    const h = await layout(g, 'hierarchical');
    expect(h.get('a')!.y).toBeGreaterThan(h.get('b')!.y);
    expect(h.get('b')!.y).toBe(h.get('c')!.y);
    expect(h.get('d')!.y).toBeLessThan(h.get('b')!.y);
    const r = await layout(g, 'radial', { root: 'c' });
    const dist = (id: string) => Math.hypot(r.get(id)!.x - r.get('c')!.x, r.get(id)!.y - r.get('c')!.y);
    expect(dist('a')).toBeLessThan(dist('b'));
    expect(dist('b')).toBeCloseTo(dist('d'));
  });

  it('kommt mit Kreisen, Schleifen und leerem Graphen zurecht', async () => {
    const g = buildGraph(data([node('a'), node('b')], [edge('1', 'a', 'b'), edge('2', 'b', 'a'), edge('3', 'a', 'a')]));
    for (const kind of kinds) {
      expect((await layout(g, kind)).size).toBe(2);
      expect((await layout(buildGraph(data([])), kind)).size).toBe(0);
    }
  });
});

describe('Auswertung', () => {
  it('filtert nach Typ, Status und Zeitraum', () => {
    const g = buildGraph(sample());
    expect([...filterGraph(g, { entityTypes: ['company'] }).edges]).toEqual(['e4', 'e5', 'e6']);
    expect([...filterGraph(g, { statuses: ['proposed'], hideIsolated: true }).nodes].sort()).toEqual(['a2', 'b2']);
    expect(filterGraph(g, { relTypes: [] }).edges.size).toBe(0);
    const period = filterGraph(g, { period: { from: 300, to: 400 } });
    expect(period.edges.has('e10')).toBe(false);
    expect(period.undatedEdges).toBe(9);
    expect([...filterGraph(g, { period: { from: 150, to: 400 }, undated: 'drop' }).edges]).toEqual(['e10']);
  });

  it('berechnet Grad, Vermittlung und Cluster ohne ungeprüfte Vorschläge', async () => {
    const g = buildGraph(sample());
    expect(degrees(g).get('a2')).toMatchObject({ in: 2, out: 1, total: 3, neighbors: 2 });
    expect(degrees(g, { includeProposed: true }).get('a2')!.neighbors).toBe(3);
    const path = buildGraph(data(['a', 'b', 'c'].map((id) => node(id)), [edge('1', 'a', 'b'), edge('2', 'b', 'c')]));
    expect(Object.fromEntries((await betweenness(path)).scores)).toEqual({ a: 0, b: 1, c: 0 });
    const { byNode } = await clusters(g);
    expect(byNode.get('a1')).toBe(byNode.get('a3'));
    expect(byNode.get('b1')).toBe(byNode.get('b3'));
    expect(byNode.get('a1')).not.toBe(byNode.get('b1'));
  });

  it('gruppiert nach Typ und Eigenschaft, fehlende und mehrdeutige Werte getrennt', async () => {
    const g = buildGraph(sample());
    expect((await groupNodes(g, { by: 'type' })).map((x) => [x.id, x.nodes.length])).toEqual([['organization', 5], ['company', 3]]);
    rpc.mockResolvedValue([
      { entity_id: 'a1', value: 'Bau' }, { entity_id: 'a2', value: 'Bau' }, { entity_id: 'a3', value: 'Bau' }, { entity_id: 'a3', value: 'IT' },
    ]);
    const groups = await groupNodes(g, { by: 'property', key: 'branche' });
    expect(groups.map((x) => [x.label.de, x.nodes.length])).toEqual([['Bau', 2], ['Mehrere Werte', 1], ['Ohne Angabe', 5]]);
  });
});

describe('Ansicht', () => {
  it('macht Verschieben, Fixieren, Ausblenden und Gruppieren rückgängig und wieder gültig', () => {
    const g = buildGraph(sample());
    const start = { ...g.getNodeAttributes('a1') };
    const v = new GraphView(g);
    v.move(new Map([['a1', { x: 1, y: 1 }]]), 'zug');
    v.move(new Map([['a1', { x: 2, y: 2 }]]), 'zug');
    v.setFixed(['a1'], true);
    v.setHidden(['b1'], true);
    v.setGrouping({ by: 'type' });
    for (let i = 0; i < 4; i++) v.undo();
    expect(v.undo()).toBeNull();
    expect(g.getNodeAttributes('a1')).toEqual(start);
    expect(v.grouping).toEqual({ by: 'none' });
    while (v.redo());
    expect(g.getNodeAttributes('a1')).toMatchObject({ x: 2, y: 2, fixed: true, manual: true });
    expect(g.getNodeAttribute('b1', 'hidden')).toBe(true);
    expect(v.grouping).toEqual({ by: 'type' });
  });

  it('übernimmt ein Layout als einen Schritt und respektiert Eingriffe währenddessen', async () => {
    const g = buildGraph(sample());
    const v = new GraphView(g);
    const run = v.layout('grid');
    v.move(new Map([['a1', { x: 9, y: 9 }]]));
    expect(await run).toBe(true);
    expect(g.getNodeAttributes('a1')).toMatchObject({ x: 9, y: 9 });
    const [first, second] = [v.layout('force'), v.layout('grid')];
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(v.undo()?.de).toBe('Rasterlayout');
  });

  it('speichert und lädt, meldet Gelöschtes und folgt Zusammenführungen', async () => {
    const v = new GraphView(buildGraph(sample()), { by: 'country' });
    v.move(new Map([['a1', { x: 7, y: 8 }], ['b1', { x: 70, y: 80 }]]));
    v.setHidden(['c'], true);
    let saved: Row = {};
    rpc.mockImplementation(async (cmd: string, a: any) => {
      if (cmd === 'repo.upsert') return (saved = { id: 'L', updated_at: 1, case_id: null, ...JSON.parse(JSON.stringify(a.row)) });
      if (cmd === 'repo.get') return saved;
      if (cmd === 'graph.neighbors') { expect(a.depth).toBe(0); return data([node('a1'), node('c'), node('neu')], [edge('e7', 'a1', 'c')]); }
      if (cmd === 'repo.list') return a.where[0][2].includes('b1') ? [{ id: 'b1', merged_into: 'neu' }] : [];
      throw new Error(cmd);
    });
    await saveGraphView(v, { name: 'Test', filter: { relTypes: ['owns'] } });
    const r = await loadGraphView('L');
    expect(r.view.graph.getNodeAttributes('a1')).toMatchObject({ x: 7, y: 8, manual: true });
    expect(r.view.graph.getNodeAttributes('neu')).toMatchObject({ x: 70, y: 80 });
    expect(r.view.graph.getNodeAttribute('c', 'hidden')).toBe(true);
    expect(r.missing).toEqual(['a2', 'a3', 'b2', 'b3', 'solo']);
    expect(r.filter).toEqual({ relTypes: ['owns'] });
    saved = { ...saved, data_json: { version: 9 } };
    await expect(loadGraphView('L')).rejects.toThrow('beschädigt');
  });
});

describe('Fundstellen', () => {
  it('löst Dokument und Artikel auf, zählt gleiche Herkunft einmal und meldet fehlende Verweise', async () => {
    rpc.mockImplementation(async (_: string, a: any) => ({
      evidence: [
        { id: '1', document_id: 'd', page: 4, start_char: 10, end_char: 20, quote: 'Zitat' },
        { id: '2', article_id: 'n1', origin_key: 'dpa' }, { id: '3', article_id: 'n2', origin_key: 'dpa' }, { id: '4', document_id: 'weg' },
      ],
      documents: [{ id: 'd', title: 'Vertrag' }],
      news_articles: [{ id: 'n1', title: 'M1', url: 'https://a.example' }, { id: 'n2', title: 'M2', url: 'https://b.example' }],
    } as Record<string, Row[]>)[a.table] ?? []);
    const { items, independent } = await relationshipEvidence('r');
    expect(items[0]).toMatchObject({ kind: 'document', title: 'Vertrag', page: 4, startChar: 10, quote: 'Zitat', missing: false });
    expect(items[1]).toMatchObject({ kind: 'article', url: 'https://a.example' });
    expect(items[3]).toMatchObject({ kind: 'none', missing: true });
    expect(independent).toBe(3);
  });
});

describe('Export', () => {
  const nasty = 'A & <B> "C" \'D\' ]]> \u0007\ud800 Ü 🙂\nneu';
  const graph = () => buildGraph(data(
    [node('a/1', { name: nasty, lat: 54.5 }), node('a 1'), node('b')],
    [edge('x', 'a/1', 'b', { confidence: 0.5, valid_from: 0 }), edge('y', 'a/1', 'b', { status: 'proposed', label: '<i>' }), edge('z', 'a 1', 'b')],
  ));
  const parse = (xml: string) => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    return doc;
  };

  it('GraphML: wohlgeformt, typisiert, eindeutige NMTOKEN-Kennungen, alle Verweise gültig', () => {
    const doc = parse(toGraphML(graph(), { title: nasty }));
    const keys = new Map([...doc.getElementsByTagName('key')].map((k) => [k.id, k]));
    for (const k of keys.values()) expect(['boolean', 'int', 'long', 'float', 'double', 'string']).toContain(k.getAttribute('attr.type'));
    const ids = [...doc.getElementsByTagName('node')].map((n) => n.id);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) expect(id).toMatch(/^[\w.:-]+$/);
    for (const e of doc.getElementsByTagName('edge')) {
      expect(ids).toContain(e.getAttribute('source'));
      expect(ids).toContain(e.getAttribute('target'));
    }
    for (const d of doc.getElementsByTagName('data')) {
      const k = keys.get(d.getAttribute('key')!)!;
      expect(k.getAttribute('for')).toBe(d.parentElement!.tagName);
      if (k.getAttribute('attr.type') === 'double') expect(Number.isFinite(Number(d.textContent))).toBe(true);
    }
    const texts = [...doc.querySelectorAll('data[key="n_label"]')].map((d) => d.textContent);
    expect(texts).toContain('A & <B> "C" \'D\' ]]> �� Ü 🙂\nneu');
    expect([...doc.querySelectorAll('data[key="e_unconfirmed"]')].map((d) => d.textContent)).toEqual(['false', 'true', 'false']);
  });

  it('SVG: eigenständig, unbestätigte Kanten gestrichelt, Legende', () => {
    const svg = toSvg(graph(), { title: nasty, at: 0 });
    const doc = parse(svg);
    expect(doc.querySelectorAll('#edges path.p')).toHaveLength(1);
    expect(doc.querySelector('style')!.textContent).toContain('stroke-dasharray');
    expect(doc.querySelector('#legend')!.textContent).toContain('Unbestätigter Vorschlag (1)');
    expect(svg).not.toMatch(/NaN|Infinity|var\(|href=/);
    parse(toSvg(buildGraph(data([]))));
  });

  it('JSON: kennzeichnet Vorschläge und lässt Ausgeblendetes weg', () => {
    const g = graph();
    g.setNodeAttribute('a 1', 'hidden', true);
    const j = JSON.parse(toGraphJson(g));
    expect(j.nodes.map((n: Row) => n.id)).toEqual(['a/1', 'b']);
    expect(j.edges.map((e: Row) => e.unconfirmed)).toEqual([false, true]);
  });
});
