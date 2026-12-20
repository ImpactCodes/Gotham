import { MAX_RESOLUTION, MIN_RESOLUTION } from './decode';

const WINDOW_MS = 5_000;

/** Tatsächlich abgeschlossene Analysen je Sekunde, gemessen über die letzten fünf Sekunden. */
export function createFpsMeter() {
  let done: number[] = [];
  return {
    add(now: number) { done.push(now); },
    /** 0, solange weniger als zwei Analysen im Zeitfenster liegen. */
    read(now: number): number {
      done = done.filter((t) => now - t <= WINDOW_MS);
      if (done.length < 2) return 0;
      // Bleibt die nächste Analyse aus, sinkt der Wert, statt auf dem alten Stand zu stehen.
      const mean = (done[done.length - 1] - done[0]) / (done.length - 1);
      return 1000 / Math.max(mean, now - done[done.length - 1]);
    },
    reset() { done = []; },
  };
}

const STEP = 96;

/** Nächste Auflösung: kleiner, wenn eine Analyse länger dauert als der Takt; größer, wenn danach noch Luft bleibt. */
export function nextResolution(current: number, max: number, durationMs: number, intervalMs: number): number {
  const top = Math.min(max, MAX_RESOLUTION);
  if (current > top) return top;
  if (durationMs > intervalMs) return Math.min(top, Math.max(MIN_RESOLUTION, current - STEP));
  const up = Math.min(top, current + STEP);
  return durationMs * (up / current) ** 2 < intervalMs * 0.7 ? up : current;
}
