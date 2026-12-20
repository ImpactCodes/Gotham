/**
 * Lesen aus dem Kern für die Dokumentoberfläche: Liste, Dokument mit Versionen, Seitentexte, Markierungen, Originaldatei.
 * Seitentexte und Dateien einer Version ändern sich nie; sie werden deshalb kurz zwischengespeichert, damit Fenster und
 * Ansicht dieselbe Fassung nicht doppelt laden.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { bus } from '@/core/bus';
import type { Row } from '@/core/contracts';
import { db } from '@/core/db';
import { rpc } from '@/core/rpc';
import type { Bi } from '@/core/types';
import { listAnnotations, type Annotation, type DocumentFormat, type DocumentMeta } from './logic';

export interface DocRow {
  id: string; title: string; file_name: string; mime: string; size: number; sha256: string; lang: string | null;
  current_version: number; page_count: number | null; status: 'indexed' | 'no_text' | 'error' | string;
  tags_json: string[] | null; meta_json: Partial<DocumentMeta> | null; ai_summary: string | null;
  created_at: number; updated_at: number;
}
export interface VersionRow {
  id: string; document_id: string; version: number; sha256: string; file_name: string; stored_name: string;
  size: number; text_len: number; page_count: number | null; note: string | null; created_at: number;
  /** Metadaten dieser Fassung (neuere Kerne speichern sie je Version) */
  meta_json?: Partial<DocumentMeta> | null;
}

/** Metadaten einer Fassung: eigene, sonst die des Dokuments (Blattnamen, Texterkennung, Seiten ohne Text). */
export const metaOf = (row: Pick<DocRow, 'meta_json'>, v: Pick<VersionRow, 'meta_json'> | null | undefined): Partial<DocumentMeta> =>
  (v?.meta_json && Object.keys(v.meta_json).length ? v.meta_json : row.meta_json) ?? {};
export interface PageText { page: number; text: string }

export type Load<T> = { status: 'loading'; data: T | null } | { status: 'ok'; data: T } | { status: 'error'; data: T | null; error: string } | { status: 'missing'; data: null };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/* ── Formate ──────────────────────────────────────────────────────────── */
const BY_MIME: [RegExp, DocumentFormat][] = [
  [/pdf/, 'pdf'], [/wordprocessingml/, 'docx'], [/spreadsheetml/, 'xlsx'], [/geo\+json/, 'geojson'], [/json/, 'json'],
  [/csv/, 'csv'], [/markdown/, 'md'], [/png/, 'png'], [/jpe?g/, 'jpeg'], [/gif/, 'gif'], [/webp/, 'webp'], [/bmp/, 'bmp'], [/text/, 'txt'],
];
export function formatOf(row: Pick<DocRow, 'mime' | 'meta_json'> | null | undefined): DocumentFormat {
  const f = row?.meta_json?.format;
  if (f) return f;
  return BY_MIME.find(([re]) => re.test(row?.mime ?? ''))?.[1] ?? 'txt';
}
const BY_EXT: Record<string, DocumentFormat> = {
  pdf: 'pdf', docx: 'docx', xlsx: 'xlsx', txt: 'txt', text: 'txt', log: 'txt', md: 'md', markdown: 'md', csv: 'csv', tsv: 'csv',
  json: 'json', jsonl: 'json', ndjson: 'json', geojson: 'geojson', png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp', bmp: 'bmp',
};
/** Format einer Fassung: Endung ihres Dateinamens, sonst das Format des Dokuments. Ältere Fassungen können anders sein. */
export function formatOfVersion(row: Pick<DocRow, 'mime' | 'meta_json'> | null | undefined, fileName: string | null | undefined): DocumentFormat {
  const ext = /\.([^./\\]+)$/.exec(fileName ?? '')?.[1].toLowerCase() ?? '';
  const byName = BY_EXT[ext];
  const base = formatOf(row);
  // .json kann GeoJSON sein; dann gilt das gespeicherte Format
  return byName && !(byName === 'json' && base === 'geojson') ? byName : base;
}
export const FORMAT_LABEL: Record<DocumentFormat, string> = {
  pdf: 'PDF', docx: 'DOCX', xlsx: 'XLSX', txt: 'TXT', md: 'Markdown', csv: 'CSV', json: 'JSON', geojson: 'GeoJSON',
  png: 'PNG', jpeg: 'JPEG', gif: 'GIF', webp: 'WebP', bmp: 'BMP',
};
export const isImage = (f: DocumentFormat) => f === 'png' || f === 'jpeg' || f === 'gif' || f === 'webp' || f === 'bmp';
export const STATUS_LABEL: Record<string, Bi> = {
  indexed: { de: 'Indexiert', en: 'Indexed' },
  no_text: { de: 'Ohne Text', en: 'No text' },
  error: { de: 'Fehler', en: 'Error' },
};

/* ── Zwischenspeicher ─────────────────────────────────────────────────── */
class Lru<T> {
  private map = new Map<string, Promise<T>>();
  constructor(private readonly max: number) {}
  get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.map.get(key);
    if (hit) { this.map.delete(key); this.map.set(key, hit); return hit; }
    const p = load();
    this.map.set(key, p);
    p.catch(() => { if (this.map.get(key) === p) this.map.delete(key); });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
    return p;
  }
  drop(prefix: string) { for (const k of [...this.map.keys()]) if (k.startsWith(prefix)) this.map.delete(k); }
}
const pagesCache = new Lru<PageText[]>(12);
const fileCache = new Lru<{ fileName: string; mime: string; bytes: Uint8Array }>(4);

export const loadPages = (documentId: string, version: number) =>
  pagesCache.get(`${documentId}@${version}`, () => rpc('docs.pages', { documentId, version }));

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const loadFile = (documentId: string, version: number) =>
  fileCache.get(`${documentId}@${version}`, async () => {
    const f = await rpc('docs.file', { documentId, version });
    return { fileName: f.fileName, mime: f.mime, bytes: fromBase64(f.dataBase64) };
  });
/** Nach dem Löschen eines Dokuments: nichts mehr aus dem Speicher liefern */
export function forget(documentId: string) { pagesCache.drop(`${documentId}@`); fileCache.drop(`${documentId}@`); }

/* ── Hooks ────────────────────────────────────────────────────────────── */
const DOC_TABLES = new Set(['documents', 'document_versions', '*']);

/** Lädt bei Änderungen an den genannten Tabellen höchstens alle 150 ms neu. */
function useReloadOn(tables: Set<string>, reload: () => void) {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = bus.on('data:changed', (p) => { if (tables.has(p.table)) timer ??= setTimeout(() => { timer = undefined; reload(); }, 150); });
    return () => { off(); clearTimeout(timer); };
  }, [tables, reload]);
}

export const LIST_LIMIT = 5000;

/** Alle Dokumente, neueste zuerst. Gefiltert und gesucht wird in der Tabelle. */
export function useDocumentList(): Load<DocRow[]> & { reload: () => void } {
  const [state, setState] = useState<Load<DocRow[]>>({ status: 'loading', data: null });
  const run = useRef(0);
  const reload = useCallback(() => {
    const id = ++run.current;
    db.list<DocRow>('documents', { orderBy: [{ col: 'updated_at', desc: true }], limit: LIST_LIMIT })
      .then((rows) => { if (id === run.current) setState({ status: 'ok', data: rows }); })
      .catch((e) => { if (id === run.current) setState((s) => ({ status: 'error', data: s.data, error: message(e) })); });
  }, []);
  useEffect(reload, [reload]);
  useReloadOn(DOC_TABLES, reload);
  return { ...state, reload };
}

export interface DocumentFile { row: DocRow; versions: VersionRow[] }

/** Ein Dokument samt Versionsliste. `missing`: gelöscht oder nie vorhanden. */
export function useDocument(id: string | null): Load<DocumentFile> & { reload: () => void } {
  const [state, setState] = useState<Load<DocumentFile>>({ status: 'loading', data: null });
  const run = useRef(0);
  const reload = useCallback(() => {
    const n = ++run.current;
    if (!id) { setState({ status: 'missing', data: null }); return; }
    Promise.all([
      db.get<DocRow>('documents', id),
      db.list<VersionRow>('document_versions', { where: [['document_id', '=', id]], orderBy: [{ col: 'version', desc: true }], limit: 1000 }),
    ]).then(([row, versions]) => {
      if (n !== run.current) return;
      setState(row ? { status: 'ok', data: { row, versions } } : { status: 'missing', data: null });
    }).catch((e) => { if (n === run.current) setState((s) => ({ status: 'error', data: s.data, error: message(e) })); });
  }, [id]);
  useEffect(() => { setState({ status: 'loading', data: null }); reload(); }, [reload]);
  useReloadOn(DOC_TABLES, reload);
  return { ...state, reload };
}

/** Seitentexte einer Version (unveränderlich, zwischengespeichert). */
export function usePages(id: string | null, version: number | null): Load<PageText[]> & { reload: () => void } {
  const [state, setState] = useState<Load<PageText[]>>({ status: 'loading', data: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!id || version == null) { setState({ status: 'loading', data: null }); return; }
    let live = true;
    setState({ status: 'loading', data: null });
    loadPages(id, version).then(
      (pages) => { if (live) setState({ status: 'ok', data: pages }); },
      (e) => { if (live) setState({ status: 'error', data: null, error: message(e) }); },
    );
    return () => { live = false; };
  }, [id, version, tick]);
  return { ...state, reload: () => { if (id) pagesCache.drop(`${id}@${version}`); setTick((n) => n + 1); } };
}

const ANNOTATION_TABLES = new Set(['annotations', '*']);

/** Markierungen einer Version, in Lesereihenfolge. */
export function useAnnotations(id: string | null, version: number | null): Load<Annotation[]> & { reload: () => void } {
  const [state, setState] = useState<Load<Annotation[]>>({ status: 'loading', data: null });
  const run = useRef(0);
  const reload = useCallback(() => {
    const n = ++run.current;
    if (!id || version == null) { setState({ status: 'ok', data: [] }); return; }
    listAnnotations(id, version)
      .then((list) => { if (n === run.current) setState({ status: 'ok', data: list }); })
      .catch((e) => { if (n === run.current) setState((s) => ({ status: 'error', data: s.data, error: message(e) })); });
  }, [id, version]);
  useEffect(reload, [reload]);
  useReloadOn(ANNOTATION_TABLES, reload);
  return { ...state, reload };
}

/** Kurzform der Prüfsumme für Listen; der volle Wert steht im Tooltip und in den Metadaten. */
export const shortHash = (sha: string | null | undefined) => (sha ? `${sha.slice(0, 10)}…${sha.slice(-6)}` : '–');

/** Dokumente, die auf ein Objekt in einem Fall verweisen, braucht die Oberfläche nicht; Fälle führen Dokumente als Fallobjekte. */
export async function caseOfDocument(documentId: string): Promise<Row[]> {
  return db.list('case_items', { where: [['kind', '=', 'document'], ['ref_id', '=', documentId]], limit: 100 });
}
