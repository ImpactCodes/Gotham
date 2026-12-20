/**
 * Zustand der Wirtschaftsansicht außerhalb der Komponenten: Reiter, gewählte Reihe, Zeitraum je Reihe, Filter der Liste und
 * die zuletzt gesehenen Werte (nur Anzeige in der Liste; geladen wird immer über `series()`).
 */
import { create } from 'zustand';
import { openView } from '@/core/store';
import type { Range, SeriesResult, SeriesViewStatus } from './logic';

export type EconomyTab = 'overview' | 'series' | 'energy' | 'trade' | 'internet' | 'news';
export const ECONOMY_TABS: EconomyTab[] = ['overview', 'series', 'energy', 'trade', 'internet', 'news'];

/** Zuletzt gesehener Stand einer Reihe in dieser Sitzung */
export interface Seen { status: SeriesViewStatus; result: SeriesResult | null; at: number }

interface EconomyUi {
  tab: EconomyTab;
  selected: string;
  ranges: Record<string, Range>;
  query: string;
  group: string;
  favoritesOnly: boolean;
  seen: Record<string, Seen>;
}

export const useEconomyUi = create<EconomyUi>(() => ({
  tab: 'overview', selected: 'hicp-de', ranges: {}, query: '', group: 'all', favoritesOnly: false, seen: {},
}));

export const setTab = (tab: EconomyTab) => useEconomyUi.setState({ tab });
export const setRange = (id: string, range: Range) => useEconomyUi.setState((s) => ({ ranges: { ...s.ranges, [id]: range } }));

/** Öffnet eine Reihe im Reiter „Reihen“, auch aus der Palette heraus */
export function openSeries(id: string): void {
  useEconomyUi.setState({ tab: 'series', selected: id });
  openView('economy');
}
export function openTab(tab: EconomyTab): void {
  useEconomyUi.setState({ tab });
  openView('economy');
}

/** Merkt sich den letzten Stand; überschreibt einen Wert nicht mit „lädt“ */
export function remember(id: string, status: SeriesViewStatus, result: SeriesResult | null): void {
  if (status === 'idle' || status === 'loading') return;
  const prev = useEconomyUi.getState().seen[id];
  if (prev && prev.status === status && prev.result === result) return;
  useEconomyUi.setState((s) => ({ seen: { ...s.seen, [id]: { status, result: result ?? prev?.result ?? null, at: Date.now() } } }));
}
