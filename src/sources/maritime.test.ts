/** Adapter der Schifffahrt gegen die Proben, dazu Sperrseite mit HTTP 200, leere Antwort, Schlüssel und 429 je Adapter. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { fetchSource, testSource } from '@/core/source';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import sources, {
  aisIntervalSec, fetchEmbedScript, fetchPortLocations, fetchPortWatchPage, fetchPortWatchPorts, fetchSeaStates, fetchVesselFinderMap, fetchVesselLocations,
  fetchVesselStatics,
} from './maritime.source';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const BLOCK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div id="cf-chl">x</div></body></html>';
const HELGOLAND = [{ id: 'h', name: { de: 'Helgoland', en: 'Heligoland' }, lat: 54.2, lon: 7.9 }];

const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);
/** Antwort wie vom Kern: JSON geparst, Text unverändert */
const answer = (body: string, headers: Record<string, string> = {}) => (req: NetRequest) =>
  netResponse(req.responseType === 'json' ? JSON.parse(body) : body, { headers });
const kindOf = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.kind);
const PNG = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore(sources);
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Definitionen', () => {
  it('jede Quelle hat Test, Lizenz, Intervall und Zweck; nicht nutzbare nennen den Grund', () => {
    for (const d of sources) {
      expect(typeof d.test, d.id).toBe('function');
      expect(d.license.length, d.id).toBeGreaterThan(3);
      expect(Number.isFinite(d.intervalSec), d.id).toBe(true);
      expect(d.purpose.de && d.purpose.en, d.id).toBeTruthy();
      expect(d.category).toBe('maritime');
      if (d.access === 'unavailable') expect(d.accessNote?.de.length, d.id).toBeGreaterThan(60);
    }
    expect(sources.filter((d) => d.access === 'free').map((d) => d.id))
      .toEqual(['digitraffic-ais', 'digitraffic-ports', 'imf-portwatch', 'open-meteo-marine', 'openseamap', 'vesselfinder-embed', 'vesselfinder-window']);
    expect(sources.filter((d) => d.access === 'unavailable').map((d) => d.id))
      .toEqual(['aishub', 'vesselfinder-api', 'barentswatch-ais', 'aisstream', 'kystverket-ais', 'dma-ais']);
    // Kein Anbieter mit Schlüssel oder Bezahlung ist abrufbar; AISStream wird nicht angebunden
    expect(sources.some((d) => d.access === 'key' || d.access === 'paid')).toBe(false);
    expect(sources.find((d) => d.id === 'aisstream')!.accessNote!.de).toMatch(/31\.12\.2026/);
  });
  it('Intervall folgt der Einstellung, nie unter 30 s', () => {
    const ais = sources.find((d) => d.id === 'digitraffic-ais')!;
    expect([ais.intervalSec, aisIntervalSec()]).toEqual([60, 60]);
    useSettings.setState({ values: { ...DEFAULTS, 'maritime.refreshSec': 5 }, loaded: true });
    expect(ais.intervalSec).toBe(30);
    useSettings.setState({ values: { ...DEFAULTS, 'maritime.refreshSec': 120 }, loaded: true });
    expect(ais.intervalSec).toBe(120);
  });
  it('nicht nutzbare Anbieter werden nie abgerufen, auch nicht mit hinterlegtem Schlüssel', async () => {
    core({ 'secrets.status': () => ['aishub', 'vesselfinder', 'barentswatch_id', 'barentswatch_secret'].map((name) => ({ name, present: true, hint: null, hosts: [] })) });
    for (const id of ['aishub', 'vesselfinder-api', 'barentswatch-ais', 'aisstream', 'kystverket-ais', 'dma-ais']) {
      expect(await testSource(id), id).toMatchObject({ ok: false });
    }
    expect(await kindOf(fetchSource('aishub', { url: 'https://data.aishub.net/ws.php?username={{secret:aishub}}', expect: 'json', validate: (b) => b }))).toBe('disabled');
    expect(await kindOf(fetchSource('vesselfinder-api', { url: 'https://api.vesselfinder.com/vessels?userkey={{secret:vesselfinder}}', expect: 'json', validate: (b) => b }))).toBe('disabled');
    expect(fetches()).toHaveLength(0);
  });
});

describe('Digitraffic', () => {
  it('Positionen und Stammdaten aus den Proben, mit Kennung der Anwendung und ohne Schlüssel', async () => {
    core({ 'net.fetch': (req) => answer(sample(req.url.endsWith('/locations') ? 'digitraffic_ais_locations.json' : 'digitraffic_ais_vessels.json'))(req) });
    const loc = await fetchVesselLocations({ cacheTtlSec: 48 });
    expect(loc.data.positions.map((p) => p.mmsi)).toEqual(['276861000', '230108270', '538012078']);
    const st = await fetchVesselStatics();
    expect(st.data.map((s) => s.name)).toEqual(['FINNMAID', 'AMIS YOUTH', 'WESTBORG']);
    const [a, b] = fetches();
    expect(a).toMatchObject({ url: 'https://meri.digitraffic.fi/api/ais/v1/locations', cacheTtlSec: 48, sourceId: 'digitraffic-ais', headers: { 'Digitraffic-User': 'OSINT-Desktop' } });
    expect(b).toMatchObject({ url: 'https://meri.digitraffic.fi/api/ais/v1/vessels', cacheTtlSec: 900 });
    // gzip setzt der Kern; ein eigener Accept-Encoding-Kopf würde dessen Entpacken abschalten
    for (const r of fetches()) expect(Object.keys(r.headers ?? {}).map((k) => k.toLowerCase())).not.toContain('accept-encoding');
    expect(JSON.stringify(fetches())).not.toContain('{{secret:');
  });
  it('Verbindungstest zählt die Positionen', async () => {
    core({ 'net.fetch': answer(sample('digitraffic_ais_locations.json')) });
    expect(await testSource('digitraffic-ais')).toMatchObject({ ok: true, count: 3, message: expect.stringMatching(/3 Schiffspositionen/) });
    expect(fetches()[0].cacheTtlSec).toBe(0);
  });
  it('leere Liste ist „keine Treffer", kein Fehler', async () => {
    core({ 'net.fetch': () => netResponse({ type: 'FeatureCollection', dataUpdatedTime: '2026-12-17T20:57:11Z', features: [] }) });
    expect((await fetchVesselLocations()).data.positions).toEqual([]);
  });
  it('Hafenverzeichnis aus der Probe', async () => {
    core({ 'net.fetch': answer(sample('digitraffic_ports.json')) });
    const { data } = await fetchPortLocations();
    expect(data.locations.map((l) => l.locode)).toEqual(['DEHEI', 'DEHEN', 'DEHGE']);
    expect(data.updatedAt).toBe(Date.parse('2022-08-12T09:31:21.299Z'));
    expect(fetches()[0]).toMatchObject({ url: 'https://meri.digitraffic.fi/api/port-call/v1/ports', sourceId: 'digitraffic-ports' });
  });
});

describe('IMF PortWatch', () => {
  it('liest seitenweise, bis keine Seite mehr folgt', async () => {
    const page = JSON.parse(sample('portwatch_ports.json'));
    const last = { ...page, exceededTransferLimit: false, features: [{ attributes: { ...page.features[0].attributes, portid: 'port9999', portname: 'Testhafen', ObjectId: 2 } }] };
    core({ 'net.fetch': (req) => netResponse(req.url.includes('resultOffset=0&') ? page : last) });
    const r = await fetchPortWatchPorts();
    expect(r.ports.map((p) => p.portId)).toEqual(['port1325', 'port9999']);
    expect(fetches().map((f) => f.url)).toEqual([
      'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/PortWatch_ports_database/FeatureServer/0/query?where=1%3D1&outFields=*&orderByFields=ObjectId&resultOffset=0&resultRecordCount=1000&returnGeometry=false&f=json',
      'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/PortWatch_ports_database/FeatureServer/0/query?where=1%3D1&outFields=*&orderByFields=ObjectId&resultOffset=1&resultRecordCount=1000&returnGeometry=false&f=json',
    ]);
  });
  it('ArcGIS-Fehler mit HTTP 200 ist ein Abruffehler', async () => {
    core({ 'net.fetch': () => netResponse({ error: { code: 400, message: 'Unable to complete operation.' } }) });
    expect(await kindOf(fetchPortWatchPage(0))).toBe('bad_payload');
  });
  it('Verbindungstest mit kleiner Stichprobe', async () => {
    core({ 'net.fetch': answer(sample('portwatch_ports.json')) });
    expect(await testSource('imf-portwatch')).toMatchObject({ ok: true, count: 1 });
    expect(fetches()[0].url).toContain('resultRecordCount=5');
  });
});

describe('Open-Meteo Marine', () => {
  it('ein Abruf für mehrere Punkte; fehlende Werte bleiben null', async () => {
    const one = JSON.parse(sample('open-meteo_marine.json'));
    const land = { ...one, latitude: 53.55, longitude: 9.95, current: { ...one.current, wave_height: null, wave_direction: null } };
    core({ 'net.fetch': () => netResponse([one, land]) });
    const pts = [...HELGOLAND, { id: 'land', name: { de: 'Land', en: 'Land' }, lat: 53.55, lon: 9.95 }];
    const { data } = await fetchSeaStates(pts);
    expect(data.map((s) => s.waveHeightM)).toEqual([0.82, null]);
    expect(fetches()[0].url).toBe('https://marine-api.open-meteo.com/v1/marine?latitude=54.200,53.550&longitude=7.900,9.950&current=wave_height,wave_direction');
  });
  it('Verbindungstest nennt die Wellenhöhe bei Helgoland', async () => {
    core({ 'net.fetch': answer(sample('open-meteo_marine.json')) });
    expect(await testSource('open-meteo-marine')).toMatchObject({ ok: true, message: 'Wellenhöhe bei Helgoland 0,82 m' });
  });
});

describe('OpenSeaMap und VesselFinder-Einbettung', () => {
  it('Kachel als PNG; 404 heißt erreichbar, aber leer', async () => {
    core({ 'net.fetch': () => netResponse(PNG) });
    expect(await testSource('openseamap')).toMatchObject({ ok: true, count: 1 });
    expect(fetches()[0]).toMatchObject({ url: 'https://tiles.openseamap.org/seamark/10/540/326.png', responseType: 'base64' });
    core({ 'net.fetch': () => { throw new CoreError({ code: 'http_status', message: '404', detail: { status: 404, body: '' } }); } });
    expect(await testSource('openseamap')).toMatchObject({ ok: true, count: 0 });
    core({ 'net.fetch': () => netResponse(btoa('GIF89a')) });
    expect(await testSource('openseamap')).toMatchObject({ ok: false, kind: 'bad_payload' });
  });
  it('Einbettungsskript erreichbar; eine HTML-Seite ist kein Skript', async () => {
    core({ 'net.fetch': () => netResponse('(function(){document.write(\'<iframe src="https://www.vesselfinder.com/aismap?zoom=8"></iframe>\')})();') });
    expect(await testSource('vesselfinder-embed')).toMatchObject({ ok: true });
    expect(fetches()[0]).toMatchObject({ url: 'https://www.vesselfinder.com/aismap.js', responseType: 'text' });
    core({ 'net.fetch': () => netResponse('<!DOCTYPE html><html><head><title>Page not found</title></head><body>aismap</body></html>') });
    expect(await kindOf(fetchEmbedScript())).toBe('bad_payload');
  });
});

describe('VesselFinder im eigenen Fenster (SEA2)', () => {
  it('Verbindungstest: die Kartenseite öffnet an der Kieler Förde (echte Antwort vom 18.12.2026)', async () => {
    core({ 'net.fetch': () => netResponse(sample('vesselfinder_aismap_kiel.html')) });
    expect(await testSource('vesselfinder-window')).toMatchObject({ ok: true, count: 1, message: 'Kartenseite öffnet bei 54,41° N, 10,2° O, Zoom 11' });
    const [req] = fetches();
    expect(req).toMatchObject({ sourceId: 'vesselfinder-window', responseType: 'text', cacheTtlSec: 0, expect: 'text' });
    expect(req.url).toMatch(/^https:\/\/www\.vesselfinder\.com\/aismap\?zoom=11&lat=54\.41&lon=10\.2&.*&ra=http%3A%2F%2Ftauri\.localhost%2F$/);
  });
  it('HTTP 400 (Adressformat nicht mehr gültig) ist ein Abruffehler; eine andere Seite ist keine Kartenseite', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'http_status', message: '400', detail: { status: 400, body: '<!DOCTYPE html><html><head><title>Error 400 - VesselFinder</title></head><body></body></html>' } }); } });
    expect(await testSource('vesselfinder-window')).toMatchObject({ ok: false, kind: 'http', message: expect.stringMatching(/HTTP 400/) });
    core({ 'net.fetch': () => netResponse('<!DOCTYPE html><html><head><title>VesselFinder</title></head><body><script>var _lsreq_=0;</script></body></html>') });
    expect(await kindOf(fetchVesselFinderMap())).toBe('bad_payload');
  });
});

/** Jeder Adapter: Sperrseite mit HTTP 200 und leere Antwort sind Fehler, nie „keine Treffer"; 429 pausiert; ein vom Kern gemeldeter fehlender Schlüssel bleibt erkennbar */
describe.each([
  ['Digitraffic Positionen', () => fetchVesselLocations()],
  ['Digitraffic Stammdaten', () => fetchVesselStatics()],
  ['Digitraffic Hafenverzeichnis', () => fetchPortLocations()],
  ['PortWatch', () => fetchPortWatchPage(0)],
  ['Open-Meteo Marine', () => fetchSeaStates(HELGOLAND)],
  ['VesselFinder-Skript', () => fetchEmbedScript()],
  ['VesselFinder-Kartenseite', () => fetchVesselFinderMap()],
] as const)('%s', (_, run) => {
  it('Sperrseite mit HTTP 200 (vom Frontend erkannt)', async () => {
    core({ 'net.fetch': () => netResponse(BLOCK) });
    expect(await kindOf(run())).toBe('blocked');
  });
  it('Sperrseite (vom Kern gemeldet)', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'blocked', message: 'challenge', detail: { status: 200 } }); } });
    expect(await kindOf(run())).toBe('blocked');
  });
  it('leere Antwort', async () => {
    core({ 'net.fetch': () => netResponse('') });
    expect(await kindOf(run())).toBe('bad_payload');
    core({ 'net.fetch': () => { throw new CoreError({ code: 'invalid', message: 'empty', detail: { reason: 'empty' } }); } });
    expect(await kindOf(run())).toBe('bad_payload');
  });
  it('fehlender Schlüssel: keiner nötig, keiner gesendet; meldet der Kern doch einen, bleibt die Art erhalten', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'missing_secret', message: 'secret x is not set' }); } });
    expect(await kindOf(run())).toBe('missing_secret');
    expect(JSON.stringify(fetches())).not.toContain('{{secret:');
  });
  it('429 pausiert die Quelle', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'rate_limited', message: '429', detail: { status: 429, headers: { 'retry-after': '120' } } }); } });
    expect(await kindOf(run())).toBe('rate_limited');
    const n = fetches().length;
    expect(await kindOf(run())).toBe('rate_limited');
    expect(fetches()).toHaveLength(n);
  });
});
