/**
 * Zustand der Dokumentoberfläche außerhalb der Komponenten: gewähltes Dokument, Version, Seite, Sprungziel einer Fundstelle,
 * Filter der Liste, Vergleich. Andere Module öffnen Dokumente über `openDocument` oder das Fenster `evidence`.
 */
import { create } from 'zustand';
import { openView } from '@/core/store';

export type DocTab = 'preview' | 'annotations' | 'versions' | 'compare' | 'meta' | 'ai';

/** Zeichenbereich, der hervorgehoben und ins Bild gerückt werden soll. `seq` wächst bei jedem Sprung. */
export interface Target { documentId: string; version: number | null; page: number; start: number | null; end: number | null; seq: number }
export interface CompareSide { documentId: string; version: number | null }

interface DocsUi {
  activeId: string | null;
  /** null = aktuelle Version */
  version: number | null;
  page: number;
  tab: DocTab;
  target: Target | null;
  compare: { a: CompareSide | null; b: CompareSide | null };
  /** Text der Volltextsuche über alle Abschnitte */
  fulltext: string;
  /** Zähler: die Ansicht öffnet den Dateidialog, sobald sie ihn sieht */
  pickTick: number;
  /** Zähler: Suchfeld fokussieren (Strg+F) */
  focusTick: number;
  /** Warteschlange der Importe aufgeklappt */
  queueOpen: boolean;
}

export const useDocsUi = create<DocsUi>(() => ({
  activeId: null, version: null, page: 1, tab: 'preview', target: null, compare: { a: null, b: null },
  fulltext: '', pickTick: 0, focusTick: 0, queueOpen: false,
}));

let seq = 0;

/** Wählt ein Dokument in der Ansicht und springt auf Seite und Zeichenbereich. */
export function selectDocument(documentId: string, o: { version?: number | null; page?: number | null; start?: number | null; end?: number | null; tab?: DocTab } = {}) {
  const page = o.page && o.page > 0 ? o.page : 1;
  useDocsUi.setState({
    activeId: documentId, version: o.version ?? null, page, tab: o.tab ?? 'preview',
    target: o.start != null || o.page != null ? { documentId, version: o.version ?? null, page, start: o.start ?? null, end: o.end ?? null, seq: ++seq } : null,
  });
}

/** Öffnet die Ansicht DOCUMENTS mit diesem Dokument. */
export function openDocument(documentId: string, o: Parameters<typeof selectDocument>[1] = {}) {
  selectDocument(documentId, o);
  openView('documents');
}

/** Dateiauswahl anfordern (Strg+I, Knopf „Importieren“). */
export const requestPick = () => useDocsUi.setState((s) => ({ pickTick: s.pickTick + 1 }));
