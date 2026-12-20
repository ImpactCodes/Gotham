import type { ImportDocument } from '@/core/contracts';
import { packError, unpackError, type ErrorData } from './errors';
import { extractBytes } from './extract-core';
import type { ExtractProgress, OcrResult } from './types';

export type ToExtractWorker =
  | { type: 'extract'; buffer: ArrayBuffer; fileName: string; assets: string; allowNoText: boolean; ocr: boolean }
  | { type: 'ocr-result'; result: OcrResult }
  | { type: 'ocr-error'; error: ErrorData };
export type FromExtractWorker =
  | { type: 'progress'; progress: ExtractProgress }
  | { type: 'ocr'; png: Blob; page: number }
  | { type: 'done'; document: ImportDocument }
  | { type: 'error'; error: ErrorData };

const send = (message: FromExtractWorker) => postMessage(message);

// Die Texterkennung läuft im Worker von tesseract.js, den die Hauptseite verwaltet. Seiten kommen nacheinander.
let pending: { resolve(r: OcrResult): void; reject(e: unknown): void } | null = null;
const recognize = (png: Blob, page: number) => new Promise<OcrResult>((resolve, reject) => {
  pending = { resolve, reject };
  send({ type: 'ocr', png, page });
});

addEventListener('message', async ({ data }: MessageEvent<ToExtractWorker>) => {
  if (data.type === 'ocr-result') { pending?.resolve(data.result); return; }
  if (data.type === 'ocr-error') { pending?.reject(unpackError(data.error)); return; }
  try {
    const document = await extractBytes(new Uint8Array(data.buffer), data.fileName, {
      assets: data.assets, allowNoText: data.allowNoText, recognize: data.ocr ? recognize : undefined,
      onProgress: (progress) => send({ type: 'progress', progress }),
    });
    send({ type: 'done', document });
  } catch (e) {
    send({ type: 'error', error: packError(e) });
  }
});
