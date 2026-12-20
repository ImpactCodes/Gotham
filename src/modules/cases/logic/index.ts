/**
 * Öffentliche Logik der Fallverwaltung (Anforderung 20, AK 19). Komponenten importieren nur von hier.
 *
 *   const c = await createCase({ title, question, priority: 'high', tags });   // Fallnummer GTH-JJJJ-NNNN vom Kern
 *   openCase(c.id);                                  // geöffnet und aktiv: `addToCase` aus @/core/actions legt hier ab
 *   const { status, file } = useCaseFile(c.id);      // Akte, hält sich nach `case:changed` und Datenänderungen aktuell
 *   file.objects · documents · articles · events · mapViews · graphViews · notes · hypotheses · questions · assessments
 *   file.claims · sources (independent je Quelle) · conversations · reports · activity · counts · partial
 *
 *   await updateCase(id, { status: 'review' }); await archive(id); await unarchive(id);
 *   const d = await duplicate(id);                   // neue Fallnummer; d.copied / d.notCopied
 *   const a = await exportCase(id);                  // Archiv im Exportordner; backupCase(id) = mit Dokumenten
 *   const r = await restoreCase(file);               // 'restored' | 'invalid'
 *   useOpenCases((s) => s.open) · closeCase(id) · activateCase(id) · await restoreOpenCases()   // mehrere Fälle zugleich
 */
export {
  addItem, addNote, archive, CASE_ITEM_KINDS, CASE_NO, CASE_PRIORITY, CASE_STATUS, CaseInputError, caseSummary, cleanTags, createCase, deleteCase, duplicate,
  HYPOTHESIS_STATUS, listCases, NOTE_KINDS, parseCaseNo, removeItem, removeNote, saveView, unarchive, updateCase, updateNote,
  type AddItemResult, type CaseInput, type CaseItemInput, type CaseListQuery, type CaseNoteInput, type CasePatch, type CasePriority, type CaseStatus,
  type CaseSummary, type DuplicateResult,
} from './cases';
export {
  activityEntry, caseActivity, collectSources, loadCase,
  type ActivityEntry, type CaseClaim, type CaseFile, type CaseItemView, type CaseSource,
} from './file';
export {
  activateCase, closeCase, MAX_OPEN_CASES, openCase, restoreOpenCases, useCaseFile, useOpenCases, watchCase, type CaseFileState,
} from './open';
export { backupCase, caseJson, caseMarkdown, exportCase, restoreCase, type CaseArchive, type RestoreResult } from './transfer';
