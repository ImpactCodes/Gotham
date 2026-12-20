import { useCallback, useRef, useState, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { clamp, cx, useEvent } from './lib';

export interface VirtualListProps<T> {
  items: readonly T[];
  getId: (item: T) => string;
  renderItem: (item: T, state: { active: boolean; index: number }) => ReactNode;
  label: string;
  /** Geschätzte Höhe in px, die echte wird gemessen */
  estimate?: number;
  /** Eingabetaste oder Klick */
  onOpen?: (item: T) => void;
  onContextMenu?: (item: T, e: React.MouseEvent) => void;
  /** Wird kurz vor dem Ende einmal je Länge aufgerufen */
  onEndReached?: () => void;
  /** Steht am Ende der Liste, etwa „Weitere laden“ oder ein Ladehinweis */
  footer?: ReactNode;
  className?: string;
}

/** Lange Listen mit unterschiedlich hohen Einträgen (Meldungen, Treffer). Tabellarische Daten gehören in DataTable. */
export function VirtualList<T>({ items, getId, renderItem, label, estimate = 64, onOpen, onContextMenu, onEndReached, footer, className }: VirtualListProps<T>) {
  const scroller = useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const seen = useRef(-1);
  const active = activeId === null ? -1 : items.findIndex((i) => getId(i) === activeId);
  const end = useEvent(() => {
    if (!onEndReached || seen.current === items.length) return;
    seen.current = items.length;
    onEndReached();
  });
  const idOf = useEvent(getId);
  const itemKey = useCallback((i: number) => idOf(items[i]), [items, idOf]);
  const v = useVirtualizer({
    count: items.length, getScrollElement: () => scroller.current, estimateSize: () => estimate, overscan: 6,
    getItemKey: itemKey,
    onChange: (inst) => { if ((inst.range?.endIndex ?? 0) >= items.length - 5 && items.length) end(); },
  });
  const go = (i: number) => {
    if (!items.length) return;
    const n = clamp(i, 0, items.length - 1);
    setActiveId(getId(items[n]));
    v.scrollToIndex(n);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'ArrowDown') go(active + 1);
    else if (e.key === 'ArrowUp') go(active < 0 ? 0 : active - 1);
    else if (e.key === 'PageDown') go(active + 8);
    else if (e.key === 'PageUp') go(active - 8);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
    else if (e.key === 'Enter' && active >= 0) onOpen?.(items[active]);
    else return;
    e.preventDefault();
  };
  return (
    <div ref={scroller} className={cx('ui-vlist', className)} role="list" aria-label={label} tabIndex={0} onKeyDown={onKeyDown}>
      <div style={{ height: v.getTotalSize(), position: 'relative' }}>
        {v.getVirtualItems().map((row) => {
          const item = items[row.index];
          return (
            <div
              key={row.key} role="listitem" data-index={row.index} ref={v.measureElement} aria-setsize={items.length} aria-posinset={row.index + 1}
              className={cx('ui-vlist-item', row.index === active && 'is-active', onOpen && 'is-clickable')} style={{ transform: `translateY(${row.start}px)` }}
              onClick={(e) => { setActiveId(getId(item)); if (!(e.target as HTMLElement).closest('button,a,input')) onOpen?.(item); }}
              onContextMenu={onContextMenu && ((e) => { setActiveId(getId(item)); onContextMenu(item, e); })}
            >
              {renderItem(item, { active: row.index === active, index: row.index })}
            </div>
          );
        })}
      </div>
      {footer}
    </div>
  );
}
