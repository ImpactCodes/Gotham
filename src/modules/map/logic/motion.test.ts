import { describe, expect, it } from 'vitest';
import type { GeoItem, LayerDef } from '@/core/types';
import { distance } from './geo';
import { ESTIMATE_AFTER_MS, MAX_EXTRAPOLATE_MS, Mover, movesOnMap, TWEEN_MS } from './motion';

const item = (lon: number, lat: number, props?: Record<string, unknown>): GeoItem => ({ id: 'a', layerId: 'l', lon, lat, title: 'A', fetchedAt: 0, sourceId: 's', sourceName: 'S', props });

describe('Positionsübergänge', () => {
  it('setzt neue Objekte sofort und meldet keine Bewegung', () => {
    const m = new Mover();
    expect(m.update([item(10, 50)], 1000)).toBe(false);
    expect(m.position('a')).toEqual([10, 50]);
    expect(m.frame(1100)).toEqual([]);
  });
  it('gleicht eine neue Meldung weich an statt zu springen', () => {
    const m = new Mover();
    m.update([item(10, 50)], 0);
    expect(m.update([item(10.1, 50)], 1000)).toBe(true);
    const mid = m.frame(1000 + TWEEN_MS / 2);
    expect(mid).toHaveLength(1);
    expect(mid[0].position[0]).toBeCloseTo(10.05, 6);
    expect(m.frame(1000 + TWEEN_MS)[0].position).toEqual([10.1, 50]);
    expect(m.frame(1000 + TWEEN_MS + 100)).toEqual([]); // angekommen: nichts mehr zu tun
    expect(m.active(1000 + TWEEN_MS + 100)).toBe(false);
  });
  it('animiert große Sprünge nicht', () => {
    const m = new Mover();
    m.update([item(10, 50)], 0);
    m.update([item(40, 50)], 1000);
    expect(m.position('a')).toEqual([40, 50]);
    expect(m.active(1001)).toBe(false);
  });
  it('rechnet Positionen mit Kurs und Geschwindigkeit weiter', () => {
    const m = new Mover();
    const fix = item(10, 50, { heading: 90, speedMs: 200, extrapolate: true, positionAt: 0 });
    expect(m.update([fix], 0)).toBe(true);
    const [moved] = m.frame(10_000);
    expect(distance([10, 50], moved.position)).toBeCloseTo(2000, 0);
    expect(moved.position[0]).toBeGreaterThan(10); // nach Osten
    expect(moved.estimated).toBe(false);
  });
  it('kennzeichnet alte Meldungen als geschätzt und hält nach der Höchstdauer an', () => {
    const m = new Mover();
    m.update([item(10, 50, { heading: 0, speedMs: 100, extrapolate: true, positionAt: 0 })], 0);
    expect(m.frame(ESTIMATE_AFTER_MS + 1000)[0].estimated).toBe(true);
    expect(m.estimated('a')).toBe(true);
    const far = m.frame(MAX_EXTRAPOLATE_MS + 60_000)[0];
    expect(distance([10, 50], far.position)).toBeCloseTo((100 * MAX_EXTRAPOLATE_MS) / 1000, 0);
    expect(m.frame(MAX_EXTRAPOLATE_MS + 120_000)).toEqual([]);
    expect(m.active(MAX_EXTRAPOLATE_MS + 120_000)).toBe(false);
  });
  it('übernimmt die Kennzeichnung der Ebene und rechnet ohne Freigabe nicht weiter', () => {
    const m = new Mover();
    m.update([item(10, 50, { heading: 90, speedMs: 200, estimated: true })], 0);
    expect(m.estimated('a')).toBe(true);
    expect(m.frame(30_000)).toEqual([]);
    expect(m.position('a')).toEqual([10, 50]);
  });
  it('vergisst Objekte, die nicht mehr geliefert werden', () => {
    const m = new Mover();
    m.update([item(10, 50)], 0);
    m.update([], 10);
    expect(m.size).toBe(0);
    expect(m.position('a')).toBeUndefined();
  });
});

describe('Bewegliche Ebenen (CAM2 Wunsch 4)', () => {
  const def = (p: Partial<Pick<LayerDef, 'render' | 'cluster'>> = {}): Pick<LayerDef, 'render' | 'cluster'> => ({ render: 'point', cluster: false, ...p });
  const webcam = item(10, 50, { icon: 'webcam', status: 'live' });
  const plane = item(10, 50, { heading: 90, speedMs: 120, extrapolate: true, positionAt: 1000 });
  it('ungruppierte, ortsfeste Ebenen (Webcams, Flugplätze, Wetter) bewegen sich nicht', () => {
    expect(movesOnMap(def(), [webcam])).toBe(false);
    expect(movesOnMap(def(), [])).toBe(false);
    // Drehung allein zeichnet das Symbol ohne Übergänge
    expect(movesOnMap(def(), [item(10, 50, { heading: 270 })])).toBe(false);
  });
  it('Flugzeuge und Schiffe: Geschwindigkeit, Weiterrechnen oder Meldezeit machen die Ebene beweglich', () => {
    expect(movesOnMap(def(), [webcam, plane])).toBe(true);
    expect(movesOnMap(def(), [item(10, 50, { speedMs: 0 })])).toBe(true);
    expect(movesOnMap(def(), [item(10, 50, { positionAt: 5 })])).toBe(true);
    expect(movesOnMap(def(), [item(10, 50, { extrapolate: true })])).toBe(true);
    // „Interpolation aus“: weiter beweglich (neue Meldungen werden angeglichen), nur ohne Weiterrechnen
    expect(movesOnMap(def(), [item(10, 50, { heading: 90, speedMs: 120, extrapolate: false, positionAt: 1000 })])).toBe(true);
  });
  it('gruppierte Ebenen, Flächen und Heatmaps nie', () => {
    expect(movesOnMap(def({ cluster: true }), [plane])).toBe(false);
    expect(movesOnMap(def({ cluster: undefined }), [plane])).toBe(false);
    expect(movesOnMap(def({ render: 'area' }), [plane])).toBe(false);
    expect(movesOnMap(def(), [plane], { heat: true })).toBe(false);
  });
  it('bleibt beweglich, solange die Ebene schon Übergänge hat (kein Neuaufbau, wenn eine Lieferung keine Fahrt enthält)', () => {
    expect(movesOnMap(def(), [webcam], { hadMover: true })).toBe(true);
    expect(movesOnMap(def({ cluster: true }), [webcam], { hadMover: true })).toBe(false);
  });
});
