import { bus } from '@/core/bus';
import type { ImportDocument, Row } from '@/core/contracts';
import { db } from '@/core/db';
import { rpc } from '@/core/rpc';
import type { Bi } from '@/core/types';
import type { DocumentMeta, PageUnit } from './types';

export interface DuplicateInfo { documentId: string; title: string }
export interface ImportOutcome {
  documentId: string; version: number; chunks: number;
  /** gesetzt, wenn dieselbe Datei schon vorhanden war; dann wurde nichts neu angelegt */
  duplicate: (DuplicateInfo & { notice: Bi }) | null;
}

/** Sucht dieselbe Datei im Bestand, z. B. bevor eine lange Texterkennung startet. */
export async function findDuplicate(file: Blob): Promise<DuplicateInfo | null> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
  const sha256 = Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
  const [row] = await db.list<Row>('documents', { where: [['sha256', '=', sha256]], limit: 1 });
  return row ? { documentId: row.id, title: row.title } : null;
}

/** Speichert ein gelesenes Dokument im Kern. Mit `documentId` entsteht eine neue Version. */
export async function importDocument(document: ImportDocument): Promise<ImportOutcome> {
  const result = await rpc('docs.import', document);
  const { documentId, version, chunks, duplicateOf } = result;
  if (document.caseId) bus.emit('case:changed', { caseId: document.caseId });
  if (duplicateOf) {
    const title = (await db.get<Row>('documents', duplicateOf))?.title ?? document.fileName;
    const notice = document.documentId
      ? { de: `Die Datei ist identisch mit der aktuellen Version ${version}. Es wurde keine neue Version angelegt.`, en: `The file is identical to the current version ${version}. No new version was created.` }
      : { de: `Diese Datei ist bereits als „${title}" vorhanden und wurde nicht erneut importiert.`, en: `This file already exists as "${title}" and was not imported again.` };
    return { documentId, version, chunks, duplicate: { documentId: duplicateOf, title, notice } };
  }
  // docs.import übernimmt Metadaten nur beim ersten Anlegen; ohne das Nachtragen passen Blattnamen und Warnungen nicht zur neuen Version
  if (document.documentId) {
    await db.save('documents', { id: documentId, meta_json: document.meta ?? {}, lang: document.lang ?? null }, { actor: 'system' });
  } else bus.emit('data:changed', { table: 'documents', id: documentId });
  return { documentId, version, chunks, duplicate: null };
}

const UNIT: Record<PageUnit, Bi> = {
  page: { de: 'Seite', en: 'Page' }, sheet: { de: 'Blatt', en: 'Sheet' }, lines: { de: 'Zeilen', en: 'Lines' },
  features: { de: 'Objekte', en: 'Features' }, document: { de: 'Dokument', en: 'Document' }, image: { de: 'Bild', en: 'Image' },
};

/** Lesbare Angabe zu einer Seite (1-basiert): „Seite 3", „Blatt Umsatz", „Zeilen 1–2000" */
export function pageLabel(meta: Partial<DocumentMeta> | null | undefined, page: number): Bi {
  const unit = meta?.pageUnit ?? 'page';
  if (unit === 'document' || unit === 'image') return UNIT[unit];
  const label = meta?.pageLabels?.[page - 1] ?? String(page);
  return { de: `${UNIT[unit].de} ${label}`, en: `${UNIT[unit].en} ${label}` };
}
