/** Lagebestand: Militärfilter, Funkstellen, Fristen, gemeinsamer Abruf, Stammdaten, Verlauf, Inspektor und Zustände für U5. */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { useLeader } from '@/core/leader';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { useMap } from '@/core/store';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import type { BBox } from '@/core/types';
import sources from '@/sources/maritime.source';
import { inspectorFields, vesselDetail } from './detail';
import { filterVessels, getVessel, loadVessels, resetFeed, screen, useFeed, useVessels, vesselStats, type VesselView } from './feed';
import { ALL_LOCATIONS, ALL_STATICS, LOCATIONS, NOW, sample } from './fixtures.test-util';
import { estimatePosition } from './interpolate';
import { parseLocations, parseVesselStatics } from './parse';
import { setLocodeIndex } from './ports';
import { setAutoEmbed } from './settings';
import { clearTrackMemory, loadTrack, recordPositions } from './track';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const HELSINKI: BBox = [22, 59, 28, 61];
const KIEL: BBox = [10.05, 54.28, 10.22, 54.38];

let locations: unknown = ALL_LOCATIONS;
let statics: unknown = ALL_STATICS;
const net = (req: NetRequest) => netResponse(req.url.endsWith('/locations') ? locations : req.url.endsWith('/vessels') ? statics : sample('digitraffic_ports.json'));
const core = (h: RpcHandlers = {}) => rpc.mockImplementation(rpcMock({ 'net.fetch': net, 'traffic.record_maritime': ({ rows }) => ({ count: rows.length }), 'traffic.maritime_track': () => [], ...h }));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => (a as NetRequest).url);
const staticMap = () => new Map(parseVesselStatics(ALL_STATICS).map((s) => [s.mmsi, s]));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core();
  resetCore(sources);
  resetFeed();
  clearTrackMemory();
  setLocodeIndex(null);
  locations = ALL_LOCATIONS;
  statics = ALL_STATICS;
  useLeader.setState({ leader: false });
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useMap.setState({ bbox: HELSINKI, zoom: 7, ready: true });
});
afterEach(() => vi.useRealTimers());

describe('Sichten einer Antwort', () => {
  it('Militär (Typ 35), Seezeichen, ungültige und zu alte Positionen fallen weg; Zähler stimmen', () => {
    const { vessels, counts } = screen(parseLocations(ALL_LOCATIONS, NOW), staticMap(), NOW);
    expect(counts).toEqual({ received: 13, shown: 9, military: 1, nonVessel: 1, noPosition: 1, dropped: 1, outdated: 1, noStatic: 3 });
    const ids = vessels.map((v) => v.mmsi);
    expect(ids).not.toContain('211999001');
    expect(ids).not.toContain('992301234');
    expect(ids).not.toContain('230999005');
    expect(ids).toContain('538012078');
  });
  it('verbindet Stammdaten, leitet die Flagge ab und kennzeichnet veraltete Positionen', () => {
    const { vessels } = screen(parseLocations(ALL_LOCATIONS, NOW), staticMap(), NOW);
    const by = (m: string) => vessels.find((v) => v.mmsi === m)!;
    expect(by('230982000')).toMatchObject({
      id: 'digitraffic-ais:230982000', name: 'FINNMAID', category: 'passenger', imo: '9319466', callSign: 'OJMI', destination: 'DE TRAVEMUNDE',
      draughtM: 6.8, lengthM: 219, beamM: 31, moving: true, outdated: false, hasStatic: true, flag: { iso2: 'FI', derived: true }, sogKt: 18.5, cogDeg: 200,
    });
    expect(by('246457000')).toMatchObject({ name: 'WESTBORG', category: 'cargo', sogKt: null, cogDeg: null, headingDeg: null, navStatus: null, moving: false, outdated: false });
    expect(by('230999002')).toMatchObject({ category: 'tanker', draughtM: 25.5, draughtAtLeast: true, lengthM: 531, lengthAtLeast: true, shipType: { hazard: 'A' } });
    // 101 min vor Anker: noch da, aber veraltet; ohne Stammdaten Typ unbekannt
    expect(by('538012078')).toMatchObject({ outdated: true, moving: false, category: 'unknown', hasStatic: false, flag: { iso2: 'MH' } });
    expect(Math.round(by('538012078').ageSec! / 60)).toBe(101);
  });
  it('je MMSI zählt die jüngste Position', () => {
    const twice = { ...LOCATIONS, features: [...LOCATIONS.features, { ...LOCATIONS.features[0], geometry: { type: 'Point', coordinates: [25, 59.6] }, properties: { ...LOCATIONS.features[0].properties, timestampExternal: NOW - 1000 } }] };
    const { vessels } = screen(parseLocations(twice, NOW), new Map(), NOW);
    expect(vessels.filter((v) => v.mmsi === '276861000').map((v) => v.lon)).toEqual([25]);
  });
  it('Filter, Suche und Statistik', () => {
    const { vessels } = screen(parseLocations(ALL_LOCATIONS, NOW), staticMap(), NOW);
    expect(filterVessels(vessels, { text: 'travem' }).map((v) => v.name)).toEqual(['FINNMAID']);
    expect(filterVessels(vessels, { text: '9979242' }).map((v) => v.name)).toEqual(['AMIS YOUTH']);
    expect(filterVessels(vessels, { categories: ['cargo'] }).map((v) => v.name).sort()).toEqual(['AMIS YOUTH', 'WESTBORG']);
    expect(filterVessels(vessels, { movingOnly: true, hideOutdated: true }).length).toBe(5);
    expect(filterVessels(vessels, {}, [24.9, 60.05, 25.0, 60.15]).map((v) => v.mmsi)).toEqual(['230982000']);
    const s = vesselStats(vessels);
    expect(s).toMatchObject({ total: 9, moving: 5, anchored: 1, moored: 2, outdated: 1, byCategory: { passenger: 1, cargo: 2, tanker: 1, pleasure: 1, fishing: 1, unknown: 3 } });
    expect(s.flags[0]).toMatchObject({ key: 'FI', count: 5 });
  });
  it('Schätzung zwischen Abrufen: in Fahrt fortgeschrieben, höchstens 90 s, ab 20 s gekennzeichnet', () => {
    const { vessels } = screen(parseLocations(ALL_LOCATIONS, NOW), staticMap(), NOW);
    const finnmaid = vessels.find((v) => v.name === 'FINNMAID')!;
    const at = finnmaid.positionAt! + 60_000;
    const p = estimatePosition(finnmaid, at)!;
    expect(p.estimated).toBe(true);
    expect(p.lat).toBeLessThan(60.1);
    const meters = (60.1 - p.lat) * 111_195 / Math.cos((20 * Math.PI) / 180);
    expect(meters).toBeCloseTo(18.5 * 0.514444 * 60, -1);
    expect(estimatePosition(finnmaid, finnmaid.positionAt! + 10 * 60_000)!.at).toBe(finnmaid.positionAt! + 90_000);
    const moored = vessels.find((v) => v.mmsi === '276861000')!;
    expect(estimatePosition(moored, NOW)).toMatchObject({ lat: moored.lat, lon: moored.lon, estimated: false });
  });
});

describe('Gemeinsamer Abruf', () => {
  it('Positionen und Stammdaten einmal je Intervall, auch für mehrere Ebenen gleichzeitig', async () => {
    const [a, b] = await Promise.all([loadVessels(), loadVessels()]);
    expect(a).toBe(b);
    expect(fetches().sort()).toEqual(['https://meri.digitraffic.fi/api/ais/v1/locations', 'https://meri.digitraffic.fi/api/ais/v1/vessels']);
    await loadVessels();
    expect(fetches()).toHaveLength(2);
    // nach dem Intervall nur die Positionen neu, Stammdaten erst nach 15 min
    vi.setSystemTime(NOW + 61_000);
    await loadVessels();
    expect(fetches().filter((u) => u.endsWith('/vessels'))).toHaveLength(1);
    expect(fetches().filter((u) => u.endsWith('/locations'))).toHaveLength(2);
    expect(useFeed.getState()).toMatchObject({ error: null, counts: { military: 1 }, provider: 'digitraffic' });
  });
  it('ohne Stammdatenliste kein ungefiltertes Lagebild (Militärfilter)', async () => {
    core({ 'net.fetch': (req) => { if (req.url.endsWith('/vessels')) throw new CoreError({ code: 'http_status', message: '503', detail: { status: 503, body: '' } }); return net(req); } });
    await expect(loadVessels()).rejects.toMatchObject({ kind: 'http', sourceId: 'digitraffic-ais' });
    expect(useFeed.getState()).toMatchObject({ vessels: [], error: { kind: 'http' } });
  });
  it('fällt die Stammdatenliste später aus, bleibt die ältere (gekennzeichnet)', async () => {
    await loadVessels();
    core({ 'net.fetch': (req) => { if (req.url.endsWith('/vessels')) throw new CoreError({ code: 'timeout', message: 't' }); return net(req); } });
    vi.setSystemTime(NOW + 16 * 60_000);
    locations = { ...ALL_LOCATIONS, features: ALL_LOCATIONS.features.map((f: any) => ({ ...f, properties: { ...f.properties, timestampExternal: f.properties.timestampExternal + 16 * 60_000 } })) };
    const list = await loadVessels();
    expect(list.find((v) => v.mmsi === '211999001')).toBeUndefined();
    expect(useFeed.getState()).toMatchObject({ staticStale: true, staticError: { kind: 'timeout' }, error: null });
  });
  it('Verlauf: nur im führenden Fenster, nur geänderte Positionen, innerhalb der Speicherdauer', async () => {
    const recorded: any[] = [];
    core({ 'traffic.record_maritime': ({ rows }) => { recorded.push(...rows); return { count: rows.length }; } });
    await loadVessels();
    expect(recorded).toHaveLength(0);
    useLeader.setState({ leader: true });
    const { vessels } = screen(parseLocations(ALL_LOCATIONS, NOW), staticMap(), NOW);
    expect(recordPositions(vessels, NOW)).toBe(8); // ohne die veraltete Position
    expect(recorded.find((r) => r.mmsi === '230982000')).toEqual({
      mmsi: '230982000', name: 'FINNMAID', lat: 60.1, lon: 24.95, sog_kt: 18.5, cog: 200, heading: 199, nav_status: 0, seen_at: NOW - 30_000, source_id: 'digitraffic-ais',
    });
    expect(recordPositions(vessels, NOW)).toBe(0);
    useSettings.setState({ values: { ...DEFAULTS, 'maritime.retentionHours': 0 }, loaded: true });
    clearTrackMemory();
    expect(recordPositions(vessels, NOW)).toBe(0);
    expect(await loadTrack('230982000')).toEqual([]);
  });
  it('gespeicherter Verlauf wird nur bis zur Speicherdauer gelesen', async () => {
    let asked: any = null;
    core({ 'traffic.maritime_track': (a) => { asked = a; return [{ seen_at: NOW - 60_000, lat: 60.1, lon: 24.9, sog_kt: 18, cog: 200, heading: null, nav_status: 0, name: 'FINNMAID' }, { seen_at: null, lat: 1, lon: 1 }]; } });
    const track = await loadTrack('230982000');
    expect(asked).toEqual({ mmsi: '230982000', from: NOW - 24 * 3_600_000 });
    expect(track).toEqual([{ at: NOW - 60_000, lat: 60.1, lon: 24.9, sogKt: 18, cogDeg: 200, headingDeg: null, navStatus: 0, name: 'FINNMAID' }]);
  });
});

describe('Vessel Inspector', () => {
  it('alle Felder aus Anforderung 15, Flagge als abgeleitet, Zielhafen gedeutet', async () => {
    setLocodeIndex([{ locode: 'DETRV', name: 'Travemünde', country: 'Germany', lat: 53.96, lon: 10.87 }, { locode: 'LVRIX', name: 'Riga', country: 'Latvia', lat: 56.95, lon: 24.1 }]);
    await loadVessels();
    const d = await vesselDetail('246457000');
    expect(d).toMatchObject({ staticStatus: 'ok', flag: { iso2: 'NL', derived: true }, destinations: [{ locode: 'LVRIX', name: 'Riga', derived: true }], station: 'ship' });
    expect(d.sources.map((s) => s.id)).toEqual(['digitraffic-ais', 'digitraffic-ports']);
    const f = Object.fromEntries(inspectorFields(d, 'nautical', NOW).map((x) => [x.key, x]));
    expect(Object.keys(f).slice(0, 17)).toEqual([
      'name', 'type', 'flag', 'imo', 'mmsi', 'callSign', 'speed', 'cog', 'heading', 'length', 'beam', 'draught', 'navStatus', 'destination', 'eta', 'lastPosition', 'source',
    ]);
    expect(f.name.value).toBe('WESTBORG');
    expect(f.type.value).toBe('Frachtschiff (70)');
    expect(f.type.note?.de).toMatch(/Container/);
    expect(f.flag).toMatchObject({ value: 'Niederlande (MID 246)', derived: true });
    expect(f.imo.value).toBe('9196187');
    expect(f.callSign.value).toBe('PDBQ');
    expect([f.speed.value, f.cog.value, f.heading.value, f.navStatus.value]).toEqual([null, null, null, null]);
    expect([f.length.value, f.beam.value, f.draught.value]).toEqual(['89 m', '13 m', '6,1 m']);
    expect(f.destination).toMatchObject({ value: 'LVRIX (LVRIX = Riga (Lettland))', derived: true });
    expect(f.eta.value).toBe('2026-12-17 14:00 UTC');
    expect(f.eta.note?.de).toMatch(/Jahr ergänzt/);
    expect(f.lastPosition.value).toBe('2026-12-17 20:54 UTC (vor 3 min)');
    expect(f.source.value).toBe('Digitraffic Marine (AIS) (CC BY 4.0), Digitraffic Hafenverzeichnis (CC BY 4.0)');
    const finnmaid = Object.fromEntries(inspectorFields(await vesselDetail('230982000'), 'nautical', NOW).map((x) => [x.key, x.value]));
    expect([finnmaid.speed, finnmaid.cog, finnmaid.heading, finnmaid.navStatus]).toEqual(['18,5 kn (34,3 km/h)', '200°', '199°', 'In Fahrt unter Maschine']);
  });
  it('„keine Stammdaten" und „Abruf fehlgeschlagen" bleiben getrennt', async () => {
    await loadVessels();
    const none = await vesselDetail('538012078');
    expect(none).toMatchObject({ staticStatus: 'none', staticError: null, live: { outdated: true } });
    expect(none.notes.map((n) => n.de).join(' ')).toMatch(/Keine Stammdaten empfangen.*/);
    resetFeed();
    core({ 'net.fetch': () => { throw new CoreError({ code: 'network', message: 'offline' }); } });
    const failed = await vesselDetail('230982000');
    expect(failed).toMatchObject({ staticStatus: 'error', staticError: { kind: 'offline' }, live: null, flag: { iso2: 'FI' } });
    expect(getVessel('230982000')).toBeNull();
  });
});

describe('useVessels: keine Abdeckung, Fehler und keine Treffer sind getrennt', () => {
  function renderHook<T>(hook: () => T) {
    const result = { current: undefined as T };
    const Probe = () => { result.current = hook(); return null; };
    const root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(Probe)));
    return { result, unmount: () => act(() => root.unmount()) };
  }
  it('off → Kiel ohne Abdeckung (VesselFinder im Fenster, keine Einbettung) → Helsinki ok → Fehler → leer', async () => {
    const h = renderHook<VesselView>(() => useVessels({ inView: true }));
    expect(h.result.current.status).toBe('off');
    act(() => useSettings.setState({ values: { ...DEFAULTS, 'map.activeLayers': ['maritime-live'] }, loaded: true }));
    act(() => useMap.setState({ bbox: KIEL, zoom: 12 }));
    expect(h.result.current).toMatchObject({
      status: 'no-coverage', mode: 'native', choice: 'auto', embed: null,
      liveWindow: { region: { id: 'kiel-fjord' }, enabled: true, url: expect.stringMatching(/^https:\/\/www\.vesselfinder\.com\/aismap\?zoom=11&lat=54\.41&lon=10\.2&/) },
    });
    expect(h.result.current.note!.de).toMatch(/Keine nativen AIS-Daten.*VesselFinder im eigenen Fenster/);
    // früheres Verhalten nur auf ausdrücklichen Wunsch
    act(() => setAutoEmbed(true));
    expect(h.result.current).toMatchObject({ status: 'no-coverage', mode: 'embed', embed: { region: { id: 'kiel-fjord' }, consent: false } });
    act(() => setAutoEmbed(false));
    act(() => useMap.setState({ bbox: HELSINKI, zoom: 7 }));
    expect(h.result.current).toMatchObject({ status: 'loading', mode: 'native', embed: null, liveWindow: null });
    await act(async () => { await loadVessels(); });
    expect(h.result.current).toMatchObject({ status: 'ok', total: 9, inViewTotal: 8, counts: { military: 1 }, attribution: expect.stringMatching(/CC BY 4\.0/) });
    // Abruf fehlgeschlagen
    core({ 'net.fetch': () => { throw new CoreError({ code: 'http_status', message: '500', detail: { status: 500, body: '' } }); } });
    vi.setSystemTime(NOW + 61_000);
    await act(async () => { await loadVessels().catch(() => {}); });
    expect(h.result.current).toMatchObject({ status: 'error', note: { de: 'Der Anbieter meldet HTTP 500.' } });
    // keine Treffer
    core();
    locations = { ...ALL_LOCATIONS, features: [] };
    vi.setSystemTime(NOW + 122_000);
    await act(async () => { await loadVessels(); });
    expect(h.result.current).toMatchObject({ status: 'empty', note: { de: expect.stringMatching(/keine Schiffe/) } });
    act(() => useMap.setState({ ready: false }));
    expect(h.result.current.status).toBe('hidden');
    h.unmount();
  });
});
