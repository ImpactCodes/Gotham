import { useRef, useState, type ComponentType, type CSSProperties, type ReactNode, type Ref } from 'react';
import { ChevronDown, Info, LoaderCircle, Lock, Plus, Star, TriangleAlert, X, ZoomIn } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { clamp, cx, rovingIndex, useEvent, type Placement } from './lib';
import { Tooltip } from './overlay';

export type IconType = ComponentType<any>;
export type Size = 'sm' | 'md' | 'lg';

/* ── Symbol und Taste ──────────────────────────────────────────────────── */
export const Icon = ({ icon: I, size = 'md', className, color }: { icon: IconType; size?: 'sm' | 'md' | 'lg' | 'xl'; className?: string; color?: string }) => (
  <I className={cx('ui-icon', `is-${size}`, className)} strokeWidth={1.75} aria-hidden style={color ? { color } : undefined} />
);

const ARROWS = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' };
const KEY_DE: Record<string, string> = { ...ARROWS, Ctrl: 'Strg', Shift: 'Umschalt', Escape: 'Esc', Delete: 'Entf', Insert: 'Einfg', Home: 'Pos1', End: 'Ende', PageUp: 'Bild auf', PageDown: 'Bild ab', Space: 'Leertaste' };
const KEY_EN: Record<string, string> = { ...ARROWS, Escape: 'Esc', Delete: 'Del', Insert: 'Ins', PageUp: 'PgUp', PageDown: 'PgDn' };

/** Tastenkürzel, Schreibweise 'Ctrl+Shift+F'. */
export function Kbd({ keys }: { keys: string }) {
  const t = useT();
  const map = t.locale === 'de-DE' ? KEY_DE : KEY_EN;
  return <kbd className="ui-kbd">{keys.split('+').map((k) => map[k] ?? k).join('+')}</kbd>;
}

/* ── Schaltflächen ─────────────────────────────────────────────────────── */
interface ButtonBase extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  ref?: Ref<HTMLButtonElement>;
  size?: Size;
  loading?: boolean;
  /** Umschalter: setzt aria-pressed und die grüne Umrandung */
  active?: boolean;
  /** Tastenkürzel, erscheint im Tooltip */
  shortcut?: string;
  'data-autofocus'?: string;
}
export interface ButtonProps extends ButtonBase {
  variant?: 'default' | 'primary' | 'danger' | 'ghost' | 'ai';
  icon?: IconType;
  /** Pfeil nach unten: öffnet ein Menü */
  caret?: boolean;
  tooltip?: ReactNode;
  children?: ReactNode;
}

const guard = (off: boolean | undefined, onClick?: React.MouseEventHandler<HTMLButtonElement>) => (e: React.MouseEvent<HTMLButtonElement>) => {
  if (!off) return onClick?.(e);
  e.preventDefault();
  e.stopPropagation();
};

/** Gesperrte Schaltflächen bleiben fokussierbar (aria-disabled), damit der Tooltip den Grund nennen kann. */
export function Button({ variant = 'default', size = 'md', icon, caret, loading, active, disabled, tooltip, shortcut, className, children, onClick, type = 'button', ...rest }: ButtonProps) {
  const off = disabled || loading;
  const button = (
    <button
      type={type}
      {...rest}
      className={cx('ui-btn', `is-${variant}`, `is-${size}`, active && 'is-active', className)}
      aria-pressed={active}
      aria-disabled={off || undefined}
      aria-busy={loading || undefined}
      onClick={guard(off, onClick)}
    >
      {loading ? <Icon icon={LoaderCircle} className="ui-spin" /> : icon && <Icon icon={icon} />}
      {children != null && <span className="ui-btn-label">{children}</span>}
      {caret && <Icon icon={ChevronDown} size="sm" />}
    </button>
  );
  return tooltip || shortcut ? <Tooltip content={tooltip ?? children} shortcut={shortcut}>{button}</Tooltip> : button;
}

export interface IconButtonProps extends ButtonBase {
  icon: IconType;
  /** Pflicht: Name für Tooltip und Screenreader */
  label: string;
  variant?: 'ghost' | 'outline' | 'solid';
  tooltipPlacement?: Placement;
  danger?: boolean;
}

export function IconButton({ icon, label, variant = 'ghost', size = 'md', loading, active, disabled, shortcut, danger, tooltipPlacement, className, onClick, type = 'button', ...rest }: IconButtonProps) {
  const off = disabled || loading;
  return (
    <Tooltip content={label} shortcut={shortcut} placement={tooltipPlacement}>
      <button
        type={type}
        {...rest}
        aria-label={label}
        aria-pressed={active}
        aria-disabled={off || undefined}
        className={cx('ui-iconbtn', `is-${variant}`, `is-${size}`, active && 'is-active', danger && 'is-danger', className)}
        onClick={guard(off, onClick)}
      >
        <Icon icon={loading ? LoaderCircle : icon} size={size} className={loading ? 'ui-spin' : undefined} />
      </button>
    </Tooltip>
  );
}

/* ── Toggle-Chip (Ebenenmenü) ──────────────────────────────────────────── */
export interface ToggleChipProps {
  label: string;
  pressed: boolean;
  onChange: (on: boolean) => void;
  /** blocked: gesperrt oder Schlüssel fehlt · zoom: erst hineinzoomen · empty: geladen, nichts gefunden */
  status?: 'ok' | 'loading' | 'error' | 'blocked' | 'zoom' | 'empty';
  /** Grund in Worten, erscheint im Tooltip */
  statusText?: string;
  /** Im Kartenausschnitt sichtbar und insgesamt geladen */
  visible?: number;
  total?: number;
  /** Farbpunkt der Ebene, CSS-Wert oder var(--…) */
  color?: string;
  onInfo?: (anchor: HTMLElement) => void;
  favorite?: boolean;
  onFavorite?: (on: boolean) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

const CHIP_ICON: Record<string, IconType> = { loading: LoaderCircle, error: TriangleAlert, blocked: Lock, zoom: ZoomIn };

export function ToggleChip({ label, pressed, onChange, status = 'ok', statusText, visible, total, color, onInfo, favorite, onFavorite, onContextMenu }: ToggleChipProps) {
  const t = useT();
  const mark = CHIP_ICON[status];
  const count = !pressed || status === 'blocked' || total === undefined
    ? null
    : visible !== undefined && visible !== total ? `${fmtNum(visible)}/${fmtNum(total)}` : fmtNum(total);
  const chip = (
    <button type="button" className={cx('ui-chip', pressed && 'is-on', `st-${status}`)} aria-pressed={pressed} onClick={() => onChange(!pressed)}>
      {color && pressed && <i className="ui-dot" style={{ background: color }} />}
      <span className="ui-chip-label">{label}</span>
      {mark && <Icon icon={mark} size="sm" className={status === 'loading' ? 'ui-spin' : undefined} />}
    </button>
  );
  return (
    <span className="ui-chip-group" onContextMenu={onContextMenu}>
      {statusText ? <Tooltip content={statusText} placement="right">{chip}</Tooltip> : chip}
      {onInfo && (
        <button type="button" className="ui-chip-aux" aria-label={t(`Informationen zu ${label}`, `About ${label}`)} onClick={(e) => onInfo(e.currentTarget)}>
          <Icon icon={Info} size="sm" />
        </button>
      )}
      {onFavorite && (
        <button type="button" className={cx('ui-chip-aux', favorite && 'is-fav')} aria-pressed={!!favorite} aria-label={t(`${label} als Favorit`, `Favourite ${label}`)} onClick={() => onFavorite(!favorite)}>
          <Icon icon={Star} size="sm" />
        </button>
      )}
      {count !== null && <span className="ui-chip-count" title={t('sichtbar / geladen', 'visible / loaded')}>{count}</span>}
    </span>
  );
}

/* ── Tabs ──────────────────────────────────────────────────────────────── */
export interface TabItem { id: string; label: string; icon?: IconType; count?: number; closable?: boolean }
export interface TabsProps {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  /** workspace: Registerkarten unter der Navigation · line: Unterreiter in Panels und Dialogen */
  variant?: 'workspace' | 'line';
  label: string;
  onClose?: (id: string) => void;
  onAdd?: () => void;
  /** Doppelklick oder F2 */
  onRename?: (id: string, title: string) => void;
  /** Ziehen oder Strg+Umschalt+Pfeil */
  onMove?: (id: string, to: number) => void;
  onItemContextMenu?: (id: string, e: React.MouseEvent) => void;
  /** Präfix für aria-controls: das Panel bekommt die id `${panelId}-${tabId}` */
  panelId?: string;
  extra?: ReactNode;
}

export function Tabs({ items, value, onChange, variant = 'line', label, onClose, onAdd, onRename, onMove, onItemContextMenu, panelId, extra }: TabsProps) {
  const t = useT();
  const list = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const indexOf = useEvent((id: string) => items.findIndex((x) => x.id === id));
  const focusTab = (i: number) => list.current?.querySelectorAll<HTMLElement>('[role=tab]')[i]?.focus();

  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    const arrow = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (e.ctrlKey && e.shiftKey && onMove && arrow) {
      const to = clamp(i + arrow, 0, items.length - 1);
      e.preventDefault();
      e.stopPropagation();
      if (to !== i) { onMove(items[i].id, to); requestAnimationFrame(() => focusTab(to)); }
      return;
    }
    if (e.ctrlKey || e.altKey) return;
    if (e.key === 'Delete' && onClose && items[i].closable) { e.preventDefault(); onClose(items[i].id); return; }
    if (e.key === 'F2' && onRename) { e.preventDefault(); setEditing(items[i].id); return; }
    const next = rovingIndex(e.key, i, items.length);
    if (next === null) return;
    e.preventDefault();
    onChange(items[next].id);
    focusTab(next);
  };

  // Zeigerereignisse statt HTML-Drag-and-drop: WebView2 unter Tauri fängt natives Ziehen ab
  const drag = (e: React.PointerEvent, id: string) => {
    if (!onMove || e.button !== 0) return;
    const startX = e.clientX;
    let on = false;
    const move = (m: PointerEvent) => {
      on ||= Math.abs(m.clientX - startX) > 6;
      if (!on) return;
      const rects = [...(list.current?.querySelectorAll('.ui-tab') ?? [])].map((x) => x.getBoundingClientRect());
      const to = rects.findIndex((r) => m.clientX >= r.left && m.clientX < r.right);
      const from = indexOf(id);
      if (to < 0 || from < 0 || to === from) return;
      // Erst hinter der Mitte des Ziels tauschen, sonst springen ungleich breite Tabs hin und her
      const mid = (rects[to].left + rects[to].right) / 2;
      if (to > from ? m.clientX > mid : m.clientX < mid) onMove(id, to);
    };
    const end = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  };

  return (
    <div className={cx('ui-tabs', `is-${variant}`)}>
      <div ref={list} role="tablist" aria-label={label} className="ui-tablist">
        {items.map((it, i) => {
          const on = it.id === value;
          return (
            <div
              key={it.id} role="presentation" className={cx('ui-tab', on && 'is-on')} onPointerDown={(e) => drag(e, it.id)}
              onContextMenu={onItemContextMenu && ((e) => onItemContextMenu(it.id, e))}
              onAuxClick={(e) => { if (e.button === 1 && it.closable) onClose?.(it.id); }}
            >
              {editing === it.id ? (
                <input
                  className="ui-tab-edit" defaultValue={it.label} autoFocus aria-label={t('Name des Tabs', 'Tab name')}
                  size={Math.max(6, it.label.length)} onFocus={(e) => e.currentTarget.select()}
                  onBlur={(e) => { if (e.currentTarget.value.trim() !== it.label) onRename?.(it.id, e.currentTarget.value.trim()); setEditing(null); }}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Escape') e.currentTarget.value = it.label;
                    if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
                  }}
                />
              ) : (
                <button
                  type="button" role="tab" aria-selected={on} tabIndex={on ? 0 : -1} aria-controls={panelId && on ? `${panelId}-${it.id}` : undefined}
                  onClick={() => onChange(it.id)} onDoubleClick={onRename && (() => setEditing(it.id))} onKeyDown={(e) => onKeyDown(e, i)}
                >
                  {it.icon && <Icon icon={it.icon} size="sm" />}
                  <span>{it.label}</span>
                  {it.count !== undefined && <span className="ui-count">{fmtNum(it.count)}</span>}
                </button>
              )}
              {it.closable && onClose && (
                <button type="button" className="ui-tab-close" tabIndex={-1} aria-label={t(`${it.label} schließen`, `Close ${it.label}`)} onClick={() => onClose(it.id)}><Icon icon={X} size="sm" /></button>
              )}
            </div>
          );
        })}
      </div>
      {onAdd && <IconButton icon={Plus} size="sm" variant="outline" label={t('Neuer Tab', 'New tab')} onClick={onAdd} />}
      {extra}
    </div>
  );
}

/* ── Segmented ─────────────────────────────────────────────────────────── */
export interface SegmentedProps<V extends string> {
  options: { value: V; label: string; icon?: IconType; title?: string; disabled?: boolean }[];
  value: V;
  onChange: (v: V) => void;
  label: string;
  /** joined: eine Leiste (2D/3D, Zeitraum) · chips: einzelne Felder mit Umbruch (Sender, Regionen) */
  variant?: 'joined' | 'chips';
  /** critical: rote Füllung wie bei den Sendern der Referenz */
  tone?: 'accent' | 'critical';
  size?: 'sm' | 'md';
  iconOnly?: boolean;
}

export function Segmented<V extends string>({ options, value, onChange, label, variant = 'joined', tone = 'accent', size = 'md', iconOnly }: SegmentedProps<V>) {
  const ref = useRef<HTMLDivElement>(null);
  const selected = Math.max(0, options.findIndex((o) => o.value === value));
  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    let n = rovingIndex(e.key, i, options.length, 'both');
    if (n === null) return;
    e.preventDefault();
    const dir = e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'End' ? -1 : 1;
    for (let k = 0; k < options.length && options[n].disabled; k++) n = (n + dir + options.length) % options.length;
    onChange(options[n].value);
    (ref.current?.querySelectorAll('[role=radio]')[n] as HTMLElement)?.focus();
  };
  return (
    <div ref={ref} role="radiogroup" aria-label={label} className={cx('ui-seg', `is-${variant}`, `is-${tone}`, `is-${size}`)}>
      {options.map((o, i) => (
        <Tooltip key={o.value} content={o.title ?? (iconOnly ? o.label : null)}>
          <button
            type="button" role="radio" aria-checked={o.value === value} aria-label={iconOnly ? o.label : undefined} disabled={o.disabled}
            tabIndex={i === selected ? 0 : -1} onClick={() => onChange(o.value)} onKeyDown={(e) => onKeyDown(e, i)}
          >
            {o.icon && <Icon icon={o.icon} size={iconOnly ? 'md' : 'sm'} />}
            {!iconOnly && <span>{o.label}</span>}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}

/** Zeile mit Werkzeugen, bricht bei wenig Platz um. */
export const Toolbar = ({ label, children, className, style }: { label: string; children: ReactNode; className?: string; style?: CSSProperties }) => (
  <div role="toolbar" aria-label={label} className={cx('ui-toolbar', className)} style={style}>{children}</div>
);
export const Divider = () => <span className="ui-divider" aria-hidden />;
export const Spacer = () => <span className="ui-spacer" aria-hidden />;
