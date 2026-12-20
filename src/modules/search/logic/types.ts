import type { SearchHit, SearchQuery, SearchResult } from '@/core/contracts';
import type { BBox, Bi } from '@/core/types';

export type SearchKind = SearchHit['kind'];

/** Was die Oberfläche abfragt. Alles außer `text` ist optional und engt zusammen mit dem Text ein, nie aus. */
export interface SearchRequest {
  /** Rohtext samt Operatoren und Feldfiltern, siehe docs/ARCHITECTURE.md, Abschnitt Search */
  text: string;
  /** Objektarten (Dokument, Nachricht …); leer = alle */
  kinds?: SearchKind[];
  /** Objekttypen (`organization`, `company` …) oder Objektarten; mehrere sind Alternativen */
  types?: string[];
  country?: string;
  source?: string;
  /** Zeitraum aus der Datumsauswahl in Epoch-Millisekunden: `from` einschließlich, `to` ausschließlich */
  from?: number; to?: number;
  /** Kartenausschnitt west, süd, ost, nord */
  bbox?: BBox;
  /** Standard: Einstellung `search.fuzzy` */
  fuzzy?: boolean;
  /** false lässt KI-Texte (Zusammenfassungen) ganz aus der Suche */
  includeAi?: boolean;
  /** Seite ab 0 */
  page?: number;
  /** 1 bis 500, Standard 50 */
  pageSize?: number;
  /** false: nicht in die Suchhistorie schreiben (Vorschau, gespeicherte Abfrage im Hintergrund) */
  record?: boolean;
}

export type ProblemCode =
  | 'unclosed_quote' | 'unbalanced_paren' | 'bad_date' | 'empty_field' | 'dangling_operator' | 'empty_range' | 'bad_bbox'
  | 'too_long' | 'unknown_field' | 'filter_scope' | 'ignored_by_core';

export interface QueryProblem {
  code: ProblemCode;
  /** error: Die Abfrage wird nicht ausgeführt. warning: ausgeführt, aber anders als vielleicht gemeint. */
  level: 'error' | 'warning';
  message: Bi;
  /** Stelle im Text (UTF-16-Position), falls zuordenbar */
  start?: number; end?: number;
}

export interface TextPart { text: string; match: boolean }

export interface SearchHitView extends SearchHit {
  /** `${kind}:${refId}` */
  key: string;
  /** exact: Treffer der Abfrage · suggestion: Vorschlag der unscharfen Suche („Meinten Sie“), kein Treffer */
  origin: 'exact' | 'suggestion';
  /** Der Treffer besteht nur wegen eines KI-Texts; der Ausschnitt ist KI-Text und als solcher zu kennzeichnen. */
  isAi: boolean;
  /** Ausschnitt mit markierten Fundstellen, ohne Steuerzeichen */
  snippetParts: TextPart[];
  /** Titel mit markierten Suchwörtern */
  titleParts: TextPart[];
  kindLabel: Bi;
  typeLabel: Bi | null;
  /** Beschriftung des Datums je nach `atKind` („Ereignis am“, „geändert am“ …); null ohne Datum */
  dateLabel: Bi | null;
}

export interface SearchFailure {
  /** database: Fehler des Suchindex oder der Datenbank · unreachable: Kern antwortet nicht · internal: alles andere */
  kind: 'database' | 'unreachable' | 'internal';
  code: string;
  message: string;
}

interface Base { request: SearchRequest }
/** Leere Eingabe: nichts gesucht */
export interface SearchIdle extends Base { state: 'idle' }
/** Die Abfrage ist fehlerhaft und wurde nicht ausgeführt. */
export interface SearchInvalid extends Base { state: 'invalid'; problems: QueryProblem[] }
/** Die Suche selbst schlug fehl. Das ist nicht „keine Treffer“. */
export interface SearchFailed extends Base { state: 'error'; error: SearchFailure; warnings: QueryProblem[] }
export interface SearchPage extends Base {
  /** empty: kein exakter Treffer. `suggestions` kann trotzdem Vorschläge enthalten; sie zählen nie als Treffer. */
  state: 'ok' | 'empty';
  /** exakte Treffer dieser Seite, in der Reihenfolge des Kerns */
  exact: SearchHitView[];
  /** Vorschläge der unscharfen Suche; nur auf Seite 0 und nur bei weniger als 5 exakten Treffern */
  suggestions: SearchHitView[];
  /** Zahl exakter Treffer insgesamt. Vorschläge sind nicht enthalten. */
  total: number;
  /** Zahl der Vorschläge */
  fuzzyTotal: number;
  /** Wie viele exakte Treffer es nur wegen KI-Texten gibt (über alle Seiten); null = nicht ermittelt */
  aiTotal: number | null;
  /** exakte Treffer aus Originaltext (total − aiTotal); null = nicht ermittelt */
  textTotal: number | null;
  /** Facetten beschreiben nur exakte Treffer */
  facets: SearchResult['facets'];
  warnings: QueryProblem[];
  /** So hat der Kern die Abfrage verstanden */
  parsed: string;
  tookMs: number;
  page: number; pageSize: number; pages: number; hasMore: boolean;
  /** tatsächlich gesendete Abfrage */
  sent: SearchQuery;
}
export type SearchOutcome = SearchIdle | SearchInvalid | SearchFailed | SearchPage;

export interface Suggestion {
  /** object: vorhandener Eintrag · history/saved: frühere Abfrage · field/value: Syntaxhilfe */
  type: 'object' | 'history' | 'saved' | 'field' | 'value';
  /** vollständiger Text für das Suchfeld nach Übernahme */
  text: string;
  label: string;
  detail?: Bi;
  kind?: string; refId?: string;
  savedId?: string;
}
export interface SuggestResult { items: Suggestion[]; error: SearchFailure | null }

export interface SavedSearch { id: string; name: string; request: SearchRequest; createdAt: number }
export interface HistoryEntry { id: number; query: string; hits: number | null; at: number }
