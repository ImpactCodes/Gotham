/**
 * Zustand der Suchansicht. Liegt außerhalb der Komponenten, damit Abfrage, Filter und Treffer beim Wechsel des Tabs
 * erhalten bleiben. Die Suche selbst macht die Logik (`runSearch`); hier steht nur, was die Oberfläche gerade zeigt.
 */
import { create } from 'zustand';
import { useMap } from '@/core/store';
import type { BBox } from '@/core/types';
import { bboxAround, runSearch, type SearchKind, type SearchOutcome, type SearchRequest } from './logic';

export type ResultMode = 'list' | 'table' | 'timeline';
export type AreaMode = 'off' | 'map' | 'radius';

export interface SearchFilters {
  kinds: SearchKind[];
  types: string[];
  country: string;
  source: string;
  /** Datumsauswahl als JJJJ-MM-TT; „bis“ schließt den genannten Tag ein */
  from: string; to: string;
  area: AreaMode;
  /** festgehaltener Kartenausschnitt (Modus `map`) */
  bbox: BBox | null;
  lat: number | null; lon: number | null; radiusKm: number;
  /** null = Einstellung `search.fuzzy` */
  fuzzy: boolean | null;
  includeAi: boolean;
}

export const NO_FILTERS: SearchFilters = {
  kinds: [], types: [], country: '', source: '', from: '', to: '', area: 'off', bbox: null, lat: null, lon: null, radiusKm: 50, fuzzy: null, includeAi: true,
};

interface SearchState {
  text: string;
  filters: SearchFilters;
  outcome: SearchOutcome | null;
  loading: boolean;
  mode: ResultMode;
  /** Schlüssel des gewählten Treffers (`kind:refId`) */
  selected: string | null;
  /** wächst, wenn das Suchfeld den Fokus bekommen soll */
  focusTick: number;
}

export const useSearch = create<SearchState>(() => ({ text: '', filters: NO_FILTERS, outcome: null, loading: false, mode: 'list', selected: null, focusTick: 0 }));

const dayStart = (value: string): number | undefined => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return undefined;
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return Number.isFinite(t) ? t : undefined;
};
const dayAfter = (value: string): number | undefined => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return undefined;
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1).getTime();
  return Number.isFinite(t) ? t : undefined;
};
const isoDay = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Kartenausschnitt, der für den Geofilter gilt; null = kein Geofilter oder unvollständige Angabe */
export function areaBbox(f: SearchFilters): BBox | null {
  if (f.area === 'map') return f.bbox;
  if (f.area === 'radius' && f.lat != null && f.lon != null && f.radiusKm > 0) return bboxAround(f.lat, f.lon, f.radiusKm);
  return null;
}

/** Abfrage für die Logik aus Text und Filtern */
export function toRequest(text: string, f: SearchFilters, page = 0): SearchRequest {
  const request: SearchRequest = { text, page };
  if (f.kinds.length) request.kinds = f.kinds;
  if (f.types.length) request.types = f.types;
  if (f.country.trim()) request.country = f.country.trim().toUpperCase();
  if (f.source.trim()) request.source = f.source.trim();
  const from = dayStart(f.from);
  const to = dayAfter(f.to);
  if (from !== undefined) request.from = from;
  if (to !== undefined) request.to = to;
  const bbox = areaBbox(f);
  if (bbox) request.bbox = bbox;
  if (f.fuzzy !== null) request.fuzzy = f.fuzzy;
  if (!f.includeAi) request.includeAi = false;
  return request;
}

/** Filter aus einer gespeicherten Abfrage zurück in die Bedienelemente */
export function toFilters(r: SearchRequest): SearchFilters {
  return {
    ...NO_FILTERS,
    kinds: r.kinds ?? [], types: r.types ?? [], country: r.country ?? '', source: r.source ?? '',
    from: r.from != null ? isoDay(r.from) : '', to: r.to != null ? isoDay(r.to - 1) : '',
    area: r.bbox ? 'map' : 'off', bbox: r.bbox ?? null,
    fuzzy: r.fuzzy ?? null, includeAi: r.includeAi ?? true,
  };
}

export const filtersActive = (f: SearchFilters): number =>
  Number(f.kinds.length > 0) + Number(f.types.length > 0) + Number(!!f.country.trim()) + Number(!!f.source.trim()) + Number(!!f.from || !!f.to)
  + Number(areaBbox(f) != null) + Number(f.fuzzy !== null) + Number(!f.includeAi);

let run = 0;
/** Führt die Abfrage aus Text und Filtern aus. Ein neuerer Lauf verdrängt den älteren. */
export async function search(page = 0, opts: { record?: boolean } = {}): Promise<void> {
  const id = ++run;
  const { text, filters } = useSearch.getState();
  useSearch.setState({ loading: true });
  const outcome = await runSearch({ ...toRequest(text, filters, page), record: opts.record });
  if (id !== run) return;
  const state = useSearch.getState();
  const keys = outcome.state === 'ok' || outcome.state === 'empty' ? [...outcome.exact, ...outcome.suggestions].map((h) => h.key) : [];
  useSearch.setState({ outcome, loading: false, selected: state.selected && keys.includes(state.selected) ? state.selected : null });
}

export function setText(text: string) { useSearch.setState({ text }); }
export function setFilters(patch: Partial<SearchFilters>, rerun = true) {
  useSearch.setState({ filters: { ...useSearch.getState().filters, ...patch } });
  // Filter wirken sofort, aber nur auf eine schon gestellte Abfrage: Tippen allein löst nichts aus
  if (rerun && useSearch.getState().outcome) void search(0, { record: false });
}
export function resetFilters() { setFilters(NO_FILTERS); }

/** Setzt Text und Filter und sucht (Verlauf, gespeicherte Abfrage, Bus `search:open`). */
export function searchFor(text: string, filters: SearchFilters = useSearch.getState().filters): Promise<void> {
  useSearch.setState({ text, filters });
  return search(0);
}

/** Hält den aktuellen Kartenausschnitt als Geofilter fest. */
export function takeMapSection() {
  setFilters({ area: 'map', bbox: [...useMap.getState().bbox] as BBox });
}

export const requestFocus = () => useSearch.setState((s) => ({ focusTick: s.focusTick + 1 }));
