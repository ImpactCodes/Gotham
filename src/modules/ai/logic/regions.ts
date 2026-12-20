/**
 * Benannte Gebiete für Werkzeuge („Schleswig-Holstein“, „Norddeutschland“, „Raum Hamburg“). Die Rechtecke werden aus dem
 * lokalen Ortsverzeichnis berechnet (`src/core/data/gazetteer.txt`, GeoNames CC BY 4.0): Sie umschließen alle Orte und
 * Kreise des Landes und sind an den Rändern zwangsläufig zu groß. Deshalb prüft `inRegion` jede Koordinate zusätzlich
 * gegen den nächstgelegenen Ort des Verzeichnisses. Nichts davon geht ins Netz.
 */
import { loadGazetteer, locate } from '@/core/parse';
import type { BBox } from '@/core/types';

/** Bundesländer: ISO 3166-2 und Länderschlüssel des amtlichen Gemeindeschlüssels (die ersten zwei Stellen) */
export const STATES: readonly { code: string; ags: string; name: string }[] = [
  { code: 'DE-SH', ags: '01', name: 'Schleswig-Holstein' }, { code: 'DE-HH', ags: '02', name: 'Hamburg' },
  { code: 'DE-NI', ags: '03', name: 'Niedersachsen' }, { code: 'DE-HB', ags: '04', name: 'Bremen' },
  { code: 'DE-NW', ags: '05', name: 'Nordrhein-Westfalen' }, { code: 'DE-HE', ags: '06', name: 'Hessen' },
  { code: 'DE-RP', ags: '07', name: 'Rheinland-Pfalz' }, { code: 'DE-BW', ags: '08', name: 'Baden-Württemberg' },
  { code: 'DE-BY', ags: '09', name: 'Bayern' }, { code: 'DE-SL', ags: '10', name: 'Saarland' },
  { code: 'DE-BE', ags: '11', name: 'Berlin' }, { code: 'DE-BB', ags: '12', name: 'Brandenburg' },
  { code: 'DE-MV', ags: '13', name: 'Mecklenburg-Vorpommern' }, { code: 'DE-SN', ags: '14', name: 'Sachsen' },
  { code: 'DE-ST', ags: '15', name: 'Sachsen-Anhalt' }, { code: 'DE-TH', ags: '16', name: 'Thüringen' },
];
const GROUPS: Record<string, { name: string; states: string[] }> = {
  norddeutschland: { name: 'Norddeutschland', states: ['DE-SH', 'DE-HH', 'DE-HB', 'DE-NI', 'DE-MV'] },
  ostdeutschland: { name: 'Ostdeutschland', states: ['DE-BE', 'DE-BB', 'DE-MV', 'DE-SN', 'DE-ST', 'DE-TH'] },
  sueddeutschland: { name: 'Süddeutschland', states: ['DE-BW', 'DE-BY'] },
  deutschland: { name: 'Deutschland', states: STATES.map((s) => s.code) },
};
/** Erlaubte Werte des Werkzeugfelds `region` */
export const REGION_IDS: readonly string[] = [...STATES.map((s) => s.code), ...Object.keys(GROUPS)];
export const regionName = (id: string): string => STATES.find((s) => s.code === id)?.name ?? GROUPS[id]?.name ?? id;

interface Spot { lat: number; lon: number; ags: string }
let spots: Promise<Spot[]> | null = null;
/** Deutsche Orte und Kreise aus dem Ortsverzeichnis: Zeilen „K code name lat lon“ und, nach „C DE“, „name kreis lat lon …“ */
function germanSpots(): Promise<Spot[]> {
  spots ??= import('@/core/data/gazetteer.txt?raw').then(({ default: text }) => {
    const out: Spot[] = [];
    let inDe = false;
    for (const raw of text.split('\n')) {
      const line = raw.replace(/\r$/, '');
      if (line.startsWith('C\t')) { inDe = line === 'C\tDE'; continue; }
      const f = line.split('\t');
      if (line.startsWith('K\t')) { if (/^\d{5}$/.test(f[1] ?? '')) out.push({ ags: f[1].slice(0, 2), lat: Number(f[3]) / 1000, lon: Number(f[4]) / 1000 }); continue; }
      if (!inDe || !/^\d{5}$/.test(f[1] ?? '')) continue;
      out.push({ ags: f[1].slice(0, 2), lat: Number(f[2]) / 1000, lon: Number(f[3]) / 1000 });
    }
    return out.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
  }, (e: unknown) => { spots = null; throw e; });
  return spots;
}

export interface Region {
  id: string; name: string;
  /** umschließendes Rechteck, an den Rändern zu groß */
  bbox: BBox;
  /** Länderschlüssel, gegen die `inRegion` prüft */
  ags: Set<string>;
}

const statesOf = (id: string) => (GROUPS[id]?.states ?? [id]).map((code) => STATES.find((s) => s.code === code)).filter((s) => !!s);

/** Gebiet zu einer Kennung aus `REGION_IDS`; null bei unbekannter Kennung oder ohne Orte im Verzeichnis. */
export async function region(id: string): Promise<Region | null> {
  const states = statesOf(id);
  if (!states.length) return null;
  const ags = new Set(states.map((s) => s.ags));
  let w = 180, s = 90, e = -180, n = -90, count = 0;
  for (const p of await germanSpots()) {
    if (!ags.has(p.ags)) continue;
    w = Math.min(w, p.lon); e = Math.max(e, p.lon); s = Math.min(s, p.lat); n = Math.max(n, p.lat); count++;
  }
  if (!count) return null;
  // kleiner Rand: Ereignisse knapp außerhalb des letzten Ortes prüft `inRegion`
  return { id, name: regionName(id), bbox: [w - 0.15, s - 0.1, e + 0.15, n + 0.1], ags };
}

/** Liegt die Koordinate im Gebiet? Maßgeblich ist der nächste Ort des Verzeichnisses, höchstens `maxKm` entfernt. */
export async function inRegion(r: Region, lat: number, lon: number, maxKm = 20): Promise<boolean> {
  const [w, s, e, n] = r.bbox;
  if (!(lat >= s && lat <= n && lon >= w && lon <= e)) return false;
  const k = Math.cos((lat * Math.PI) / 180);
  let best: Spot | null = null, bestD = Infinity;
  for (const p of await germanSpots()) {
    const dx = (p.lon - lon) * k, dy = p.lat - lat;
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; best = p; }
  }
  return !!best && Math.sqrt(bestD) * 111.2 <= maxKm && r.ags.has(best.ags);
}

export interface PlaceArea { name: string; lat: number; lon: number; precision: 'city' | 'region' | 'country'; country: string; bbox: BBox; radiusKm: number }
/** Rechteck um einen Ort aus dem lokalen Ortsverzeichnis („Raum Hamburg“); null, wenn der Name nicht eindeutig gefunden wird. */
export async function placeArea(name: string, radiusKm: number, country?: string): Promise<PlaceArea | null> {
  await loadGazetteer();
  const hit = locate(`in ${name}`, { country: country ?? null }) ?? locate(name, { country: country ?? null });
  if (!hit) return null;
  const dLat = radiusKm / 111.2;
  const dLon = radiusKm / (111.2 * Math.max(0.1, Math.cos((hit.lat * Math.PI) / 180)));
  return { ...hit, radiusKm, bbox: [hit.lon - dLon, hit.lat - dLat, hit.lon + dLon, hit.lat + dLat] };
}
