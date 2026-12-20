import { describe, expect, it } from 'vitest';
import { createRenderGate } from './gate';

/** Nachbau der drei Einstiege, über die MapLibre zeichnet: Bild anfordern, sofort zeichnen, Größe anpassen (zeichnet ebenfalls) */
class FakeMap {
  frames = 0; renders = 0; resizes = 0;
  triggerRepaint() { this.frames++; }
  redraw() { this.renders++; return this; }
  resize(_e?: unknown) { this.resizes++; return this; }
  /** wie der ResizeObserver von MapLibre: ruft die Methoden über das Objekt auf */
  observerFires() { this.resize(); this.redraw(); }
  sourceLoaded() { this.triggerRepaint(); }
}

describe('Ruheschaltung der Karte', () => {
  it('lässt eine offene Karte unberührt', () => {
    const map = new FakeMap();
    const gate = createRenderGate(map);
    expect(gate.closed).toBe(false);
    map.sourceLoaded(); map.observerFires();
    expect([map.frames, map.renders, map.resizes]).toEqual([1, 1, 1]);
    expect(Object.keys(map)).toEqual(['frames', 'renders', 'resizes']); // nichts überschrieben
  });
  it('zeichnet beim Schließen ein letztes Bild und hält danach alles an', () => {
    const map = new FakeMap();
    const gate = createRenderGate(map);
    gate.close();
    expect(gate.closed).toBe(true);
    expect([map.frames, map.renders, map.resizes]).toEqual([0, 1, 0]); // offene Bildanforderung abgeschlossen
    for (let i = 0; i < 5; i++) { map.sourceLoaded(); map.observerFires(); map.triggerRepaint(); }
    expect([map.frames, map.renders, map.resizes]).toEqual([0, 1, 0]);
    expect(map.resize()).toBe(map); // verkettbar wie das Original
    expect(map.redraw()).toBe(map);
  });
  it('meldet beim Öffnen, was inzwischen angefordert wurde, und stellt die Methoden wieder her', () => {
    const map = new FakeMap();
    const gate = createRenderGate(map);
    gate.close();
    expect(gate.open()).toEqual({ repaint: false, resize: false });
    gate.close();
    map.sourceLoaded();
    expect(gate.open()).toEqual({ repaint: true, resize: false });
    gate.close();
    map.observerFires();
    expect(gate.open()).toEqual({ repaint: true, resize: true });
    expect(gate.closed).toBe(false);
    expect(Object.keys(map)).toEqual(['frames', 'renders', 'resizes']);
    const before = [map.frames, map.renders, map.resizes];
    map.sourceLoaded(); map.observerFires();
    expect([map.frames, map.renders, map.resizes]).toEqual([before[0] + 1, before[1] + 1, before[2] + 1]);
  });
  it('verträgt doppeltes Schließen und Öffnen', () => {
    const map = new FakeMap();
    const gate = createRenderGate(map);
    gate.close(); gate.close();
    expect(map.renders).toBe(1);
    map.triggerRepaint();
    gate.open();
    expect(gate.open()).toEqual({ repaint: false, resize: false });
    map.triggerRepaint();
    expect(map.frames).toBe(1);
  });
  it('erhält Methoden, die schon vorher am Objekt selbst hingen', () => {
    const map = new FakeMap();
    let own = 0;
    map.triggerRepaint = () => { own++; };
    const gate = createRenderGate(map);
    gate.close(); map.triggerRepaint(); gate.open(); map.triggerRepaint();
    expect(own).toBe(1);
    expect(map.frames).toBe(0);
  });
  it('schließt auch, wenn das letzte Bild scheitert (verlorener Grafikkontext)', () => {
    const map = new FakeMap();
    map.redraw = () => { throw new Error('context lost'); };
    const gate = createRenderGate(map);
    expect(() => gate.close()).not.toThrow();
    expect(gate.closed).toBe(true);
    map.triggerRepaint();
    expect(map.frames).toBe(0);
  });
});
