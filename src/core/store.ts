import { create } from 'zustand';
import { IN_TAURI, shellCall } from './rpc';
import type { BBox, GeoItem } from './types';

const uid = () => crypto.randomUUID().slice(0, 8);

/* ── Navigation, Tabs, Panels ─────────────────────────────────────────── */
export interface Tab { id: string; view: string; title?: string }
export interface PanelState {
  hidden: string[]; maximized: string | null;
  /** Splitter-Schlüssel → Anteil 0..1 */
  sizes: Record<string, number>;
  /**
   * Reihenfolge der Dashboard-Panels und Seite der Karte, je Workspace mit der Sitzung gespeichert. Fehlen sie (ältere
   * Sitzung, noch nie gesetzt), gilt der bisherige Stand der Hülle in den Einstellungen (`shell.arrange.<workspace>`).
   */
  order?: string[];
  side?: 'left' | 'right';
}

interface UiState {
  tabs: Tab[]; activeTab: string; panels: PanelState;
  aiOpen: boolean; paletteOpen: boolean; helpOpen: boolean; opsMode: string | null;
  openView(view: string, opts?: { newTab?: boolean }): void;
  addTab(view?: string): void;
  closeTab(id: string): void;
  activateTab(id: string): void;
  renameTab(id: string, title: string): void;
  moveTab(id: string, to: number): void;
  setPanels(p: Partial<PanelState>): void;
  togglePanel(id: string): void;
  set(p: Partial<Pick<UiState, 'aiOpen' | 'paletteOpen' | 'helpOpen' | 'opsMode'>>): void;
  restore(s: { tabs?: Tab[]; activeTab?: string; panels?: Partial<PanelState>; aiOpen?: boolean }): void;
}

export const useUi = create<UiState>((set, get) => ({
  tabs: [{ id: 'main', view: 'global' }],
  activeTab: 'main',
  panels: { hidden: [], maximized: null, sizes: {} },
  aiOpen: false, paletteOpen: false, helpOpen: false, opsMode: null,

  openView(view, opts) {
    if (opts?.newTab) return get().addTab(view);
    const { tabs, activeTab } = get();
    const existing = tabs.find((t) => t.view === view);
    if (existing) return set({ activeTab: existing.id });
    set({ tabs: tabs.map((t) => (t.id === activeTab ? { id: t.id, view } : t)) });
  },
  addTab(view = 'global') {
    const id = uid();
    set({ tabs: [...get().tabs, { id, view }], activeTab: id });
  },
  closeTab(id) {
    const { tabs, activeTab } = get();
    if (tabs.length < 2) return;
    const i = tabs.findIndex((t) => t.id === id);
    const next = tabs.filter((t) => t.id !== id);
    set({ tabs: next, activeTab: activeTab === id ? next[Math.max(0, i - 1)].id : activeTab });
  },
  activateTab: (id) => set({ activeTab: id }),
  renameTab: (id, title) => set({ tabs: get().tabs.map((t) => (t.id === id ? { ...t, title: title || undefined } : t)) }),
  moveTab(id, to) {
    const tabs = [...get().tabs];
    const i = tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    const [tab] = tabs.splice(i, 1);
    tabs.splice(to, 0, tab);
    set({ tabs });
  },
  setPanels: (p) => set({ panels: { ...get().panels, ...p } }),
  togglePanel(id) {
    const { panels } = get();
    const hide = !panels.hidden.includes(id);
    set({
      panels: {
        ...panels,
        maximized: hide && panels.maximized === id ? null : panels.maximized,
        hidden: hide ? [...panels.hidden, id] : panels.hidden.filter((x) => x !== id),
      },
    });
  },
  set: (p) => set(p),
  restore(s) {
    const next: Partial<UiState> = { aiOpen: !!s.aiOpen };
    if (s.tabs?.length) {
      next.tabs = s.tabs;
      next.activeTab = s.tabs.some((t) => t.id === s.activeTab) ? s.activeTab! : s.tabs[0].id;
    }
    if (s.panels) {
      const { order, side } = s.panels;
      next.panels = { hidden: s.panels.hidden ?? [], sizes: s.panels.sizes ?? {}, maximized: null, ...(order ? { order } : {}), ...(side ? { side } : {}) };
    }
    set(next);
  },
}));

export const activeView = (s: UiState) => s.tabs.find((t) => t.id === s.activeTab)?.view ?? 'global';
export const openView = (view: string, opts?: { newTab?: boolean }) => useUi.getState().openView(view, opts);

/* ── Karte und Zeit ───────────────────────────────────────────────────── */
export type TimePreset = '1h' | '6h' | '12h' | '24h' | '48h' | '7d' | '30d' | 'all' | 'custom';
const HOUR = 3_600_000;
export const PRESET_MS: Record<Exclude<TimePreset, 'all' | 'custom'>, number> = {
  '1h': HOUR, '6h': 6 * HOUR, '12h': 12 * HOUR, '24h': 24 * HOUR, '48h': 48 * HOUR, '7d': 168 * HOUR, '30d': 720 * HOUR,
};

interface MapState {
  /** `ready`: Die Karten-Engine setzt true nach dem Laden und false beim Abbau. */
  bbox: BBox; zoom: number; center: [lon: number, lat: number]; cursor: [lon: number, lat: number] | null; ready: boolean;
  preset: TimePreset; customFrom: number; customTo: number;
  /** Zeitpunkt der Historienansicht; null = live */
  playhead: number | null;
  setTime(p: Partial<Pick<MapState, 'preset' | 'customFrom' | 'customTo' | 'playhead'>>): void;
  setMap(p: Partial<Pick<MapState, 'bbox' | 'zoom' | 'center' | 'cursor' | 'ready'>>): void;
}
export const useMap = create<MapState>((set) => ({
  bbox: [-15, 38, 36, 62], zoom: 4.7, center: [10.4, 51.2], cursor: null, ready: false,
  preset: '24h', customFrom: Date.now() - 24 * HOUR, customTo: Date.now(), playhead: null,
  setTime: (p) => set(p),
  setMap: (p) => set(p),
}));

/** Aktueller Zeitraum. Mit Playhead endet er dort (historische Ansicht). */
export function timeWindow(s = useMap.getState()): { from: number; to: number; live: boolean } {
  const to = s.playhead ?? (s.preset === 'custom' ? s.customTo : Date.now());
  const from = s.preset === 'custom' ? s.customFrom : s.preset === 'all' ? 0 : to - PRESET_MS[s.preset];
  return { from, to, live: s.playhead == null && s.preset !== 'custom' };
}
/** Historienansicht aktiv? Muss in der Oberfläche dauerhaft gekennzeichnet sein. */
export const useHistoric = () => useMap((s) => !timeWindow(s).live);

/* ── Auswahl ──────────────────────────────────────────────────────────── */
export interface Selected {
  kind: 'geoitem' | 'entity' | 'document' | 'article' | 'event' | 'case' | 'aircraft' | 'vessel' | 'webcam';
  id: string; label: string; item?: GeoItem; data?: unknown;
}
interface SelectionState {
  items: Selected[]; activeCaseId: string | null;
  select(i: Selected | null, add?: boolean): void;
  setCase(id: string | null): void;
}
export const useSelection = create<SelectionState>((set, get) => ({
  items: [], activeCaseId: null,
  select: (i, add) => set({ items: !i ? [] : add ? [...get().items.filter((x) => x.id !== i.id), i] : [i] }),
  setCase: (id) => set({ activeCaseId: id }),
}));

/* ── Schwebende Fenster ───────────────────────────────────────────────── */
export interface FloatWin { id: string; kind: string; title?: string; props: any; x: number; y: number; z: number; w?: number; h?: number }
interface OpenOptions { id?: string; title?: string; x?: number; y?: number }
interface WindowState {
  list: FloatWin[];
  open(kind: string, props: any, o?: OpenOptions): string;
  close(id: string): void;
  closeTop(): boolean;
  update(id: string, p: Partial<FloatWin>): void;
  focus(id: string): void;
  restore(list: FloatWin[]): void;
}
let topZ = 10;
export const useWindows = create<WindowState>((set, get) => ({
  list: [],
  open(kind, props, o = {}) {
    const id = o.id ?? uid();
    const old = get().list.find((w) => w.id === id);
    const step = (get().list.length % 6) * 26;
    const win: FloatWin = old
      ? { ...old, props, title: o.title ?? old.title, z: ++topZ }
      : { id, kind, props, title: o.title, x: o.x ?? 330 + step, y: o.y ?? 130 + step, z: ++topZ };
    set({ list: [...get().list.filter((w) => w.id !== id), win] });
    return id;
  },
  close: (id) => set({ list: get().list.filter((w) => w.id !== id) }),
  closeTop() {
    const top = [...get().list].sort((a, b) => b.z - a.z)[0];
    if (top) get().close(top.id);
    return !!top;
  },
  update: (id, p) => set({ list: get().list.map((w) => (w.id === id ? { ...w, ...p } : w)) }),
  focus(id) {
    const z = ++topZ;
    set({ list: get().list.map((w) => (w.id === id ? { ...w, z } : w)) });
  },
  restore(list) {
    topZ = Math.max(topZ, ...list.map((w) => w.z));
    set({ list });
  },
}));
/** Schwebendes Fenster öffnen. Gleiche `id` aktualisiert das vorhandene Fenster. */
export const openWindow = (kind: string, props: any, o?: OpenOptions) => useWindows.getState().open(kind, props, o);
export const closeWindow = (id: string) => useWindows.getState().close(id);

/** Panel oder Ansicht als eigenes Betriebssystemfenster (`panel:live-tv`, `view:map`, `ops:germany`). */
export async function detach(target: string, title: string, size: { width?: number; height?: number; monitor?: number } = {}) {
  const width = size.width ?? 960;
  const height = size.height ?? 620;
  if (IN_TAURI) await shellCall('open_view_window', { view: target, title, width, height, monitor: size.monitor ?? null });
  else window.open(`/?window=${encodeURIComponent(target)}`, target, `width=${width},height=${height}`);
}

/* ── Kontextmenü ──────────────────────────────────────────────────────── */
export interface MenuItem {
  label?: string; icon?: any; shortcut?: string; danger?: boolean; disabled?: boolean; checked?: boolean;
  separator?: boolean; items?: MenuItem[]; run?: () => void;
}
export const useMenu = create<{ menu: { x: number; y: number; items: MenuItem[] } | null }>(() => ({ menu: null }));
export const openMenu = (
  e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void },
  items: MenuItem[],
) => {
  e.preventDefault?.();
  e.stopPropagation?.();
  useMenu.setState({ menu: { x: e.clientX, y: e.clientY, items } });
};

/* ── Meldungen ────────────────────────────────────────────────────────── */
export interface Toast { id: string; tone: 'info' | 'ok' | 'warn' | 'error'; text: string; action?: { label: string; run: () => void } }
export const useToasts = create<{ list: Toast[] }>(() => ({ list: [] }));
export function toast(tone: Toast['tone'], text: string, action?: Toast['action']) {
  const id = uid();
  useToasts.setState((s) => ({ list: [...s.list.slice(-3), { id, tone, text, action }] }));
  setTimeout(() => useToasts.setState((s) => ({ list: s.list.filter((t) => t.id !== id) })), tone === 'error' ? 9000 : 5000);
}
export const toastError = (prefix: string, e: unknown) => toast('error', `${prefix}: ${e instanceof Error ? e.message : String(e)}`);
