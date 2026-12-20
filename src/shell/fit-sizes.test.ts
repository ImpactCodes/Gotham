import { describe, expect, it } from 'vitest';
import { fitToMin } from './fit-sizes';

const px = (shares: Record<string, number> | null, total: number) => shares && Object.fromEntries(Object.entries(shares).map(([k, v]) => [k, Math.round(v * total)]));

describe('fitToMin', () => {
  it('lässt passende Anteile unverändert (null)', () => {
    expect(fitToMin([{ id: 'a', min: 100 }, { id: 'b', min: 100 }], { a: 0.5, b: 0.5 }, 600)).toBeNull();
  });

  it('hebt ein neu eingeblendetes Panel auf seine Mindesthöhe (U13: 71 statt 170 px)', () => {
    // drei Panels mit gespeicherten Anteilen, das neue (radio) bekommt den Durchschnitt, der zu klein ist
    const items = [{ id: 'live-tv', min: 150 }, { id: 'webcams', min: 120 }, { id: 'news-feed', min: 120 }, { id: 'radio', min: 170 }];
    const stored = { 'live-tv': 0.5, webcams: 0.4, 'news-feed': 0.1, radio: 0.1 / 3 };
    const out = px(fitToMin(items, stored, 700), 700)!;
    expect(out.radio).toBeGreaterThanOrEqual(170);
    expect(out['live-tv']).toBeGreaterThanOrEqual(150);
    expect(out.webcams).toBeGreaterThanOrEqual(120);
    expect(out['news-feed']).toBeGreaterThanOrEqual(120);
    expect(Object.values(out).reduce((a, b) => a + b, 0)).toBeCloseTo(700, -1);
    // Die übrigen behalten ihr Verhältnis untereinander, soweit sie über der Mindesthöhe liegen
    expect(out['live-tv']).toBeGreaterThan(out.webcams);
  });

  it('teilt nach Mindestgrößen, wenn die Fläche nicht für alle reicht', () => {
    const out = px(fitToMin([{ id: 'a', min: 200 }, { id: 'b', min: 100 }], { a: 0.9, b: 0.1 }, 150), 150)!;
    expect(out).toEqual({ a: 100, b: 50 });
  });

  it('rechnet Skalierung und Griffe ein', () => {
    // Skalierung 1,5: Mindesthöhe 100 entspricht 150 px; zwei Griffe à 5 px gehen von der Fläche ab
    const out = fitToMin([{ id: 'a', min: 100 }, { id: 'b', min: 100 }, { id: 'c', min: 100 }], { a: 0.8, b: 0.1, c: 0.1 }, 610, 1.5, 5)!;
    expect(out.b * 600).toBeGreaterThanOrEqual(149.5);
    expect(out.c * 600).toBeGreaterThanOrEqual(149.5);
  });

  it('nimmt ohne gespeicherte Anteile die Vorgaben (share)', () => {
    expect(fitToMin([{ id: 'a', min: 50, share: 36 }, { id: 'b', min: 50, share: 32 }], undefined, 400)).toBeNull();
    expect(fitToMin([], undefined, 400)).toBeNull();
    expect(fitToMin([{ id: 'a', min: 50 }], undefined, 0)).toBeNull();
  });
});
