import type { MultiDirectedGraph } from 'graphology';
import type { Row } from '@/core/contracts';
import type { Bi } from '@/core/types';

export type RelationStatus = 'confirmed' | 'proposed' | 'rejected';

/** Attribute heißen bewusst nicht `type`: Sigma liest dieses Feld als Namen eines Zeichenprogramms. */
export interface NodeAttrs {
  label: string;
  entityType: string;
  x: number; y: number;
  size: number;
  /** vom Nutzer festgesetzt */
  fixed: boolean;
  /** vom Nutzer verschoben; Layouts lassen die Position stehen */
  manual: boolean;
  /** vom Nutzer ausgeblendet (unabhängig vom Filter) */
  hidden: boolean;
  country: string | null;
  lat: number | null; lon: number | null;
  origin: string;
  row: Row;
}

export interface EdgeAttrs {
  label: string;
  relType: string;
  status: RelationStatus;
  /** true = nicht geprüft, gestrichelt zeichnen */
  proposed: boolean;
  confidence: number | null;
  validFrom: number | null; validTo: number | null;
  origin: string;
  rationale: string | null;
  /**
   * Belege zu dieser Beziehung: Zeilen in `evidence` und davon unabhängige Herkünfte (Meldungen mit gleichem
   * `origin_key` zählen einmal). null, wenn die Beziehung nicht aus einer Graphabfrage stammt. „Bestätigt" mit 0 Belegen
   * heißt: von jemandem bestätigt, aber durch nichts belegt.
   */
  evidenceCount: number | null;
  evidenceIndependent: number | null;
  row: Row;
}

export interface GraphAttrs {
  /** Der Kern hat die Ergebnismenge einer Nachbarschaftsabfrage gekürzt. Ein nicht gefundener Weg zählt nicht dazu. */
  truncated: boolean;
  /** Zahl der Nachbarn, die die letzte gekürzte Abfrage am Limit ausgelassen hat */
  omitted?: number;
}

export type GothamGraph = MultiDirectedGraph<NodeAttrs, EdgeAttrs, GraphAttrs>;
export interface Point { x: number; y: number }
export type Positions = Map<string, Point>;
/** Sichtbare Teilmenge eines Graphen, Ergebnis von filterGraph */
export interface Visibility { nodes: Set<string>; edges: Set<string> }

/** Zielabstand benachbarter Knoten in Grapheinheiten, für alle Layouts gleich. */
export const SPACING = 60;

/** Objekttypen aus Abschnitt 18. Andere Werte in `entities.type` bleiben unverändert erhalten. */
export const OBJECT_TYPES: Record<string, Bi> = {
  organization: { de: 'Organisation', en: 'Organization' },
  company: { de: 'Unternehmen', en: 'Company' },
  authority: { de: 'Behörde', en: 'Authority' },
  official: { de: 'Öffentlicher Funktionsträger', en: 'Public official' },
  country: { de: 'Land', en: 'Country' },
  place: { de: 'Ort', en: 'Place' },
  event: { de: 'Ereignis', en: 'Event' },
  publication: { de: 'Publikation', en: 'Publication' },
  project: { de: 'Projekt', en: 'Project' },
  contract: { de: 'Vertrag', en: 'Contract' },
  program: { de: 'Förderprogramm', en: 'Funding program' },
  article: { de: 'Nachricht', en: 'News article' },
  source: { de: 'Quelle', en: 'Source' },
  custom: { de: 'Benutzerdefiniert', en: 'Custom' },
};
export const objectTypeLabel = (type: string): Bi => OBJECT_TYPES[type] ?? { de: type, en: type };
