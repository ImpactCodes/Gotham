import type { Detection } from './classes';
import { redeem } from './capture';
import { CvError } from './errors';
import type { Backend, DetectOptions, DetectResult, LoadResult, Request, Response } from './protocol';

export const MODEL = {
  name: 'YOLOX-S (COCO)',
  file: 'models/yolox_s.onnx',
  size: 35_858_002,
  license: 'Apache-2.0',
  attribution: 'YOLOX, © 2021–2022 Megvii Inc.',
  url: 'https://github.com/Megvii-BaseDetection/YOLOX',
} as const;

export interface Detector {
  /** Lädt Modell und Laufzeit; mehrfacher Aufruf ist erlaubt. Nach einem Fehler ist ein neuer Versuch möglich. */
  load(): Promise<void>;
  /**
   * Nimmt nur Bilder aus `captureFrame()` an. Das Bitmap geht an den Worker über, wird dort nach der Analyse
   * freigegeben und nirgends gespeichert. Aufrufe laufen nacheinander.
   */
  detect(bitmap: ImageBitmap, opts: DetectOptions): Promise<Detection[]>;
  /** null, solange nicht geladen. Kann im Betrieb von `webgpu` auf `wasm` wechseln. */
  readonly backend: Backend | null;
  /** Technischer Grund, falls statt der GPU die CPU rechnet. */
  readonly fallbackReason: string | null;
  dispose(): void;
}

type Pending = { resolve(result: LoadResult | DetectResult): void; reject(error: CvError): void };
type Body<T> = T extends unknown ? Omit<T, 'id'> : never;

/** `only` erzwingt einen Rechenweg ohne Ausweichen, etwa für „nur CPU“. */
export function createDetector(options: { only?: Backend } = {}): Detector {
  const pending = new Map<number, Pending>();
  let worker: Worker | null = null;
  let loading: Promise<void> | null = null;
  let status: { backend: Backend | null; fallbackReason: string | null } = { backend: null, fallbackReason: null };
  let nextId = 1;
  let disposed = false;

  const stopWorker = (error: CvError) => {
    worker?.terminate();
    worker = null;
    loading = null;
    status = { backend: null, fallbackReason: null };
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  };

  const startWorker = () => {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'gotham-cv' });
    w.onmessage = ({ data }: MessageEvent<Response>) => {
      const p = pending.get(data.id);
      pending.delete(data.id);
      if (data.ok) {
        status = { backend: data.result.backend, fallbackReason: data.result.fallbackReason };
        p?.resolve(data.result);
      } else p?.reject(new CvError(data.kind, data.detail));
    };
    w.onerror = (e) => stopWorker(new CvError('runtime', e.message || 'Worker konnte nicht starten'));
    return w;
  };

  const call = <R>(body: Body<Request>, transfer: Transferable[] = []) =>
    new Promise<R>((resolve, reject) => {
      worker ??= startWorker();
      const id = nextId++;
      pending.set(id, { resolve: resolve as Pending['resolve'], reject });
      try {
        worker.postMessage({ ...body, id }, transfer);
      } catch (e) {
        pending.delete(id);
        reject(new CvError('runtime', (e as Error).message));
      }
    });

  const load = () => {
    if (disposed) return Promise.reject(new CvError('disposed'));
    loading ??= call<LoadResult>({
      type: 'load', modelSize: MODEL.size, only: options.only,
      modelUrl: new URL(import.meta.env.BASE_URL + MODEL.file, document.baseURI).href,
    }).then(() => {}, (e) => { loading = null; throw e; });
    return loading;
  };

  return {
    load,
    async detect(bitmap, opts) {
      redeem(bitmap);
      try {
        await load();
        if (disposed) throw new CvError('disposed');
        const { detections } = await call<DetectResult>({ type: 'detect', bitmap, opts }, [bitmap]);
        return detections;
      } finally {
        bitmap.close(); // nach der Übergabe wirkungslos, sonst wird der Speicher hier frei
      }
    },
    get backend() { return status.backend; },
    get fallbackReason() { return status.fallbackReason; },
    dispose() {
      disposed = true;
      stopWorker(new CvError('disposed'));
    },
  };
}
