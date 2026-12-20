/** Operations Mode: Anordnung bearbeiten, Sitzung beginnen, Layout anwenden, Stand wiederherstellen. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import { bus } from '@/core/bus';
import { clearRegistry, register } from '@/core/registry-store';
import {
  clearWindowLocal, DEFAULTS, flushSettings, getSetting, getSharedSetting, localizeSettings, OPS_WINDOW_LOCAL, setSetting, useSettings,
} from '@/core/settings';
import { rpcMock } from '@/core/testing';
import type { LayerDef } from '@/core/types';
import {
  addSlot, applyLayout, arrangementOf, beginSession, canMove, getCustomLayout, getSession, LAYOUTS, moveSlot, removeSlot, resetLayout, restoreSession,
  sanitizeArrangement, SNAPSHOT_KEYS, updateArrangement, withTicker, type OpsArrangement,
} from './index';

const layer = (id: string, category: LayerDef['category'] = 'germany'): LayerDef => ({
  id, de: id, en: id, category, render: 'point', color: '#fff', sourceIds: [], refreshSec: 0,
  coverage: { de: '', en: '' }, quality: 'official', description: { de: '', en: '' },
});
const base: OpsArrangement = {
  columns: [
    { id: 'a', share: 60, slots: [{ area: 'map', share: 1 }] },
    { id: 'b', share: 40, slots: [{ area: 'panel:live-tv', share: 1 }, { area: 'panel:webcams', share: 1 }] },
  ],
  tickers: ['ticker-de'],
};

beforeEach(() => {
  rpc.mockReset();
  rpc.mockImplementation(rpcMock());
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  clearRegistry();
});

describe('Anordnung', () => {
  it('NORTH GERMANY teilt 50/25/25: mehr Platz für die Seitenspalten bei 1920 (FIX3)', () => {
    const north = LAYOUTS['north-germany'].arrangement;
    expect(north.columns.map((c) => c.share)).toEqual([50, 25, 25]);
    expect(north.columns.map((c) => c.slots.map((s) => s.area))).toEqual([['map'], ['panel:webcams', 'panel:news-feed'], ['panel:aviation-stats', 'panel:ports']]);
    // ein gültiger Standard bleibt beim Bereinigen unverändert
    expect(sanitizeArrangement(north)).toEqual(north);
  });
  it('verwirft Doppeltes, Unbekanntes und zu viel', () => {
    const a = sanitizeArrangement({
      columns: [
        { id: 'a', share: 2, slots: [{ area: 'map', share: 1 }, { area: 'map', share: 1 }, { area: 'bogus' }, { area: 'panel:live-tv', share: -1 }] },
        { id: 'a', slots: [{ area: 'map' }] },
        { id: 'c', slots: [] },
        { id: 'd', slots: [{ area: 'side:aviation' }] },
        { id: 'e', slots: [{ area: 'main:news' }] },
        { id: 'f', slots: [{ area: 'main:graph' }] },
        { id: 'g', slots: [{ area: 'main:documents' }] },
      ],
      tickers: ['ticker-world', 'ticker-world', 'x'],
    })!;
    // Leere und doppelte Spalten zählen nicht gegen die Höchstzahl von vier
    expect(a.columns.map((c) => c.slots.map((s) => s.area))).toEqual([['map', 'panel:live-tv'], ['side:aviation'], ['main:news'], ['main:graph']]);
    expect(new Set(a.columns.map((c) => c.id)).size).toBe(4);
    expect(a.columns[0].slots[1].share).toBe(1);
    expect(a.tickers).toEqual(['ticker-world']);
    expect(sanitizeArrangement('kaputt')).toBeNull();
  });

  it('verschiebt innerhalb und zwischen Spalten, am Rand in eine neue Spalte', () => {
    const up = moveSlot(base, 'panel:webcams', 'up');
    expect(up.columns[1].slots.map((s) => s.area)).toEqual(['panel:webcams', 'panel:live-tv']);
    const left = moveSlot(base, 'panel:webcams', 'left');
    expect(left.columns.map((c) => c.slots.map((s) => s.area))).toEqual([['map', 'panel:webcams'], ['panel:live-tv']]);
    const out = moveSlot(base, 'panel:webcams', 'right');
    expect(out.columns).toHaveLength(3);
    expect(out.columns[2].slots[0].area).toBe('panel:webcams');
    // Allein in der Spalte und am Rand: geht nicht (es entstünde dieselbe Anordnung)
    expect(canMove(base, 'map', 'left')).toBe(false);
    expect(moveSlot(base, 'map', 'left')).toBe(base);
    // Die Karte wandert nach rechts (gleiche Zeile): Die leere Spalte entfällt
    const merged = moveSlot(base, 'map', 'right');
    expect(merged.columns.map((c) => c.slots.map((s) => s.area))).toEqual([['map', 'panel:live-tv', 'panel:webcams']]);
  });

  it('fügt jeden Bereich nur einmal hinzu und entfernt leere Spalten', () => {
    expect(addSlot(base, 'map', 'b')).toBe(base);
    const added = addSlot(base, 'panel:news-feed', 'b');
    expect(added.columns[1].slots.map((s) => s.area)).toEqual(['panel:live-tv', 'panel:webcams', 'panel:news-feed']);
    const column = addSlot(base, 'main:news');
    expect(column.columns).toHaveLength(3);
    const removed = removeSlot(base, 'map');
    expect(removed.columns.map((c) => c.id)).toEqual(['b']);
    expect(withTicker(base, 'ticker-world', true).tickers).toEqual(['ticker-de', 'ticker-world']);
    expect(withTicker(base, 'ticker-de', false).tickers).toEqual([]);
  });

  it('speichert Anpassungen, gleicht sie mit dem Standard ab und setzt zurück', () => {
    updateArrangement('germany', (a) => moveSlot(a, 'panel:webcams', 'up'));
    expect(getCustomLayout('germany')?.arrangement).toBeTruthy();
    expect(arrangementOf('germany').columns[1].slots[0].area).toBe('panel:webcams');
    // Zurück zur Standardreihenfolge: Die Anpassung entfällt von selbst
    updateArrangement('germany', (a) => moveSlot(a, 'panel:webcams', 'down'));
    expect(getCustomLayout('germany')).toBeNull();
    updateArrangement('germany', (a) => removeSlot(a, 'panel:news-feed'));
    resetLayout('germany');
    expect(arrangementOf('germany')).toEqual(LAYOUTS.germany.arrangement);
  });
});

describe('Sitzung', () => {
  beforeEach(() => {
    register('layers', ['dwd-warnings', 'news-de', 'webcams', 'earthquakes', 'aviation-live'].map((id) => layer(id)));
    register('layers', [layer('own-markers', 'own')]);
    setSetting('map.activeLayers', ['earthquakes', 'aviation-live', 'own-markers']);
    setSetting('tv.channel', 'cnn');
    setSetting('map.layerPanelOpen', true);
  });

  it('wendet ein Layout an, behält eigene Daten; die Sitzung überlebt ein Neuladen', async () => {
    const emitted = vi.fn();
    const off = bus.on('map:fitBounds', emitted);
    // Ebenen, Ausschnitt und Vorgaben gelten seit FIX2 nur im Operations-Fenster: kein Schnappschuss davon nötig
    expect(beginSession('germany').snapshot).toEqual({});
    const applied = applyLayout('germany', { name: 'Kiel', lat: 54.32, lon: 10.12 });
    expect(applied.layers).toEqual(['dwd-warnings', 'news-de', 'webcams', 'own-markers']);
    expect(applied.missingLayers).toContain('civil-warnings');
    expect(getSetting('map.activeLayers')).toEqual(applied.layers);
    expect(getSetting('news.feedFilter').scope).toBe('DE');
    expect(getSetting('map.layerPanelOpen')).toBe(false);
    // Kein deutscher Sender eingestellt: das Layout wählt einen deutschen
    expect(getSetting('tv.channel')).not.toBe('cnn');
    expect(emitted).toHaveBeenCalledWith({ bbox: LAYOUTS.germany.map!({ name: '', lat: 0, lon: 0 }).bbox, padding: 24 });
    off();

    // Neu geladenes Fenster: Die Sitzung bleibt mit ihrem Layout
    expect(beginSession('maritime').layout).toBe('germany');
    expect(await restoreSession()).toBe(true);
    expect(getSession()).toBeNull();
    expect(await restoreSession()).toBe(false);
  });

  it('lässt Ebenen ohne Karte unberührt und setzt Vorgaben nur für vorhandene Bereiche', () => {
    beginSession('newsroom');
    expect(applyLayout('newsroom', { name: 'Kiel', lat: 54.32, lon: 10.12 }).layers).toBeNull();
    expect(getSetting('map.activeLayers')).toEqual(['earthquakes', 'aviation-live', 'own-markers']);
    beginSession('aviation');
    applyLayout('aviation', { name: 'Kiel', lat: 54.32, lon: 10.12 });
    // AVIATION hat keinen Feed: Dessen Filter bleibt
    expect(getSetting('news.feedFilter')).toEqual(DEFAULTS['news.feedFilter']);
    expect(getSetting('map.activeLayers')).toEqual(['aviation-live', 'own-markers']);
  });

  it('übergeht beschädigte Einträge des Schnappschusses', async () => {
    setSetting('ops.session' as never, { v: 1, layout: 'city', startedAt: 1, snapshot: { 'map.activeLayers': 'kaputt', 'tv.channel': 'zdf' } } as never);
    const s = getSession()!;
    expect(s.snapshot).toEqual({ 'tv.channel': 'zdf' });
    setSetting('map.activeLayers', ['x']);
    await restoreSession();
    expect(getSetting('map.activeLayers')).toEqual(['x']);
    expect(getSetting('tv.channel')).toBe('zdf');
  });
});

describe('Operations-Fenster mit eigenen Einstellungen (FIX2, Wunsch U11)', () => {
  const city = { name: 'Kiel', lat: 54.32, lon: 10.12 };
  const sets = () => rpc.mock.calls.filter(([c]) => c === 'settings.set').map(([, a]) => a.key as string);
  beforeEach(async () => {
    register('layers', ['dwd-warnings', 'news-de', 'webcams', 'earthquakes', 'aviation-live'].map((id) => layer(id)));
    register('layers', [layer('own-markers', 'own')]);
    // Stand des Hauptfensters (geteilt)
    setSetting('map.activeLayers', ['earthquakes', 'aviation-live', 'own-markers']);
    setSetting('tv.channel', 'cnn');
    setSetting('map.layerPanelOpen', true);
    await flushSettings();
    // so startet das Operations-Fenster (`?window=ops:<layout>`)
    localizeSettings(OPS_WINDOW_LOCAL, { 'map.activeLayers': [] });
    rpc.mockClear();
  });
  afterEach(() => { clearWindowLocal(); sessionStorage.clear(); });

  it('ein Layout ändert nur dieses Fenster; Verlassen fasst den Stand des Hauptfensters nicht an', async () => {
    expect(beginSession('germany').snapshot).toEqual({});
    const applied = applyLayout('germany', city);
    // eigene Daten des Hauptfensters bleiben auch hier an
    expect(applied.layers).toEqual(['dwd-warnings', 'news-de', 'webcams', 'own-markers']);
    expect(getSetting('map.activeLayers')).toEqual(applied.layers);
    expect(getSetting('tv.channel')).not.toBe('cnn');
    expect(getSetting('map.layerPanelOpen')).toBe(false);
    expect(getSharedSetting('map.activeLayers')).toEqual(['earthquakes', 'aviation-live', 'own-markers']);
    expect(getSharedSetting('tv.channel')).toBe('cnn');
    expect(getSharedSetting('map.layerPanelOpen')).toBe(true);
    expect(await restoreSession()).toBe(true);
    await flushSettings();
    // nur die Sitzung selbst wird geschrieben, keine Ebenen, kein Ausschnitt, keine Vorgaben
    expect(sets().filter((k) => (SNAPSHOT_KEYS as readonly string[]).includes(k))).toEqual([]);
    expect(getSession()).toBeNull();
  });

  it('CITY belegt die Webcams mit der gewählten Stadt vor, nur in diesem Fenster (FIX4)', async () => {
    const shared = getSharedSetting('cams.region');
    beginSession('city');
    applyLayout('city', { name: 'Hamburg', lat: 53.55, lon: 9.99 });
    // Region und Stadt in einem Wert wie im Webcam-Filter (`parseCamFilter`)
    expect(getSetting('cams.region')).toBe('de:Hamburg');
    expect(getSharedSetting('cams.region')).toBe(shared); // Hauptfenster unberührt
    applyLayout('city', { name: 'Frankfurt am Main', lat: 50.11, lon: 8.68 });
    expect(getSetting('cams.region')).toBe('de:Frankfurt am Main');
    // andere Layouts nur mit Region; ohne Stadt (Beschreibung im Starter) ebenso
    applyLayout('germany', city);
    expect(getSetting('cams.region')).toBe('de');
    expect(LAYOUTS.city.prefs({ tvChannel: '', tvHidden: [] })['cams.region']).toBe('de');
    expect(LAYOUTS.city.prefs({ tvChannel: '', tvHidden: [], city: { name: '  ', lat: 0, lon: 0 } })['cams.region']).toBe('de');
    await flushSettings();
    expect(sets()).not.toContain('cams.region');
  });

  it('ein Layout ohne Karte schaltet die Ebenen dieses Fensters bis auf eigene Daten ab', () => {
    applyLayout('north-germany', city);
    expect(getSetting('map.activeLayers')).toEqual(['aviation-live', 'dwd-warnings', 'news-de', 'webcams', 'own-markers']);
    expect(applyLayout('newsroom', city).layers).toBeNull();
    expect(getSetting('map.activeLayers')).toEqual(['own-markers']);
    expect(getSharedSetting('map.activeLayers')).toEqual(['earthquakes', 'aviation-live', 'own-markers']);
  });
});
