/**
 * U21: Bildfläche und Leisten (Erkennungsrahmen im Bild, Leiste der Erkennung außerhalb von `[data-cam-view]`), Ton laut `hasAudio`,
 * „Live bei SkylineWebcams ansehen“, Status erreichbarer Standbilder ohne Aufnahmezeit.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useT } from '@/core/i18n';
import { DEFAULTS, useSettings } from '@/core/settings';
import { CameraMedia } from './CameraMedia';
import { reachableWithoutTime, statusInfo } from './CamStatus';
import { liveElsewhere, LiveLink, sourceDisplay } from './Credit';
import { loadGroup, useCatalog, type Camera, type CameraView } from './logic';
import { audioOf } from './YoutubeControls';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  // jsdom kennt keinen IntersectionObserver; CameraMedia lädt nur Sichtbares
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = '';
});

const still: CameraView = {
  id: 'test-still', name: 'Teststandbild', lat: 49, lon: 8, operator: 'Stadt', kind: 'still', embed: 'image', url: 'https://example.org/a.jpg',
  pageUrl: 'https://example.org/', refreshSec: 600, license: 'CC BY 4.0', analysisAllowed: true, sourceId: 'bretten-webcams', status: 'unknown',
};
const youtube: CameraView = {
  ...still, id: 'yt-p13J2atJ81I', kind: 'live', embed: 'youtube', url: undefined, youtubeId: 'p13J2atJ81I', sourceId: 'youtube', analysisAllowed: false,
};

describe('CameraMedia: Bildfläche und Leisten', () => {
  for (const [name, camera] of [['Standbild', still], ['YouTube', youtube]] as const) {
    it(`${name}: Rahmen in der Bildfläche [data-cam-view], Leiste der Erkennung darunter und außerhalb`, () => {
      root = createRoot(host);
      act(() => root!.render(createElement(CameraMedia, {
        camera, size: 'window',
        overlay: createElement('div', { 'data-probe': 'overlay' }),
        strip: createElement('div', { 'data-probe': 'strip' }),
      })));
      const media = host.querySelector('[data-cam-media]')!;
      const view = media.querySelector('[data-cam-view]')!;
      expect(view).not.toBeNull();
      expect(view.querySelector('[data-probe="overlay"]')).not.toBeNull();
      const strip = media.querySelector('[data-probe="strip"]')!;
      expect(strip).not.toBeNull();
      expect(view.contains(strip)).toBe(false);
      expect(media.classList.contains('has-strip')).toBe(true);
      // Die Leiste kommt nach der Bildfläche (bei YouTube auch nach der eigenen Leiste)
      expect(view.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  }

  it('ohne Leiste keine Markierung, die Bildfläche bleibt', () => {
    root = createRoot(host);
    act(() => root!.render(createElement(CameraMedia, { camera: still, size: 'cell', strip: null })));
    expect(host.querySelector('[data-cam-media]')!.classList.contains('has-strip')).toBe(false);
    expect(host.querySelector('[data-cam-view="test-still"]')).not.toBeNull();
  });
});

describe('Ton laut hasAudio', () => {
  it('true → mit Ton, false → ohne Ton, ohne Angabe nur bei YouTube „möglich“', () => {
    expect(audioOf({ embed: 'youtube', hasAudio: true })).toBe('yes');
    expect(audioOf({ embed: 'youtube', hasAudio: false })).toBe('no');
    expect(audioOf({ embed: 'youtube' })).toBe('maybe');
    expect(audioOf({ embed: 'image' })).toBeNull();
    expect(audioOf({ embed: 'image', hasAudio: false })).toBe('no');
  });
});

describe('SkylineWebcams: Live beim Anbieter', () => {
  it('echte Einträge der Grundliste: Standbild mit Knopf „Live bei SkylineWebcams ansehen“ auf die Kameraseite', async () => {
    await loadGroup('base').catch(() => undefined);
    const sky = useCatalog.getState().groups.base.find((c: Camera) => c.sourceId === 'skylinewebcams' && c.kind === 'still' && c.embed === 'image');
    expect(sky?.sourceId).toBe('skylinewebcams');
    const live = liveElsewhere(sky!);
    expect(live?.url).toBe(sky!.pageUrl);
    expect(sourceDisplay(sky!)?.credit).toBe('SkylineWebcams');
    root = createRoot(host);
    act(() => root!.render(createElement(LiveLink, { camera: sky! })));
    const btn = host.querySelector('[data-cam="live-link"]')!;
    expect(btn.textContent).toBe('Live bei SkylineWebcams ansehen');
    expect(btn.getAttribute('data-href')).toBe(sky!.pageUrl);
  });

  it('kein Knopf bei anderen Quellen, bei „Aus dem Web“ und wenn das Livevideo schon in der App läuft', () => {
    expect(liveElsewhere(still)).toBeNull();
    const base = { ...still, sourceId: 'skylinewebcams', pageUrl: 'https://www.skylinewebcams.com/x.html' };
    expect(liveElsewhere(base)).not.toBeNull();
    expect(liveElsewhere({ ...base, kind: 'external', embed: 'none' })).toBeNull();
    expect(liveElsewhere({ ...base, kind: 'live', embed: 'iframe' })).toBeNull();
  });
});

describe('Status erreichbarer Standbilder ohne Aufnahmezeit', () => {
  it('„Standbild, ohne Zeitangabe“ mit dem Grund der Prüfung statt „Nicht geprüft“', () => {
    const cam: CameraView = { ...still, status: 'unknown', check: { state: 'ok', at: Date.now(), reason: { de: 'Bild erreichbar; der Anbieter nennt keine Aufnahmezeit.', en: 'x' } } };
    expect(reachableWithoutTime(cam)).toBe(true);
    let info: ReturnType<typeof statusInfo> | null = null;
    const Probe = () => { info = statusInfo(useT(), cam); return null; };
    root = createRoot(host);
    act(() => root!.render(createElement(Probe)));
    expect(info!.label).toBe('Standbild, ohne Zeitangabe');
    expect(info!.open).toBe(true);
    expect(info!.tip).toContain('der Anbieter nennt keine Aufnahmezeit');
    // Noch nicht geprüft bleibt „Nicht geprüft“
    expect(reachableWithoutTime({ ...cam, check: undefined })).toBe(false);
  });
});
