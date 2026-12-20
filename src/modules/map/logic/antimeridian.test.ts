import { describe, expect, it } from 'vitest';
import { normalizeArea, splitLines, splitPolygon, unwrapRing } from './antimeridian';
import { EARTH_RADIUS, geometryArea, inGeometry, type LngLat } from './geo';

const poly = (...rings: number[][][]): GeoJSON.Polygon => ({ type: 'Polygon', coordinates: rings });
const polygons = (g: GeoJSON.Polygon | GeoJSON.MultiPolygon) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);
const extent = (ring: number[][]) => [Math.min(...ring.map((p) => p[0])), Math.max(...ring.map((p) => p[0]))];
const maxJump = (g: GeoJSON.Polygon | GeoJSON.MultiPolygon) => Math.max(...polygons(g).flatMap((p) => p.flatMap((r) => r.slice(1).map((c, i) => Math.abs(c[0] - r[i][0])))));

/** Rechteck von 170° O bis 170° W, so notiert wie in world-atlas: mit Sprung von +180 auf −180 */
const STITCHED = [[170, 60], [180, 60], [-180, 60], [-170, 60], [-170, 70], [-180, 70], [180, 70], [170, 70], [170, 60]];
/** dasselbe ohne die Punkte auf der Datumsgrenze: Der Sprung liegt zwischen 179 und −179 */
const JUMPING = [[170, 60], [179, 61], [-179, 61.2], [-170, 60], [-170, 70], [-179, 69], [179, 69], [170, 70], [170, 60]];

describe('Ringe abwickeln', () => {
  it('lässt gewöhnliche Ringe unverändert und meldet keinen Umlauf', () => {
    const u = unwrapRing([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]);
    expect(u.turn).toBe(0);
    expect(u.pts).toEqual([[0, 0], [10, 0], [10, 10], [0, 10]]);
  });
  it('führt die Längen über die Datumsgrenze fort', () => {
    const u = unwrapRing(JUMPING);
    expect(u.turn).toBe(0);
    expect(u.pts.map((p) => p[0])).toEqual([170, 179, 181, 190, 190, 181, 179, 170]);
  });
  it('erkennt einen Ring um den Pol am Umlauf von 360°', () => {
    const ring = [-180, -120, -60, 0, 60, 120].map((lon) => [lon, -80]);
    expect(unwrapRing([...ring, ring[0]]).turn).toBe(360);
    expect(unwrapRing([...ring].reverse()).turn).toBe(-360);
  });
  it('verwirft zu kurze und unbrauchbare Ringe', () => {
    expect(unwrapRing([]).pts).toEqual([]);
    expect(unwrapRing([[0, 0], [1, 1], [0, 0]]).pts).toEqual([]);
    expect(unwrapRing([[0, 0], [NaN, 1], [1, 1], [1, 0], [0, 0]]).pts).toHaveLength(3);
  });
});

describe('Flächen an der Datumsgrenze teilen', () => {
  it('gibt unberührte Flächen ohne Kopie zurück', () => {
    const g = poly([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]);
    expect(normalizeArea(g)).toBe(g);
    const edge = poly([[170, 0], [180, 0], [180, 10], [170, 10], [170, 0]]); // endet genau an der Datumsgrenze
    expect(normalizeArea(edge)).toBe(edge);
  });
  it.each([['mit Punkten auf ±180°', STITCHED], ['mit Sprung zwischen zwei Punkten', JUMPING]])('teilt eine zusammengefügte Fläche in zwei Hälften (%s)', (_name, ring) => {
    const g = normalizeArea(poly(ring));
    expect(g.type).toBe('MultiPolygon');
    const parts = polygons(g).map((p) => extent(p[0])).sort((a, b) => a[0] - b[0]);
    expect(parts).toEqual([[-180, -170], [170, 180]]);
    expect(maxJump(g)).toBeLessThanOrEqual(10);
    for (const p of polygons(g)) expect(p[0][0]).toEqual(p[0].at(-1));
    const inside = (p: LngLat) => inGeometry(p, g);
    expect([inside([175, 65]), inside([-175, 65]), inside([0, 65]), inside([160, 65]), inside([-160, 65])]).toEqual([true, true, false, false, false]);
  });
  it('schneidet schräge Kanten an der richtigen Breite', () => {
    const g = normalizeArea(poly(JUMPING));
    const east = polygons(g).find((p) => extent(p[0])[1] === 180)![0];
    const lats = east.filter((p) => p[0] === 180).map((p) => p[1]).sort();
    expect(lats[0]).toBeCloseTo(61.1, 6); // zwischen 179°/61,0 und 181°/61,2
    expect(lats.at(-1)).toBeCloseTo(69, 6);
  });
  it('erhält die Fläche beim Teilen', () => {
    const whole = geometryArea(poly([[170, 60], [190, 60], [190, 70], [170, 70], [170, 60]].map(([x, y]) => [x - 100, y])));
    expect(geometryArea(normalizeArea(poly(STITCHED))) / whole).toBeCloseTo(1, 9);
  });
  it('nimmt Längen jenseits von ±180° an', () => {
    const g = normalizeArea(poly([[170, 60], [190, 60], [190, 70], [170, 70], [170, 60]]));
    expect(polygons(g).map((p) => extent(p[0])).sort((a, b) => a[0] - b[0])).toEqual([[-180, -170], [170, 180]]);
    const west = normalizeArea(poly([[-190, 0], [-185, 0], [-185, 5], [-190, 5], [-190, 0]])); // ganz in der Nachbarwelt
    expect(polygons(west).map((p) => extent(p[0]))).toEqual([[170, 175]]);
  });
  it('teilt Löcher mit und lässt Löcher in ihrer Hälfte', () => {
    const across = [[178, 64], [-178, 64], [-178, 66], [178, 66], [178, 64]];
    const eastOnly = [[172, 62], [174, 62], [174, 63], [172, 63], [172, 62]];
    const g = normalizeArea(poly(STITCHED, across, eastOnly));
    const [west, east] = polygons(g).sort((a, b) => extent(a[0])[0] - extent(b[0])[0]);
    expect(west).toHaveLength(2);
    expect(east).toHaveLength(3);
    const inside = (p: LngLat) => inGeometry(p, g);
    expect([inside([179, 65]), inside([-179, 65]), inside([173, 62.5]), inside([179, 62]), inside([-179, 68])]).toEqual([false, false, false, true, true]);
  });
  it('lässt die übrigen Flächen eines Multipolygons unverändert', () => {
    const plain = [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]];
    const g = normalizeArea({ type: 'MultiPolygon', coordinates: [plain, [STITCHED]] });
    expect(polygons(g)).toHaveLength(3);
    expect(polygons(g)[0]).toBe(plain);
  });
  it('wirft nicht bei leeren oder entarteten Ringen', () => {
    expect(splitPolygon([])).toEqual([]);
    expect(splitPolygon([[[0, 0], [0, 0]]])).toEqual([]);
    expect(splitPolygon([[[180, 0], [-180, 0], [180, 5], [180, 0]]])).toEqual([]); // nur ein Strich auf der Datumsgrenze
  });
});

describe('Flächen um einen Pol', () => {
  const circle = (lat: number, step = 30, wobble = 0.5) => { const r: number[][] = []; for (let lon = -170; lon <= 180; lon += step) r.push([lon, lat + (lon % 60 ? wobble : 0)]); return [...r, r[0]]; };
  it('schließt einen Ring um den Südpol bis zum Pol und beginnt an der Datumsgrenze', () => {
    const out = splitPolygon([circle(-75)]);
    expect(out).toHaveLength(1);
    const ring = out[0][0];
    expect(extent(ring)).toEqual([-180, 180]);
    expect(Math.min(...ring.map((p) => p[1]))).toBe(-90);
    expect(ring[0]).toEqual(ring.at(-1));
    expect(Math.max(...ring.slice(1).map((p, i) => Math.abs(p[0] - ring[i][0])))).toBeLessThanOrEqual(90);
    const g = poly(ring);
    expect([inGeometry([0, -85], g), inGeometry([179.5, -80], g), inGeometry([-179.5, -80], g), inGeometry([0, -70], g), inGeometry([100, -89.9], g)]).toEqual([true, true, true, false, true]);
  });
  it('ergibt die Fläche der Kugelkappe', () => {
    const cap = 2 * Math.PI * EARTH_RADIUS ** 2 * (1 - Math.sin((75 * Math.PI) / 180)); // südlich von 75° S: rund 8,7 Mio. km²
    const ring = splitPolygon([circle(-75, 2, 0)])[0][0];
    expect(geometryArea(poly(ring)) / cap).toBeCloseTo(1, 2);
  });
  it('schließt in beiden Laufrichtungen und am Nordpol', () => {
    const south = splitPolygon([[...circle(-75)].reverse()]);
    expect(extent(south[0][0])).toEqual([-180, 180]);
    expect(inGeometry([0, -85], poly(south[0][0]))).toBe(true);
    const north = splitPolygon([circle(80)]);
    expect(Math.max(...north[0][0].map((p) => p[1]))).toBe(90);
    expect([inGeometry([50, 88], poly(north[0][0])), inGeometry([50, 70], poly(north[0][0]))]).toEqual([true, false]);
  });
  it('übergeht einen Ring, der nur aus dem Pol besteht (Aufbau der Antarktis im Maßstab 1:50 Mio.)', () => {
    const dot = [-180, -90, 0, 90, 179].map((lon) => [lon, -89.999]);
    const out = splitPolygon([[...dot, dot[0]], circle(-75)]);
    expect(out).toHaveLength(1);
    expect(out[0]).toHaveLength(1);
    expect(inGeometry([0, -85], poly(out[0][0]))).toBe(true);
    expect(splitPolygon([[...dot, dot[0]]])).toEqual([]);
  });
  it('behält Löcher in der Polkappe', () => {
    const hole = [[10, -82], [20, -82], [20, -80], [10, -80], [10, -82]];
    const out = splitPolygon([circle(-75), hole]);
    expect(out[0]).toHaveLength(2);
    expect(inGeometry([15, -81], poly(...out[0]))).toBe(false);
  });
});

describe('Linien an der Datumsgrenze trennen', () => {
  it('lässt gewöhnliche Linien unverändert', () => {
    expect(splitLines([[[0, 0], [10, 5], [20, 0]]])).toEqual([[[0, 0], [10, 5], [20, 0]]]);
  });
  it('trennt am Übergang und setzt die Enden auf ±180° in der richtigen Breite', () => {
    const out = splitLines([[[170, 60], [179, 61], [-179, 61.2], [-170, 62]]]);
    expect(out).toHaveLength(2);
    expect(out[0].at(-1)![0]).toBe(180);
    expect(out[0].at(-1)![1]).toBeCloseTo(61.1, 6);
    expect(out[1][0][0]).toBe(-180);
    expect(out[1][0][1]).toBeCloseTo(61.1, 6);
    const back = splitLines([[[-170, 62], [-179, 61.2], [179, 61], [170, 60]]]);
    expect(back.map((l) => [l[0][0], l.at(-1)![0]])).toEqual([[-170, -180], [180, 170]]);
  });
  it('lässt Schnittkanten auf der Datumsgrenze und am Pol weg', () => {
    // Küste läuft an die Datumsgrenze, an ihr entlang und zurück
    expect(splitLines([[[170, 60], [180, 60], [180, 65], [170, 65]]])).toEqual([[[170, 60], [180, 60]], [[180, 65], [170, 65]]]);
    // zusammengefügter Ring: Punkte auf +180 und −180 in verschiedener Breite
    expect(splitLines([[[170, 60], [180, 60], [-180, 62], [-170, 62]]])).toEqual([[[170, 60], [180, 60]], [[-180, 62], [-170, 62]]]);
    // Kreis um den Pol
    expect(splitLines([[[-180, -89.999], [0, -89.999], [178, -89.999]]])).toEqual([]);
    expect(splitLines([[[180, 0], [180, 5]], [[5, 5]], []])).toEqual([]);
  });
});
