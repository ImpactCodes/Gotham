/** Ebenen der Luftfahrt (07.3): Symbole und Drehung, Sperrgründe, Dubletten, Filter und Fehlerarten. */
import { readFileSync } from 'node:fs';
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
import { setMilitaryAirfieldIndex } from '@/modules/aviation/logic/airbases';
import { buildIndex, setAirportIndex } from '@/modules/aviation/logic/airports';
import { resetFeed } from '@/modules/aviation/logic/feed';
import { HIDDEN_NOTE, militaryGate, trafficGate } from '@/modules/aviation/logic/layers';
import { resetMilitary } from '@/modules/aviation/logic/military';
import { parseOurAirports } from '@/modules/aviation/logic/parse';
import { isIconName } from '@/modules/map/logic/icons';
import sources, { clearAviationSourceCache } from '@/sources/aviation.source';
import layers from './aviation.layers';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const SAMPLE = JSON.parse(sample('adsblol_point.json'));
const MIL = JSON.parse(sample('adsblol_mil.json'));
/** Flughafenliste mit den deutschen Militärflugplätzen der Probe (echte OurAirports-Zeilen) */
const AIRBASE_CSV = sample('ourairports_airbases_de.csv');
/** Ausschnitt um die drei Flugzeuge der Probe */
const VIEW: BBox = [8.5, 53.8, 10.0, 55.3];
const BLOCK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>cf-chl</body></html>';

/** Wenige echte Flughäfen (Koordinaten aus OurAirports, gerundet), dazu die drei Zeilen der Probe */
const CSV = `${sample('ourairports_airports_head.csv').trim()}
2212,"EDDH","large_airport","Hamburg Helmut Schmidt Airport",53.630402,9.988228,53,"EU","DE","DE-HH","Hamburg","yes","EDDH","HAM","EDDH",,,,
2219,"EDHK","medium_airport","Kiel-Holtenau Airport",54.379444,10.145278,102,"EU","DE","DE-SH","Kiel","no","EDHK","KEL","EDHK",,,,
3422,"KMIA","large_airport","Miami International Airport",25.79319953918457,-80.29060363769531,8,"NA","US","US-FL","Miami","yes","KMIA","MIA","KMIA","MIA",,,
3411,"KFLL","large_airport","Fort Lauderdale Hollywood International Airport",26.072599,-80.152702,9,"NA","US","US-FL","Fort Lauderdale","yes","KFLL","FLL","KFLL","FLL",,,
3878,"KSNA","large_airport","John Wayne Orange County International Airport",33.675701,-117.867996,56,"NA","US","US-CA","Santa Ana","yes","KSNA","SNA","KSNA","SNA",,,
3632,"KLAX","large_airport","Los Angeles International Airport",33.942501,-118.407997,125,"NA","US","US-CA","Los Angeles","yes","KLAX","LAX","KLAX","LAX",,,
3486,"PHNL","large_airport","Daniel K Inouye International Airport",21.32062,-157.924228,13,"OC","US","US-HI","Honolulu","yes","PHNL","HNL","PHNL","HNL",,,
`;

const byId = (id: string) => layers.find((l) => l.id === id)!;
let body: unknown = SAMPLE;
let milBody: unknown = MIL;
let airportsCsv = CSV;
const net = (req: NetRequest) => {
  const pick = req.url.endsWith('/v2/mil') ? milBody
    : req.url.includes('adsb.lol') ? body
    : req.url.includes('query.wikidata.org') ? sample('wikidata_airbases_de.json')
    : req.url.includes('/metar') ? sample('aviationweather_metar.json')
    : req.url.includes('nasstatus') ? sample('faa_nas_status.xml')
    : req.url.includes('ourairports') ? airportsCsv : '';
  return netResponse(typeof pick === 'string' && req.responseType === 'json' ? JSON.parse(pick) : pick);
};
const load = (l: LayerDef, bbox: BBox = VIEW, zoom = 8) => l.load!({ bbox, zoom, from: 0, to: Date.now(), live: true, signal: new AbortController().signal });
const ids = (items: GeoItem[]) => items.map((i) => i.id).sort();
const settings = (p: Partial<typeof DEFAULTS> = {}) => useSettings.setState({ values: { ...DEFAULTS, ...p }, loaded: true });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  rpc.mockReset();
  rpc.mockImplementation(rpcMock({ 'net.fetch': net }));
  resetCore(sources);
  resetFeed();
  resetMilitary();
  clearAviationSourceCache();
  setAirportIndex(null);
  setMilitaryAirfieldIndex(null);
  body = SAMPLE;
  milBody = MIL;
  airportsCsv = CSV;
  settings();
  useMap.setState({ bbox: VIEW, zoom: 8, ready: true, preset: '24h', playhead: null });
});

describe('Ebenen aus 07.3 und AIR2', () => {
  it('alle elf Ebenen aus 07.3 und die drei aus AIR2 sind da und beschrieben', () => {
    expect(layers.map((l) => l.id)).toEqual([
      'aviation-live', 'aviation-passenger', 'aviation-cargo', 'aviation-helicopters', 'aviation-ga', 'aviation-military', 'aviation-drones', 'airports',
      'airfields', 'military-airfields', 'aviation-density', 'airport-delays', 'aviation-notices', 'aviation-weather',
    ]);
    for (const l of layers) {
      expect(l.category).toBe('aviation');
      expect(l.coverage.de && l.description.de && l.description.en, l.id).toBeTruthy();
      expect(l.load, l.id).toBeTypeOf('function');
      expect(isIconName(l.icon), l.id).toBe(true);
    }
  });
  it('im Ebenenmenü direkt neben den zivilen Ebenen, mit eigenem Symbol', () => {
    const order = (id: string) => byId(id).order!;
    expect(order('aviation-ga')).toBeLessThan(order('aviation-military'));
    expect(order('aviation-military')).toBeLessThan(order('aviation-drones'));
    expect(order('aviation-drones')).toBeLessThan(order('airports'));
    expect(order('airfields')).toBeLessThan(order('military-airfields'));
    expect(order('military-airfields')).toBeLessThan(order('aviation-density'));
    expect([byId('aviation-military').icon, byId('aviation-drones').icon, byId('military-airfields').icon]).toEqual(['jet', 'drone', 'airbase']);
  });
  it('Flugzeug-Ebenen ohne Clustering, mit Inspektor und Modus-Intervall', () => {
    for (const id of ['aviation-live', 'aviation-passenger', 'aviation-cargo', 'aviation-helicopters', 'aviation-ga', 'aviation-drones']) {
      expect(byId(id)).toMatchObject({ render: 'point', cluster: false, inspector: 'aircraft', bboxDependent: true, refreshSec: 30 });
    }
    expect(byId('aviation-military')).toMatchObject({ render: 'point', cluster: false, inspector: 'aircraft', bboxDependent: false, refreshSec: 30, sourceIds: ['adsblol'] });
    settings({ 'aviation.mode': 'high' });
    expect(byId('aviation-live').refreshSec).toBe(5);
    settings({ 'aviation.mode': 'custom', 'aviation.customSec': 900 });
    expect(byId('aviation-military').refreshSec).toBe(300);
  });
});

describe('Sperrgründe ohne Abruf', () => {
  it('Karte unsichtbar', () => {
    useMap.setState({ ready: false });
    expect(trafficGate()).toBe(HIDDEN_NOTE);
    expect(byId('aviation-live').blocked!()).toBe(HIDDEN_NOTE);
  });
  it('Ausschnitt größer als 250 NM', () => {
    useMap.setState({ bbox: [-25, 34, 45, 72] });
    expect(byId('aviation-cargo').blocked!()?.de).toMatch(/Ausschnitt zu groß.*250 NM/);
    expect(byId('aviation-drones').blocked!()?.de).toMatch(/Ausschnitt zu groß/);
    useMap.setState({ bbox: VIEW });
    expect(byId('aviation-cargo').blocked!()).toBeNull();
  });
  it('Militärluftfahrt: weltweit, gesperrt nur bei unsichtbarer Karte', () => {
    useMap.setState({ bbox: [-180, -85, 180, 85] });
    expect(militaryGate()).toBeNull();
    useMap.setState({ ready: false });
    expect(byId('aviation-military').blocked!()).toBe(HIDDEN_NOTE);
  });
});

describe('Flugzeuge auf der Karte', () => {
  it('Symbol je Klasse, Kurs als Drehung, Fortschreibung zwischen Abrufen', async () => {
    const items = await load(byId('aviation-live'));
    expect(ids(items)).toEqual(['adsblol:407f61', 'adsblol:45212d', 'adsblol:4cae51']);
    const ryr = items.find((i) => i.id === 'adsblol:4cae51')!;
    expect(ryr).toMatchObject({ title: 'RYR560P', lat: 54.19672, lon: 8.955311, category: 'narrow', sourceName: 'adsb.lol', status: 'airborne', layerId: 'aviation-live' });
    expect(ryr.props).toMatchObject({ icon: 'plane-narrow', heading: 44.84, extrapolate: true, estimated: false, positionAt: SAMPLE.now - 444, altBaroFt: 37000, flightLevel: 370 });
    expect(ryr.props!.speedMs).toBeCloseTo(497.8 * 0.514444, 2);
    expect(ryr.summary).toBe('B38M · FL370 · 498 kt · Squawk 5513');
    for (const i of items) expect(isIconName(i.props!.icon), String(i.props!.icon)).toBe(true);
  });
  it('als militärisch gekennzeichnete Flugzeuge erscheinen nur in „Militärluftfahrt", mit Kampfjet-Symbol', async () => {
    body = { ...SAMPLE, ac: [...SAMPLE.ac, { hex: 'ae01ce', flight: 'RCH871 ', t: 'C17', category: 'A5', dbFlags: 1, lat: 54.5, lon: 9.5, seen_pos: 1, alt_baro: 30000, gs: 400, track: 90 }] };
    vi.useFakeTimers({ now: MIL.now + 1000 });
    // erst der weltweite Abruf, eine Sekunde später der Bereichsabruf: Er ist der neuere Stand und bringt RCH871 hinzu
    await load(byId('aviation-military'));
    vi.setSystemTime(MIL.now + 2000);
    for (const l of layers.filter((x) => x.id.startsWith('aviation-') && !['aviation-weather', 'aviation-notices', 'aviation-density', 'aviation-military'].includes(x.id))) {
      const items = await load(l);
      expect(items.some((i) => i.id.includes('ae01ce')), l.id).toBe(false);
    }
    const mil = await load(byId('aviation-military'));
    vi.useRealTimers();
    expect(rpc.mock.calls.filter(([c, a]) => c === 'net.fetch' && (a as NetRequest).url.endsWith('/v2/mil'))).toHaveLength(1);
    const rch = mil.find((i) => i.id === 'adsblol:ae01ce')!;
    expect(rch).toMatchObject({ layerId: 'aviation-military', title: 'RCH871', category: 'military', summary: 'militärisch · C17 · FL300 · 400 kt', dedupeKey: 'icao24:ae01ce' });
    expect(rch.props).toMatchObject({ icon: 'jet', heading: 90, military: true, uav: false, dbFlags: 1, extrapolate: true });
    // weltweit aus /v2/mil: alle Ziele in der Luft (93 mit Position, 6 am Boden ausgeblendet), dazu das aus dem Bereichsabruf
    expect(mil).toHaveLength(93 - 6 + 1);
    expect(mil.find((i) => i.id === 'adsblol:3f551d')).toMatchObject({ title: 'GAF876', lat: 52.342667, lon: 13.379822, props: { icon: 'jet' } });
    expect(mil.find((i) => i.id === 'adsblol:ae2746')!.props!.icon).toBe('helicopter');
    for (const i of mil) expect(isIconName(i.props!.icon), String(i.props!.icon)).toBe(true);
    // Verkehrsdichte zählt alle Flugzeuge in der Luft, auch das militärische
    expect((await load(byId('aviation-density'), VIEW, 6)).reduce((n, c) => n + (c.value ?? 0), 0)).toBe(4);
  });
  it('Drohnen: B6 und Drohnenmuster im Ausschnitt, auch militärische, mit Drohnen-Symbol', async () => {
    body = {
      ...SAMPLE, ac: [...SAMPLE.ac,
        { hex: '3e0b06', flight: 'UAS1 ', category: 'B6', lat: 54.4, lon: 9.3, seen_pos: 1, alt_baro: 400, gs: 30, track: 45 },
        { hex: 'ae5420', flight: 'FORTE10 ', t: 'Q4', category: 'A3', dbFlags: 1, lat: 54.6, lon: 9.2, seen_pos: 1, alt_baro: 52000, gs: 320, track: 120 },
      ],
    };
    const drones = await load(byId('aviation-drones'));
    expect(drones.map((i) => [i.id, i.props!.icon, i.props!.military])).toEqual([['adsblol:3e0b06', 'drone', false], ['adsblol:ae5420', 'drone', true]]);
    expect(drones[1].summary).toBe('militärisch · unbemannt · Q4 · FL520 · 320 kt');
    expect((await load(byId('aviation-live'))).map((i) => i.id)).toContain('adsblol:3e0b06');
    expect((await load(byId('aviation-ga'))).map((i) => i.id)).not.toContain('adsblol:3e0b06');
  });
  it('Militärflugplätze: nur wo Wikidata und OurAirports übereinstimmen, Quelle und Lizenz je Eintrag', async () => {
    airportsCsv = AIRBASE_CSV;
    const items = await load(byId('military-airfields'));
    expect(items).toHaveLength(29);
    const jagel = items.find((i) => i.id === 'ourairports:ETNS')!;
    expect(jagel).toMatchObject({
      layerId: 'military-airfields', title: 'Fliegerhorst Schleswig', lat: 54.459301, lon: 9.51633, country: 'DE', category: 'military-airfield',
      summary: 'ETNS / WBG · Luftwaffe · Mittlerer Flughafen · Jagel', url: 'https://www.wikidata.org/wiki/Q325692', sourceId: 'wikidata-airbases',
    });
    expect(jagel.props).toMatchObject({ icon: 'airbase', evidence: 'et-prefix', wikidata: ['Q325692'] });
    expect((jagel.props!.sources as { name: string; license: string }[]).map((s) => `${s.name} ${s.license}`)).toEqual(['Wikidata CC0 1.0', 'OurAirports Public Domain']);
    for (const ident of ['ETNH', 'ETNN', 'ETSB', 'ETAR']) expect(items.some((i) => i.id === `ourairports:${ident}`), ident).toBe(true);
    expect(items.some((i) => i.id === 'ourairports:EDRB')).toBe(false); // Bitburg: heute ziviler Flugplatz
  });
  it('Fachebenen und Filter', async () => {
    body = {
      ...SAMPLE, ac: [...SAMPLE.ac,
        { hex: 'a1b2c3', flight: 'FDX5 ', t: 'B77L', category: 'A5', lat: 54.6, lon: 9.4, seen_pos: 1, alt_baro: 34000, gs: 480, track: 270 },
        { hex: '3e1234', flight: 'CHX17 ', t: 'EC45', category: 'A7', lat: 54.3, lon: 9.9, seen_pos: 1, alt_baro: 1200, gs: 110, track: 10 },
        { hex: '3d4567', flight: 'DEABC ', t: 'C172', category: 'A1', lat: 54.4, lon: 9.6, seen_pos: 1, alt_baro: 2500, gs: 95, track: 180 },
        { hex: '3c9999', flight: 'DLH2AB ', t: 'A320', category: 'A3', lat: 54.5, lon: 9.7, seen_pos: 1, alt_baro: 'ground', gs: 0 },
      ],
    };
    expect(ids(await load(byId('aviation-passenger')))).toEqual(['adsblol:407f61', 'adsblol:45212d', 'adsblol:4cae51']);
    const cargo = await load(byId('aviation-cargo'));
    expect(cargo.map((i) => [i.id, i.props!.icon])).toEqual([['adsblol:a1b2c3', 'plane-cargo']]);
    expect((await load(byId('aviation-helicopters'))).map((i) => i.props!.icon)).toEqual(['helicopter']);
    expect((await load(byId('aviation-ga'))).map((i) => [i.title, i.props!.icon])).toEqual([['DEABC', 'plane-prop']]);
    // am Boden nur mit Einstellung
    expect(ids(await load(byId('aviation-live')))).not.toContain('adsblol:3c9999');
    settings({ 'aviation.showGround': true });
    const ground = (await load(byId('aviation-live'))).find((i) => i.id === 'adsblol:3c9999')!;
    expect(ground).toMatchObject({ status: 'ground', summary: 'A320 · am Boden · 0 kt' });
    expect(ground.props!.extrapolate).toBe(false);
    // Typfilter nach Klasse und Musterkennung
    settings({ 'aviation.typeFilter': ['wide', 'B73'] });
    expect(ids(await load(byId('aviation-live')))).toEqual(['adsblol:45212d', 'adsblol:a1b2c3']);
    // ohne Fortschreibung
    settings({ 'aviation.interpolate': false });
    expect((await load(byId('aviation-live'))).every((i) => i.props!.extrapolate === false)).toBe(true);
  });
  it('Verkehrsdichte aus demselben Abruf, als Zählung je Zelle', async () => {
    await load(byId('aviation-live'));
    const before = rpc.mock.calls.filter(([c]) => c === 'net.fetch').length;
    const cells = await load(byId('aviation-density'), VIEW, 6);
    expect(rpc.mock.calls.filter(([c]) => c === 'net.fetch').length).toBe(before);
    expect(cells.reduce((n, c) => n + (c.value ?? 0), 0)).toBe(3);
    expect(cells.every((c) => c.id.startsWith('adsblol:cell:0.5:'))).toBe(true);
  });
});

describe('Dubletten zwischen verwandten Ebenen', () => {
  let stop = () => {};
  afterEach(() => { stop(); vi.useRealTimers(); });
  it('Fachebenen behalten ihre Flugzeuge, Live-Flugverkehr zeigt den Rest', async () => {
    vi.useFakeTimers({ now: SAMPLE.now + 1000 });
    register('layers', layers);
    useSettings.setState({ values: { ...DEFAULTS, 'map.layersInitialised': true, 'map.activeLayers': ['aviation-live', 'aviation-passenger'] }, loaded: true });
    stop = startLayerRuntime();
    await vi.advanceTimersByTimeAsync(10);
    expect(getLayer('aviation-passenger')).toMatchObject({ status: 'ok', total: 3 });
    expect(getLayer('aviation-live')).toMatchObject({ status: 'empty', total: 0 });
    expect(rpc.mock.calls.filter(([c]) => c === 'net.fetch')).toHaveLength(1);
  });
  it('Militärflugplätze erscheinen bei aktiver Ebene nicht zusätzlich als Flughafen', async () => {
    vi.useFakeTimers({ now: SAMPLE.now + 1000 });
    airportsCsv = AIRBASE_CSV;
    register('layers', layers);
    useSettings.setState({ values: { ...DEFAULTS, 'map.layersInitialised': true, 'map.activeLayers': ['airports', 'military-airfields'] }, loaded: true });
    stop = startLayerRuntime();
    await vi.advanceTimersByTimeAsync(50);
    expect(getLayer('military-airfields')).toMatchObject({ status: 'ok', total: 29 });
    // Die mittleren Plätze mit ET-Kennung sind alle Militärflugplätze und stehen nur dort; Bamberg-Breitenau (EDQA) bleibt Flughafen
    const airports = parseOurAirports(AIRBASE_CSV).filter((a) => a.type === 'medium_airport' || a.type === 'large_airport');
    const militaryMajor = airports.filter((a) => /^ET/.test(a.ident)).length;
    expect(getLayer('airports')).toMatchObject({ status: 'ok', total: airports.length - militaryMajor });
  });
  it('Drohnen-Ebene behält ihre Drohnen, Live-Flugverkehr zeigt sie nicht doppelt', async () => {
    vi.useFakeTimers({ now: SAMPLE.now + 1000 });
    body = { ...SAMPLE, ac: [...SAMPLE.ac, { hex: '3e0b06', flight: 'UAS1 ', category: 'B6', lat: 54.4, lon: 9.3, seen_pos: 1, alt_baro: 400, gs: 30, track: 45 }] };
    register('layers', layers);
    useSettings.setState({ values: { ...DEFAULTS, 'map.layersInitialised': true, 'map.activeLayers': ['aviation-live', 'aviation-drones'] }, loaded: true });
    stop = startLayerRuntime();
    await vi.advanceTimersByTimeAsync(10);
    expect(getLayer('aviation-drones')).toMatchObject({ status: 'ok', total: 1 });
    expect(getLayer('aviation-live')).toMatchObject({ status: 'ok', total: 3 });
    expect(rpc.mock.calls.filter(([c]) => c === 'net.fetch')).toHaveLength(1);
  });
  it('ohne sichtbare Karte kein Abruf, Zustand blocked mit Grund', async () => {
    vi.useFakeTimers({ now: SAMPLE.now + 1000 });
    useMap.setState({ ready: false });
    register('layers', layers);
    useSettings.setState({ values: { ...DEFAULTS, 'map.layersInitialised': true, 'map.activeLayers': ['aviation-live'] }, loaded: true });
    stop = startLayerRuntime();
    await vi.advanceTimersByTimeAsync(10);
    expect(getLayer('aviation-live')).toMatchObject({ status: 'blocked', note: HIDDEN_NOTE });
    expect(rpc.mock.calls.filter(([c]) => c === 'net.fetch')).toHaveLength(0);
  });
});

describe('Flughäfen, Verspätungen, Meldungen, Flugwetter', () => {
  it('Flughäfen weltweit, Flugplätze im Ausschnitt', async () => {
    const airports = await load(byId('airports'));
    expect(ids(airports)).toEqual(['ourairports:EDDH', 'ourairports:EDHK', 'ourairports:KFLL', 'ourairports:KLAX', 'ourairports:KMIA', 'ourairports:KSNA', 'ourairports:PHNL']);
    expect(airports.find((i) => i.id === 'ourairports:EDDH')).toMatchObject({ title: 'Hamburg Helmut Schmidt Airport', country: 'DE', props: { icao: 'EDDH', iata: 'HAM' } });
    expect(ids(await load(byId('airfields'), [-102, 38, -101, 39]))).toEqual(['ourairports:00AA']);
  });
  it('FAA: Verspätungen und Sperrungen am Ort des Flughafens', async () => {
    setAirportIndex(buildIndex(parseOurAirports(CSV)));
    const delays = await load(byId('airport-delays'));
    expect(delays.map((i) => i.title)).toEqual(['FLL – Bodenverzögerung (GDP)', 'MIA – Verspätung (Departure)']);
    expect(delays[0]).toMatchObject({ lat: 26.072599, lon: -80.152702, severity: 4, country: 'US' });
    const notices = await load(byId('aviation-notices'));
    expect(notices.map((i) => i.props!.arpt)).toEqual(['SNA', 'LAX', 'HNL']);
    expect(notices[0]).toMatchObject({ eventTime: Date.UTC(2026, 11, 16, 7, 30), category: 'closure' });
  });
  it('METAR nach Flugwetterkategorie', async () => {
    const items = await load(byId('aviation-weather'), [9, 53, 11, 55], 8);
    expect(items.map((i) => [i.title, i.color])).toEqual([['EDDH LIFR', 'var(--series-6)'], ['EDDK VFR', 'var(--series-1)'], ['EDHK LIFR', 'var(--series-6)']]);
    expect(rpc.mock.calls.find(([c]) => c === 'net.fetch')![1].url).toBe('https://aviationweather.gov/api/data/metar?bbox=53,9,55,11&format=json');
  });
});

/** Sperrseite mit HTTP 200 und leere Antwort erreichen jede Ebene als Fehler, nie als „keine Treffer" */
describe.each(layers.map((l) => [l.id, l] as const))('%s', (_, layer) => {
  it('Sperrseite', async () => {
    rpc.mockImplementation(rpcMock({ 'net.fetch': () => netResponse(BLOCK) }));
    await expect(load(layer)).rejects.toMatchObject({ name: 'SourceError', kind: 'blocked' });
  });
  it('leere Antwort', async () => {
    rpc.mockImplementation(rpcMock({ 'net.fetch': () => { throw new CoreError({ code: 'invalid', message: 'empty', detail: { reason: 'empty' } }); } }));
    await expect(load(layer)).rejects.toMatchObject({ name: 'SourceError', kind: 'bad_payload' });
  });
});
