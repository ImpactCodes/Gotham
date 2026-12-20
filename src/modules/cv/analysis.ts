/** Anbindung der lokalen Objekterkennung an die Oberfläche: ein Detector je Fenster, Analyse je Bildelement. */
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { fmtNum } from '@/core/format';
import type { Bi } from '@/core/types';
import { getCustom, getSetting, useSetting } from '@/core/settings';
import {
  analysableWithoutElement, createAnalysisLoop, createDetector, CvError, type AnalysisResult, type AnalysisSource, type Backend, type CvClass, type Detector,
  type FrameElement, type LoopState,
} from './logic';

/* ── Gemeinsamer Detector ─────────────────────────────────────────────── */
/* Zwei Detectoren in einem Fenster haben im Test den Renderer zum Absturz gebracht (Übergabe L-CV); deshalb genau einer. */
let shared: { detector: Detector; only: Backend | undefined; users: number } | null = null;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
const IDLE_MS = 20_000;

const wantedBackend = (): Backend | undefined => {
  const b = getSetting('cv.backend');
  return b === 'auto' ? undefined : b;
};
function acquire(): Detector {
  clearTimeout(idleTimer);
  const only = wantedBackend();
  if (shared && shared.only !== only && shared.users === 0) { shared.detector.dispose(); shared = null; }
  shared ??= { detector: createDetector({ only }), only, users: 0 };
  shared.users++;
  return shared.detector;
}
function release(): void {
  if (!shared) return;
  shared.users = Math.max(0, shared.users - 1);
  if (shared.users) return;
  // Modell und Grafikspeicher erst freigeben, wenn eine Weile niemand analysiert
  idleTimer = setTimeout(() => {
    if (shared && shared.users === 0) { shared.detector.dispose(); shared = null; }
  }, IDLE_MS);
}

/* ── Analyse je Kamera ein- und ausschalten (nur für diese Sitzung) ───── */
export const useCvActive = create<{ ids: Record<string, boolean> }>(() => ({ ids: {} }));
export const setCvActive = (id: string, on: boolean) => useCvActive.setState((s) => ({ ids: { ...s.ids, [id]: on } }));

export interface Analysis {
  /** Analyse ist für dieses Element eingeschaltet */
  on: boolean;
  state: LoopState;
  result: AnalysisResult | null;
  /** Wann `result` in der Oberfläche ankam (ms seit 1970): für Spuren und das Alter eines Vorschaubilds */
  resultAt: number | null;
  error: CvError | null;
  /** Tatsächlich gemessene Analysen je Sekunde; bei Standbildern 0 */
  fps: number;
  backend: Backend | null;
  fallbackReason: string | null;
  /** Modell wird noch geladen */
  loading: boolean;
  /** Quelle ist ein Standbild und wird je Bild einmal analysiert */
  still: boolean;
  retry(): void;
}

const OFF: Analysis = { on: false, state: 'stopped', result: null, resultAt: null, error: null, fps: 0, backend: null, fallbackReason: null, loading: false, still: false, retry: () => undefined };

/**
 * Analysiert das Element im eingestellten Takt, solange `enabled` gilt. Die Freigabe der Quelle (Lizenz oder eigene Erlaubnis)
 * prüft die Logik bei jedem Bild erneut (`captureFrame`); ohne Freigabe endet die Schleife mit `not_allowed`. Ohne Element
 * (Player) läuft sie über die eigenen Fensterpixel (Desktop) oder das Rückfallbild der Quelle; `result.via` sagt, welches.
 */
export function useAnalysis(source: AnalysisSource | null, element: FrameElement | null, enabled: boolean): Analysis {
  const backendSetting = useSetting('cv.backend');
  const [view, setView] = useState<Omit<Analysis, 'retry' | 'on' | 'still'>>(OFF);
  const [nonce, setNonce] = useState(0);
  const id = source?.id;
  const allowed = source?.analysisAllowed === true;

  useEffect(() => {
    // Ohne Bildelement (eingebetteter Player) analysiert die Logik die eigenen Fensterpixel bzw. das Rückfallbild der Quelle
    if (!enabled || !id || (!element && !analysableWithoutElement(id))) { setView(OFF); return; }
    const detector = acquire();
    let state: LoopState = 'stopped';
    let result: AnalysisResult | null = null;
    let resultAt: number | null = null;
    let error: CvError | null = null;
    const publish = () => setView((old) => {
      const next = {
        state, result, resultAt, error, fps: Math.round(loop.fps() * 10) / 10, backend: detector.backend, fallbackReason: detector.fallbackReason,
        loading: state === 'running' && !detector.backend && !error,
      };
      const same = old.state === next.state && old.result === next.result && old.error === next.error && old.fps === next.fps
        && old.backend === next.backend && old.fallbackReason === next.fallbackReason && old.loading === next.loading;
      return same ? old : next;
    });
    const loop = createAnalysisLoop({
      detector, element, source: { id, analysisAllowed: allowed },
      settings: () => ({
        fps: getSetting('cv.fps'), confidence: getSetting('cv.confidence'), classes: getSetting('cv.classes'),
        resolution: getSetting('cv.resolution'), adaptive: getCustom('cv.adaptive', true),
      }),
      onResult: (r) => { result = r; resultAt = Date.now(); error = null; publish(); },
      onError: (e) => { error = e; publish(); },
      onState: (s) => { state = s; publish(); },
    });
    loop.start();
    publish();
    const timer = setInterval(publish, 500);
    return () => { clearInterval(timer); loop.stop(); release(); };
  }, [enabled, element, id, allowed, backendSetting, nonce]);

  const on = enabled && !!id && (!!element || analysableWithoutElement(id));
  return { ...view, on, still: element instanceof HTMLImageElement, retry: () => setNonce((n) => n + 1) };
}

/* ── Darstellung der Klassen ──────────────────────────────────────────── */
/** Farbe je Klasse aus den Tokens (`--cv-*`) */
export const CLASS_COLOR: Record<CvClass, string> = {
  person: 'var(--cv-person)', car: 'var(--cv-car)', truck: 'var(--cv-truck)', bus: 'var(--cv-bus)', motorcycle: 'var(--cv-motorcycle)',
  bicycle: 'var(--cv-bicycle)', train: 'var(--cv-train)', ship: 'var(--cv-boat)', aircraft: 'var(--cv-airplane)', animal: 'var(--cv-animal)',
};
export const BACKEND_NAME: Record<Backend, Bi> = {
  webgpu: { de: 'GPU (WebGPU)', en: 'GPU (WebGPU)' },
  wasm: { de: 'CPU (WASM)', en: 'CPU (WASM)' },
};

/** Dauer einer Analyse: unter einer Sekunde in Millisekunden, sonst in Sekunden (5.389 ms läse sich wie fünf Millisekunden). */
export const fmtDuration = (ms: number): { value: string; unit: string } =>
  (ms < 1000 ? { value: String(Math.round(ms)), unit: 'ms' } : { value: fmtNum(ms / 1000, 1), unit: 's' });
