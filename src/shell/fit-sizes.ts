/**
 * Mindestgrößen für Bereiche einer Teilung (`Split`). `Split` beachtet `min` nur beim Ziehen; ein neu eingeblendetes Panel bekam
 * deshalb den Durchschnitt der gespeicherten Anteile und konnte kleiner als sein `PanelDef.minHeight` werden (U13: 71 px statt 170).
 * Hier werden die angezeigten Anteile so angehoben, dass jeder Bereich seine Mindestgröße erreicht, soweit die Fläche reicht.
 * Gespeichert wird nichts: Die gespeicherten Anteile ändert weiterhin nur der Nutzer am Griff.
 */
import { useLayoutEffect, useMemo, useState, type RefObject } from 'react';

export interface FitItem { id: string; min?: number; share?: number }

/**
 * Anteile (Summe 1), bei denen jeder Eintrag mindestens `min × scale` Pixel von `totalPx` bekommt; null, wenn die Anteile schon passen.
 * Reicht die Fläche nicht für alle Mindestgrößen, gelten Anteile im Verhältnis der Mindestgrößen.
 * `weights`: gespeicherte Anteile oder freie Gewichte; fehlt ein Eintrag, zählt sein `share` (sonst 1).
 */
export function fitToMin(items: FitItem[], weights: Record<string, number> | undefined, totalPx: number, scale = 1, gapPx = 0): Record<string, number> | null {
  if (!items.length || !(totalPx > 0)) return null;
  const avail = totalPx - gapPx * Math.max(0, items.length - 1);
  const raw = items.map((i) => Math.max(0, weights?.[i.id] ?? i.share ?? 1));
  const sum = raw.reduce((a, b) => a + b, 0) || 1;
  const share = raw.map((w) => w / sum);
  const mins = items.map((i) => Math.max(0, (i.min ?? 0) * scale));
  // Halber Pixel Spielraum gegen Rundung
  if (share.every((s, n) => s * avail >= mins[n] - 0.5)) return null;
  const record = (px: number[]) => Object.fromEntries(items.map((i, n) => [i.id, px[n] / avail]));
  const minSum = mins.reduce((a, b) => a + b, 0);
  if (minSum >= avail) return record(mins.map((m) => (minSum ? (m / minSum) * avail : avail / items.length)));

  // Einträge unter ihrer Mindestgröße fest auf diese setzen, den Rest nach Gewicht verteilen; wiederholen, bis nichts mehr unterschreitet
  const fixed = new Set<number>();
  let px = share.map((s) => s * avail);
  for (let round = 0; round < items.length; round++) {
    let changed = false;
    for (let n = 0; n < items.length; n++) if (!fixed.has(n) && px[n] < mins[n] - 0.5) { fixed.add(n); changed = true; }
    if (!changed) break;
    const rest = avail - [...fixed].reduce((a, n) => a + mins[n], 0);
    const freeWeight = raw.reduce((a, w, n) => (fixed.has(n) ? a : a + w), 0);
    const free = items.length - fixed.size;
    px = raw.map((w, n) => (fixed.has(n) ? mins[n] : freeWeight > 0 ? (w / freeWeight) * rest : rest / Math.max(1, free)));
  }
  return record(px);
}

const scaleOf = () => (typeof document === 'undefined' ? 1 : parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--scale')) || 1);
/** Breite eines Griffs: `--splitter` ist calc(5 × --u) (tokens.css) */
const SPLITTER_U = 5;

/** Höhe (`column`) oder Breite (`row`) des Elements in Pixeln, bei jeder Größenänderung neu */
export function useExtent(ref: RefObject<HTMLElement | null>, direction: 'row' | 'column'): number {
  const [size, setSize] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize(direction === 'row' ? el.clientWidth : el.clientHeight);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, direction]);
  return size;
}

/** Anzuzeigende Anteile: gespeicherte, bei Bedarf auf die Mindestgrößen angehoben */
export function useFittedSizes(items: FitItem[], stored: Record<string, number> | undefined, extentPx: number): Record<string, number> | undefined {
  const key = items.map((i) => `${i.id}:${i.min ?? 0}:${i.share ?? 1}`).join('|');
  return useMemo(
    () => { const scale = scaleOf(); return fitToMin(items, stored, extentPx, scale, SPLITTER_U * scale) ?? stored; },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, stored, extentPx],
  );
}
