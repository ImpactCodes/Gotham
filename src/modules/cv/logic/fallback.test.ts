/**
 * FIX6: Bilder freigegebener Quellen, deren Daten der Browser sperrt (keine CORS-Freigabe), und Player ohne auslesbares Bild.
 * Der Kern ist nachgebildet; geprüft wird, was über ihn geholt wird, wie oft, und was die Meldungen sagen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetRequest } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { netResponse, resetCore, rpcMock, sourceDef, type RpcHandlers } from '@/core/testing';
import { sourceBasis } from './capture';
import type { Detector } from './detector';
import { createAnalysisLoop, type AnalysisResult } from './loop';
import { provideFrameOrigins, type FrameOrigin } from './origin';
import { clearShot, jpegSize } from './region';
import { clearStillCache, holdMs, withoutStamp } from './still';

const env = vi.hoisted(() => ({ tauri: false, handlers: {} as Record<string, unknown>, invoke: vi.fn() }));
vi.mock('@/core/rpc', async (original) => {
  const real = await original<typeof import('@/core/rpc')>();
  return { ...real, get IN_TAURI() { return env.tauri; }, rpc: (cmd: never, args: unknown) => rpcMock(env.handlers as RpcHandlers)(cmd, args) };
});
vi.mock('@tauri-apps/api/core', async (original) => ({ ...(await original<typeof import('@tauri-apps/api/core')>()), invoke: env.invoke }));

const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70];
const jpeg64 = (extra = 0) => btoa(String.fromCharCode(...JPEG, extra));
/** Kopf eines JPEG mit SOF0 und der Größe der Erfassung des ganzen Fensters */
const windowJpeg = (w = 1024, h = 768) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0,
  0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]).buffer;
const crops: number[][] = [];
const BRETTEN = 'https://www.bretten.de/sites/default/files/Webcm_Mark/image.jpg';
const seen: NetRequest[] = [];
const net = (fn: (r: NetRequest) => unknown) => { env.handlers = { 'net.fetch': (r: NetRequest) => { seen.push(r); return fn(r); } }; };
const fetched = () => seen.map((r) => r.url);
const origins = new Map<string, FrameOrigin>();
const grants = (list: string[]) => useSettings.setState((s) => ({ values: { ...s.values, 'cv.analysisGrants': list } }));

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 19, 15, 0) });
  resetCore(['bretten-webcams', 'youtube', 'windy', 'tfl-jamcams'].map((id) => sourceDef(id)));
  env.tauri = false;
  env.invoke.mockReset();
  seen.length = 0;
  origins.clear();
  clearStillCache();
  clearShot();
  crops.length = 0;
  grants(DEFAULTS['cv.analysisGrants']);
  provideFrameOrigins((id) => origins.get(id));
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.stubGlobal('IntersectionObserver', class { constructor(cb: (e: { isIntersecting: boolean }[]) => void) { queueMicrotask(() => cb([{ isIntersecting: true }])); } observe() {} disconnect() {} });
  // Bilder aus Elementen mit `data-tainted` sperrt der Browser beim Auslesen, Bilder aus Blobs nie
  // jsdom kennt kein ImageBitmap; Ausschnitte der Fenstererfassung kommen als ImageBitmap zurück
  class FakeBitmap { constructor(public width: number, public height: number, public tainted: boolean) {} close() {} }
  vi.stubGlobal('ImageBitmap', FakeBitmap);
  vi.stubGlobal('createImageBitmap', async (from: unknown, ...crop: number[]) => {
    if (crop.length >= 4) crops.push(crop.slice(0, 4));
    return new FakeBitmap(crop[2] ?? 1280, crop[3] ?? 720, from instanceof HTMLElement && !!from.dataset.tainted);
  });
  vi.stubGlobal('OffscreenCanvas', class {
    last: { tainted?: boolean } | null = null;
    getContext() {
      return {
        drawImage: (b: { tainted?: boolean }) => { this.last = b; },
        getImageData: () => { if (this.last?.tainted) throw Object.assign(new Error('tainted'), { name: 'SecurityError' }); },
      };
    }
  });
});
afterEach(() => {
  provideFrameOrigins(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

function shownImage(src: string, tainted = true) {
  const img = document.createElement('img');
  img.src = src;
  if (tainted) img.dataset.tainted = '1';
  Object.defineProperties(img, { complete: { value: true }, naturalWidth: { value: 1280 }, naturalHeight: { value: 720 } });
  document.body.append(img);
  return img;
}

function run(element: HTMLImageElement | HTMLVideoElement | null, id: string, analysisAllowed: boolean, fps = 4) {
  const detect = vi.fn(async () => []);
  const detector = { backend: 'webgpu', fallbackReason: null, load: async () => {}, detect, dispose() {} } as unknown as Detector;
  const results: AnalysisResult[] = [], errors: { kind: string; message: string }[] = [];
  const loop = createAnalysisLoop({
    detector, source: { id, analysisAllowed }, element,
    settings: () => ({ fps, confidence: 0.4, resolution: 640 }),
    onResult: (r) => results.push(r), onError: (e) => errors.push({ kind: e.kind, message: e.message }),
  });
  loop.start();
  return { loop, detect, results, errors };
}

describe('Standbild ohne CORS-Freigabe (Bretten Marktplatz)', () => {
  beforeEach(() => {
    origins.set('bretten', { sourceId: 'bretten-webcams', analysisAllowed: true, refreshSec: 60, urls: [BRETTEN] });
    net(() => netResponse(jpeg64(), { headers: { 'last-modified': 'Sat, 19 Dec 2026 15:00:00 GMT' } }));
  });

  it('holt dasselbe Bild über den Kern, ohne den Zusatz der Anzeige, und analysiert es', async () => {
    const img = shownImage(`${BRETTEN}?_=1797692400-1`);
    const t = run(img, 'bretten', true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.errors).toEqual([]);
    expect(t.results).toHaveLength(1);
    expect(t.results[0]).toMatchObject({ via: 'core', source: { width: 1280, height: 720 } });
    expect(fetched()).toEqual([BRETTEN]);
    expect(seen[0]).toMatchObject({ sourceId: 'bretten-webcams', cacheTtlSec: 0, staleIfError: false });
    t.loop.stop();
  });

  it('holt ein Standbild höchstens einmal je Aktualisierung der Anzeige und nicht öfter als der halbe Takt der Quelle', async () => {
    const img = shownImage(BRETTEN);
    const t = run(img, 'bretten', true);
    await vi.advanceTimersByTimeAsync(1000);
    // Zweite Fläche lädt dasselbe Bild mit anderem Zusatz kurz danach: kein zweiter Abruf
    img.src = `${BRETTEN}?_=1797692410-1`;
    img.dispatchEvent(new Event('load'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.results).toHaveLength(2);
    expect(fetched()).toHaveLength(1);
    // Ohne neues Bild der Anzeige wird nichts geholt
    await vi.advanceTimersByTimeAsync(holdMs(60) + 5_000);
    expect(fetched()).toHaveLength(1);
    // Die Anzeige erneuert nach dem Takt der Quelle: jetzt ein neuer Abruf
    img.src = `${BRETTEN}?_=1797692460-2`;
    img.dispatchEvent(new Event('load'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetched()).toEqual([BRETTEN, BRETTEN]);
    expect(t.results).toHaveLength(3);
    t.loop.stop();
  });

  it('lädt nur Adressen, die die Quelle selbst nennt', async () => {
    const t = run(shownImage('https://www.bretten.de/sites/default/files/anderes.jpg'), 'bretten', true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetched()).toEqual([]);
    expect(t.errors).toMatchObject([{ kind: 'cors' }]);
    expect(t.errors[0].message).toMatch(/keinen anderen zulässigen Weg/);
  });

  it('ruft ohne Freigabe nichts über den Kern ab', async () => {
    origins.set('fw', { sourceId: 'foto-webcam', analysisAllowed: false, refreshSec: 600, urls: [BRETTEN] });
    grants([]);
    const t = run(shownImage(BRETTEN), 'fw', false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.errors.map((e) => e.kind)).toEqual(['not_allowed']);
    expect(fetched()).toEqual([]);
    expect(t.detect).not.toHaveBeenCalled();
  });

  it.each([
    ['HTTP 403', new CoreError({ code: 'http_status', message: 'HTTP 403', detail: { status: 403, body: '', headers: {} } }), /verweigert den Abruf \(HTTP 403\).*umgeht die App nicht/],
    ['HTTP 401', new CoreError({ code: 'http_status', message: 'HTTP 401', detail: { status: 401, body: '', headers: {} } }), /HTTP 401/],
    ['Bot-Prüfung', new CoreError({ code: 'blocked', message: 'challenge', detail: { status: 200 } }), /Prüf- oder Sperrseite.*umgeht die App nicht/],
    ['nicht freigegebener Host', new CoreError({ code: 'forbidden_host', message: 'host not allowed' }), /nicht freigegeben/],
    ['HTML statt Bild', null, /kein Bild/],
  ])('meldet ehrlich, warum der Weg über den Kern scheitert: %s', async (_, error, text) => {
    net(() => { if (error) throw error; return netResponse(btoa('<!doctype html><title>Hallo</title>')); });
    const t = run(shownImage(BRETTEN), 'bretten', true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0].kind).toBe('fetch');
    expect(t.errors[0].message).toMatch(/^Das Bild ließ sich für die Analyse nicht über die App laden/);
    expect(t.errors[0].message).toMatch(text);
    expect(t.detect).not.toHaveBeenCalled();
  });

  it('nutzt Bilder mit CORS-Freigabe direkt', async () => {
    const t = run(shownImage(BRETTEN, false), 'bretten', true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.results[0].via).toBe('element');
    expect(fetched()).toEqual([]);
    t.loop.stop();
  });

  it('entfernt nur den eigenen Zusatz der Anzeige', () => {
    expect(withoutStamp(`${BRETTEN}?_=1797692400-3`)).toBe(BRETTEN);
    expect(withoutStamp('https://example.org/a.jpg?_=abc&x=1')).toBe('https://example.org/a.jpg?_=abc&x=1');
    expect(holdMs(60)).toBe(30_000);
    expect(holdMs(600)).toBe(300_000);
    expect(holdMs(0)).toBe(30_000);
  });
});

describe('Eigene Erlaubnis des Nutzers (cv.analysisGrants)', () => {
  it('gibt Quellen frei, deren Anbieter der Nutzer selbst gefragt hat, und nur diese', () => {
    origins.set('windy-1', { sourceId: 'windy', analysisAllowed: false, refreshSec: 600, urls: [] });
    origins.set('tfl-1', { sourceId: 'tfl-jamcams', analysisAllowed: true, refreshSec: 300, urls: [] });
    origins.set('x-1', { sourceId: 'caltrans-cctv', analysisAllowed: false, refreshSec: 300, urls: [] });
    expect(sourceBasis({ id: 'windy-1', analysisAllowed: false })).toBe('grant');
    expect(sourceBasis({ id: 'tfl-1', analysisAllowed: true })).toBe('license');
    expect(sourceBasis({ id: 'x-1', analysisAllowed: false })).toBe('none');
    expect(sourceBasis({ id: 'unbekannt' })).toBe('none');
    grants([]);
    expect(sourceBasis({ id: 'windy-1', analysisAllowed: false })).toBe('none');
    grants(['windy', 42 as never]);
    expect(sourceBasis({ id: 'windy-1', analysisAllowed: false })).toBe('grant');
  });

  it('analysiert eine Kamera mit eigener Erlaubnis, deren Anbieter keine CORS-Freigabe sendet (foto-webcam)', async () => {
    const url = 'https://www.foto-webcam.eu/webcam/zugspitze/current/720.jpg';
    origins.set('fw-zugspitze', { sourceId: 'foto-webcam', analysisAllowed: false, refreshSec: 600, urls: [url] });
    resetCore(['foto-webcam'].map((id) => sourceDef(id)));
    net(() => netResponse(jpeg64()));
    const t = run(shownImage(url), 'fw-zugspitze', false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.errors).toEqual([]);
    expect(t.results.map((r) => r.via)).toEqual(['core']);
    expect(fetched()).toEqual([url]);
    t.loop.stop();
  });
});

describe('Player ohne auslesbares Bild', () => {
  const YT = ['https://i.ytimg.com/vi/abcdefghijk/maxresdefault_live.jpg', 'https://i.ytimg.com/vi/abcdefghijk/hqdefault_live.jpg'];
  function player(id: string, withRemote = true) {
    const surface = document.createElement('div');
    const frame = document.createElement('iframe');
    frame.getBoundingClientRect = () => ({ left: 100, top: 50, right: 740, bottom: 410, width: 640, height: 360, x: 100, y: 50, toJSON() {} }) as DOMRect;
    surface.getBoundingClientRect = () => ({ left: 90, top: 40, right: 750, bottom: 440, width: 660, height: 400, x: 90, y: 40, toJSON() {} }) as DOMRect;
    surface.append(frame);
    document.body.append(surface);
    origins.set(id, {
      sourceId: 'youtube', analysisAllowed: false, refreshSec: 0, urls: [], view: () => surface,
      remote: withRemote ? { kind: 'live-thumbnail', urls: YT, refreshSec: 60 } : undefined,
    });
    return { surface, frame };
  }

  it('analysiert im Desktop-Programm live die eigenen Fensterpixel des Players, ohne etwas am Player vorbei zu laden', async () => {
    env.tauri = true;
    env.invoke.mockImplementation(async () => windowJpeg());
    player('yt-1');
    net(() => { throw new Error('darf nicht abrufen'); });
    const t = run(null, 'yt-1', false, 10);
    await vi.advanceTimersByTimeAsync(2050);
    expect(t.errors).toEqual([]);
    expect(t.results.length).toBeGreaterThanOrEqual(15);
    expect(new Set(t.results.map((r) => r.via))).toEqual(new Set(['window']));
    // Erfasst wird das ganze eigene Fenster ohne Ausschnitt (kein Umbau der Seite), ausgeschnitten wird hier
    expect(env.invoke).toHaveBeenCalledWith('capture_view', { quality: 85 });
    expect(crops.at(-1)).toEqual([100, 50, 640, 360]);
    expect(t.results.at(-1)!.source).toEqual({ width: 640, height: 360 });
    expect(fetched()).toEqual([]);
    t.loop.stop();
    const calls = env.invoke.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(env.invoke.mock.calls.length).toBe(calls); // nach dem Stoppen keine Erfassung mehr
  });

  it('schneidet nur die Bildfläche aus (ohne Bedienleiste), teilt eine Erfassung zwischen Analysen und folgt einem neu angelegten Player', async () => {
    env.tauri = true;
    env.invoke.mockImplementation(async () => windowJpeg());
    const rect = (left: number, top: number, width: number, height: number) => () => ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON() {} }) as DOMRect;
    const stage = (id: string, left: number) => {
      const view = document.createElement('div');
      view.getBoundingClientRect = rect(left, 50, 320, 180);
      const frame = document.createElement('iframe');
      frame.getBoundingClientRect = rect(left, 50, 320, 204); // Player ragt unter die Leiste
      view.append(frame);
      document.body.append(view);
      return view;
    };
    let a = stage('a', 0);
    const b = stage('b', 400);
    origins.set('yt-a', { sourceId: 'youtube', analysisAllowed: false, refreshSec: 0, urls: [], view: () => a });
    origins.set('yt-b', { sourceId: 'youtube', analysisAllowed: false, refreshSec: 0, urls: [], view: () => b });
    const ta = run(null, 'yt-a', false, 10), tb = run(null, 'yt-b', false, 10);
    await vi.advanceTimersByTimeAsync(1050);
    expect(ta.errors).toEqual([]);
    expect(crops).toContainEqual([0, 50, 320, 180]);
    expect(crops).toContainEqual([400, 50, 320, 180]);
    expect(env.invoke.mock.calls.length).toBeLessThan(ta.results.length + tb.results.length);
    // Die Oberfläche legt die Bildfläche neu an: die Analyse läuft mit der neuen weiter
    a.remove();
    a = stage('a', 10);
    const before = ta.results.length;
    await vi.advanceTimersByTimeAsync(2100);
    expect(ta.results.length).toBeGreaterThan(before + 5);
    expect(crops.at(-1)?.[0] === 10 || crops.at(-2)?.[0] === 10).toBe(true);
    ta.loop.stop(); tb.loop.stop();
  });

  it('analysiert keine fremden Pixel, solange ein anderes Fenster der App über dem Player liegt', async () => {
    env.tauri = true;
    env.invoke.mockImplementation(async () => windowJpeg());
    const { surface } = player('yt-6');
    const cover = document.createElement('div');
    document.body.append(cover);
    let covered = true;
    document.elementFromPoint = () => (covered ? cover : surface);
    const t = run(null, 'yt-6', false, 10);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.errors).toEqual([]);
    expect(t.results).toEqual([]);
    expect(env.invoke).not.toHaveBeenCalled();
    covered = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.results.length).toBeGreaterThan(5);
    t.loop.stop();
    delete (document as { elementFromPoint?: unknown }).elementFromPoint;
  });

  it('liest die Größe der Erfassung aus dem JPEG-Kopf', () => {
    expect(jpegSize(new Uint8Array(windowJpeg(1920, 1009)))).toEqual({ width: 1920, height: 1009 });
    expect(jpegSize(new Uint8Array([0xff, 0xd8, 0x00]))).toBeNull();
  });

  it('erfasst nichts ohne Freigabe', async () => {
    env.tauri = true;
    player('yt-2');
    grants([]);
    const t = run(null, 'yt-2', false, 10);
    await vi.advanceTimersByTimeAsync(500);
    expect(t.errors.map((e) => e.kind)).toEqual(['not_allowed']);
    expect(env.invoke).not.toHaveBeenCalled();
  });

  it('wartet, solange der Player nicht angezeigt wird (etwa ohne Zustimmung)', async () => {
    env.tauri = true;
    const { frame } = player('yt-3');
    frame.remove();
    net(() => netResponse(jpeg64()));
    const t = run(null, 'yt-3', false, 10);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.errors).toEqual([]);
    expect(t.results).toEqual([]);
    expect(env.invoke).not.toHaveBeenCalled();
    expect(fetched()).toEqual([]);
    t.loop.stop();
  });

  it('nimmt ohne Fenstererfassung das offizielle Live-Vorschaubild, höchstens so oft, wie es sich ändert', async () => {
    player('yt-4');
    let etag = '"A"';
    net((r) => {
      if (r.url === YT[0]) throw new CoreError({ code: 'http_status', message: 'HTTP 404', detail: { status: 404, body: '', headers: {} } });
      return netResponse(jpeg64(etag === '"A"' ? 1 : 2), { headers: { etag, 'cache-control': 'public, max-age=30' } });
    });
    const t = run(null, 'yt-4', false, 10);
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.errors).toEqual([]);
    expect(t.results.map((r) => r.via)).toEqual(['live-thumbnail']);
    expect(fetched()).toEqual(YT);
    // Nach dem Takt: neu geholt (das große Bild gibt es nicht, also gleich das kleinere), unverändert → nicht erneut analysiert
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetched()).toEqual([...YT, YT[1]]);
    expect(t.results).toHaveLength(1);
    etag = '"B"';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.results).toHaveLength(2);
    expect(fetched()).toHaveLength(4);
    t.loop.stop();
  });

  it('weicht auf das Vorschaubild aus, wenn das Fenster nicht erfassbar ist', async () => {
    env.tauri = true;
    env.invoke.mockRejectedValue({ code: 'unsupported', message: 'WebView2 cannot capture' });
    player('yt-5');
    net(() => netResponse(jpeg64(), { headers: { etag: '"A"' } }));
    const t = run(null, 'yt-5', false, 10);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.errors).toEqual([]);
    expect(t.results.map((r) => r.via)).toEqual(['live-thumbnail']);
    t.loop.stop();
  });

  it('sagt im Browser ehrlich, dass es Live-Erkennung auf Playern nur im Desktop-Programm gibt', async () => {
    player('windy-live', false);
    origins.set('windy-live', { ...origins.get('windy-live')!, sourceId: 'windy' });
    const t = run(null, 'windy-live', false, 10);
    await vi.advanceTimersByTimeAsync(500);
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0]).toMatchObject({ kind: 'no_frame' });
    expect(t.errors[0].message).toMatch(/nur im Desktop-Programm/);
  });

  it('nennt bei einem Video ohne CORS-Freigabe im Browser den genauen Grund', async () => {
    const video = document.createElement('video');
    video.dataset.tainted = '1';
    Object.defineProperties(video, { videoWidth: { value: 1280 }, videoHeight: { value: 720 }, readyState: { value: 4 }, currentTime: { get: () => Date.now() } });
    document.body.append(video);
    origins.set('own-hls', { sourceId: 'webcams-own', analysisAllowed: true, refreshSec: 0, urls: [] });
    const t = run(video, 'own-hls', true, 10);
    await vi.advanceTimersByTimeAsync(500);
    expect(t.errors).toHaveLength(1);
    expect(t.errors[0].kind).toBe('cors');
    expect(t.errors[0].message).toMatch(/Dieses Video lässt sich hier nicht analysieren.*nur im Desktop-Programm/);
  });

  it('analysiert ein Video ohne CORS-Freigabe im Desktop-Programm über die Fensterpixel', async () => {
    env.tauri = true;
    env.invoke.mockImplementation(async () => windowJpeg());
    const video = document.createElement('video');
    video.dataset.tainted = '1';
    Object.defineProperties(video, { videoWidth: { value: 1280 }, videoHeight: { value: 720 }, readyState: { value: 4 }, currentTime: { get: () => Date.now() } });
    video.getBoundingClientRect = () => ({ left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360, x: 0, y: 0, toJSON() {} }) as DOMRect;
    document.body.append(video);
    origins.set('own-hls', { sourceId: 'webcams-own', analysisAllowed: true, refreshSec: 0, urls: [] });
    const t = run(video, 'own-hls', true, 10);
    await vi.advanceTimersByTimeAsync(1050);
    expect(t.errors).toEqual([]);
    expect(t.results.length).toBeGreaterThanOrEqual(8);
    expect(new Set(t.results.map((r) => r.via))).toEqual(new Set(['window']));
    t.loop.stop();
  });
});
