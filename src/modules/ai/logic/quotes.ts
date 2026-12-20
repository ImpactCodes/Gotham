/**
 * Zitate gegen den gespeicherten Dokumenttext prüfen. Jede Fundstelle, die ein Modell nennt (native Citations, Extraktion,
 * Widersprüche, Beziehungsvorschläge), wird hier auf Dokument, Version, Seite und Zeichenbereich zurückgeführt.
 * Steht das Zitat nicht wörtlich im gespeicherten Text, gilt es als ungeprüft und wird nirgends als Beleg gespeichert.
 * Zeichenpositionen sind UTF-16-Einheiten wie im Kern (`document_chunks.start_char`, `evidence.start_char`).
 */
import { rpc } from '@/core/rpc';

export interface PageText { page: number; text: string }
export interface DocText { documentId: string; version: number; title: string; pages: PageText[] }

export interface Location {
  documentId: string; documentTitle: string; version: number;
  page: number; startChar: number; endChar: number;
  /** Wortlaut an der Fundstelle im gespeicherten Text */
  quote: string;
  /** exact: zeichengleich · normalized: gleich bis auf Leerraum, Zeilenumbrüche, Trennstriche und Anführungszeichen */
  match: 'exact' | 'normalized';
}

/** Mindestlänge eines Zitats: kürzere Zeichenfolgen kommen zufällig überall vor und belegen nichts */
export const MIN_QUOTE_CHARS = 8;

/**
 * Bildet Text auf eine Vergleichsform ab und merkt sich zu jedem Zeichen die Ursprungsposition.
 * Vereinheitlicht werden nur Unterschiede, die beim Extrahieren und Zitieren üblich sind: Leerraum aller Art wird ein
 * Leerzeichen, weiche Trennstriche und Null-Breite-Zeichen fallen weg, typografische Anführungs- und Bindestriche werden
 * zu den einfachen Formen. Buchstaben, Ziffern und Groß-/Kleinschreibung bleiben unverändert.
 */
function normalize(text: string): { norm: string; map: number[] } {
  const out: string[] = [];
  const map: number[] = [];
  let space = true; // führenden Leerraum weglassen
  for (let i = 0; i < text.length; i++) {
    let c = text[i];
    if (c === '\u00ad' || c === '\u200b' || c === '\u200c' || c === '\u200d' || c === '\ufeff') continue;
    if (/\s/.test(c) || c === '\u00a0') {
      if (!space) { out.push(' '); map.push(i); space = true; }
      continue;
    }
    if ('\u201c\u201d\u201e\u201f\u00ab\u00bb'.includes(c)) c = '"';
    else if ('\u2018\u2019\u201a\u201b'.includes(c)) c = "'";
    else if ('\u2010\u2011\u2012\u2013\u2014\u2212'.includes(c)) c = '-';
    out.push(c); map.push(i); space = false;
  }
  if (space && out.length) { out.pop(); map.pop(); }
  return { norm: out.join(''), map };
}

/** Sucht `quote` in `text`; `near` ist eine vermutete Startposition und entscheidet bei mehreren Vorkommen. */
export function findQuote(text: string, quote: string, near?: number): { start: number; end: number; match: 'exact' | 'normalized' } | null {
  const q = quote.trim();
  if (q.length < MIN_QUOTE_CHARS) return null;
  const closest = (hay: string, needle: string, hint?: number): number => {
    let best = -1;
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
      if (best < 0 || (hint != null && Math.abs(i - hint) < Math.abs(best - hint))) best = i;
      if (hint == null) break;
    }
    return best;
  };
  const exact = closest(text, q, near);
  if (exact >= 0) return { start: exact, end: exact + q.length, match: 'exact' };
  const t = normalize(text);
  const n = normalize(q).norm;
  if (n.length < MIN_QUOTE_CHARS) return null;
  const hint = near == null ? undefined : t.map.findIndex((p) => p >= near);
  const at = closest(t.norm, n, hint != null && hint >= 0 ? hint : undefined);
  if (at < 0) return null;
  return { start: t.map[at], end: t.map[at + n.length - 1] + 1, match: 'normalized' };
}

/* ── gespeicherter Text ───────────────────────────────────────────────── */
/** Seiten eines Dokuments aus dem Kern. Die Seitennummern beginnen bei 1. */
export async function loadDocText(documentId: string, version?: number): Promise<DocText | null> {
  const doc = await rpc('repo.get', { table: 'documents', id: documentId });
  if (!doc) return null;
  const v = version ?? Number(doc.current_version) ?? 1;
  const pages = await rpc('docs.pages', { documentId, version: v });
  return { documentId, version: v, title: String(doc.title ?? doc.file_name ?? documentId), pages: pages.map((p) => ({ page: p.page, text: p.text })) };
}

/** Lädt jedes Dokument je Version höchstens einmal (für eine Antwort mit vielen Zitaten). */
export function docTextCache(): (documentId: string, version?: number) => Promise<DocText | null> {
  const cache = new Map<string, Promise<DocText | null>>();
  return (documentId, version) => {
    const key = `${documentId}@${version ?? ''}`;
    if (!cache.has(key)) cache.set(key, loadDocText(documentId, version));
    return cache.get(key)!;
  };
}

/**
 * Führt ein Zitat auf die Fundstelle im gespeicherten Text zurück. `page` und `near` sind Hinweise (vom Modell oder aus
 * dem gesendeten Abschnitt): Zuerst wird dort gesucht, dann auf allen Seiten. null = steht nicht wörtlich im Dokument.
 */
export function locateInDoc(doc: DocText, quote: string, hint: { page?: number | null; near?: number } = {}): Location | null {
  const order = [...doc.pages].sort((a, b) => (a.page === hint.page ? -1 : b.page === hint.page ? 1 : a.page - b.page));
  for (const p of order) {
    const hit = findQuote(p.text, quote, p.page === hint.page ? hint.near : undefined);
    if (hit) {
      return { documentId: doc.documentId, documentTitle: doc.title, version: doc.version, page: p.page, startChar: hit.start, endChar: hit.end, quote: p.text.slice(hit.start, hit.end), match: hit.match };
    }
  }
  return null;
}
