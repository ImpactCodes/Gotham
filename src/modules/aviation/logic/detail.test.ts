/** Aircraft Inspector, Flughafeninformationen, Statistik und Suche. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { useMap } from '@/core/store';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import sources, { clearAviationSourceCache } from '@/sources/aviation.source';
import { airport, buildIndex, searchAirports, setAirportIndex } from './airports';
import { aircraftDetail, clearDetailCache, routeFits } from './detail';
import { loadTraffic, resetFeed, useFeed } from './feed';
import { parseAdsbdbRoute, parseOurAirports } from './parse';
import { filterAircraft } from './search';
import { aviationStats } from './stats';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const SAMPLE = JSON.parse(sample('adsblol_point.json'));
const VIEW: [number, number, number, number] = [8.5, 53.8, 10.0, 55.3];
const CSV = `${sample('ourairports_airports_head.csv').trim()}
2212,"EDDH","large_airport","Hamburg Helmut Schmidt Airport",53.630402,9.988228,53,"EU","DE","DE-HH","Hamburg","yes","EDDH","HAM","EDDH",,,,
3422,"KMIA","large_airport","Miami International Airport",25.79319953918457,-80.29060363769531,8,"NA","US","US-FL","Miami","yes","KMIA","MIA","KMIA","MIA",,,
`;

const notFound = () => { throw new CoreError({ code: 'http_status', message: '404', detail: { status: 404, body: '{"response":"unknown"}' } }); };
const failed = () => { throw new CoreError({ code: 'http_status', message: '500', detail: { status: 500, body: '' } }); };
type Route = (req: NetRequest) => unknown;
const core = (routes: Record<string, Route>, extra: RpcHandlers = {}) => rpc.mockImplementation(rpcMock({
  'net.fetch': (req) => {
    const key = Object.keys(routes).find((k) => req.url.includes(k));
    if (!key) return notFound();
    const out = routes[key](req);
    return netResponse(typeof out === 'string' && req.responseType === 'json' ? JSON.parse(out) : out);
  },
  'traffic.aviation_track': () => [],
  ...extra,
}));
const fetched = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => (a as NetRequest).url);

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  resetCore(sources);
  resetFeed();
  clearAviationSourceCache();
  clearDetailCache();
  setAirportIndex(buildIndex(parseOurAirports(CSV)));
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useMap.setState({ bbox: VIEW, zoom: 8, ready: true });
  core({ 'adsb.lol': () => SAMPLE });
  await loadTraffic({ bbox: VIEW });
  rpc.mockClear();
});

describe('aircraftDetail', () => {
  it('Telemetrie, Stammdaten, Quellen und Lizenz', async () => {
    core({ 'adsbdb.com/v0/aircraft': () => sample('adsbdb_aircraft.json') });
    const d = await aircraftDetail('4CAE51');
    expect(d.live).toMatchObject({ callsign: 'RYR560P', altBaroFt: 37000, gsKt: 497.8, squawk: '5513', flightLevel: 370 });
    expect(d).toMatchObject({ masterStatus: 'ok', master: { registration: 'D-AIBD', sourceId: 'adsbdb' }, airline: { icao: 'RYR', name: 'Ryanair' } });
    expect(d.position?.lat).toBeGreaterThan(54.19672); // fortgeschrieben
    expect(d.schedule).toMatchObject({ departureAt: null, arrivalAt: null });
    expect(d.sources.map((s) => [s.id, s.license])).toEqual([['adsblol', 'ODbL 1.0'], ['adsbdb', 'Keine Datenlizenz genannt; nur Anzeige']]);
  });
  it('trennt „keine Treffer" von „Abruf fehlgeschlagen"', async () => {
    core({});
    expect(await aircraftDetail('4cae51')).toMatchObject({ masterStatus: 'none', masterError: null, routeStatus: 'none', route: null });
    clearDetailCache();
    core({ 'adsbdb.com': failed });
    const d = await aircraftDetail('4cae51');
    expect(d).toMatchObject({ masterStatus: 'error', routeStatus: 'error', master: null });
    expect(d.masterError?.kind).toBe('http');
    // hexdb springt ein, wenn adsbdb scheitert
    clearDetailCache();
    core({ 'adsbdb.com': failed, 'hexdb.io/api/v1/aircraft': () => sample('hexdb_aircraft.json') });
    expect(await aircraftDetail('4cae51')).toMatchObject({ masterStatus: 'ok', master: { sourceId: 'hexdb' } });
  });
  it('Route zum Rufzeichen mit Plausibilität; keine Abfrage bei PIA-Adressen', async () => {
    core({ 'callsign/RYR560P': () => sample('adsbdb_callsign.json') });
    const d = await aircraftDetail('4cae51');
    expect(d).toMatchObject({ routeStatus: 'ok', route: { origin: { icao: 'EDDF' }, destination: { icao: 'KJFK' } }, routePlausible: true });
    const route = parseAdsbdbRoute(JSON.parse(sample('adsbdb_callsign.json')), 'DLH400');
    expect(routeFits(route, 41.0, 28.9)).toBe(false); // Istanbul liegt nicht zwischen Frankfurt und New York
    useFeed.setState({ aircraft: useFeed.getState().aircraft.map((a) => (a.hex === '407f61' ? { ...a, pia: true } : a)) });
    rpc.mockClear();
    expect((await aircraftDetail('407f61')).masterStatus).toBe('skipped');
    expect(fetched().some((u) => u.includes('/aircraft/'))).toBe(false);
  });
  it('Verlauf mit Profil; nicht empfangenes Flugzeug über das gespeicherte Rufzeichen', async () => {
    core({ 'callsign/DLH400': () => sample('adsbdb_callsign.json') }, {
      'traffic.aviation_track': () => [
        { seen_at: 1000, lat: 50.1, lon: 8.6, alt_ft: 5000, gs_kt: 250, track: 300, vr_fpm: 2000, flight: 'DLH400' },
        { seen_at: 61_000, lat: 50.3, lon: 8.3, alt_ft: 12000, gs_kt: 320, track: 300, vr_fpm: 1800, flight: 'DLH400' },
      ],
    });
    const d = await aircraftDetail('3c6444');
    expect(d.live).toBeNull();
    expect(d).toMatchObject({ firstSeenAt: 1000, routeStatus: 'ok', retentionHours: 24 });
    expect(d.profile.map((p) => p.altFt)).toEqual([5000, 12000]);
    expect(d.notes.map((n) => n.de)).toContain('Derzeit nicht im Empfang; gezeigt werden gespeicherte Daten.');
  });
});

describe('airport', () => {
  it('Hamburg: Stammdaten, METAR und TAF, keine FAA-Abfrage', async () => {
    core({ '/metar': () => sample('aviationweather_metar.json'), '/taf': () => sample('aviationweather_taf.json') });
    const info = await airport('ham');
    expect(info).toMatchObject({ airport: { icao: 'EDDH', name: 'Hamburg Helmut Schmidt Airport' }, metar: { station: 'EDDH', flightCategory: 'LIFR' }, taf: { station: 'EDDH' }, delaysAvailable: false });
    expect(fetched()).toEqual(['https://aviationweather.gov/api/data/metar?ids=EDDH&format=json', 'https://aviationweather.gov/api/data/taf?ids=EDDH&format=json']);
  });
  it('Miami: FAA-Verspätungen; Teilfehler bleiben beim Teil', async () => {
    core({ '/metar': () => '[]', '/taf': failed, nasstatus: () => sample('faa_nas_status.xml') });
    const info = await airport('KMIA');
    expect(info).toMatchObject({ metar: null, metarError: null, taf: null, delaysAvailable: true });
    expect(info.tafError?.kind).toBe('http');
    expect(info.delays.map((e) => [e.kind, e.direction, e.maxMin])).toEqual([['delay', 'Departure', 44]]);
  });
  it('Suche nach Kennung, Name und Ort', async () => {
    expect((await searchAirports('EDDH')).map((a) => a.ident)).toEqual(['EDDH']);
    expect((await searchAirports('miami')).map((a) => a.ident)).toEqual(['KMIA']);
  });
});

describe('Statistik und Suche', () => {
  const list = () => useFeed.getState().aircraft;
  it('aggregiert den Bestand', () => {
    const s = aviationStats(list(), useFeed.getState().counts);
    expect(s).toMatchObject({ total: 3, airborne: 3, ground: 0, climbing: 1, level: 2, byGroup: { passenger: 3 }, byKind: { narrow: 3 }, maxAltFt: 38000 });
    expect(s.altitudeBands.map((b) => b.count)).toEqual([0, 0, 1, 2, 0]);
    expect(s.topAirlines.map((a) => a.icao)).toEqual(['ADZ', 'EZY', 'RYR']);
    expect(s.filtered).toMatchObject({ received: 3, military: 0 });
    expect(s.emergencies).toEqual([]);
  });
  it('findet Flugnummer, Rufzeichen, Betreiber, Kennzeichen und Muster', () => {
    const find = (text: string) => filterAircraft(list(), { text }).map((a) => a.callsign);
    expect(find('FR 560P')).toEqual(['RYR560P']);
    expect(find('ryr560')).toEqual(['RYR560P']);
    expect(find('easyJet')).toEqual(['EZY98FB']);
    expect(find('g-ejch')).toEqual(['EZY98FB']);
    expect(find('B738')).toEqual(['ADZ6809']);
    expect(find('45212D')).toEqual(['ADZ6809']);
    expect(filterAircraft(list(), { types: ['B38M', 'B73'], sort: 'altitude' }).map((a) => a.typeCode)).toEqual(['B38M', 'B738']);
  });
});
