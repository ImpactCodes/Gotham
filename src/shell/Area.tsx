/** Rahmen eines Bereichs (Panel oder Karte): Kopfzeile, Abdocken, Maximieren, Ausblenden, Umsetzen per Ziehen, Fehlergrenze. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowLeftRight, ArrowUp, ExternalLink, EyeOff, Maximize2, Minimize2, Monitor, RotateCcw } from 'lucide-react';
import { create } from 'zustand';
import { bus } from '@/core/bus';
import { useT } from '@/core/i18n';
import { openMenu, useUi, type MenuItem } from '@/core/store';
import type { PanelDef } from '@/core/types';
import { cx, hasOpenLayer, Panel, type IconType } from '@/ui';
import { Boundary } from './Boundary';
import { detachArea, flipSide, getArrangement, loadMonitors, MAP_AREA, movePanel, panelTarget, resetLayout, setArrangement, setAreaVisible, shiftPanel, toggleMaximized, useMonitors } from './layout';
import { AreaContext, type PanelFrame } from './slots';

/* ── Umsetzen per Ziehen ──────────────────────────────────────────────── */
type Where = 'before' | 'after' | 'left' | 'right' | 'swap';
interface Drop { id: string; where: Where; rect: DOMRect }
export const useAreaDrag = create<{ drag: { id: string; label: string; x: number; y: number; drop: Drop | null } | null }>(() => ({ drag: null }));

function findDrop(id: string, x: number, y: number): Drop | null {
  for (const el of document.querySelectorAll<HTMLElement>('[data-area]')) {
    const target = el.dataset.area!;
    if (target === id) continue;
    const rect = el.getBoundingClientRect();
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
    if (target === MAP_AREA) return { id: target, rect, where: x < rect.left + rect.width / 2 ? 'left' : 'right' };
    if (id === MAP_AREA) return { id: target, rect, where: 'swap' };
    return { id: target, rect, where: y < rect.top + rect.height / 2 ? 'before' : 'after' };
  }
  return null;
}

function applyDrop(id: string, drop: Drop) {
  if (drop.where === 'swap') flipSide();
  // Panel auf die linke oder rechte Kartenhälfte: Die Spalte wandert auf diese Seite
  else if (drop.where === 'left' || drop.where === 'right') setArrangement({ side: drop.where });
  else movePanel(id, drop.id, drop.where);
}

/** Zeigerereignisse statt HTML-Drag-and-drop: WebView2 unter Tauri fängt natives Ziehen ab. */
function beginDrag(e: React.PointerEvent, id: string, label: string) {
  if (e.button !== 0 || !(e.target as HTMLElement).closest('.ui-panel-head') || (e.target as HTMLElement).closest('button,input,select,a,[role=radiogroup]')) return;
  const { clientX, clientY } = e;
  let on = false;
  const move = (m: PointerEvent) => {
    if (!on && Math.hypot(m.clientX - clientX, m.clientY - clientY) < 7) return;
    if (!on) { on = true; document.documentElement.classList.add('ui-dragging', 'sh-dragging'); }
    useAreaDrag.setState({ drag: { id, label, x: m.clientX, y: m.clientY, drop: findDrop(id, m.clientX, m.clientY) } });
  };
  const end = (commit: boolean) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', key, true);
    document.documentElement.classList.remove('ui-dragging', 'sh-dragging');
    const drop = useAreaDrag.getState().drag?.drop;
    useAreaDrag.setState({ drag: null });
    if (on && commit && drop) applyDrop(id, drop);
  };
  const up = () => end(true);
  const cancel = () => end(false);
  const key = (k: KeyboardEvent) => {
    if (k.key !== 'Escape' || !on || hasOpenLayer()) return;
    k.preventDefault();
    k.stopImmediatePropagation();
    end(false);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', key, true);
}

/** Zeigt beim Ziehen, wohin der Bereich fällt. Einmal in der Hülle einbinden. */
export function AreaDragOverlay() {
  const drag = useAreaDrag((s) => s.drag);
  if (!drag) return null;
  const { drop } = drag;
  const r = drop?.rect;
  const half = r && (drop.where === 'left' || drop.where === 'right');
  return (
    <div className="sh-drag" aria-hidden>
      {r && (
        <div
          className={cx('sh-drop', `is-${drop.where}`)}
          style={{
            left: half && drop.where === 'right' ? r.left + r.width / 2 : r.left, top: r.top,
            width: half ? r.width / 2 : r.width, height: r.height,
          }}
        />
      )}
      <div className="sh-drag-ghost" style={{ left: drag.x + 12, top: drag.y + 12 }}>{drag.label}</div>
    </div>
  );
}

/* ── Rahmen ───────────────────────────────────────────────────────────── */
export interface AreaFrameProps {
  /** Panel-Kennung oder `map` */
  id: string;
  title: string;
  icon?: IconType;
  /** Zusatz der Registrierung für die Kopfzeile (`PanelDef.headerExtra`) */
  HeaderExtra?: PanelDef['headerExtra'];
  /** Im eigenen Fenster: ohne Abdocken, Maximieren, Ausblenden und Ziehen */
  detached?: boolean;
  /** Steht in der Dashboard-Spalte und lässt sich dort umsetzen */
  movable?: boolean;
  /** Eigene Aktionen statt der Standardbelegung (Seitenpanel) */
  onHide?: () => void;
  noMaximize?: boolean;
  children: ReactNode;
}

export function AreaFrame({ id, title, icon, HeaderExtra, detached, movable, onHide, noMaximize, children }: AreaFrameProps) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const maximized = useUi((s) => s.panels.maximized === id);
  const [metaEl, setMetaEl] = useState<HTMLElement | null>(null);
  const [actionsEl, setActionsEl] = useState<HTMLElement | null>(null);
  const [frame, setFrame] = useState<PanelFrame>({});
  const [flash, setFlash] = useState(false);
  const shownTitle = frame.title ?? title;

  const ctx = useMemo(() => ({
    areaId: id, detached: !!detached, maximized, metaEl, actionsEl,
    setFrame: (f: PanelFrame) => setFrame((old) => (old.count === f.count && old.live === f.live && old.title === f.title ? old : f)),
  }), [id, detached, maximized, metaEl, actionsEl]);

  // `panel:focus`: Bereich hervorheben und den Fokus hineinsetzen
  useEffect(() => bus.on('panel:focus', ({ panelId }) => {
    if (panelId !== id) return;
    setFlash(true);
    root.current?.focus({ preventScroll: true });
  }), [id]);
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(false), 1200);
    return () => clearTimeout(timer);
  }, [flash]);

  const doDetach = () => void detachArea(panelTarget(id), shownTitle, root.current);
  const hide = onHide ?? (() => setAreaVisible(id, false));
  const menu = (): MenuItem[] => {
    const order = getArrangement().order;
    const items: MenuItem[] = [];
    if (!noMaximize) items.push({ label: maximized ? t('Verkleinern', 'Restore') : t('Maximieren', 'Maximise'), icon: maximized ? Minimize2 : Maximize2, run: () => toggleMaximized(id) });
    items.push({ label: t('In eigenes Fenster lösen', 'Detach to window'), icon: ExternalLink, run: doDetach });
    // Desktop mit mehreren Monitoren: Ziel wählbar
    const monitors = useMonitors.getState().list;
    if (monitors.length > 1) {
      items.push({
        label: t('Auf Monitor lösen', 'Detach to monitor'), icon: Monitor,
        items: monitors.map((m) => ({
          label: `${t('Monitor', 'Monitor')} ${m.index + 1} · ${m.width} × ${m.height}${m.primary ? t(' (Hauptmonitor)', ' (primary)') : ''}`,
          run: () => void detachArea(panelTarget(id), shownTitle, root.current, m.index),
        })),
      });
    }
    items.push({ label: t('Ausblenden', 'Hide'), icon: EyeOff, run: hide });
    if (movable) {
      items.push(
        { separator: true },
        { label: t('Nach oben', 'Move up'), icon: ArrowUp, disabled: order.indexOf(id) <= 0, run: () => shiftPanel(id, -1) },
        { label: t('Nach unten', 'Move down'), icon: ArrowDown, disabled: order.indexOf(id) === order.length - 1, run: () => shiftPanel(id, 1) },
      );
    }
    if (movable || id === MAP_AREA) {
      items.push(
        { label: t('Karte und Spalte tauschen', 'Swap map and column'), icon: ArrowLeftRight, run: flipSide },
        { separator: true },
        { label: t('Layout zurücksetzen', 'Reset layout'), icon: RotateCcw, run: resetLayout },
      );
    }
    return items;
  };

  return (
    <div
      ref={root} tabIndex={-1} className={cx('sh-area', flash && 'is-flash')} data-area={detached ? undefined : movable || id === MAP_AREA ? id : undefined}
      onPointerDown={detached || !(movable || id === MAP_AREA) ? undefined : (e) => beginDrag(e, id, shownTitle)}
    >
      <Panel
        title={shownTitle} icon={icon} count={frame.count} live={frame.live} scroll={false}
        maximized={maximized}
        meta={<span className="sh-slot" ref={setMetaEl} />}
        actions={<><span className="sh-slot" ref={setActionsEl} />{HeaderExtra && <Boundary name={title} silent><HeaderExtra /></Boundary>}</>}
        onDetach={detached ? undefined : doDetach}
        onMaximize={detached || noMaximize ? undefined : () => toggleMaximized(id)}
        onHide={detached ? undefined : hide}
        onHeaderContextMenu={detached ? undefined : (e) => { void loadMonitors(); openMenu(e, menu()); }}
      >
        <AreaContext.Provider value={ctx}>
          <Boundary name={title}>{children}</Boundary>
        </AreaContext.Provider>
      </Panel>
    </div>
  );
}
