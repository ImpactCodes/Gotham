/** Abdeckung je Ausschnitt (Kiel ohne native Daten, Helsinki nativ), Betriebsart, Regionen und Parameter der VesselFinder-Einbettung. */
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULTS, useSettings } from '@/core/settings';
import { useSources } from '@/core/source';
import { useMap } from '@/core/store';
import type { BBox } from '@/core/types';
import { coverageFor, EMBED_REGIONS, embedRegionFor, regionById } from './coverage';
import { embedConfig, embedUrl, VESSELFINDER } from './embed';
import { autoEmbed, embedConsent, modeChoice, resolveMode, setAutoEmbed, setEmbedConsent, setEmbedRegion, setMode } from './settings';

const KIEL: BBox = [10.05, 54.28, 10.22, 54.38];
const HELSINKI: BBox = [24.75, 60.05, 25.15, 60.22];
const GERMANY: BBox = [5.5, 47.2, 15.5, 55.1];
const EUROPE: BBox = [-25, 34, 45, 72];
const PACIFIC: BBox = [170, -20, -170, 0]; // über die Datumsgrenze

beforeEach(() => {
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useMap.setState({ bbox: GERMANY, zoom: 6, ready: true });
});

describe('Abdeckung nativer Daten', () => {
  it('Kiel: keine nativen Daten, Karte des Anbieters „Kieler Förde" empfohlen', () => {
    const c = coverageFor(KIEL);
    expect(c).toMatchObject({ provider: 'digitraffic', native: 'none', share: 0, recommended: 'embed', embedRegion: { id: 'kiel-fjord' } });
    expect(c.note!.de).toMatch(/Keine nativen AIS-Daten für diesen Ausschnitt.*nur finnische Gewässer.*VesselFinder im eigenen Fenster.*Kieler Förde/);
    expect(c.note!.en).toMatch(/only covers Finnish waters.*VesselFinder map in its own window/);
  });
  it('Helsinki: vollständig nativ, kein Hinweis', () => {
    expect(coverageFor(HELSINKI)).toMatchObject({ native: 'full', share: 1, recommended: 'native', note: null, embedRegion: null });
  });
  it('Europa: teilweise, mit Hinweis; Deutschland und Pazifik: keine', () => {
    const eu = coverageFor(EUROPE);
    expect(eu.native).toBe('partial');
    expect(eu.share).toBeGreaterThan(0);
    expect(eu.share).toBeLessThan(0.1);
    expect(eu.note!.de).toMatch(/nur für einen Teil des Ausschnitts/);
    expect(coverageFor(GERMANY)).toMatchObject({ native: 'none', embedRegion: { id: 'german-baltic' } });
    expect(coverageFor(PACIFIC)).toMatchObject({ native: 'none', embedRegion: null });
  });
});

describe('Betriebsart', () => {
  it('Standard „automatisch" seit SEA2: nativ überall, ohne Abdeckung bleibt es bei „Keine Abdeckung" (keine Einbettung)', () => {
    expect(modeChoice()).toBe('auto');
    expect(autoEmbed()).toBe(false);
    for (const b of [KIEL, GERMANY, HELSINKI, EUROPE, PACIFIC]) expect(resolveMode(b)).toBe('native');
    expect(coverageFor(KIEL).recommended).toBe('embed');
  });
  it('setAutoEmbed(true) stellt das frühere „automatisch" her: Einbettung, wo native Daten fehlen', () => {
    setAutoEmbed(true);
    expect([resolveMode(KIEL), resolveMode(GERMANY), resolveMode(HELSINKI), resolveMode(EUROPE)]).toEqual(['embed', 'embed', 'native', 'native']);
    expect(useSettings.getState().values['maritime.autoEmbed' as never]).toBe(true);
    setAutoEmbed(false);
    expect(resolveMode(KIEL)).toBe('native');
  });
  it('ausdrückliche Wahl gilt überall, „auto" stellt zurück', () => {
    setMode('native');
    expect([modeChoice(), resolveMode(KIEL)]).toEqual(['native', 'native']);
    setMode('embed');
    expect([modeChoice(), resolveMode(HELSINKI)]).toEqual(['embed', 'embed']);
    setMode('auto');
    expect(resolveMode(HELSINKI)).toBe('native');
    expect(() => setMode('x' as never)).toThrow(RangeError);
  });
});

describe('Priorisierte Regionen und Einbettung', () => {
  it('alle zehn Regionen aus Anforderung 15 mit Mittelpunkt im eigenen Rechteck', () => {
    expect(EMBED_REGIONS.map((r) => r.de)).toEqual([
      'Flensburger Förde', 'Kieler Förde', 'Nord-Ostsee-Kanal', 'Hamburger Hafen', 'Lübecker Bucht', 'Rostock', 'Bremerhaven',
      'Deutsche Ostsee', 'Deutsche Nordsee', 'Dänische Gewässer',
    ]);
    for (const r of EMBED_REGIONS) {
      const [w, s, e, n] = r.bbox;
      expect(r.lat >= s && r.lat <= n && r.lon >= w && r.lon <= e, r.id).toBe(true);
      expect(coverageFor(r.bbox).native, r.id).toBe('none');
    }
  });
  it.each(EMBED_REGIONS.map((r) => [r.id, r] as const))('embedUrl(%s) nach der offiziellen Einbettung', (id, r) => {
    const cfg = embedConfig(id);
    expect(cfg.region?.id).toBe(id);
    expect(cfg.vars).toEqual({ width: '100%', height: '100%', latitude: String(r.lat), longitude: String(r.lon), zoom: String(r.zoom), names: false });
    expect(cfg.scriptUrl).toBe('https://www.vesselfinder.com/aismap.js');
    expect(cfg.minWidth).toBe(480);
    expect(cfg.minHeight).toBe(400);
    const url = new URL(embedUrl(id), 'http://tauri.localhost');
    expect(url.pathname).toBe('/embed/vesselfinder.html');
    expect(Object.fromEntries(url.searchParams)).toEqual({ width: '100%', height: '100%', latitude: String(r.lat), longitude: String(r.lon), zoom: String(r.zoom), names: 'false' });
  });
  it('Region zum Ausschnitt und Einstellung', () => {
    expect(embedRegionFor([9.85, 53.5, 10.0, 53.56])?.id).toBe('hamburg-port');
    expect(embedRegionFor([8.0, 53.0, 12.5, 55.5])?.id).toBe('german-baltic');
    expect(embedRegionFor([2, 40, 4, 41])).toBeNull();
    useMap.setState({ bbox: KIEL, zoom: 12 });
    expect(embedConfig().region?.id).toBe('kiel-fjord');
    setEmbedRegion('bremerhaven');
    expect(embedConfig().region?.id).toBe('bremerhaven');
    setEmbedRegion('unbekannt');
    expect(useSettings.getState().values['maritime.embedRegion']).toBe('');
    // ohne passende Region: Kartenmitte
    useMap.setState({ bbox: [2, 40, 4, 41], zoom: 8.4 });
    expect(embedConfig()).toMatchObject({ region: null, center: { lat: 40.5, lon: 3, zoom: 8 } });
    expect(regionById('x')).toBeNull();
    expect(() => embedConfig('x' as never)).toThrow(RangeError);
  });
  it('einem Schiff folgen: nur gültige MMSI und IMO', () => {
    expect(embedConfig('kiel-fjord', { mmsi: '230982000', imo: '9319466', showTrack: true, names: true }).vars)
      .toMatchObject({ mmsi: '230982000', imo: '9319466', show_track: true, names: true });
    const bad = embedConfig('kiel-fjord', { mmsi: '23098', imo: '9319467', showTrack: true, width: '100vw;"><script>' }).vars;
    expect(bad).not.toHaveProperty('mmsi');
    expect(bad).not.toHaveProperty('imo');
    expect(bad).not.toHaveProperty('show_track');
    expect(bad.width).toBe('100%');
  });
  it('Zustimmung, Nutzungsbedingungen und CSP', () => {
    expect(embedConsent()).toBe(false);
    expect(embedConfig('rostock').consent).toBe(false);
    setEmbedConsent(true);
    expect(embedConfig('rostock').consent).toBe(true);
    expect(useSettings.getState().values['privacy.embedConsent']).toEqual({ vesselfinder: true });
    expect(VESSELFINDER.csp).toEqual({ 'frame-src': ['https://www.vesselfinder.com'], 'script-src': ['https://www.vesselfinder.com'] });
    expect(embedConfig('rostock').terms.de).toMatch(/werbefinanziert.*Zustimmung/);
    // im Quellenmanager abgeschaltet: nicht laden
    expect(embedConfig('rostock').enabled).toBe(true);
    useSources.setState({ byId: { 'vesselfinder-embed': { enabled: false } as never } });
    expect(embedConfig('rostock').enabled).toBe(false);
    useSources.setState({ byId: {} });
  });
});
