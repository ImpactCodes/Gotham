/**
 * Mehrere gleichzeitig geöffnete Fälle. Der aktive Fall ist der, in den `addToCase` aus `@/core/actions` ablegt
 * (`useSelection.activeCaseId`); die Liste bleibt über Neustarts erhalten (Einstellung `cases.open`).
 */
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { bus } from '@/core/bus';
import { db } from '@/core/db';
import { getCustom, setCustom } from '@/core/settings';
import { useSelection } from '@/core/store';
import { loadCase, type CaseFile } from './file';

export const MAX_OPEN_CASES = 12;
const SETTING = 'cases.open';
interface Stored { open: string[]; activeId: string | null }
const EMPTY: Stored = { open: [], activeId: null };

interface OpenCasesState extends Stored {
  /** Öffnet den Fall (falls noch nicht offen) und macht ihn aktiv. Bei voller Liste weicht der am längsten offene. */
  openCase(id: string): void;
  closeCase(id: string): void;
  /** Aktiven Fall wechseln; null = keiner aktiv (Ablegen fragt dann nach) */
  activate(id: string | null): void;
}

function commit(next: Stored) {
  useOpenCases.setState(next);
  setCustom(SETTING, next);
  if (useSelection.getState().activeCaseId !== next.activeId) useSelection.getState().setCase(next.activeId);
}

export const useOpenCases = create<OpenCasesState>((_set, get) => ({
  ...EMPTY,
  openCase(id) {
    const open = get().open.includes(id) ? get().open : [...get().open, id].slice(-MAX_OPEN_CASES);
    commit({ open, activeId: id });
  },
  closeCase(id) {
    const { open, activeId } = get();
    const at = open.indexOf(id);
    if (at < 0) return;
    const rest = open.filter((x) => x !== id);
    // der Nachbar wird aktiv, damit das Schließen eines Reiters nicht ins Leere führt
    commit({ open: rest, activeId: activeId === id ? rest[Math.min(at, rest.length - 1)] ?? null : activeId });
  },
  activate(id) {
    if (id != null && !get().open.includes(id)) return get().openCase(id);
    commit({ open: get().open, activeId: id });
  },
}));

export const openCase = (id: string) => useOpenCases.getState().openCase(id);
export const closeCase = (id: string) => useOpenCases.getState().closeCase(id);
export const activateCase = (id: string | null) => useOpenCases.getState().activate(id);

/** Stellt die geöffneten Fälle nach dem Start wieder her. Gelöschte Fälle fallen heraus; archivierte bleiben geöffnet. */
export async function restoreOpenCases(): Promise<Stored> {
  const stored = getCustom<Stored>(SETTING, EMPTY);
  const wanted = Array.isArray(stored?.open) ? stored.open.filter((x): x is string => typeof x === 'string').slice(-MAX_OPEN_CASES) : [];
  const found = wanted.length ? new Set((await db.list('cases', { where: [['id', 'in', wanted]], limit: wanted.length })).map((c) => c.id as string)) : new Set<string>();
  const open = wanted.filter((id) => found.has(id));
  const next = { open, activeId: stored?.activeId && open.includes(stored.activeId) ? stored.activeId : open.at(-1) ?? null };
  commit(next);
  return next;
}

/** Tabellen, deren Änderung eine Fallakte betreffen kann */
const CASE_TABLES = new Set(['cases', 'case_items', 'notes', 'claims', 'evidence', 'locations', 'reports', 'ai_conversations', 'graph_layouts', 'map_layouts', '*']);

/**
 * Ruft `onChange` auf, wenn sich der Fall geändert hat: nach `addToCase` (Ereignis `case:changed`) und nach Änderungen
 * an Tabellen der Fallakte, auch aus anderen Fenstern. Rückgabe meldet ab.
 */
export function watchCase(caseId: string, onChange: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const later = () => {
    if (timer) return;
    // mehrere Änderungen eines Schritts (Import, Rückgängig) lösen ein Nachladen aus
    timer = setTimeout(() => { timer = null; onChange(); }, 50);
  };
  const offCase = bus.on('case:changed', (p) => { if (p.caseId === caseId) later(); });
  const offData = bus.on('data:changed', (p) => { if (CASE_TABLES.has(p.table)) later(); });
  return () => { offCase(); offData(); if (timer) clearTimeout(timer); };
}

export interface CaseFileState {
  /** loading: erster Abruf · ok · missing: Fall gibt es nicht (mehr) · error: Abruf schlug fehl */
  status: 'loading' | 'ok' | 'missing' | 'error';
  file: CaseFile | null;
  error: Error | null;
  reload(): void;
}

/** Fallakte als Hook: lädt, hält sich bei Änderungen aktuell und zeigt bei einem Fehler die letzte Fassung weiter. */
export function useCaseFile(caseId: string | null): CaseFileState {
  const [state, setState] = useState<Omit<CaseFileState, 'reload'>>({ status: 'loading', file: null, error: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!caseId) { setState({ status: 'missing', file: null, error: null }); return; }
    let alive = true;
    const load = () => loadCase(caseId).then(
      (file) => { if (alive) setState({ status: file ? 'ok' : 'missing', file, error: null }); },
      (e) => { if (alive) setState((s) => ({ status: 'error', file: s.file, error: e instanceof Error ? e : new Error(String(e)) })); },
    );
    void load();
    const off = watchCase(caseId, () => void load());
    return () => { alive = false; off(); };
  }, [caseId, tick]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}
