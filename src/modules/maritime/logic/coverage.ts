/**
 * Abdeckung nativer AIS-Daten und die priorisierten Regionen aus Anforderung 15.
 *
 * Frei und geprüft gibt es Live-AIS nur von Digitraffic (Fintraffic) für finnische Gewässer (Bericht A). Für deutsche und
 * dänische Gewässer gibt es keine freie Quelle; dort zeigt die Karte von VesselFinder die Live-Schiffe, seit SEA2 in einem
 * eigenen Fenster (`vesselfinder.ts`), die Einbettung bleibt wählbar. `coverageFor` sagt je Kartenausschnitt, ob native Daten
 * überhaupt möglich sind, damit eine leere See nie als „keine Schiffe" erscheint.
 */
import type { BBox, Bi } from '@/core/types';
import type { Coverage, CoverageArea, EmbedRegion, EmbedRegionId, MaritimeProvider } from './types';

export const DIGITRAFFIC_AREA: CoverageArea = {
  id: 'fi-waters', provider: 'digitraffic', bbox: [17.0, 57.5, 32.8, 66.0],
  name: {
    de: 'Finnische Gewässer: Finnischer und Bottnischer Meerbusen, Schärenmeer, Ålandsee, nördliche Ostsee',
    en: 'Finnish waters: Gulf of Finland, Gulf of Bothnia, Archipelago Sea, Sea of Åland, northern Baltic',
  },
  basis: {
    de: 'Hüllrechteck aller Positionen vom 17.12.2026 (57,5–65,8° N, 17,1–32,7° O, Bericht A). Nahe der finnischen Küste dicht, am Rand lückenhaft.',
    en: 'Bounding box of all positions on 17 Dec 2026 (57.5–65.8° N, 17.1–32.7° E, report A). Dense near the Finnish coast, patchy at the edges.',
  },
};

export const COVERAGE_AREAS: Record<MaritimeProvider, CoverageArea> = { digitraffic: DIGITRAFFIC_AREA };

/** Die zehn priorisierten Regionen (Anforderung 15): Mittelpunkt und Zoom für die Einbettung, Rechteck für die Zuordnung */
export const EMBED_REGIONS: readonly EmbedRegion[] = [
  { id: 'flensburg-fjord', de: 'Flensburger Förde', en: 'Flensburg Fjord', lat: 54.83, lon: 9.65, zoom: 11, bbox: [9.38, 54.74, 9.98, 54.93] },
  { id: 'kiel-fjord', de: 'Kieler Förde', en: 'Kiel Fjord', lat: 54.41, lon: 10.2, zoom: 11, bbox: [10.1, 54.3, 10.32, 54.52] },
  { id: 'kiel-canal', de: 'Nord-Ostsee-Kanal', en: 'Kiel Canal', lat: 54.13, lon: 9.64, zoom: 9, bbox: [9.1, 53.86, 10.18, 54.4] },
  { id: 'hamburg-port', de: 'Hamburger Hafen', en: 'Port of Hamburg', lat: 53.53, lon: 9.93, zoom: 12, bbox: [9.8, 53.48, 10.05, 53.57] },
  { id: 'luebeck-bay', de: 'Lübecker Bucht', en: 'Bay of Lübeck', lat: 54.05, lon: 10.9, zoom: 10, bbox: [10.7, 53.9, 11.25, 54.25] },
  { id: 'rostock', de: 'Rostock', en: 'Rostock', lat: 54.15, lon: 12.1, zoom: 11, bbox: [11.95, 54.05, 12.25, 54.25] },
  { id: 'bremerhaven', de: 'Bremerhaven', en: 'Bremerhaven', lat: 53.56, lon: 8.56, zoom: 11, bbox: [8.45, 53.47, 8.65, 53.65] },
  { id: 'german-baltic', de: 'Deutsche Ostsee', en: 'German Baltic Sea', lat: 54.45, lon: 11.85, zoom: 7, bbox: [9.4, 53.8, 14.3, 55.1] },
  { id: 'german-north-sea', de: 'Deutsche Nordsee', en: 'German North Sea', lat: 54.2, lon: 7.6, zoom: 7, bbox: [6.0, 53.2, 9.0, 55.2] },
  { id: 'danish-waters', de: 'Dänische Gewässer', en: 'Danish waters', lat: 56.0, lon: 11.0, zoom: 6, bbox: [7.5, 54.4, 15.3, 58.0] },
];

export const regionById = (id: string | null | undefined): EmbedRegion | null => EMBED_REGIONS.find((r) => r.id === id) ?? null;
export const isRegionId = (id: unknown): id is EmbedRegionId => EMBED_REGIONS.some((r) => r.id === id);

/* ── Geometrie ────────────────────────────────────────────────────────── */
/** Ausschnitt über die Datumsgrenze in zwei Rechtecke zerlegen */
function parts([w, s, e, n]: BBox): BBox[] {
  if (e - w >= 360) return [[-180, s, 180, n]];
  return e >= w ? [[w, s, e, n]] : [[w, s, 180, n], [-180, s, e, n]];
}
/** Fläche in „Grad² an der mittleren Breite", genug für Anteile */
const area = ([w, s, e, n]: BBox) => Math.max(0, e - w) * Math.max(0, n - s) * Math.cos((((s + n) / 2) * Math.PI) / 180);
function overlap(a: BBox, b: BBox): number {
  let sum = 0;
  for (const p of parts(a)) {
    const box: BBox = [Math.max(p[0], b[0]), Math.max(p[1], b[1]), Math.min(p[2], b[2]), Math.min(p[3], b[3])];
    if (box[2] > box[0] && box[3] > box[1]) sum += area(box);
  }
  return sum;
}
const viewArea = (b: BBox) => parts(b).reduce((s, p) => s + area(p), 0);

export function bboxCenter([w, s, e, n]: BBox): { lat: number; lon: number } {
  const span = e >= w ? e - w : e - w + 360;
  const lon = ((((w + Math.min(360, span) / 2) + 180) % 360) + 360) % 360 - 180;
  return { lat: (s + n) / 2, lon };
}
export const inBox = ([w, s, e, n]: BBox, lat: number, lon: number) => lat >= s && lat <= n && lon >= w && lon <= e;

/* ── Regionen ─────────────────────────────────────────────────────────── */
/**
 * Region für die Einbettung zum Ausschnitt: Liegt die Mitte in Regionen, die passendste nach Größe; sonst die Region mit
 * der größten Überdeckung; sonst null (dann zeigt die Einbettung die Kartenmitte).
 */
export function embedRegionFor(bbox: BBox): EmbedRegion | null {
  const c = bboxCenter(bbox);
  const size = Math.max(viewArea(bbox), 1e-6);
  const around = EMBED_REGIONS.filter((r) => inBox(r.bbox, c.lat, c.lon));
  if (around.length) return [...around].sort((a, b) => Math.abs(Math.log(area(a.bbox) / size)) - Math.abs(Math.log(area(b.bbox) / size)))[0];
  let best: EmbedRegion | null = null;
  let most = 0;
  for (const r of EMBED_REGIONS) {
    const o = overlap(bbox, r.bbox);
    if (o > most) { most = o; best = r; }
  }
  return best;
}

/* ── Abdeckung ────────────────────────────────────────────────────────── */
const name = (r: EmbedRegion | null): Bi => (r ? { de: `„${r.de}"`, en: `"${r.en}"` } : { de: 'die Kartenmitte', en: 'the map centre' });

/** Abdeckung nativer Daten im Ausschnitt und die empfohlene Betriebsart */
export function coverageFor(bbox: BBox, provider: MaritimeProvider = 'digitraffic'): Coverage {
  const a = COVERAGE_AREAS[provider];
  const share = Math.min(1, overlap(bbox, a.bbox) / Math.max(viewArea(bbox), 1e-9));
  const native = share >= 0.999 ? 'full' : share > 0 ? 'partial' : 'none';
  const region = embedRegionFor(bbox);
  const where = name(region);
  const note: Bi | null = native === 'full' ? null : native === 'partial'
    ? {
      de: `Native AIS-Daten gibt es nur für einen Teil des Ausschnitts (${a.name.de}). Außerhalb davon bedeutet eine leere See nicht „keine Schiffe"; dafür die Live-Karte von VesselFinder im eigenen Fenster öffnen.`,
      en: `Native AIS data covers only part of this view (${a.name.en}). Outside of it an empty sea does not mean "no ships"; open the VesselFinder live map in its own window there.`,
    }
    : {
      de: `Keine nativen AIS-Daten für diesen Ausschnitt: Die freie Quelle Digitraffic deckt nur finnische Gewässer ab. Live-Schiffe dieser Region zeigt die Karte von VesselFinder im eigenen Fenster (Vorschlag: ${where.de}).`,
      en: `No native AIS data for this view: the free source Digitraffic only covers Finnish waters. Live ships of this region are shown by the VesselFinder map in its own window (suggested: ${where.en}).`,
    };
  return { provider, native, share, area: a, recommended: native === 'none' ? 'embed' : 'native', embedRegion: region, note };
}
