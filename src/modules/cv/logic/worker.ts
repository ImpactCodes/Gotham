/// <reference lib="webworker" />
// Die Laufzeit (eine WASM-Datei für beide Wege) bündelt Vite lokal mit; es gibt keinen Abruf aus dem Netz.
import * as ort from 'onnxruntime-web/webgpu';
import { decode, planInput, toInput } from './decode';
import type { Backend, DetectResult, LoadResult, Request, Response } from './protocol';
import { SELFTEST_SIZE, selftestInput, selftestPassed } from './selftest';

// Mehrere Threads brauchen Cross-Origin-Isolation. Die würde eingebettete Player und fremde Kamerabilder blockieren.
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

class ModelMissing extends Error {}

let model = { url: '', size: 0 };
let session: ort.InferenceSession | null = null;
let state: LoadResult = { backend: 'wasm', fallbackReason: null };
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function fetchModel(): Promise<Uint8Array> {
  const res = await fetch(model.url).catch((e) => { throw new ModelMissing(message(e)); });
  if (!res.ok) throw new ModelMissing(`HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  // Ein Entwicklungsserver beantwortet fehlende Dateien mit HTTP 200 und der Startseite.
  if (bytes.length !== model.size) throw new ModelMissing(`${bytes.length} statt ${model.size} Byte`);
  return bytes;
}

async function infer(target: ort.InferenceSession, data: Float32Array, width: number, height: number) {
  const input = new ort.Tensor('float32', data, [1, 3, height, width]);
  const result = await target.run({ [target.inputNames[0]]: input });
  const output = result[target.outputNames[0]];
  try {
    return (await output.getData()) as Float32Array;
  } finally {
    output.dispose();
    input.dispose();
  }
}

// Die 36 MB werden bei Bedarf neu gelesen statt neben der Sitzung im Speicher zu bleiben.
const open = async (backend: Backend) =>
  ort.InferenceSession.create(await fetchModel(), { executionProviders: [backend], logSeverityLevel: 3 });

async function openWebGpu(): Promise<ort.InferenceSession> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('kein WebGPU-Adapter');
  if (adapter.info.isFallbackAdapter) throw new Error('nur Software-WebGPU');
  const created = await open('webgpu');
  try {
    const output = await infer(created, selftestInput(), SELFTEST_SIZE, SELFTEST_SIZE);
    if (!selftestPassed(output)) throw new Error('WebGPU-Selbsttest weicht vom CPU-Ergebnis ab');
    return created;
  } catch (e) {
    await created.release();
    throw e;
  }
}

async function useWasm(reason: string | null) {
  state = { backend: 'wasm', fallbackReason: reason };
  return (session = await open('wasm'));
}

async function load(req: Extract<Request, { type: 'load' }>): Promise<LoadResult> {
  if (session) return state;
  model = { url: req.modelUrl, size: req.modelSize };
  if (req.only === 'wasm') await useWasm(null);
  else {
    try {
      session = await openWebGpu();
      state = { backend: 'webgpu', fallbackReason: null };
    } catch (e) {
      if (req.only === 'webgpu' || e instanceof ModelMissing) throw e;
      await useWasm(message(e));
    }
  }
  return state;
}

function readPixels(bitmap: ImageBitmap, plan: ReturnType<typeof planInput>) {
  if (!canvas || !ctx) {
    canvas = new OffscreenCanvas(plan.width, plan.height);
    ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Kein 2D-Kontext');
  }
  if (canvas.width !== plan.width || canvas.height !== plan.height) {
    canvas.width = plan.width;
    canvas.height = plan.height;
  }
  ctx.fillStyle = 'rgb(114,114,114)'; // Füllfarbe aus dem YOLOX-Training
  ctx.fillRect(0, 0, plan.width, plan.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, plan.contentWidth, plan.contentHeight);
  const { data } = ctx.getImageData(0, 0, plan.width, plan.height);
  ctx.clearRect(0, 0, plan.width, plan.height); // keine Bildreste zwischen zwei Analysen
  return toInput(data, plan.width * plan.height);
}

async function detect({ bitmap, opts }: Extract<Request, { type: 'detect' }>): Promise<DetectResult> {
  try {
    const plan = planInput(bitmap.width, bitmap.height, opts.resolution);
    const input = readPixels(bitmap, plan);
    const active = session ?? await useWasm(state.fallbackReason);
    let output: Float32Array;
    try {
      output = await infer(active, input, plan.width, plan.height);
    } catch (e) {
      // Zum Beispiel Treiber-Neustart: einmalig auf die CPU wechseln statt auszufallen.
      if (state.backend !== 'webgpu') throw e;
      void active.release().catch(() => {});
      session = null;
      output = await infer(await useWasm(message(e)), input, plan.width, plan.height);
    }
    return { ...state, detections: decode(output, plan, opts) };
  } finally {
    bitmap.close();
  }
}

// ONNX Runtime verträgt keine gleichzeitigen Läufe, deshalb strikt nacheinander.
let queue: Promise<unknown> = Promise.resolve();
self.onmessage = ({ data: req }: MessageEvent<Request>) => {
  queue = queue.then(async () => {
    let answer: Response;
    try {
      answer = { id: req.id, ok: true, result: req.type === 'load' ? await load(req) : await detect(req) };
    } catch (e) {
      answer = { id: req.id, ok: false, kind: e instanceof ModelMissing ? 'model_missing' : 'runtime', detail: message(e) };
    }
    self.postMessage(answer);
  });
};
