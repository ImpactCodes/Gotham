/**
 * Zustand der Fallansicht außerhalb der Komponenten: offene Dialoge, Filter der Fallliste, gewählter Reiter je Akte.
 * Welche Fälle offen sind und welcher aktiv ist, hält die Logik (`useOpenCases`, `useSelection.activeCaseId`).
 */
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { bus } from '@/core/bus';
import { useSettings } from '@/core/settings';
import { listCases, restoreOpenCases, type CaseListQuery, type CaseSummary } from './logic';

export type FileTab = 'overview' | 'objects' | 'material' | 'views' | 'notes' | 'hypotheses' | 'claims' | 'sources' | 'ai' | 'activity';
export type NoteKind = 'note' | 'hypothesis' | 'question' | 'assessment';

export type CaseDialog =
  | { kind: 'new' }
  | { kind: 'edit'; id: string }
  | { kind: 'restore' }
  | { kind: 'note'; caseId: string; noteKind: NoteKind; noteId?: string; title?: string; body?: string }
  | { kind: 'link'; caseId: string }
  | { kind: 'object'; caseId: string };

export interface ListFilter { text: string; scope: 'current' | 'archive' | 'all'; priority: string[]; status: string[]; sort: NonNullable<CaseListQuery['sort']> }
export const NO_LIST_FILTER: ListFilter = { text: '', scope: 'current', priority: [], status: [], sort: 'updated' };

interface CasesUi {
  dialog: CaseDialog | null;
  filter: ListFilter;
  tabs: Record<string, FileTab>;
  focusTick: number;
}
export const useCasesUi = create<CasesUi>(() => ({ dialog: null, filter: NO_LIST_FILTER, tabs: {}, focusTick: 0 }));

export const showDialog = (dialog: CaseDialog | null) => useCasesUi.setState({ dialog });
export const requestNewCase = () => showDialog({ kind: 'new' });
export const setFileTab = (caseId: string, tab: FileTab) => useCasesUi.setState((s) => ({ tabs: { ...s.tabs, [caseId]: tab } }));

let restored: Promise<unknown> | null = null;
/**
 * Stellt die zuletzt geöffneten Fälle einmal je Fenster wieder her, sobald die Einstellungen geladen sind. Schlägt das
 * fehl (Kern nicht erreichbar), versucht es der nächste Aufruf erneut.
 */
export function ensureRestored(): Promise<unknown> {
  if (restored) return restored;
  if (!useSettings.getState().loaded) return Promise.resolve();
  restored = restoreOpenCases().catch((e) => { restored = null; console.error('Offene Fälle nicht wiederhergestellt', e); });
  return restored;
}

const CASE_TABLES = new Set(['cases', '*']);

export interface CaseListState { status: 'loading' | 'ok' | 'error'; cases: CaseSummary[]; all: number; error: string | null; reload: () => void }

/** Fallliste nach Filter; hält sich bei Änderungen an Fällen aktuell. „Leer“ und „nicht lesbar“ bleiben getrennt. */
export function useCaseList(filter: ListFilter): CaseListState {
  const [state, setState] = useState<Omit<CaseListState, 'reload'>>({ status: 'loading', cases: [], all: 0, error: null });
  const [tick, setTick] = useState(0);
  const key = JSON.stringify(filter);
  useEffect(() => {
    let alive = true;
    const f = JSON.parse(key) as ListFilter;
    const load = () => Promise.all([
      listCases({ text: f.text, archived: f.scope === 'current' ? 'exclude' : f.scope === 'archive' ? 'only' : 'include', priority: f.priority, status: f.status, sort: f.sort }),
      listCases({ archived: 'include' }),
    ]).then(
      ([cases, all]) => { if (alive) setState({ status: 'ok', cases, all: all.length, error: null }); },
      (e) => { if (alive) setState((s) => ({ ...s, status: 'error', error: e instanceof Error ? e.message : String(e) })); },
    );
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => { timer ??= setTimeout(() => { timer = undefined; void load(); }, 120); };
    const off = [bus.on('data:changed', (p) => { if (CASE_TABLES.has(p.table)) later(); }), bus.on('case:changed', later)];
    return () => { alive = false; clearTimeout(timer); off.forEach((stop) => stop()); };
  }, [key, tick]);
  return { ...state, reload: () => setTick((n) => n + 1) };
}
