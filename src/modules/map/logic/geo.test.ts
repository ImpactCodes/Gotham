import { describe, expect, it } from 'vitest';
import {
  anchorOf, bearing, circlePolygon, destination, distance, formatArea, formatCoord, formatDistance, geometryArea, geometryBBox, inGeometry, inRing, lerp,
  metersPerPixel, parseCoordinates, pathLength, ringArea, scaleBar, viewBBox, type LngLat,
} from './geo';

const BERLIN: LngLat = [13.405, 52.52];
const MUNICH: LngLat = [11.582, 48.1351];
const KIEL: LngLat = [10.1228, 54.3233];

describe('Strecken', () => {
  it('misst Großkreisentfernungen', () => {
    expect(distance(BERLIN, MUNICH) / 1000).toBeCloseTo(504.4, 0);
    expect(distance(BERLIN, BERLIN)).toBe(0);
    expect(distance([179.5, 0], [-179.5, 0]) / 1000).toBeCloseTo(111.19, 1); // über den Datumswechsel
  });
  it('summiert Teilstrecken', () => {
    const { total, segments } = pathLength([KIEL, BERLIN, MUNICH]);
    expect(segments).toHaveLength(2);
    expect(total).toBeCloseTo(segments[0] + segments[1], 6);
    expect(pathLength([KIEL])).toEqual({ total: 0, segments: [] });
  });
  it('rechnet Kurs und Zielpunkt hin und zurück', () => {
    const b = bearing(BERLIN, MUNICH);
    expect(b).toBeGreaterThan(190);
    expect(b).toBeLessThan(200);
    const end = destination(BERLIN, distance(BERLIN, MUNICH), b);
    expect(end[0]).toBeCloseTo(MUNICH[0], 3);
    expect(end[1]).toBeCloseTo(MUNICH[1], 3);
    expect(destination([179.9, 0], 50_000, 90)[0]).toBeLessThan(-179); // Länge bleibt im gültigen Bereich
  });
  it('interpoliert auf dem kürzeren Weg', () => {
    expect(lerp([170, 0], [-170, 10], 0.5)).toEqual([-180, 5]);
    expect(lerp([10, 50], [12, 52], 0.25)).toEqual([10.5, 50.5]);
  });
});

describe('Flächen', () => {
  const cell: LngLat[] = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
  it('berechnet ein Gradfeld am Äquator', () => {
    expect(ringArea(cell) / 1e6).toBeCloseTo(12_364, -1);
    expect(ringArea([...cell].reverse())).toBeCloseTo(ringArea(cell), 3); // Umlaufrichtung egal
    expect(ringArea(cell.slice(0, 4))).toBeCloseTo(ringArea(cell), 3);    // offener Ring
    expect(ringArea([[0, 0], [1, 1]])).toBe(0);
  });
  it('zieht Löcher ab und zählt Multipolygone zusammen', () => {
    const hole: LngLat[] = [[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75], [0.25, 0.25]];
    const withHole = geometryArea({ type: 'Polygon', coordinates: [cell, hole] });
    expect(withHole).toBeCloseTo(ringArea(cell) - ringArea(hole), 0);
    expect(geometryArea({ type: 'MultiPolygon', coordinates: [[cell], [cell]] })).toBeCloseTo(2 * ringArea(cell), 0);
    expect(geometryArea({ type: 'LineString', coordinates: cell })).toBe(0);
  });
  it('baut Kreise mit passender Fläche', () => {
    const c = circlePolygon(KIEL, 10_000);
    expect(c.coordinates[0]).toHaveLength(65);
    expect(c.coordinates[0][0]).toEqual(c.coordinates[0][64]);
    expect(geometryArea(c) / (Math.PI * 1e8)).toBeCloseTo(1, 2);
    for (const p of c.coordinates[0]) expect(distance(KIEL, p as LngLat)).toBeCloseTo(10_000, 0);
  });
  it('prüft Punkte in Flächen', () => {
    expect(inRing([0.5, 0.5], cell)).toBe(true);
    expect(inRing([1.5, 0.5], cell)).toBe(false);
    expect(inGeometry([0.5, 0.5], { type: 'Polygon', coordinates: [cell, [[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75], [0.25, 0.25]]] })).toBe(false);
    expect(inGeometry(KIEL, circlePolygon(KIEL, 500))).toBe(true);
  });
  it('findet Rechteck und Bezugspunkt', () => {
    expect(geometryBBox({ type: 'LineString', coordinates: [[10, 50], [12, 52]] })).toEqual([10, 50, 12, 52]);
    expect(geometryBBox({ type: 'GeometryCollection', geometries: [] })).toBeNull();
    expect(anchorOf({ type: 'Point', coordinates: [10, 50, 30] })).toEqual([10, 50]);
    expect(anchorOf({ type: 'LineString', coordinates: [[10, 50], [12, 50]] })![0]).toBeCloseTo(11, 5);
    expect(anchorOf({ type: 'Polygon', coordinates: [cell] })).toEqual([0.5, 0.5]);
    expect(anchorOf({ type: 'Point', coordinates: [200, 95] })).toBeNull();
  });
});

describe('Ausschnitt', () => {
  it('meldet eine BBox für die Laufzeit', () => {
    expect(viewBBox(-15, 38, 36, 62)).toEqual([-15, 38, 36, 62]);
    expect(viewBBox(-300, -95, 300, 95)).toEqual([-180, -90, 180, 90]);   // ganze Welt
    expect(viewBBox(170, -10, 190, 10)).toEqual([170, -10, -170, 10]);     // über den Datumswechsel: West > Ost
    expect(viewBBox(-190, 0, -170, 5)).toEqual([170, 0, -170, 5]);
  });
});

describe('Formate', () => {
  it('formatiert Entfernungen je Einheit', () => {
    expect(formatDistance(850)).toBe('850 m');
    expect(formatDistance(12_340)).toBe('12,3 km');
    expect(formatDistance(504_400)).toBe('504 km');
    expect(formatDistance(1852, 'nautical')).toBe('1 NM');
    expect(formatDistance(100, 'imperial')).toBe('328 ft');
    expect(formatDistance(16_093.44, 'imperial', 'en-GB')).toBe('10 mi');
    expect(formatDistance(NaN)).toBe('–');
  });
  it('formatiert Flächen je Einheit', () => {
    expect(formatArea(5000)).toBe('5.000 m²');
    expect(formatArea(250_000)).toBe('25 ha');
    expect(formatArea(3_200_000)).toBe('3,2 km²');
    expect(formatArea(4046.8564224 * 10, 'imperial')).toBe('10 ac');
    expect(formatArea(1852 * 1852 * 4, 'nautical')).toBe('4 NM²');
  });
  it('formatiert Koordinaten dezimal und in Grad, Minuten, Sekunden', () => {
    expect(formatCoord([10.4, 51.2])).toBe('51,20000° N  10,40000° E');
    expect(formatCoord([-74.006, -33.5], 'decimal', 'en-GB')).toBe('33.50000° S  74.00600° W');
    expect(formatCoord([10.4, 51.2], 'dms')).toBe('51° 12′ 00″ N  10° 24′ 00″ E');
    expect(formatCoord([13.405, 52.52], 'dms')).toBe('52° 31′ 12″ N  13° 24′ 18″ E');
  });
  it('liest Koordinaten aus Eingaben', () => {
    expect(parseCoordinates('52.52, 13.405')).toEqual([13.405, 52.52]);
    expect(parseCoordinates('52,52 13,405')).toEqual([13.405, 52.52]);
    expect(parseCoordinates('52.52 13.405')).toEqual([13.405, 52.52]);
    expect(parseCoordinates('-33.86, 151.21')).toEqual([151.21, -33.86]);
    expect(parseCoordinates('N 52.52 E 13.405')).toEqual([13.405, 52.52]);
    expect(parseCoordinates('13.405 E, 52.52 N')).toEqual([13.405, 52.52]);
    expect(parseCoordinates('40.7128° N, 74.0060° W')).toEqual([-74.006, 40.7128]);
    const dms = parseCoordinates('52°31\'12"N 13°24\'18"E')!;
    expect(dms[0]).toBeCloseTo(13.405, 5);
    expect(dms[1]).toBeCloseTo(52.52, 5);
    expect(parseCoordinates('52° 31′ 12″ N  13° 24′ 18″ O')![0]).toBeCloseTo(13.405, 5);
  });
  it('lehnt alles ab, was keine Koordinate ist', () => {
    for (const s of ['', 'Berlin', 'Kiel 24103', '52.52', '95, 10', '10, 200', 'Hauptstraße 5, 24103 Kiel', '1 2 3']) expect(parseCoordinates(s), s).toBeNull();
  });
});

describe('Maßstab', () => {
  it('wählt glatte Längen', () => {
    const s = scaleBar(51.2, 4.7, 120);
    expect(s.label).toBe('200 km');
    expect(s.px).toBeLessThanOrEqual(120);
    expect(s.px).toBeCloseTo(200_000 / metersPerPixel(51.2, 4.7), 6);
    expect(scaleBar(51.2, 15, 120).label).toBe('100 m'); // 120 px entsprechen dort rund 179 m
    expect(scaleBar(51.2, 4.7, 120, 'nautical').label).toBe('100 NM');
    expect(scaleBar(51.2, 15, 120, 'imperial').label).toBe('500 ft');
    expect(scaleBar(0, 0, 120).label).toBe('5.000 km');
  });
});
