/**
 * Berichtsmodell (Anforderung 28). Reine Daten ohne HTML: Alle sieben Ausgabeformate entstehen daraus, und eine als JSON
 * exportierte Fassung lässt sich wieder einlesen (`parseReportModel`), ohne dass darin gespeicherter Text als Markup wirkt.
 */
import type { Bi } from '@/core/types';

export const REPORT_FORMAT = 'gotham-report';
export const REPORT_VERSION = 1;

export type ReportFormat = 'pdf' | 'html' | 'markdown' | 'json' | 'csv' | 'geojson' | 'graphml';

/** Die 15 Abschnitte in der Reihenfolge von Anforderung 28 */
export type SectionId =
  | 'title' | 'summary' | 'question' | 'period' | 'datasources' | 'findings' | 'organizations' | 'chronology'
  | 'maps' | 'graphs' | 'relations' | 'contradictions' | 'uncertainties' | 'questions' | 'bibliography';

/**
 * Grundlage einer Aussage.
 * - `sourced`: belegpflichtig und belegt (`refs` nicht leer)
 * - `unsourced`: belegpflichtig, aber ohne Beleg; steht zusätzlich im Abschnitt „Unsicherheiten“
 * - `assessment`: ausdrücklich als Einschätzung des Bearbeiters geschrieben, keine Tatsachenbehauptung
 * - `user`: vom Nutzer geschriebener Text ohne Tatsachenanspruch (Recherchefrage, Beschreibung der Akte)
 * - `hypothesis`: Vermutung, ungeprüft · `question`: offene Frage
 */
export type Basis = 'sourced' | 'unsourced' | 'assessment' | 'user' | 'hypothesis' | 'question';

/**
 * Kennzeichen, die in jeder Ausgabe sichtbar werden.
 * ai: von der KI erzeugt und nicht übernommen · ai_accepted: KI-Text, vom Nutzer übernommen · proposed: vorgeschlagene,
 * nicht bestätigte Beziehung · disputed: bestritten · open: noch nicht geprüft · single_source: nur eine unabhängige Herkunft ·
 * missing_source: ein Beleg verweist auf einen gelöschten Eintrag · confirmed_unsourced: bestätigt, aber ohne Beleg ·
 * undated: ohne Datum
 */
export type Flag = 'ai' | 'ai_accepted' | 'proposed' | 'disputed' | 'open' | 'single_source' | 'missing_source' | 'confirmed_unsourced' | 'undated';

export interface Statement {
  /** stabil, z. B. `claim:<id>`, `rel:<id>`, `note:<id>`, `entity:<id>` */
  id: string;
  /** Klartext, nie Markup */
  text: string;
  basis: Basis;
  /** Nummern im Quellenverzeichnis (`ReportModel.sources[n - 1]`), Reihenfolge der ersten Nennung */
  refs: number[];
  flags: Flag[];
  /** Unabhängige Herkünfte der Belege: gleiche Herkunft (origin_key, Dokument, Meldungsgruppe) zählt einmal */
  independent?: number;
  /** Zusatz in kleiner Schrift (Begründung, Gültigkeit, Status) */
  detail?: string;
  /** Rückverweis in die Datenbank */
  ref?: { table: string; id: string };
  /** Abschnitt, in dem die Aussage steht (für Verweise aus „Unsicherheiten“) */
  section?: SectionId;
}

export type TableId = 'chronology' | 'organizations' | 'places' | 'datasources' | 'sources';

export type Block =
  | { type: 'text'; text: string; label?: Bi; flags?: Flag[]; basis?: Basis }
  | { type: 'facts'; rows: { label: Bi; value: string }[] }
  | { type: 'statements'; title?: Bi; items: Statement[] }
  | { type: 'table'; table: TableId; title?: Bi }
  | { type: 'figure'; figure: 'graph' | 'map'; title: Bi; caption: Bi }
  | { type: 'note'; text: Bi };

export interface Section {
  id: SectionId;
  /** 1 bis 15 */
  n: number;
  title: Bi;
  blocks: Block[];
  /** Ehrlicher Hinweis, warum der Abschnitt leer ist; null = hat Inhalt */
  empty: Bi | null;
}

/** Eintrag im Quellenverzeichnis: genau eine Belegstelle */
export interface SourceEntry {
  n: number;
  /** Schlüssel für die Zusammenfassung gleicher Belegstellen */
  key: string;
  kind: 'document' | 'article' | 'event' | 'record' | 'url' | 'none';
  title: string;
  /** Verlag, Datenquelle oder Herausgeber */
  publisher: string | null;
  /** nur http(s), ohne Zugangsdaten */
  url: string | null;
  documentId: string | null;
  /** Originaldateiname des Dokuments (kein Speicherpfad) */
  fileName: string | null;
  version: number | null;
  page: number | null;
  startChar: number | null;
  endChar: number | null;
  quote: string | null;
  publishedAt: number | null;
  /** Abrufzeit (Meldungen, Ereignisse, Registerdaten) */
  fetchedAt: number | null;
  /** Import des Dokuments */
  importedAt: number | null;
  /** Zeitpunkt, zu dem der Beleg in der Akte erfasst wurde */
  recordedAt: number | null;
  /** Gemeinsame Herkunft (gleichlautende Meldungen, gleiches Dokument) */
  origin: string | null;
  license: string | null;
  /** Der Beleg verweist auf einen Eintrag, den es nicht mehr gibt */
  missing: boolean;
  ref: { table: string; id: string } | null;
}

export type TimeBasis = 'event' | 'published' | 'seen' | 'valid_from' | 'valid_to' | 'document' | 'none';

export interface ChronologyRow {
  id: string;
  at: number | null;
  basis: TimeBasis;
  kind: 'event' | 'article' | 'claim' | 'relationship' | 'document';
  title: string;
  place: string | null;
  refs: number[];
  flags: Flag[];
}

export interface OrganizationRow {
  id: string;
  name: string;
  type: string;
  typeLabel: string;
  country: string | null;
  description: string | null;
  aliases: string[];
  externalIds: Record<string, string>;
  origin: string;
  refs: number[];
  flags: Flag[];
}

export interface PlaceRow {
  id: string;
  name: string;
  kind: 'location' | 'entity' | 'event' | 'article';
  lat: number;
  lon: number;
  at: number | null;
  note: string | null;
  refs: number[];
  flags: Flag[];
}

export interface DataSourceRow {
  kind: 'document' | 'news' | 'dataset' | 'web' | 'register';
  name: string;
  detail: string;
  count: number;
  license: string | null;
}

/** Objekte und Beziehungen in der Form der Graph-Logik (`buildGraph`), bereinigt */
export interface ReportGraph {
  nodes: { id: string; name: string; type: string; country: string | null; lat: number | null; lon: number | null; origin: string; description: string | null }[];
  edges: {
    id: string; from_id: string; to_id: string; type: string; label: string | null; status: 'confirmed' | 'proposed';
    origin: string; confidence: number | null; valid_from: number | null; valid_to: number | null; rationale: string | null;
    evidenceCount: number | null; evidenceIndependent: number | null; refs: number[];
  }[];
  truncated: boolean;
}

export interface ReportOptions {
  /** Vorgeschlagene Beziehungen in „Dokumentierte Zusammenhänge“ aufnehmen (gekennzeichnet). Standard: nein */
  includeProposed?: boolean;
  /** Ungeprüfte KI-Inhalte (Vorschläge, KI-Zusammenfassungen) aufnehmen (gekennzeichnet). Standard: nein */
  includeAi?: boolean;
  /** Bearbeiter auf dem Titelblatt; Standard: Einstellung `reports.author` */
  author?: string;
  /** Notizen, die als Executive Summary gelten; Standard: Einschätzungen mit „Zusammenfassung“/„Summary“/„Fazit“ im Titel */
  summaryNoteIds?: string[];
  /** Zeitpunkt der Erstellung (Tests) */
  now?: number;
}

export interface ReportStats {
  statements: number;
  sourced: number;
  unsourced: number;
  assessments: number;
  aiMarked: number;
  proposedOmitted: number;
  aiOmitted: number;
  contradictions: number;
  sources: number;
  /** Ersetzte Zugangsdaten und lokale Pfade */
  redactions: number;
}

export interface ReportModel {
  format: typeof REPORT_FORMAT;
  version: typeof REPORT_VERSION;
  /** gesetzt, sobald der Bericht in `reports` gespeichert ist */
  id: string | null;
  caseId: string;
  caseNo: string;
  title: string;
  author: string;
  createdAt: number;
  /** Stand der Akte beim Erstellen */
  caseUpdatedAt: number | null;
  options: { includeProposed: boolean; includeAi: boolean };
  period: { from: number | null; to: number | null; basis: 'case' | 'derived' | 'none' };
  sections: Section[];
  sources: SourceEntry[];
  tables: {
    chronology: ChronologyRow[];
    organizations: OrganizationRow[];
    places: PlaceRow[];
    datasources: DataSourceRow[];
  };
  graph: ReportGraph;
  stats: ReportStats;
}

export const SECTION_TITLES: Record<SectionId, Bi> = {
  title: { de: 'Titelblatt', en: 'Title page' },
  summary: { de: 'Executive Summary', en: 'Executive summary' },
  question: { de: 'Recherchefrage', en: 'Research question' },
  period: { de: 'Untersuchungszeitraum', en: 'Period under review' },
  datasources: { de: 'Verwendete Datenquellen', en: 'Data sources used' },
  findings: { de: 'Wesentliche Erkenntnisse', en: 'Key findings' },
  organizations: { de: 'Relevante Organisationen', en: 'Relevant organisations' },
  chronology: { de: 'Chronologie', en: 'Chronology' },
  maps: { de: 'Kartenansichten', en: 'Map views' },
  graphs: { de: 'Beziehungsgraphen', en: 'Relationship graphs' },
  relations: { de: 'Dokumentierte Zusammenhänge', en: 'Documented connections' },
  contradictions: { de: 'Widersprüche', en: 'Contradictions' },
  uncertainties: { de: 'Unsicherheiten', en: 'Uncertainties' },
  questions: { de: 'Offene Fragen', en: 'Open questions' },
  bibliography: { de: 'Quellenverzeichnis', en: 'List of sources' },
};
export const SECTION_ORDER: SectionId[] = [
  'title', 'summary', 'question', 'period', 'datasources', 'findings', 'organizations', 'chronology',
  'maps', 'graphs', 'relations', 'contradictions', 'uncertainties', 'questions', 'bibliography',
];

export const FLAG_LABEL: Record<Flag, Bi> = {
  ai: { de: 'KI-Vorschlag, ungeprüft', en: 'AI suggestion, unreviewed' },
  ai_accepted: { de: 'KI-Text, vom Nutzer übernommen', en: 'AI text, accepted by the user' },
  proposed: { de: 'vorgeschlagen, nicht bestätigt', en: 'proposed, not confirmed' },
  disputed: { de: 'bestritten', en: 'disputed' },
  open: { de: 'noch nicht geprüft', en: 'not yet verified' },
  single_source: { de: 'nur eine unabhängige Quelle', en: 'single independent source' },
  missing_source: { de: 'Beleg verweist auf gelöschten Eintrag', en: 'evidence points to a deleted entry' },
  confirmed_unsourced: { de: 'bestätigt, aber ohne Beleg', en: 'confirmed, but without evidence' },
  undated: { de: 'ohne Datum', en: 'undated' },
};

export const BASIS_LABEL: Record<Basis, Bi> = {
  sourced: { de: 'belegt', en: 'sourced' },
  unsourced: { de: 'unbelegt', en: 'unsourced' },
  assessment: { de: 'Einschätzung', en: 'Assessment' },
  user: { de: 'Angabe des Bearbeiters', en: 'Analyst input' },
  hypothesis: { de: 'Hypothese', en: 'Hypothesis' },
  question: { de: 'Frage', en: 'Question' },
};

export const TIME_BASIS_LABEL: Record<TimeBasis, Bi> = {
  event: { de: 'Ereigniszeit', en: 'Event time' },
  published: { de: 'Veröffentlichung', en: 'Published' },
  seen: { de: 'erste Sichtung', en: 'First seen' },
  valid_from: { de: 'gültig ab', en: 'Valid from' },
  valid_to: { de: 'gültig bis', en: 'Valid until' },
  document: { de: 'Dokumentdatum', en: 'Document date' },
  none: { de: 'ohne Datum', en: 'Undated' },
};

export const FORMAT_INFO: Record<ReportFormat, Bi & { ext: string; mime: string }> = {
  pdf: { de: 'PDF', en: 'PDF', ext: 'pdf', mime: 'application/pdf' },
  html: { de: 'HTML (druckfähig)', en: 'HTML (printable)', ext: 'html', mime: 'text/html' },
  markdown: { de: 'Markdown', en: 'Markdown', ext: 'md', mime: 'text/markdown' },
  json: { de: 'JSON (vollständig, wieder einlesbar)', en: 'JSON (complete, re-importable)', ext: 'json', mime: 'application/json' },
  csv: { de: 'CSV (Chronologie, Quellen, Organisationen)', en: 'CSV (chronology, sources, organisations)', ext: 'csv', mime: 'text/csv' },
  geojson: { de: 'GeoJSON (Orte)', en: 'GeoJSON (places)', ext: 'geojson', mime: 'application/geo+json' },
  graphml: { de: 'GraphML (Beziehungen)', en: 'GraphML (relationships)', ext: 'graphml', mime: 'application/graphml+xml' },
};
