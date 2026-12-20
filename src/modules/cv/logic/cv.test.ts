import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureFrame, redeem } from './capture';
import { CV_CLASSES, classOfCoco, countByClass } from './classes';
import { decode, planInput } from './decode';
import type { Detector } from './detector';
import { contentRect, placeBox } from './geometry';
import { createAnalysisLoop, type AnalysisResult } from './loop';
import { createFpsMeter, nextResolution } from './rate';
import { selftestPassed } from './selftest';

/** Baut eine YOLOX-Rohausgabe mit Boxen in Eingabepixeln auf dem 8er-Raster. */
function raw(width: number, height: number, boxes: { coco: number; p: number; x: number; y: number; w: number; h: number; row?: number }[]) {
  const n = [8, 16, 32].reduce((s, k) => s + (width / k) * (height / k), 0);
  const out = new Float32Array(n * 85);
  boxes.forEach((b, i) => {
    const at = i * 85; // Rasterpunkt (i, 0)
    out.set([(b.x + b.w / 2) / 8 - i, (b.y + b.h / 2) / 8, Math.log(b.w / 8), Math.log(b.h / 8), 1], at);
    out[at + 5 + b.coco] = b.p;
  });
  return out;
}
const plan = planInput(1280, 720, 640);

describe('Klassenfilter', () => {
  it('lässt nur die zehn Klassen durch und fasst Tiere zusammen', () => {
    const allowed = Array.from({ length: 80 }, (_, i) => i).filter((i) => classOfCoco(i));
    expect(allowed).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(new Set(allowed.map(classOfCoco))).toEqual(new Set(CV_CLASSES.map((c) => c.id)));
  });
  const scene = raw(plan.width, plan.height, [
    { coco: 0, p: 0.9, x: 10, y: 10, w: 20, h: 60 },
    { coco: 9, p: 0.95, x: 100, y: 10, w: 20, h: 40 }, // Ampel
    { coco: 2, p: 0.7, x: 200, y: 100, w: 100, h: 60 },
    { coco: 7, p: 0.8, x: 201, y: 101, w: 100, h: 60 }, // dasselbe Fahrzeug, als LKW sicherer
    { coco: 16, p: 0.4, x: 400, y: 200, w: 40, h: 40 },
  ]);
  it('verwirft fremde Klassen, Dubletten und Unsicheres', () => {
    expect(decode(scene, plan, { confidence: 0.5 }).map((d) => d.cls)).toEqual(['person', 'truck']);
    expect(decode(scene, plan, { confidence: 0.3, classes: [] })).toHaveLength(3);
  });
  it('deutet das Ergebnis durch die Auswahl nicht um', () => {
    expect(decode(scene, plan, { confidence: 0.3, classes: ['car'] })).toEqual([]);
    expect(decode(scene, plan, { confidence: 0.3, classes: ['animal'] }).map((d) => d.cls)).toEqual(['animal']);
  });
  it('übersteht NaN und zählt je Klasse', () => {
    expect(decode(new Float32Array(scene.length).fill(NaN), plan, { confidence: 0.3 })).toEqual([]);
    expect(countByClass(decode(scene, plan, { confidence: 0.3 }))).toMatchObject({ person: 1, truck: 1, animal: 1, car: 0 });
  });
  it('rechnet die Auffüllung heraus', () => {
    expect(plan).toEqual({ width: 640, height: 384, contentWidth: 640, contentHeight: 360 });
    const [d] = decode(raw(640, 384, [{ coco: 2, p: 0.9, x: 320, y: 180, w: 320, h: 180 }]), plan, { confidence: 0.5 });
    for (const v of Object.values(d.box)) expect(v).toBeCloseTo(0.5, 4);
  });
});

describe('Boxumrechnung', () => {
  const source = { width: 1600, height: 900 };
  const box = { x: 0.25, y: 0.5, w: 0.5, h: 0.25 };
  it('contain: Balken oben und unten', () => {
    expect(contentRect(source, { width: 800, height: 800, fit: 'contain' })).toEqual({ x: 0, y: 175, w: 800, h: 450 });
    expect(placeBox(box, source, { width: 800, height: 800, fit: 'contain' })).toEqual({ x: 200, y: 400, w: 400, h: 112.5 });
  });
  it('contain: Balken links und rechts im Vollbild', () => {
    expect(placeBox(box, { width: 400, height: 400 }, { width: 1920, height: 1080, fit: 'contain' }))
      .toEqual({ x: 690, y: 540, w: 540, h: 270 });
  });
  it('cover: verschiebt, beschneidet und blendet Verdecktes aus', () => {
    const view = { width: 900, height: 900, fit: 'cover' as const };
    expect(placeBox(box, source, view)).toEqual({ x: 50, y: 450, w: 800, h: 225 });
    expect(placeBox({ x: 0.2, y: 0, w: 0.1, h: 1 }, source, view)?.w).toBeCloseTo(130);
    expect(placeBox({ x: 0, y: 0, w: 0.1, h: 1 }, source, view)).toBeNull();
    expect(placeBox({ x: 0, y: 0, w: 0.1, h: 1 }, source, { ...view, position: { x: 0, y: 0.5 } })).toEqual({ x: 0, y: 0, w: 160, h: 900 });
  });
  it('fill verzerrt, ohne Größe gibt es keine Box', () => {
    expect(placeBox(box, source, { width: 100, height: 200, fit: 'fill' })).toEqual({ x: 25, y: 100, w: 50, h: 50 });
    expect(placeBox(box, { width: 0, height: 0 }, { width: 100, height: 100, fit: 'contain' })).toBeNull();
  });
});

describe('Freigabe', () => {
  it('sperrt Quellen ohne ausdrückliche Freigabe und fremde Bitmaps', async () => {
    const img = document.createElement('img');
    await expect(captureFrame({ id: 'a' }, img)).rejects.toMatchObject({ kind: 'not_allowed' });
    await expect(captureFrame({ id: 'a', analysisAllowed: 'true' as never }, img)).rejects.toMatchObject({ kind: 'not_allowed' });
    expect(() => redeem({} as ImageBitmap)).toThrow(expect.objectContaining({ kind: 'not_allowed' }));
  });
});

describe('Selbsttest und Takt', () => {
  it('erkennt Nullen und NaN aus der GPU', () => {
    expect(selftestPassed(new Float32Array(114_240))).toBe(false);
    expect(selftestPassed(new Float32Array(114_240).fill(NaN))).toBe(false);
  });
  it('misst FPS und lässt sie bei Stillstand sinken', () => {
    const m = createFpsMeter();
    expect(m.read(0)).toBe(0);
    for (let t = 0; t <= 1000; t += 250) m.add(t);
    expect(m.read(1000)).toBeCloseTo(4);
    expect(m.read(3000)).toBeCloseTo(0.5);
    expect(m.read(9000)).toBe(0);
  });
  it('passt die Auflösung an', () => {
    expect(nextResolution(640, 640, 900, 250)).toBe(544);
    expect(nextResolution(256, 640, 900, 250)).toBe(256);
    expect(nextResolution(544, 640, 30, 250)).toBe(640);
    expect(nextResolution(544, 640, 200, 250)).toBe(544);
  });
});

describe('Analyseschleife', () => {
  let hidden = false;
  let seen: (visible: boolean) => void = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: (e: { isIntersecting: boolean }[]) => void) { seen = (v) => cb([{ isIntersecting: v }]); }
      observe() {} disconnect() {}
    });
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1280, height: 720, close() {} }));
    vi.stubGlobal('OffscreenCanvas', class { getContext() { return { drawImage() {}, getImageData() {} }; } });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

  function setup(durationMs: number, allowed = true) {
    const video = document.createElement('video');
    document.body.append(video);
    Object.defineProperties(video, { videoWidth: { value: 1280 }, videoHeight: { value: 720 }, readyState: { value: 4 }, currentTime: { get: () => Date.now() } });
    let active = 0, peak = 0;
    const detect = vi.fn(async () => {
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, durationMs));
      active--;
      return [];
    });
    const detector = { backend: 'webgpu', fallbackReason: null, load: async () => {}, detect, dispose() {} } as unknown as Detector;
    const results: AnalysisResult[] = [], errors: string[] = [];
    const loop = createAnalysisLoop({
      detector, source: { id: 'x', analysisAllowed: allowed }, element: video,
      settings: () => ({ fps: 10, confidence: 0.4, resolution: 640 }),
      onResult: (r) => results.push(r), onError: (e) => errors.push(e.kind),
    });
    return { loop, detect, results, errors, peak: () => peak };
  }

  it('überspringt Bilder statt sie zu stauen', async () => {
    const t = setup(400);
    t.loop.start();
    await vi.advanceTimersByTimeAsync(4100);
    expect(t.peak()).toBe(1);
    expect(t.results).toHaveLength(10);
    expect(t.loop.fps()).toBeCloseTo(2.5, 0);
    t.loop.stop();
  });
  it('pausiert unsichtbar und läuft danach weiter', async () => {
    const t = setup(10);
    t.loop.start();
    await vi.advanceTimersByTimeAsync(500);
    seen(false);
    const before = t.detect.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.loop.state).toBe('paused');
    expect(t.detect.mock.calls.length).toBe(before);
    seen(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(t.detect.mock.calls.length).toBeGreaterThan(before);
    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(t.loop.state).toBe('paused');
    t.loop.stop();
  });
  it('hält bei gesperrter Quelle an, ohne zu analysieren', async () => {
    const t = setup(10, false);
    t.loop.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.errors).toEqual(['not_allowed']);
    expect(t.detect).not.toHaveBeenCalled();
    expect(t.loop.state).toBe('stopped');
  });
});
