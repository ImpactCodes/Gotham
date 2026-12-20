/**
 * Zustand der Graphansicht außerhalb der Komponenten. Der Graph selbst (graphology) und seine Ansicht mit Undo/Redo
 * (`GraphView` aus der Logik) leben hier, damit Bus-Aufträge und Menüs auch ohne eingehängte Ansicht ankommen.
 */
import { create } from 'zustand';
import type { Row } from '@/core/contracts';
import { buildGraph, GraphView, type EvidenceList, type GraphFilter, type Group, type PathResult } from './logic';

export type Inspect =
  | { kind: 'sources'; nodeId: string; status: 'loading' | 'ok' | 'error'; list?: EvidenceList; error?: string }
  | { kind: 'documents'; nodeId: string; status: 'loading' | 'ok' | 'error'; rows?: Row[]; error?: string }
  | null;

export interface PathState extends PathResult { from: string; to: string; fromLabel: string; toLabel: string }

interface GraphUi {
  view: GraphView;
  /** Zähler für Änderungen am Inhalt (Laden, Zusammenführen, Entfernen) */
  revision: number;
  title: string | null;
  filter: GraphFilter;
  /** gewählte Knoten in Klickreihenfolge */
  selected: string[];
  /** gewählte Beziehung */
  edge: string | null;
  hovered: string | null;
  path: PathState | null;
  groups: Group[];
  clusterInfo: { count: number; modularity: number } | null;
  busy: string | null;
  error: string | null;
  /** Höchstzahl Knoten je Abfrage */
  limit: number;
  /** Vorschläge (ungeprüft) mitladen */
  includeProposed: boolean;
  /** Layouts lassen von Hand verschobene Knoten stehen */
  keepManual: boolean;
  saved: { id: string; name: string } | null;
  inspect: Inspect;
  dialog: null | { kind: 'around'; ids: string[] } | { kind: 'save' } | { kind: 'open' } | { kind: 'add' };
  /** Hinweise aus der letzten Abfrage (gekürzt, ausgeblendete Treffer, Beziehungen ohne geladene Enden) */
  notice: string | null;
}

export const emptyView = () => new GraphView(buildGraph({ nodes: [], edges: [], truncated: false }));

export const useGraphUi = create<GraphUi>(() => ({
  view: emptyView(), revision: 0, title: null, filter: {}, selected: [], edge: null, hovered: null, path: null, groups: [], clusterInfo: null,
  busy: null, error: null, limit: 300, includeProposed: true, keepManual: true, saved: null, inspect: null, dialog: null, notice: null,
}));

export const bump = () => useGraphUi.setState((s) => ({ revision: s.revision + 1 }));

/* Sigma 4 verträgt nicht, dass in einem Zug Knoten hinzukommen und danach alle Größen gesetzt werden (`mergeGraphData`):
   Die Teilaktualisierung meldet „can't be repaint“ und bricht das Zusammenführen ab. Deshalb schweigt der Graph während
   des Zusammenführens, danach zeichnet Sigma einmal vollständig neu. */
let quiet = 0;
let refresher: (() => void) | null = null;
export const setRefresher = (fn: (() => void) | null) => { refresher = fn; };
export async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const g = useGraphUi.getState().view.graph as unknown as { emit: (...a: unknown[]) => boolean };
  const emit = g.emit;
  if (quiet++ === 0) g.emit = () => false;
  try { return await run(); } finally {
    if (--quiet === 0) { g.emit = emit; refresher?.(); }
  }
}
export const graphOf = () => useGraphUi.getState().view.graph;

export function select(ids: string[], o: { add?: boolean } = {}) {
  useGraphUi.setState((s) => {
    if (!o.add) return { selected: ids, edge: null };
    const set = new Set(s.selected);
    for (const id of ids) { if (set.has(id)) set.delete(id); else set.add(id); }
    return { selected: [...set], edge: null };
  });
}
