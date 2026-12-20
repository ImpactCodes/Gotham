/**
 * Bewegungsspuren der Objekterkennung, nur zur Anzeige: Rahmen derselben Klasse werden von Bild zu Bild über die Überdeckung
 * (IoU) bzw. den Abstand der Mitten einander zugeordnet, die Mitten ergeben die Spur. Das ist eine vereinfachte Zuordnung, keine
 * Wiedererkennung: keine Kennungen, nichts wird gespeichert, nichts geht über Kameras hinweg, nach wenigen Sekunden ist alles weg.
 * Spuren gibt es nur bei Livebildern (Fensterpixel eines Players, Video); Standbilder kommen dafür zu selten.
 */
import { useMemo, useRef } from 'react';
import { CLASS_COLOR } from './analysis';
import { contentRect, type Box, type CvClass, type Detection, type Size, type View } from './logic';

export interface TrackPoint { x: number; y: number; t: number }
export interface Track {
  /** nur innerhalb dieser Anzeige eindeutig, für React */
  id: number;
  cls: CvClass;
  /** Mitten der zugeordneten Rahmen, relativ (0–1) zum Quellbild, älteste zuerst */
  points: TrackPoint[];
  box: Box;
  /** Bilder in Folge ohne passenden Rahmen; 0 = im neuesten Bild gefunden */
  missed: number;
}

export interface TrackOptions {
  /** Längere Pause zwischen zwei Bildern: alle Spuren beginnen neu */
  maxGapMs: number;
  /** Mindestüberdeckung (IoU), ab der zwei Rahmen als dasselbe Objekt gelten */
  minIou: number;
  /** Ohne Überdeckung: höchster Abstand der Mitten in Vielfachen der größeren Rahmenkante */
  maxJump: number;
  /** So viele Bilder darf ein Objekt fehlen, bevor seine Spur endet */
  maxMissed: number;
  /** Punkte, die älter sind, fallen weg */
  keepMs: number;
  maxPoints: number;
}

export const TRACK_OPTIONS: TrackOptions = { maxGapMs: 2500, minIou: 0.1, maxJump: 0.75, maxMissed: 2, keepMs: 8000, maxPoints: 48 };

/** PKW, LKW und Bus verwechselt das Modell untereinander; sie zählen für die Zuordnung als eine Familie. */
const FAMILY: Partial<Record<CvClass, string>> = { car: 'vehicle', truck: 'vehicle', bus: 'vehicle' };
const sameFamily = (a: CvClass, b: CvClass) => a === b || (!!FAMILY[a] && FAMILY[a] === FAMILY[b]);

export function iou(a: Box, b: Box): number {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

const centre = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** Ähnlichkeit 0–1 für die Zuordnung; 0 = passt nicht. Überdeckung zählt mehr als Nähe. */
function score(track: Track, d: Detection, o: TrackOptions): number {
  if (!sameFamily(track.cls, d.cls)) return 0;
  const overlap = iou(track.box, d.box);
  if (overlap >= o.minIou) return 1 + overlap;
  const a = centre(track.box), b = centre(d.box);
  const reach = o.maxJump * Math.max(track.box.w, track.box.h, d.box.w, d.box.h);
  const dist = Math.hypot(a.x - b.x, a.y - b.y);
  return reach > 0 && dist <= reach ? 1 - dist / reach : 0;
}

/**
 * Nächster Stand der Spuren nach einem neuen Bild zum Zeitpunkt `t` (ms). Gierige Zuordnung nach Ähnlichkeit; was übrig bleibt,
 * beginnt eine neue Spur. Gibt neue Objekte zurück, die alten bleiben unverändert.
 */
export function stepTracks(previous: readonly Track[], detections: readonly Detection[], t: number, lastT: number | null, nextId: () => number, o: TrackOptions = TRACK_OPTIONS): Track[] {
  const fresh = (d: Detection): Track => ({ id: nextId(), cls: d.cls, points: [{ ...centre(d.box), t }], box: d.box, missed: 0 });
  if (lastT === null || t - lastT > o.maxGapMs || t < lastT) return detections.map(fresh);

  const pairs: { i: number; j: number; s: number }[] = [];
  previous.forEach((tr, i) => detections.forEach((d, j) => {
    const s = score(tr, d, o);
    if (s > 0) pairs.push({ i, j, s });
  }));
  pairs.sort((a, b) => b.s - a.s);
  const takenTrack = new Set<number>(), takenDet = new Set<number>();
  const next: Track[] = [];
  for (const p of pairs) {
    if (takenTrack.has(p.i) || takenDet.has(p.j)) continue;
    takenTrack.add(p.i);
    takenDet.add(p.j);
    const tr = previous[p.i], d = detections[p.j];
    const points = [...tr.points, { ...centre(d.box), t }].filter((q) => t - q.t <= o.keepMs).slice(-o.maxPoints);
    next.push({ id: tr.id, cls: d.cls, points, box: d.box, missed: 0 });
  }
  previous.forEach((tr, i) => {
    if (takenTrack.has(i) || tr.missed + 1 > o.maxMissed) return;
    const points = tr.points.filter((q) => t - q.t <= o.keepMs);
    if (points.length) next.push({ ...tr, points, missed: tr.missed + 1 });
  });
  detections.forEach((d, j) => { if (!takenDet.has(j)) next.push(fresh(d)); });
  return next;
}

/**
 * Spuren zu den Ergebnissen einer Analyse. `at`: Zeitpunkt des Ergebnisses. Ohne `live` (Standbild, Vorschaubild) oder ausgeschaltet
 * gibt es keine; nach dem Wiedereinschalten beginnen sie neu.
 */
export function useTracks(detections: readonly Detection[] | null, at: number | null, live: boolean): Track[] {
  const state = useRef<{ tracks: Track[]; at: number | null; seen: readonly Detection[] | null; id: number }>({ tracks: [], at: null, seen: null, id: 0 });
  return useMemo(() => {
    const s = state.current;
    if (!live || !detections || at === null) {
      s.tracks = [];
      s.at = null;
      s.seen = null;
      return s.tracks;
    }
    // Dasselbe Ergebnis nicht zweimal zählen (StrictMode, neues Zeichnen ohne neues Bild)
    if (s.seen === detections) return s.tracks;
    s.tracks = stepTracks(s.tracks, detections, at, s.at, () => ++s.id);
    s.at = at;
    s.seen = detections;
    return s.tracks;
  }, [detections, at, live]);
}

/** Zeichnet die Spuren in die Überlagerung. `view`/`dx`/`dy`: dieselbe Lage wie für die Rahmen. */
export function TrackTrails({ tracks, source, view, dx, dy }: { tracks: readonly Track[]; source: Size; view: View; dx: number; dy: number }) {
  const r = contentRect(source, view);
  const shown = tracks.filter((tr) => tr.missed === 0 && tr.points.length >= 2);
  if (!shown.length || r.w <= 0 || r.h <= 0) return null;
  const px = (q: TrackPoint) => `${Math.round((dx + r.x + q.x * r.w) * 10) / 10},${Math.round((dy + r.y + q.y * r.h) * 10) / 10}`;
  return (
    <svg className="cv-trails" aria-hidden data-cv="trails">
      {shown.map((tr) => (
        <polyline key={tr.id} points={tr.points.map(px).join(' ')} style={{ '--c': CLASS_COLOR[tr.cls] } as React.CSSProperties} data-cv-trail={tr.cls} />
      ))}
    </svg>
  );
}
