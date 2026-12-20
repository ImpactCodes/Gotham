import { captureFrame, isAnalysisAllowed, type AnalysisSource } from './capture';
import type { Detection } from './classes';
import type { Detector } from './detector';
import { CvError } from './errors';
import type { FrameElement, Size } from './geometry';
import { frameOrigin } from './origin';
import type { Backend, DetectOptions } from './protocol';
import { createFpsMeter, nextResolution } from './rate';
import { canCaptureView, captureView, playerIn, windowOnly } from './region';
import { remoteFrame, stillViaCore, videoCors } from './still';

export interface LoopSettings extends DetectOptions {
  /** Angestrebte Analysen je Sekunde (0,1–30). */
  fps: number;
  /** Auflösung selbst senken, wenn der Rechner den Takt nicht hält; `resolution` ist dann die Obergrenze. */
  adaptive?: boolean;
}

/**
 * Woher das analysierte Bild kam. element: das angezeigte `<img>`/`<video>` · core: dasselbe Standbild über den Kern (Anbieter ohne
 * CORS-Freigabe) · window: eigene Fensterpixel des Players (Desktop) · live-thumbnail: offizielles Live-Vorschaubild · still: Standbild
 * des Anbieters zu einem Player
 */
export type FrameVia = 'element' | 'core' | 'window' | 'live-thumbnail' | 'still';

export interface AnalysisResult {
  detections: Detection[];
  /** Größe des analysierten Bildes, für `placeBox`. */
  source: Size;
  backend: Backend;
  resolution: number;
  durationMs: number;
  via: FrameVia;
}

export type LoopState = 'stopped' | 'running' | 'paused';

export interface AnalysisLoop {
  start(): void;
  stop(): void;
  readonly state: LoopState;
  /** Gemessene Analysen je Sekunde. Bei Standbildern 0, weil jedes Bild nur einmal analysiert wird. */
  fps(): number;
}

export interface LoopOptions {
  detector: Detector;
  source: AnalysisSource;
  /**
   * Angezeigtes Bild oder Video. `null` bei eingebetteten Playern (iframe): Dann analysiert die Schleife die eigenen Fensterpixel
   * des Players (Desktop) oder das Rückfallbild der Quelle (`origin.ts`).
   */
  element: FrameElement | null;
  /** Wird vor jeder Analyse gelesen; Änderungen wirken sofort. */
  settings: () => LoopSettings;
  onResult: (result: AnalysisResult) => void;
  /** Die Schleife hat danach angehalten; `start()` versucht es erneut. */
  onError: (error: CvError) => void;
  onState?: (state: LoopState) => void;
}

interface Frame {
  /** Gleicher Schlüssel = gleiches Bild, wird nicht erneut analysiert */
  key: string;
  /** `key`: Das Bild kam anders als geplant (Rückfall), es gilt dieser Schlüssel */
  take: () => Promise<{ bitmap: ImageBitmap; via: FrameVia; key?: string }>;
}

/** Breite der Fenstererfassung: genug für die Eingangsgröße des Modells, nicht mehr */
const captureWidth = (resolution: number) => Math.min(1280, Math.max(640, Math.round(resolution * 1.5)));

/** Bilder, deren Daten der Browser sperrt: nicht bei jedem Bild erneut versuchen */
const tainted = new WeakSet<FrameElement>();

/**
 * Analysiert ein `<img>` oder `<video>` im eingestellten Takt. Es ist nie mehr als eine Analyse unterwegs: Dauert sie
 * länger als der Takt, entfallen die Bilder dazwischen. Unsichtbare Quellen und unveränderte Bilder kosten nichts.
 * Sperrt der Browser die Bilddaten (Anbieter ohne CORS-Freigabe), holt die Schleife bei freigegebenen Quellen dasselbe Standbild
 * über den Kern bzw. erfasst bei Video die eigenen Fensterpixel (Desktop). Ohne Element (Player) gilt dasselbe für den Player.
 */
export function createAnalysisLoop(options: LoopOptions): AnalysisLoop {
  const { detector, source, element, settings, onResult, onError, onState } = options;
  const meter = createFpsMeter();
  let state: LoopState = 'stopped';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let run = 0; // jeder Start zählt hoch; Ergebnisse eines alten Laufs werden verworfen
  let onScreen = true;
  let observer: IntersectionObserver | null = null;
  let watched: Element | null = null;
  let images = 0; // geladene Bilder eines <img>, auch bei gleicher Adresse
  let lastFrame = '';
  let resolution = 0;
  let shots = 0; // Fenstererfassungen; jede ist ein neues Bild
  let windowFailed = false; // Fenstererfassung gescheitert: Rückfallbild der Quelle nutzen

  const isVideo = element instanceof HTMLVideoElement;
  const frameKey = () => (isVideo ? `${element.currentTime}` : `${images}`);

  const setState = (next: LoopState) => {
    if (state === next) return;
    state = next;
    onState?.(next);
  };

  const schedule = (delay: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void tick(), delay);
  };

  /** `within`: nur der Teil des Players in dieser Fläche (Bildfläche ohne Bedienleiste) */
  const fromWindow = (target: Element, width: number, within?: Element | null): Frame => ({
    key: `w${++shots}`,
    take: async () => ({ bitmap: await captureFrame(source, await captureView(target, width, within)), via: 'window' }),
  });

  /** Nächstes Bild und sein Schlüssel; das Bild selbst entsteht erst in `take`, wenn es neu ist. */
  async function nextFrame(res: number): Promise<Frame> {
    // Fensterpixel und Kernabrufe nur für freigegebene Quellen, also vorher prüfen
    if (!isAnalysisAllowed(source)) throw new CvError('not_allowed', source.id);
    if (element && !(isVideo && tainted.has(element))) {
      return {
        key: frameKey(),
        take: async () => {
          if (!tainted.has(element)) {
            try {
              return { bitmap: await captureFrame(source, element), via: 'element' };
            } catch (e) {
              if (!(e instanceof CvError) || e.kind !== 'cors') throw e;
              tainted.add(element);
            }
          }
          if (element instanceof HTMLImageElement) return { bitmap: await captureFrame(source, await stillViaCore(source, element)), via: 'core' };
          if (!canCaptureView()) throw videoCors(source.id, !!frameOrigin(source.id)?.urls.length);
          return { bitmap: await captureFrame(source, await captureView(element, captureWidth(res))), via: 'window' };
        },
      };
    }
    // Video ohne CORS-Freigabe: eigene Fensterpixel, jede Erfassung ist ein neues Bild
    if (element) {
      if (!canCaptureView()) throw videoCors(source.id, !!frameOrigin(source.id)?.urls.length);
      return fromWindow(element, captureWidth(res));
    }
    // Eingebetteter Player: Fensterpixel im Desktop-Programm, sonst das Rückfallbild der Quelle. Beides nur bei laufendem Player.
    const origin = frameOrigin(source.id);
    const view = origin?.view?.();
    const player = playerIn(view);
    if (!origin || (!origin.view && !origin.remote)) throw new CvError('no_frame', source.id);
    if (origin.view && !player) throw new CvError('not_ready', 'kein Player angezeigt');
    if (player && canCaptureView() && !windowFailed) {
      const frame = fromWindow(player, captureWidth(res), view);
      return {
        key: frame.key,
        take: async () => {
          try {
            return await frame.take();
          } catch (e) {
            // Nicht erfassbar: weiter mit dem Rückfallbild, falls die Quelle eines hat
            if (!origin.remote || !(e instanceof CvError) || e.kind !== 'runtime') throw e;
            windowFailed = true;
            const still = await remoteFrame(source);
            return { bitmap: await captureFrame(source, still.blob), via: still.kind, key: `r${still.version}` };
          }
        },
      };
    }
    if (!origin.remote) throw windowOnly();
    const still = await remoteFrame(source);
    return { key: `r${still.version}`, take: async () => ({ bitmap: await captureFrame(source, still.blob), via: still.kind }) };
  }

  async function tick() {
    if (state !== 'running' || busy) return;
    const mine = run;
    const began = performance.now();
    const { fps, adaptive, ...opts } = settings();
    const interval = 1000 / Math.min(30, Math.max(0.1, fps || 1));
    resolution = adaptive && resolution ? Math.min(resolution, opts.resolution) : opts.resolution;
    const options = `${opts.confidence}|${opts.classes?.join() ?? ''}|${opts.resolution}`;
    // Geänderte Einstellungen sollen auch auf einem Standbild sofort sichtbar werden.
    if (element && !isVideo && `${frameKey()}|${options}` === lastFrame) return schedule(Math.min(interval, 500));

    busy = true;
    let skipped = false;
    try {
      const frame = await nextFrame(opts.resolution);
      if (mine !== run) return;
      const key = `${frame.key}|${options}`;
      if (key === lastFrame) { skipped = true; return; }
      let { bitmap, via, key: actual } = await frame.take();
      if (mine !== run) { bitmap.close(); return; }
      if (!detector.backend) {
        // Erst nach bestandener Freigabe laden; das Bild wäre danach veraltet.
        bitmap.close();
        await detector.load();
        if (mine !== run) return;
        ({ bitmap, via, key: actual } = await frame.take());
      }
      const size = { width: bitmap.width, height: bitmap.height };
      const sent = performance.now();
      const used = resolution;
      const detections = await detector.detect(bitmap, { ...opts, resolution: used });
      if (mine !== run) return;
      const now = performance.now();
      lastFrame = actual ? `${actual}|${options}` : key;
      meter.add(now);
      if (adaptive) resolution = nextResolution(used, opts.resolution, now - sent, interval);
      onResult({ detections, source: size, backend: detector.backend ?? 'wasm', resolution: used, durationMs: now - sent, via });
    } catch (e) {
      if (mine !== run) return;
      const error = e instanceof CvError ? e : new CvError('runtime', (e as Error).message);
      if (error.kind !== 'not_ready') {
        stop();
        onError(error);
      }
    } finally {
      busy = false;
      if (state === 'running') schedule(skipped ? Math.min(interval, 500) : Math.max(0, interval - (performance.now() - began)));
    }
  }

  const update = () => {
    if (state === 'stopped') return;
    // Ohne Element kann die Fläche des Players wechseln (`rewatch`); dann zählt nur, ob sie im Bild ist
    const visible = onScreen && !document.hidden && (!element || element.isConnected);
    if (visible && state === 'paused') {
      setState('running');
      schedule(0);
    } else if (!visible && state === 'running') {
      clearTimeout(timer);
      meter.reset();
      setState('paused');
    }
  };
  const onLoad = () => { images++; };

  /** Beobachtet die aktuelle Fläche: das Element oder, ohne Element, die Fläche des Players, die die Oberfläche neu anlegen kann */
  let rewatchTimer: ReturnType<typeof setInterval> | undefined;
  function rewatch() {
    const next = element ?? frameOrigin(source.id)?.view?.() ?? null;
    if (next === watched && (!next || next.isConnected)) return;
    observer?.disconnect();
    observer = null;
    watched = next;
    onScreen = true;
    if (next) {
      observer = new IntersectionObserver((entries) => {
        onScreen = entries[entries.length - 1].isIntersecting;
        update();
      });
      observer.observe(next);
    }
    update();
  }

  function stop() {
    if (state === 'stopped') return;
    run++;
    clearTimeout(timer);
    observer?.disconnect();
    observer = null;
    watched = null;
    clearInterval(rewatchTimer);
    document.removeEventListener('visibilitychange', update);
    element?.removeEventListener('load', onLoad);
    meter.reset();
    setState('stopped');
  }

  return {
    start() {
      if (state !== 'stopped') return;
      run++;
      lastFrame = '';
      resolution = 0;
      windowFailed = false;
      onScreen = true;
      document.addEventListener('visibilitychange', update);
      element?.addEventListener('load', onLoad);
      setState('paused');
      // Ohne Element zählt die Fläche des Players; fehlt auch sie, nur die Sichtbarkeit der Seite
      rewatch();
      update();
      if (!element) rewatchTimer = setInterval(rewatch, 1000);
    },
    stop,
    get state() { return state; },
    fps: () => meter.read(performance.now()),
  };
}
