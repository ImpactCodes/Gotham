/**
 * Zustand des Quellenmanagers außerhalb der Komponenten: Reiter, Filter, gewählte Quelle und die laufende Sammelprüfung.
 * Die Sammelprüfung läuft hier weiter, auch wenn die Ansicht kurz verlassen wird; ein zweiter Start wartet nicht.
 */
import { create } from 'zustand';
import { openView } from '@/core/store';
import { checkAll, type CheckAllResult, type CheckResult, type SourceAccess } from './logic';

export type SourcesTab = 'sources' | 'providers' | 'log';
export type AccessFilter = SourceAccess | 'all';

export interface CheckRun {
  running: boolean;
  done: number; total: number;
  /** jüngstes Ergebnis zuerst, bis das Ganze fertig ist */
  results: CheckResult[];
  summary: CheckAllResult['summary'] | null;
  tookMs: number | null;
  aborted: boolean;
  startedAt: number;
  scope: 'enabled' | 'all';
}

interface SourcesUi {
  tab: SourcesTab;
  access: AccessFilter;
  /** nur Quellen mit Störung (Fehler, ältere Daten, Kontingent, Pause, Schlüssel fehlt) */
  problemsOnly: boolean;
  selectedId: string | null;
  check: CheckRun | null;
}

export const useSourcesUi = create<SourcesUi>(() => ({ tab: 'sources', access: 'all', problemsOnly: false, selectedId: null, check: null }));

let controller: AbortController | null = null;

/** Prüft alle aktiven Quellen (oder alle nutzbaren mit `scope: 'all'`), höchstens vier gleichzeitig. */
export async function runCheckAll(scope: 'enabled' | 'all' = 'enabled'): Promise<void> {
  if (useSourcesUi.getState().check?.running) return;
  controller = new AbortController();
  const startedAt = Date.now();
  useSourcesUi.setState({ check: { running: true, done: 0, total: 0, results: [], summary: null, tookMs: null, aborted: false, startedAt, scope } });
  const r = await checkAll({
    concurrency: 4, scope, signal: controller.signal,
    onProgress: (done, total, last) => useSourcesUi.setState((s) => (s.check ? { check: { ...s.check, done, total, results: [last, ...s.check.results] } } : s)),
  });
  controller = null;
  useSourcesUi.setState({ check: { running: false, done: r.results.length, total: r.summary.total, results: r.results, summary: r.summary, tookMs: r.tookMs, aborted: r.aborted, startedAt, scope } });
}

export const abortCheckAll = () => controller?.abort();

/** Öffnet den Quellenmanager, optional mit einer gewählten Quelle */
export function openSources(opts: { select?: string; tab?: SourcesTab; problemsOnly?: boolean } = {}): void {
  useSourcesUi.setState((s) => ({
    tab: opts.tab ?? (opts.select ? 'sources' : s.tab),
    selectedId: opts.select ?? s.selectedId,
    problemsOnly: opts.problemsOnly ?? (opts.select ? false : s.problemsOnly),
    access: opts.select ? 'all' : s.access,
  }));
  openView('sources');
}
