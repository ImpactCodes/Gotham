import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(hi, lo), Math.max(lo, v));

/** Immer die neueste Funktion aufrufen, ohne Effekte neu zu starten. */
export function useEvent<A extends unknown[], R>(fn: (...a: A) => R): (...a: A) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => { ref.current = fn; });
  return useCallback((...a: A) => ref.current(...a), []);
}

export const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"]),audio[controls],video[controls]';
export const focusables = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((e) => e.tabIndex >= 0 && e.getClientRects().length > 0);

/* ── Ebenenstapel: Escape und Klick daneben treffen immer nur die oberste Ebene ── */
interface Layer {
  el: () => HTMLElement | null;
  anchor?: () => Element | null | undefined;
  /** modal: Klicks daneben schließen nicht und erreichen keine tiefere Ebene */
  modal: boolean;
  dismiss: (why: 'escape' | 'outside') => void;
}
const stack: Layer[] = [];
let wired = false;

function wire() {
  if (wired) return;
  wired = true;
  window.addEventListener('keydown', (e) => {
    const top = stack.at(-1);
    if (e.key !== 'Escape' || !top) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    top.dismiss('escape');
  }, true);
  window.addEventListener('pointerdown', (e) => {
    const target = e.target as Node;
    for (const layer of [...stack].reverse()) {
      if (layer.el()?.contains(target) || layer.modal) return;
      if (layer.anchor?.()?.contains(target)) return;
      layer.dismiss('outside');
    }
  }, true);
  // Klick in ein iframe (Player, Karte) löst im Dokument kein pointerdown aus
  window.addEventListener('blur', () => {
    if (document.activeElement?.tagName === 'IFRAME') [...stack].reverse().filter((l) => !l.modal).forEach((l) => l.dismiss('outside'));
  });
}

/** Ist ein Menü, eine Auswahlliste oder ein Dialog offen? Dann gehört Escape dieser Ebene. */
export const hasOpenLayer = () => stack.length > 0;

export function useLayer(open: boolean, el: RefObject<HTMLElement | null>, dismiss: Layer['dismiss'], o: { anchor?: () => Element | null | undefined; modal?: boolean } = {}) {
  const onDismiss = useEvent(dismiss);
  const anchor = useEvent(() => o.anchor?.());
  const modal = !!o.modal;
  useEffect(() => {
    if (!open) return;
    wire();
    const layer: Layer = { el: () => el.current, anchor, modal, dismiss: onDismiss };
    stack.push(layer);
    return () => { stack.splice(stack.indexOf(layer), 1); };
  }, [open, el, anchor, modal, onDismiss]);
}

/* ── Platzierung schwebender Elemente ──────────────────────────────────── */
export type Placement = 'bottom-start' | 'bottom-end' | 'bottom' | 'top-start' | 'top-end' | 'top' | 'right-start' | 'left-start' | 'right' | 'left';
export interface AnchorRect { left: number; top: number; right: number; bottom: number }

export function place(a: AnchorRect, w: number, h: number, placement: Placement, gap = 4, margin = 6) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const [side, align] = placement.split('-') as [string, string | undefined];
  let x: number;
  let y: number;
  if (side === 'bottom' || side === 'top') {
    const below = a.bottom + gap;
    const above = a.top - gap - h;
    const fitsBelow = below + h <= vh - margin;
    const fitsAbove = above >= margin;
    y = side === 'bottom' ? (fitsBelow || (!fitsAbove && vh - a.bottom >= a.top) ? below : above) : fitsAbove || !fitsBelow ? above : below;
    x = align === 'start' ? a.left : align === 'end' ? a.right - w : (a.left + a.right - w) / 2;
  } else {
    const right = a.right + gap;
    const left = a.left - gap - w;
    const fitsRight = right + w <= vw - margin;
    const fitsLeft = left >= margin;
    x = side === 'right' ? (fitsRight || !fitsLeft ? right : left) : fitsLeft || !fitsRight ? left : right;
    y = align === 'start' ? a.top : (a.top + a.bottom - h) / 2;
  }
  return { x: Math.round(clamp(x, margin, vw - w - margin)), y: Math.round(clamp(y, margin, vh - h - margin)) };
}

/** Misst das Element und hält es am Anker. Vor der ersten Messung unsichtbar. */
export function usePlaced(el: RefObject<HTMLElement | null>, anchor: () => AnchorRect | null | undefined, placement: Placement, gap?: number) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const getAnchor = useEvent(anchor);
  useLayoutEffect(() => {
    const update = () => {
      const a = getAnchor();
      if (!a || !el.current) return;
      const next = place(a, el.current.offsetWidth, el.current.offsetHeight, placement, gap);
      setPos((p) => (p && p.x === next.x && p.y === next.y ? p : next));
    };
    update();
    const ro = new ResizeObserver(update);
    if (el.current) ro.observe(el.current);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [el, getAnchor, placement, gap]);
  return pos ? ({ left: pos.x, top: pos.y } as const) : ({ left: 0, top: 0, visibility: 'hidden' } as const);
}

/* ── Ziehen ────────────────────────────────────────────────────────────── */
/**
 * Startet einen Ziehvorgang. Während des Ziehens nehmen iframes keine Mausereignisse an,
 * sonst bleibt der Zeiger über einem Player hängen.
 */
export function startDrag(
  e: React.PointerEvent,
  cursor: string,
  onMove: (dx: number, dy: number) => void,
  onEnd?: () => void,
) {
  if (e.button !== 0) return;
  e.preventDefault();
  const { clientX, clientY, pointerId } = e;
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(pointerId);
  document.documentElement.classList.add('ui-dragging');
  document.documentElement.style.cursor = cursor;
  let frame = 0;
  let dx = 0;
  let dy = 0;
  const move = (m: PointerEvent) => {
    dx = m.clientX - clientX;
    dy = m.clientY - clientY;
    frame ||= requestAnimationFrame(() => { frame = 0; onMove(dx, dy); });
  };
  const end = () => {
    if (frame) { cancelAnimationFrame(frame); onMove(dx, dy); }
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', end);
    el.removeEventListener('pointercancel', end);
    document.documentElement.classList.remove('ui-dragging');
    document.documentElement.style.cursor = '';
    onEnd?.();
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

/** Pfeiltasten wandern zwischen Geschwistern (Tabs, Segmente). Gibt den neuen Index zurück oder null. */
export function rovingIndex(key: string, index: number, count: number, axis: 'x' | 'y' | 'both' = 'x'): number | null {
  const prev = (axis !== 'y' && key === 'ArrowLeft') || (axis !== 'x' && key === 'ArrowUp');
  const next = (axis !== 'y' && key === 'ArrowRight') || (axis !== 'x' && key === 'ArrowDown');
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (prev) return (index - 1 + count) % count;
  if (next) return (index + 1) % count;
  return null;
}
