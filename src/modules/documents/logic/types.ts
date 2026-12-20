import type { Bi } from '@/core/types';

export type DocumentFormat =
  | 'pdf' | 'docx' | 'xlsx' | 'txt' | 'md' | 'csv' | 'json' | 'geojson'
  | 'png' | 'jpeg' | 'gif' | 'webp' | 'bmp';

/**
 * Was eine „Seite" in `ImportDocument.pages` bedeutet. Fundstellen zeigen auf Seite + Zeichenbereich;
 * `pageLabel()` macht daraus eine lesbare Angabe.
 */
export type PageUnit = 'page' | 'sheet' | 'lines' | 'features' | 'document' | 'image';

export interface ImportWarning extends Bi { code: string }

/** Inhalt von `ImportDocument.meta` bzw. `documents.meta_json`. */
export interface DocumentMeta {
  format: DocumentFormat;
  pageUnit: PageUnit;
  /** je Seite: Blattname, Zeilen- oder Objektbereich */
  pageLabels?: string[];
  warnings?: ImportWarning[];
  /** Seiten ohne lesbaren Text (1-basiert), z. B. eingescannte Seiten; mit `ocr: true` nachholbar */
  textlessPages?: number[];
  ocr?: { languages: string; pages: { page: number; confidence: number }[] };
  originalFileName?: string;
  encoding?: string;
  title?: string; author?: string; createdAt?: string; modifiedAt?: string; producer?: string;
  hiddenSheets?: string[];
  delimiter?: string; columns?: string[]; rows?: number;
  featureCount?: number; geometryTypes?: string[]; bbox?: number[];
  width?: number; height?: number;
}

export interface ExtractProgress {
  phase: 'queued' | 'read' | 'extract' | 'ocr-load' | 'ocr' | 'finish';
  /** Fortschritt innerhalb der Phase; total 0 = unbekannt */
  done: number; total: number;
}

export interface ExtractOptions {
  /** Seiten ohne Text und Bilder mit der lokalen Texterkennung lesen */
  ocr?: boolean;
  /** Dateien ohne lesbaren Text trotzdem liefern (leere Seiten) statt `no_text` zu melden */
  allowNoText?: boolean;
  onProgress?: (p: ExtractProgress) => void;
  signal?: AbortSignal;
}

export interface OcrResult { text: string; confidence: number }
/** Liest Text aus einem PNG. `page` ist 1-basiert. */
export type Recognize = (png: Blob, page: number) => Promise<OcrResult>;
