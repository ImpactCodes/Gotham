/**
 * Zustand der Watchlist-Ansicht: Auswahl, Reiter, Entwurf im Formular, Ergebnis der letzten manuellen Prüfung je Watchlist.
 * Daten kommen aus der Logik (`listWatchlists`, `listAlerts`, `countUnread`) und werden bei `data:changed` neu gelesen.
 */
import { useCallback, useEffect, useState } from 'react';
import { create } from 'zustand';
import { bus } from '@/core/bus';
import { openView } from '@/core/store';
import {
  countUnread, listAlerts, listWatchlists, templateById, type AlertRow, type RunResult, type Watchlist, type WatchlistInput,
} from './logic';

export type WlTab = 'alerts' | 'changes' | 'edit';
/** `all` = Alarme aller Watchlists, `new` = Entwurf einer neuen Watchlist */
export type WlSelection = 'all' | 'new' | string;

interface WlUi {
  selected: WlSelection;
  tab: WlTab;
  draft: WatchlistInput | null;
  lastRuns: Record<string, RunResult>;
  alertId: string | null;
  unreadOnly: boolean;
  query: string;
}

export const useWlUi = create<WlUi>(() => ({ selected: 'all', tab: 'alerts', draft: null, lastRuns: {}, alertId: null, unreadOnly: false, query: '' }));

/** Auswahl in der Liste; „Alle Alarme“ hat nur den Reiter Alarme, ein Entwurf nur das Formular */
export function select(id: WlSelection): void {
  const { tab } = useWlUi.getState();
  useWlUi.setState({ selected: id, alertId: null, draft: null, tab: id === 'all' ? 'alerts' : id === 'new' ? 'edit' : tab });
}

/** Leerer Entwurf; Zeitraum 24 h, Intervall 15 min wie die Vorgaben der Logik */
export const EMPTY_DRAFT: WatchlistInput = {
  name: '', include: [], exclude: [], regions: [], sources: [], windowHours: 24, intervalSec: 900, priority: 'normal', notify: true, aiBriefing: false, enabled: true,
};

export function startNew(templateId?: string, name?: string): void {
  const tpl = templateId ? templateById(templateId) : null;
  useWlUi.setState({
    selected: 'new', tab: 'edit', alertId: null,
    draft: tpl ? { ...EMPTY_DRAFT, ...tpl.input, name: name ?? tpl.de } : { ...EMPTY_DRAFT },
  });
  openView('watchlists');
}

export const rememberRun = (r: RunResult) => useWlUi.setState((s) => ({ lastRuns: { ...s.lastRuns, [r.watchlistId]: r } }));

/* ── Daten ────────────────────────────────────────────────────────────── */
interface Loaded<T> { data: T; loading: boolean; error: string | null; reload: () => void }

function useReloading<T>(load: () => Promise<T>, initial: T, tables: string[], deps: unknown[]): Loaded<T> {
  const [state, setState] = useState<{ data: T; loading: boolean; error: string | null }>({ data: initial, loading: true, error: null });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    let current = true;
    setState((s) => ({ ...s, loading: true }));
    load().then(
      (data) => { if (current) setState({ data, loading: false, error: null }); },
      (e) => { if (current) setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) })); },
    );
    return () => { current = false; };
    // load hängt an deps
  }, [...deps, version]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = bus.on('data:changed', ({ table }) => {
      if (table !== '*' && !tables.includes(table)) return;
      clearTimeout(timer);
      timer = setTimeout(reload, 300);
    });
    return () => { off(); clearTimeout(timer); };
  }, [reload, tables.join()]);
  return { ...state, reload };
}

export interface ListEntry { wl: Watchlist; unread: number }

export function useWatchlistList(): Loaded<ListEntry[]> {
  return useReloading(async () => {
    const lists = await listWatchlists();
    const unread = await Promise.all(lists.map((w) => countUnread(w.id).catch(() => 0)));
    return lists.map((wl, i) => ({ wl, unread: unread[i] }));
  }, [], ['watchlists', 'alerts'], []);
}

export function useUnreadTotal(): number {
  return useReloading(() => countUnread(), 0, ['alerts'], []).data;
}

export function useAlerts(watchlistId: string | null, unreadOnly: boolean): Loaded<AlertRow[]> {
  return useReloading(() => listAlerts({ watchlistId: watchlistId ?? undefined, unread: unreadOnly || undefined, limit: 1000 }), [], ['alerts', 'watchlists'], [watchlistId, unreadOnly]);
}
