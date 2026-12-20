import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GeoJSONVT } from '@maplibre/geojson-vt';
import { inGeometry, type LngLat } from './geo';
import { buildLand, CITY_ZOOM, cityFeatures, cityRank, countryLabels, countryRank, graticule, parseCities, type Detail, type LandData } from './localdata';

const topology = JSON.parse(readFileSync('node_modules/world-atlas/countries-110m.json', 'utf8'));
const gazetteer = readFileSync('src/core/data/gazetteer.txt', 'utf8');

describe('Natural Earth', () => {
  const land = buildLand(topology, '110m');
  it('liefert Länderflächen mit ISO-Code, Grenzen und Küsten', () => {
    expect(land.land.features.length).toBeGreaterThan(170);
    const de = land.land.features.find((f) => f.properties!.iso2 === 'DE')!;
    expect(de.properties!.name).toBe('Germany');
    expect(['Polygon', 'MultiPolygon']).toContain(de.geometry.type);
    expect(land.borders.geometry.coordinates.length).toBeGreaterThan(100);
    expect(land.coast.geometry.coordinates.length).toBeGreaterThan(50);
  });
  it('berechnet plausible Flächen für die Rangfolge der Namen', () => {
    expect(land.areaKm2.get('DE')! / 1000).toBeGreaterThan(330);
    expect(land.areaKm2.get('DE')! / 1000).toBeLessThan(380);
    expect(land.areaKm2.get('RU')!).toBeGreaterThan(15_000_000);
    expect([countryRank(17_000_000), countryRank(357_000), countryRank(41_000), countryRank(2586), countryRank(316), countryRank(undefined)]).toEqual([0, 1, 2, 3, 4, 4]);
  });
  it('meldet unbrauchbare Daten', () => {
    expect(() => buildLand({ objects: {} }, '110m')).toThrow();
  });
  it('beschriftet Länder zweisprachig am Mittelpunkt', () => {
    const labels = countryLabels(land.areaKm2);
    const de = labels.features.find((f) => f.properties!.iso2 === 'DE')!;
    expect(de.properties).toMatchObject({ de: 'Deutschland', en: 'Germany', r: 1 });
    expect(de.geometry.coordinates[0]).toBeGreaterThan(8);
    expect(de.geometry.coordinates[1]).toBeGreaterThan(49);
    const ru = labels.features.find((f) => f.properties!.iso2 === 'RU')!;
    expect(ru.properties!.sk).toBeLessThan(de.properties!.sk); // größere Länder zuerst
    expect(countryLabels().features.every((f) => f.properties!.r === 4)).toBe(true);
  });
});

/*
 * Korrektur 18.12.: world-atlas liefert Flächen, die über die Datumsgrenze hinweg zusammengefügt sind (Russland, Fidschi, Antarktis).
 * Ihre Ringe springen von +180° auf −180°; eben gezeichnet wird daraus eine Kante quer über die ganze Karte.
 */
const SEA: [string, LngLat][] = [
  ['Nordatlantik', [-35, 50]], ['Nordatlantik bei Island', [-30, 60]], ['Norwegische See', [2, 68]], ['Nordpazifik', [-170, 67]], ['Tschuktschensee', [-168, 70]],
  ['Beringmeer an der Datumsgrenze', [180, 58]], ['Beringmeer', [-179, 58]], ['Pazifik', [-150, 40]], ['Pazifik an der Datumsgrenze', [180, 30]], ['Arktis', [-150, 75]],
  ['Barentssee', [40, 74]], ['Südpazifik', [-140, -45]], ['Südpazifik auf Höhe Fidschi', [-125, -17]], ['Atlantik auf Höhe Fidschi', [-20, -16.5]],
  ['Indischer Ozean', [80, -30]], ['Südpolarmeer', [0, -60]], ['Südpolarmeer an der Datumsgrenze', [179, -60]],
];
const LAND: [string, LngLat, string][] = [
  ['Sibirien', [100, 62], 'RU'], ['Ostsibirien', [170, 67], 'RU'], ['Tschukotka östlich der Datumsgrenze', [-178, 67], 'RU'], ['Alaska', [-150, 65], 'US'],
  ['USA', [-100, 40], 'US'], ['Antarktis', [0, -80], 'AQ'], ['Westantarktis', [-120, -80], 'AQ'], ['Antarktis westlich der Datumsgrenze', [179, -86], 'AQ'],
  ['Antarktis östlich der Datumsgrenze', [-179, -86], 'AQ'], ['Südpol', [45, -89.5], 'AQ'], ['Deutschland', [10, 51], 'DE'], ['Australien', [134, -25], 'AU'],
];
const read = (detail: Detail) => buildLand(JSON.parse(readFileSync(`node_modules/world-atlas/countries-${detail}.json`, 'utf8')), detail);
const polygonsOf = (g: GeoJSON.Polygon | GeoJSON.MultiPolygon) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);
const country = (land: LandData, iso2: string) => land.land.features.find((f) => f.properties!.iso2 === iso2)!;
const whoOwns = (land: LandData, p: LngLat) => land.land.features.filter((f) => inGeometry(p, f.geometry)).map((f) => f.properties!.iso2 || f.properties!.name);

describe.each(['110m', '50m', '10m'] as Detail[])('Datumsgrenze und Pol, Natural Earth %s', (detail) => {
  const land = read(detail);
  const rings = land.land.features.flatMap((f) => polygonsOf(f.geometry).flatMap((p) => p.map((ring) => ({ name: String(f.properties!.name), ring }))));

  it('hält jede Koordinate im Bereich und jeden Ring geschlossen', () => {
    for (const { name, ring } of rings) {
      expect(ring.length, name).toBeGreaterThanOrEqual(4);
      expect(ring[0], name).toEqual(ring.at(-1));
      for (const [lon, lat] of ring) if (!(lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90)) throw new Error(`${name}: Koordinate ${lon}/${lat} außerhalb`);
    }
  });
  it('hat keinen Ring mit einem Längensprung über die Datumsgrenze', () => {
    const jumps = rings.flatMap(({ name, ring }) => ring.slice(1).flatMap((p, i) => (Math.abs(p[0] - ring[i][0]) > 120 ? [`${name}: ${ring[i]} → ${p}`] : [])));
    expect(jumps).toEqual([]);
  });
  it('hat keine Fläche, die breiter ist als plausibel (nur die Polkappe der Antarktis reicht um die Erde)', () => {
    const wide = rings.flatMap(({ name, ring }) => {
      const width = ring.reduce((m, p) => Math.max(m, p[0]), -Infinity) - ring.reduce((m, p) => Math.min(m, p[0]), Infinity);
      return width > 170 ? [`${name} ${Math.round(width)}`] : [];
    });
    expect(wide).toEqual(['Antarctica 360']);
    const cap = rings.find(({ name, ring }) => name === 'Antarctica' && ring.some((p) => p[0] === 180) && ring.some((p) => p[0] === -180))!.ring;
    expect(Math.min(...cap.map((p) => p[1]))).toBe(-90); // bis zum Pol geschlossen
  });
  it.each(SEA)('lässt das Meer frei: %s', (_name, p) => {
    expect(whoOwns(land, p)).toEqual([]);
  });
  it.each(LAND)('füllt das Land: %s', (_name, p, iso2) => {
    expect(whoOwns(land, p)).toEqual([iso2]);
  });
  it('teilt Russland, Fidschi und die Antarktis an der Datumsgrenze, die USA bleiben westlich und östlich davon vollständig', () => {
    const extent = (iso2: string) => polygonsOf(country(land, iso2).geometry).map((p) => [Math.min(...p[0].map((c) => c[0])), Math.max(...p[0].map((c) => c[0]))]);
    const ru = extent('RU');
    expect(ru.some(([w, e]) => w === -180 && e < -160)).toBe(true);   // Tschukotka östlich der Datumsgrenze
    expect(ru.some(([w, e]) => e === 180 && w > 0 && w < 40)).toBe(true); // Hauptfläche endet an der Datumsgrenze
    const fj = extent('FJ');
    expect(fj.every(([w, e]) => e - w < 5)).toBe(true);
    expect(whoOwns(land, [178, -17.8])).toEqual(['FJ']);                // Viti Levu
    const us = extent('US');
    expect(us.every(([w, e]) => e - w < 70)).toBe(true);
    expect(us.some(([w]) => w < -160)).toBe(true);
    if (detail !== '110m') expect(us.some(([w]) => w > 170)).toBe(true); // Aleuten jenseits von 180° (im Maßstab 1:110 Mio. nicht enthalten)
  });
  it('rechnet die Flächen der geteilten Länder richtig', () => {
    expect(land.areaKm2.get('RU')! / 1e6).toBeGreaterThan(16.3);
    expect(land.areaKm2.get('RU')! / 1e6).toBeLessThan(17.6);
    expect(land.areaKm2.get('AQ')! / 1e6).toBeGreaterThan(11.5);
    expect(land.areaKm2.get('AQ')! / 1e6).toBeLessThan(14.8);
    expect(land.areaKm2.get('FJ')!).toBeGreaterThan(14_000);
    expect(land.areaKm2.get('FJ')!).toBeLessThan(22_000);
  });
  it('zieht keine Küsten- oder Grenzlinie über die Datumsgrenze, an ihr entlang oder um den Pol', () => {
    for (const [what, lines] of [['Küste', land.coast.geometry.coordinates], ['Grenze', land.borders.geometry.coordinates]] as const) {
      const bad: string[] = [];
      for (const line of lines) {
        expect(line.length, what).toBeGreaterThanOrEqual(2);
        for (let i = 1; i < line.length; i++) {
          const [a, b] = [line[i - 1], line[i]];
          if (Math.abs(a[0] - b[0]) > 120) bad.push(`${what} springt: ${a} → ${b}`);
          if (Math.abs(a[0]) > 179.999 && Math.abs(b[0]) > 179.999) bad.push(`${what} auf der Datumsgrenze: ${a} → ${b}`);
          if (Math.abs(a[1]) > 89.9 && Math.abs(b[1]) > 89.9) bad.push(`${what} am Pol: ${a} → ${b}`);
        }
      }
      expect(bad).toEqual([]);
    }
  });
});

describe('Kacheln der lokalen Grundkarte (wie MapLibre sie aus der Quelle schneidet)', () => {
  const EXTENT = 8192, SCALE = EXTENT / 512;
  // dieselben Werte wie die GeoJSON-Quelle `ne-land` in style.ts: tolerance 0.3, Standardpuffer 128
  const tiler = (land: LandData) => new GeoJSONVT(land.land, { buffer: 128 * SCALE, tolerance: 0.3 * SCALE, extent: EXTENT, maxZoom: 6 });
  const evenOdd = (x: number, y: number, rings: number[][][]) => {
    let inside = false;
    for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  /** Ist der Ort in der Kachel der Zoomstufe als Land gefüllt? Geprüft in der eigenen Kachel und, über den Puffer, in den Nachbarn links und rechts. */
  function filled(index: InstanceType<typeof GeoJSONVT>, z: number, [lon, lat]: LngLat): boolean[] {
    const n = 2 ** z;
    const wx = ((lon + 180) / 360) * n;
    const sin = Math.sin((lat * Math.PI) / 180);
    const wy = Math.min(n - 1e-9, Math.max(0, (0.5 - (0.25 * Math.log((1 + sin) / (1 - sin))) / Math.PI) * n));
    const ty = Math.floor(wy);
    const out: boolean[] = [];
    for (const tx of new Set([Math.floor(wx) % n, (Math.floor(wx - 0.2) + n) % n, Math.floor(wx + 0.2) % n])) {
      let dx = wx - tx; // Lage in Kachelbreiten, auch über die Datumsgrenze hinweg
      if (dx > n / 2) dx -= n; else if (dx < -n / 2) dx += n;
      const px = dx * EXTENT, py = (wy - ty) * EXTENT;
      if (px < -128 * SCALE || px > EXTENT + 128 * SCALE) continue;
      const tile = index.getTile(z, tx, ty);
      out.push(!!tile && tile.features.some((f) => f.type === 3 && evenOdd(px, py, f.geometry as number[][][])));
    }
    return out;
  }
  it.each(['50m', '10m'] as Detail[])('Meer bleibt Meer und Land bleibt Land in jeder Kachel von Zoom 0 bis 6 (%s)', (detail) => {
    const index = tiler(read(detail));
    const wrong: string[] = [];
    for (let z = 0; z <= 6; z++) {
      for (const [name, p] of SEA) if (filled(index, z, p).some(Boolean)) wrong.push(`z${z} ${name}: Land`);
      // sehr kleine Zoomstufen vereinfachen stark: Orte nahe der Küste erst ab Zoom 2 prüfen
      for (const [name, p] of LAND) if ((z >= 2 || !/Tschukotka|Datumsgrenze/.test(name)) && !filled(index, z, p).every(Boolean)) wrong.push(`z${z} ${name}: Meer`);
    }
    expect(wrong).toEqual([]);
  });
});

describe('Ortsnamen', () => {
  const cities = parseCities(gazetteer);
  const find = (name: string, cc: string) => cities.find((c) => c.de === name && c.cc === cc);
  it('liest Hauptstädte, Großstädte und deutsche Orte aus dem Ortsverzeichnis', () => {
    expect(cities.length).toBeGreaterThan(5000);
    expect(find('Berlin', 'DE')).toMatchObject({ capital: true, r: 0, lat: 52.524, lon: 13.411 });
    expect(find('München', 'DE')).toMatchObject({ en: 'Munich', r: 1, capital: false });
    expect(find('Moskau', 'RU')).toMatchObject({ en: 'Moscow', capital: true, r: 0 });
    expect(find('Kiel', 'DE')!.r).toBe(2);   // gut 250.000 Einwohner
    expect(find('Lübeck', 'DE')!.r).toBe(3);
    expect(find('Flensburg', 'DE')!.r).toBe(4);
  });
  it('lässt Kreise, Regionen und Ortsteile weg', () => {
    expect(cities.some((c) => c.de === 'Märkischer Kreis')).toBe(false);
    expect(cities.every((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon) && Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180)).toBe(true);
    expect(parseCities('# Kommentar\nK\t05962\tMärkischer Kreis\t51264\t7742\nR\tDE.01\t48500\t9000\tBaden-Württemberg\nC\tDE\nKiel\t01002\t54321\t10135\t2527\nKiel-Wik\t01002\t54350\t10130\t200\tx')).toHaveLength(1);
  });
  it('staffelt die Sichtbarkeit nach Größe; kleine Orte nur in Deutschland', () => {
    expect(cityRank(9_000_000, false, 'CN')).toBe(0);
    expect(cityRank(600_000, true, 'NO')).toBe(1);
    expect(cityRank(5000, true, 'LI')).toBe(3);
    expect(cityRank(120_000, false, 'FR')).toBe(3);
    expect(cityRank(50_000, false, 'FR')).toBeNull();
    expect(cityRank(50_000, false, 'DE')).toBe(4);
    expect(cityRank(1500, false, 'DE')).toBe(6);
    expect(cityRank(500, false, 'DE')).toBeNull();
    expect(CITY_ZOOM).toHaveLength(7);
  });
  it('sortiert große Orte vor kleine', () => {
    const f = cityFeatures([find('Berlin', 'DE')!, find('Kiel', 'DE')!]).features;
    expect(f[0].properties!.sk).toBeLessThan(f[1].properties!.sk);
    expect(f[0].properties).toMatchObject({ de: 'Berlin', cap: true });
  });
});

describe('Gradnetz', () => {
  it('zieht Linien alle zehn Grad mit Stützpunkten', () => {
    const g = graticule(10);
    expect(g.features).toHaveLength(37 + 17);
    expect(g.features.filter((f) => f.properties!.major)).toHaveLength(4); // Nullmeridian, ±180°, Äquator
    expect(g.features[0].geometry.coordinates.length).toBeGreaterThan(30);
  });
});
