import { useSyncExternalStore } from 'react';

export type ThemeName = 'gotham' | 'graphite' | 'midnight' | 'contrast';
export type Density = 'compact' | 'normal' | 'comfortable';
export const THEMES: ThemeName[] = ['gotham', 'graphite', 'midnight', 'contrast'];
export const DENSITIES: Density[] = ['compact', 'normal', 'comfortable'];

export interface Appearance { theme: ThemeName; density: Density; fontSize: number; scale: number; animations: boolean }

/** Überträgt die Darstellungseinstellungen auf <html>. Einzige Stelle, die diese Attribute setzt. */
export function applyAppearance(a: Partial<Appearance>) {
  const el = document.documentElement;
  if (a.theme) el.dataset.theme = a.theme;
  if (a.density) el.dataset.density = a.density;
  if (a.fontSize) el.style.setProperty('--font-size', String(Math.min(18, Math.max(11, a.fontSize))));
  if (a.scale) el.style.setProperty('--scale', String(Math.min(2.5, Math.max(0.7, a.scale))));
  if (a.animations !== undefined) el.dataset.motion = a.animations ? 'on' : 'off';
}

/* ── Tokens in JavaScript lesen (Diagramme, Karte, Virtualisierung) ─────── */
type Rgba = [r: number, g: number, b: number, a: number];
let version = 0;
let probe: HTMLElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
const colors = new Map<string, Rgba>();
const lengths = new Map<string, number>();
const listeners = new Set<() => void>();

if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
  new MutationObserver(() => {
    version++;
    colors.clear();
    lengths.clear();
    listeners.forEach((l) => l());
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-density', 'style'] });
}

/** Ändert sich mit Theme, Dichte, Schriftgröße und Skalierung. Als Abhängigkeit für Memos und Effekte. */
export const useThemeVersion = () =>
  useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => version);

function readStyle(prop: 'color' | 'width', value: string) {
  if (!probe?.isConnected) {
    probe = document.createElement('span');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;height:0;overflow:hidden';
    document.body.append(probe);
  }
  probe.style.setProperty(prop, value);
  return getComputedStyle(probe).getPropertyValue(prop);
}

/** '--accent' oder 'var(--accent)' oder '#4ddb98' → [r, g, b, a], je 0 bis 255 (deck.gl). */
export function tokenRgba(color: string): Rgba {
  const hit = colors.get(color);
  if (hit) return hit;
  const css = readStyle('color', color.startsWith('--') ? `var(${color})` : color);
  ctx ??= Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  let out: Rgba = [146, 157, 167, 255];
  if (ctx) {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    out = [r, g, b, a];
  }
  colors.set(color, out);
  return out;
}

/** Aufgelöster CSS-Farbwert für Bibliotheken, die keine Variablen verstehen (ECharts, MapLibre, Sigma). */
export function tokenColor(color: string, alpha = 1): string {
  const [r, g, b, a] = tokenRgba(color);
  return `rgba(${r},${g},${b},${Math.round((a / 255) * alpha * 1000) / 1000})`;
}

/** Längen-Token in px, zum Beispiel tokenPx('--row-h'). */
export function tokenPx(name: string): number {
  const hit = lengths.get(name);
  if (hit !== undefined) return hit;
  const px = parseFloat(readStyle('width', `var(${name})`)) || 0;
  lengths.set(name, px);
  return px;
}

/** Längen-Token in px, folgt Dichte und Skalierung. */
export function useTokenPx(name: string): number {
  useThemeVersion();
  return tokenPx(name);
}
