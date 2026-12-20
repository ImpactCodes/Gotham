/**
 * Anordnung des Dashboards und abgelöste Fenster.
 * Größen, ausgeblendete und maximierte Bereiche liegen in `useUi.panels` (Sitzung, je Workspace). Die Reihenfolge der
 * Panels und die Seite der Karte kennt `PanelState` nicht; sie stehen je Workspace in den Einstellungen (`shell.arrange.<id>`).
 */
import { create } from 'zustand';
import { tr } from '@/core/i18n';
import { registry } from '@/core/registry';
import { IN_TAURI, shellCall } from '@/core/rpc';
import { getCustom, getSetting, setCustom, setSetting, useCustom, useSetting } from '@/core/settings';
import { detach, toastError, useUi } from '@/core/store';
import { useMemo } from 'react';

/* ── Kennungen ────────────────────────────────────────────────────────── */
export const MAP_AREA = 'map';
export const SIDE_AREA = 'side';
export const DASHBOARD_PANELS: readonly string[] = ['live-tv', 'webcams', 'news-feed'];
export const TICKERS = [
  { id: 'ticker-de', setting: 'news.tickerEnabledDe' },
  { id: 'ticker-world', setting: 'news.tickerEnabledWorld' },
] as const;
const TICKER_IDS: readonly string[] = TICKERS.map((t) => t.id);
/** Panels mit festem Platz außerhalb der Dashboard-Spalte */
const FIXED_PANELS: readonly string[] = [...TICKER_IDS, 'ai'];
export const isDashboardPanel = (id: string) => registry.panels.has(id) && !FIXED_PANELS.includes(id);

/* ── Anordnung ────────────────────────────────────────────────────────── */
export interface Arrangement { order: string[]; side: 'left' | 'right' }
const DEFAULT: Arrangement = { order: [...DASHBOARD_PANELS], side: 'right' };
const keyOf = (workspace: string) => `shell.arrange.${workspace}`;

function sanitize(raw: unknown): Arrangement {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Arrangement>;
  const order = Array.isArray(r.order) ? [...new Set(r.order.filter((x): x is string => typeof x === 'string' && !!x))] : DEFAULT.order;
  return { order, side: r.side === 'left' ? 'left' : 'right' };
}

export function useArrangement(): Arrangement {
  const raw = useCustom<unknown>(keyOf(useSetting('workspace.active')), DEFAULT);
  return useMemo(() => sanitize(raw), [raw]);
}
export const getArrangement = (): Arrangement => sanitize(getCustom<unknown>(keyOf(getSetting('workspace.active')), DEFAULT));
export const setArrangement = (next: Partial<Arrangement>) => setCustom(keyOf(getSetting('workspace.active')), { ...getArrangement(), ...next });
export const copyArrangement = (from: string, to: string) => setCustom(keyOf(to), sanitize(getCustom<unknown>(keyOf(from), DEFAULT)));
export const arrangementKey = keyOf;

/** Setzt `id` vor oder hinter `target`; ohne Ziel ans Ende. */
export function movePanel(id: string, target: string | null, where: 'before' | 'after' = 'before') {
  const order = getArrangement().order.filter((x) => x !== id);
  const at = target ? order.indexOf(target) : -1;
  order.splice(at < 0 ? order.length : at + (where === 'after' ? 1 : 0), 0, id);
  setArrangement({ order });
}
export function shiftPanel(id: string, by: -1 | 1) {
  const a = getArrangement();
  const visible = a.order.filter((x) => isDashboardPanel(x) && !useUi.getState().panels.hidden.includes(x));
  const neighbour = visible[visible.indexOf(id) + by];
  if (neighbour) movePanel(id, neighbour, by > 0 ? 'after' : 'before');
}
export const flipSide = () => setArrangement({ side: getArrangement().side === 'right' ? 'left' : 'right' });

/* ── Sichtbarkeit ─────────────────────────────────────────────────────── */
/** Blendet einen Bereich ein oder aus. Ticker folgen ihren Einstellungen, alles andere `useUi.panels.hidden`. */
export function setAreaVisible(id: string, on: boolean) {
  const ticker = TICKERS.find((t) => t.id === id);
  if (ticker) return setSetting(ticker.setting, on);
  const ui = useUi.getState();
  if (id === 'ai') return ui.set({ aiOpen: on });
  if (on && id !== MAP_AREA && !getArrangement().order.includes(id)) setArrangement({ order: [...getArrangement().order, id] });
  if (ui.panels.hidden.includes(id) === on) ui.togglePanel(id);
}
export function isAreaVisible(id: string): boolean {
  const ticker = TICKERS.find((t) => t.id === id);
  if (ticker) return getSetting(ticker.setting);
  const ui = useUi.getState();
  if (id === 'ai') return ui.aiOpen;
  return !ui.panels.hidden.includes(id) && (id === MAP_AREA || getArrangement().order.includes(id));
}
export function showAllAreas() {
  const ui = useUi.getState();
  ui.setPanels({ hidden: [], maximized: null });
  for (const t of TICKERS) setSetting(t.setting, true);
}
/** Standardanordnung: alle Bereiche sichtbar, Größen und Reihenfolge wie nach dem ersten Start. */
export function resetLayout() {
  useUi.getState().setPanels({ hidden: [], maximized: null, sizes: {} });
  setArrangement(DEFAULT);
  for (const t of TICKERS) setSetting(t.setting, true);
}
export const toggleMaximized = (id: string) => {
  const ui = useUi.getState();
  ui.setPanels({ maximized: ui.panels.maximized === id ? null : id });
};

/**
 * Splitter-Größen unter einem Präfix lesen und schreiben (`useUi.panels.sizes`).
 * Gespeichert sind Anteile (Summe 1), die Vorgaben der Einträge sind freie Gewichte. Kommt ein Eintrag ohne gespeicherten
 * Anteil hinzu, bekommt er deshalb den Durchschnitt der vorhandenen; ohne jede Speicherung gelten die Vorgaben.
 */
export function scopedSizes(sizes: Record<string, number>, scope: string, ids: string[]): Record<string, number> | undefined {
  const out: Record<string, number> = {};
  for (const id of ids) { const v = sizes[`${scope}/${id}`]; if (v !== undefined) out[id] = v; }
  const known = Object.values(out);
  if (!known.length) return undefined;
  const mean = known.reduce((a, b) => a + b, 0) / known.length;
  for (const id of ids) out[id] ??= mean;
  return out;
}
export function saveSizes(scope: string, next: Record<string, number>) {
  const ui = useUi.getState();
  const merged = { ...ui.panels.sizes };
  for (const [k, v] of Object.entries(next)) merged[`${scope}/${k}`] = v;
  ui.setPanels({ sizes: merged });
}

/* ── Abgelöste Fenster ────────────────────────────────────────────────── */
/** `?window=` dieses Fensters oder null im Hauptfenster */
export const WINDOW_TARGET: string | null = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('window');

type ShellMessage = { t: 'hello' | 'bye' | 'close'; target: string } | { t: 'who' };
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('gotham-shell');
/** Ziele (`panel:live-tv`, `view:map`), die gerade in einem eigenen Fenster laufen. Im Hauptfenster fehlen sie solange. */
export const useDetached = create<{ targets: string[] }>(() => ({ targets: [] }));
const setTargets = (fn: (t: string[]) => string[]) => useDetached.setState((s) => ({ targets: fn(s.targets) }));

export function closeThisWindow() {
  if (IN_TAURI) void shellCall('close_window').catch((e) => console.error('Fenster nicht geschlossen', e));
  else window.close();
}

if (channel) {
  channel.onmessage = (e: MessageEvent<ShellMessage>) => {
    const m = e.data;
    if (!m) return;
    if (WINDOW_TARGET) {
      if (m.t === 'who') channel.postMessage({ t: 'hello', target: WINDOW_TARGET } satisfies ShellMessage);
      else if (m.t === 'close' && m.target === WINDOW_TARGET) closeThisWindow();
    } else if (m.t === 'hello') setTargets((t) => (t.includes(m.target) ? t : [...t, m.target]));
    else if (m.t === 'bye') setTargets((t) => t.filter((x) => x !== m.target));
  };
  if (WINDOW_TARGET) {
    channel.postMessage({ t: 'hello', target: WINDOW_TARGET } satisfies ShellMessage);
    window.addEventListener('pagehide', () => channel.postMessage({ t: 'bye', target: WINDOW_TARGET } satisfies ShellMessage));
  } else channel.postMessage({ t: 'who' } satisfies ShellMessage);
}

/** Monitore laut Desktop-Hülle (`list_monitors`); im Browser leer. */
export interface MonitorInfo { index: number; name: string | null; width: number; height: number; primary: boolean }
export const useMonitors = create<{ list: MonitorInfo[] }>(() => ({ list: [] }));
export async function loadMonitors(): Promise<void> {
  if (!IN_TAURI) return;
  try {
    useMonitors.setState({ list: (await shellCall<MonitorInfo[]>('list_monitors')) ?? [] });
  } catch (e) {
    console.error('Monitore nicht gelesen', e);
  }
}

/**
 * Löst einen Bereich in ein eigenes Fenster, auf Wunsch auf einem bestimmten Monitor.
 * Er verschwindet im Hauptfenster, sobald sich das neue Fenster meldet.
 */
export async function detachArea(target: string, title: string, from?: Element | null, monitor?: number) {
  const r = from?.getBoundingClientRect();
  const unit = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--scale')) || 1;
  const width = r ? Math.max(420, Math.round(r.width / unit)) : undefined;
  const height = r ? Math.max(300, Math.round(r.height / unit)) : undefined;
  if (useUi.getState().panels.maximized) useUi.getState().setPanels({ maximized: null });
  try {
    await detach(target, `${title} – Palantir GOTHAM`, { width, height, monitor });
  } catch (e) {
    toastError(tr('Fenster nicht geöffnet', 'Window not opened'), e);
  }
}
/** Schließt das abgelöste Fenster; der Bereich erscheint wieder im Hauptfenster. */
export function dockArea(target: string) {
  channel?.postMessage({ t: 'close', target } satisfies ShellMessage);
  setTargets((t) => t.filter((x) => x !== target));
}
export const panelTarget = (id: string) => (id === MAP_AREA ? 'view:map' : `panel:${id}`);
