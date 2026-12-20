/** Ebenen der Schifffahrt (07.4): Symbole und Drehung, Abdeckung als Sperrgrund, Dubletten, Militärfilter, Häfen, Seegang, Fehlerarten. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { getLayer, startLayerRuntime } from '@/core/layer-runtime';
import { register } from '@/core/registry-store';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { useMap } from '@/core/store';
import { netResponse, resetCore, rpcMock } from '@/core/testing';
import type { BBox, GeoItem, LayerDef } from '@/core/types';
import { resetFeed } from '@/modules/maritime/logic/feed';
import { ALL_LOCATIONS, ALL_STATICS, NOW, sample } from '@/modules/maritime/logic/fixtures.test-util';
import { HIDDEN_NOTE, vesselGate } from '@/modules/maritime/logic/layers';
import { setPortIndex } from '@/modules/maritime/logic/ports';
import { isIconName } from '@/modules/map/logic/icons';
import sources from '@/sources/maritime.source';
import layers from './maritime.layers';

const HELSINKI: BBox = [22, 59, 28, 61];
const KIEL: BBox = [10.05, 54.28, 10.22, 54.38];
const BLOCK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>cf-chl</body></html>';
const PORTS = sample('portwatch_ports.json');
const MARINE = sample('open-meteo_marine.json');

const byId = (id: string) => layers.find((l) => l.id === id)!;
let locations: unknown = ALL_LOCATIONS;
const net = (req: NetRequest) => {
  if (req.url.endsWith('/ais/v1/locations')) return netResponse(locations);
  if (req.url.endsWith('/ais/v1/vessels')) return netResponse(ALL_STATICS);
  if (req.url.includes('arcgis.com')) return netResponse({ ...PORTS, exceededTransferLimit: false });
  if (req.url.includes('marine-api')) {
    const n = new URL(req.url).searchParams.get('latitude')!.split(',').length;
    // ein Punkt ohne Modellwert (an Land), alle anderen wie die Probe
    return netResponse(Array.from({ length: n }, (_, i) => (i === 3 ? { ...MARINE, current: { ...MARINE.current, wave_height: null, wave_direction: null } } : MARINE)));
  }
  return netResponse('');
};
const load = (l: LayerDef, bbox: BBox = HELSINKI, zoom = 7) => l.load!({ bbox, zoom, from: 0, to: Date.now(), live: true, signal: new AbortController().signal });
const ids = (items: GeoItem[]) => items.map((i) => i.id).sort();
const fetchCount = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').length;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  rpc.mockReset();
  rpc.mockImplementation(rpcMock({ 'net.fetch': net, 'traffic.record_maritime': ({ rows }) => ({ count: rows.length }) }));
  resetCore(sources);
  resetFeed();
  setPortIndex(null);
  locations = ALL_LOCATIONS;
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useMap.setState({ bbox: HELSINKI, zoom: 7, ready: true, preset: '24h', playhead: null });
});
afterEach(() => vi.useRealTimers());

describe('Ebenen aus 07.4', () => {
  it('alle 14 Ebenen aus 07.4 und der Seegang sind da und beschrieben', () => {
    expect(layers.map((l) => l.de)).toEqual([
      'Live-Schiffsverkehr', 'Frachtschiffe', 'Containerschiffe', 'Tanker', 'Passagierschiffe', 'Kreuzfahrtschiffe', 'Fähren', 'Fischereifahrzeuge',
      'Segelboote', 'Häfen', 'Öffentliche Schifffahrtsrouten', 'Schiffsdichte live (Finnland)', 'Veröffentlichte Seeunfälle', 'Hafenstatistiken', 'Seegang',
    ]);
    for (const l of layers) {
      expect(l.category).toBe('maritime');
      expect(l.coverage.de && l.description.de && l.description.en, l.id).toBeTruthy();
      expect(!!(l.load || l.raster || l.blocked), l.id).toBe(true);
    }
  });
  it('Schiffs-Ebenen ohne Clustering, mit Inspektor und Intervall aus der Einstellung', () => {
    for (const id of ['maritime-live', 'maritime-cargo', 'maritime-tanker', 'maritime-passenger', 'maritime-fishing', 'maritime-sailing']) {
      expect(byId(id)).toMatchObject({ render: 'point', cluster: false, inspector: 'vessel', refreshSec: 60, sourceIds: ['digitraffic-ais'] });
    }
    useSettings.setState({ values: { ...DEFAULTS, 'maritime.refreshSec': 120 }, loaded: true });
    expect(byId('maritime-live').refreshSec).toBe(120);
  });
  it('was AIS nicht unterscheidet und Seeunfälle: Grund statt Daten, kein Abruf', () => {
    expect(byId('maritime-container').blocked!()!.de).toMatch(/Nicht unterscheidbar.*70–79.*„Frachtschiffe"/);
    expect(byId('maritime-cruise').blocked!()!.de).toMatch(/Nicht unterscheidbar.*60–69.*„Passagierschiffe"/);
    expect(byId('maritime-ferries').blocked!()!.de).toMatch(/Fähren.*„Passagierschiffe"/);
    expect(byId('maritime-casualties').blocked!()!.de).toMatch(/Keine geprüfte freie Quelle/);
    for (const id of ['maritime-container', 'maritime-cruise', 'maritime-ferries', 'maritime-casualties']) expect(byId(id).load, id).toBeUndefined();
  });
});

describe('Abdeckung und sichtbare Karte als Sperrgrund', () => {
  it('Karte unsichtbar: kein Abruf', () => {
    useMap.setState({ ready: false });
    expect(vesselGate()).toBe(HIDDEN_NOTE);
  });
  it('Kiel: keine nativen Daten, Verweis auf die Einbettung; Helsinki: frei', () => {
    useMap.setState({ bbox: KIEL, zoom: 12 });
    expect(byId('maritime-live').blocked!()!.de).toMatch(/Keine nativen AIS-Daten.*VesselFinder.*Kieler Förde/);
    expect(byId('maritime-density').blocked!()).not.toBeNull();
    useMap.setState({ bbox: HELSINKI, zoom: 7 });
    expect(byId('maritime-live').blocked!()).toBeNull();
    // Referenzdaten hängen nicht an der AIS-Abdeckung
    useMap.setState({ bbox: KIEL, zoom: 12 });
    expect(byId('maritime-ports').blocked).toBeUndefined();
  });
});

describe('Schiffe auf der Karte', () => {
  it('Symbol, Drehung nach Kurs, Fortschreibung, Farbe je Typ, Flagge abgeleitet', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const items = await load(byId('maritime-live'));
    expect(items).toHaveLength(9);
    const finnmaid = items.find((i) => i.id === 'digitraffic-ais:230982000')!;
    expect(finnmaid).toMatchObject({
      title: 'FINNMAID', lat: 60.1, lon: 24.95, category: 'passenger', status: 'underway', country: 'FI', color: 'var(--series-2)',
      sourceName: 'Digitraffic (Fintraffic)', layerId: 'maritime-live', eventTime: NOW - 30_000,
    });
    expect(finnmaid.summary).toBe('Passagierschiff · 18,5 kn · 200° · → DE TRAVEMUNDE');
    expect(finnmaid.props).toMatchObject({ icon: 'ship', heading: 200, extrapolate: true, estimated: false, positionAt: NOW - 30_000, mmsi: '230982000', imo: '9319466', flagDerived: true });
    expect(finnmaid.props!.speedMs).toBeCloseTo(18.5 * 0.514444, 3);
    // festgemacht: Drehung nach Vorausrichtung, keine Fortschreibung
    const moored = items.find((i) => i.id === 'digitraffic-ais:276861000')!;
    expect(moored.props).toMatchObject({ heading: 15, extrapolate: false, estimated: false });
    expect(moored.title).toBe('MMSI 276861000');
    // 101 min vor Anker: veraltet gekennzeichnet
    const old = items.find((i) => i.id === 'digitraffic-ais:538012078')!;
    expect(old).toMatchObject({ status: 'outdated', props: { estimated: true, outdated: true } });
    expect(old.summary).toMatch(/Position vor 101 min/);
    for (const i of items) expect(isIconName(i.props!.icon), String(i.props!.icon)).toBe(true);
  });
  it('als militärisch gekennzeichnete Schiffe erscheinen in keiner Ebene', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    for (const l of layers.filter((x) => x.load && x.sourceIds.includes('digitraffic-ais'))) {
      const items = await load(l);
      expect(items.some((i) => i.id.includes('211999001')), l.id).toBe(false);
    }
  });
  it('Fachebenen und Kategorienfilter', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    expect(ids(await load(byId('maritime-cargo')))).toEqual(['digitraffic-ais:246457000', 'digitraffic-ais:636023939']);
    expect(ids(await load(byId('maritime-tanker')))).toEqual(['digitraffic-ais:230999002']);
    expect(ids(await load(byId('maritime-passenger')))).toEqual(['digitraffic-ais:230982000']);
    expect(ids(await load(byId('maritime-fishing')))).toEqual(['digitraffic-ais:230999004']);
    expect(ids(await load(byId('maritime-sailing')))).toEqual(['digitraffic-ais:230999003']);
    useSettings.setState({ values: { ...DEFAULTS, 'maritime.categories': ['tanker', 'fishing'] }, loaded: true });
    expect(ids(await load(byId('maritime-live')))).toEqual(['digitraffic-ais:230999002', 'digitraffic-ais:230999004']);
    expect(fetchCount()).toBe(2);
  });
  it('Verkehrsdichte aus demselben Abruf, Zählung je Zelle', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    await load(byId('maritime-live'));
    const before = fetchCount();
    const cells = await load(byId('maritime-density'), HELSINKI, 6);
    expect(fetchCount()).toBe(before);
    expect(cells.reduce((n, c) => n + (c.value ?? 0), 0)).toBe(9);
    expect(cells.every((c) => c.id.startsWith('digitraffic-ais:cell:0.5:'))).toBe(true);
  });
});

describe('Dubletten zwischen verwandten Ebenen (Laufzeit)', () => {
  let stop = () => {};
  afterEach(() => { stop(); });
  const run = async (active: string[], bbox: BBox) => {
    vi.useFakeTimers({ now: NOW });
    useMap.setState({ bbox, zoom: 7, ready: true });
    register('layers', layers);
    useSettings.setState({ values: { ...DEFAULTS, 'map.layersInitialised': true, 'map.activeLayers': active }, loaded: true });
    stop = startLayerRuntime();
    await vi.advanceTimersByTimeAsync(10);
  };
  it('Fachebenen behalten ihre Schiffe, Live-Schiffsverkehr zeigt den Rest; ein Abruf für alle', async () => {
    await run(['maritime-live', 'maritime-cargo', 'maritime-passenger'], HELSINKI);
    expect(getLayer('maritime-cargo')).toMatchObject({ status: 'ok', total: 2 });
    expect(getLayer('maritime-passenger')).toMatchObject({ status: 'ok', total: 1 });
    expect(getLayer('maritime-live')).toMatchObject({ status: 'ok', total: 6 });
    const all = [...getLayer('maritime-live').items, ...getLayer('maritime-cargo').items, ...getLayer('maritime-passenger').items].map((i) => i.id);
    expect(new Set(all).size).toBe(all.length);
    expect(fetchCount()).toBe(2);
  });
  it('Kiel: Zustand „gesperrt" mit Grund, kein Abruf; nicht unterscheidbare Ebenen nennen ihren Grund', async () => {
    await run(['maritime-live', 'maritime-container', 'maritime-ports'], KIEL);
    expect(getLayer('maritime-live')).toMatchObject({ status: 'blocked', total: 0, note: { de: expect.stringMatching(/Keine nativen AIS-Daten/) } });
    expect(getLayer('maritime-container')).toMatchObject({ status: 'blocked', note: { de: expect.stringMatching(/Nicht unterscheidbar/) } });
    expect(getLayer('maritime-ports')).toMatchObject({ status: 'ok', total: 1 });
    expect(rpc.mock.calls.filter(([c, a]) => c === 'net.fetch' && String((a as NetRequest).url).includes('digitraffic'))).toHaveLength(0);
  });
  it('Abruf fehlgeschlagen (error) und keine Treffer (empty) bleiben getrennt', async () => {
    rpc.mockImplementation(rpcMock({ 'net.fetch': () => { throw new CoreError({ code: 'http_status', message: '503', detail: { status: 503, body: '' } }); } }));
    await run(['maritime-live'], HELSINKI);
    expect(getLayer('maritime-live')).toMatchObject({ status: 'error', error: { kind: 'http' } });
    stop();
    resetFeed();
    rpc.mockImplementation(rpcMock({ 'net.fetch': net }));
    locations = { ...ALL_LOCATIONS, features: [] };
    await run(['maritime-live'], HELSINKI);
    expect(getLayer('maritime-live')).toMatchObject({ status: 'empty', total: 0 });
  });
});

describe('Häfen, Hafenstatistik, Routen, Seegang', () => {
  it('Häfen und Hafenstatistik aus PortWatch, mit getrennten Kennungen', async () => {
    const ports = await load(byId('maritime-ports'), KIEL, 12);
    expect(ports).toHaveLength(1);
    expect(ports[0]).toMatchObject({ id: 'imf-portwatch:port1325', title: 'Tsuruga', country: 'JP', value: 529, props: { icon: 'anchor', locode: 'JPTRG' } });
    expect(ports[0].summary).toBe('Japan · JPTRG · 529 Anläufe (PortWatch)');
    const stats = await load(byId('maritime-port-stats'));
    expect(stats[0]).toMatchObject({ id: 'imf-portwatch:calls:port1325', value: 529, title: 'Tsuruga: 529 Anläufe' });
    expect(stats[0].summary).toBe('Container 77 · Massengut 96 · Stückgut 115 · Ro-Ro 187 · Tanker 54');
    expect(byId('maritime-port-stats')).toMatchObject({ render: 'heat', timeless: true });
  });
  it('Seezeichen als Kacheln von OpenSeaMap, ohne Abruf über den Kern', async () => {
    const spec = await byId('maritime-routes').raster!({ live: true, to: Date.now() });
    expect(spec).toMatchObject({ tiles: ['https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png'], minzoom: 6, maxzoom: 18, attribution: '© OpenSeaMap contributors' });
    expect(fetchCount()).toBe(0);
  });
  it('Seegang an 18 Punkten, ein Abruf; Punkte ohne Modellwert entfallen', async () => {
    const items = await load(byId('maritime-weather'));
    expect(items).toHaveLength(17);
    expect(fetchCount()).toBe(1);
    expect(items[0]).toMatchObject({ id: 'open-meteo-marine:german-bight', title: 'Deutsche Bucht (Helgoland): 0,8 m', value: 0.82, unit: 'm', severity: 0, eventTime: Date.UTC(2026, 11, 17, 20, 45) });
    expect(items[0].summary).toBe('Wellenhöhe 0,8 m · Wellenrichtung 270° · Modellwert');
  });
});

/** Sperrseite mit HTTP 200 und leere Antwort erreichen jede ladende Ebene als Fehler, nie als „keine Treffer" */
describe.each(layers.filter((l) => l.load).map((l) => [l.id, l] as const))('%s', (_, layer) => {
  it('Sperrseite', async () => {
    rpc.mockImplementation(rpcMock({ 'net.fetch': () => netResponse(BLOCK) }));
    await expect(load(layer)).rejects.toMatchObject({ name: 'SourceError', kind: 'blocked' });
  });
  it('leere Antwort', async () => {
    rpc.mockImplementation(rpcMock({ 'net.fetch': () => { throw new CoreError({ code: 'invalid', message: 'empty', detail: { reason: 'empty' } }); } }));
    await expect(load(layer)).rejects.toMatchObject({ name: 'SourceError', kind: 'bad_payload' });
  });
});
