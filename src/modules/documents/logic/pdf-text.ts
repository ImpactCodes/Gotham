import { cleanText } from './text';

export interface PdfTextItem { str: string; transform: number[]; height: number; hasEOL: boolean }
/** Zeichenbereich eines pdf.js-Textelements im Seitentext, um Fundstellen in der Vorschau zu markieren */
export interface PdfTextSpan { item: number; start: number; end: number }

/** LaTeX setzt Umlaute aus Trema und Grundbuchstaben zusammen: „f\u00a8ur" → „für" */
const joinUmlauts = (s: string) => s.replace(/\u00a8\s?([aouAOU])/g, (_m, c: string) => (c + '\u0308').normalize('NFC'));

/**
 * Setzt den Seitentext aus den Textelementen von pdf.js zusammen: Zeilen mit \n, größere Abstände als Leerzeile.
 * Vorschau und Import müssen diese Funktion benutzen, damit Zeichenpositionen übereinstimmen.
 */
export function pdfPageText(items: readonly (PdfTextItem | { type: string })[]): { text: string; spans: PdfTextSpan[] } {
  interface Line { y: number; height: number; level: boolean; parts: { item: number; text: string }[] }
  const lines: Line[] = [];
  let line: Line | null = null;
  items.forEach((it, item) => {
    if (!('str' in it)) return;
    const text = joinUmlauts(cleanText(it.str)).replace(/\n/g, ' ');
    if (text) {
      line ??= { y: it.transform[5], height: 0, level: it.transform[1] === 0, parts: [] };
      if (text.trim()) line.height = Math.max(line.height, it.height);
      line.parts.push({ item, text });
    }
    if (it.hasEOL && line) { lines.push(line); line = null; }
  });
  if (line) lines.push(line);

  const gap = (i: number) => lines[i - 1].level && lines[i].level ? lines[i - 1].y - lines[i].y : 0;
  const gaps = lines.map((_, i) => i ? gap(i) : 0).filter((g) => g > 0).sort((a, b) => a - b);
  const usual = gaps[(gaps.length - 1) >> 1] ?? 0;

  let text = '';
  const spans: PdfTextSpan[] = [];
  lines.forEach((l, i) => {
    if (i) text += gap(i) > usual * 1.35 && gap(i) > l.height * 1.5 ? '\n\n' : '\n';
    for (const { item, text: part } of l.parts) {
      spans.push({ item, start: text.length, end: text.length + part.length });
      text += part;
    }
  });
  return { text, spans };
}
