import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { corrupt, DocumentError } from './errors';
import { MAX_IMAGE_PIXELS, MAX_OCR_PIXELS, MAX_PAGES, OCR_DPI } from './limits';
import { pdfPageText } from './pdf-text';
import type { Extracted } from './plain';
import { cleanText, countLetters, TextBudget, tooManyPages } from './text';
import type { ImportWarning, Recognize } from './types';
import { encrypted } from './zip';

const PDF = { de: 'Die PDF-Datei', en: 'The PDF file' };
/** Weniger Zeichen plus Bild auf der Seite: vermutlich ein Scan mit Stempel oder Seitenzahl */
const SPARSE_LETTERS = 25;

/** Seite ohne brauchbaren Text: leer, Zeichensalat (Schrift ohne Unicode-Zuordnung) oder Scan mit wenigen Zeichen */
async function isTextless(page: PDFPageProxy, text: string, imageOps: Set<number>): Promise<boolean> {
  const letters = countLetters(text);
  if (!letters || (text.match(/[\ufffd\p{Co}]/gu)?.length ?? 0) > letters) return true;
  if (letters >= SPARSE_LETTERS) return false;
  return (await page.getOperatorList()).fnArray.some((op) => imageOps.has(op));
}

/** pdf.js zeichnet im Worker; dort gibt es kein `document`, nur OffscreenCanvas. */
class WorkerCanvasFactory {
  create(width: number, height: number) {
    const canvas = new OffscreenCanvas(width, height);
    return { canvas, context: canvas.getContext('2d', { willReadFrequently: true }) };
  }
  reset(entry: { canvas: OffscreenCanvas }, width: number, height: number) { entry.canvas.width = width; entry.canvas.height = height; }
  destroy(entry: { canvas: OffscreenCanvas | null; context: unknown }) {
    if (entry.canvas) entry.canvas.width = entry.canvas.height = 0;
    entry.canvas = entry.context = null;
  }
}
/** SVG-Filter brauchen ein DOM; für die Texterkennung sind sie entbehrlich. */
class NoFilterFactory {
  addFilter() { return 'none'; }
  addHCMFilter() { return 'none'; }
  addAlphaFilter() { return 'none'; }
  addLuminosityFilter() { return 'none'; }
  addKnockoutFilter() { return 'none'; }
  addHighlightHCMFilter() { return 'none'; }
  addSelectionHCMFilter() { return 'none'; }
  addSelectionFilter() { return 'none'; }
  createSelectionStyle() { return null; }
  destroy() {}
}

async function renderPage(page: PDFPageProxy): Promise<Blob> {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(OCR_DPI / 72, Math.sqrt(MAX_OCR_PIXELS / (base.width * base.height)));
  const viewport = page.getViewport({ scale });
  const canvas = new OffscreenCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  await page.render({ canvas: null, canvasContext: context as unknown as CanvasRenderingContext2D, viewport, background: '#fff' }).promise;
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  canvas.width = canvas.height = 0;
  return blob;
}

export interface PdfOptions {
  /** Absolute Adresse von public/ocr/pdf/ (CMaps, Standardschriften, Bilddecoder) */
  assets?: string;
  recognize?: Recognize;
  onPage(done: number, total: number, ocr: boolean): void;
}

async function openPdf(bytes: Uint8Array, assets?: string): Promise<PDFDocumentProxy> {
  const pdfjs = await import('pdfjs-dist');
  // Der Parser läuft hier im selben Thread; ausgelagert ist bereits der ganze Import
  const scope = globalThis as { pdfjsWorker?: unknown };
  // @ts-expect-error pdfjs-dist liefert für den Worker keine Typen
  scope.pdfjsWorker ??= await import('pdfjs-dist/build/pdf.worker.mjs');
  const inWorker = typeof document === 'undefined';
  try {
    return await pdfjs.getDocument({
      data: bytes.slice(), // pdf.js übernimmt den Speicher
      enableXfa: false,
      maxImageSize: MAX_IMAGE_PIXELS,
      verbosity: pdfjs.VerbosityLevel.ERRORS,
      disableFontFace: true,
      useSystemFonts: false,
      ...(assets && { cMapUrl: `${assets}cmaps/`, standardFontDataUrl: `${assets}standard_fonts/`, wasmUrl: `${assets}wasm/`, useWorkerFetch: true }),
      ...(inWorker && { CanvasFactory: WorkerCanvasFactory, FilterFactory: NoFilterFactory }),
    }).promise;
  } catch (e) {
    throw (e as Error)?.name === 'PasswordException' ? encrypted() : corrupt(PDF, e);
  }
}

async function readInfo(pdf: PDFDocumentProxy) {
  const { PDFDateString } = await import('pdfjs-dist');
  const info = (await pdf.getMetadata().catch(() => null))?.info as Record<string, unknown> | undefined;
  const text = (key: string) => (typeof info?.[key] === 'string' && cleanText(info[key]).trim()) || undefined;
  const date = (key: string) => PDFDateString.toDateObject(text(key) ?? '')?.toISOString();
  return { title: text('Title'), author: text('Author'), producer: text('Producer'), createdAt: date('CreationDate'), modifiedAt: date('ModDate') };
}

const list = (pages: number[]) => pages.length > 12 ? `${pages.slice(0, 12).join(', ')} …` : pages.join(', ');

/** Liest jede Seite. Seiten ohne Text gehen an `recognize`, falls angegeben. PDF-Skripte werden nie ausgeführt. */
export async function extractPdf(bytes: Uint8Array, { assets, recognize, onPage }: PdfOptions): Promise<Extracted> {
  const { OPS } = await import('pdfjs-dist');
  const imageOps = new Set<number>([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat]);
  const pdf = await openPdf(bytes, assets);
  try {
    if (!pdf.numPages) throw corrupt(PDF, 'Keine Seiten');
    if (pdf.numPages > MAX_PAGES) throw tooManyPages(pdf.numPages);
    const budget = new TextBudget();
    const pages: string[] = [], textless: number[] = [], broken: number[] = [];
    const ocr: { page: number; confidence: number }[] = [];
    let failure: unknown;
    for (let n = 1; n <= pdf.numPages; n++) {
      onPage(n - 1, pdf.numPages, false);
      let text = '';
      try {
        const page = await pdf.getPage(n);
        text = pdfPageText((await page.getTextContent()).items).text;
        if (await isTextless(page, text, imageOps)) {
          if (recognize) {
            onPage(n - 1, pdf.numPages, true);
            const result = await recognize(await renderPage(page), n);
            const found = cleanText(result.text).trim();
            if (found) { text = found; ocr.push({ page: n, confidence: result.confidence }); } else textless.push(n);
          } else textless.push(n);
        }
        page.cleanup();
      } catch (e) {
        if (e instanceof DocumentError || (e as Error)?.name === 'AbortError') throw e;
        broken.push(n);
        failure = e;
      }
      budget.add(text.length);
      pages.push(text);
    }
    if (broken.length === pages.length) throw corrupt(PDF, failure);

    const warnings: ImportWarning[] = [];
    if (broken.length) warnings.push({ code: 'pages_broken', de: `Beschädigte Seiten ohne Text: ${list(broken)}.`, en: `Damaged pages without text: ${list(broken)}.` });
    if (textless.length) warnings.push({ code: 'pages_textless', de: `Seiten ohne lesbaren Text: ${list(textless)}.`, en: `Pages without readable text: ${list(textless)}.` });
    return {
      pages,
      meta: {
        pageUnit: 'page', ...await readInfo(pdf),
        ...(textless.length && { textlessPages: textless }),
        ...(ocr.length && { ocr: { languages: 'deu+eng', pages: ocr } }),
        ...(warnings.length && { warnings }),
      },
    };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
