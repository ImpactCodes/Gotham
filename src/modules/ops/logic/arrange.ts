/**
 * Anpassbare Anordnung der Layouts: Spalten mit Bereichen, Anteile, Ticker, eigene Ebenen und eigener Kartenausschnitt.
 * Gespeichert je Layout in `ops.customLayouts` (geteilte Einstellung, gilt in allen Fenstern). Ohne Eintrag gilt der Standard
 * aus `layouts.ts`; „Zurücksetzen“ löscht den Eintrag.
 */
import { useMemo } from 'react';
import { getSetting, setSetting, useSetting } from '@/core/settings';
import {
  isTickerId, LAYOUTS, MAX_COLUMNS, MAX_SLOTS, parseArea, type AreaId, type OpsArrangement, type OpsColumn, type OpsLayoutId, type TickerId,
} from './layouts';

const KEY = 'ops.customLayouts';

export interface StoredView { lon: number; lat: number; zoom: number }
/** Gespeicherte Anpassung eines Layouts. Fehlende Teile gelten wie im Standard. */
export interface CustomLayout {
  v: 1;
  arrangement?: OpsArrangement;
  /** eigene Ebenenliste statt der des Layouts */
  layers?: string[];
  /** eigener Kartenausschnitt statt des Standards */
  view?: StoredView;
  at: number;
}

/* ── Prüfen gespeicherter Werte ───────────────────────────────────────── */
const finitePos = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** Prüft eine Anordnung und entfernt Ungültiges. null, wenn nichts Brauchbares übrig bleibt. */
export function sanitizeArrangement(raw: unknown): OpsArrangement | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { columns?: unknown; tickers?: unknown };
  if (!Array.isArray(r.columns)) return null;
  const seen = new Set<string>();
  const ids = new Set<string>();
  const columns: OpsColumn[] = [];
  for (const c of r.columns) {
    if (columns.length >= MAX_COLUMNS) break;
    if (!c || typeof c !== 'object') continue;
    const cc = c as { id?: unknown; share?: unknown; slots?: unknown };
    const id = typeof cc.id === 'string' && cc.id && !ids.has(cc.id) ? cc.id : nextColumnId([...ids]);
    const slots: OpsColumn['slots'] = [];
    for (const s of Array.isArray(cc.slots) ? cc.slots : []) {
      if (slots.length >= MAX_SLOTS) break;
      const ss = s && typeof s === 'object' ? (s as { area?: unknown; share?: unknown }) : null;
      // Jeder Bereich höchstens einmal je Layout: zwei Karten oder zwei Player derselben Art stören sich
      if (!ss || typeof ss.area !== 'string' || !parseArea(ss.area) || seen.has(ss.area)) continue;
      seen.add(ss.area);
      slots.push({ area: ss.area, share: finitePos(ss.share) ? ss.share : 1 });
    }
    if (!slots.length) continue;
    ids.add(id);
    columns.push({ id, share: finitePos(cc.share) ? cc.share : 1, slots });
  }
  const tickers = Array.isArray(r.tickers) ? [...new Set(r.tickers.filter(isTickerId))] : [];
  return { columns, tickers };
}

function sanitizeView(raw: unknown): StoredView | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const v = raw as Partial<StoredView>;
  const ok = (n: unknown, lo: number, hi: number) => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
  return ok(v.lon, -540, 540) && ok(v.lat, -85, 85) && ok(v.zoom, 0, 22) ? { lon: v.lon!, lat: v.lat!, zoom: v.zoom! } : undefined;
}

export function sanitizeCustom(raw: unknown): CustomLayout | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<CustomLayout>;
  const arrangement = r.arrangement ? sanitizeArrangement(r.arrangement) ?? undefined : undefined;
  const layers = Array.isArray(r.layers) ? [...new Set(r.layers.filter((x): x is string => typeof x === 'string' && !!x))] : undefined;
  const view = sanitizeView(r.view);
  if (!arrangement && !layers && !view) return null;
  return { v: 1, arrangement, layers, view, at: typeof r.at === 'number' ? r.at : 0 };
}

/* ── Lesen ────────────────────────────────────────────────────────────── */
const allCustom = (): Record<string, unknown> => {
  const v = getSetting(KEY);
  return v && typeof v === 'object' ? v : {};
};
export const getCustomLayout = (id: OpsLayoutId): CustomLayout | null => sanitizeCustom(allCustom()[id]);

/** Wirksame Anordnung: angepasst oder Standard */
export const arrangementOf = (id: OpsLayoutId, custom = getCustomLayout(id)): OpsArrangement => custom?.arrangement ?? LAYOUTS[id].arrangement;
/** Wirksame Ebenen: angepasst oder Standard; null bei Layouts ohne Karte und ohne eigene Liste */
export const layersOf = (id: OpsLayoutId, custom = getCustomLayout(id)): readonly string[] | null => custom?.layers ?? LAYOUTS[id].layers;

export interface LayoutState { arrangement: OpsArrangement; custom: CustomLayout | null; layers: readonly string[] | null }
/** Für Komponenten: Anordnung, Anpassung und Ebenen eines Layouts, neu bei jeder Änderung (auch aus anderen Fenstern) */
export function useLayoutState(id: OpsLayoutId): LayoutState {
  const all = useSetting(KEY);
  return useMemo(() => {
    const custom = sanitizeCustom(all && typeof all === 'object' ? (all as Record<string, unknown>)[id] : undefined);
    return { custom, arrangement: arrangementOf(id, custom), layers: layersOf(id, custom) };
  }, [all, id]);
}

/* ── Schreiben ────────────────────────────────────────────────────────── */
function write(id: OpsLayoutId, patch: (c: CustomLayout) => CustomLayout | null) {
  const base: CustomLayout = getCustomLayout(id) ?? { v: 1, at: 0 };
  const next = patch(base);
  const all = { ...allCustom() };
  const clean = next && sanitizeCustom({ ...next, at: Date.now() });
  if (clean) all[id] = clean; else delete all[id];
  setSetting(KEY, all);
}

/** Ändert die Anordnung. Weicht das Ergebnis nicht vom Standard ab, entfällt die Anpassung der Anordnung. */
export function updateArrangement(id: OpsLayoutId, fn: (a: OpsArrangement) => OpsArrangement) {
  write(id, (c) => {
    const next = sanitizeArrangement(fn(c.arrangement ?? LAYOUTS[id].arrangement));
    const same = !next || JSON.stringify(next) === JSON.stringify(LAYOUTS[id].arrangement);
    return { ...c, arrangement: same ? undefined : next };
  });
}
export const setLayoutLayers = (id: OpsLayoutId, layers: string[] | null) => write(id, (c) => ({ ...c, layers: layers ?? undefined }));
export const setLayoutView = (id: OpsLayoutId, view: StoredView | null) => write(id, (c) => ({ ...c, view: view ?? undefined }));
/** Alles zurück auf den Standard des Layouts */
export const resetLayout = (id: OpsLayoutId) => write(id, () => null);
export const isCustomised = (c: CustomLayout | null) => !!c && (!!c.arrangement || !!c.layers || !!c.view);

/* ── Bearbeiten (reine Funktionen, getestet) ──────────────────────────── */
export function nextColumnId(taken: readonly string[]): string {
  for (let i = 0; ; i++) {
    const id = String.fromCharCode(97 + (i % 26)) + (i >= 26 ? String(Math.floor(i / 26)) : '');
    if (!taken.includes(id)) return id;
  }
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 1);
/** Leere Spalten entfallen */
const tidy = (a: OpsArrangement): OpsArrangement => ({ ...a, columns: a.columns.filter((c) => c.slots.length) });

export type MoveDir = 'left' | 'right' | 'up' | 'down';

/** Kann der Bereich in diese Richtung? */
export function canMove(a: OpsArrangement, area: AreaId, dir: MoveDir): boolean {
  const ci = a.columns.findIndex((c) => c.slots.some((s) => s.area === area));
  if (ci < 0) return false;
  const col = a.columns[ci];
  const si = col.slots.findIndex((s) => s.area === area);
  if (dir === 'up') return si > 0;
  if (dir === 'down') return si < col.slots.length - 1;
  const ti = ci + (dir === 'left' ? -1 : 1);
  if (ti >= 0 && ti < a.columns.length) return a.columns[ti].slots.length < MAX_SLOTS;
  // Am Rand entsteht eine neue Spalte, wenn der Bereich nicht allein steht
  return col.slots.length > 1 && a.columns.length < MAX_COLUMNS;
}

/** Verschiebt einen Bereich innerhalb der Spalte oder in die Nachbarspalte (am Rand in eine neue Spalte). */
export function moveSlot(a: OpsArrangement, area: AreaId, dir: MoveDir): OpsArrangement {
  if (!canMove(a, area, dir)) return a;
  const columns = a.columns.map((c) => ({ ...c, slots: [...c.slots] }));
  const ci = columns.findIndex((c) => c.slots.some((s) => s.area === area));
  const col = columns[ci];
  const si = col.slots.findIndex((s) => s.area === area);
  if (dir === 'up' || dir === 'down') {
    const ti = si + (dir === 'up' ? -1 : 1);
    [col.slots[si], col.slots[ti]] = [col.slots[ti], col.slots[si]];
    return { ...a, columns };
  }
  const [slot] = col.slots.splice(si, 1);
  const ti = ci + (dir === 'left' ? -1 : 1);
  if (ti < 0 || ti >= columns.length) {
    const fresh: OpsColumn = { id: nextColumnId(columns.map((c) => c.id)), share: mean(columns.map((c) => c.share)), slots: [{ ...slot, share: 1 }] };
    if (ti < 0) columns.unshift(fresh); else columns.push(fresh);
  } else {
    const target = columns[ti];
    target.slots.splice(Math.min(si, target.slots.length), 0, { ...slot, share: mean(target.slots.map((s) => s.share)) });
  }
  return tidy({ ...a, columns });
}

export function removeSlot(a: OpsArrangement, area: AreaId): OpsArrangement {
  return tidy({ ...a, columns: a.columns.map((c) => ({ ...c, slots: c.slots.filter((s) => s.area !== area) })) });
}

/** Fügt einen Bereich hinzu: in die genannte Spalte oder als neue Spalte rechts. Schon vorhandene Bereiche bleiben, wo sie sind. */
export function addSlot(a: OpsArrangement, area: AreaId, columnId?: string): OpsArrangement {
  if (!parseArea(area) || a.columns.some((c) => c.slots.some((s) => s.area === area))) return a;
  const target = columnId ? a.columns.find((c) => c.id === columnId) : undefined;
  if (target) {
    if (target.slots.length >= MAX_SLOTS) return a;
    return { ...a, columns: a.columns.map((c) => (c === target ? { ...c, slots: [...c.slots, { area, share: mean(c.slots.map((s) => s.share)) }] } : c)) };
  }
  if (a.columns.length >= MAX_COLUMNS) return a;
  return { ...a, columns: [...a.columns, { id: nextColumnId(a.columns.map((c) => c.id)), share: mean(a.columns.map((c) => c.share)), slots: [{ area, share: 1 }] }] };
}

/** Anteile der Spalten (Splitter), Schlüssel = Spaltenkennung */
export function withColumnShares(a: OpsArrangement, shares: Record<string, number>): OpsArrangement {
  return { ...a, columns: a.columns.map((c) => (finitePos(shares[c.id]) ? { ...c, share: shares[c.id] } : c)) };
}
/** Anteile der Bereiche einer Spalte, Schlüssel = Bereichskennung */
export function withSlotShares(a: OpsArrangement, columnId: string, shares: Record<string, number>): OpsArrangement {
  return {
    ...a,
    columns: a.columns.map((c) => (c.id !== columnId ? c : { ...c, slots: c.slots.map((s) => (finitePos(shares[s.area]) ? { ...s, share: shares[s.area] } : s)) })),
  };
}
export function withTicker(a: OpsArrangement, ticker: TickerId, on: boolean): OpsArrangement {
  const tickers = on ? [...new Set([...a.tickers, ticker])] : a.tickers.filter((x) => x !== ticker);
  // feste Reihenfolge: Deutschland über Welt
  return { ...a, tickers: (['ticker-de', 'ticker-world'] as const).filter((x) => tickers.includes(x)) };
}
