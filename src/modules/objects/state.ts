/**
 * Zustand des Object Explorer außerhalb der Komponenten: Filter, Sortierung, Spalten, Auswahl, offene Dialoge.
 * Gefiltert, sortiert und gezählt wird im Kern (`queryObjects`); hier steht nur, was die Oberfläche verlangt.
 */
import { create } from 'zustand';
import type { MergeDecision, ObjectFilter, RegisterSource } from './logic';

export type ObjectsTab = 'table' | 'duplicates' | 'merges';

export type ObjectDialog =
  | { kind: 'create'; caseId?: string; name?: string }
  | { kind: 'edit'; id: string }
  | { kind: 'compare'; ids: string[] }
  /** Verschmelzen vorbereiten: `winnerId` bleibt, `loserId` geht darin auf. `decision` liegt vor, wenn der Kern Widersprüche meldet. */
  | { kind: 'merge'; winnerId: string; loserId: string; decision?: MergeDecision }
  | { kind: 'import'; source?: RegisterSource; intoEntityId?: string; query?: string; caseId?: string };

export interface ObjectSort { column: string; desc: boolean }

interface ObjectsUi {
  tab: ObjectsTab;
  filter: ObjectFilter;
  sort: ObjectSort;
  /** sichtbare Spalten in Reihenfolge; null = Standard */
  columns: string[] | null;
  selected: string[];
  /** wächst, wenn die Auswahl von außen geleert wird: Die Tabelle wird dann neu aufgebaut (siehe `clearSelection`) */
  selectionEpoch: number;
  /** Objekt, dessen Akte neben der Tabelle steht */
  activeId: string | null;
  dialog: ObjectDialog | null;
  /** Dublettensuche nur für dieses Objekt; null = ganzer Bestand */
  duplicatesFor: string | null;
  /** Kennungen der eingehängten Dialog-Gastgeber; nur der erste zeichnet */
  hosts: string[];
  focusTick: number;
}

export const NO_FILTER: ObjectFilter = {};
export const DEFAULT_SORT: ObjectSort = { column: 'name', desc: false };

export const useObjectsUi = create<ObjectsUi>(() => ({ tab: 'table', filter: NO_FILTER, sort: DEFAULT_SORT, columns: null, selected: [], selectionEpoch: 0, activeId: null, dialog: null, duplicatesFor: null, hosts: [], focusTick: 0 }));

export const showObjectDialog = (dialog: ObjectDialog | null) => useObjectsUi.setState({ dialog });
export const setObjectFilter = (patch: Partial<ObjectFilter>) => useObjectsUi.setState((s) => ({ filter: { ...s.filter, ...patch } }));
/**
 * Leert die Auswahl. Die Tabelle des Designsystems nimmt eine von außen gesetzte Auswahl nicht zuverlässig an (die Prop
 * `selected` führt dort zu einer Endlosschleife), deshalb wird sie über einen neuen Schlüssel neu aufgebaut.
 */
export const clearSelection = () => useObjectsUi.setState((s) => ({ selected: [], selectionEpoch: s.selectionEpoch + 1 }));
export const requestObjectFocus = () => useObjectsUi.setState((s) => ({ focusTick: s.focusTick + 1 }));

/** Zahl der gesetzten Filter, für „N Filter zurücksetzen“ */
export function activeFilters(f: ObjectFilter): number {
  return Number(!!f.types?.length) + Number(!!f.countries?.length) + Number(!!f.origins?.length) + Number(!!f.nameContains?.trim()) + Number(!!f.aliasContains?.trim())
    + Number(!!f.hasExternalId?.length) + Number(f.located !== undefined) + Number(f.hasAiSummary !== undefined) + Number(f.updatedFrom != null || f.updatedTo != null) + Number(!!f.ids);
}
