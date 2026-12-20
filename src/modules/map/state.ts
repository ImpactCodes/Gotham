/**
 * Zustand der Kartenoberfläche: die laufende Engine und alles, was mehrere Bausteine gemeinsam brauchen
 * (offene Dialoge, Gruppenliste). Befehle der Palette greifen über `withEngine` auf die Karte zu.
 */
import { create, useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { tr } from '@/core/i18n';
import { getCustom, setCustom, useCustom } from '@/core/settings';
import { openView, toast } from '@/core/store';
import type { Bi, GeoItem } from '@/core/types';
import type { CoordFormat, DrawResult, LngLat, MapEngine, MapEngineState, OwnKind, OwnLocation } from './logic';

/** Was gespeichert werden soll: ein Punkt, ein Zeichenergebnis oder ein vorhandener Eintrag (Bearbeiten). */
export interface SaveRequest { at?: LngLat; result?: DrawResult; kind?: OwnKind; edit?: OwnLocation }
export type ToolPanel = 'views' | 'search' | 'data' | 'options';

interface MapUiState {
  engine: MapEngine | null;
  /** Die Karte ließ sich nicht starten (kein WebGL 2) */
  failure: Bi | null;
  /** Zähler, um die Karte nach einem Fehler neu aufzubauen */
  attempt: number;
  save: SaveRequest | null;
  rangeOpen: boolean;
  panel: ToolPanel | null;
  /** Objekte einer Gruppe oder einer Radiusauswahl als Liste auf der Karte */
  list: { title: string; items: GeoItem[]; more: number } | null;
  /** Nach dem Setzen eines Punkts sofort den Speichern-Dialog öffnen (Werkzeug „Markierung") */
  placing: OwnKind | null;
}

export const useMapUi = create<MapUiState>(() => ({
  engine: null, failure: null, attempt: 0, save: null, rangeOpen: false, panel: null, list: null, placing: null,
}));
export const getEngine = () => useMapUi.getState().engine;

const NO_ENGINE = createStore<MapEngineState>(() => ({}) as MapEngineState);
/**
 * Liest den Zustand der laufenden Engine; ohne Karte gilt `fallback`. Der Selektor muss Bestehendes zurückgeben
 * (Wert oder vorhandene Referenz), kein neu gebautes Objekt.
 */
export function useEngineValue<T>(selector: (s: MapEngineState) => T, fallback: T): T {
  const engine = useMapUi((s) => s.engine);
  return useStore((engine?.state ?? NO_ENGINE) as StoreApi<MapEngineState>, (s) => (engine ? selector(s) : fallback));
}

/**
 * Führt etwas mit der Karte aus. Ist gerade keine Karte sichtbar, öffnet die Funktion die Weltkarte und wartet,
 * bis sie bedienbar ist.
 */
export function withEngine(fn: (engine: MapEngine) => void | Promise<void>): void {
  const run = (engine: MapEngine) => {
    void (async () => { try { await fn(engine); } catch (e) { toast('error', e instanceof Error ? e.message : String(e)); } })();
  };
  const ready = (e: MapEngine | null) => !!e && e.state.getState().ready;
  const now = getEngine();
  if (now && ready(now)) return run(now);
  if (!now) openView('map');
  let offEngine: (() => void) | undefined;
  const finish = () => { offUi(); offEngine?.(); clearTimeout(timer); };
  const check = () => {
    const engine = getEngine();
    if (engine && ready(engine)) { finish(); run(engine); return; }
    offEngine?.();
    offEngine = engine?.state.subscribe(check);
  };
  const offUi = useMapUi.subscribe((s, p) => { if (s.engine !== p.engine) check(); });
  const timer = setTimeout(() => { finish(); toast('warn', tr('Die Karte ist nicht bereit.', 'The map is not ready.')); }, 20_000);
  check();
}

/* ── Gespeicherte Vorlieben der Oberfläche (freie Schlüssel der Einstellungen) ── */
const KEY = { timeline: 'map.ui.timeline', legend: 'map.ui.legend', coords: 'map.ui.coordFormat' } as const;
export const useTimelineOpen = () => useCustom<boolean>(KEY.timeline, false);
export const setTimelineOpen = (on: boolean) => setCustom(KEY.timeline, on);
export const getTimelineOpen = () => getCustom<boolean>(KEY.timeline, false);
/** Wahl des Nutzers für die Legende; null = nie umgeschaltet, dann entscheidet der Platz (`Legend.tsx`) */
export const useLegendChoice = () => useCustom<boolean | null>(KEY.legend, null);
export const setLegendOpen = (on: boolean) => setCustom(KEY.legend, on);
export const useCoordFormat = () => useCustom<CoordFormat>(KEY.coords, 'decimal');
export const getCoordFormat = () => getCustom<CoordFormat>(KEY.coords, 'decimal');
export const setCoordFormat = (f: CoordFormat) => setCustom(KEY.coords, f);
