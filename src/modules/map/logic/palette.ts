/**
 * Farben der Karte. Die taktische Grundkarte liest die Design-Tokens (`src/ui/tokens.css`) zur Laufzeit; ohne DOM oder
 * Stylesheet (Tests) gelten die Werte des Themes „gotham". Helle Karte und Straßenkarte haben feste kartografische Paletten,
 * weil die Tokens dafür keine Farben vorsehen.
 */

export interface BasePalette {
  /** Fläche außerhalb der Karte (Globus) und Ladehintergrund */
  bg: string;
  water: string; land: string; land2: string;
  border: string; borderSoft: string; graticule: string;
  label: string; labelMinor: string; halo: string;
  waterLine: string; wood: string; park: string; urban: string; building: string; building3d: string;
  road: string; roadMajor: string; roadCasing: string; rail: string;
  hillShadow: string; hillHighlight: string;
}

/** Farben für Ebenen, Auswahl und Werkzeuge */
export interface UiPalette {
  accent: string; text: string; text2: string; overlay: string; line: string;
  info: string; warn: string; critical: string; live: string;
  sev: [string, string, string, string, string];
  heat: [string, string, string, string, string, string];
  /** 08.2: weißer Ring für die Auswahl */
  selection: string;
  /** 08.2: gelber Stern für Favoriten. Die Tokens haben kein Gelb; siehe Übergabe. */
  favorite: string;
  cluster: string; clusterText: string;
  draw: string;
}

const GOTHAM: Record<string, string> = {
  '--map-bg': '#101214', '--map-water': '#05080a', '--map-land': '#0d1f1b', '--map-land-2': '#122a24', '--map-border': '#1f6b5a',
  '--map-border-soft': '#17443b', '--map-graticule': '#0f3a33', '--map-label': '#a3b3ae', '--map-halo': '#05080a',
  '--accent': '#4ddb98', '--text': '#e8edf1', '--text-2': '#929da7', '--overlay': '#050607', '--line': '#30363b',
  '--info': '#479dff', '--warn': '#f2a93b', '--critical': '#ef4444', '--live': '#40f58b', '--on-accent': '#04120b',
  '--sev-0': '#929da7', '--sev-1': '#479dff', '--sev-2': '#f2a93b', '--sev-3': '#ff7a45', '--sev-4': '#ef4444',
  '--heat-0': '#14211f', '--heat-1': '#1c4a40', '--heat-2': '#2b7d62', '--heat-3': '#8fae45', '--heat-4': '#f2a93b', '--heat-5': '#ef4444',
  '--series-1': '#4ddb98', '--series-2': '#479dff', '--series-3': '#f2a93b', '--series-4': '#a78bfa', '--series-5': '#3cc4d4',
  '--series-6': '#f0708c', '--series-7': '#b9cf57', '--series-8': '#c4946f',
  '--cat-geopolitics': '#f0708c', '--cat-security': '#ff7a45', '--cat-aviation': '#f2a93b', '--cat-maritime': '#3cc4d4',
  '--cat-nature': '#b9cf57', '--cat-infrastructure': '#a78bfa', '--cat-germany': '#479dff', '--cat-own': '#4ddb98',
};

let probe: HTMLElement | null = null;
const cache = new Map<string, string>();
let observer: MutationObserver | null = null;
const listeners = new Set<() => void>();

/** Meldet Theme-Wechsel. Rückgabe meldet ab. */
export function onPaletteChange(fn: () => void): () => void {
  listeners.add(fn);
  if (!observer && typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    observer = new MutationObserver(() => { cache.clear(); listeners.forEach((l) => l()); });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }
  return () => { listeners.delete(fn); };
}

const NAME = /^(?:var\()?\s*(--[\w-]+)\s*\)?$/;

/**
 * Macht aus einer Farbangabe einen Wert, den MapLibre versteht. Tokens (`--accent`, `var(--accent)`) werden über das
 * aktuelle Theme aufgelöst; alles andere bleibt unverändert.
 */
export function resolveColor(color: string | undefined | null, fallback = '#929da7'): string {
  if (!color) return fallback;
  const token = NAME.exec(color)?.[1];
  if (!token && !color.includes('var(')) return color;
  const hit = cache.get(color);
  if (hit) return hit;
  let out = (token && GOTHAM[token]) || fallback;
  if (typeof document !== 'undefined' && typeof getComputedStyle === 'function' && document.body) {
    try {
      if (!probe?.isConnected) {
        probe = document.createElement('span');
        probe.setAttribute('aria-hidden', 'true');
        probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;width:0;height:0';
        document.body.append(probe);
      }
      probe.style.color = '';
      probe.style.color = token ? `var(${token})` : color;
      const css = probe.style.color ? getComputedStyle(probe).color : '';
      // Ohne geladenes Stylesheet bleibt die Variable leer und der Browser liefert die geerbte Farbe
      const defined = !token || getComputedStyle(document.documentElement).getPropertyValue(token).trim() !== '';
      if (defined && /^rgba?\(/.test(css)) out = css;
    } catch { /* Standardwert bleibt */ }
  }
  cache.set(color, out);
  return out;
}

const t = (name: string) => resolveColor(name, GOTHAM[name]);

/** Taktische Karte in den Farben des aktiven Themes */
export function tacticalPalette(): BasePalette {
  return {
    bg: t('--map-bg'), water: t('--map-water'), land: t('--map-land'), land2: t('--map-land-2'), border: t('--map-border'),
    borderSoft: t('--map-border-soft'), graticule: t('--map-graticule'), label: t('--map-label'), labelMinor: withAlpha(t('--map-label'), 0.66), halo: t('--map-halo'),
    waterLine: t('--map-border-soft'), wood: t('--map-land'), park: t('--map-land'), urban: t('--map-land-2'), building: t('--map-land-2'),
    building3d: t('--map-border-soft'), road: t('--map-border-soft'), roadMajor: t('--map-border'), roadCasing: t('--map-water'), rail: t('--map-border-soft'),
    hillShadow: t('--map-water'), hillHighlight: t('--map-border'),
  };
}

/** Dunkle Straßenkarte: neutrale Grautöne, Straßen heller als die Fläche */
export const STREETS_DARK: BasePalette = {
  bg: '#101214', water: '#0a1016', land: '#16191c', land2: '#1b1f23', border: '#5a6570', borderSoft: '#3a424a', graticule: '#22272c',
  label: '#c2cad1', labelMinor: '#8a949d', halo: '#0b0d0f', waterLine: '#101a24', wood: '#151c19', park: '#162019', urban: '#1a1d21',
  building: '#22272c', building3d: '#2c333a', road: '#343b42', roadMajor: '#56616b', roadCasing: '#0e1012', rail: '#3d454d',
  hillShadow: '#050607', hillHighlight: '#5a6570',
};

/** Helle Standardkarte */
export const STANDARD_LIGHT: BasePalette = {
  bg: '#101214', water: '#a9c9e2', land: '#f1efe9', land2: '#e9e6de', border: '#8d7f9b', borderSoft: '#b5aabd', graticule: '#d6d2c8',
  label: '#2b3238', labelMinor: '#5d666e', halo: '#ffffff', waterLine: '#8fb6d6', wood: '#cfe3c1', park: '#d8ebcb', urban: '#e6e2d8',
  building: '#d9d3c7', building3d: '#cfc8bb', road: '#ffffff', roadMajor: '#f7c976', roadCasing: '#c9c2b4', rail: '#9a9a9a',
  hillShadow: '#5a5448', hillHighlight: '#ffffff',
};

export function uiPalette(): UiPalette {
  return {
    accent: t('--accent'), text: t('--text'), text2: t('--text-2'), overlay: t('--overlay'), line: t('--line'),
    info: t('--info'), warn: t('--warn'), critical: t('--critical'), live: t('--live'),
    sev: [t('--sev-0'), t('--sev-1'), t('--sev-2'), t('--sev-3'), t('--sev-4')],
    heat: [t('--heat-0'), t('--heat-1'), t('--heat-2'), t('--heat-3'), t('--heat-4'), t('--heat-5')],
    selection: '#ffffff', favorite: '#ffd84a',
    cluster: t('--overlay'), clusterText: t('--text'),
    draw: t('--accent'),
  };
}

/** Farbe mit Deckkraft als rgba(), für Flächenfüllungen. Versteht #rgb, #rrggbb und rgb()/rgba(). */
export function withAlpha(color: string, alpha: number): string {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
    const n = parseInt(full, 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(color);
  return rgb ? `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${alpha})` : color;
}
