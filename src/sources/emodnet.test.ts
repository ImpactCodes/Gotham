/** EMODnet Human Activities (SEA2): Adressen, Auswertung gegen gekürzte echte Antworten vom 18.12.2026, Fehlerarten. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { testSource } from '@/core/source';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import { DENSITY_LEGEND } from '@/modules/maritime/logic/emodnet';
import {
  aggregatePorts, datePart, readDensityCapabilities, readFeatures, readLegend, readPlatform, readPortRow, readWindFarm, readWreck,
} from '@/modules/maritime/logic/emodnet-parse';
import sources, { densityTiles, EMODNET_SOURCE, featureUrl, fetchDensityInfo, fetchFeatures, probeDensityTile } from './emodnet.source';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const json = (f: string) => JSON.parse(sample(f));
const BLOCK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div id="cf-chl">x</div></body></html>';
const PNG = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13));

const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);
const kindOf = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.kind);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore(sources);
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Definition', () => {
  it('eine freie Quelle mit Lizenz CC BY 4.0 und ehrlichem Datenstand', () => {
    expect(sources.map((s) => s.id)).toEqual([EMODNET_SOURCE]);
    const [d] = sources;
    expect(d).toMatchObject({ access: 'free', category: 'maritime', license: 'CC BY 4.0', attribution: 'EMODnet Human Activities (CC BY 4.0)' });
    expect(d.accessNote!.de).toMatch(/Keine Live-Daten.*Jahresmittel.*Eurostat.*Open Government Licence/);
  });
  it('Verbindungstest zählt die Windparkflächen mit einem kleinen Abruf', async () => {
    core({ 'net.fetch': () => netResponse({ ...json('emodnet_wfs_windfarmspoly.json'), numberMatched: 600 }) });
    expect(await testSource(EMODNET_SOURCE)).toMatchObject({ ok: true, count: 600, message: 'Dienst antwortet: 600 Windparkflächen' });
    expect(fetches()[0].url).toContain('count=1');
    expect(fetches()[0].cacheTtlSec).toBe(0);
  });
});

describe('Adressen', () => {
  it('WFS: GeoJSON in Länge/Breite, Felder, Ausschnitt oder Filter', () => {
    expect(featureUrl('wwshipwrecks', { bbox: [9.5, 54, 11.5, 55], properties: ['wreck_id', 'the_geom'], count: 5000 })).toBe(
      'https://ows.emodnet-humanactivities.eu/wfs?service=WFS&version=2.0.0&request=GetFeature&typeNames=emodnet%3Awwshipwrecks&outputFormat=application%2Fjson'
      + '&srsName=CRS%3A84&count=5000&propertyName=wreck_id%2Cthe_geom&bbox=9.5%2C54%2C11.5%2C55%2CCRS%3A84',
    );
    expect(featureUrl('portvesselsbytype', { cql: "vesseltype='Total' AND year>=2023" })).toContain('cql_filter=vesseltype%3D\'Total\'%20AND%20year%3E%3D2023');
    expect(() => featureUrl('x', { bbox: [0, 0, 1, 1], cql: 'a=1' })).toThrow(RangeError);
  });
  it('WMS: Kachelvorlage mit festem Jahrgang und {bbox-epsg-3857}', () => {
    expect(densityTiles(2023)).toBe(
      'https://ows.emodnet-humanactivities.eu/wms?service=WMS&version=1.3.0&request=GetMap&layers=vesseldensity_allavg&styles=&format=image/png'
      + '&transparent=true&width=256&height=256&crs=EPSG:3857&time=2023-01-01T00:00:00.000Z&bbox={bbox-epsg-3857}',
    );
  });
});

describe('Auswertung der Proben', () => {
  it('Dichte: Jahrgänge 2017–2024, 2024 laut Anbieter lückenhaft, gewählt 2023', () => {
    const info = readDensityCapabilities(sample('emodnet_wms_capabilities_density.xml'));
    expect(info).toMatchObject({ years: [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024], flagged: [2024], year: 2023 });
    expect(info.bounds![0]).toBeCloseTo(-87.706, 3);
    expect(info.bounds![3]).toBeCloseTo(86.8, 1);
    expect(info.abstract).toMatch(/hours per square kilometre per month/);
    expect(() => readDensityCapabilities('<ServiceExceptionReport/>')).toThrow(/GetCapabilities/);
    expect(() => readDensityCapabilities('<WMS_Capabilities><Layer><Name>other</Name></Layer></WMS_Capabilities>')).toThrow(/fehlt/);
  });
  it('Dichte: Legende des Dienstes entspricht der festen Legende der App', () => {
    expect(readLegend(json('emodnet_density_legend.json'))).toEqual(DENSITY_LEGEND.stops);
    expect(() => readLegend({ Legend: [] })).toThrow();
  });
  it('Windparks: Flächen mit Status, Leistung, Anlagen, Jahr; Punkt auf der Fläche', () => {
    const page = readFeatures(json('emodnet_wfs_windfarmspoly.json'), readWindFarm);
    expect(page.items.map((w) => [w.name, w.status, w.powerMw, w.turbines, w.startYear])).toEqual([
      ['Riffgat', 'Production', 113.4, 30, 2014], ['Alpha Ventus', 'Production', 30, 6, 2009], ['N-9.4', 'Planned', 1000, null, 2032],
      ['EnBW He Dreiht', 'Approved', 960, 64, null], ['Baltic Eagle', 'Construction', 476, 83, null],
    ]);
    const alpha = page.items[1];
    expect(alpha.geometry.type).toBe('MultiPolygon');
    expect([alpha.lat, alpha.lon]).toEqual([expect.closeTo(54.01, 1), expect.closeTo(6.6, 1)]);
    expect(page.truncated).toBe(true); // Probe gekürzt: 5 von 93 deutschen Flächen
    expect(readWindFarm({ id: 'x', geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 1]]] }, properties: {} })).toBeNull();
  });
  it('Öl- und Gasanlagen: Status, Produkt, Wassertiefe; deutsche Anlagen A6-A und Mittelplate', () => {
    const page = readFeatures(json('emodnet_wfs_platforms.json'), readPlatform);
    expect(page.items.map((p) => [p.name, p.country, p.status, p.production])).toEqual([
      ['Tyra WC', 'Denmark', 'Operational', 'Natural Gas'], ['Gorm B', 'Denmark', 'Operational', 'Crude Oil'], ['A6-A', 'Germany', 'Operational', 'Natural Gas'],
      ['A6-A', 'Germany', 'Operational', 'Natural Gas'], ['Mittelplate A', 'Germany', 'Operational', 'Crude Oil'],
    ]);
    expect(page.items[4]).toMatchObject({ validFrom: '1987-01-01', waterDepthM: 2, remarks: expect.stringMatching(/Artificial island/) });
  });
  it('Wracks: „n/a“ wird null, Datum des Untergangs, Kategorie', () => {
    const page = readFeatures(json('emodnet_wfs_wrecks.json'), readWreck);
    expect(page.items).toHaveLength(6);
    const amica = page.items.find((w) => w.name === 'AMICA')!;
    expect(amica).toMatchObject({ wreckId: '30558', type: 'yacht', status: 'dead', sunk: '1976-10-05', depthM: null, waterDepthM: 8, category: 'Dangerous wreck' });
    expect(page.items[0]).toMatchObject({ name: null, flag: null, depthM: 2.1, lat: expect.closeTo(54.42, 2) });
    expect([datePart('2014'), datePart('20151117'), datePart('19761399'), datePart('n/a')]).toEqual(['2014', '2015-11-17', null, null]);
  });
  it('Hafenstatistik: Bezugsjahr 2024, 2025 nur teilweise gemeldet', () => {
    const rows = readFeatures(json('emodnet_wfs_portvessels.json'), readPortRow).items;
    const set = aggregatePorts(rows)!;
    expect([set.year, set.partialYear]).toEqual([2024, 2025]);
    const ham = set.ports.find((p) => p.portId === 'DEHAM')!;
    expect(ham).toMatchObject({ port: 'Hamburg', country: 'DE', vessels: 6785, year: 2024 });
    expect(ham.byYear.map((y) => [y.year, y.vessels])).toEqual([[2023, 6901], [2024, 6785], [2025, 1622]]);
    expect(set.ports.map((p) => p.portId).sort()).toEqual(['DEBRV', 'DEFLF', 'DEHAM', 'DEKEL', 'DERSK', 'DKAAR']);
    // ohne Teiljahr: das jüngste Jahr
    expect(aggregatePorts(rows.filter((r) => r.year < 2025))).toMatchObject({ year: 2024, partialYear: null });
    expect(aggregatePorts([])).toBeNull();
  });
  it('keine FeatureCollection ist ein Fehler, eine leere Liste „keine Treffer“', () => {
    expect(() => readFeatures({ type: 'Feature' }, readWreck)).toThrow();
    expect(readFeatures({ type: 'FeatureCollection', features: [], numberMatched: 0 }, readWreck)).toEqual({ items: [], matched: 0, truncated: false });
  });
});

describe('Abrufe und Fehlerarten', () => {
  it('Ausnahme des WFS (HTTP 400, XML) ist ein Abruffehler', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'http_status', message: '400', detail: { status: 400, body: sample('emodnet_wfs_exception.xml') } }); } });
    expect(await kindOf(fetchFeatures('wwshipwrecks', {}, readWreck))).toBe('http');
  });
  it('WMS meldet einen falschen Jahrgang mit HTTP 200 als XML: Probekachel scheitert', async () => {
    core({ 'net.fetch': () => netResponse(btoa(sample('emodnet_wms_exception.xml'))) });
    expect(await kindOf(probeDensityTile(2030))).toBe('bad_payload');
    core({ 'net.fetch': () => netResponse(PNG) });
    expect(await kindOf(probeDensityTile(2023))).toBe('ok');
    expect(fetches().at(-1)).toMatchObject({ responseType: 'base64', url: expect.stringContaining('time=2023-01-01T00:00:00.000Z&bbox=939258.204,6887893.493,1252344.271,7200979.561') });
  });
  it.each([
    ['Sperrseite mit HTTP 200', () => netResponse(BLOCK), 'blocked'],
    ['leere Antwort', () => netResponse(''), 'bad_payload'],
    ['vom Kern gemeldete Sperre', () => { throw new CoreError({ code: 'blocked', message: 'x', detail: { status: 200 } }); }, 'blocked'],
  ] as const)('%s', async (_, answer, kind) => {
    core({ 'net.fetch': answer });
    expect(await kindOf(fetchFeatures('platforms', {}, readPlatform))).toBe(kind);
    expect(await kindOf(fetchDensityInfo())).toBe(kind);
  });
  it('429 pausiert die Quelle, kein zweiter Abruf', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'rate_limited', message: '429', detail: { status: 429, headers: { 'retry-after': '120' } } }); } });
    expect(await kindOf(fetchFeatures('platforms', {}, readPlatform))).toBe('rate_limited');
    const n = fetches().length;
    expect(await kindOf(fetchDensityInfo())).toBe('rate_limited');
    expect(fetches()).toHaveLength(n);
  });
  it('kein Schlüssel nötig, keiner gesendet', async () => {
    core({ 'net.fetch': () => netResponse(json('emodnet_wfs_platforms.json')) });
    await fetchFeatures('platforms', {}, readPlatform);
    expect(JSON.stringify(fetches())).not.toContain('{{secret:');
    expect(fetches()[0]).toMatchObject({ sourceId: EMODNET_SOURCE, expect: 'json', cacheTtlSec: 86_400 });
  });
});
