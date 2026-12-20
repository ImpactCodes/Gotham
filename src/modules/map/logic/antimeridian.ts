/**
 * Flächen und Linien an der Datumsgrenze und an den Polen so aufbereiten, dass sie sich eben zeichnen lassen.
 *
 * Hintergrund: `world-atlas` fügt die an ±180° geschnittenen Flächen von Natural Earth wieder zusammen (für die Darstellung auf
 * der Kugel). Die Ringe von Russland, Fidschi und der Antarktis springen dadurch von +180° auf −180°. Eine Karte in
 * Mercator-Projektion liest diesen Sprung als Kante quer über die ganze Erde und füllt Bänder und Keile als Land. Der Ring
 * der Antarktis läuft außerdem einmal um den Pol und schließt sich eben gar nicht.
 *
 * Ergebnis dieser Funktionen: alle Längen in [−180, 180], kein Sprung über die Datumsgrenze, Flächen an ±180° geteilt
 * (GeoJSON, RFC 7946 Abschnitt 3.1.9), Ringe um einen Pol bis zum Pol geschlossen. Reine Funktionen ohne Karte und ohne DOM.
 */
type Pos = number[];
type Ring = Pos[];

const EPS = 1e-9;
/** Breite, ab der ein Ring nur noch aus dem Pol selbst besteht (world-atlas legt bei 1:50 Mio. einen Kreis bei −89,999° an) */
const POLE_LAT = 89.9;
/** Stützpunkte auf der Polkante alle 90°, damit kein Abschnitt als Sprung über die Datumsgrenze gelesen werden kann */
const POLE_STEP = 90;

/** Längenunterschied auf dem kürzeren Weg, in (−180, 180] */
const shortest = (d: number) => {
  const w = ((((d + 180) % 360) + 360) % 360) - 180;
  return w === -180 ? 180 : w;
};
const samePos = (a: Pos, b: Pos) => Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS;
const planarArea = (ring: Ring) => {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) sum += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return Math.abs(sum) / 2;
};

/** Offene Punktfolge eines Rings ohne doppelte Nachbarn und ohne den wiederholten Schlusspunkt; unbrauchbare Koordinaten entfallen. */
function openRing(ring: Ring): Ring {
  const out: Ring = [];
  for (const p of ring) {
    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    if (!out.length || !samePos(out[out.length - 1], p)) out.push([p[0], p[1]]);
  }
  // Schlusspunkt: gleich dem ersten, auch wenn er um 360° versetzt notiert ist
  while (out.length > 1 && Math.abs(out[0][1] - out[out.length - 1][1]) < EPS && Math.abs(shortest(out[0][0] - out[out.length - 1][0])) < EPS) out.pop();
  return out;
}

interface Unwrapped {
  /** offene Punktfolge mit fortlaufenden Längen (dürfen über ±180° hinausgehen) */
  pts: Ring;
  /** Umlauf in Grad: 0 bei einem gewöhnlichen Ring, ±360 bei einem Ring um einen Pol */
  turn: number;
}

/** Wickelt die Längen fortlaufend ab: Nachbarn liegen danach nie mehr als 180° auseinander. */
export function unwrapRing(ring: Ring): Unwrapped {
  const src = openRing(ring);
  if (src.length < 3) return { pts: [], turn: 0 };
  const pts: Ring = [[src[0][0], src[0][1]]];
  for (let i = 1; i < src.length; i++) {
    const x = pts[pts.length - 1][0] + shortest(src[i][0] - src[i - 1][0]);
    // Punkte beiderseits der Datumsgrenze können nach dem Abwickeln zusammenfallen
    if (Math.abs(x - pts[pts.length - 1][0]) < EPS && Math.abs(src[i][1] - pts[pts.length - 1][1]) < EPS) continue;
    pts.push([x, src[i][1]]);
  }
  const closing = pts[pts.length - 1][0] + shortest(src[0][0] - src[src.length - 1][0]);
  const turn = Math.round((closing - pts[0][0]) / 360) * 360;
  if (!turn) while (pts.length > 1 && samePos(pts[0], pts[pts.length - 1])) pts.pop();
  return { pts, turn };
}

/**
 * Ring um einen Pol eben schließen: an der Datumsgrenze beginnen, einmal um die Erde, dann am Rand hinunter zum Pol und zurück.
 * `raw` ist die offene Punktfolge mit den Längen der Quelle.
 */
function closeOverPole(raw: Ring): Ring {
  const n = raw.length;
  // größter Sprung = Übergang über die Datumsgrenze; der Ring beginnt danach
  let at = 0, widest = -1;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(raw[(i + 1) % n][0] - raw[i][0]);
    if (d > widest) { widest = d; at = (i + 1) % n; }
  }
  const seq: Ring = [];
  for (let i = 0; i < n; i++) {
    const p = raw[(at + i) % n];
    seq.push(i ? [seq[i - 1][0] + shortest(p[0] - raw[(at + i - 1) % n][0]), p[1]] : [p[0], p[1]]);
  }
  const first = seq[0], last = seq[n - 1];
  const east = last[0] > first[0];              // Laufrichtung nach Osten
  const end = east ? 180 : -180;
  // Breite des Übergangs: zwischen dem letzten Punkt und dem um 360° versetzten ersten
  const next = first[0] + (east ? 360 : -360);
  const t = Math.abs(next - last[0]) < EPS ? 0 : (end - last[0]) / (next - last[0]);
  const lat = last[1] + (first[1] - last[1]) * Math.min(1, Math.max(0, t));
  const pole = seq.reduce((s, p) => s + p[1], 0) < 0 ? -90 : 90;
  const out: Ring = [[-end, lat], ...seq, [end, lat]];
  for (let x = end; east ? x >= -end : x <= -end; x += east ? -POLE_STEP : POLE_STEP) out.push([x, pole]);
  return out;
}

/** Schneidet einen offenen Ring an der Senkrechten x = c ab (Sutherland-Hodgman); `keepLeft`: Punkte mit x ≤ c bleiben. */
function clipRing(ring: Ring, c: number, keepLeft: boolean): Ring {
  const inside = (p: Pos) => (keepLeft ? p[0] <= c : p[0] >= c);
  const out: Ring = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const ia = inside(a), ib = inside(b);
    if (ia) out.push(a);
    if (ia !== ib) out.push([c, a[1] + ((b[1] - a[1]) * (c - a[0])) / (b[0] - a[0])]);
  }
  return out;
}

/** Offene Punktfolge wieder schließen; null, wenn nichts Flächiges übrig ist. */
function closeRing(open: Ring, shift: number): Ring | null {
  const out: Ring = [];
  for (const p of open) {
    const q: Pos = [Math.min(180, Math.max(-180, p[0] + shift)), Math.min(90, Math.max(-90, p[1]))];
    if (!out.length || !samePos(out[out.length - 1], q)) out.push(q);
  }
  while (out.length > 1 && samePos(out[0], out[out.length - 1])) out.pop();
  if (out.length < 3 || planarArea(out) < 1e-12) return null;
  out.push([out[0][0], out[0][1]]);
  return out;
}

/** Teilt ein Polygon mit fortlaufenden Längen in Streifen von 360° Breite und schiebt jeden Streifen nach [−180, 180]. */
function splitUnwrapped(outer: Ring, holes: Ring[]): Ring[][] {
  let min = Infinity, max = -Infinity;
  for (const p of outer) { if (p[0] < min) min = p[0]; if (p[0] > max) max = p[0]; }
  // Welten (Streifen von 360°), die die Fläche berührt; ein Rand genau auf ±180° zählt zur Fläche selbst
  const from = Math.floor((min + 180 + EPS) / 360);
  const to = Math.max(from, Math.ceil((max + 180 - EPS) / 360) - 1);
  // Löcher liegen in derselben Welt wie ihre Außenfläche
  const placed = holes.map((h) => {
    let lo = Infinity, hi = -Infinity;
    for (const p of h) { if (p[0] < lo) lo = p[0]; if (p[0] > hi) hi = p[0]; }
    const k = Math.round(((min + max) / 2 - (lo + hi) / 2) / 360) * 360;
    return k ? h.map((p) => [p[0] + k, p[1]]) : h;
  });
  const out: Ring[][] = [];
  for (let world = from; world <= to; world++) {
    const west = world * 360 - 180, east = west + 360;
    const cut = (r: Ring) => {
      let part = r;
      if (from !== to) { part = clipRing(part, west, false); if (part.length) part = clipRing(part, east, true); }
      return closeRing(part, -world * 360);
    };
    const ring = cut(outer);
    if (!ring) continue;
    out.push([ring, ...placed.flatMap((h) => { const r = cut(h); return r ? [r] : []; })]);
  }
  return out;
}

/**
 * Ein Polygon (Außenring und Löcher, Längen wie in der Quelle) in eben zeichenbare Polygone umwandeln.
 * Gewöhnliche Flächen bleiben, wie sie sind. Flächen über die Datumsgrenze werden dort geteilt, Flächen um einen Pol bis zum Pol geschlossen.
 */
export function splitPolygon(rings: Ring[]): Ring[][] {
  const plain: Unwrapped[] = [];
  const caps: Ring[] = [];
  let outerIsPlain = false;
  rings.forEach((ring, i) => {
    const u = unwrapRing(ring);
    if (u.pts.length < 3) return;
    if (!u.turn) { plain.push(u); if (i === 0) outerIsPlain = true; return; }
    // Ein Ring, der nur aus dem Pol besteht, begrenzt nichts
    if (u.pts.every((p) => Math.abs(p[1]) >= POLE_LAT)) return;
    caps.push(closeOverPole(openRing(ring)));
  });
  if (!caps.length) return plain.length && outerIsPlain ? splitUnwrapped(plain[0].pts, plain.slice(1).map((u) => u.pts)) : [];
  // Fläche um einen Pol: Der Ring, der am weitesten vom Pol entfernt verläuft, ist die Außengrenze
  const reach = (r: Ring) => r.reduce((m, p) => Math.min(m, Math.abs(p[1])), 90);
  caps.sort((a, b) => reach(a) - reach(b));
  const own = outerIsPlain ? splitUnwrapped(plain[0].pts, []) : [];
  const holes = [...caps.slice(1), ...plain.slice(outerIsPlain ? 1 : 0).map((u) => u.pts)];
  return [...splitUnwrapped(caps[0], holes), ...own];
}

/** Geometrie einer Fläche normalisieren. Unverändertes wird nicht kopiert. */
export function normalizeArea<G extends GeoJSON.Polygon | GeoJSON.MultiPolygon>(geometry: G): GeoJSON.Polygon | GeoJSON.MultiPolygon {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const needs = (ring: Ring) => {
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      if (!(p[0] >= -180 && p[0] <= 180) || (i && Math.abs(p[0] - ring[i - 1][0]) > 180)) return true;
    }
    return false;
  };
  if (!polygons.some((p) => p.some(needs))) return geometry;
  const out = polygons.flatMap((p) => (p.some(needs) ? splitPolygon(p) : [p]));
  return out.length === 1 ? { type: 'Polygon', coordinates: out[0] } : { type: 'MultiPolygon', coordinates: out };
}

/**
 * Linien an der Datumsgrenze trennen. Abschnitte, die auf der Datumsgrenze oder um den Pol laufen, entfallen: Das sind
 * Schnittkanten der Daten und keine Küsten.
 */
export function splitLines(lines: Ring[]): Ring[] {
  const out: Ring[] = [];
  const onSeam = (a: Pos, b: Pos) =>
    (Math.abs(a[0]) >= 180 - EPS && Math.abs(b[0]) >= 180 - EPS && Math.abs(Math.abs(a[0]) - Math.abs(b[0])) < EPS && a[0] * b[0] > 0) ||
    (Math.abs(a[1]) >= POLE_LAT && Math.abs(b[1]) >= POLE_LAT);
  for (const line of lines) {
    let part: Ring = [];
    const flush = () => { if (part.length > 1) out.push(part); part = []; };
    const add = (p: Pos) => { if (!part.length || !samePos(part[part.length - 1], p)) part.push(p); };
    let prev: Pos | null = null;
    for (const raw of line) {
      if (!Array.isArray(raw) || !Number.isFinite(raw[0]) || !Number.isFinite(raw[1])) continue;
      const p: Pos = [raw[0], raw[1]];
      if (!prev) { add(p); prev = p; continue; }
      const d = p[0] - prev[0];
      if (Math.abs(d) > 180) {
        // Übergang über die Datumsgrenze: bis an den Rand, auf der anderen Seite weiter
        const edge = d < 0 ? 180 : -180;
        const next = p[0] + (d < 0 ? 360 : -360);
        const t = Math.abs(next - prev[0]) < EPS ? 0 : (edge - prev[0]) / (next - prev[0]);
        const lat = prev[1] + (p[1] - prev[1]) * Math.min(1, Math.max(0, t));
        if (!onSeam(prev, [edge, lat])) add([edge, lat]);
        flush();
        if (!onSeam([-edge, lat], p)) add([-edge, lat]);
        add(p);
      } else if (onSeam(prev, p)) {
        flush();
        add(p);
      } else add(p);
      prev = p;
    }
    flush();
  }
  return out;
}
