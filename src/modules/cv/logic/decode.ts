import { classOfCoco, type Box, type Detection } from './classes';

const STRIDES = [8, 16, 32];
const STEP = 32;
const VALUES = 85; // cx, cy, w, h, Objektwert, 80 Klassen
const SAME_CLASS_IOU = 0.45;
/** Fast deckungsgleiche Rechtecke sind dasselbe Objekt, auch wenn das Modell zwischen PKW und LKW schwankt. */
const ANY_CLASS_IOU = 0.8;
/** Darunter liefert das Modell Tausende Zufallsboxen. */
const MIN_CONFIDENCE = 0.05;

export const MIN_RESOLUTION = 256;
export const MAX_RESOLUTION = 1280;

export interface InputPlan { width: number; height: number; contentWidth: number; contentHeight: number }

/** Eingabegröße mit langer Seite = Auflösung. Seitenverhältnis bleibt, aufgefüllt wird nur bis zum nächsten Vielfachen von 32. */
export function planInput(srcWidth: number, srcHeight: number, resolution: number): InputPlan {
  const wanted = Number.isFinite(resolution) ? resolution : 640;
  const size = Math.round(Math.min(MAX_RESOLUTION, Math.max(MIN_RESOLUTION, wanted)) / STEP) * STEP;
  const scale = size / Math.max(srcWidth, srcHeight);
  const contentWidth = Math.max(1, Math.round(srcWidth * scale));
  const contentHeight = Math.max(1, Math.round(srcHeight * scale));
  const pad = (v: number) => Math.max(2, Math.ceil(v / STEP)) * STEP;
  return { width: pad(contentWidth), height: pad(contentHeight), contentWidth, contentHeight };
}

/** RGBA → Modelleingabe von YOLOX: Ebenen in der Reihenfolge B, G, R mit Werten 0–255. */
export function toInput(rgba: Uint8ClampedArray, pixels: number): Float32Array {
  const out = new Float32Array(3 * pixels);
  for (let i = 0, p = 0; i < pixels; i++, p += 4) {
    out[i] = rgba[p + 2];
    out[pixels + i] = rgba[p + 1];
    out[2 * pixels + i] = rgba[p];
  }
  return out;
}

export function iou(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Rohausgabe → Erkennungen. `classes` leer oder weggelassen = alle zehn Klassen (wie die Einstellung `cv.classes`).
 * Die Klassenauswahl wirkt erst nach der Dublettenprüfung, damit ein Filter das Ergebnis nicht umdeutet.
 */
export function decode(
  output: Float32Array, plan: InputPlan, opts: { confidence: number; classes?: readonly string[] },
): Detection[] {
  const threshold = Math.max(MIN_CONFIDENCE, opts.confidence);
  const found: Detection[] = [];
  let at = 0;
  for (const stride of STRIDES) {
    const cols = plan.width / stride, rows = plan.height / stride;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++, at += VALUES) {
        const objectness = output[at + 4];
        if (!(objectness >= threshold)) continue; // verwirft auch NaN
        let best = 0;
        for (let c = 1; c < VALUES - 5; c++) if (output[at + 5 + c] > output[at + 5 + best]) best = c;
        const confidence = objectness * output[at + 5 + best];
        const cls = classOfCoco(best);
        if (!cls || !(confidence >= threshold)) continue;
        const cx = (output[at] + col) * stride, cy = (output[at + 1] + row) * stride;
        const w = Math.exp(output[at + 2]) * stride, h = Math.exp(output[at + 3]) * stride;
        const x0 = clamp01((cx - w / 2) / plan.contentWidth), x1 = clamp01((cx + w / 2) / plan.contentWidth);
        const y0 = clamp01((cy - h / 2) / plan.contentHeight), y1 = clamp01((cy + h / 2) / plan.contentHeight);
        if (x1 > x0 && y1 > y0) found.push({ cls, confidence, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } });
      }
    }
  }
  if (at !== output.length) throw new Error(`Modellausgabe hat ${output.length} statt ${at} Werte`);

  found.sort((a, b) => b.confidence - a.confidence);
  const kept: Detection[] = [];
  for (const d of found) {
    if (!kept.some((k) => iou(k.box, d.box) > (k.cls === d.cls ? SAME_CLASS_IOU : ANY_CLASS_IOU))) kept.push(d);
  }
  const wanted = opts.classes?.length ? new Set<string>(opts.classes) : null;
  return wanted ? kept.filter((d) => wanted.has(d.cls)) : kept;
}
