import type { Row } from '@/core/contracts';
import type { Bi } from '@/core/types';
import type { EvidenceRef } from '@/modules/graph/logic/evidence';

export type { EvidenceRef };

/** Herkunft einer Angabe. `import` und `source` stammen aus einer Quelle, `manual` vom Nutzer, `ai` von der KI. */
export type Origin = 'manual' | 'import' | 'source' | 'ai';

/** Wie belastbar eine Angabe belegt ist. Nur `sourced` ist eine belegte Aussage. */
export type Basis =
  | 'sourced'      // Quelle oder Fundstelle hinterlegt
  | 'manual'       // vom Nutzer eingetragen, ohne Beleg: eigene Einschätzung
  | 'ai'           // von der KI vorgeschlagen, ungeprüft
  | 'unsourced';   // als Import gekennzeichnet, aber der Quellendatensatz fehlt

/** Kurzangaben zu einem Objekt, die gleichnamige Objekte auseinanderhalten */
export interface ObjectRef {
  id: string; name: string;
  type: string; typeLabel: Bi;
  country: string | null;
  /** Unterscheidungsmerkmale in fester Reihenfolge: Typ, Land, Kennungen, bei Bedarf mehr */
  distinction: string[];
  origin: string;
}

export interface ExternalId {
  /** Register in Kleinbuchstaben: `wikidata`, `lei`, `gnd` … oder `quelle:kennung` */
  register: string; label: string; value: string;
  /** Adresse des Eintrags beim Register, soweit das Muster bekannt ist */
  url: string | null;
  /** Das Register vergibt je Objekt genau eine Kennung: zwei verschiedene Werte heißen zwei verschiedene Objekte. */
  unique: boolean;
}

/** Quellendatensatz, aus dem eine Angabe stammt */
export interface SourceRef {
  recordId: string;
  sourceId: string; sourceName: string;
  license: string | null; attribution: string | null;
  /** Kennung beim Anbieter, ohne Versionszusatz */
  nativeId: string;
  url: string | null; title: string | null;
  /** Stand des Datensatzes beim Anbieter (Veröffentlichung) */
  publishedAt: number | null;
  /** Abrufzeit */
  fetchedAt: number | null;
  /** Schlüssel gemeinsamer Herkunft: gleiche Schlüssel zählen als eine Bestätigung */
  originKey: string;
}

export interface StatementValue {
  id: string; value: string;
  /** Gültigkeit der Angabe (nicht Abruf- oder Erfassungszeit); null = unbekannt oder offen */
  validFrom: number | null; validTo: number | null;
  /** gilt zum Betrachtungszeitpunkt */
  current: boolean;
  origin: string; basis: Basis;
  source: SourceRef | null;
  /** Fundstelle, falls die Angabe auf einen Beleg zeigt */
  evidence: EvidenceRef | null;
  /** Erfassungszeit in der App */
  createdAt: number;
}

export interface StatementGroup {
  key: string; label: Bi;
  values: StatementValue[];
  /** Für diese Angabe gilt nur ein Wert zur selben Zeit, es liegen aber mehrere verschiedene geltende Werte vor. */
  contradiction: boolean;
  /** Je verschiedenem geltendem Wert: wer ihn stützt. Gleiche Herkunft zählt einmal; Nutzer und KI sind keine Bestätigung. */
  support: { value: string; independent: number; sources: string[]; manual: boolean; ai: boolean }[];
}

export interface RelationView {
  id: string; type: string; label: string | null;
  /** out: dieses Objekt → anderes · in: anderes → dieses Objekt */
  direction: 'out' | 'in';
  /** null: Das andere Objekt gibt es nicht mehr. */
  other: ObjectRef | null;
  status: 'confirmed' | 'proposed' | 'rejected' | string;
  origin: string; confidence: number | null; rationale: string | null;
  validFrom: number | null; validTo: number | null; current: boolean;
  evidence: EvidenceRef[];
  /** Zahl unabhängiger Fundstellen (gleiche Herkunft zählt einmal) */
  independent: number;
  /** Als bestätigt geführt, aber ohne jede Fundstelle: Die Oberfläche muss das zeigen. */
  unsupported: boolean;
  row: Row;
}

export interface ClaimView {
  id: string; predicate: string; value: string | null;
  /** Objekt, auf das die Aussage zeigt */
  object: ObjectRef | null;
  /** subject: Aussage über dieses Objekt · object: Aussage über ein anderes, die dieses nennt */
  role: 'subject' | 'object';
  status: 'open' | 'supported' | 'disputed' | 'rejected' | string;
  origin: string; confidence: number | null; caseId: string | null;
  validFrom: number | null; validTo: number | null;
  evidence: EvidenceRef[]; independent: number;
  row: Row;
}

export interface HistoryChange { field: string; before: unknown; after: unknown }
export interface ObjectHistoryEntry {
  id: number; at: number;
  actor: 'user' | 'ai' | 'system' | string;
  action: 'insert' | 'update' | 'delete' | 'merge' | 'unmerge' | string;
  table: string; rowId: string;
  /** Bezeichnung des Kerns, z. B. „update entities: Siemens AG“ */
  label: string;
  changes: HistoryChange[];
  /** rückgängig gemacht */
  undone: boolean;
}

export interface MergeRecord {
  mergeId: string;
  /** winner: Ein anderer Datensatz wurde in dieses Objekt übernommen · loser: Dieses Objekt ging in ein anderes auf */
  role: 'winner' | 'loser';
  other: { id: string; name: string | null };
  at: number; undoneAt: number | null;
  /** Kennungen des übernommenen Datensatzes, die am Objekt nicht stehen, weil dort schon ein anderer Wert gilt */
  otherIds: ExternalId[];
}

export interface ObjectFile {
  id: string;
  /** Die angefragte Kennung gehört zu einem verschmolzenen Datensatz; gezeigt wird das Objekt, in dem er aufging. */
  redirectedFrom: string | null;
  ref: ObjectRef;
  name: string; type: string; typeLabel: Bi;
  aliases: string[];
  description: string | null;
  country: string | null; lat: number | null; lon: number | null;
  externalIds: ExternalId[];
  origin: string; createdAt: number; updatedAt: number;
  /** strukturierte Eigenschaften, je Schlüssel mit allen Werten und ihrer Herkunft */
  properties: StatementGroup[];
  /** bestätigte Beziehungen zu Organisationen, Unternehmen und Behörden */
  organizations: RelationView[];
  relationships: { confirmed: RelationView[]; proposed: RelationView[]; rejectedCount: number };
  claims: ClaimView[];
  documents: { id: string; title: string; via: 'evidence' | 'note'; page: number | null; missing: boolean }[];
  events: { id: string; title: string; eventTime: number | null; publishedAt: number | null; firstSeenAt: number | null; sourceId: string | null; missing: boolean }[];
  articles: { id: string; title: string; publisher: string | null; publishedAt: number | null; url: string | null; clusterId: string | null }[];
  /** Fundstellen, die das Objekt selbst belegen */
  evidence: EvidenceRef[];
  /** alle Quellendatensätze, auf die sich Angaben dieser Akte stützen */
  sources: SourceRef[];
  history: ObjectHistoryEntry[];
  merges: MergeRecord[];
  notes: Row[];
  /** manuelle Einschätzungen (Notizen der Art `assessment`), getrennt von belegten Aussagen */
  assessments: Row[];
  hypotheses: Row[];
  openQuestions: Row[];
  /** KI-Text, immer als solcher zu kennzeichnen; null = keiner */
  aiSummary: { text: string; generatedByAi: true } | null;
  /** ungeprüfte KI-Vorschläge, die dieses Objekt nennen */
  aiProposals: Row[];
  cases: { id: string; caseNo: string; title: string; status: string }[];
  /** Zahl der Angaben nach Belegart: Grundlage für „jede Aussage ist rückverfolgbar“ */
  traceability: Record<Basis, number>;
  /** Teile der Akte, die nicht geladen werden konnten (die übrigen sind vollständig) */
  partial: { section: string; message: string }[];
}
