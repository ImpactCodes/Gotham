import { abortError, DocumentError } from './errors';
import type { ExtractProgress, OcrResult } from './types';

/** Absolute Adresse von public/ocr/ (befüllt durch copy-ocr-assets.mjs) */
export const ocrAssets = () => new URL(`${import.meta.env.BASE_URL}ocr/`, location.href).href;

const START_TIMEOUT_MS = 60_000;

const unavailable = (detail: string) => new DocumentError('ocr_unavailable',
  'Die lokale Texterkennung konnte nicht gestartet werden.', 'Local text recognition could not be started.', { detail });

/** Ein fehlender Pfad liefert beim Entwicklungsserver index.html mit Status 200, deshalb zählt der Inhalt. */
async function checkAssets(base: string) {
  const manifest = await fetch(`${base}manifest.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!manifest?.files) throw unavailable('public/ocr fehlt; node src/modules/documents/logic/copy-ocr-assets.mjs ausführen');
}

export interface OcrEngine {
  recognize(png: Blob): Promise<OcrResult>;
  close(): void;
}

/** Startet tesseract.js vollständig aus lokalen Dateien: kein CDN, kein Zwischenspeicher in IndexedDB. */
export async function startOcr(onProgress: (p: ExtractProgress) => void, signal?: AbortSignal): Promise<OcrEngine> {
  const base = ocrAssets();
  await checkAssets(base);
  const { createWorker, OEM, PSM } = (await import('tesseract.js')).default;
  if (signal?.aborted) throw abortError();
  onProgress({ phase: 'ocr-load', done: 0, total: 1 });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const starting = createWorker('deu+eng', OEM.LSTM_ONLY, {
    workerPath: `${base}worker.min.js`,
    corePath: `${base}tesseract-core-simd-lstm.js`,
    langPath: `${base}lang`,
    workerBlobURL: false,
    cacheMethod: 'none',
    errorHandler: () => {}, // Fehler kommen zusätzlich als abgelehntes Promise an
  });
  const worker = await Promise.race([
    starting,
    // tesseract.js meldet einen fehlgeschlagenen WASM-Start nicht
    new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Zeitüberschreitung beim Start')), START_TIMEOUT_MS); }),
  ]).catch((e) => {
    void starting.then((w) => w.terminate(), () => {});
    throw unavailable(e instanceof Error ? e.message : String(e));
  }).finally(() => clearTimeout(timer));
  await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, user_defined_dpi: '300' });
  onProgress({ phase: 'ocr-load', done: 1, total: 1 });
  return {
    async recognize(png) {
      const { data } = await worker.recognize(png);
      return { text: data.text, confidence: Math.round(data.confidence) };
    },
    close: () => void worker.terminate(),
  };
}
