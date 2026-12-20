import { memo, useCallback, useDeferredValue, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref, type RefObject } from 'react';
import {
  columnFacetingFeature, columnFilteringFeature, columnResizingFeature, columnSizingFeature, columnVisibilityFeature, createFacetedMinMaxValues,
  createFacetedRowModel, createFacetedUniqueValues, createFilteredRowModel, createSortedRowModel, globalFilteringFeature, rowSelectionFeature,
  rowSortingFeature, tableFeatures, useTable, type Column, type ColumnDef, type FilterFn, type SortFn,
} from '@tanstack/react-table';
import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, Columns3, Filter, RotateCcw, X } from 'lucide-react';
import { fmtDateTime, fmtNum } from '@/core/format';
import { locale, useT } from '@/core/i18n';
import { openMenu, type MenuItem } from '@/core/store';
import { Button, Icon, IconButton } from './controls';
import { EmptyState, ErrorState, LoadingState } from './data';
import { Checkbox, Field, NumberInput, OptionList, SearchField, TextInput } from './fields';
import { clamp, cx, startDrag, useEvent } from './lib';
import { Popover } from './overlay';
import { useTokenPx } from './theme';

/* ── Öffentliche Typen ─────────────────────────────────────────────────── */
export type CellValue = string | number | boolean | null | undefined | readonly string[];
export interface DataColumn<T> {
  id: string;
  header: string;
  /** Sortier-, Filter- und Suchwert. Zeiten als Epoch-Millisekunden, mehrere Schlagwörter als Array. */
  value: (row: T) => CellValue;
  /** Eigene Darstellung. Nie HTML aus fremden Quellen einsetzen. */
  cell?: (row: T) => ReactNode;
  /** Bestimmt Ausrichtung, Darstellung, Sortierung und Filter. enum: Auswahl mit Häufigkeiten. Standard text */
  type?: 'text' | 'number' | 'time' | 'enum';
  /** Text für Werte, bei enum auch im Filter */
  format?: (value: any) => string;
  width?: number;
  minWidth?: number;
  /** Nimmt übrigen Platz ein. Standard: letzte sichtbare Spalte */
  grow?: boolean;
  align?: 'start' | 'end' | 'center';
  mono?: boolean;
  sortable?: boolean;
  filterable?: boolean;
  searchable?: boolean;
  /** false: lässt sich nicht ausblenden */
  hideable?: boolean;
  /** Beim ersten Öffnen ausgeblendet */
  hidden?: boolean;
}

/** Speicherbarer Zustand der Tabelle */
export interface TableLayout {
  sorting: { id: string; desc: boolean }[];
  filters: { id: string; value: any }[];
  hidden: Record<string, boolean>;
  widths: Record<string, number>;
}
export interface DataTableHandle<T> {
  /** Zeilen nach Filter und Sortierung, etwa für den Export */
  rows(): T[];
  selected(): T[];
  scrollTo(id: string): void;
  focus(): void;
}
export interface DataTableProps<T> {
  ref?: Ref<DataTableHandle<T>>;
  /** Mit useMemo oder Modulkonstante stabil halten, ebenso `columns` */
  data: readonly T[];
  columns: readonly DataColumn<T>[];
  getId: (row: T) => string;
  label: string;
  /** Kontrollkästchen und Mehrfachauswahl */
  selectable?: boolean;
  selected?: readonly string[];
  onSelected?: (ids: string[]) => void;
  /** Aktive Zeile wechselt (Klick oder Pfeiltasten), für Detailansichten */
  onActive?: (row: T) => void;
  /** Eingabetaste oder Doppelklick */
  onOpen?: (row: T) => void;
  /** Rechtsklick und Umschalt+F10. `rows` ist die Auswahl, falls die Zeile dazugehört. */
  rowMenu?: (row: T, rows: T[]) => MenuItem[];
  /** Farbstreifen links, etwa nach Schweregrad oder Herkunft */
  rowTone?: (row: T) => string | null | undefined;
  /** Ungesicherte Angaben werden gestrichelt und kursiv gezeigt */
  rowUnconfirmed?: (row: T) => boolean;
  layout?: Partial<TableLayout>;
  onLayout?: (l: TableLayout) => void;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  emptyText?: string;
  /** Anzahl in der Quelle, wenn nicht alles geladen ist */
  total?: number;
  onEndReached?: () => void;
  /** Suchfeld, Filterleiste und Spaltenauswahl ausblenden */
  hideToolbar?: boolean;
  toolbar?: ReactNode;
  footer?: ReactNode;
}

/* ── Filter und Sortierung ─────────────────────────────────────────────── */
type Range = [from: number | null, to: number | null];
const hasRange = (v: unknown) => Array.isArray(v) && (v[0] != null || v[1] != null);
const rawFilter = (fn: (value: any, filter: any) => boolean, keep: (v: any) => boolean, resolve?: (v: any) => any): FilterFn<any, any> =>
  Object.assign((row: any, id: string, f: any) => fn(row.getValue(id), f), { autoRemove: (v: any) => !keep(v), resolveFilterValue: resolve });

const FILTERS: Record<NonNullable<DataColumn<any>['type']>, FilterFn<any, any>> = {
  text: rawFilter((v, f: string) => v != null && String(v).toLowerCase().includes(f), (v) => !!String(v ?? '').trim(), (v) => String(v).trim().toLowerCase()),
  number: rawFilter((v, [a, b]: Range) => v != null && (a == null || v >= a) && (b == null || v <= b), hasRange),
  time: rawFilter((v, [a, b]: Range) => v != null && (a == null || v >= a) && (b == null || v <= b), hasRange),
  enum: rawFilter((v, f: Set<string>) => (Array.isArray(v) ? v.some((x) => f.has(x)) : f.has(String(v ?? ''))), (v) => Array.isArray(v) && v.length > 0, (v) => new Set(v)),
};
const collators = new Map<string, Intl.Collator>();
const collator = () => {
  const l = locale();
  if (!collators.has(l)) collators.set(l, new Intl.Collator(l, { numeric: true, sensitivity: 'base' }));
  return collators.get(l)!;
};
const sortNumber: SortFn<any, any> = (a, b, id) => Number(a.getValue(id)) - Number(b.getValue(id));
const sortText: SortFn<any, any> = (a, b, id) => collator().compare(String(a.getValue(id)), String(b.getValue(id)));

const features = tableFeatures({
  columnFilteringFeature, globalFilteringFeature, filteredRowModel: createFilteredRowModel(),
  columnFacetingFeature, facetedRowModel: createFacetedRowModel(), facetedUniqueValues: createFacetedUniqueValues(), facetedMinMaxValues: createFacetedMinMaxValues(),
  rowSortingFeature, sortedRowModel: createSortedRowModel(),
  rowSelectionFeature, columnVisibilityFeature, columnSizingFeature, columnResizingFeature,
});
type Features = typeof features;

const isNumeric = (c: DataColumn<any>) => c.type === 'number' || c.type === 'time';
function show<T>(c: DataColumn<T>, row: T): ReactNode {
  if (c.cell) return c.cell(row);
  const v = c.value(row);
  if (v == null || v === '') return <span className="ui-faint">–</span>;
  if (c.format) return Array.isArray(v) ? v.map(c.format).join(', ') : c.format(v);
  if (c.type === 'time') return fmtDateTime(v as number);
  if (c.type === 'number') return fmtNum(v as number);
  return Array.isArray(v) ? v.join(', ') : String(v);
}

/* ── Zeile ─────────────────────────────────────────────────────────────── */
interface RowProps<T> {
  row: T; id: string; domId: string; index: number; top: number; columns: DataColumn<T>[]; selected: boolean; active: boolean; selectable: boolean;
  /** dehnbare Spalte (`1fr`); ihre Zellen tragen `is-grow`, damit langer Inhalt die Spur nicht je Zeile verbreitert */
  growId: string | undefined;
  tone: string | null | undefined; unconfirmed: boolean; version: unknown;
  onPointer: (id: string, e: React.MouseEvent, check?: boolean) => void;
}
const Row = memo(function Row<T>({ row, id, domId, index, top, columns, selected, active, selectable, growId, tone, unconfirmed, onPointer }: RowProps<T>) {
  return (
    <div
      id={domId} role="row" aria-rowindex={index + 2} aria-selected={selectable ? selected : undefined}
      className={cx('ui-tr', index % 2 === 1 && 'is-alt', selected && 'is-selected', active && 'is-active', unconfirmed && 'is-unconfirmed')}
      style={{ transform: `translateY(${top}px)`, '--tone': tone ?? undefined } as CSSProperties} data-tone={tone ? '' : undefined} data-row={id}
      onClick={(e) => onPointer(id, e)}
    >
      {selectable && (
        <div role="gridcell" className="ui-td is-check" onClick={(e) => { e.stopPropagation(); onPointer(id, e, true); }}>
          <span className="ui-check-box" data-on={selected || undefined}><svg viewBox="0 0 12 12" aria-hidden><path d="M2.5 6.2 5 8.7l4.6-5" /></svg></span>
        </div>
      )}
      {columns.map((c) => (
        <div key={c.id} role="gridcell" className={cx('ui-td', (c.mono ?? isNumeric(c)) && 'is-mono', `al-${c.align ?? (c.type === 'number' ? 'end' : 'start')}`, c.id === growId && 'is-grow')}>{show(c, row)}</div>
      ))}
    </div>
  );
}) as <T>(p: RowProps<T>) => ReactNode;

/* ── Tabellenkörper ────────────────────────────────────────────────────── */
type BodyHandle = Virtualizer<HTMLDivElement, Element>;
interface BodyProps<T> {
  handle: RefObject<BodyHandle | null>; scroller: RefObject<HTMLDivElement | null>; count: number; rowAt: (i: number) => { id: string; original: T } | undefined; rowH: number; uid: string; columns: DataColumn<T>[]; growId: string | undefined;
  selectable: boolean; chosen: Record<string, true>; activeId: string | null; version: unknown;
  rowTone: (row: T) => string | null | undefined; rowUnconfirmed: (row: T) => boolean; onPointer: RowProps<T>['onPointer']; onNearEnd: () => void;
}
/**
 * `rowAt` statt des Arrays: React vergleicht Props im Entwicklungsmodus in der Tiefe, bei 100.000 Zeilen dauert das Sekunden.
 * Eigene Komponente, damit beim Scrollen nur die Zeilen neu gezeichnet werden, nicht Kopf und Leiste.
 */
const Body = memo(function Body<T>({ handle, scroller, count, rowAt, rowH, uid, columns, growId, selectable, chosen, activeId, version, rowTone, rowUnconfirmed, onPointer, onNearEnd }: BodyProps<T>) {
  // Stabile Funktionen sind Pflicht: sonst berechnet der Virtualizer bei jedem Scrollschritt alle Positionen neu
  const itemKey = useCallback((i: number) => rowAt(i)?.id ?? i, [rowAt]);
  const rowSize = useCallback(() => rowH, [rowH]);
  const virtual = useVirtualizer<HTMLDivElement, Element>({
    count, getScrollElement: () => scroller.current, estimateSize: rowSize, overscan: 12, scrollPaddingStart: rowH, getItemKey: itemKey,
    onChange: (v) => { if (count && (v.range?.endIndex ?? 0) >= count - 20) onNearEnd(); },
  });
  useLayoutEffect(() => { handle.current = virtual; return () => { handle.current = null; }; }, [handle, virtual]);
  useEffect(() => { virtual.measure(); }, [virtual, rowH]);
  return (
    <div role="rowgroup" className="ui-tbody" style={{ height: virtual.getTotalSize() }}>
      {virtual.getVirtualItems().map((v) => {
        const r = rowAt(v.index);
        return r && (
          <Row
            key={r.id} row={r.original} id={r.id} domId={`${uid}-${r.id}`} index={v.index} top={v.start} columns={columns} growId={growId} selectable={selectable} selected={!!chosen[r.id]} active={r.id === activeId}
            tone={rowTone(r.original)} unconfirmed={rowUnconfirmed(r.original)} version={version} onPointer={onPointer}
          />
        );
      })}
    </div>
  );
}) as <T>(p: BodyProps<T>) => ReactNode;

/* ── Filterfläche ──────────────────────────────────────────────────────── */
const toLocal = (ms: number | null) => (ms == null ? '' : new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16));
const fromLocal = (s: string) => (s ? new Date(s).getTime() : null);

function FilterEditor<T extends object>({ def, column, onClose }: { def: DataColumn<T>; column: Column<Features, T, any>; onClose: () => void }) {
  const t = useT();
  const type = def.type ?? 'text';
  const value = column.getFilterValue() as any;
  const [a, b]: Range = Array.isArray(value) && type !== 'enum' ? (value as unknown as Range) : [null, null];
  const facets = type === 'enum' ? column.getFacetedUniqueValues() : null;
  const limits = type === 'number' ? column.getFacetedMinMaxValues() : undefined;
  const options = useMemo(() => {
    if (!facets) return [];
    const chosen: string[] = Array.isArray(value) ? value : [];
    const all = new Map<string, number>([...facets].map(([k, n]) => [String(k ?? ''), n]));
    chosen.forEach((k) => { if (!all.has(k)) all.set(k, 0); });
    return [...all].sort((x, y) => y[1] - x[1]).map(([k, count]) => ({ value: k, label: k === '' ? t('ohne Angabe', 'not given') : def.format?.(k) ?? k, count }));
  }, [facets, value, def, t]);
  return (
    <div className="ui-filter">
      <header>{def.header}</header>
      {type === 'text' && (
        <TextInput data-autofocus="" value={value ?? ''} onChange={(v) => column.setFilterValue(v)} aria-label={t(`${def.header} enthält`, `${def.header} contains`)} placeholder={t('enthält …', 'contains …')} onKeyDown={(e) => { if (e.key === 'Enter') onClose(); }} />
      )}
      {type === 'number' && (
        <div className="ui-filter-range">
          <Field label={t('von', 'from')}>{(p) => <NumberInput {...p} value={a} placeholder={limits ? fmtNum(Number(limits[0])) : undefined} onChange={(v) => column.setFilterValue([v, b])} />}</Field>
          <Field label={t('bis', 'to')}>{(p) => <NumberInput {...p} value={b} placeholder={limits ? fmtNum(Number(limits[1])) : undefined} onChange={(v) => column.setFilterValue([a, v])} />}</Field>
        </div>
      )}
      {type === 'time' && (
        <div className="ui-filter-range is-column">
          <Field label={t('von', 'from')}>{(p) => <input {...p} type="datetime-local" className="ui-input is-mono" value={toLocal(a)} onChange={(e) => column.setFilterValue([fromLocal(e.target.value), b])} />}</Field>
          <Field label={t('bis', 'to')}>{(p) => <input {...p} type="datetime-local" className="ui-input is-mono" value={toLocal(b)} onChange={(e) => column.setFilterValue([a, fromLocal(e.target.value)])} />}</Field>
        </div>
      )}
      {type === 'enum' && (
        <OptionList
          multiple options={options} selected={new Set(Array.isArray(value) ? value : [])} label={def.header} searchable={options.length > 8}
          onPick={(v) => column.setFilterValue((old: string[] | undefined) => (old?.includes(v) ? old.filter((x) => x !== v) : [...(old ?? []), v]))}
        />
      )}
      <footer>
        <Button size="sm" variant="ghost" disabled={value === undefined} onClick={() => column.setFilterValue(undefined)}>{t('Zurücksetzen', 'Reset')}</Button>
        <Button size="sm" onClick={onClose}>{t('Schließen', 'Close')}</Button>
      </footer>
    </div>
  );
}

/* ── Tabelle ───────────────────────────────────────────────────────────── */
export function DataTable<T extends object>({
  ref, data, columns, getId, label, selectable = false, selected, onSelected, onActive, onOpen, rowMenu, rowTone, rowUnconfirmed, layout, onLayout,
  loading, error, onRetry, emptyText, total, onEndReached, hideToolbar, toolbar, footer,
}: DataTableProps<T>) {
  const t = useT();
  const uid = useId();
  const scroller = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLButtonElement>(null);
  const rowH = useTokenPx('--row-h');
  const [query, setQuery] = useState('');
  const search = useDeferredValue(query);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [filterFor, setFilterFor] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const [picker, setPicker] = useState(false);
  const rangeFrom = useRef<string | null>(null);

  const byId = useMemo(() => new Map(columns.map((c) => [c.id, c])), [columns]);
  const defs = useMemo<ColumnDef<Features, T, any>[]>(() => columns.map((c) => ({
    id: c.id, header: c.header,
    accessorFn: (row: T) => c.value(row) ?? undefined,
    ...(c.type === 'enum' ? { getUniqueValues: (row: T) => { const v = c.value(row); return Array.isArray(v) ? v : [v ?? '']; } } : {}),
    sortFn: isNumeric(c) ? sortNumber : sortText, sortUndefined: 'last', sortDescFirst: isNumeric(c),
    filterFn: FILTERS[c.type ?? 'text'],
    enableSorting: c.sortable !== false, enableColumnFilter: c.filterable !== false, enableHiding: c.hideable !== false,
    size: c.width ?? 140, minSize: c.minWidth ?? 48, maxSize: 1200,
  })), [columns]);

  // Suche über alle Spalten: jedes Wort muss irgendwo in der Zeile stehen. Der Suchtext je Zeile wird nur einmal gebaut.
  const hay = useMemo(() => {
    const cache = new WeakMap<object, string>();
    const cols = columns.filter((c) => c.searchable !== false && !isNumeric(c));
    return (row: T) => {
      let s = cache.get(row as object);
      if (s === undefined) {
        s = cols.map((c) => { const v = c.value(row); return v == null ? '' : `${Array.isArray(v) ? v.join(' ') : v}${c.format && !Array.isArray(v) ? ` ${c.format(v)}` : ''}`; }).join('\n').toLowerCase();
        cache.set(row as object, s);
      }
      return s;
    };
  }, [columns]);
  const globalFilterFn = useMemo<FilterFn<any, any>>(() => Object.assign(
    (row: any, _id: string, words: string[]) => { const s = hay(row.original); return words.every((w) => s.includes(w)); },
    { resolveFilterValue: (v: string) => v.toLowerCase().split(/\s+/).filter(Boolean) },
  ), [hay]);

  const table = useTable<Features, T>({
    features, columns: defs, data: data as T[], getRowId: getId,
    initialState: {
      sorting: layout?.sorting ?? [], columnFilters: layout?.filters ?? [], columnSizing: layout?.widths ?? {},
      columnVisibility: { ...Object.fromEntries(columns.filter((c) => c.hidden).map((c) => [c.id, false])), ...Object.fromEntries(Object.entries(layout?.hidden ?? {}).map(([k, v]) => [k, !v])) },
      rowSelection: Object.fromEntries((selected ?? []).map((id) => [id, true as const])),
    },
    globalFilterFn, getColumnCanGlobalFilter: (c: { id: string }) => c.id === columns[0]?.id,
    enableRowSelection: selectable, enableMultiSort: true, columnResizeMode: 'onChange',
  });
  const state = table.state;

  useEffect(() => { table.setGlobalFilter(search.trim() || undefined); }, [table, search]);

  // Auswahl von außen: nur übernehmen, wenn sie sich wirklich unterscheidet
  const chosen = state.rowSelection;
  const emitSelected = useEvent((ids: string[]) => onSelected?.(ids));
  // Nach Inhalt vergleichen, nicht nach Objekt: Ein bei jedem Rendern neues Feld (oder eine neue Tabelleninstanz) löste sonst
  // bei jedem Rendern `setRowSelection` aus und damit eine Endlosschleife (U6, „Maximum update depth“).
  const chosenRef = useRef(chosen);
  chosenRef.current = chosen;
  const selectedKey = selected ? selected.join('\u0001') : null;
  useEffect(() => {
    if (selectedKey == null) return;
    const ids = selectedKey ? selectedKey.split('\u0001') : [];
    const now = chosenRef.current ?? {};
    const same = Object.keys(now).filter((k) => now[k]).length === ids.length && ids.every((id) => now[id]);
    if (!same) table.setRowSelection(Object.fromEntries(ids.map((id) => [id, true as const])));
  }, [table, selectedKey]);
  const setSelection = (next: Record<string, true>) => {
    table.setRowSelection(next);
    const ids = Object.keys(next);
    emitSelected(ids);
  };

  const emitLayout = useEvent((l: TableLayout) => onLayout?.(l));
  const { sorting, columnFilters, columnVisibility, columnSizing } = state;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const id = setTimeout(() => emitLayout({ sorting, filters: columnFilters, hidden: Object.fromEntries(Object.entries(columnVisibility).map(([k, v]) => [k, !v])), widths: columnSizing }), 250);
    return () => clearTimeout(id);
  }, [sorting, columnFilters, columnVisibility, columnSizing, emitLayout]);

  const rows = table.getRowModel().rows;
  const headers = table.getHeaderGroups()[0]?.headers ?? [];
  const visibleKey = headers.map((h) => h.column.id).join('|');
  const visible = useMemo(() => visibleKey.split('|').map((id) => byId.get(id)).filter((c): c is DataColumn<T> => !!c), [visibleKey, byId]);
  const growId = visible.find((c) => c.grow)?.id ?? visible.at(-1)?.id;
  const template = [...(selectable ? ['calc(28 * var(--u))'] : []), ...headers.map((h) => (h.column.id === growId ? `minmax(calc(${h.getSize()} * var(--u)), 1fr)` : `calc(${h.getSize()} * var(--u))`))].join(' ');

  const body = useRef<BodyHandle | null>(null);

  const rowAt = useCallback((i: number) => rows[i], [rows]);
  const tone = useEvent((row: T) => rowTone?.(row));
  const unsure = useEvent((row: T) => rowUnconfirmed?.(row) ?? false);
  const reached = useRef(-1);
  const nearEnd = useEvent(() => { if (onEndReached && reached.current !== data.length) { reached.current = data.length; onEndReached(); } });

  const activeIndex = useMemo(() => (activeId === null ? -1 : rows.findIndex((r) => r.id === activeId)), [rows, activeId]);
  const activate = (i: number, scroll = true) => {
    const r = rows[clamp(i, 0, rows.length - 1)];
    if (!r) return;
    setActiveId(r.id);
    onActive?.(r.original);
    if (scroll) body.current?.scrollToIndex(clamp(i, 0, rows.length - 1));
  };
  const selectRange = (from: string | null, to: number, base: Record<string, true>) => {
    const a = from === null ? to : rows.findIndex((r) => r.id === from);
    const next = { ...base };
    for (let i = Math.min(a < 0 ? to : a, to); i <= Math.max(a < 0 ? to : a, to); i++) next[rows[i].id] = true;
    setSelection(next);
  };
  const toggle = (id: string) => {
    const next = { ...chosen };
    if (next[id]) delete next[id]; else next[id] = true;
    rangeFrom.current = id;
    setSelection(next);
  };
  const onPointer = useEvent((id: string, e: React.MouseEvent, check?: boolean) => {
    const i = rows.findIndex((r) => r.id === id);
    if (selectable && e.shiftKey) selectRange(rangeFrom.current ?? activeId, i, check || e.ctrlKey ? chosen : {});
    else if (selectable && (check || e.ctrlKey)) toggle(id);
    else rangeFrom.current = id;
    activate(i, false);
  });
  const menuRows = (id: string) => (chosen[id] ? rows.filter((r) => chosen[r.id]).map((r) => r.original) : [rows.find((r) => r.id === id)!.original]);
  const openRowMenu = (id: string, x: number, y: number, e: React.SyntheticEvent) => {
    const r = rows.find((q) => q.id === id);
    if (!r || !rowMenu) return;
    setActiveId(id);
    openMenu({ clientX: x, clientY: y, preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation() }, rowMenu(r.original, menuRows(id)));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== scroller.current) return;
    const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 300) / rowH) - 2);
    const move: Record<string, number> = {
      ArrowDown: activeIndex + 1, ArrowUp: activeIndex < 0 ? 0 : activeIndex - 1, PageDown: activeIndex + page, PageUp: activeIndex - page, Home: 0, End: rows.length - 1,
    };
    const r = rows[activeIndex];
    if (e.key in move) {
      if (selectable && e.shiftKey) { const from = rangeFrom.current ?? r?.id ?? null; rangeFrom.current = from; selectRange(from, clamp(move[e.key], 0, rows.length - 1), {}); }
      activate(move[e.key]);
    } else if (e.key === 'Enter' && r) onOpen?.(r.original);
    else if (e.key === ' ' && r && selectable) toggle(r.id);
    else if (e.key.toLowerCase() === 'a' && e.ctrlKey && selectable) setSelection(Object.fromEntries(rows.map((x) => [x.id, true as const])));
    else if ((e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) && r && rowMenu) {
      const box = document.getElementById(`${uid}-${r.id}`)?.getBoundingClientRect() ?? scroller.current.getBoundingClientRect();
      openRowMenu(r.id, box.left + 24, box.bottom, e);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  useImperativeHandle(ref, () => ({
    rows: () => table.getRowModel().rows.map((r) => r.original),
    selected: () => table.getSelectedRowModel().rows.map((r) => r.original),
    scrollTo: (id) => { const i = table.getRowModel().rows.findIndex((r) => r.id === id); if (i >= 0) { setActiveId(id); body.current?.scrollToIndex(i, { align: 'center' }); } },
    focus: () => scroller.current?.focus(),
  }), [table]);

  /* Spaltenkopf */
  const autoWidth = (c: DataColumn<T>) => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    const cs = getComputedStyle(document.documentElement);
    ctx.font = `${cs.fontSize} ${cs.getPropertyValue('--font-ui')}`;
    const text = (r: T) => { const v = c.value(r); return v == null ? '' : c.format && !Array.isArray(v) ? c.format(v) : c.type === 'time' ? fmtDateTime(v as number) : c.type === 'number' ? fmtNum(v as number) : Array.isArray(v) ? v.join(', ') : String(v); };
    const sample = (body.current?.getVirtualItems() ?? []).map((i) => text(rows[i.index].original));
    const px = Math.max(...[c.header.toUpperCase(), ...sample].map((s) => ctx.measureText(s).width), 40) * ((c.mono ?? isNumeric(c)) ? 1.1 : 1) + 40;
    table.setColumnSizing((old) => ({ ...old, [c.id]: Math.round(clamp(px, c.minWidth ?? 48, 600)) }));
  };
  const headMenu = (c: DataColumn<T>, e: React.MouseEvent) => {
    const col = table.getColumn(c.id)!;
    openMenu(e, [
      { label: t('Aufsteigend sortieren', 'Sort ascending'), icon: ArrowUp, disabled: !col.getCanSort(), checked: col.getIsSorted() === 'asc' || undefined, run: () => col.toggleSorting(false) },
      { label: t('Absteigend sortieren', 'Sort descending'), icon: ArrowDown, disabled: !col.getCanSort(), checked: col.getIsSorted() === 'desc' || undefined, run: () => col.toggleSorting(true) },
      { separator: true },
      { label: t('Breite an Inhalt anpassen', 'Fit width to content'), run: () => autoWidth(c) },
      { label: t('Spalte ausblenden', 'Hide column'), disabled: !col.getCanHide() || visible.length < 2, run: () => col.toggleVisibility(false) },
    ]);
  };
  const setWidth = (c: DataColumn<T>, w: number) => table.setColumnSizing((old) => ({ ...old, [c.id]: Math.round(clamp(w, c.minWidth ?? 48, 1200)) }));

  const filterText = (id: string, value: any) => {
    const c = byId.get(id);
    if (!c) return '';
    if (c.type === 'enum') return (value as string[]).map((v) => (v === '' ? t('ohne Angabe', 'not given') : c.format?.(v) ?? v)).join(', ');
    if (isNumeric(c)) { const f = (v: number | null) => (v == null ? '…' : c.type === 'time' ? fmtDateTime(v) : fmtNum(v)); return `${f(value[0])} – ${f(value[1])}`; }
    return `„${value}“`;
  };
  const count = rows.length;
  const marked = Object.keys(chosen).length;
  const loaded = data.length;
  const narrowed = !!columnFilters.length || !!search.trim();
  const clear = () => { setQuery(''); table.setColumnFilters([]); };
  const allOn = selectable && count > 0 && marked >= count && rows.every((r) => chosen[r.id]);

  return (
    <div className="ui-table" onKeyDown={(e) => { if (e.ctrlKey && e.key.toLowerCase() === 'f' && !hideToolbar) { e.preventDefault(); e.stopPropagation(); (e.currentTarget.querySelector('.ui-table-search input') as HTMLElement)?.focus(); } }}>
      {!hideToolbar && (
        <div className="ui-table-bar">
          <SearchField className="ui-table-search" value={query} onChange={setQuery} label={t('Tabelle durchsuchen', 'Search table')} placeholder={t('Suchen', 'Search')} loading={search !== query}
            onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); scroller.current?.focus(); if (activeIndex < 0) activate(0); } }} />
          {toolbar}
          <span className="ui-spacer" />
          <span className="ui-table-count" role="status">
            {marked > 0 && <b>{t(`${fmtNum(marked)} ausgewählt`, `${fmtNum(marked)} selected`)}</b>}
            {narrowed ? t(`${fmtNum(count)} von ${fmtNum(loaded)}`, `${fmtNum(count)} of ${fmtNum(loaded)}`) : fmtNum(loaded)}
            {total !== undefined && total > loaded && t(` geladen, ${fmtNum(total)} vorhanden`, ` loaded, ${fmtNum(total)} available`)}
          </span>
          <IconButton ref={pickerRef} icon={Columns3} label={t('Spalten auswählen', 'Choose columns')} aria-expanded={picker} aria-haspopup="dialog" onClick={() => setPicker((p) => !p)} />
        </div>
      )}
      {!!columnFilters.length && (
        <div className="ui-table-filters">
          {columnFilters.map((f) => (
            <span key={f.id} className="ui-filter-chip">
              <button type="button" onClick={(e) => setFilterFor({ id: f.id, anchor: e.currentTarget })}><b>{byId.get(f.id)?.header}</b><span>{filterText(f.id, f.value)}</span></button>
              <button type="button" aria-label={t(`Filter ${byId.get(f.id)?.header} entfernen`, `Remove filter ${byId.get(f.id)?.header}`)} onClick={() => table.getColumn(f.id)?.setFilterValue(undefined)}><Icon icon={X} size="sm" /></button>
            </span>
          ))}
          <Button size="sm" variant="ghost" onClick={clear}>{t('Alle Filter entfernen', 'Clear all filters')}</Button>
        </div>
      )}
      <div
        ref={scroller} className="ui-table-scroll" role="grid" aria-label={label} aria-rowcount={count + 1} aria-colcount={visible.length + (selectable ? 1 : 0)} aria-multiselectable={selectable || undefined} aria-busy={loading || undefined}
        aria-activedescendant={activeIndex >= 0 ? `${uid}-${rows[activeIndex].id}` : undefined} tabIndex={0} onKeyDown={onKeyDown}
        onDoubleClick={(e) => { const id = (e.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row; const r = id && rows.find((x) => x.id === id); if (r) onOpen?.(r.original); }}
        onContextMenu={(e) => { const id = (e.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row; if (id && e.button === 2) openRowMenu(id, e.clientX, e.clientY, e); }}
        style={{ '--cols': template } as CSSProperties}
      >
        <div role="row" aria-rowindex={1} className="ui-thead">
          {selectable && (
            <div role="columnheader" className="ui-th is-check">
              <Checkbox hideLabel label={t('Alle gefilterten Zeilen auswählen', 'Select all filtered rows')} checked={allOn} indeterminate={!allOn && marked > 0} onChange={(on) => setSelection(on ? Object.fromEntries(rows.map((r) => [r.id, true as const])) : {})} />
            </div>
          )}
          {visible.map((c) => {
            const col = table.getColumn(c.id)!;
            const dir = col.getIsSorted();
            const order = sorting.length > 1 ? col.getSortIndex() + 1 : 0;
            return (
              <div key={c.id} role="columnheader" aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined} className={cx('ui-th', `al-${c.align ?? (c.type === 'number' ? 'end' : 'start')}`, dir && 'is-sorted', c.id === growId && 'is-grow')} onContextMenu={(e) => headMenu(c, e)}>
                <button
                  type="button" className="ui-th-main" aria-disabled={!col.getCanSort() || undefined}
                  title={col.getCanSort() ? t('Klick sortiert, Umschalt+Klick ergänzt, Alt+Pfeile ändern die Breite', 'Click to sort, Shift+click to add, Alt+arrows to resize') : undefined}
                  onClick={(e) => { if (col.getCanSort()) col.toggleSorting(undefined, e.shiftKey); }}
                  onKeyDown={(e) => { if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); setWidth(c, col.getSize() + (e.key === 'ArrowLeft' ? -16 : 16)); } }}
                >
                  <span>{c.header}</span>
                  {dir && <Icon icon={dir === 'asc' ? ArrowUp : ArrowDown} size="sm" />}
                  {dir && order > 0 && <sup>{order}</sup>}
                </button>
                {col.getCanFilter() && (
                  <button type="button" className={cx('ui-th-filter', col.getIsFiltered() && 'is-on')} aria-label={t(`${c.header} filtern`, `Filter ${c.header}`)} aria-haspopup="dialog" aria-expanded={filterFor?.id === c.id} onClick={(e) => setFilterFor(filterFor?.id === c.id ? null : { id: c.id, anchor: e.currentTarget })}>
                    <Icon icon={Filter} size="sm" />
                  </button>
                )}
                <i
                  className="ui-th-grip" aria-hidden onDoubleClick={() => autoWidth(c)}
                  onPointerDown={(e) => {
                    const cell = e.currentTarget.parentElement!;
                    const unit = cell.offsetWidth / col.getSize();
                    const startW = c.id === growId ? cell.offsetWidth / (uiScale() || 1) : col.getSize();
                    startDrag(e, 'col-resize', (dx) => setWidth(c, startW + dx / (c.id === growId ? uiScale() : unit)));
                  }}
                />
              </div>
            );
          })}
        </div>
        {error ? <ErrorState detail={error} onRetry={onRetry} />
          : loading && !loaded ? <LoadingState />
          : !loaded ? <EmptyState title={emptyText} />
          : !count ? <EmptyState title={t('Kein Eintrag passt zu Suche und Filtern', 'No entry matches search and filters')} actions={<Button onClick={clear}>{t('Suche und Filter zurücksetzen', 'Reset search and filters')}</Button>} />
          : (
            <Body
              handle={body} scroller={scroller} count={count} rowAt={rowAt} rowH={rowH} uid={uid} columns={visible} growId={growId} selectable={selectable} chosen={chosen} activeId={activeId} version={t.locale}
              rowTone={tone} rowUnconfirmed={unsure} onPointer={onPointer} onNearEnd={nearEnd}
            />
          )}
      </div>
      {footer && <div className="ui-table-foot">{footer}</div>}
      {filterFor && byId.has(filterFor.id) && (
        <Popover anchor={() => filterFor.anchor} placement="bottom-start" label={t('Filter', 'Filter')} onClose={() => setFilterFor(null)}>
          <FilterEditor def={byId.get(filterFor.id)!} column={table.getColumn(filterFor.id)!} onClose={() => setFilterFor(null)} />
        </Popover>
      )}
      {picker && (
        <Popover anchor={() => pickerRef.current} placement="bottom-end" label={t('Spalten', 'Columns')} onClose={() => setPicker(false)}>
          <div className="ui-filter">
            <header>{t('Spalten', 'Columns')}</header>
            <OptionList
              multiple label={t('Sichtbare Spalten', 'Visible columns')} selected={new Set(visible.map((c) => c.id))}
              options={columns.map((c) => ({ value: c.id, label: c.header, disabled: c.hideable === false || (visible.length < 2 && visible[0]?.id === c.id) }))}
              onPick={(id) => table.getColumn(id)?.toggleVisibility()}
            />
            <footer><Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => { table.setColumnVisibility(Object.fromEntries(columns.filter((c) => c.hidden).map((c) => [c.id, false]))); table.setColumnSizing({}); }}>{t('Standard', 'Default')}</Button></footer>
          </div>
        </Popover>
      )}
    </div>
  );
}

/** Aktuelle Skalierung der Oberfläche für Umrechnungen beim Ziehen */
function uiScale() {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--scale')) || 1;
}
