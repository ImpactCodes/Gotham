/** VesselFinder im eigenen Fenster (SEA2): Adresse je Region und Ausschnitt, Probe der echten Kartenseite, Öffnen. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { useSources } from '@/core/source';
import { useMap } from '@/core/store';
import type { BBox } from '@/core/types';
import { EMBED_REGIONS } from './coverage';
import { setEmbedRegion } from './settings';
import { bboxTarget, openVesselFinder, readMapPage, VESSELFINDER_WINDOW, vesselFinderLink, vesselFinderUrl } from './vesselfinder';

const KIEL_PAGE = readFileSync('docs/research/samples/vesselfinder_aismap_kiel.html', 'utf8');
/** Reihenfolge der Parameter, wie sie aismap.js für die dokumentierten Variablen schreibt */
const ORDER = ['zoom', 'lat', 'lon', 'width', 'height', 'names', 'track', 'fleet', 'fleet_name', 'fleet_hide_old_positions', 'clicktoact', 'store_pos', 'ra'];

beforeEach(() => {
  rpc.mockReset();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useSources.setState({ byId: {} });
  useMap.setState({ bbox: [10.05, 54.28, 10.22, 54.38], zoom: 12, ready: true });
});

describe('Adresse der Karte', () => {
  it('die am 18.12.2026 geprüfte Adresse für die Kieler Förde (der Server zeigte damit 54,41/10,2/Zoom 11)', () => {
    expect(vesselFinderUrl('kiel-fjord')).toBe(
      'https://www.vesselfinder.com/aismap?zoom=11&lat=54.41&lon=10.2&width=100%25&height=600&names=false&track=false&fleet=false&fleet_name=false'
      + '&fleet_hide_old_positions=false&clicktoact=false&store_pos=true&ra=http%3A%2F%2Ftauri.localhost%2F',
    );
  });
  it.each(EMBED_REGIONS.map((r) => [r.id, r] as const))('%s: Mittelpunkt und Zoom der Region, Parameter wie aismap.js', (id, r) => {
    const link = vesselFinderLink(id);
    const url = new URL(link.url);
    expect(`${url.origin}${url.pathname}`).toBe('https://www.vesselfinder.com/aismap');
    expect([...url.searchParams.keys()]).toEqual(ORDER);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ zoom: String(r.zoom), lat: String(r.lat), lon: String(r.lon), width: '100%', ra: 'http://tauri.localhost/' });
    expect(link).toMatchObject({ region: { id }, center: { lat: r.lat, lon: r.lon, zoom: r.zoom }, title: { de: `VesselFinder – ${r.de}`, en: `VesselFinder – ${r.en}` } });
    expect(link.windowTitle).toBe(`VesselFinder – ${r.de}`);
  });
  it('freier Ausschnitt: Mittelpunkt und passender Zoom, im dokumentierten Bereich 3 bis 18', () => {
    // Rechteck der Region „Kieler Förde“: ergibt deren Zoom 11 (0,22° Breite bei 54° N passen bei Zoom 11 in 800 px, bei 12 nicht)
    const kiel: BBox = [10.1, 54.3, 10.32, 54.52];
    const t = bboxTarget(kiel);
    expect(t.lat).toBeCloseTo(54.41, 9);
    expect(t.lon).toBeCloseTo(10.21, 9);
    expect(t.zoom).toBe(11);
    expect(vesselFinderLink(t)).toMatchObject({ region: null, center: { lat: 54.41, lon: 10.21, zoom: 11 }, title: { de: 'VesselFinder – 54,41° N, 10,21° O' } });
    // Deutsche Nordsee (3° × 2°): bei Zoom 8 rund 546 × 681 px, passt; die Region selbst nutzt den weiteren Zoom 7
    expect(bboxTarget([6.0, 53.2, 9.0, 55.2]).zoom).toBe(8);
    expect(vesselFinderLink({ lat: 54, lon: 10, zoom: 1 }).center.zoom).toBe(3);
    expect(vesselFinderLink({ lat: 54, lon: 10, zoom: 25.6 }).center.zoom).toBe(18);
    expect(vesselFinderLink(bboxTarget([-180, -80, 180, 80])).center.zoom).toBe(3);
    // über die Datumsgrenze
    expect(bboxTarget([170, -20, -170, 0])).toMatchObject({ lat: -10, lon: -180 });
    expect(() => vesselFinderUrl({ lat: Number.NaN, lon: 10, zoom: 8 })).toThrow(RangeError);
    expect(() => vesselFinderUrl('x' as never)).toThrow(RangeError);
  });
  it('ohne Ziel: eingestellte Region, sonst Region zum Ausschnitt, sonst Kartenmitte', () => {
    expect(vesselFinderLink().region?.id).toBe('kiel-fjord');
    setEmbedRegion('rostock');
    expect(vesselFinderLink().region?.id).toBe('rostock');
    setEmbedRegion(null);
    useMap.setState({ bbox: [2, 40, 4, 41], zoom: 8.4 });
    expect(vesselFinderLink()).toMatchObject({ region: null, center: { lat: 40.5, lon: 3, zoom: 8 } });
  });
  it('einem Schiff folgen: nur gültige MMSI und IMO, Spur nur mit Schiff', () => {
    const q = (o: Parameters<typeof vesselFinderUrl>[1]) => Object.fromEntries(new URL(vesselFinderUrl('kiel-fjord', o)).searchParams);
    expect(q({ mmsi: '230982000', imo: '9319466', showTrack: true, names: true })).toMatchObject({ mmsi: '230982000', imo: '9319466', track: 'true', names: 'true' });
    const bad = q({ mmsi: '23098', imo: '9319467', showTrack: true });
    expect(bad).not.toHaveProperty('mmsi');
    expect(bad).not.toHaveProperty('imo');
    expect(bad.track).toBe('false');
    expect([...new URL(vesselFinderUrl('kiel-fjord', { imo: '9319466' })).searchParams.keys()].indexOf('imo')).toBe(ORDER.indexOf('names') + 1);
  });
  it('nur Adressen, die die Hülle zulässt: https, www.vesselfinder.com', () => {
    for (const r of EMBED_REGIONS) {
      const u = new URL(vesselFinderUrl(r.id));
      expect([u.protocol, u.host, u.port, u.username]).toEqual(['https:', VESSELFINDER_WINDOW.host, '', '']);
    }
  });
});

describe('Kartenseite des Anbieters (Probe vom 18.12.2026)', () => {
  it('liest den Ausschnitt, den der Server setzt', () => {
    expect(readMapPage(KIEL_PAGE)).toEqual({ zoom: 11, lat: 54.41, lon: 10.2 });
  });
  it('Fehler- und Startseiten sind keine Kartenseite', () => {
    expect(() => readMapPage('<!DOCTYPE html><html><head><title>Error 400 - VesselFinder</title></head><body>Bad request</body></html>')).toThrow(/nicht erkannt/);
    expect(() => readMapPage('<script>var mo={ad:0,zoom:11,mmsi:0};</script>')).toThrow(/ohne Mittelpunkt/);
    expect(() => readMapPage(null)).toThrow();
  });
});

describe('Öffnen', () => {
  it('außerhalb der Desktop-App im Standardbrowser, über den Kern', async () => {
    rpc.mockResolvedValue(null);
    expect(await openVesselFinder('german-north-sea')).toBe('browser');
    expect(rpc).toHaveBeenCalledWith('system.open_external', { url: vesselFinderUrl('german-north-sea') });
  });
  it('abgeschaltete Quelle: nichts öffnen', async () => {
    useSources.setState({ byId: { [VESSELFINDER_WINDOW.sourceId]: { enabled: false } as never } });
    expect(vesselFinderLink('rostock').enabled).toBe(false);
    expect(await openVesselFinder('rostock')).toBe('disabled');
    expect(rpc).not.toHaveBeenCalled();
  });
  it('Fehler des Kerns kommen als CoreError an', async () => {
    rpc.mockRejectedValue(new CoreError({ code: 'invalid', message: 'only http(s)' }));
    await expect(openVesselFinder('rostock')).rejects.toMatchObject({ code: 'invalid' });
  });
  it('Hinweis zu Datenschutz und Werbung', () => {
    expect(VESSELFINDER_WINDOW.terms.de).toMatch(/eigenen Fenster.*IP-Adresse.*Werbung.*liest, speichert und verarbeitet keine Daten/);
    expect(VESSELFINDER_WINDOW.action).toEqual({ de: 'Live-Schiffe bei VesselFinder öffnen', en: 'Open live ships at VesselFinder' });
  });
});
