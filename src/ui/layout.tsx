import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, ExternalLink, EyeOff, Maximize2, Minimize2, X } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { Icon, IconButton, type IconType } from './controls';
import { clamp, cx, startDrag, useEvent } from './lib';
import { useTokenPx } from './theme';

/* ── Panel ─────────────────────────────────────────────────────────────── */
export interface PanelProps {
  title: string;
  icon?: IconType;
  /** Zähler neben dem Titel */
  count?: number;
  /** Pulsierender Punkt: Inhalt wird gerade wirklich live aktualisiert */
  live?: boolean;
  /** Zusatz neben dem Titel, etwa Zeitstempel oder Status */
  meta?: ReactNode;
  /** Eigene Schaltflächen links von Abdocken, Maximieren, Ausblenden */
  actions?: ReactNode;
  toolbar?: ReactNode;
  footer?: ReactNode;
  maximized?: boolean;
  onMaximize?: () => void;
  onDetach?: () => void;
  onHide?: () => void;
  /** Innenabstand für Text; ohne: Inhalt bis an den Rand (Tabellen, Karte, Video) */
  padded?: boolean;
  /** false: Inhalt scrollt selbst (DataTable, VirtualList) */
  scroll?: boolean;
  onHeaderContextMenu?: (e: React.MouseEvent) => void;
  className?: string;
  children: ReactNode;
}

export function Panel({ title, icon, count, live, meta, actions, toolbar, footer, maximized, onMaximize, onDetach, onHide, padded, scroll = true, onHeaderContextMenu, className, children }: PanelProps) {
  const t = useT();
  const id = useId();
  return (
    <section className={cx('ui-panel', maximized && 'is-max', className)} aria-labelledby={id}>
      <header className="ui-panel-head" onContextMenu={onHeaderContextMenu} onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest('button,input')) onMaximize?.(); }}>
        {icon && <Icon icon={icon} />}
        <h2 id={id}>{title}</h2>
        {(live || count !== undefined) && (
          <span className={cx('ui-panel-count', live && 'is-live')}>
            {live && <i className="ui-dot is-live" aria-label={t('live', 'live')} role="img" />}
            {count !== undefined && fmtNum(count)}
          </span>
        )}
        {meta && <span className="ui-panel-meta">{meta}</span>}
        <span className="ui-spacer" />
        {actions}
        {onDetach && <IconButton icon={ExternalLink} label={t('In eigenes Fenster lösen', 'Detach to window')} onClick={onDetach} />}
        {onMaximize && <IconButton icon={maximized ? Minimize2 : Maximize2} label={maximized ? t('Verkleinern', 'Restore') : t('Maximieren', 'Maximise')} onClick={onMaximize} />}
        {onHide && <IconButton icon={EyeOff} label={t('Ausblenden', 'Hide')} onClick={onHide} />}
      </header>
      {toolbar && <div className="ui-panel-toolbar">{toolbar}</div>}
      <div className={cx('ui-panel-body', padded && 'is-padded', scroll && 'is-scroll')}>{children}</div>
      {footer && <footer className="ui-panel-foot">{footer}</footer>}
    </section>
  );
}

export interface SectionProps { title: string; count?: number; actions?: ReactNode; open?: boolean; onToggle?: (open: boolean) => void; defaultOpen?: boolean; icon?: IconType; children: ReactNode }
/** Auf- und zuklappbarer Abschnitt (Ebenenkategorien, Inspektoren). Mit `open` gesteuert, sonst eigener Zustand. */
export function Section({ title, count, actions, open, onToggle, defaultOpen = true, icon, children }: SectionProps) {
  const [own, setOwn] = useState(defaultOpen);
  const id = useId();
  const on = open ?? own;
  return (
    <section className="ui-section">
      <div className="ui-section-head">
        <button type="button" aria-expanded={on} aria-controls={id} onClick={() => { setOwn(!on); onToggle?.(!on); }}>
          <Icon icon={on ? ChevronDown : ChevronRight} size="sm" />
          {icon && <Icon icon={icon} size="sm" />}
          <span>{title}</span>
          {count !== undefined && <span className="ui-count">{fmtNum(count)}</span>}
        </button>
        {actions}
      </div>
      <div id={id} hidden={!on}>{children}</div>
    </section>
  );
}

/* ── Splitter ──────────────────────────────────────────────────────────── */
export interface SplitItem {
  id: string;
  /** Mindestgröße in px bei Skalierung 1 */
  min?: number;
  /** Anteil beim Start und nach dem Zurücksetzen, Summe beliebig. Standard 1 */
  share?: number;
  node: ReactNode;
}
export interface SplitProps {
  /** row: nebeneinander · column: übereinander */
  direction: 'row' | 'column';
  items: SplitItem[];
  /** Gespeicherte Anteile (PanelState.sizes), fehlende kommen aus share */
  sizes?: Record<string, number>;
  /** Nach dem Loslassen oder einer Taste, mit den Anteilen aller Einträge (Summe 1) */
  onSizes?: (sizes: Record<string, number>) => void;
  /** Nur diesen Eintrag zeigen. Die übrigen bleiben eingehängt, aber unsichtbar. */
  maximized?: string | null;
  className?: string;
}

/**
 * Teilt die Fläche auf beliebig viele Einträge auf. Am Griff: ziehen, Pfeiltasten (mit Umschalt größer),
 * Pos1/Ende; Doppelklick oder Eingabetaste setzt die beiden Nachbarn zurück.
 */
export function Split({ direction, items, sizes, onSizes, maximized, className }: SplitProps) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Record<string, number> | null>(null);
  const row = direction === 'row';
  const raw = items.map((i) => draft?.[i.id] ?? sizes?.[i.id] ?? i.share ?? 1);
  const sum = raw.reduce((a, b) => a + b, 0) || 1;
  const shares = raw.map((s) => s / sum);
  const max = maximized && items.some((i) => i.id === maximized) ? maximized : null;

  const measure = () => {
    const els = [...(root.current?.children ?? [])].filter((e) => e.classList.contains('ui-split-item')) as HTMLElement[];
    return els.map((e) => (row ? e.offsetWidth : e.offsetHeight));
  };
  const asRecord = (s: number[]) => Object.fromEntries(items.map((i, n) => [i.id, s[n]]));
  /** Verschiebt die Grenze zwischen i und i+1 um `delta` px, ausgehend von gemessenen Größen. */
  const shift = (px: number[], i: number, delta: number) => {
    const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--scale')) || 1;
    const pair = px[i] + px[i + 1];
    const lo = (items[i].min ?? 80) * scale;
    const hi = pair - (items[i + 1].min ?? 80) * scale;
    const first = lo > hi ? pair / 2 : clamp(px[i] + delta, lo, hi);
    const total = px.reduce((a, b) => a + b, 0) || 1;
    return asRecord(px.map((p, n) => (n === i ? first : n === i + 1 ? pair - first : p) / total));
  };
  const commit = (next: Record<string, number>) => { setDraft(onSizes ? null : next); onSizes?.(next); };
  const reset = (i: number) => {
    const a = items[i].share ?? 1;
    const b = items[i + 1].share ?? 1;
    const pair = shares[i] + shares[i + 1];
    commit(asRecord(shares.map((s, n) => (n === i ? (pair * a) / (a + b) : n === i + 1 ? (pair * b) / (a + b) : s))));
  };
  const onPointerDown = (e: React.PointerEvent, i: number) => {
    const px = measure();
    let last: Record<string, number> | null = null;
    startDrag(e, row ? 'col-resize' : 'row-resize', (dx, dy) => { last = shift(px, i, row ? dx : dy); setDraft(last); }, () => { if (last) commit(last); });
  };
  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    const back = row ? 'ArrowLeft' : 'ArrowUp';
    const fwd = row ? 'ArrowRight' : 'ArrowDown';
    const px = measure();
    const unit = e.shiftKey ? 64 : 16;
    if (e.key === back) commit(shift(px, i, -unit));
    else if (e.key === fwd) commit(shift(px, i, unit));
    else if (e.key === 'Home') commit(shift(px, i, -1e6));
    else if (e.key === 'End') commit(shift(px, i, 1e6));
    else if (e.key === 'Enter') reset(i);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div ref={root} className={cx('ui-split', `is-${direction}`, className)}>
      {items.map((item, i) => (
        <Fragment key={item.id}>
          <div className="ui-split-item" style={{ flexGrow: max ? 1 : shares[i], display: max && max !== item.id ? 'none' : undefined }}>{item.node}</div>
          {i < items.length - 1 && !max && (
            <div
              role="separator" tabIndex={0} aria-orientation={row ? 'vertical' : 'horizontal'} aria-label={t('Bereichsgröße ändern', 'Resize area')}
              aria-valuenow={Math.round((shares[i] / (shares[i] + shares[i + 1])) * 100)} aria-valuemin={0} aria-valuemax={100}
              className="ui-splitter" onPointerDown={(e) => onPointerDown(e, i)} onDoubleClick={() => reset(i)} onKeyDown={(e) => onKeyDown(e, i)}
            ><i /></div>
          )}
        </Fragment>
      ))}
    </div>
  );
}

/* ── Schwebendes Fenster ───────────────────────────────────────────────── */
/** Bezugsfläche der Fenster: füllt das nächste positionierte Elternelement, lässt Klicks daneben durch. */
export const WindowLayer = ({ children }: { children: ReactNode }) => <div className="ui-window-layer">{children}</div>;

/** x, y in px der WindowLayer; w, h in px bei Skalierung 1, das Fenster wächst mit der Oberfläche */
export interface WindowRect { x: number; y: number; w: number; h?: number }
export interface FloatingWindowProps {
  title: string;
  subtitle?: string;
  icon?: IconType;
  /** h weglassen: Höhe folgt dem Inhalt */
  rect: WindowRect;
  z?: number;
  /** telemetry: schwarzer Grund, dunkelblau-graue Kopfzeile (Flugzeug, Schiff) */
  tone?: 'default' | 'telemetry';
  minW?: number; minH?: number;
  /** Nach dem Loslassen, also einmal je Vorgang */
  onRect?: (r: WindowRect) => void;
  onFocus?: () => void;
  onClose: () => void;
  actions?: ReactNode;
  footer?: ReactNode;
  padded?: boolean;
  children: ReactNode;
}

const EDGES = ['e', 's', 'w', 'se', 'sw'] as const;

/**
 * Nicht modales Fenster innerhalb von <WindowLayer>. Bleibt immer vollständig greifbar im Sichtbereich.
 * Tastatur auf der Titelzeile: Pfeile verschieben, Alt+Pfeile ändern die Größe, Entf schließt.
 */
export function FloatingWindow({ title, subtitle, icon, rect, z, tone = 'default', minW: minWidth = 220, minH: minHeight = 96, onRect, onFocus, onClose, actions, footer, padded, children }: FloatingWindowProps) {
  const t = useT();
  const ref = useRef<HTMLElement>(null);
  const id = useId();
  const unit = useTokenPx('--u') || 1;
  const minW = minWidth * unit;
  const minH = minHeight * unit;
  const scaled = (r: WindowRect, k: number): WindowRect => ({ ...r, w: r.w * k, h: r.h === undefined ? undefined : r.h * k });
  const [draft, setDraft] = useState<WindowRect | null>(null); // in echten px
  const [bounds, setBounds] = useState<{ w: number; h: number } | null>(null);
  const [auto, setAuto] = useState(0);

  useLayoutEffect(() => {
    const el = ref.current;
    const layer = el?.offsetParent as HTMLElement | null;
    if (!el || !layer) return;
    const read = () => { setBounds({ w: layer.clientWidth, h: layer.clientHeight }); setAuto(el.offsetHeight); };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(layer);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fit = (r: WindowRect): WindowRect => {
    if (!bounds) return r;
    const w = clamp(r.w, Math.min(minW, bounds.w), bounds.w);
    const h = r.h === undefined ? undefined : clamp(r.h, Math.min(minH, bounds.h), bounds.h);
    return { x: clamp(r.x, 0, bounds.w - w), y: clamp(r.y, 0, bounds.h - Math.min(h ?? auto, bounds.h)), w, h };
  };
  const now = fit(draft ?? scaled(rect, unit));
  const commit = (r: WindowRect) => { const f = fit(r); setDraft(onRect ? null : f); onRect?.(scaled(f, 1 / unit)); };

  const resized = (from: WindowRect, edge: string, dx: number, dy: number): WindowRect => {
    const h0 = from.h ?? auto;
    const right = from.x + from.w;
    const w = edge.includes('e') ? clamp(from.w + dx, minW, (bounds?.w ?? 1e5) - from.x) : edge.includes('w') ? clamp(from.w - dx, minW, right) : from.w;
    return {
      w, x: edge.includes('w') ? right - w : from.x, y: from.y,
      h: edge.includes('s') ? clamp(h0 + dy, minH, (bounds?.h ?? 1e5) - from.y) : from.h,
    };
  };
  const drag = (e: React.PointerEvent, cursor: string, calc: (dx: number, dy: number) => WindowRect) => {
    let last: WindowRect | null = null;
    startDrag(e, cursor, (dx, dy) => { last = fit(calc(dx, dy)); setDraft(last); }, () => { if (last) commit(last); });
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    const d = e.shiftKey ? 48 : 12;
    const dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0;
    const dy = e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0;
    if (dx || dy) commit(e.altKey ? resized(now, dy ? 's' : 'e', dx, dy) : { ...now, x: now.x + dx, y: now.y + dy });
    else if (e.key === 'Delete') onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <section
      ref={ref} role="dialog" aria-labelledby={id} className={cx('ui-window', `is-${tone}`, !bounds && 'is-measuring')}
      style={{ left: now.x, top: now.y, width: now.w, height: now.h, zIndex: z }}
      onPointerDownCapture={onFocus} onFocusCapture={(e) => { if (!ref.current?.contains(e.relatedTarget)) onFocus?.(); }}
    >
      <header
        className="ui-window-head" tabIndex={0} role="group" aria-label={t(`Fenster ${title}. Pfeiltasten verschieben, Alt mit Pfeiltasten ändert die Größe.`, `Window ${title}. Arrow keys move, Alt with arrow keys resizes.`)}
        onKeyDown={onKeyDown}
        onPointerDown={(e) => { if (!(e.target as HTMLElement).closest('button,input,a')) drag(e, 'grabbing', (dx, dy) => ({ ...now, x: now.x + dx, y: now.y + dy })); }}
      >
        {icon && <Icon icon={icon} />}
        <h2 id={id}>{title}{subtitle && <small>{subtitle}</small>}</h2>
        {actions}
        <IconButton icon={X} size="sm" label={t('Fenster schließen', 'Close window')} onClick={onClose} />
      </header>
      <div className={cx('ui-window-body', padded && 'is-padded')}>{children}</div>
      {footer && <footer className="ui-window-foot">{footer}</footer>}
      {EDGES.map((edge) => (
        <i key={edge} aria-hidden className={`ui-window-edge is-${edge}`} onPointerDown={(e) => drag(e, edge === 's' ? 'ns-resize' : edge.length > 1 ? (edge === 'se' ? 'nwse-resize' : 'nesw-resize') : 'ew-resize', (dx, dy) => resized(now, edge, dx, dy))} />
      ))}
    </section>
  );
}

/* ── Virtualisierte Liste ──────────────────────────────────────────────── */
export { VirtualList, type VirtualListProps } from './virtual-list';

/** Beobachtet, ob ein Element sichtbar ist. Für Player und Animationen, die sonst pausieren sollen. */
export function useVisible<T extends HTMLElement>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  const update = useEvent((v: boolean) => setVisible(v));
  useEffect(() => {
    if (!ref.current) return;
    const io = new IntersectionObserver(([e]) => update(e.isIntersecting), { threshold: 0.05 });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [update]);
  return [ref, visible];
}

/** Überlagerung auf der Karte: undurchsichtig schwarz, dünner Rahmen. */
export const MapPanel = ({ children, className, style, label }: { children: ReactNode; className?: string; style?: CSSProperties; label?: string }) => (
  <div className={cx('ui-map-panel', className)} style={style} role={label ? 'group' : undefined} aria-label={label}>{children}</div>
);
