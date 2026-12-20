/** Einzeilige Reihe von Reitern (Sender, Regionen). Läuft seitlich, statt umzubrechen: Die Panels sind niedrig. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, Star } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { cx, Icon, Tooltip, type IconType } from '@/ui';
import { rovingIndex } from '@/ui/lib';

export interface StripItem {
  id: string;
  label: string;
  /** Voller Name und Hinweis für den Tooltip */
  title?: string;
  icon?: IconType;
  favorite?: boolean;
  /** Öffnet nur extern, wird in der App nicht abgespielt */
  external?: boolean;
  count?: number;
  disabled?: boolean;
}
export interface ChipStripProps {
  items: StripItem[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  /** critical: rote Füllung wie bei den Sendern der Vorlage */
  tone?: 'accent' | 'critical';
  onItemMenu?: (id: string, e: React.MouseEvent) => void;
  className?: string;
}

export function ChipStrip({ items, value, onChange, label, tone = 'accent', onItemMenu, className }: ChipStripProps) {
  const t = useT();
  const list = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ left: false, right: false });

  const measure = () => {
    const el = list.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdge((old) => (old.left === left && old.right === right ? old : { left, right }));
  };
  useLayoutEffect(measure);
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // Das Mausrad läuft hier seitlich; ohne Überlauf bleibt es beim umgebenden Bereich
    const wheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { ro.disconnect(); el.removeEventListener('wheel', wheel); };
  }, []);
  // Den gewählten Reiter im Bild halten, auch wenn er über ein Kürzel oder die Palette gewechselt wurde
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [value, items.length]);

  const page = (dir: 1 | -1) => list.current?.scrollBy({ left: dir * list.current.clientWidth * 0.7, behavior: 'smooth' });
  const selected = Math.max(0, items.findIndex((i) => i.id === value));
  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    let n = rovingIndex(e.key, i, items.length);
    if (n === null) return;
    e.preventDefault();
    const dir = e.key === 'ArrowLeft' || e.key === 'End' ? -1 : 1;
    for (let k = 0; k < items.length && items[n].disabled; k++) n = (n + dir + items.length) % items.length;
    onChange(items[n].id);
    list.current?.querySelectorAll<HTMLElement>('[role=tab]')[n]?.focus();
  };

  return (
    <div className={cx('md-strip', `is-${tone}`, className)}>
      {edge.left && (
        <button type="button" className="md-strip-edge is-left" tabIndex={-1} aria-label={t('Zurückblättern', 'Scroll back')} onClick={() => page(-1)}><Icon icon={ChevronLeft} size="sm" /></button>
      )}
      <div ref={list} role="tablist" aria-label={label} className="md-strip-list" onScroll={measure}>
        {items.map((it, i) => (
          <Tooltip key={it.id} content={it.title}>
            <button
              type="button" role="tab" aria-selected={it.id === value} tabIndex={i === selected ? 0 : -1} disabled={it.disabled}
              className={cx('md-chip', it.external && 'is-external')} data-id={it.id}
              onClick={() => onChange(it.id)} onKeyDown={(e) => onKeyDown(e, i)}
              onContextMenu={onItemMenu && ((e) => onItemMenu(it.id, e))}
            >
              {it.favorite && <Icon icon={Star} size="sm" className="md-chip-fav" />}
              {it.icon && <Icon icon={it.icon} size="sm" />}
              <span>{it.label}</span>
              {it.count !== undefined && <span className="md-chip-count">{fmtNum(it.count)}</span>}
              {it.external && <Icon icon={ExternalLink} size="sm" className="md-chip-ext" />}
            </button>
          </Tooltip>
        ))}
      </div>
      {edge.right && (
        <button type="button" className="md-strip-edge is-right" tabIndex={-1} aria-label={t('Weiterblättern', 'Scroll on')} onClick={() => page(1)}><Icon icon={ChevronRight} size="sm" /></button>
      )}
    </div>
  );
}
