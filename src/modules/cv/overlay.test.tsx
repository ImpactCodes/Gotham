/**
 * U21: Rahmen über Playern (Bezugsfläche je Bildherkunft), Spuren, Leiste unter dem Bild (Grundlage, Bildherkunft, Meldungen).
 */
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULTS, useSettings } from '@/core/settings';
import type { Analysis } from './analysis';
import { DetectionBar } from './DetectionBar';
import { CvError, type AnalysisResult, type Detection } from './logic';
import { DetectionOverlay, measureGeometry } from './Overlay';
import { iou, stepTracks, TRACK_OPTIONS, type Track } from './Tracks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const det = (cls: Detection['cls'], x: number, y: number, w = 0.1, h = 0.1, confidence = 0.8): Detection => ({ cls, confidence, box: { x, y, w, h } });

describe('Spuren (Zuordnung von Bild zu Bild)', () => {
  let id = 0;
  const next = () => ++id;
  beforeEach(() => { id = 0; });

  it('ordnet überlappende Rahmen derselben Klasse einander zu und verlängert die Spur', () => {
    let tracks: Track[] = stepTracks([], [det('car', 0.1, 0.1), det('person', 0.6, 0.6)], 1000, null, next);
    expect(tracks).toHaveLength(2);
    tracks = stepTracks(tracks, [det('car', 0.12, 0.1), det('person', 0.61, 0.62)], 1250, 1000, next);
    expect(tracks).toHaveLength(2);
    const car = tracks.find((t) => t.cls === 'car')!;
    expect(car.id).toBe(1);
    expect(car.points).toHaveLength(2);
    expect(car.points[1].x).toBeCloseTo(0.17);
  });

  it('PKW, LKW und Bus gelten als eine Familie, Person und PKW nicht', () => {
    let tracks = stepTracks([], [det('car', 0.1, 0.1)], 0, null, next);
    tracks = stepTracks(tracks, [det('truck', 0.11, 0.1)], 250, 0, next);
    expect(tracks.filter((t) => t.missed === 0)).toEqual([expect.objectContaining({ id: 1, cls: 'truck' })]);
    tracks = stepTracks(tracks, [det('person', 0.11, 0.1)], 500, 250, next);
    expect(tracks.find((t) => t.cls === 'person')!.id).not.toBe(1);
  });

  it('lässt ein fehlendes Objekt kurz stehen, beendet die Spur nach maxMissed Bildern und beginnt nach einer Pause neu', () => {
    let tracks = stepTracks([], [det('car', 0.1, 0.1)], 0, null, next);
    tracks = stepTracks(tracks, [], 250, 0, next);
    expect(tracks).toEqual([expect.objectContaining({ id: 1, missed: 1 })]);
    tracks = stepTracks(tracks, [], 500, 250, next);
    tracks = stepTracks(tracks, [], 750, 500, next);
    expect(tracks).toEqual([]);
    tracks = stepTracks([], [det('car', 0.1, 0.1)], 1000, null, next);
    const later = stepTracks(tracks, [det('car', 0.1, 0.1)], 1000 + TRACK_OPTIONS.maxGapMs + 1, 1000, next);
    expect(later[0].id).not.toBe(tracks[0].id);
    expect(later[0].points).toHaveLength(1);
  });

  it('weit entfernte Rahmen werden nicht verbunden', () => {
    let tracks = stepTracks([], [det('car', 0.1, 0.1)], 0, null, next);
    tracks = stepTracks(tracks, [det('car', 0.7, 0.7)], 250, 0, next);
    expect(tracks.map((t) => t.id).sort()).toEqual([1, 2]);
    expect(iou({ x: 0, y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 0.5, h: 1 })).toBeCloseTo(0.5);
  });
});

/* ── DOM-Hilfen ────────────────────────────────────────────────────────── */
const rect = (x: number, y: number, w: number, h: number) => ({ x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, toJSON() {} }) as DOMRect;
const place = (el: Element, r: DOMRect) => { (el as HTMLElement).getBoundingClientRect = () => r; };

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  host = document.createElement('div');
  document.body.append(host);
  Object.defineProperty(window, 'innerWidth', { value: 1366, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true });
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = '';
});
const render = (el: ReactElement) => { root = createRoot(host); act(() => root!.render(el)); };

/** Bildfläche wie in CameraMedia: [data-cam-view] mit Player und Überlagerung */
function stage(view = rect(100, 50, 640, 360), player = view) {
  const s = document.createElement('div');
  s.setAttribute('data-cam-view', 'yt-x');
  const frame = document.createElement('iframe');
  s.append(frame);
  const overlay = document.createElement('div');
  s.append(overlay);
  host.append(s);
  place(s, view);
  place(frame, player);
  place(overlay, view);
  return { s, frame, overlay };
}

describe('Bezugsfläche der Rahmen', () => {
  it('Fenstererfassung: genau der sichtbare Teil des Players in der Bildfläche, fit fill', () => {
    const { overlay } = stage();
    expect(measureGeometry(overlay, null, 'window')).toEqual({ view: { width: 640, height: 360, fit: 'fill' }, dx: 0, dy: 0 });
  });

  it('Fenstererfassung bei teilweise verdecktem Fensterrand: nur der Teil im Fenster', () => {
    const { overlay } = stage(rect(1000, 50, 640, 360));
    const geo = measureGeometry(overlay, null, 'window')!;
    expect(geo.view).toEqual({ width: 366, height: 360, fit: 'fill' });
    expect(geo.dx).toBe(0);
  });

  it('YouTube-Vorschaubild: Video 16:9 eingepasst, Vorschaubild darauf wie cover (4:3-Balken fallen weg)', () => {
    // Wand-Platz 2:1 → der Player zeigt das 16:9-Video mit Rändern links und rechts
    const { overlay } = stage(rect(0, 0, 800, 400));
    const geo = measureGeometry(overlay, null, 'live-thumbnail')!;
    expect(geo.view.fit).toBe('cover');
    expect(geo.view.width).toBeCloseTo(711.1, 0);
    expect(geo.view.height).toBe(400);
    expect(geo.dx).toBeCloseTo(44.4, 0);
  });
});

/* ── Überlagerung und Leiste ───────────────────────────────────────────── */
const result = (via: AnalysisResult['via'], detections: Detection[] = [det('car', 0.25, 0.5, 0.25, 0.25)]): AnalysisResult => ({
  detections, source: { width: 1280, height: 720 }, backend: 'webgpu', resolution: 640, durationMs: 40, via,
});
const analysis = (p: Partial<Analysis> = {}): Analysis => ({
  on: true, state: 'running', result: null, resultAt: null, error: null, fps: 4, backend: 'webgpu', fallbackReason: null, loading: false, still: false, retry: () => undefined, ...p,
});

describe('DetectionOverlay über Playern', () => {
  it('zeichnet Rahmen über dem Player (ohne Bildelement) relativ zur Bildfläche, ohne HUD und Zähler im Bild', () => {
    const s = document.createElement('div');
    s.setAttribute('data-cam-view', 'yt-x');
    const frame = document.createElement('iframe');
    s.append(frame);
    host.append(s);
    place(s, rect(100, 50, 640, 360));
    place(frame, rect(100, 50, 640, 360));
    root = createRoot(s.appendChild(document.createElement('div')));
    const r = result('window');
    act(() => root!.render(createElement(DetectionOverlay, { element: null, analysis: analysis({ result: r, resultAt: Date.now() }) })));
    const overlay = s.querySelector<HTMLElement>('.cv-overlay')!;
    expect(overlay.dataset.cvVia).toBe('window');
    // Ohne echtes Layout liegt die Überlagerung bei 0/0; gemessen wird sie im nächsten Bild – hier direkt setzen und neu messen
    place(overlay, rect(100, 50, 640, 360));
    act(() => root!.render(createElement(DetectionOverlay, { element: null, analysis: analysis({ result: { ...r }, resultAt: Date.now() + 1 }) })));
    const box = s.querySelector<HTMLElement>('.cv-box')!;
    expect(box).not.toBeNull();
    expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual(['160px', '180px', '160px', '90px']);
    expect(box.querySelector('.cv-tag')!.textContent).toMatch(/^PKW · 80\s%$/);
    expect(s.querySelector('[data-cv="hud"], [data-cv="stats"]')).toBeNull();
  });

  it('Rahmen vom Vorschaubild sind als älteres Bild gekennzeichnet', () => {
    const s = document.createElement('div');
    s.setAttribute('data-cam-view', 'yt-x');
    s.append(document.createElement('iframe'));
    host.append(s);
    root = createRoot(s.appendChild(document.createElement('div')));
    act(() => root!.render(createElement(DetectionOverlay, { element: null, analysis: analysis({ result: result('live-thumbnail'), resultAt: Date.now() }) })));
    expect(s.querySelector('.cv-overlay')!.classList.contains('is-late')).toBe(true);
  });
});

describe('DetectionBar (Leiste unter dem Bild)', () => {
  it('nennt Grundlage und Bildherkunft: Lizenz, Standbild über GOTHAM, Zähler', () => {
    render(createElement(DetectionBar, { analysis: analysis({ result: result('core'), resultAt: Date.now() }), basis: 'license', frame: 'element', element: null, license: 'CC BY 4.0' }));
    const bar = host.querySelector('[data-cv="strip"]')!;
    expect(bar.querySelector('[data-cv="basis"]')!.textContent).toContain('Lizenz erlaubt Analyse');
    expect(bar.querySelector('[data-cv="frame"] .cv-chip-long')!.textContent).toBe('Standbild über GOTHAM');
    expect(bar.querySelector('[data-cv="frame"] .cv-chip-short')!.textContent).toBe('Standbild');
    expect(bar.querySelector('[data-cv="stats"]')!.textContent).toContain('Objekte 1');
  });

  it('eigene Erlaubnis ist ein Knopf zu den Einstellungen, Fensterpixel heißen „Live“, das Vorschaubild trägt seine Zeit', () => {
    render(createElement(DetectionBar, { analysis: analysis({ result: result('window'), resultAt: Date.now() }), basis: 'grant', frame: 'window', element: null }));
    const basis = host.querySelector('[data-cv="basis"]')!;
    expect(basis.tagName).toBe('BUTTON');
    expect(basis.textContent).toContain('Eigene Erlaubnis (Einstellungen)');
    expect(host.querySelector('[data-cv="frame"] .cv-chip-long')!.textContent).toBe('Live');
    act(() => root!.render(createElement(DetectionBar, { analysis: analysis({ result: result('live-thumbnail'), resultAt: Date.UTC(2026, 11, 19, 16, 42) }), basis: 'grant', frame: 'live-thumbnail', element: null })));
    expect(host.querySelector('[data-cv="frame"] .cv-chip-long')!.textContent).toMatch(/^YouTube-Vorschaubild \d\d:\d\d$/);
    expect(host.querySelector('.cv-chip-frame')!.classList.contains('is-late')).toBe(true);
  });

  it('Browser ohne Fenstererfassung: klare Meldung „Nur im Desktop-Programm“ statt Fehler mit „Erneut“', () => {
    const error = new CvError('no_frame', 'browser', 'Live-Erkennung auf eingebetteten Playern gibt es nur im Desktop-Programm: …');
    render(createElement(DetectionBar, { analysis: analysis({ error }), basis: 'grant', frame: 'window', element: null }));
    const part = host.querySelector('[data-cv="error"]')!;
    expect(part.classList.contains('is-desktop')).toBe(true);
    expect(part.textContent).toContain('Nur im Desktop-Programm');
    expect(part.querySelector('button')).toBeNull();
  });

  it('ohne laufende Analyse keine Leiste', () => {
    render(createElement(DetectionBar, { analysis: analysis({ on: false }), basis: 'license', element: null }));
    expect(host.querySelector('[data-cv="strip"]')).toBeNull();
  });
});
