/**
 * Geocoding-Adapter (Nominatim, Photon, Geoapify) gegen die Proben, dazu Sperrseite mit HTTP 200, leere Antwort,
 * fehlender Schlüssel, 429 und der Abstand von Nominatim.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { testSource } from '@/core/source';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import { resetGates } from '@/modules/address/logic/gate';
import { parseGeoapifyGeocode, parseNominatim, parsePhoton } from '@/modules/address/logic/parse';
import sources, { fetchGeoapifyGeocode, fetchNominatim, fetchPhoton } from './geocoding.source';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const BLOCK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div id="cf-chl">x</div></body></html>';
const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);
const present = (...names: string[]) => ({ 'secrets.status': () => names.map((name) => ({ name, present: true, hint: null, hosts: [] })) });
const answer = (body: string) => (req: NetRequest) => netResponse(req.responseType === 'json' ? JSON.parse(body) : body);
const kindOf = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.kind);
const REQ = { query: 'Brandenburger Tor', limit: 5, lang: 'de' as const };

/** Geoapify-Antwort im dokumentierten Format (`format=json`); keine Probe vorhanden, weil der Schlüssel fehlt */
const GEOAPIFY_GEOCODE = {
  results: [{
    datasource: { sourcename: 'openstreetmap', attribution: '© OpenStreetMap contributors', license: 'Open Database License', raw: { osm_id: 518071791, osm_type: 'w' } },
    name: 'Brandenburger Tor', country: 'Deutschland', country_code: 'de', state: 'Berlin', city: 'Berlin', postcode: '10117',
    street: 'Pariser Platz', housenumber: '1', lon: 13.3777034, lat: 52.5162699, formatted: 'Brandenburger Tor, Pariser Platz 1, 10117 Berlin, Deutschland',
    result_type: 'amenity', rank: { importance: 0.55, confidence: 1 }, place_id: '51abc',
    bbox: { lon1: 13.3775798, lat1: 52.516117, lon2: 13.3778251, lat2: 52.5164328 },
  }],
  query: { text: 'Brandenburger Tor' },
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore(sources);
  resetGates();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});
afterEach(() => vi.useRealTimers());

describe('Definitionen', () => {
  it('jede Quelle hat Test, Lizenz, ODbL-Nennung, Intervall und Abdeckungshinweis', () => {
    expect(sources.map((s) => s.id)).toEqual(['nominatim', 'photon', 'geoapify']);
    for (const d of sources) {
      expect(typeof d.test, d.id).toBe('function');
      expect(d.license, d.id).toContain('ODbL');
      expect(d.attribution, d.id).toContain('OpenStreetMap-Mitwirkende');
      expect(d.intervalSec, d.id).toBeGreaterThan(0);
      expect(d.accessNote?.de.length, d.id).toBeGreaterThan(40);
    }
    const geoapify = sources.find((s) => s.id === 'geoapify')!;
    expect(geoapify).toMatchObject({ access: 'key', secrets: ['geoapify'], dailyQuota: 1000 });
  });
});

describe('Nominatim', () => {
  it('liest die Probe und fragt nach den Nutzungsregeln (jsonv2, Adressdetails, Cache, keine Wiederholung)', async () => {
    core({ 'net.fetch': answer(sample('nominatim_search.json')) });
    const { data } = await fetchNominatim({ ...REQ, country: 'DE' });
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({
      id: 'nominatim:way/518071791', provider: 'nominatim', name: 'Brandenburger Tor', lat: 52.5162699, lon: 13.3777034, kind: 'historic',
      bbox: [13.3775798, 52.516117, 13.3778251, 52.5164328],
    });
    expect(data[0].attribution).toContain('OpenStreetMap');
    const [req] = fetches();
    expect(req.url).toBe('https://nominatim.openstreetmap.org/search?q=Brandenburger%20Tor&format=jsonv2&addressdetails=1&limit=5&accept-language=de&countrycodes=de');
    expect(req).toMatchObject({ sourceId: 'nominatim', retries: 0, cacheTtlSec: 7 * 86_400, expect: 'json' });
  });
  it('Adressdetails ergeben Land, Land und Ort', () => {
    const [hit] = parseNominatim([{ ...JSON.parse(sample('nominatim_search.json'))[0], address: { road: 'Pariser Platz', house_number: '1', city: 'Berlin', state: 'Berlin', postcode: '10117', country: 'Deutschland', country_code: 'de' } }]);
    expect(hit).toMatchObject({ country: 'DE', region: 'Berlin', city: 'Berlin', street: 'Pariser Platz', housenumber: '1', postcode: '10117' });
  });
  it('zwei Abrufe kurz nacheinander liegen mindestens 1,1 s auseinander', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 18, 2) });
    const times: number[] = [];
    core({ 'net.fetch': (req) => { times.push(Date.now()); return answer(sample('nominatim_search.json'))(req); } });
    const a = fetchNominatim({ ...REQ, query: 'Kiel' });
    const b = fetchNominatim({ ...REQ, query: 'Lübeck' });
    await vi.advanceTimersByTimeAsync(50);
    expect(times).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1100);
    await Promise.all([a, b]);
    expect(times).toHaveLength(2);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(1100);
  });
  it('Dauerfeuer wird abgewiesen statt aufgestaut (ohne Abruf)', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 18, 2) });
    core({ 'net.fetch': answer(sample('nominatim_search.json')) });
    const runs = Array.from({ length: 7 }, (_, i) => fetchNominatim({ ...REQ, query: `Ort ${i}` }).then(() => 'ok', (e) => e.kind));
    await vi.advanceTimersByTimeAsync(10_000);
    const kinds = await Promise.all(runs);
    expect(kinds.filter((k) => k === 'rate_limited').length).toBeGreaterThan(0);
    expect(fetches().length).toBe(kinds.filter((k) => k === 'ok').length);
  });
  it('leere Liste heißt keine Treffer', async () => {
    core({ 'net.fetch': () => netResponse([]) });
    expect((await fetchNominatim(REQ)).data).toEqual([]);
  });
});

describe('Photon', () => {
  it('liest die Probe mit Ausdehnung und Ländercode', async () => {
    core({ 'net.fetch': answer(sample('photon.json')) });
    const { data } = await fetchPhoton({ ...REQ, query: 'Berlin', near: [10.13, 54.32] });
    expect(data[0]).toMatchObject({
      id: 'photon:relation/62422', provider: 'photon', name: 'Berlin', country: 'DE', lat: 52.5173885, lon: 13.3951309, kind: 'city',
      bbox: [13.088345, 52.3382448, 13.7611609, 52.6755087],
    });
    expect(fetches()[0].url).toBe('https://photon.komoot.io/api/?q=Berlin&limit=5&lang=de&lon=10.13&lat=54.32');
  });
  it('fremde Struktur ist unbrauchbar', () => {
    expect(() => parsePhoton([])).toThrow();
    expect(parsePhoton({ type: 'FeatureCollection', features: [] })).toEqual([]);
  });
});

describe('Geoapify', () => {
  it('ohne Schlüssel kein Abruf: Fehlerart missing_secret', async () => {
    expect(await kindOf(fetchGeoapifyGeocode(REQ))).toBe('missing_secret');
    expect(fetches()).toHaveLength(0);
  });
  it('mit Schlüssel: Platzhalter nur in der Abfrage, Länderfilter, Nähe', async () => {
    core({ ...present('geoapify'), 'net.fetch': () => netResponse(GEOAPIFY_GEOCODE) });
    const { data } = await fetchGeoapifyGeocode({ ...REQ, country: 'DE', near: [13.4, 52.5] });
    expect(data[0]).toMatchObject({ id: 'geoapify:51abc', country: 'DE', city: 'Berlin', osm: { type: 'way', id: 518071791 }, importance: 0.55 });
    const url = new URL(fetches()[0].url);
    expect(url.host).toBe('api.geoapify.com');
    expect(url.pathname).toBe('/v1/geocode/search');
    expect(url.searchParams.get('apiKey')).toBe('{{secret:geoapify}}');
    expect(url.searchParams.get('filter')).toBe('countrycode:de');
    expect(url.searchParams.get('bias')).toBe('proximity:13.4,52.5');
  });
  it('abgelehnter Schlüssel (401) ist ein Abruffehler', async () => {
    core({ ...present('geoapify'), 'net.fetch': () => { throw new CoreError({ code: 'http_status', message: '401', detail: { status: 401, body: '{"statusCode":401,"error":"Unauthorized","message":"Invalid apiKey"}' } }); } });
    await expect(fetchGeoapifyGeocode(REQ)).rejects.toMatchObject({ kind: 'http', status: 401 });
  });
  it('fremde Struktur ist unbrauchbar, leere results heißt keine Treffer', () => {
    expect(() => parseGeoapifyGeocode({ features: [] })).toThrow();
    expect(parseGeoapifyGeocode({ results: [] })).toEqual([]);
  });
});

/** Jeder Adapter: Sperrseite mit HTTP 200 und leere Antwort sind Fehler, nie „keine Treffer" */
describe.each([
  ['Nominatim', () => fetchNominatim(REQ), []],
  ['Photon', () => fetchPhoton(REQ), []],
  ['Geoapify', () => fetchGeoapifyGeocode(REQ), ['geoapify']],
] as const)('%s', (_, call, keys) => {
  /** Abstandsregel von Nominatim zurücksetzen, damit der Test nicht wartet */
  const run = () => { resetGates(); return call(); };
  it('Sperrseite mit HTTP 200 (vom Frontend erkannt)', async () => {
    core({ ...present(...keys), 'net.fetch': () => netResponse(BLOCK) });
    expect(await kindOf(run())).toBe('blocked');
  });
  it('Sperrseite (vom Kern gemeldet)', async () => {
    core({ ...present(...keys), 'net.fetch': () => { throw new CoreError({ code: 'blocked', message: 'challenge', detail: { status: 200 } }); } });
    expect(await kindOf(run())).toBe('blocked');
  });
  it('leere Antwort', async () => {
    core({ ...present(...keys), 'net.fetch': () => netResponse('') });
    expect(await kindOf(run())).toBe('bad_payload');
    core({ ...present(...keys), 'net.fetch': () => { throw new CoreError({ code: 'invalid', message: 'empty', detail: { reason: 'empty' } }); } });
    expect(await kindOf(run())).toBe('bad_payload');
  });
  it('429', async () => {
    core({ ...present(...keys), 'net.fetch': () => { throw new CoreError({ code: 'rate_limited', message: '429', detail: { status: 429, headers: { 'retry-after': '30' } } }); } });
    expect(['rate_limited', 'quota']).toContain(await kindOf(run()));
  });
});

describe('Verbindungstests', () => {
  it('melden Treffer und fragen den Anbieter frisch ab', async () => {
    core({
      ...present('geoapify'),
      'net.fetch': (req) => netResponse(req.url.includes('nominatim') ? JSON.parse(sample('nominatim_search.json')) : req.url.includes('photon') ? JSON.parse(sample('photon.json')) : GEOAPIFY_GEOCODE),
    });
    for (const id of ['nominatim', 'photon', 'geoapify']) expect(await testSource(id), id).toMatchObject({ ok: true, count: 1 });
    expect(fetches().every((r) => r.cacheTtlSec === 0)).toBe(true);
  });
});
