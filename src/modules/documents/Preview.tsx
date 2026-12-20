/**
 * Vorschau einer Seite je Format mit Markierungen und hervorgehobener Fundstelle. Inhalte importierter Dokumente sind Daten:
 * Sie werden ausschließlich als Text gesetzt, nie als HTML. Zeichenpositionen beziehen sich immer auf den gespeicherten
 * Seitentext der Version (UTF-16), so wie Markierungen und Fundstellen im Kern stehen.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { ScanText, TriangleAlert } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { cx, ErrorState, Icon, LoadingState } from '@/ui';
import type { DocumentFormat } from './logic';
import { isImage, loadFile } from './data';
import { openPdf, renderPdfPage, type RenderedPage, type RenderSignal } from './pdf-view';

export interface Mark { id: string; start: number; end: number; kind: 'annotation' | 'target'; color?: string; title?: string }
/** Auswahl im Seitentext, Bildschirmlage für die Werkzeugleiste */
export interface TextSelection { start: number; end: number; quote: string; rect: DOMRect }

export const NO_MARKS: Mark[] = [];

/** Nur Farben in der Form #RRGGBB werden übernommen; alles andere zeigt die Standardfarbe. */
export const safeColor = (c: string | null | undefined) => (c && /^#[0-9a-f]{6}$/i.test(c) ? c : '#F2A93B');

/* ── Textansicht ─────────────────────────────────────────────────────── */
interface Segment { start: number; end: number; marks: Mark[] }

function segments(length: number, marks: Mark[]): Segment[] {
  const valid = marks.filter((m) => m.end > m.start && m.start < length && m.end > 0);
  if (!valid.length) return [{ start: 0, end: length, marks: [] }];
  const cuts = new Set<number>([0, length]);
  for (const m of valid) { cuts.add(Math.max(0, m.start)); cuts.add(Math.min(length, m.end)); }
  const points = [...cuts].sort((a, b) => a - b);
  const out: Segment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    if (b <= a) continue;
    out.push({ start: a, end: b, marks: valid.filter((m) => m.start <= a && m.end >= b) });
  }
  return out;
}

/** Zeichenposition eines DOM-Punkts im Container: Länge des Texts davor. */
function offsetIn(root: HTMLElement, node: Node, offset: number): number {
  const r = document.createRange();
  r.setStart(root, 0);
  try { r.setEnd(node, offset); } catch { return 0; }
  return r.toString().length;
}

export function TextView({ text, marks, onSelect, mono, scrollKey, label }: {
  text: string; marks: Mark[]; onSelect?: (s: TextSelection | null) => void; mono?: boolean;
  /** ändert sich bei jedem Sprung: die Fundstelle wird dann ins Bild gerückt */
  scrollKey?: string | number | null; label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const segs = useMemo(() => segments(text.length, marks), [text, marks]);
  useLayoutEffect(() => {
    if (scrollKey == null) return;
    ref.current?.querySelector('[data-target]')?.scrollIntoView({ block: 'center' });
  }, [scrollKey, segs]);
  const report = () => {
    if (!onSelect || !ref.current) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return onSelect(null);
    const range = sel.getRangeAt(0);
    if (!ref.current.contains(range.commonAncestorContainer)) return onSelect(null);
    const start = offsetIn(ref.current, range.startContainer, range.startOffset);
    const end = offsetIn(ref.current, range.endContainer, range.endOffset);
    if (end <= start) return onSelect(null);
    onSelect({ start, end, quote: text.slice(start, end), rect: range.getBoundingClientRect() });
  };
  return (
    <div
      ref={ref} className={cx('dc-text', mono && 'is-mono')} role="document" aria-label={label} tabIndex={0}
      onMouseUp={report} onKeyUp={(e) => { if (e.shiftKey || e.key === 'Shift') report(); }}
    >
      {segs.map((s) => {
        const part = text.slice(s.start, s.end);
        if (!s.marks.length) return <span key={s.start}>{part}</span>;
        const target = s.marks.find((m) => m.kind === 'target');
        const ann = s.marks.filter((m) => m.kind === 'annotation');
        const color = safeColor(ann.at(-1)?.color);
        const title = [target && target.title, ...ann.map((a) => a.title)].filter(Boolean).join('\n') || undefined;
        return (
          <mark
            key={s.start} className={cx('dc-mark', target && 'is-target', ann.length > 0 && 'is-ann')}
            style={ann.length ? ({ '--mk': color } as React.CSSProperties) : undefined}
            data-target={target && s.start === target.start ? '' : undefined} data-ann={ann.map((a) => a.id).join(' ') || undefined} title={title}
          >{part}</mark>
        );
      })}
      {!text && <span className="dc-empty-page">{label}</span>}
    </div>
  );
}

/* ── PDF ──────────────────────────────────────────────────────────────── */
export type Zoom = 'fit' | number;

interface Rect { left: number; top: number; width: number; height: number; mark: Mark }

/** Lage der Markierungen über den Textstücken, aus echten DOM-Bereichen gemessen (auch bei gedrehtem Text). */
function measureMarks(layer: HTMLElement, frame: HTMLElement, marks: Mark[]): Rect[] {
  const origin = frame.getBoundingClientRect();
  const spans = [...layer.querySelectorAll<HTMLSpanElement>('span[data-s]')];
  const out: Rect[] = [];
  for (const mark of marks) {
    for (const span of spans) {
      const s = Number(span.dataset.s), e = Number(span.dataset.e);
      if (e <= mark.start || s >= mark.end) continue;
      const node = span.firstChild;
      if (!node) continue;
      const len = node.textContent?.length ?? 0;
      const r = document.createRange();
      r.setStart(node, Math.max(0, Math.min(len, mark.start - s)));
      r.setEnd(node, Math.max(0, Math.min(len, mark.end - s)));
      for (const c of r.getClientRects()) {
        if (c.width < 0.5 || c.height < 0.5) continue;
        out.push({ left: c.left - origin.left, top: c.top - origin.top, width: c.width, height: c.height, mark });
      }
    }
  }
  return out;
}

/** Zeichenposition im Seitentext für einen Punkt der Textebene. */
function pdfOffset(layer: HTMLElement, node: Node, offset: number, end: boolean): number | null {
  const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element);
  const span = el?.closest<HTMLSpanElement>('span[data-s]');
  if (span && layer.contains(span)) return Number(span.dataset.s) + (node.nodeType === Node.TEXT_NODE ? offset : end ? Number(span.dataset.e) - Number(span.dataset.s) : 0);
  if (el === layer) {
    const kids = [...layer.querySelectorAll<HTMLSpanElement>(':scope > span[data-s]')];
    const at = kids[Math.min(offset, kids.length - 1)];
    if (!at) return null;
    return end && offset > 0 ? Number(kids[offset - 1]?.dataset.e ?? at.dataset.s) : Number(at.dataset.s);
  }
  return null;
}

export function PdfPage({ docKey, documentId, version, page, storedText, marks, zoom, onSelect, scrollKey, onMismatch, ocrPage }: {
  docKey: string; documentId: string; version: number; page: number; storedText: string | null; marks: Mark[]; zoom: Zoom;
  onSelect?: (s: TextSelection | null) => void; scrollKey?: string | number | null;
  /** Textebene und gespeicherter Text weichen ab (z. B. Texterkennung): Markierungen gehören dann in die Textansicht */
  onMismatch?: (mismatch: boolean) => void;
  /** Seite wurde per Texterkennung gelesen; Konfidenz 0 bis 100 */
  ocrPage?: number | null;
}) {
  const t = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rendered, setRendered] = useState<RenderedPage | null>(null);
  const [rects, setRects] = useState<Rect[]>([]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let live = true;
    setError(null);
    loadFile(documentId, version).then((f) => openPdf(docKey, f.bytes)).then(
      (d) => { if (live) setDoc(d); },
      (e) => { if (live) setError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; };
  }, [docKey, documentId, version]);

  // Breite in Zwölferschritten, damit kleine Größenänderungen nicht jedes Mal neu zeichnen
  const fitWidth = Math.max(200, Math.floor((width - 24) / 12) * 12);
  useEffect(() => {
    if (!doc || !canvas.current || !width) return;
    const signal: RenderSignal = { cancelled: false };
    void (async () => {
      try {
        const d = doc;
        if (page < 1 || page > d.numPages) throw new Error(tr(`Seite ${page} gibt es in dieser Fassung nicht (${d.numPages} Seiten).`, `Page ${page} does not exist in this version (${d.numPages} pages).`));
        const base = (await d.getPage(page)).getViewport({ scale: 1 });
        // „Breite“ füllt die Fläche, wird auf breiten Schirmen aber nicht größer als 160 %
        const scale = zoom === 'fit' ? Math.min(1.6, fitWidth / base.width) : zoom;
        const r = await renderPdfPage(d, page, canvas.current!, scale, signal);
        if (!signal.cancelled) { setRendered(r); setError(null); }
      } catch (e) {
        if (!signal.cancelled && !(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => { signal.cancelled = true; signal.task?.cancel(); };
  }, [doc, page, zoom, fitWidth, width]);

  const mismatch = rendered != null && storedText != null && rendered.text !== storedText;
  useEffect(() => { onMismatch?.(mismatch); }, [mismatch, onMismatch]);
  const shown = mismatch ? NO_MARKS : marks;

  useLayoutEffect(() => {
    if (!rendered || !layer.current || !frame.current) { setRects([]); return; }
    setRects(measureMarks(layer.current, frame.current, shown));
  }, [rendered, shown]);
  useLayoutEffect(() => {
    if (scrollKey == null || !scroller.current) return;
    const target = scroller.current.querySelector<HTMLElement>('.dc-pdf-hl.is-target');
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }, [scrollKey, rects]);

  const report = () => {
    if (!onSelect || !layer.current || mismatch || !rendered) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return onSelect(null);
    const range = sel.getRangeAt(0);
    if (!layer.current.contains(range.commonAncestorContainer)) return onSelect(null);
    const a = pdfOffset(layer.current, range.startContainer, range.startOffset, false);
    const b = pdfOffset(layer.current, range.endContainer, range.endOffset, true);
    if (a == null || b == null || b <= a) return onSelect(null);
    onSelect({ start: a, end: b, quote: rendered.text.slice(a, b), rect: range.getBoundingClientRect() });
  };

  return (
    <div ref={scroller} className="dc-pdf-scroll">
      {error && <ErrorState compact title={t('PDF-Seite nicht darstellbar', 'PDF page cannot be shown')} detail={error} />}
      {!error && !rendered && <LoadingState compact title={t('Seite wird gezeichnet', 'Rendering page')} />}
      {ocrPage != null && (
        <p className="dc-note is-info"><Icon icon={ScanText} size="sm" />{t(`Text dieser Seite stammt aus der lokalen Texterkennung (Konfidenz ${fmtNum(ocrPage)} %) und kann Lesefehler enthalten. Markierungen und Fundstellen stehen in der Textansicht darunter.`, `The text of this page comes from local text recognition (confidence ${fmtNum(ocrPage)} %) and may contain reading errors. Highlights and passages are shown in the text view below.`)}</p>
      )}
      {mismatch && ocrPage == null && (
        <p className="dc-note is-warn"><Icon icon={TriangleAlert} size="sm" />{t('Die Textebene dieser PDF-Seite weicht vom gespeicherten Text ab. Markierungen und Fundstellen stehen deshalb in der Textansicht darunter.', 'The text layer of this PDF page differs from the stored text. Highlights and passages are therefore shown in the text view below.')}</p>
      )}
      <div ref={frame} className="dc-pdf-frame" style={rendered ? { width: rendered.width, height: rendered.height } : { width: 0, height: 0 }}>
        <canvas ref={canvas} className="dc-pdf-canvas" aria-label={t(`Seite ${page} als Bild`, `Page ${page} as image`)} role="img" />
        <div className="dc-pdf-hls" aria-hidden>
          {rects.map((r, i) => (
            <i
              key={i} className={cx('dc-pdf-hl', r.mark.kind === 'target' ? 'is-target' : 'is-ann')}
              style={{ left: r.left, top: r.top, width: r.width, height: r.height, ...(r.mark.kind === 'annotation' ? { '--mk': safeColor(r.mark.color) } : {}) } as React.CSSProperties}
            />
          ))}
        </div>
        {rendered && (
          <div ref={layer} className={cx('dc-pdf-text', mismatch && 'is-off')} onMouseUp={report} role="document" aria-label={t('Textebene der Seite', 'Text layer of the page')}>
            {rendered.runs.map((r) => (
              <span
                key={r.item} data-s={r.start} data-e={r.end}
                style={{ left: r.left, top: r.top, fontSize: r.fontSize, fontFamily: r.fontFamily, transform: `${r.angle ? `rotate(${r.angle}rad) ` : ''}scaleX(${r.scaleX})` }}
              >{rendered.text.slice(r.start, r.end)}</span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Bild ─────────────────────────────────────────────────────────────── */
export function ImageView({ documentId, version, label }: { documentId: string; version: number; label: string }) {
  const t = useT();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    loadFile(documentId, version).then(
      (f) => {
        if (!live) return;
        if (!/^image\/(png|jpeg|gif|webp|bmp)$/.test(f.mime)) { setError(tr(`Kein darstellbares Bild (${f.mime}).`, `Not a displayable image (${f.mime}).`)); return; }
        made = URL.createObjectURL(new Blob([f.bytes as BlobPart], { type: f.mime }));
        setUrl(made);
      },
      (e) => { if (live) setError(e instanceof Error ? e.message : String(e)); },
    );
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [documentId, version]);
  if (error) return <ErrorState compact title={t('Bild nicht darstellbar', 'Image cannot be shown')} detail={error} />;
  if (!url) return <LoadingState compact title={t('Bild wird geladen', 'Loading image')} />;
  return <div className="dc-image"><img src={url} alt={label} draggable={false} /></div>;
}

/** Bilder zeigen die Datei, alle anderen Textformate ihren gespeicherten Seitentext. */
export const previewKind = (format: DocumentFormat): 'pdf' | 'image' | 'text' => (format === 'pdf' ? 'pdf' : isImage(format) ? 'image' : 'text');
/** Tabellen, CSV und JSON in fester Breite, damit Spalten lesbar bleiben */
export const monoFormat = (format: DocumentFormat) => format === 'csv' || format === 'json' || format === 'geojson' || format === 'xlsx';
