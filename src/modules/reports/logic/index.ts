/**
 * Öffentliche Logik der Berichte (Anforderung 28, Abnahmekriterium 25) für U8. Komponenten importieren nur von hier.
 *
 *   const model = await buildReport(caseId);                 // 15 Abschnitte, Quellenverzeichnis, Tabellen, Graph
 *   const html = await render(model, 'html');                // { format, files: [{ name, mime, text }] }
 *   await exportReport(model, 'pdf');                        // Desktop: print_pdf; Browser: Hinweis von savePdf
 *   const saved = await saveReport(model);                   // in `reports` mit Bezug zum Fall
 *
 * Formate: `REPORT_FORMATS` = pdf, html, markdown, json, csv (drei Dateien), geojson, graphml; Beschriftung in `FORMAT_INFO`.
 * Modell: `ReportModel.sections[i]` hat `id`, `n` (1–15), `title`, `blocks` und `empty` (ehrlicher Hinweis bei leerem Abschnitt).
 * Aussagen (`Statement`) tragen `basis` (sourced | unsourced | assessment | user | hypothesis | question), `refs` (Nummern im
 * Quellenverzeichnis `model.sources`) und `flags` (`FLAG_LABEL`): ai, ai_accepted, proposed, disputed, open, single_source,
 * missing_source, confirmed_unsourced, undated. Unbelegte Aussagen stehen zusätzlich unter „Unsicherheiten“.
 * Optionen (`ReportOptions`): `includeProposed` (vorgeschlagene Beziehungen in „Dokumentierte Zusammenhänge“), `includeAi`
 * (ungeprüfte KI-Inhalte), `author`, `summaryNoteIds`. Standard: beides aus, Autor aus `reports.author`.
 * Exporte enthalten keine Schlüssel und keine lokalen Pfade (`sanitize.ts`); `model.stats.redactions` nennt die Ersetzungen.
 */
export { buildReport, assemble, ORGANIZATION_TYPES } from './build';
export { loadCaseData, CaseNotFound, type CaseData } from './load';
export {
  render, exportReport, toHtml, toMarkdown, toJson, toGeoJson, toGraphMLText, parseReportModel, locator, escapeHtml, baseName,
  REPORT_FORMATS, ReportFormatError, type Rendered, type RenderedFile, type RenderOptions,
} from './render';
export { saveReport, listReports, loadReport, deleteReport, type ReportInfo } from './store';
export { createSanitizer, findLeaks, REDACTED_PATH, REDACTED_SECRET, type Sanitizer } from './sanitize';
export { graphSvg, mapSvg, PRINT_THEME } from './figures';
export {
  BASIS_LABEL, FLAG_LABEL, FORMAT_INFO, REPORT_FORMAT, REPORT_VERSION, SECTION_ORDER, SECTION_TITLES, TIME_BASIS_LABEL,
  type Basis, type Block, type ChronologyRow, type DataSourceRow, type Flag, type OrganizationRow, type PlaceRow, type ReportFormat,
  type ReportGraph, type ReportModel, type ReportOptions, type ReportStats, type Section, type SectionId, type SourceEntry, type Statement,
  type TableId, type TimeBasis,
} from './types';
