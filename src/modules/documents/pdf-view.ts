/**
 * PDF-Vorschau mit pdf.js im eigenen Worker. Die Textebene entsteht aus denselben Textelementen wie beim Import
 * (`pdfPageText`), damit Markierungen und Fundstellen an der richtigen Stelle sitzen. PDF-Skripte werden nie ausgeführt.
 */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { pdfPageText, type PdfTextItem, type PdfTextSpan } from './logic';

type PdfJs = typeof import('pdfjs-dist');
let lib: Promise<PdfJs> | null = null;

function pdfjs(): Promise<PdfJs> {
  lib ??= (async () => {
    const [m, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.mjs?url')]);
    m.GlobalWorkerOptions.workerSrc = worker.default;
    return m;
  })();
  lib.catch(() => { lib = null; });
  return lib;
}

/** Schriften, Zeichensätze und Bilddecoder liegen lokal (public/ocr/pdf), es geht keine Anfrage nach außen. */
const assets = () => new URL(`${import.meta.env.BASE_URL}ocr/pdf/`, location.href).href;

const open = new Map<string, Promise<PDFDocumentProxy>>();

/** Öffnet eine PDF-Fassung; höchstens drei bleiben offen. */
export function openPdf(key: string, bytes: Uint8Array): Promise<PDFDocumentProxy> {
  const hit = open.get(key);
  if (hit) { open.delete(key); open.set(key, hit); return hit; }
  const p = (async () => {
    const m = await pdfjs();
    const base = assets();
    return m.getDocument({
      data: bytes.slice(), enableXfa: false, verbosity: m.VerbosityLevel.ERRORS,
      cMapUrl: `${base}cmaps/`, standardFontDataUrl: `${base}standard_fonts/`, wasmUrl: `${base}wasm/`, useWorkerFetch: true,
    }).promise;
  })();
  open.set(key, p);
  p.catch(() => open.delete(key));
  while (open.size > 3) {
    const [oldKey, old] = open.entries().next().value!;
    open.delete(oldKey);
    void old.then((d) => d.loadingTask.destroy(), () => {});
  }
  return p;
}

export interface TextRun { item: number; start: number; end: number; left: number; top: number; fontSize: number; angle: number; scaleX: number; fontFamily: string }
export interface RenderedPage {
  width: number; height: number;
  /** Seitentext wie beim Import zusammengesetzt */
  text: string;
  runs: TextRun[];
}

let measureCtx: CanvasRenderingContext2D | null = null;
function measure(text: string, font: string): number {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return 0;
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

/** Zeichnet die Seite in `canvas` (Bildschirmauflösung) und liefert die Lage aller Textstücke in CSS-Pixeln. */
export interface RenderSignal { cancelled: boolean; task?: { cancel(): void } }

export async function renderPdfPage(doc: PDFDocumentProxy, pageNo: number, canvas: HTMLCanvasElement, cssScale: number, signal: RenderSignal): Promise<RenderedPage> {
  const m = await pdfjs();
  const page: PDFPageProxy = await doc.getPage(pageNo);
  const viewport = page.getViewport({ scale: cssScale });
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
  canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;
  if (signal.cancelled) throw new DOMException('Abgebrochen', 'AbortError');
  const task = page.render({ canvas, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined, background: '#ffffff' });
  // Ein abgebrochenes Zeichnen meldet pdf.js als Fehler; das ist hier gewollt und kein Fehlerfall
  const done = task.promise.then(() => true, (e: unknown) => { if ((e as Error)?.name === 'RenderingCancelledException') return false; throw e; });
  signal.task = task;
  const content = await page.getTextContent();
  if (signal.cancelled) { task.cancel(); await done; throw new DOMException('Abgebrochen', 'AbortError'); }
  if (!(await done)) throw new DOMException('Abgebrochen', 'AbortError');

  const items = content.items as (PdfTextItem & { width: number; fontName: string })[];
  const { text, spans } = pdfPageText(items);
  const runs: TextRun[] = [];
  for (const s of spans as PdfTextSpan[]) {
    const it = items[s.item];
    const style = (content.styles as Record<string, { fontFamily: string; ascent?: number; vertical?: boolean }>)[it.fontName] ?? { fontFamily: 'sans-serif' };
    const tx = m.Util.transform(viewport.transform, it.transform) as number[];
    let angle = Math.atan2(tx[1], tx[0]);
    if (style.vertical) angle += Math.PI / 2;
    const fontSize = Math.hypot(tx[2], tx[3]);
    if (!(fontSize > 0)) continue;
    const ascent = fontSize * (style.ascent && style.ascent > 0 ? style.ascent : 0.8);
    const left = angle === 0 ? tx[4] : tx[4] + ascent * Math.sin(angle);
    const top = angle === 0 ? tx[5] - ascent : tx[5] - ascent * Math.cos(angle);
    const fontFamily = style.fontFamily || 'sans-serif';
    const target = (style.vertical ? it.height : it.width) * viewport.scale;
    const measured = measure(text.slice(s.start, s.end), `${fontSize}px ${fontFamily}`);
    runs.push({ item: s.item, start: s.start, end: s.end, left, top, fontSize, angle, scaleX: measured > 0 && target > 0 ? target / measured : 1, fontFamily });
  }
  page.cleanup();
  return { width: Math.floor(viewport.width), height: Math.floor(viewport.height), text, runs };
}

/** Seitengröße in PDF-Punkten, um die Breite einzupassen. */
export async function pageSize(doc: PDFDocumentProxy, pageNo: number): Promise<{ width: number; height: number }> {
  const page = await doc.getPage(pageNo);
  const v = page.getViewport({ scale: 1 });
  return { width: v.width, height: v.height };
}
