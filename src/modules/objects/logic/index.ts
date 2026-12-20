/**
 * Öffentliche Logik des Object Explorer (Anforderungen 19 und 22). Komponenten importieren nur von hier.
 *
 *   const file = await loadObject(id);              // vollständige Akte; null = nicht gefunden
 *   file.properties[i].values[j].source             // Quellendatensatz je Angabe (Anbieter, Stand, Abrufzeit, Adresse)
 *   file.properties[i].contradiction                // mehrere verschiedene geltende Werte: beide zeigen
 *   file.relationships.confirmed / .proposed        // belegt und geprüft getrennt von ungeprüften Vorschlägen
 *   file.relationships.confirmed[k].unsupported     // als bestätigt geführt, aber ohne Fundstelle
 *   file.assessments · file.aiSummary               // eigene Einschätzungen und KI-Text, nie unter den belegten Aussagen
 *   file.history · file.merges · file.sources · file.traceability · file.partial
 *
 *   const page = await queryObjects({ filter: { types: ['company'], countries: ['DE'] }, sort: [{ column: 'name' }], page: 0 });
 *   page.rows[i].distinction                        // hält gleichnamige Objekte auseinander (Typ, Land, Kennungen …)
 *   const cmp = await compare([a, b]);              // Zeilen mit same | different | partial, cmp.distinctForSure
 *
 *   const pairs = await findDuplicates({ entityId });           // reasons mit Klartext, nameOnly, conflictExpected
 *   const m = await mergeObjects(winnerId, loserId);            // erzwingt nie
 *   if (m.status === 'conflict') … m.decision.conflicts zeigen … await confirmMerge(m.decision)   // erst nach Bestätigung
 *   const u = await unmergeObjects(mergeId);                    // 'blocked_by_later' nennt die spätere Verschmelzung
 *
 *   const hits = await searchRegister('gleif', 'Siemens');      // Kandidaten mit Unterscheidungsmerkmalen
 *   const p = await previewImport('gleif', lei);                // zeigt, was übernommen würde
 *   const r = await importFrom('gleif', lei, { caseId });       // imported | updated | unchanged | conflict | not_found | invalid_id | error
 *   const bg = await loadBackground(file, 'de');                // Wikipedia-Einleitung, nur über Kennung zugeordnet
 */
export type {
  Basis, ClaimView, EvidenceRef, ExternalId, HistoryChange, MergeRecord, ObjectFile, ObjectHistoryEntry, ObjectRef, Origin, RelationView, SourceRef,
  StatementGroup, StatementValue,
} from './types';
export {
  baseRegister, comparable, distinguish, externalIdOf, externalIds, fold, isCurrent, isObjectType, OBJECT_TYPE_IDS, OBJECT_TYPES, objectRef, objectRefs, objectTypeLabel,
  ORGANIZATION_TYPES, PROPERTY_LABELS, propertyLabel, SINGLE_VALUED, sourceRef, UNIQUE_REGISTERS,
} from './model';
export { evidenceRefs, groupStatements, independentCount, loadObject, objectHistory, resolveObject, type LoadOptions } from './file';
export {
  BASE_COLUMNS, cellText, objectWhere, propertyColumn, queryObjects, tableExport, typeCounts,
  type ObjectColumn, type ObjectFilter, type ObjectPage, type ObjectQuery, type ObjectTableRow,
} from './table';
export { compare, MAX_COMPARE, type CompareRow, type Comparison } from './compare';
export {
  confirmMerge, DECISION_TTL_MS, expectedConflicts, explainReason, findDuplicates, listMerges, mergeObjects, unmergeObjects,
  type DuplicatePair, type DuplicateReason, type MergeConflict, type MergeDecision, type MergeOutcome, type UnmergeOutcome,
} from './duplicates';
export {
  addAlias, addEvidence, addObjectNote, addProperty, addRelationship, checkExternalIds, createObject, deleteObject, endProperty, findByExternalId,
  ObjectInputError, removeAlias, removeEvidence, removeObjectNote, removeProperty, removeRelationship, setRelationshipStatus, updateObject,
  type CreateOutcome, type EvidenceInput, type NoteKind, type ObjectInput, type PropertyInput, type RelationshipInput,
} from './edit';
export {
  applyImport, gleifDraft, importFrom, previewImport, pruneOrphanRecords, pruneSourceRecords, PRUNED_RECORD_SCOPES, REGISTER_SOURCES, searchRegister, wikidataDraft,
  type CandidateResult, type DraftLink, type DraftStatement, type ImportConflict, type ImportDraft, type ImportFailure, type ImportOptions,
  type ImportOutcome, type RecordScope, type RegisterCandidate, type RegisterSource,
} from './import';
export { loadBackground, type BackgroundResult } from './background';
export { isLei, isWikidataId, type WikipediaSummary } from './registers';
