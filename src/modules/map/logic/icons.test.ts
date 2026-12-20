import { describe, expect, it } from 'vitest';
import type { LayerIcon } from '@/core/types';
import { aircraftIcon, alphaToSdf, ICON_NAMES, iconId, ICONS, isIconName } from './icons';

const LAYER_ICONS: LayerIcon[] = ['dot', 'square', 'diamond', 'triangle', 'ring', 'cross', 'megaphone', 'flame', 'wave', 'wind', 'bolt', 'shield', 'camera', 'plane', 'ship', 'anchor',
  'building', 'warning', 'radiation', 'volcano', 'quake', 'train', 'road', 'pin', 'people', 'document', 'jet', 'drone', 'airbase', 'radio'];

describe('Symbole', () => {
  it('kennt jede Symbolart der Ebenen und die Flugzeugklassen aus Anforderung 14', () => {
    for (const name of LAYER_ICONS) expect(ICONS[name], name).toBeDefined();
    for (const name of ['plane-prop', 'plane-turboprop', 'plane-narrow', 'plane-wide', 'plane-cargo', 'helicopter', 'glider', 'star']) expect(isIconName(name), name).toBe(true);
    expect(isIconName('toString')).toBe(false);
    expect(iconId('plane')).toBe('gi-plane');
  });
  it('enthält nur gültige Pfadangaben', () => {
    for (const name of ICON_NAMES) {
      const s = ICONS[name];
      const paths = [...(s.fills ?? []), ...(s.strokes ?? [])];
      expect(paths.length, name).toBeGreaterThan(0);
      for (const d of paths) {
        expect(d, name).toMatch(/^M[-\d.\s,a-zA-Z]+$/);
        expect(d, name).not.toMatch(/NaN|undefined|\d\.\d{4,}/);
      }
    }
  });
  it('ordnet Flugzeugklassen einer Silhouette zu', () => {
    expect(aircraftIcon('turboprop')).toBe('plane-turboprop');
    expect(aircraftIcon('Widebody')).toBe('plane-wide');
    expect(aircraftIcon('helicopter')).toBe('helicopter');
    expect(aircraftIcon('glider')).toBe('glider');
    expect(aircraftIcon(undefined)).toBe('plane');
    expect(aircraftIcon('ufo')).toBe('plane');
    expect(aircraftIcon('military')).toBe('jet');
    expect(aircraftIcon('UAV')).toBe('drone');
  });
  it('Militärluftfahrt, Drohnen, Militärflugplätze und Sendemast haben eigene, verschiedene Formen (AIR2, Weltradio)', () => {
    const outline = (n: keyof typeof ICONS) => JSON.stringify(ICONS[n]);
    const own = ['jet', 'drone', 'airbase', 'radio'] as const;
    const others = ICON_NAMES.filter((n) => !(own as readonly string[]).includes(n));
    for (const [i, n] of own.entries()) for (const m of own.slice(i + 1)) expect(outline(n), `${n} gleich ${m}`).not.toBe(outline(m));
    for (const n of own) {
      for (const o of others) expect(outline(n), `${n} gleich ${o}`).not.toBe(outline(o));
    }
    // Kampfjet: ein geschlossener, achsensymmetrischer Umriss mit der Nase oben
    const pts = ICONS.jet.fills![0].slice(1, -1).split('L').map((p) => p.split(' ').map(Number));
    const ys = pts.map(([, y]) => y);
    expect(Math.min(...ys)).toBeLessThan(2.5);
    expect(pts.find(([, y]) => y === Math.min(...ys))![0]).toBe(12);
    for (const [x, y] of pts) expect(pts.some(([a, b]) => Math.abs(a - (24 - x)) < 1e-9 && b === y), `${x} ${y}`).toBe(true);
    for (const [x, y] of pts) expect(x >= 0 && x <= 24 && y >= 0 && y <= 24).toBe(true);
  });
});

describe('Abstandsfeld', () => {
  // gefülltes Quadrat von 8 × 8 in einem Feld von 24 × 24
  const W = 24;
  const alpha = new Uint8Array(W * W);
  for (let y = 8; y < 16; y++) for (let x = 8; x < 16; x++) alpha[y * W + x] = 255;
  const sdf = alphaToSdf(alpha, W, W);
  const at = (x: number, y: number) => sdf[y * W + x];

  it('legt die Kante auf 0,75 des Wertebereichs', () => {
    // direkt innen und direkt außen liegen einen halben Pixel von der Kante: 191 ± 16
    expect(at(8, 12)).toBeGreaterThan(191);
    expect(at(7, 12)).toBeLessThan(191);
    expect((at(8, 12) + at(7, 12)) / 2).toBeCloseTo(191, -1);
  });
  it('fällt nach außen ab und steigt nach innen an', () => {
    expect(at(12, 12)).toBeGreaterThan(at(8, 12));
    expect(at(5, 12)).toBeLessThan(at(7, 12));
    expect(at(0, 0)).toBe(0);
    expect(at(12, 12)).toBeLessThanOrEqual(255);
    expect(at(4, 12)).toBe(at(12, 4)); // symmetrisch
  });
});
