/**
 * Lokal gebündelte Daten der taktischen Grundkarte: Ländergrenzen aus Natural Earth (npm-Paket world-atlas, gemeinfrei),
 * Länder- und Ortsnamen aus dem Ortsverzeichnis des Kerns (GeoNames, CC BY 4.0). Kein Netzabruf.
 */
import { feature, mesh } from 'topojson-client';
import { COUNTRIES, countryToIso2 } from '@/core/parse/countries';
import { normalizeArea, splitLines } from './antimeridian';
import { geometryArea } from './geo';

export type Detail = '110m' | '50m' | '10m';
type FC<G extends GeoJSON.Geometry = GeoJSON.Geometry> = GeoJSON.FeatureCollection<G>;

export interface LandData {
  detail: Detail;
  /** Länderflächen; `iso2` fehlt bei Gebieten ohne eindeutige Zuordnung */
  land: FC<GeoJSON.Polygon | GeoJSON.MultiPolygon>;
  /** Grenzen zwischen zwei Ländern */
  borders: GeoJSON.Feature<GeoJSON.MultiLineString>;
  /** Küstenlinien */
  coast: GeoJSON.Feature<GeoJSON.MultiLineString>;
  /** Fläche je ISO-2-Code in km², für die Rangfolge der Beschriftung */
  areaKm2: Map<string, number>;
}

// `?raw`: als Text laden und selbst parsen, sonst müsste der Typprüfer mehrere Megabyte JSON auswerten
const loaders: Record<Detail, () => Promise<{ default: string }>> = {
  '110m': () => import('world-atlas/countries-110m.json?raw'),
  '50m': () => import('world-atlas/countries-50m.json?raw'),
  '10m': () => import('world-atlas/countries-10m.json?raw'),
};
const loaded = new Map<Detail, Promise<LandData>>();

/**
 * Wandelt die TopoJSON-Datei in Flächen und Linien um. Flächen über die Datumsgrenze (Russland, Fidschi) werden dort geteilt,
 * die Antarktis wird bis zum Pol geschlossen, Linien enden an ±180°: siehe `antimeridian.ts`.
 */
export function buildLand(topology: any, detail: Detail): LandData {
  const object = topology?.objects?.countries;
  if (!object) throw new Error('Natural-Earth-Daten ohne Länderobjekt');
  const land = feature(topology, object) as unknown as FC<GeoJSON.Polygon | GeoJSON.MultiPolygon>;
  const areaKm2 = new Map<string, number>();
  for (const f of land.features) {
    const name = String(f.properties?.name ?? '');
    const iso2 = countryToIso2(name);
    f.properties = { name, iso2: iso2 ?? '' };
    if (f.geometry) f.geometry = normalizeArea(f.geometry);
    if (iso2 && f.geometry) areaKm2.set(iso2, (areaKm2.get(iso2) ?? 0) + geometryArea(f.geometry) / 1e6);
  }
  const line = (g: GeoJSON.MultiLineString): GeoJSON.Feature<GeoJSON.MultiLineString> =>
    ({ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: splitLines(g.coordinates) } });
  return {
    detail, land, areaKm2,
    borders: line(mesh(topology, object, (a: unknown, b: unknown) => a !== b)),
    coast: line(mesh(topology, object, (a: unknown, b: unknown) => a === b)),
  };
}

export function loadLand(detail: Detail): Promise<LandData> {
  let p = loaded.get(detail);
  if (!p) {
    p = loaders[detail]().then((m) => buildLand(JSON.parse(m.default), detail));
    p.catch(() => loaded.delete(detail)); // nächster Aufruf darf es erneut versuchen
    loaded.set(detail, p);
  }
  return p;
}

/** Rang 0 (sehr groß) bis 4 (Kleinstgebiet oder Fläche unbekannt): steuert, ab welcher Zoomstufe ein Ländername erscheint */
export const countryRank = (km2: number | undefined) => (km2 == null ? 4 : km2 >= 1_000_000 ? 0 : km2 >= 200_000 ? 1 : km2 >= 30_000 ? 2 : km2 >= 2500 ? 3 : 4);
/** Zoomstufe, ab der Ländernamen des jeweiligen Rangs erscheinen */
export const COUNTRY_ZOOM = [0, 2, 3, 4.2, 6] as const;

/** Ländernamen an den Mittelpunkten aus der Ländertabelle des Kerns */
export function countryLabels(areaKm2: ReadonlyMap<string, number> = new Map()): FC<GeoJSON.Point> {
  return {
    type: 'FeatureCollection',
    features: COUNTRIES.filter((c) => c.lat != null && c.lon != null).map((c) => {
      const km2 = areaKm2.get(c.iso2);
      return {
        type: 'Feature', geometry: { type: 'Point', coordinates: [c.lon!, c.lat!] },
        properties: { de: c.de, en: c.en, iso2: c.iso2, r: countryRank(km2), sk: -(km2 ?? 0) },
      };
    }),
  };
}

export interface CityLabel { de: string; en: string; cc: string; pop: number; capital: boolean; lon: number; lat: number; r: number }

/** Rang eines Ortes: 0 Weltstadt … 6 kleiner Ort in Deutschland; null = nicht beschriften */
export function cityRank(pop: number, capital: boolean, cc: string): number | null {
  if (pop >= 5_000_000 || (capital && pop >= 1_500_000)) return 0;
  if (pop >= 1_000_000 || (capital && pop >= 100_000)) return 1;
  if (pop >= 400_000 || (cc === 'DE' && pop >= 250_000)) return 2;
  if (pop >= 100_000 || capital) return 3; // Hauptstädte von Kleinstaaten erst beim Hineinzoomen
  if (cc !== 'DE') return null;
  return pop >= 20_000 ? 4 : pop >= 5000 ? 5 : pop >= 1000 ? 6 : null;
}
/** Zoomstufe, ab der Orte des jeweiligen Rangs erscheinen */
export const CITY_ZOOM = [2.5, 3.8, 5, 6, 7.5, 9, 10.5] as const;

/** Liest Orte aus `gazetteer.txt` (Format siehe `src/core/data/build-gazetteer.mjs`). Ortsteile bleiben weg. */
export function parseCities(text: string): CityLabel[] {
  const out: CityLabel[] = [];
  let cc = '';
  for (const line of text.split('\n')) {
    if (!line || line[0] === '#') continue;
    const f = line.split('\t');
    if (f[0] === 'C' && f.length === 2) { cc = f[1]; continue; }
    if ((f[0] === 'K' && /^\d{5}$/.test(f[1] ?? '')) || (f[0] === 'R' && (f[1] ?? '').includes('.'))) continue; // Kreise und Regionen
    if (f.length < 5 || !cc) continue;
    const lat = Number(f[2]) / 1000, lon = Number(f[3]) / 1000, pop = Number(f[4]) * 100;
    const kind = f[5] ?? '';
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || kind === 'x' || kind === 'm') continue;
    const capital = kind === 'c';
    const r = cityRank(pop, capital, cc);
    if (r == null) continue;
    out.push({ de: f[0], en: f[7]?.split('|')[0] || f[0], cc, pop, capital, lon, lat, r });
  }
  return out;
}

export function cityFeatures(cities: CityLabel[]): FC<GeoJSON.Point> {
  return {
    type: 'FeatureCollection',
    features: cities.map((c) => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
      properties: { de: c.de, en: c.en, cc: c.cc, r: c.r, cap: c.capital, sk: c.r * 1e9 - c.pop },
    })),
  };
}

let cities: Promise<FC<GeoJSON.Point>> | null = null;
/** Ortsnamen für die Beschriftung (rund 1,5 MB Rohdaten, einmalig; dieselbe Datei nutzt `locate`). */
export function loadCities(): Promise<FC<GeoJSON.Point>> {
  cities ??= import('@/core/data/gazetteer.txt?raw').then((m) => cityFeatures(parseCities(m.default)));
  cities.catch(() => { cities = null; });
  return cities;
}

/** Gradnetz: Linien alle `step` Grad, mit Stützpunkten für die Krümmung auf dem Globus */
export function graticule(step = 10): FC<GeoJSON.LineString> {
  const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
  for (let lon = -180; lon <= 180; lon += step) {
    const coords: number[][] = [];
    for (let lat = -85; lat <= 85; lat += 5) coords.push([lon, lat]);
    features.push({ type: 'Feature', properties: { major: lon === 0 || Math.abs(lon) === 180 }, geometry: { type: 'LineString', coordinates: coords } });
  }
  for (let lat = -80; lat <= 80; lat += step) {
    const coords: number[][] = [];
    for (let lon = -180; lon <= 180; lon += 5) coords.push([lon, lat]);
    features.push({ type: 'Feature', properties: { major: lat === 0 }, geometry: { type: 'LineString', coordinates: coords } });
  }
  return { type: 'FeatureCollection', features };
}

export const EMPTY: FC<never> = { type: 'FeatureCollection', features: [] };
