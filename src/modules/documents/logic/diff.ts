import type { Row } from '@/core/contracts';
import { db } from '@/core/db';
import { rpc } from '@/core/rpc';
import { abortError } from './errors';
import { diffPages, type DiffUnit, type TextDiff } from './diff-core';
import type { DiffReply, DiffRequest } from './diff.worker';
import { callWorker } from './worker-call';

/** Dokument in einer bestimmten Version; ohne Angabe die aktuelle */
export interface DocumentRef { documentId: string; version?: number }

/** Vergleicht Seitentexte im Worker. Auch sehr lange Texte blockieren die Oberfläche nicht. */
export async function diffTexts(before: string[], after: string[], opts: { unit?: DiffUnit; signal?: AbortSignal } = {}): Promise<TextDiff> {
  const { unit = 'paragraph', signal } = opts;
  if (signal?.aborted) throw abortError();
  if (typeof Worker === 'undefined') return diffPages(before, after, unit);
  const worker = new Worker(new URL('./diff.worker.ts', import.meta.url), { type: 'module', name: 'dokument-vergleich' });
  const request: DiffRequest = { before, after, unit };
  return callWorker<DiffReply>(worker, request, [], signal, (reply, finish) => {
    if ('diff' in reply) finish.resolve(reply.diff); else finish.reject(new Error(reply.error));
  });
}

const LINE_MIMES = /csv|json|spreadsheet/;

/** Vergleicht zwei beliebige Dokumente oder Versionen. */
export async function compareDocuments(before: DocumentRef, after: DocumentRef, signal?: AbortSignal): Promise<TextDiff> {
  const pages = async (ref: DocumentRef) => (await rpc('docs.pages', { ...ref })).map((p) => p.text);
  const [a, b, doc] = await Promise.all([pages(before), pages(after), db.get<Row>('documents', after.documentId)]);
  return diffTexts(a, b, { unit: LINE_MIMES.test(doc?.mime ?? '') ? 'line' : 'paragraph', signal });
}

/** Vergleicht zwei Versionen desselben Dokuments. */
export const diffVersions = (documentId: string, from: number, to: number, signal?: AbortSignal) =>
  compareDocuments({ documentId, version: from }, { documentId, version: to }, signal);
