import type { Detection } from './classes';

export type Backend = 'webgpu' | 'wasm';

export interface DetectOptions {
  /** Mindestkonfidenz 0–1. */
  confidence: number;
  /** Klassen aus `CV_CLASSES`; leer oder weggelassen = alle zehn. */
  classes?: readonly string[];
  /** Lange Seite der Analyse in Pixeln, 256–1280, gerundet auf Vielfache von 32. */
  resolution: number;
}

export type Request =
  | { id: number; type: 'load'; modelUrl: string; modelSize: number; only?: Backend }
  | { id: number; type: 'detect'; bitmap: ImageBitmap; opts: DetectOptions };

export interface LoadResult { backend: Backend; fallbackReason: string | null }
export interface DetectResult extends LoadResult { detections: Detection[] }

export type Response =
  | { id: number; ok: true; result: LoadResult | DetectResult }
  | { id: number; ok: false; kind: 'model_missing' | 'runtime'; detail: string };
