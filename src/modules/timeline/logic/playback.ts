import { create } from 'zustand';
import { PRESET_MS, timeWindow, useMap } from '@/core/store';
import type { TimeRange } from './build';

type TimeState = Pick<ReturnType<typeof useMap.getState>, 'preset' | 'customFrom' | 'customTo' | 'playhead'>;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Historische Zeit je Sekunde Wiedergabe */
export const SPEEDS = [MIN, 10 * MIN, HOUR, 6 * HOUR, DAY] as const;
export type Speed = (typeof SPEEDS)[number];

/**
 * Feste Zeitachse der Leiste. Sie wandert bei der Wiedergabe nicht mit, rückt aber nach,
 * wenn ein Zeitpunkt außerhalb gewählt wurde. `earliest` begrenzt „Alle" auf vorhandene Daten.
 */
export function axisRange(s: TimeState, now: number, earliest: number | null): TimeRange {
  if (s.preset === 'custom') return { from: s.customFrom, to: Math.max(s.customTo, s.customFrom + 1) };
  if (s.preset === 'all') return { from: Math.min(earliest ?? now - DAY, now - 1), to: now };
  const span = PRESET_MS[s.preset];
  if (s.playhead != null && s.playhead < now - span) return { from: s.playhead - span / 2, to: s.playhead + span / 2 };
  return { from: now - span, to: now };
}

/**
 * Ein Wiedergabeschritt. `live` = Gegenwart erreicht, `end` = Ende des gewählten Zeitraums erreicht.
 * Liefert ganze Millisekunden: Der Takt misst mit `performance.now()` (gebrochen), der Kern erwartet Ganzzahlen (`events.query`).
 */
export function advance(playhead: number, deltaMs: number, range: TimeRange, now: number): { playhead: number | null; stop: 'live' | 'end' | null } {
  const next = Math.round(Math.max(range.from, playhead + deltaMs));
  if (next >= now) return { playhead: null, stop: 'live' };
  if (deltaMs > 0 && playhead < range.to && next >= range.to) return { playhead: range.to, stop: 'end' };
  return { playhead: next, stop: null };
}

/** Schrittweite für vor/zurück: ein Vierundzwanzigstel der Achse */
const stepOf = (r: TimeRange) => Math.max(MIN, Math.round((r.to - r.from) / 24));

interface PlaybackState {
  playing: boolean;
  speed: Speed;
  earliest: number | null;
  play(): void;
  pause(): void;
  toggle(): void;
  setSpeed(speed: Speed): void;
  /** Einen Schritt vor (1) oder zurück (-1); hält die Wiedergabe an */
  step(direction: 1 | -1): void;
  /** Datum wählen. Zukunft oder jetzt führt zurück zu „live". */
  seek(t: number): void;
  goLive(): void;
  setEarliest(t: number | null): void;
}

const TICK_MS = 250;
/** Nach gedrosseltem Hintergrundtab nicht um Minuten springen */
const MAX_TICK_MS = 1000;

let timer: ReturnType<typeof setInterval> | null = null;
/** Achse beim Start der Wiedergabe; sonst verschöbe die laufende Uhr das Ende. */
let playRange: TimeRange | null = null;
const stopTimer = () => {
  if (timer) clearInterval(timer);
  timer = null;
  playRange = null;
};

/** Wiedergabesteuerung. Der Zeitpunkt selbst liegt in `useMap().playhead` und gilt für alle Module. */
export const usePlayback = create<PlaybackState>((set, get) => {
  // Ganze Millisekunden für alle Wege (Takt, Schritt, Datumswahl, Ziehen auf der Leiste)
  const setPlayhead = (playhead: number | null) => useMap.getState().setTime({ playhead: playhead == null ? null : Math.round(playhead) });
  const range = () => axisRange(useMap.getState(), Date.now(), get().earliest);

  const tick = (elapsed: number) => {
    const { playhead } = useMap.getState();
    // Jemand hat außerhalb auf „live" oder einen anderen Zeitraum gestellt
    if (playhead == null || !playRange) return get().pause();
    const r = advance(playhead, Math.min(elapsed, MAX_TICK_MS) * (get().speed / 1000), playRange, Date.now());
    setPlayhead(r.playhead);
    if (r.stop) get().pause();
  };

  return {
    playing: false, speed: HOUR, earliest: null,
    play() {
      if (get().playing) return;
      const r = range();
      const { playhead } = useMap.getState();
      if (playhead == null || playhead >= r.to || playhead < r.from) setPlayhead(r.from);
      stopTimer();
      playRange = r;
      set({ playing: true });
      let last = performance.now();
      timer = setInterval(() => {
        const now = performance.now();
        tick(now - last);
        last = now;
      }, TICK_MS);
    },
    pause() {
      stopTimer();
      if (get().playing) set({ playing: false });
    },
    toggle: () => (get().playing ? get().pause() : get().play()),
    setSpeed: (speed) => set({ speed }),
    step(direction) {
      get().pause();
      const r = range();
      const at = useMap.getState().playhead ?? r.to;
      setPlayhead(advance(at, direction * stepOf(r), r, Date.now()).playhead);
    },
    seek(t) {
      if (!Number.isFinite(t)) return;
      get().pause();
      setPlayhead(t >= Date.now() ? null : t);
    },
    goLive() {
      get().pause();
      const s = useMap.getState();
      // Ein fester Zeitraum ist nie live; zurück zur Standardansicht
      s.setTime(s.preset === 'custom' ? { playhead: null, preset: '24h' } : { playhead: null });
    },
    setEarliest: (earliest) => set({ earliest }),
  };
});

/** Für die dauerhafte Kennzeichnung historischer Ansichten: angezeigter Zeitpunkt oder null bei „live". */
export function historicalAt(s = useMap.getState()): number | null {
  const w = timeWindow(s);
  return w.live ? null : w.to;
}
