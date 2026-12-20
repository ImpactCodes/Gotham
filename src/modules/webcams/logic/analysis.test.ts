/** FIX6: Freigabe der Objekterkennung je Kamera (Lizenz oder eigene Erlaubnis) und Bildherkunft für die Erkennung. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULTS, useSettings } from '@/core/settings';
import { sourceBasis } from '@/modules/cv/logic/capture';
import { frameOrigin } from '@/modules/cv/logic/origin';
import { analysisPermission, frameOriginOf, mayAnalyse, youtubeLiveThumbnails } from './analysis';
import { CATALOG_GROUPS, useCatalog, type CatalogGroup } from './catalog';
import list from './cameras.json';
import type { Camera } from './types';

const all = list as Camera[];
const byId = (id: string) => all.find((c) => c.id === id)!;
const set = (values: Partial<typeof DEFAULTS>) => useSettings.setState((s) => ({ values: { ...s.values, ...values } }));
const base = { lat: 1, lon: 2, operator: 'Windy', pageUrl: 'https://www.windy.com/webcams/1', license: 'Windy Webcams API Terms; keine Objekterkennung', analysisAllowed: false, sourceId: 'windy' };
const windyStill: Camera = { ...base, id: 'windy-1', name: 'Windy Bild', kind: 'still', embed: 'image', url: 'https://imgproxy.windy.com/_/preview/plain/current/1/original.jpg?v=2', stillUrl: 'https://imgproxy.windy.com/_/preview/plain/current/1/original.jpg?v=2', refreshSec: 600, urlExpiresAt: 1 };
const windyLive: Camera = { ...base, id: 'windy-2', name: 'Windy Live', kind: 'live', embed: 'iframe', url: 'https://webcams.windy.com/webcams/public/embed/player/2/live', stillUrl: 'https://imgproxy.windy.com/_/preview/plain/current/2/original.jpg?v=2', refreshSec: 0 };

beforeEach(() => set({ 'cv.analysisGrants': DEFAULTS['cv.analysisGrants'], 'cv.enabled': true }));
afterEach(() => set({ 'cv.analysisGrants': DEFAULTS['cv.analysisGrants'], 'cv.enabled': true }));

describe('Freigabe der Objekterkennung', () => {
  it('nennt die Lizenz als Grundlage, wo der Anbieter Analyse erlaubt', () => {
    expect(analysisPermission(byId('bretten-marktplatz'))).toEqual({ allowed: true, basis: 'license', frame: 'element' });
    expect(analysisPermission(byId('tfl-00001.06620'))).toEqual({ allowed: true, basis: 'license', frame: 'element' });
    expect(byId('bretten-marktplatz').license).toMatch(/CC BY 4.0/);
  });

  it('gibt Windy, foto-webcam.eu und YouTube nur über die eigene Erlaubnis des Nutzers frei; die Lizenzangaben bleiben', () => {
    const fw = all.find((c) => c.sourceId === 'foto-webcam')!;
    const yt = byId('yt-p13J2atJ81I');
    expect(analysisPermission(fw)).toEqual({ allowed: true, basis: 'grant', frame: 'element' });
    expect(analysisPermission(windyStill)).toEqual({ allowed: true, basis: 'grant', frame: 'element' });
    expect(analysisPermission(yt, { windowCapture: true })).toEqual({ allowed: true, basis: 'grant', frame: 'window' });
    expect(analysisPermission(yt, { windowCapture: false })).toEqual({ allowed: true, basis: 'grant', frame: 'live-thumbnail' });
    expect(analysisPermission(windyLive, { windowCapture: true })).toEqual({ allowed: true, basis: 'grant', frame: 'window' });
    expect(analysisPermission(windyLive, { windowCapture: false })).toEqual({ allowed: false, basis: 'grant', frame: 'none' });
    // Lizenzangaben bleiben die echten Bedingungen der Anbieter
    expect([fw, yt, windyStill].map((c) => [c.analysisAllowed, c.license])).toEqual([
      [false, expect.stringMatching(/^foto-webcam\.eu: Live-Einbindung erlaubt/)], [false, expect.stringMatching(/^YouTube embed \(ToS\)/)], [false, 'Windy Webcams API Terms; keine Objekterkennung'],
    ]);

    set({ 'cv.analysisGrants': [] });
    for (const c of [fw, yt, windyStill, windyLive]) expect(analysisPermission(c, { windowCapture: true })).toEqual({ allowed: false, basis: 'none', frame: 'none' });
    expect(all.filter((c) => !c.analysisAllowed).some(mayAnalyse)).toBe(false);

    set({ 'cv.analysisGrants': ['youtube'] });
    expect(analysisPermission(yt).basis).toBe('grant');
    expect(analysisPermission(fw).allowed).toBe(false);
  });

  it('lässt Kameras ohne Bild und reine Verweise gesperrt und folgt dem Hauptschalter', () => {
    const link = all.find((c) => c.kind === 'external')!;
    expect(analysisPermission({ ...link, analysisAllowed: true }).allowed).toBe(false);
    expect(mayAnalyse(byId('bretten-marktplatz'))).toBe(true);
    set({ 'cv.enabled': false });
    expect(mayAnalyse(byId('bretten-marktplatz'))).toBe(false);
  });
});

describe('Bildherkunft für die Erkennung', () => {
  it('nennt für YouTube das offizielle Live-Vorschaubild als Rückfall und den Player als Fläche', () => {
    const o = frameOriginOf(byId('yt-p13J2atJ81I'));
    expect(o.remote).toEqual({ kind: 'live-thumbnail', urls: youtubeLiveThumbnails('p13J2atJ81I'), refreshSec: 60 });
    expect(o.remote!.urls).toEqual(['https://i.ytimg.com/vi/p13J2atJ81I/maxresdefault_live.jpg', 'https://i.ytimg.com/vi/p13J2atJ81I/hqdefault_live.jpg']);
    expect(o.urls).toEqual([]);
    expect(o.view).toBeTypeOf('function');
  });

  it('nennt für Standbilder nur deren eigene Adressen und die Ablaufzeit signierter Adressen', () => {
    expect(frameOriginOf(byId('bretten-marktplatz'))).toMatchObject({ sourceId: 'bretten-webcams', refreshSec: 60, urls: ['https://www.bretten.de/sites/default/files/Webcm_Mark/image.jpg'], remote: undefined });
    expect(frameOriginOf(windyStill)).toMatchObject({ urls: [windyStill.url], urlExpiresAt: 1, remote: undefined });
    expect(frameOriginOf(windyLive)).toMatchObject({ urls: [windyLive.stillUrl], remote: undefined });
  });

  it('findet die angezeigte Bildfläche mit laufendem Player', () => {
    document.body.innerHTML = '<div data-cam-media="yt-p13J2atJ81I"></div><div data-cam-media="yt-p13J2atJ81I" id="b"><iframe></iframe></div><div data-cam-media="andere"><iframe></iframe></div>';
    expect(frameOriginOf(byId('yt-p13J2atJ81I')).view!()?.id).toBe('b');
    // Mit eigener Bedienleiste (U20): nur die reine Bildfläche
    document.body.innerHTML = '<div data-cam-media="yt-p13J2atJ81I"><div data-cam-view="yt-p13J2atJ81I" id="v"><iframe></iframe></div><div class="bar"></div></div>';
    expect(frameOriginOf(byId('yt-p13J2atJ81I')).view!()?.id).toBe('v');
    document.body.innerHTML = '';
  });

  it('meldet Kameras des Katalogs bei der Erkennung an: Freigabe über die Quelle der Kamera', () => {
    const groups = { ...Object.fromEntries(CATALOG_GROUPS.map((g) => [g, []])), windy: [windyStill] } as unknown as Record<CatalogGroup, Camera[]>;
    useCatalog.setState({ groups });
    expect(frameOrigin('windy-1')?.sourceId).toBe('windy');
    expect(sourceBasis({ id: 'windy-1', analysisAllowed: false })).toBe('grant');
    set({ 'cv.analysisGrants': [] });
    expect(sourceBasis({ id: 'windy-1', analysisAllowed: false })).toBe('none');
  });
});
