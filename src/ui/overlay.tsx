import { cloneElement, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight, CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';
import { tr, useT } from '@/core/i18n';
import { openMenu, useMenu, useToasts, type MenuItem, type Toast } from '@/core/store';
import { cx, focusables, useEvent, useLayer, usePlaced, type AnchorRect, type Placement } from './lib';
import { Button, Icon, IconButton, Kbd, type IconType } from './controls';

const portal = (node: ReactNode) => createPortal(node, document.body);

/* ── Tooltip ───────────────────────────────────────────────────────────── */
let lastShown = 0;

export interface TooltipProps {
  content: ReactNode;
  /** Tastenkürzel, zum Beispiel 'Ctrl+K' */
  shortcut?: string;
  placement?: Placement;
  /** Genau ein Element, das DOM-Ereignisse und aria-Attribute weiterreicht */
  children: ReactElement<any>;
}

export function Tooltip({ content, shortcut, placement = 'bottom', children }: TooltipProps) {
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hide = () => {
    clearTimeout(timer.current);
    if (anchor) lastShown = Date.now();
    setAnchor(null);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  if (content == null || content === '') return children;
  const p = children.props;
  const chain = (own: (e: any) => void, theirs?: (e: any) => void) => (e: any) => { own(e); theirs?.(e); };
  const child = cloneElement(children, {
    'aria-describedby': anchor && content !== p['aria-label'] ? cx(p['aria-describedby'], id) : p['aria-describedby'],
    onPointerEnter: chain((e) => {
      if (e.pointerType === 'touch') return;
      const el = e.currentTarget as HTMLElement;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setAnchor(el), Date.now() - lastShown < 300 ? 60 : 420);
    }, p.onPointerEnter),
    onPointerLeave: chain(hide, p.onPointerLeave),
    onPointerDown: chain(hide, p.onPointerDown),
    onFocus: chain((e) => { if ((e.currentTarget as HTMLElement).matches(':focus-visible')) setAnchor(e.currentTarget); }, p.onFocus),
    onBlur: chain(hide, p.onBlur),
    onKeyDown: chain((e) => { if (e.key === 'Escape') hide(); }, p.onKeyDown),
  });
  return (
    <>
      {child}
      {anchor && portal(<TooltipBubble id={id} anchor={anchor} placement={placement} content={content} shortcut={shortcut} />)}
    </>
  );
}

function TooltipBubble({ id, anchor, placement, content, shortcut }: { id: string; anchor: HTMLElement; placement: Placement; content: ReactNode; shortcut?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const style = usePlaced(ref, () => anchor.getBoundingClientRect(), placement, 5);
  return (
    <div ref={ref} id={id} role="tooltip" className="ui-tooltip" style={style}>
      <span>{content}</span>
      {shortcut && <Kbd keys={shortcut} />}
    </div>
  );
}

/* ── Popover ───────────────────────────────────────────────────────────── */
export interface PopoverProps {
  anchor: () => Element | AnchorRect | null | undefined;
  onClose: () => void;
  placement?: Placement;
  /** Breite mindestens wie der Anker */
  matchWidth?: boolean;
  label?: string;
  role?: string;
  className?: string;
  /** Erstes bedienbares Element fokussieren (Standard) */
  autoFocus?: boolean;
  children: ReactNode;
}

/** Frei befüllbare Fläche am Anker. Schließt bei Escape und Klick daneben und gibt den Fokus zurück. */
export function Popover({ anchor, onClose, placement = 'bottom-start', matchWidth, label, role = 'dialog', className, autoFocus = true, children }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const element = () => { const a = anchor(); return a instanceof Element ? a : null; };
  const rect = () => { const a = anchor(); return a instanceof Element ? a.getBoundingClientRect() : a; };
  const style: CSSProperties = usePlaced(ref, rect, placement, 3);
  useLayer(true, ref, onClose, { anchor: element });
  useFocusReturn(ref, autoFocus);
  return portal(
    <div
      ref={ref} role={role} aria-label={label} tabIndex={-1}
      className={cx('ui-popover', className)}
      style={{ ...style, minWidth: matchWidth ? element()?.getBoundingClientRect().width : undefined }}
      onContextMenu={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
  );
}

function useFocusReturn(ref: RefObject<HTMLElement | null>, autoFocus = true) {
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = ref.current;
    let frame = 0;
    if (autoFocus) {
      // Erst nach der Platzierung: unsichtbare Elemente nehmen keinen Fokus an
      frame = requestAnimationFrame(() => {
        if (!el || el.contains(document.activeElement)) return;
        (el.querySelector<HTMLElement>('[data-autofocus]') ?? focusables(el)[0] ?? el).focus({ preventScroll: true });
      });
    }
    return () => {
      cancelAnimationFrame(frame);
      const now = document.activeElement;
      if (!now || now === document.body || el?.contains(now)) before?.focus?.({ preventScroll: true });
    };
  }, [ref, autoFocus]);
}

/* ── Menü ──────────────────────────────────────────────────────────────── */
const usable = (i: MenuItem) => !i.separator && !i.disabled;

function MenuList({ items, anchor, placement, onCloseAll, onBack, label, anchorEl }: {
  items: MenuItem[]; anchor: () => AnchorRect | null | undefined; placement: Placement;
  onCloseAll: () => void; onBack?: () => void; label?: string; anchorEl?: () => Element | null | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [sub, setSub] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const typed = useRef({ text: '', at: 0 });
  const style = usePlaced(ref, anchor, placement, onBack ? -2 : 2);
  useLayer(true, ref, (why) => (why === 'escape' && onBack ? onBack() : onCloseAll()), { anchor: anchorEl });
  useFocusReturn(ref);
  useEffect(() => () => clearTimeout(timer.current), []);

  const nodes = () => [...(ref.current?.children ?? [])] as HTMLElement[];
  const focusAt = (i: number) => nodes()[i]?.focus();
  const step = (from: number, dir: 1 | -1) => {
    for (let n = 1; n <= items.length; n++) {
      const i = (from + dir * n + items.length * (n + 1)) % items.length;
      if (usable(items[i])) return focusAt(i);
    }
  };
  const activate = (item: MenuItem, i: number) => {
    if (!usable(item)) return;
    if (item.items) return setSub(i);
    onCloseAll();
    item.run?.();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const i = nodes().indexOf(document.activeElement as HTMLElement);
    const item = items[i];
    if (e.key === 'ArrowDown') step(i, 1);
    else if (e.key === 'ArrowUp') step(i < 0 ? items.length : i, -1);
    else if (e.key === 'Home') step(-1, 1);
    else if (e.key === 'End') step(items.length, -1);
    else if (e.key === 'ArrowRight') { if (item?.items && usable(item)) setSub(i); }
    else if (e.key === 'ArrowLeft') onBack?.();
    else if (e.key === 'Enter' || e.key === ' ') { if (item) activate(item, i); }
    else if (e.key === 'Tab') onCloseAll();
    else if (e.key.length === 1 && !e.ctrlKey && !e.altKey) {
      const s = typed.current;
      s.text = Date.now() - s.at < 600 ? s.text + e.key.toLowerCase() : e.key.toLowerCase();
      s.at = Date.now();
      const match = (x: MenuItem) => usable(x) && !!x.label?.toLowerCase().startsWith(s.text);
      const after = items.findIndex((x, n) => n > i && match(x));
      focusAt(after >= 0 && s.text.length === 1 ? after : items.findIndex(match));
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return portal(
    <>
      <div ref={ref} role="menu" aria-label={label ?? tr('Menü', 'Menu')} tabIndex={-1} className="ui-menu" style={style} onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}>
        {items.map((item, i) =>
          item.separator ? (
            <div key={i} role="separator" className="ui-menu-sep" />
          ) : (
            <div
              key={i}
              role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={item.checked}
              aria-disabled={item.disabled || undefined}
              aria-haspopup={item.items ? 'menu' : undefined}
              aria-expanded={item.items ? sub === i : undefined}
              tabIndex={-1}
              className={cx('ui-menu-item', item.danger && 'is-danger', sub === i && 'is-open')}
              onClick={() => activate(item, i)}
              onPointerEnter={(e) => {
                if (!item.disabled) e.currentTarget.focus({ preventScroll: true });
                clearTimeout(timer.current);
                timer.current = setTimeout(() => setSub(item.items && !item.disabled ? i : null), 140);
              }}
            >
              <span className="ui-menu-icon">{item.checked ? <Icon icon={Check} size="sm" /> : item.icon ? <Icon icon={item.icon} /> : null}</span>
              <span className="ui-menu-label">{item.label}</span>
              {item.shortcut && <Kbd keys={item.shortcut} />}
              {item.items && <Icon icon={ChevronRight} size="sm" />}
            </div>
          ),
        )}
      </div>
      {sub !== null && items[sub]?.items && (
        <MenuList
          key={sub}
          items={items[sub].items!}
          label={items[sub].label}
          anchor={() => nodes()[sub]?.getBoundingClientRect()}
          placement="right-start"
          onCloseAll={onCloseAll}
          onBack={() => setSub(null)}
          anchorEl={() => nodes()[sub]}
        />
      )}
    </>,
  );
}

/** Stellt Kontextmenüs dar, die mit openMenu(event, items) aus core/store geöffnet werden. */
function ContextMenuHost() {
  const menu = useMenu((s) => s.menu);
  if (!menu?.items.length) return null;
  const { x, y } = menu;
  return (
    <MenuList
      key={`${x}:${y}`} items={menu.items} placement="bottom-start"
      anchor={() => ({ left: x, right: x, top: y, bottom: y })}
      onCloseAll={() => useMenu.setState({ menu: null })}
    />
  );
}

export interface MenuButtonProps {
  items: MenuItem[] | (() => MenuItem[]);
  label: string;
  icon?: IconType;
  /** Nur Symbol zeigen, `label` wird Tooltip */
  iconOnly?: boolean;
  variant?: 'default' | 'ghost' | 'primary';
  size?: 'sm' | 'md' | 'lg';
  placement?: Placement;
  disabled?: boolean;
}

/** Schaltfläche, die ein Menü öffnet. Gleiche Einträge wie das Kontextmenü. */
export function MenuButton({ items, label, icon, iconOnly, variant = 'default', size = 'md', placement = 'bottom-start', disabled }: MenuButtonProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const common = {
    ref, size, disabled,
    'aria-haspopup': 'menu' as const, 'aria-expanded': open,
    onClick: () => setOpen((o) => !o),
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'ArrowDown' && !open && !disabled) { e.preventDefault(); setOpen(true); } },
  };
  return (
    <>
      {iconOnly && icon ? <IconButton {...common} icon={icon} label={label} /> : <Button {...common} icon={icon} variant={variant} caret>{label}</Button>}
      {open && (
        <MenuList
          items={typeof items === 'function' ? items() : items} label={label} placement={placement}
          anchor={() => ref.current?.getBoundingClientRect()} anchorEl={() => ref.current}
          onCloseAll={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** Rechtsklick, Menütaste und Umschalt+F10 an einem Element: <div {...menuTrigger(() => items)}> */
export const menuTrigger = (items: () => MenuItem[]) => ({
  onContextMenu: (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const keyboard = e.button !== 2; // über die Tastatur ausgelöst
    openMenu({
      clientX: keyboard ? r.left + 8 : e.clientX, clientY: keyboard ? Math.min(r.bottom, r.top + 28) : e.clientY,
      preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation(),
    }, items());
  },
});

/* ── Dialog ────────────────────────────────────────────────────────────── */
export interface DialogProps {
  title: string;
  onClose: () => void;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  icon?: IconType;
  /** Erklärender Satz unter dem Titel */
  description?: ReactNode;
  footer?: ReactNode;
  /** false: kein Schließen über Escape, Hintergrund und Kreuz, etwa während eines Schreibvorgangs */
  dismissable?: boolean;
  role?: 'dialog' | 'alertdialog';
  children?: ReactNode;
}

/** Modaler Dialog mit Fokusfalle. Nur rendern, solange er offen ist. Startfokus: Element mit data-autofocus. */
export function Dialog({ title, onClose, size = 'md', icon, description, footer, dismissable = true, role = 'dialog', children }: DialogProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const close = useEvent(() => { if (dismissable) onClose(); });
  useLayer(true, ref, close, { modal: true });
  useFocusReturn(ref);
  const trap = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !ref.current?.contains(document.activeElement)) return;
    const list = focusables(ref.current);
    const first = list[0] ?? ref.current;
    const last = list.at(-1) ?? ref.current;
    const active = document.activeElement;
    if (e.shiftKey ? active === first || active === ref.current : active === last) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  };
  return portal(
    <div className="ui-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); close(); } }}>
      <div ref={ref} role={role} aria-modal="true" aria-labelledby={titleId} aria-describedby={description ? descId : undefined} tabIndex={-1} className={cx('ui-dialog', `is-${size}`)} onKeyDown={trap}>
        <header className="ui-dialog-head">
          {icon && <Icon icon={icon} size="lg" />}
          <h2 id={titleId}>{title}</h2>
          {dismissable && <IconButton icon={X} label={t('Schließen', 'Close')} shortcut="Escape" onClick={close} />}
        </header>
        {description && <p id={descId} className="ui-dialog-desc">{description}</p>}
        {children && <div className="ui-dialog-body">{children}</div>}
        {footer && <footer className="ui-dialog-foot">{footer}</footer>}
      </div>
    </div>,
  );
}

/* ── Rückfrage ─────────────────────────────────────────────────────────── */
export interface ConfirmOptions { title: string; text?: ReactNode; confirm: string; cancel?: string; danger?: boolean }
type Pending = ConfirmOptions & { resolve: (ok: boolean) => void };
let pending: Pending | null = null;
let notifyConfirm: (() => void) | null = null;

/** `if (await confirmDialog({ title, text, confirm: 'Löschen', danger: true })) …` Braucht <UiHost/>. */
export function confirmDialog(o: ConfirmOptions): Promise<boolean> {
  pending?.resolve(false);
  return new Promise((resolve) => { pending = { ...o, resolve }; notifyConfirm?.(); });
}

function ConfirmHost() {
  const t = useT();
  const [, render] = useState(0);
  useEffect(() => {
    notifyConfirm = () => render((n) => n + 1);
    return () => { notifyConfirm = null; };
  }, []);
  if (!pending) return null;
  const p = pending;
  const done = (ok: boolean) => { pending = null; render((n) => n + 1); p.resolve(ok); };
  return (
    <Dialog
      title={p.title} size="sm" role="alertdialog" icon={p.danger ? TriangleAlert : undefined} description={p.text} onClose={() => done(false)}
      footer={
        <>
          <Button onClick={() => done(false)} data-autofocus={p.danger ? '' : undefined}>{p.cancel ?? t('Abbrechen', 'Cancel')}</Button>
          <Button variant={p.danger ? 'danger' : 'primary'} onClick={() => done(true)} data-autofocus={p.danger ? undefined : ''}>{p.confirm}</Button>
        </>
      }
    />
  );
}

/* ── Meldungen ─────────────────────────────────────────────────────────── */
const TOAST_ICON: Record<Toast['tone'], IconType> = { info: Info, ok: CircleCheck, warn: TriangleAlert, error: CircleAlert };

function ToastHost() {
  const t = useT();
  const list = useToasts((s) => s.list);
  const close = (id: string) => useToasts.setState((s) => ({ list: s.list.filter((x) => x.id !== id) }));
  const render = (x: Toast) => (
    <div key={x.id} className={cx('ui-toast', `is-${x.tone}`)}>
      <Icon icon={TOAST_ICON[x.tone]} />
      <span className="ui-toast-text">{x.text}</span>
      {x.action && <Button size="sm" onClick={() => { close(x.id); x.action!.run(); }}>{x.action.label}</Button>}
      <IconButton icon={X} size="sm" label={t('Meldung schließen', 'Dismiss')} onClick={() => close(x.id)} />
    </div>
  );
  return portal(
    <div className="ui-toasts" role="region" aria-label={t('Meldungen', 'Notifications')}>
      <div aria-live="polite">{list.filter((x) => x.tone !== 'error').map(render)}</div>
      <div aria-live="assertive">{list.filter((x) => x.tone === 'error').map(render)}</div>
    </div>,
  );
}

/** Kontextmenü, Meldungen und Rückfragen. Genau einmal je Fenster einbinden. */
export function UiHost() {
  return <><ContextMenuHost /><ConfirmHost /><ToastHost /></>;
}
