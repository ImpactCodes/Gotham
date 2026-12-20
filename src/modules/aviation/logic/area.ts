/**
 * Abfragebereich aus dem Kartenausschnitt.
 *
 * adsb.lol liefert je Abruf einen Kreis von höchstens 250 NM (500 NM ergibt HTTP 403, Bericht A). Größere Ausschnitte werden
 * nicht abgefragt: Ein Kreis um die Mitte wäre nur ein Teilbild und würde als Ganzes missverstanden. Der Radius bekommt
 * Reserve, damit kleine Verschiebungen der Karte keinen neuen Abruf (und kein Kontingent) kosten.
 *
 * OpenSky fragt ein Rechteck ab und berechnet Credits nach Fläche (laut OpenSky-Dokumentation, nicht live geprüft):
 * bis 25 Quadratgrad 1, bis 100 2, bis 400 3, darüber 4. Über 400 Quadratgrad gilt der Ausschnitt hier als zu groß.
 */
import type { BBox, Bi } from '@/core/types';
import { bboxCenter, lonSpan, reachNm } from './geo';
import type { AviationProvider, QueryArea } from './types';

export const MAX_RADIUS_NM = 250;
export const MIN_RADIUS_NM = 10;
/**
 * Reserve über den nötigen Radius hinaus. Ein größerer Kreis kostet kein zusätzliches Kontingent, nur Datenmenge; dafür
 * lösen Verschieben und Herauszoomen seltener einen neuen Abruf aus.
 */
export const RADIUS_MARGIN = 1.5;
export const OPENSKY_MAX_DEG2 = 400;

const round = (v: number, step: number) => Math.round(v / step) * step;

export function openskyCredits(areaDeg2: number): number {
  return areaDeg2 <= 25 ? 1 : areaDeg2 <= 100 ? 2 : areaDeg2 <= 400 ? 3 : 4;
}

const tooLargeNote = (neededNm: number): Bi => ({
  de: `Ausschnitt zu groß: Ein Abruf deckt höchstens ${MAX_RADIUS_NM} NM Radius ab, der Ausschnitt braucht ${Number.isFinite(neededNm) ? Math.ceil(neededNm) : 'mehr als 5000'} NM. Bitte hineinzoomen; es wird nichts abgerufen.`,
  en: `View too large: one request covers at most ${MAX_RADIUS_NM} NM radius, this view needs ${Number.isFinite(neededNm) ? Math.ceil(neededNm) : 'more than 5000'} NM. Please zoom in; nothing is requested.`,
});

/** Kreis für adsb.lol: Mitte auf 0,01° gerundet, damit gleiche Ausschnitte dieselbe Adresse (und denselben Cache) treffen. */
export function adsbArea(bbox: BBox): QueryArea {
  const c = bboxCenter(bbox);
  const lat = round(c.lat, 0.01);
  const lon = round(c.lon, 0.01);
  const neededNm = reachNm(lat, lon, bbox);
  const tooLarge = !(neededNm <= MAX_RADIUS_NM);
  const radiusNm = tooLarge ? MAX_RADIUS_NM : Math.min(MAX_RADIUS_NM, Math.max(MIN_RADIUS_NM, Math.ceil((neededNm * RADIUS_MARGIN) / 5) * 5));
  return {
    provider: 'adsblol', lat: +lat.toFixed(2), lon: +lon.toFixed(2), radiusNm, neededNm, bbox: null, areaDeg2: null, cost: 1, tooLarge,
    note: tooLarge ? tooLargeNote(neededNm) : null,
  };
}

/** Rechteck für OpenSky: 10 % Reserve, auf 0,1° nach außen gerundet. Über die Datumsgrenze nicht unterstützt. */
export function openskyArea(bbox: BBox): QueryArea {
  const [w0, s0, e0, n0] = bbox;
  const c = bboxCenter(bbox);
  const crosses = e0 < w0;
  const dx = lonSpan(bbox) * 0.05;
  const dy = (n0 - s0) * 0.05;
  const w = Math.max(-180, Math.floor((w0 - dx) * 10) / 10);
  const e = Math.min(180, Math.ceil((e0 + dx) * 10) / 10);
  const s = Math.max(-90, Math.floor((s0 - dy) * 10) / 10);
  const n = Math.min(90, Math.ceil((n0 + dy) * 10) / 10);
  const areaDeg2 = crosses ? Infinity : (e - w) * (n - s);
  const tooLarge = crosses || !(areaDeg2 <= OPENSKY_MAX_DEG2);
  const neededNm = reachNm(c.lat, c.lon, bbox);
  return {
    provider: 'opensky', lat: c.lat, lon: c.lon, radiusNm: neededNm, neededNm, bbox: [+w.toFixed(1), +s.toFixed(1), +e.toFixed(1), +n.toFixed(1)],
    areaDeg2, cost: openskyCredits(areaDeg2), tooLarge,
    note: !tooLarge ? null : crosses
      ? { de: 'Ausschnitt über die Datumsgrenze: OpenSky fragt nur Rechtecke ohne Sprung ab. Bitte verschieben.', en: 'View crosses the date line: OpenSky only queries rectangles without a wrap. Please pan.' }
      : {
        de: `Ausschnitt zu groß: Über ${OPENSKY_MAX_DEG2} Quadratgrad kostet ein OpenSky-Abruf die höchste Zahl an Credits. Bitte hineinzoomen; es wird nichts abgerufen.`,
        en: `View too large: above ${OPENSKY_MAX_DEG2} square degrees an OpenSky request costs the most credits. Please zoom in; nothing is requested.`,
      },
  };
}

export const areaFor = (provider: AviationProvider, bbox: BBox): QueryArea => (provider === 'opensky' ? openskyArea(bbox) : adsbArea(bbox));

/** Deckt der frühere Abruf den Ausschnitt vollständig ab? Dann braucht eine Kartenbewegung keinen neuen Abruf. */
export function areaCovers(area: QueryArea, bbox: BBox): boolean {
  if (area.tooLarge) return false;
  if (area.provider === 'opensky') {
    const [w, s, e, n] = area.bbox!;
    return bbox[2] >= bbox[0] && bbox[0] >= w && bbox[1] >= s && bbox[2] <= e && bbox[3] <= n;
  }
  return reachNm(area.lat, area.lon, bbox) <= area.radiusNm;
}

/** Schlüssel für gemeinsame Abrufe gleicher Bereiche */
export const areaKey = (a: QueryArea) => (a.provider === 'opensky' ? `opensky:${a.bbox!.join(',')}` : `adsblol:${a.lat},${a.lon},${a.radiusNm}`);
