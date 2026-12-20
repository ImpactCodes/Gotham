/**
 * Öffentliche Logik der globalen Suche (Anforderung 17). Komponenten importieren nur von hier.
 *
 *   const r = await runSearch({ text: '"Deutsche Bahn" AND Infrastruktur', kinds: ['article'], page: 0 });
 *   switch (r.state) {
 *     case 'idle':    // leere Eingabe
 *     case 'invalid': // r.problems: Abfrage fehlerhaft, nicht ausgeführt
 *     case 'error':   // r.error: Suche schlug fehl (Datenbank, Kern nicht erreichbar)
 *     case 'empty':   // kein exakter Treffer; r.suggestions kann „Meinten Sie“ enthalten
 *     case 'ok':      // r.exact (Treffer), r.suggestions (unscharf, nie mitgezählt), r.total, r.fuzzyTotal, r.aiTotal
 *   }
 *   hit.isAi        → Treffer nur wegen KI-Text, Ausschnitt als KI-Text kennzeichnen
 *   hit.origin      → 'exact' | 'suggestion'
 *   hit.dateLabel   → „Ereignis am“, „Veröffentlicht am“, „Geändert am“ … je nach atKind
 *   hit.snippetParts / hit.titleParts → Textstücke mit `match`, nie als HTML einsetzen
 *
 *   await suggest('type:org')            // Autovervollständigung: Felder, Werte, Einträge, frühere Abfragen
 *   await saved.save('Bahn', request); await saved.list(); await saved.run(id)
 *   await history.list({ distinct: true }); await history.clear()
 *   toTable(hits) · tableCsv(hits) · openOnMap(hits) / toGeoItems(hits) · openAsGraph(hits) / toGraphInput(hits) · toTimelineInput(hits)
 *
 * Datumsfilter (`after:`, `before:`, Datumsauswahl) gelten im Kalender des Fensters, `before:` schließt den Tag aus.
 */
export type {
  HistoryEntry, ProblemCode, QueryProblem, SavedSearch, SearchFailed, SearchFailure, SearchHitView, SearchIdle, SearchInvalid, SearchKind, SearchOutcome,
  SearchPage, SearchRequest, SuggestResult, Suggestion, TextPart,
} from './types';
export {
  bboxAround, buildQuery, DATE_LABEL, DEFAULT_PAGE_SIZE, KIND_LABEL, MAX_OFFSET, MAX_PAGE_SIZE, runSearch, SEARCH_KINDS, searchFailure, suggest, viewOf,
  type RunOptions, type SuggestOptions,
} from './run';
export {
  analyzeQuery, highlight, LOCAL_CALENDAR, MAX_QUERY_CHARS, parseDay, plainSnippet, SEARCH_FIELDS, snippetParts, tokenize,
  type Calendar, type QueryAnalysis, type QueryFilters, type SearchField, type Token,
} from './syntax';
export { history, saved } from './store';
export {
  matchLabel, openAsGraph, openOnMap, SEARCH_LAYER_ID, TABLE_COLUMNS, tableCsv, toGeoItems, toGraphInput, toTable, toTimelineInput,
  type TableColumn, type TimelineInput,
} from './convert';
