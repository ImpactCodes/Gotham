import type { ImportDocument, Json } from '@/core/contracts';
import { detect, extensionOf } from './detect';
import { DocumentError } from './errors';
import { MAX_FILE_BYTES } from './limits';
import type { Extracted } from './plain';
import { countLetters, detectLanguage } from './text';
import type { DocumentMeta, ExtractProgress, ImportWarning, Recognize } from './types';

export interface CoreOptions {
  /** Absolute Adresse von public/ocr/ */
  assets?: string;
  allowNoText?: boolean;
  /** Gesetzt, wenn Texterkennung gewünscht ist */
  recognize?: Recognize;
  onProgress?: (p: ExtractProgress) => void;
}

export function checkSize(size: number) {
  if (size > MAX_FILE_BYTES) {
    throw new DocumentError('too_large', `Die Datei ist ${Math.ceil(size / 1024 / 1024)} MB groß; erlaubt sind ${MAX_FILE_BYTES / 1024 / 1024} MB.`,
      `The file is ${Math.ceil(size / 1024 / 1024)} MB; the limit is ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
  }
}

function toBase64(bytes: Uint8Array): string {
  const native = bytes as Uint8Array & { toBase64?(): string };
  if (native.toBase64) return native.toBase64();
  let out = '';
  const step = 0x8000 - (0x8000 % 3); // durch 3 teilbar, damit nur das letzte Stück aufgefüllt wird
  for (let i = 0; i < bytes.length; i += step) out += btoa(String.fromCharCode(...bytes.subarray(i, i + step)));
  return out;
}

/** Liest eine Datei vollständig im aktuellen Thread. In der App läuft das im Worker, siehe extract.ts. */
export async function extractBytes(bytes: Uint8Array, fileName: string, opts: CoreOptions = {}): Promise<ImportDocument> {
  const { recognize, onProgress } = opts;
  checkSize(bytes.length);
  onProgress?.({ phase: 'extract', done: 0, total: 0 });
  const { format, mime, decoded, renamed, fileName: storedName } = detect(bytes, fileName);

  let result: Extracted;
  const step = (done: number, total: number, ocr = false) => onProgress?.({ phase: ocr ? 'ocr' : 'extract', done, total });
  switch (format) {
    case 'pdf': {
      const { extractPdf } = await import('./pdf');
      result = await extractPdf(bytes, { assets: opts.assets && `${opts.assets}pdf/`, recognize, onPage: step });
      break;
    }
    case 'docx': result = await (await import('./docx')).extractDocx(bytes); break;
    case 'xlsx': result = await (await import('./xlsx')).extractXlsx(bytes, step); break;
    case 'txt': case 'md': case 'csv': case 'json': case 'geojson': {
      const plain = await import('./plain');
      const text = decoded!;
      result = format === 'csv' ? plain.extractCsv(text) : format === 'geojson' ? plain.extractGeoJson(text)
        : format === 'json' ? plain.extractJson(text, ['jsonl', 'ndjson'].includes(extensionOf(fileName))) : plain.extractPlain(text);
      break;
    }
    default: result = await (await import('./image')).extractImage(bytes, format, mime, recognize);
  }

  const { pages, meta: found } = result;
  const image = found.pageUnit === 'image', scannable = image || format === 'pdf';
  const readable = (found.textlessPages?.length ?? 0) < pages.length && pages.some((p) => countLetters(p) > 0);
  if (!readable && !opts.allowNoText) throw noText(image, scannable, !!recognize);

  onProgress?.({ phase: 'finish', done: 1, total: 1 });
  const warnings: ImportWarning[] = [...(found.warnings ?? [])];
  if (renamed && extensionOf(fileName)) {
    warnings.unshift({ code: 'extension', de: `Die Endung .${extensionOf(fileName)} passt nicht zum Inhalt (${format.toUpperCase()}). Gelesen wurde der tatsächliche Inhalt.`,
      en: `The extension .${extensionOf(fileName)} does not match the content (${format.toUpperCase()}). The actual content was read.` });
  }
  const meta: DocumentMeta = { format, ...found, ...(warnings.length && { warnings }), ...(renamed && { originalFileName: fileName }) };
  return {
    fileName: storedName, mime, dataBase64: toBase64(bytes), pages, lang: detectLanguage(pages),
    meta: JSON.parse(JSON.stringify(meta)) as Record<string, Json>, // entfernt undefined
  };
}

function noText(image: boolean, scannable: boolean, triedOcr: boolean): DocumentError {
  if (triedOcr) {
    return new DocumentError('ocr_empty', 'Die Texterkennung hat keinen Text gefunden. Das Dokument lässt sich ohne Text importieren.',
      'Text recognition found no text. The document can be imported without text.');
  }
  if (image) {
    return new DocumentError('no_text', 'Ein Bild enthält keinen lesbaren Text. Texterkennung (OCR) starten oder ohne Text importieren.',
      'An image contains no readable text. Run text recognition (OCR) or import it without text.', { canOcr: true });
  }
  return scannable
    ? new DocumentError('no_text', 'Die PDF-Datei enthält keinen lesbaren Text, vermutlich ist sie eingescannt. Texterkennung (OCR) starten oder ohne Text importieren.',
      'The PDF contains no readable text; it is probably a scan. Run text recognition (OCR) or import it without text.', { canOcr: true })
    : new DocumentError('no_text', 'Die Datei enthält keinen Text.', 'The file contains no text.');
}
