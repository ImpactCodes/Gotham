/** Ebenen Wirtschaft und Infrastruktur (07.6): Daten aus den Proben, Gründe statt erfundener Daten, Dubletten der Hafen-Ebenen, Fehlerarten. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { getLayer, setLayer, startLayerRuntime } from '@/core/layer-runtime';
import { register } from '@/core/registry-store';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { loadSources } from '@/core/source';
import { useMap } from '@/core/store';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import type { BBox, GeoItem, LayerDef } from '@/core/types';
import { BLOCK, SAMPLE_NOW, sample } from '@/modules/economy/logic/fixtures.test-util';
import { outageItems, outages, outageWindow, powerSupplySnapshot } from '@/modules/economy/logic';
import { powerSnapshot } from '@/modules/economy/logic/layers';
import { isIconName } from '@/modules/map/logic/icons';
import { setPortIndex } from '@/modules/maritime/logic/ports';
import energy from '@/sources/energy.source';
import internet from '@/sources/internet.source';
import maritimeSources from '@/sources/maritime.source';
import markets from '@/sources/markets.source';
import statistics from '@/sources/statistics.source';
import trade from '@/sources/trade.source';
import layers from './infrastructure.layers';
import maritimeLayers from './maritime.layers';

const SOURCES = [...markets, ...energy, ...statistics, ...internet, ...trade, ...maritimeSources];
const WORLD: BBox = [-180, -85, 180, 85];
const byId = (id: string) => layers.find((l) => l.id === id)!;
const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);
const load = (l: LayerDef, from = SAMPLE_NOW - 86_400_000) => l.load!({ bbox: WORLD, zoom: 2, from, to: SAMPLE_NOW, live: true, signal: new AbortController().signal });
const PNG = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13));

/** Erzeugung und Last zu den Zeitpunkten der Probe; die Zahlen außer „Cross border electricity trading" sind erfundene Testwerte */
const POWER = (() => {
  const p = sample('energycharts_public_power.json');
  return {
    ...p, production_types: [
      ...p.production_types,
      { name: 'Load', data: [55000, 56000, null] }, { name: 'Residual load', data: [30000, 30500, null] },
      { name: 'Renewable share of load', data: [45, 46, null] }, { name: 'Wind onshore', data: [20000, 21000, null] }, { name: 'Solar', data: [0, 0, null] },
    ],
  };
})();

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore(SOURCES);
  setPortIndex(null);
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useMap.setState({ bbox: WORLD, zoom: 2, ready: true, preset: '24h', playhead: null });
});
afterEach(() => vi.useRealTimers());

describe('Ebenen aus 07.6', () => {
  it('alle zehn Punkte sind da, beschrieben, standardmäßig aus', () => {
    expect(layers.map((l) => l.de)).toEqual([
      'Wirtschaftszentren (Länder nach BIP)', 'Industriegebiete', 'Handelshäfen', 'Internationale Handelswege', 'Energieinfrastruktur (aggregiert)',
      'Energieversorgungslage', 'Internetstörungen', 'Internetausfälle (Cloudflare Radar)', 'Stromversorgungslage', 'Internationale Handelsengpässe',
      'Öffentliche Verkehrsverbindungen (Schiene)',
    ]);
    for (const l of layers) {
      expect(l.category, l.id).toBe('infrastructure');
      expect(l.defaultOn, l.id).toBe(false);
      expect(l.coverage.de && l.description.de && l.description.en, l.id).toBeTruthy();
      expect(!!(l.load || l.raster || l.blocked), l.id).toBe(true);
      for (const s of l.sourceIds) expect(SOURCES.some((d) => d.id === s), `${l.id}: ${s}`).toBe(true);
    }
    expect(new Set(layers.map((l) => l.id)).size).toBe(layers.length);
  });
  it('ohne freie, geprüfte Quelle: Grund statt Daten, kein Abruf', () => {
    for (const [id, pattern] of [['industrial-areas', /landuse=industrial/], ['trade-routes', /Keine geprüfte freie Quelle/], ['energy-supply', /AGSI/]] as const) {
      const l = byId(id);
      expect(l.load, id).toBeUndefined();
      expect(l.blocked!()!.de, id).toMatch(pattern);
    }
    expect(fetches()).toHaveLength(0);
  });
  it('Energieinfrastruktur nur aggregiert; Länderwerte als solche gekennzeichnet', () => {
    expect(byId('energy-infrastructure').description.de).toMatch(/Nur Summen je Land, keine einzelnen Anlagen/);
    for (const id of ['economic-centers', 'internet-outages', 'power-supply']) expect(byId(id).description.de, id).toMatch(/Landesmittelpunkt|Mittelpunkt des Landes|Deutschland/);
  });
});

describe('Laden aus den Proben', () => {
  it('Wirtschaftszentren: BIP je Land, Ländergruppen entfallen, Rang', async () => {
    const wb = sample('worldbank.json');
    const world = { ...wb[1][0], country: { id: '1W', value: 'World' }, countryiso3code: 'WLD', value: 1.1e14 };
    core({ 'net.fetch': () => netResponse([{ ...wb[0], pages: 1 }, [world, ...wb[1]]]) });
    const items = await load(byId('economic-centers'));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 'worldbank:gdp:DE', title: 'Deutschland', value: 5050922925047.05, country: 'DE', props: { year: '2025', rank: 1, precision: 'country' } });
    expect(items[0].summary).toBe('BIP 5,05 Bio. US-$ (2025, Rang 1) · Länderwert am Landesmittelpunkt');
    expect(isIconName(items[0].props!.icon)).toBe(true);
  });
  it('Handelshäfen: PortWatch-Probe, dieselbe Kennung wie die Hafen-Ebene der Schifffahrt', async () => {
    core({ 'net.fetch': () => netResponse({ ...sample('portwatch_ports.json'), exceededTransferLimit: false }) });
    const [port] = await load(byId('trade-ports'));
    expect(port).toMatchObject({ id: 'imf-portwatch:port1325', title: 'Tsuruga', value: 529, country: 'JP', props: { cargoCalls: 529, locode: 'JPTRG' } });
    expect(port.summary).toBe('Japan · JPTRG · 529 Frachtanläufe · Anteil am Seeimport des Landes 0,42 % · am Seeexport 0,09 %');
    const [maritimePort] = await maritimeLayers.find((l) => l.id === 'maritime-ports')!.load!({ bbox: WORLD, zoom: 2, from: 0, to: SAMPLE_NOW, live: true, signal: new AbortController().signal });
    expect(maritimePort.id).toBe(port.id);
    expect(byId('trade-ports').relatedTo).toEqual(['maritime-ports']);
    // ein Abruf für beide Ebenen
    expect(fetches()).toHaveLength(1);
  });
  it('Energieinfrastruktur: Summen je Land aus der Kraftwerksliste', async () => {
    const csv = 'country,country_long,name,gppd_idnr,capacity_mw,latitude,longitude,primary_fuel,year_of_capacity_data\nDEU,Germany,A,X1,600,52,10,Coal,2019\nDEU,Germany,B,X2,400,51,9,Wind,2019\nFRA,France,C,X3,1200,48,2,Nuclear,2019\nXXX,Nowhere,D,X4,5,0,0,Gas,\n';
    core({ 'net.fetch': () => netResponse(csv) });
    const items = await load(byId('energy-infrastructure'));
    expect(items.map((i) => [i.id, i.value])).toEqual([['wri-gppd:FRA', 1200], ['wri-gppd:DEU', 1000]]);
    const de = items.find((i) => i.country === 'DE')!;
    expect(de.summary).toBe('1,0 GW in 2 erfassten Kraftwerken · Kohle 60 %, Wind 40 % · Stand 2019 (WRI, nicht mehr gepflegt)');
    expect(de.props).toMatchObject({ aggregated: true, plants: 2, byFuelMw: { Coal: 600, Wind: 400 } });
    expect(JSON.stringify(items)).not.toMatch(/X1|"latitude"/);
  });
  it('Stromversorgungslage: letzte Viertelstunde mit Last, Nettoexport aus dem Handelssaldo der Probe, Ampel', async () => {
    core({ 'net.fetch': (req) => netResponse(req.url.includes('/signal') ? sample('energycharts_signal.json') : POWER, { fetchedAt: SAMPLE_NOW }) });
    vi.useFakeTimers({ now: SAMPLE_NOW, toFake: ['Date'] });
    const [item] = await load(byId('power-supply'));
    expect(item).toMatchObject({ id: 'energy-charts:power:DE', country: 'DE', value: 56000, eventTime: 1797290100000 });
    expect(item.summary).toMatch(/^Last 56,0 GW · Erneuerbare 46 % der Last · Nettoexport 10,1 GW · Ökostrom-Ampel grün · Stand /);
    expect(item.props).toMatchObject({ crossBorderMw: -10091.8, generationMw: { 'Wind onshore': 21000, Solar: 0 }, signalNote: expect.stringMatching(/nicht die Versorgungssicherheit/) });
    expect(Object.keys(item.props!.generationMw as object)).not.toContain('Hydro pumped storage consumption');
  });
  it('Stromversorgungslage: Ampel nicht abrufbar wird im Objekt genannt; ohne Werte keine Treffer', async () => {
    core({ 'net.fetch': (req) => (req.url.includes('/signal') ? (() => { throw new CoreError({ code: 'http_status', message: '502', detail: { status: 502, body: '' } }); })() : netResponse(POWER)) });
    vi.useFakeTimers({ now: SAMPLE_NOW, toFake: ['Date'] });
    const [item] = await load(byId('power-supply'));
    expect(item.summary).toMatch(/Ökostrom-Ampel nicht abrufbar$/);
    expect(item.props!.signalError).toMatch(/502/);
    expect(powerSnapshot({ times: [], types: {}, deprecated: false }, null, 'DE')).toBeNull();
  });
  it('Internetstörungen: IODA-Probe je Land, andauernd gegenüber der Abrufzeit, Fenster aus der Zeitleiste', async () => {
    core({ 'net.fetch': () => netResponse(sample('ioda_events.json'), { fetchedAt: SAMPLE_NOW }) });
    const items = await load(byId('internet-outages'), SAMPLE_NOW - 3 * 86_400_000);
    expect(items.map((i) => [i.id, i.status, i.severity])).toEqual([['ioda:BW:1796328000', 'ongoing', 2], ['ioda:PF:1796329800', 'ongoing', 2]]);
    expect(items[0]).toMatchObject({ title: 'Internetstörung: Botsuana', eventTime: 1796328000000, props: { datasources: ['bgp'], precision: 'country' } });
    expect(items[0].summary).toMatch(/erkannt über BGP-Routen · statistische Auffälligkeit, keine bestätigte Abschaltung$/);
    const u = new URL(fetches()[0].url);
    expect(Number(u.searchParams.get('until')) - Number(u.searchParams.get('from'))).toBeGreaterThan(3 * 86_400 - 1200);
  });
  it('ohne Kartenebene (Wunsch U10): powerSupplySnapshot und outages(from, to) liefern dieselben Daten wie die Ebenen', async () => {
    vi.useFakeTimers({ now: SAMPLE_NOW, toFake: ['Date'] });
    core({ 'net.fetch': (req) => netResponse(req.url.includes('/signal') ? sample('energycharts_signal.json') : req.url.includes('ioda') ? sample('ioda_events.json') : POWER, { fetchedAt: SAMPLE_NOW }) });
    const p = await powerSupplySnapshot();
    expect(p).toMatchObject({ fetchedAt: SAMPLE_NOW, stale: false, signalError: null, snapshot: { country: 'DE', loadMw: 56000, crossBorderMw: -10091.8, at: 1797290100000 } });
    const o = await outages(SAMPLE_NOW - 30 * 86_400_000, SAMPLE_NOW + 86_400_000);
    // höchstens sieben Tage, nicht in die Zukunft
    expect([o.to, o.to - o.from]).toEqual([SAMPLE_NOW, 7 * 86_400_000]);
    expect(o.events.map((e) => e.country)).toEqual(['BW', 'PF']);
    // Darstellung ohne Ebene: dieselben Objekte wie die Ebene, über den öffentlichen Index
    expect(outageItems(o.events, o.fetchedAt).map((i) => [i.layerId, i.country])).toEqual([['internet-outages', 'BW'], ['internet-outages', 'PF']]);
    expect(outageWindow(SAMPLE_NOW - 60_000, SAMPLE_NOW, SAMPLE_NOW)).toEqual({ from: SAMPLE_NOW - 3_600_000, to: SAMPLE_NOW });
    // Ampel nicht abrufbar: der Rest gilt, Grund genannt
    core({ 'net.fetch': (req) => (req.url.includes('/signal') ? (() => { throw new CoreError({ code: 'http_status', message: '502', detail: { status: 502, body: '' } }); })() : netResponse(POWER)) });
    expect((await powerSupplySnapshot({ now: SAMPLE_NOW })).signalError).toMatch(/502/);
  });
  it('Cloudflare Radar: ohne Schlüssel Grund statt Abruf; mit Schlüssel Ausfälle je Land', async () => {
    await loadSources();
    expect(byId('internet-outages-radar').blocked!()!.de).toMatch(/Schlüssel fehlt.*„cloudflare"/);
    core({
      'secrets.status': () => [{ name: 'cloudflare', present: true, hint: null, hosts: [] }],
      'repo.list': ({ table }) => (table === 'sources' ? [{ id: 'cloudflare-radar', enabled: 1 }] : []),
      'net.fetch': () => netResponse({ success: true, errors: [], result: { annotations: [{ id: 'x1', startDate: '2026-12-16T10:00:00Z', endDate: null, locations: ['IR', 'IQ'], outage: { outageCause: 'GOVERNMENT_DIRECTED', outageType: 'NATIONWIDE' } }] } }),
    });
    resetCore(SOURCES);
    await loadSources();
    expect(byId('internet-outages-radar').blocked!()).toBeNull();
    const items = await load(byId('internet-outages-radar'));
    expect(items.map((i) => i.id)).toEqual(['cloudflare-radar:x1:IR', 'cloudflare-radar:x1:IQ']);
    expect(items[0]).toMatchObject({ status: 'ongoing', severity: 2, props: { cause: 'GOVERNMENT_DIRECTED' } });
  });
  it('Handelsengpässe: Probe mit einem Tag, Veränderung nur bei vollständigen Wochen (14 Testtage)', async () => {
    const dc = sample('portwatch_dc.json');
    core({ 'net.fetch': (req) => netResponse(req.url.includes('chokepoints_database') ? sample('portwatch_chdb.json') : dc) });
    let items = await load(byId('trade-chokepoints'));
    expect(items.map((i) => [i.id, i.value])).toEqual([['imf-portwatch:chokepoint1', 37], ['imf-portwatch:chokepoint2', 27]]);
    expect(items[0].summary).toBe('Ø 37,0 Durchfahrten/Tag in den 7 Tagen bis 2026-12-13 · keine Veränderung berechnet (Tage mit Wert: 1 und 0 von 7)');
    // erfundene Testtage: 7 Tage mit 30, danach 7 Tage mit 36 Durchfahrten
    const base = dc.features[0].attributes;
    const days = Array.from({ length: 14 }, (_, i) => ({ attributes: { ...base, date: `2026-12-${String(i + 1).padStart(2, '0')}`, n_total: i < 7 ? 30 : 36 } }));
    core({ 'net.fetch': (req) => netResponse(req.url.includes('chokepoints_database') ? sample('portwatch_chdb.json') : { ...dc, features: days }) });
    items = await load(byId('trade-chokepoints'));
    expect(items[0].props).toMatchObject({ avg7: 36, prev7: 30, changePct: 20, latestDate: '2026-12-14' });
    expect(items[0].summary).toBe('Ø 36,0 Durchfahrten/Tag in den 7 Tagen bis 2026-12-14 · +20,0 % gegenüber den 7 Tagen davor');
    expect(items[1].summary).toBe('keine Tageswerte im Abruf');
  });
  it('Schienennetz: Kachel geprüft, sonst Fehler mit Grund statt leerer Kacheln', async () => {
    core({ 'net.fetch': () => netResponse(PNG) });
    const spec = await byId('public-transport').raster!({ live: true, to: SAMPLE_NOW });
    expect(spec).toMatchObject({ tiles: ['https://tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png'], attribution: expect.stringMatching(/OpenRailwayMap/) });
    core({ 'net.fetch': () => netResponse(btoa(BLOCK)) });
    resetCore(SOURCES);
    await expect(byId('public-transport').raster!({ live: true, to: SAMPLE_NOW })).rejects.toMatchObject({ kind: 'blocked' });
  });
});

describe('Laufzeit: Dubletten, Fehler und keine Treffer', () => {
  let stop = () => {};
  afterEach(() => stop());
  const run = async (active: string[]) => {
    vi.useFakeTimers({ now: SAMPLE_NOW });
    register('layers', [...maritimeLayers, ...layers]);
    useSettings.setState({ values: { ...DEFAULTS, 'map.layersInitialised': true, 'map.activeLayers': active }, loaded: true });
    stop = startLayerRuntime();
    await vi.advanceTimersByTimeAsync(10);
  };
  it('Hafen-Ebenen: ein Hafen erscheint nur einmal; ohne „Häfen" zeigen ihn die Handelshäfen', async () => {
    core({ 'net.fetch': () => netResponse({ ...sample('portwatch_ports.json'), exceededTransferLimit: false }) });
    await run(['maritime-ports', 'trade-ports']);
    expect(getLayer('maritime-ports')).toMatchObject({ status: 'ok', total: 1 });
    expect(getLayer('trade-ports')).toMatchObject({ status: 'empty', total: 0 });
    const ids: string[] = [...getLayer('maritime-ports').items, ...getLayer('trade-ports').items].map((i: GeoItem) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    setLayer('maritime-ports', false);
    await vi.advanceTimersByTimeAsync(10);
    expect(getLayer('trade-ports')).toMatchObject({ status: 'ok', total: 1 });
  });
  it('Abruf fehlgeschlagen (error) und keine Treffer (empty) bleiben getrennt; gesperrte Ebene ohne Abruf', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'http_status', message: '503', detail: { status: 503, body: '' } }); } });
    await run(['internet-outages', 'industrial-areas']);
    expect(getLayer('internet-outages')).toMatchObject({ status: 'error', error: { kind: 'http' } });
    expect(getLayer('industrial-areas')).toMatchObject({ status: 'blocked', note: { de: expect.stringMatching(/OpenStreetMap/) } });
    stop();
    core({ 'net.fetch': () => netResponse({ ...sample('ioda_events.json'), data: [] }) });
    await run(['internet-outages']);
    expect(getLayer('internet-outages')).toMatchObject({ status: 'empty', total: 0 });
    expect(fetches().every((f) => !f.url.includes('openstreetmap'))).toBe(true);
  });
});
