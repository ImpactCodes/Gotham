/**
 * U22: Zustimmung je Anbieter für eingebettete Player (BlickFix fragt nach BlickFix, nicht nach Windy), Kachel ohne Vorschaubild,
 * Pflichtangabe mit CC-Lizenz als eigenem Link (Effelsberg).
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULTS, getSetting, useSettings } from '@/core/settings';
import { EMBED_PROVIDERS, embedConsentKey } from '@/modules/tv/media';
import PrivacySection from '@/modules/settings/sections/PrivacySection';
import { CameraMedia } from './CameraMedia';
import { Credit, creditParts } from './Credit';
import { loadGroup, useCatalog, type Camera, type CameraView } from './logic';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  useSettings.setState({ values: { ...DEFAULTS, 'privacy.embedConsent': {} }, loaded: true });
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = '';
});

const view = (c: Camera): CameraView => ({ ...c, status: 'unknown' });
let base: Camera[] = [];
const byId = (id: string) => base.find((c) => c.id === id)!;
beforeAll(async () => {
  await loadGroup('base').catch(() => undefined);
  base = useCatalog.getState().groups.base;
});

const render = (camera: CameraView, size: 'tile' | 'cell' | 'window') => {
  root ??= createRoot(host);
  act(() => root!.render(createElement(CameraMedia, { camera, size })));
};
const setConsent = (v: Record<string, boolean>) => act(() => useSettings.setState((s) => ({ values: { ...s.values, 'privacy.embedConsent': v } })));

describe('Zustimmung je Anbieter', () => {
  it('Schlüssel: YouTube teilt sich den Schlüssel mit Live-TV, Player-iframes nach Quelle', () => {
    expect(embedConsentKey('youtube', 'youtube')).toBe('youtube');
    expect(embedConsentKey('windy', 'iframe')).toBe('windy');
    expect(embedConsentKey('blickfix', 'iframe')).toBe('blickfix');
    expect(EMBED_PROVIDERS.blickfix.listed).toBe(true);
  });

  it('BlickFix (echte Grundliste) fragt nach BlickFix mit Host des Players, nicht nach Windy', () => {
    const bf = view(byId('bf-7'));
    expect(bf.sourceId).toBe('blickfix');
    setConsent({ windy: true, youtube: true });
    render(bf, 'window');
    const note = host.querySelector('[role="status"]')!;
    expect(note.textContent).toContain('Zustimmung für BlickFix nötig');
    expect(note.textContent).toContain('BlickFix (tech.blickfix.eu)');
    expect(note.textContent).toContain('Cookies');
    expect(note.textContent).not.toContain('Windy');
  });

  it('Zustimmen speichert nur BlickFix; Windy und YouTube bleiben, wie sie waren', () => {
    setConsent({ windy: true, youtube: false });
    render(view(byId('bf-7')), 'window');
    const agree = [...host.querySelectorAll('button')].find((b) => b.textContent === 'BlickFix zustimmen und abspielen')!;
    act(() => agree.click());
    expect(getSetting('privacy.embedConsent')).toEqual({ windy: true, youtube: false, blickfix: true });
    expect(host.textContent).not.toContain('Zustimmung für BlickFix nötig');
  });

  it('Windy-Player nutzt weiter den Schlüssel „windy“', () => {
    const windy: CameraView = {
      id: 'windy-1', name: 'Windy Test', lat: 1, lon: 1, operator: 'Webcams provided by windy.com', kind: 'live', embed: 'iframe',
      url: 'https://webcams.windy.com/webcams/public/embed/player/1/live', pageUrl: 'https://www.windy.com/webcams/1', refreshSec: 0,
      license: 'x', analysisAllowed: false, sourceId: 'windy', status: 'unknown', urlExpiresAt: Date.now() + 600_000,
    };
    render(windy, 'window');
    expect(host.textContent).toContain('Zustimmung für Windy nötig');
    setConsent({ windy: true });
    expect(host.textContent).not.toContain('Zustimmung für Windy nötig');
  });
});

describe('Kachel ohne Vorschaubild', () => {
  it('BlickFix: Platzhalter mit Anbieter und „Start nach Zustimmung“, kein Bild', () => {
    render(view(byId('bf-7')), 'tile');
    const ph = host.querySelector('[data-cam-ph]')!;
    expect(ph.getAttribute('data-cam-ph')).toBe('consent');
    expect(ph.textContent).toContain('BlickFix');
    expect(ph.textContent).toContain('Livevideo – Start nach Zustimmung');
    expect(ph.getAttribute('aria-label')).toBe('BlickFix: Livevideo, Start nach Zustimmung');
    expect(host.querySelector('img, iframe')).toBeNull();
    setConsent({ blickfix: true });
    expect(host.querySelector('[data-cam-ph]')!.textContent).toContain('Livevideo – zum Abspielen öffnen');
  });
});

describe('Pflichtangabe mit Lizenz', () => {
  it('Effelsberg: Name verweist auf die Webcam-Seite, CC BY-SA 4.0 auf den Lizenztext; kein doppeltes „Quelle“', () => {
    const eff = byId('mpifr-effelsberg');
    const parts = creditParts(eff.display, false, true);
    expect(parts[0]).toEqual({ text: 'Max-Planck-Institut für Radioastronomie', url: eff.display!.creditUrl });
    expect(parts.at(-1)).toEqual({ text: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/', license: true });
    // Ohne Beschriftung bleibt „Quelle:“ als Text davor, in der Kachel (short) entfällt es
    expect(creditParts(eff.display)[0]).toEqual({ text: 'Quelle: ' });
    expect(creditParts(eff.display, true)[0].text).toBe('Max-Planck-Institut für Radioastronomie');
    root = createRoot(host);
    act(() => root!.render(createElement(Credit, { display: eff.display })));
    expect(host.textContent).toBe('QuelleMax-Planck-Institut für Radioastronomie, CC BY-SA 4.0');
    expect(host.querySelector('[data-cam="credit-license"]')).not.toBeNull();
  });

  it('ohne CC-Kennung bleibt die Angabe ein Link (BlickFix, foto-webcam.eu)', () => {
    const bf = byId('bf-7');
    expect(creditParts(bf.display)).toEqual([{ text: 'Webcam: BlickFix', url: bf.display!.creditUrl }]);
  });
});

describe('Einstellungen › Privatsphäre', () => {
  it('BlickFix und Windy stehen mit eigenem Schalter in der Liste; Umschalten ändert nur den eigenen Schlüssel', () => {
    setConsent({ youtube: true });
    root = createRoot(host);
    act(() => root!.render(createElement(PrivacySection)));
    const keys = [...host.querySelectorAll('[data-consent]')].map((r) => r.getAttribute('data-consent'));
    expect(keys).toEqual(expect.arrayContaining(['youtube', 'windy', 'blickfix', 'vesselfinder']));
    expect(keys).not.toContain('skylinewebcams');
    const row = host.querySelector('[data-consent="blickfix"]')!;
    expect(row.textContent).toContain('BlickFix');
    act(() => row.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(getSetting('privacy.embedConsent')).toEqual({ youtube: true, blickfix: true });
  });
});
