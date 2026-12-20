import type { Bi } from '@/core/types';

export type DocumentErrorCode =
  | 'empty' | 'too_large' | 'unsupported' | 'legacy_office' | 'type_mismatch' | 'encrypted' | 'corrupt'
  | 'zip_bomb' | 'macros' | 'no_text' | 'ocr_empty' | 'ocr_unavailable' | 'internal';

/** Fehler beim Lesen eines Dokuments; `text` ist für die Anzeige gedacht, `detail` fürs Protokoll. */
export class DocumentError extends Error {
  readonly code: DocumentErrorCode;
  readonly text: Bi;
  /** true: mit `extract(file, { ocr: true })` lohnt ein zweiter Versuch */
  readonly canOcr: boolean;
  readonly detail?: string;
  constructor(code: DocumentErrorCode, de: string, en: string, extra: { canOcr?: boolean; detail?: string } = {}) {
    super(de);
    this.name = 'DocumentError';
    this.code = code;
    this.text = { de, en };
    this.canOcr = extra.canOcr ?? false;
    this.detail = extra.detail;
  }
}

export interface ErrorData { code: DocumentErrorCode; de: string; en: string; canOcr: boolean; detail?: string }

const describe = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

export const toDocumentError = (e: unknown): DocumentError =>
  e instanceof DocumentError
    ? e
    : new DocumentError('internal', 'Die Datei konnte wegen eines internen Fehlers nicht gelesen werden.',
      'The file could not be read because of an internal error.', { detail: describe(e) });

export const corrupt = (what: Bi, cause?: unknown) =>
  new DocumentError('corrupt', `${what.de} ist beschädigt oder unvollständig.`, `${what.en} is damaged or incomplete.`,
    { detail: cause === undefined ? undefined : describe(cause) });

// Klassen überleben postMessage nicht, deshalb reisen Fehler als einfache Daten
export function packError(e: unknown): ErrorData {
  const { code, text, canOcr, detail } = toDocumentError(e);
  return { code, ...text, canOcr, detail };
}
export const unpackError = (d: ErrorData) => new DocumentError(d.code, d.de, d.en, { canOcr: d.canOcr, detail: d.detail });

/** Abbruch durch den Nutzer ist kein Fehler, der angezeigt werden muss. */
export const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';
export const abortError = () => new DOMException('Abgebrochen', 'AbortError');
