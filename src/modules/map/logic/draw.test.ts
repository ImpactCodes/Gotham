import { describe, expect, it } from 'vitest';
import { describeResult, DRAW_IDLE, drawPreview, drawReduce, isMeasureTool, resultOf, validStart, type DrawAction, type DrawState } from './draw';
import { distance, type LngLat } from './geo';

const A: LngLat = [10, 54], B: LngLat = [11, 54], C: LngLat = [11, 55], D: LngLat = [10, 55];
const run = (actions: DrawAction[], from: DrawState = DRAW_IDLE) => actions.reduce(drawReduce, from);
const kinds = (s: DrawState) => drawPreview(s).features.map((f) => f.properties!.kind);

describe('Zustandsübergänge', () => {
  it('misst eine Strecke über mehrere Punkte', () => {
    let s = run([{ type: 'tool', tool: 'distance' }, { type: 'click', at: A }, { type: 'click', at: B }]);
    expect(s.result).toBeNull();
    expect(s.vertices).toHaveLength(2);
    s = run([{ type: 'click', at: C }, { type: 'finish' }], s);
    expect(s.tool).toBe('distance');           // Werkzeug bleibt für die nächste Messung aktiv
    expect(s.vertices).toEqual([]);
    expect(s.result).toMatchObject({ tool: 'distance', shape: 'line', areaM2: 0 });
    expect(s.result!.lengthM).toBeCloseTo(distance(A, B) + distance(B, C), 3);
    expect(s.result!.segments).toHaveLength(2);
  });
  it('schließt erst mit genug Punkten ab', () => {
    const one = run([{ type: 'tool', tool: 'distance' }, { type: 'click', at: A }, { type: 'finish' }]);
    expect(one.result).toBeNull();
    expect(one.vertices).toHaveLength(1);
    const two = run([{ type: 'tool', tool: 'area' }, { type: 'click', at: A }, { type: 'click', at: B }, { type: 'finish' }]);
    expect(two.result).toBeNull();
  });
  it('wertet den Doppelklick nicht als zusätzlichen Punkt', () => {
    const s = run([{ type: 'tool', tool: 'line' }, { type: 'click', at: A }, { type: 'click', at: B }, { type: 'click', at: B }, { type: 'finish' }]);
    expect(s.result!.vertices).toEqual([A, B]);
  });
  it('misst eine Fläche und schließt den Ring', () => {
    const s = run([{ type: 'tool', tool: 'area' }, ...[A, B, C, D].map((at) => ({ type: 'click', at }) as DrawAction), { type: 'finish' }]);
    const g = s.result!.geometry as GeoJSON.Polygon;
    expect(g.coordinates[0]).toHaveLength(5);
    expect(g.coordinates[0][4]).toEqual(A);
    expect(s.result!.areaM2 / 1e6).toBeGreaterThan(7000);
    expect(s.result!.areaM2 / 1e6).toBeLessThan(7300);
    expect(s.result!.segments).toHaveLength(4); // Umfang samt Schlusskante
    expect(s.result!.bbox).toEqual([10, 54, 11, 55]);
  });
  it('setzt einen Punkt mit einem Klick und einen Kreis mit zwei', () => {
    const p = run([{ type: 'tool', tool: 'point' }, { type: 'click', at: A }]);
    expect(p.result).toMatchObject({ shape: 'point', center: A, geometry: { type: 'Point', coordinates: A } });
    const c = run([{ type: 'tool', tool: 'radius' }, { type: 'click', at: A }, { type: 'click', at: B }]);
    expect(c.result!.radiusM).toBeCloseTo(distance(A, B), 3);
    expect(c.result!.areaM2).toBeCloseTo(Math.PI * distance(A, B) ** 2, 0);
    expect(c.result!.geometry.type).toBe('Polygon');
    expect(c.vertices).toEqual([]);
  });
  it('nimmt Punkte zurück, bricht ab und löscht', () => {
    let s = run([{ type: 'tool', tool: 'polygon' }, { type: 'click', at: A }, { type: 'click', at: B }, { type: 'undo' }]);
    expect(s.vertices).toEqual([A]);
    s = drawReduce(s, { type: 'cancel' });
    expect(s).toMatchObject({ tool: 'polygon', vertices: [] }); // erster Abbruch verwirft die Punkte
    s = drawReduce(s, { type: 'cancel' });
    expect(s.tool).toBeNull();                                  // zweiter beendet das Werkzeug
    const done = run([{ type: 'tool', tool: 'point' }, { type: 'click', at: A }]);
    expect(drawReduce(done, { type: 'tool', tool: null }).result).not.toBeNull(); // Ergebnis bleibt beim Abwählen stehen
    expect(drawReduce(done, { type: 'clear' }).result).toBeNull();
    expect(drawReduce(done, { type: 'tool', tool: 'line' }).result).toBeNull();
  });
  it('ignoriert Eingaben ohne Werkzeug', () => {
    expect(drawReduce(DRAW_IDLE, { type: 'click', at: A })).toBe(DRAW_IDLE);
    expect(drawReduce(DRAW_IDLE, { type: 'move', at: A })).toBe(DRAW_IDLE);
    expect(drawReduce(DRAW_IDLE, { type: 'finish' })).toBe(DRAW_IDLE);
    expect(drawReduce(DRAW_IDLE, { type: 'undo' })).toBe(DRAW_IDLE);
  });
});

describe('Werkzeug an einem Punkt beginnen (Kontextmenü „hier messen“)', () => {
  it('setzt den Startpunkt als ersten Punkt der Messung', () => {
    const s = drawReduce(DRAW_IDLE, { type: 'tool', tool: 'distance', start: A });
    expect(s).toMatchObject({ tool: 'distance', vertices: [A], result: null });
    const done = run([{ type: 'click', at: B }, { type: 'finish' }], s);
    expect(done.result!.vertices).toEqual([A, B]);
    expect(done.result!.lengthM).toBeCloseTo(distance(A, B), 3);
    expect(kinds(drawReduce(s, { type: 'move', at: B }))).toEqual(['line', 'label', 'vertex']); // Vorschau ab dem Startpunkt
  });
  it('nimmt den Startpunkt als Mittelpunkt von Umkreis und Kreis; der nächste Klick setzt den Rand', () => {
    for (const tool of ['radius', 'circle'] as const) {
      const s = drawReduce(DRAW_IDLE, { type: 'tool', tool, start: A });
      expect(s.vertices).toEqual([A]);
      const done = drawReduce(s, { type: 'click', at: B });
      expect(done.result).toMatchObject({ tool, center: A });
      expect(done.result!.radiusM).toBeCloseTo(distance(A, B), 3);
    }
  });
  it('beginnt Fläche, Linie und Polygon am Startpunkt und setzt einen Punkt sofort', () => {
    for (const tool of ['area', 'line', 'polygon'] as const) expect(drawReduce(DRAW_IDLE, { type: 'tool', tool, start: A }).vertices).toEqual([A]);
    const p = drawReduce(DRAW_IDLE, { type: 'tool', tool: 'point', start: A });
    expect(p.result).toMatchObject({ shape: 'point', center: A });
    expect(p.vertices).toEqual([]);
  });
  it('verwirft dabei eine laufende Zeichnung und ein altes Ergebnis', () => {
    const old = run([{ type: 'tool', tool: 'line' }, { type: 'click', at: C }, { type: 'click', at: D }]);
    expect(drawReduce(old, { type: 'tool', tool: 'distance', start: A })).toMatchObject({ vertices: [A], result: null });
    const finished = run([{ type: 'finish' }], old);
    expect(drawReduce(finished, { type: 'tool', tool: 'radius', start: A })).toMatchObject({ vertices: [A], result: null });
  });
  it('lässt sich wie ein geklickter Punkt zurücknehmen und abbrechen', () => {
    const s = drawReduce(DRAW_IDLE, { type: 'tool', tool: 'distance', start: A });
    expect(drawReduce(s, { type: 'undo' }).vertices).toEqual([]);
    expect(drawReduce(s, { type: 'cancel' })).toMatchObject({ tool: 'distance', vertices: [] });
    expect(drawReduce(s, { type: 'click', at: A }).vertices).toEqual([A]); // derselbe Ort noch einmal zählt nicht doppelt
  });
  it('beginnt ohne Punkt, wenn der Startpunkt fehlt oder unbrauchbar ist, und ohne Werkzeug gar nicht', () => {
    expect(drawReduce(DRAW_IDLE, { type: 'tool', tool: 'distance' }).vertices).toEqual([]);
    for (const start of [[NaN, 54], [10, 95], [10], 'x', null] as never[]) {
      expect(drawReduce(DRAW_IDLE, { type: 'tool', tool: 'distance', start })).toMatchObject({ tool: 'distance', vertices: [] });
    }
    expect(drawReduce(DRAW_IDLE, { type: 'tool', tool: null, start: A })).toMatchObject({ tool: null, vertices: [] });
    expect(validStart([190, 54])).toBe(true); // Klick auf eine Weltkopie: Länge jenseits von 180° wie bei einem Klick
    expect(validStart([10, -90])).toBe(true);
  });
});

describe('Ergebnis und Vorschau', () => {
  it('liefert null bei zu wenigen Punkten oder Radius 0', () => {
    expect(resultOf('line', [A])).toBeNull();
    expect(resultOf('circle', [A, A])).toBeNull();
    expect(resultOf('polygon', [A, B])).toBeNull();
  });
  it('beschreibt Ergebnisse in Worten', () => {
    expect(describeResult(resultOf('distance', [A, B])!)).toMatch(/^\d+(,\d)? km$/);
    expect(describeResult(resultOf('area', [A, B, C])!)).toMatch(/km² · Umfang .* km$/);
    expect(describeResult(resultOf('area', [A, B, C])!, 'metric', 'en-GB', true)).toMatch(/Perimeter/);
    expect(describeResult(resultOf('radius', [A, B])!)).toMatch(/^Radius .* km · .* km²$/);
    expect(describeResult(resultOf('point', [A])!)).toBe('');
  });
  it('zeichnet die laufende Messung mit dem Zeiger als nächstem Punkt', () => {
    const s = run([{ type: 'tool', tool: 'distance' }, { type: 'click', at: A }, { type: 'move', at: B }]);
    const p = drawPreview(s);
    expect(kinds(s)).toEqual(['line', 'label', 'vertex']);
    expect((p.features[0].geometry as GeoJSON.LineString).coordinates).toEqual([A, B]);
    expect(p.features[0].properties!.pending).toBe(true);
    expect(p.features[1].properties).toMatchObject({ kind: 'label', main: true });
  });
  it('zeichnet das fertige Ergebnis mit Maßangaben', () => {
    const line = run([{ type: 'tool', tool: 'distance' }, { type: 'click', at: A }, { type: 'click', at: B }, { type: 'click', at: C }, { type: 'finish' }]);
    expect(kinds(line)).toEqual(['line', 'label', 'label', 'label', 'vertex', 'vertex', 'vertex']); // zwei Teilstrecken und die Summe
    const circle = run([{ type: 'tool', tool: 'circle' }, { type: 'click', at: A }, { type: 'click', at: B }]);
    expect(kinds(circle)).toEqual(['fill', 'line', 'line', 'label', 'label', 'vertex', 'vertex']);
    const area = run([{ type: 'tool', tool: 'area' }, { type: 'click', at: A }, { type: 'click', at: B }, { type: 'click', at: C }, { type: 'finish' }]);
    expect(kinds(area)).toEqual(['fill', 'line', 'label', 'vertex', 'vertex', 'vertex']);
    expect(drawPreview(DRAW_IDLE).features).toEqual([]);
  });
  it('unterscheidet Mess- und Zeichenwerkzeuge', () => {
    expect(['distance', 'area', 'radius'].every((t) => isMeasureTool(t as never))).toBe(true);
    expect(['point', 'line', 'polygon', 'circle'].some((t) => isMeasureTool(t as never))).toBe(false);
  });
});
