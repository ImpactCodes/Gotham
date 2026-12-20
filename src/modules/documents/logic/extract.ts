import type { ImportDocument } from '@/core/contracts';
import { abortError, isAbort, packError, toDocumentError, unpackError } from './errors';
import { checkSize, extractBytes } from './extract-core';
import type { FromExtractWorker, ToExtractWorker } from './extract.worker';
import { ocrAssets, startOcr, type OcrEngine } from './ocr';
import type { ExtractOptions } from './types';
import { callWorker, createQueue } from './worker-call';

/** Beim Ablegen vieler Dateien sollen nicht alle gleichzeitig im Speicher liegen. */
const queue = createQueue(2);

/**
 * Liest eine Datei im Worker und liefert die Eingabe für `importDocument`.
 * Fehler sind immer `DocumentError`, ein Abbruch ist ein `AbortError`.
 * `no_text` mit `canOcr` heißt: mit `{ ocr: true }` erneut aufrufen.
 */
export async function extract(file: File, opts: ExtractOptions = {}): Promise<ImportDocument> {
  try {
    checkSize(file.size);
    opts.onProgress?.({ phase: 'queued', done: 0, total: 0 });
    return await queue(() => run(file, opts), opts.signal);
  } catch (e) {
    throw isAbort(e) ? e : toDocumentError(e);
  }
}

async function run(file: File, { ocr = false, allowNoText = false, onProgress = () => {}, signal }: ExtractOptions): Promise<ImportDocument> {
  onProgress({ phase: 'read', done: 0, total: file.size });
  const buffer = await file.arrayBuffer();
  if (signal?.aborted) throw abortError();
  // Ohne Worker (Tests unter Node) im selben Thread; Texterkennung braucht einen Browser
  if (typeof Worker === 'undefined') return extractBytes(new Uint8Array(buffer), file.name, { allowNoText, onProgress });

  const worker = new Worker(new URL('./extract.worker.ts', import.meta.url), { type: 'module', name: 'dokument-import' });
  let engine: Promise<OcrEngine> | undefined;
  let ended = false;
  const reply = (message: ToExtractWorker) => { if (!ended) worker.postMessage(message); };
  try {
    const request: ToExtractWorker = { type: 'extract', buffer, fileName: file.name, assets: ocrAssets(), allowNoText, ocr };
    return await callWorker<FromExtractWorker>(worker, request, [buffer], signal, (message, finish) => {
      switch (message.type) {
        case 'progress': onProgress(message.progress); break;
        case 'done': finish.resolve(message.document); break;
        case 'error': finish.reject(unpackError(message.error)); break;
        case 'ocr':
          engine ??= startOcr(onProgress, signal);
          engine.then((e) => e.recognize(message.png)).then(
            (result) => reply({ type: 'ocr-result', result }),
            (e) => reply({ type: 'ocr-error', error: packError(e) }),
          );
      }
    });
  } finally {
    ended = true;
    engine?.then((e) => e.close(), () => {});
  }
}
