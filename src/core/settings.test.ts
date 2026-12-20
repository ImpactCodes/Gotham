/** Feste Schlüssel für Werte, die Module bisher über `getCustom`/`useCustom` mit eigenem Standard lesen (Wünsche U3, U4, L-MAP, S-GEO). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./rpc', async (original) => ({ ...(await original<typeof import('./rpc')>()), rpc }));

import {
  clearWindowLocal, DEFAULTS, flushSettings, getCustom, getSetting, getSharedSetting, isOpsWindowTarget, isWindowLocal, localizeSettings, OPS_WINDOW_LOCAL, setSetting,
  useSettings,
} from './settings';
import { rpcMock } from './testing';

/** Standardwerte, wie die Module sie heute als Rückfallwert übergeben (Stand der Dateien am 18.12.2026) */
const MODULE_FALLBACKS: Record<string, unknown> = {
  'map.heatLayers': [],                                                    // src/modules/map/logic/engine.ts (NO_HEAT)
  'news.feedFilter': { scope: 'all', category: 'all', important: false },  // src/modules/news/FeedPanel.tsx (DEFAULT_FILTER)
  'news.columns': [                                                        // src/modules/news/Newsroom.tsx (DEFAULT_COLUMNS)
    { id: 'de', scope: 'DE' },
    { id: 'de-sh', scope: 'DE', category: 'schleswig-holstein' },
    { id: 'de-police', scope: 'DE', category: 'police' },
    { id: 'world', scope: 'WORLD' },
    { id: 'world-conflict', scope: 'WORLD', category: 'conflict' },
  ],
  'cams.wallSlots': [],                                                    // src/modules/webcams/state.ts (NO_SLOTS)
  'cams.panelMode': 'grid',                                                // src/modules/webcams/WebcamsPanel.tsx
  'cams.table': {},                                                        // src/modules/webcams/CamerasView.tsx (NO_LAYOUT)
  'cv.adaptive': true,                                                     // src/modules/cv/CvPanel.tsx, analysis.ts
  'cv.showTracks': true,                                                   // src/modules/cv/{CvPanel,Overlay}.tsx, settings/sections/CamerasSection.tsx (U21)
  'cv.analysisGrantDates': {},                                             // src/modules/settings/sections/AnalysisGrants.tsx (NO_DATES)
  'gdelt.windowHours': 6,                                                  // src/sources/gdelt.source.ts
  'protests.announceDays': 14,                                             // src/modules/protests/logic/load.ts
};

beforeEach(() => {
  rpc.mockReset();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: false });
});

describe('Einstellungen', () => {
  it('führt die bisher freien Schlüssel mit genau dem Standard der Module', () => {
    for (const [key, value] of Object.entries(MODULE_FALLBACKS)) {
      expect([key, (DEFAULTS as Record<string, unknown>)[key]]).toEqual([key, value]);
      // Der Modulstandard wird nicht mehr gebraucht, der Wert bleibt derselbe
      expect([key, getCustom(key, Symbol('ungenutzt'))]).toEqual([key, value]);
    }
  });
  it('liefert bei useCustom immer dieselbe Referenz, solange nichts gespeichert ist', () => {
    expect(getCustom('news.columns', [])).toBe(getCustom('news.columns', []));
  });
  it('übernimmt gespeicherte Werte und verwirft solche mit falschem Grundtyp', async () => {
    rpc.mockImplementation(rpcMock({
      'settings.all': () => ({ 'news.columns': [{ id: 'x', scope: 'DE' }], 'gdelt.windowHours': 'sechs', 'cams.table': [1], 'cams.panelMode': 'live' }),
    }));
    await useSettings.getState().load();
    expect(getCustom('news.columns', [])).toEqual([{ id: 'x', scope: 'DE' }]);
    expect(getCustom('gdelt.windowHours', 0)).toBe(6);
    expect(getCustom('cams.table', null)).toEqual({});
    expect(getCustom('cams.panelMode', 'grid')).toBe('live');
  });
  it('eigene Erlaubnis und Spuren (U21, FIX7): gespeicherte Werte gelten, falsche Grundtypen fallen auf den Standard', async () => {
    rpc.mockImplementation(rpcMock({
      'settings.all': () => ({ 'cv.showTracks': false, 'cv.analysisGrantList': ['windy', 'caltrans-cctv'], 'cv.analysisGrantDates': { 'caltrans-cctv': 1_797_000_000_000 } }),
    }));
    await useSettings.getState().load();
    expect(DEFAULTS['cv.analysisGrantList']).toBeNull(); // null = Standardliste (AnalysisGrants.tsx NO_LIST); getCustom fiele hier auf seinen Rückfallwert
    expect(getSetting('cv.showTracks')).toBe(false);
    expect(getSetting('cv.analysisGrantList')).toEqual(['windy', 'caltrans-cctv']);
    expect(getSetting('cv.analysisGrantDates')).toEqual({ 'caltrans-cctv': 1_797_000_000_000 });
    // Zurücksetzen der Einstellungsseite schreibt null (gleichbedeutend mit leer); beschädigte Werte zählen nicht
    rpc.mockImplementation(rpcMock({ 'settings.all': () => ({ 'cv.showTracks': 'ja', 'cv.analysisGrantDates': null }) }));
    await useSettings.getState().load();
    expect(getSetting('cv.showTracks')).toBe(true);
    expect(getSetting('cv.analysisGrantList')).toBeNull();
    expect(getSetting('cv.analysisGrantDates')).toEqual({});
    rpc.mockImplementation(rpcMock({ 'settings.all': () => ({ 'cv.analysisGrantDates': ['caltrans-cctv'] }) }));
    await useSettings.getState().load();
    expect(getSetting('cv.analysisGrantDates')).toEqual({});
  });
});

describe('Fensterlokale Einstellungen (Operations-Fenster, FIX2)', () => {
  const pause = () => new Promise((r) => setTimeout(r, 30));
  const sets = () => rpc.mock.calls.filter(([c]) => c === 'settings.set').map(([, a]) => a.key);
  afterEach(() => { clearWindowLocal(); sessionStorage.clear(); });

  it('erkennt das Operations-Fenster an ?window=ops oder ?window=ops:<layout>', () => {
    expect([isOpsWindowTarget('ops'), isOpsWindowTarget('ops:germany'), isOpsWindowTarget('opsx'), isOpsWindowTarget('geoitem'), isOpsWindowTarget(null)])
      .toEqual([true, true, false, false, false]);
    expect(OPS_WINDOW_LOCAL).toEqual(expect.arrayContaining(['map.activeLayers']));
    // im Hauptfenster (Testumgebung ohne ?window=) ist nichts lokal
    expect(isWindowLocal('map.activeLayers')).toBe(false);
  });

  it('lokale Werte werden weder gespeichert noch gesendet und nehmen keine Änderungen anderer Fenster an', async () => {
    rpc.mockImplementation(rpcMock({ 'settings.all': () => ({ 'map.activeLayers': ['main-a'], 'tv.channel': 'ard', 'news.tickerSpeed': 30 }) }));
    const other = new BroadcastChannel('gotham-settings');
    const heard: string[] = [];
    other.onmessage = (e) => heard.push(e.data.key);
    try {
      localizeSettings(['map.activeLayers', 'tv.channel'], { 'map.activeLayers': [] });
      await useSettings.getState().load();
      // Ebenen bestimmt das Fenster selbst, der Sender startet wie im Hauptfenster
      expect(getSetting('map.activeLayers')).toEqual([]);
      expect(getSetting('tv.channel')).toBe('ard');
      expect(getSharedSetting('map.activeLayers')).toEqual(['main-a']);
      setSetting('map.activeLayers', ['ops-a']);
      setSetting('tv.channel', 'zdf');
      setSetting('news.tickerSpeed', 45);
      await flushSettings();
      expect(sets()).toEqual(['news.tickerSpeed']);
      other.postMessage({ key: 'map.activeLayers', value: ['main-b'] });
      other.postMessage({ key: 'news.tickerSpeed', value: 50 });
      await pause();
      expect(getSetting('map.activeLayers')).toEqual(['ops-a']);
      expect(getSharedSetting('map.activeLayers')).toEqual(['main-b']);
      expect(getSetting('news.tickerSpeed')).toBe(50);
      expect(heard).toEqual(['news.tickerSpeed']);
      // ein erneutes Laden der Einstellungen überschreibt die lokalen Werte nicht
      await useSettings.getState().load();
      expect([getSetting('map.activeLayers'), getSetting('tv.channel')]).toEqual([['ops-a'], 'zdf']);
    } finally {
      other.close();
    }
  });

  it('gilt im Operations-Fenster von selbst und übersteht ein Neuladen des Fensters', async () => {
    rpc.mockImplementation(rpcMock({ 'settings.all': () => ({ 'map.activeLayers': ['main-a'], 'map.view': { lon: 1, lat: 2, zoom: 3, bearing: 0, pitch: 0 } }) }));
    history.replaceState(null, '', '/?window=ops:germany');
    try {
      vi.resetModules();
      const first = await import('./settings');
      await first.useSettings.getState().load();
      expect(OPS_WINDOW_LOCAL.every((k) => first.isWindowLocal(k))).toBe(true);
      // Start ohne die Ebenen des Hauptfensters, Ausschnitt wie dort
      expect(first.getSetting('map.activeLayers')).toEqual([]);
      expect(first.getSetting('map.view')).toMatchObject({ lon: 1, lat: 2 });
      first.setSetting('map.activeLayers', ['ops-a']);
      vi.resetModules();
      const reloaded = await import('./settings');
      expect(reloaded.getSetting('map.activeLayers')).toEqual(['ops-a']);
      await reloaded.useSettings.getState().load();
      expect(reloaded.getSetting('map.activeLayers')).toEqual(['ops-a']);
      expect(reloaded.getSharedSetting('map.activeLayers')).toEqual(['main-a']);
      // andere abgelöste Fenster teilen alles wie bisher
      history.replaceState(null, '', '/?window=geoitem');
      vi.resetModules();
      const other = await import('./settings');
      expect(other.isWindowLocal('map.activeLayers')).toBe(false);
    } finally {
      history.replaceState(null, '', '/');
      vi.resetModules();
    }
  });
});

describe('Neuladen kurz nach einer Änderung (Befund T1, FIX4)', () => {
  const pause = () => new Promise((r) => setTimeout(r, 30));
  const sets = () => rpc.mock.calls.filter(([c]) => c === 'settings.set').map(([, a]) => [a.key, a.value]);
  /** Neue Seite: frische Modulinstanz, `sessionStorage` bleibt wie beim Neuladen desselben Fensters */
  const reload = async () => { vi.resetModules(); return import('./settings'); };
  /**
   * Seite entladen. Ältere Modulinstanzen dieses Testlaufs hören `pagehide` mit; die jüngste ist zuletzt angemeldet und
   * schreibt ihren Stand zuletzt, wie die echte (einzige) Instanz der Seite.
   */
  const unload = () => window.dispatchEvent(new Event('pagehide'));
  let stored: Record<string, unknown>;
  let lose: boolean;
  let hang: boolean;
  beforeEach(() => {
    stored = { 'news.tickerSpeed': 60 };
    lose = false;
    hang = false;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    rpc.mockImplementation(rpcMock({
      'settings.all': () => structuredClone(stored),
      'settings.set': ({ key, value }) => {
        if (hang) return new Promise(() => {}); // Antwort kommt nie (Seite entladen)
        if (lose) throw new Error('beim Entladen abgebrochen');
        stored[key] = structuredClone(value);
        return null;
      },
    }));
  });
  afterEach(() => { sessionStorage.clear(); history.replaceState(null, '', '/'); });

  it('trägt eine beim Entladen verlorene Änderung beim nächsten Start genau einmal nach', async () => {
    const page = await reload();
    await page.useSettings.getState().load();
    page.setSetting('news.tickerEnabledWorld', false);
    page.setSetting('news.tickerSpeed', 45);
    lose = true; // wie der IPC-Aufruf im Desktop-Fenster, der beim Entladen nicht mehr ankommt
    unload();
    await pause();
    expect(stored).toEqual({ 'news.tickerSpeed': 60 });
    lose = false;
    rpc.mockClear();
    const next = await reload();
    await next.useSettings.getState().load();
    expect([next.getSetting('news.tickerEnabledWorld'), next.getSetting('news.tickerSpeed')]).toEqual([false, 45]);
    await pause();
    expect(stored).toEqual({ 'news.tickerSpeed': 45, 'news.tickerEnabledWorld': false });
    expect(sets()).toEqual([['news.tickerEnabledWorld', false], ['news.tickerSpeed', 45]]);
    // nur einmal: ein weiteres Laden (z. B. nach einer Wiederherstellung) schreibt nichts
    rpc.mockClear();
    await next.useSettings.getState().load();
    expect(sets()).toEqual([]);
  });

  it('sendet beim Entladen mit keepalive und schreibt nichts doppelt, wenn das ankam', async () => {
    const page = await reload();
    await page.useSettings.getState().load();
    page.setSetting('map.view', { lon: 9.9, lat: 53.55, zoom: 9, bearing: 0, pitch: 0 });
    unload();
    await pause();
    expect(rpc.mock.calls.filter(([c]) => c === 'settings.set').map(([, , o]) => o)).toEqual([{ keepalive: true }]);
    // Der Kern liefert gespeicherte Objekte mit anderer Reihenfolge der Schlüssel
    stored['map.view'] = { bearing: 0, lat: 53.55, lon: 9.9, pitch: 0, zoom: 9 };
    rpc.mockClear();
    const next = await reload();
    await next.useSettings.getState().load();
    await pause();
    expect(sets()).toEqual([]);
    expect(next.getSetting('map.view')).toMatchObject({ lon: 9.9, zoom: 9 });
  });

  it('merkt sich auch einen Schreibvorgang, dessen Antwort beim Entladen noch aussteht', async () => {
    const page = await reload();
    await page.useSettings.getState().load();
    page.setSetting('news.tickerSpeed', 30);
    hang = true;
    void page.flushSettings(); // unterwegs, kommt nie an
    unload();
    hang = false;
    rpc.mockClear();
    const next = await reload();
    await next.useSettings.getState().load();
    await pause();
    expect(sets()).toEqual([['news.tickerSpeed', 30]]);
    expect(next.getSetting('news.tickerSpeed')).toBe(30);
  });

  it('ohne ausstehende Änderung merkt sich das Fenster nichts', async () => {
    const page = await reload();
    await page.useSettings.getState().load();
    page.setSetting('news.tickerSpeed', 50);
    await page.flushSettings();
    unload();
    expect(Object.keys(sessionStorage).filter((k) => k.startsWith('gotham.unsaved:'))).toEqual([]);
  });

  it('ein anderes Fenster (Kopie bei window.open) und eine Seite aus dem Verlauf übernehmen nichts', async () => {
    const page = await reload();
    await page.useSettings.getState().load();
    page.setSetting('news.tickerSpeed', 20);
    lose = true;
    unload();
    await pause();
    lose = false;
    history.replaceState(null, '', '/?window=view:map');
    rpc.mockClear();
    const other = await reload();
    await other.useSettings.getState().load();
    await pause();
    expect(sets()).toEqual([]);
    expect(other.getSetting('news.tickerSpeed')).toBe(60);
    // Seite kehrt aus dem Verlauf zurück (bfcache): sie lebt weiter, Gemerktes ist veraltet
    history.replaceState(null, '', '/');
    other.setSetting('news.tickerSpeed', 25);
    lose = true;
    unload();
    await pause();
    const back = new Event('pageshow');
    Object.defineProperty(back, 'persisted', { value: true });
    window.dispatchEvent(back);
    lose = false;
    rpc.mockClear();
    const after = await reload();
    await after.useSettings.getState().load();
    await pause();
    expect(sets()).toEqual([]);
  });

  it('speichert sofort, wenn das Fenster verborgen wird', async () => {
    const page = await reload();
    await page.useSettings.getState().load();
    page.setSetting('news.tickerSpeed', 40);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      await pause(); // weit unter der Wartezeit von 400 ms
      expect(stored['news.tickerSpeed']).toBe(40);
      expect(rpc.mock.calls.filter(([c]) => c === 'settings.set').map(([, , o]) => o)).toEqual([{ keepalive: true }]);
    } finally {
      delete (document as { visibilityState?: string }).visibilityState;
    }
  });
});
