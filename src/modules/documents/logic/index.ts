/** Öffentliche Schnittstelle des Dokumentmoduls. Komponenten importieren nur von hier. */
export { extract } from './extract';
export { DocumentError, isAbort, type DocumentErrorCode } from './errors';
export { ACCEPTED_EXTENSIONS } from './detect';
export { MAX_FILE_BYTES } from './limits';
export type { DocumentFormat, DocumentMeta, ExtractOptions, ExtractProgress, ImportWarning, PageUnit } from './types';
export { findDuplicate, importDocument, pageLabel, type DuplicateInfo, type ImportOutcome } from './import';
export { compareDocuments, diffTexts, diffVersions, type DocumentRef } from './diff';
export type { DiffBlock, DiffSpan, DiffStats, DiffUnit, TextDiff, WordChange } from './diff-core';
export { annotate, listAnnotations, removeAnnotation, updateAnnotation, type Annotation, type NewAnnotation } from './annotations';
export { pdfPageText, type PdfTextItem, type PdfTextSpan } from './pdf-text';
