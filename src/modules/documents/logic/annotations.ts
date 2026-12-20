import { db } from '@/core/db';
import { rpc } from '@/core/rpc';

/** Zeile aus `annotations`. Bereich [start_char, end_char) in UTF-16-Einheiten des Seitentexts dieser Version. */
export interface Annotation {
  id: string; document_id: string; version: number; page: number;
  start_char: number; end_char: number; quote: string;
  note: string | null; color: string; created_at: number;
}

export interface NewAnnotation {
  documentId: string; version: number; page: number; start: number; end: number;
  note?: string; color?: string;
  /** Text der Seite, falls schon geladen; sonst wird er nachgelesen */
  pageText?: string;
}

/** Entfernt Leerraum am Rand und schneidet keine Zeichenpaare (z. B. Emojis) durch. */
export function trimRange(text: string, start: number, end: number): { start: number; end: number } {
  let a = Math.max(0, Math.min(start, end)), b = Math.min(text.length, Math.max(start, end));
  if (a < b && /[\udc00-\udfff]/.test(text[a]) && /[\ud800-\udbff]/.test(text[a - 1] ?? '')) a--;
  if (a < b && /[\ud800-\udbff]/.test(text[b - 1]) && /[\udc00-\udfff]/.test(text[b] ?? '')) b++;
  while (a < b && /\s/.test(text[a])) a++;
  while (b > a && /\s/.test(text[b - 1])) b--;
  return { start: a, end: b };
}

/** Speichert eine Markierung. Das Zitat stammt immer aus dem gespeicherten Seitentext. */
export async function annotate(input: NewAnnotation): Promise<Annotation> {
  const { documentId, version, page } = input;
  const text = input.pageText ?? (await rpc('docs.pages', { documentId, version })).find((p) => p.page === page)?.text;
  if (text === undefined) throw new Error(`Seite ${page} gibt es in Version ${version} nicht`);
  const { start, end } = trimRange(text, input.start, input.end);
  if (start === end) throw new Error('Die Markierung enthält keinen Text');
  return db.save<Annotation>('annotations', {
    document_id: documentId, version, page, start_char: start, end_char: end, quote: text.slice(start, end),
    note: input.note?.trim() || null, ...(input.color && { color: input.color }),
  });
}

/** Markierungen einer Version (oder aller Versionen) in Lesereihenfolge */
export const listAnnotations = (documentId: string, version?: number) => db.list<Annotation>('annotations', {
  where: [['document_id', '=', documentId], ...(version === undefined ? [] : [['version', '=', version] as ['version', '=', number]])],
  orderBy: [{ col: 'version' }, { col: 'page' }, { col: 'start_char' }],
  limit: 50_000,
});

export const updateAnnotation = (id: string, change: { note?: string | null; color?: string }) =>
  db.save<Annotation>('annotations', { id, ...change });

export const removeAnnotation = (id: string) => db.remove('annotations', id);
