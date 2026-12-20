/** Adapter der Luftfahrt gegen die Proben, dazu Sperrseite mit HTTP 200, leere Antwort, fehlender Schlüssel und 429. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { getQuota } from '@/core/quota';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { fetchSource, testSource } from '@/core/source';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import { adsbArea, openskyArea } from '@/modules/aviation/logic/area';
import { budget } from '@/modules/aviation/logic/budget';
import sources, {
  AIRBASE_QUERY, clearAviationSourceCache, fetchAdsbdbAircraft, fetchAdsbdbRoute, fetchAdsbLol, fetchAdsbLolMilitary, fetchFaaStatus, fetchHexdbAircraft, fetchMetars,
  fetchOpenSky, fetchOurAirports, fetchTafs, fetchWikidataAirbases,
} from './aviation.source';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const BLOCK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div id="cf-chl">x</div></body></html>';
const KIEL = adsbArea([10.05, 54.28, 10.22, 54.38]);

const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);
const present = (...names: string[]) => ({ 'secrets.status': () => names.map((name) => ({ name, present: true, hint: null, hosts: [] })) });
/** Quellen, die der Nutzer im Quellenmanager eingeschaltet hat */
const enabled = (...ids: string[]): RpcHandlers => ({ 'repo.list': ({ table }) => (table === 'sources' ? ids.map((id) => ({ id, enabled: 1 })) : []) });
/** Antwort wie vom Kern: JSON geparst, Text unverändert */
const answer = (body: string, headers: Record<string, string> = {}) => (req: NetRequest) =>
  netResponse(req.responseType === 'json' ? JSON.parse(body) : body, { headers });
const kindOf = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.kind);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore(sources);
  clearAviationSourceCache();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Definitionen', () => {
  it('jede Quelle hat Test, Lizenz, Intervall und Zweck; nicht nutzbare nennen den Grund', () => {
    for (const d of sources) {
      expect(typeof d.test, d.id).toBe('function');
      expect(d.license.length, d.id).toBeGreaterThan(3);
      expect(Number.isFinite(d.intervalSec), d.id).toBe(true);
      expect(d.purpose.de && d.purpose.en, d.id).toBeTruthy();
      if (d.access === 'unavailable') expect(d.accessNote?.de.length, d.id).toBeGreaterThan(40);
    }
    expect(sources.filter((d) => d.access === 'unavailable').map((d) => d.id)).toEqual(['airplanes-live', 'wingbits', 'flightradar24', 'adsb-receiver']);
  });
  it('Kontingent von adsb.lol folgt der Einstellung, Intervall dem Modus', () => {
    const adsb = sources.find((d) => d.id === 'adsblol')!;
    expect(adsb.dailyQuota).toBe(500);
    expect(adsb.intervalSec).toBe(30);
    useSettings.setState({ values: { ...DEFAULTS, 'aviation.dailyBudget': 1000, 'aviation.mode': 'eco' }, loaded: true });
    expect([adsb.dailyQuota, adsb.intervalSec]).toEqual([1000, 90]);
  });
  it('nicht nutzbare Anbieter werden nie abgerufen', async () => {
    expect(await testSource('wingbits')).toMatchObject({ ok: false });
    expect(await kindOf(fetchSource('flightradar24', { url: 'https://fr24api.flightradar24.com/x', expect: 'json', validate: (b) => b }))).toBe('disabled');
    expect(fetches()).toHaveLength(0);
  });
});

describe('adsb.lol', () => {
  it('fragt den Kreis ab und liest die Probe', async () => {
    core({ 'net.fetch': answer(sample('adsblol_point.json')) });
    const { data } = await fetchAdsbLol(KIEL, { cacheTtlSec: 20 });
    expect(data.aircraft.map((a) => a.hex)).toEqual(['4cae51', '407f61', '45212d']);
    const [req] = fetches();
    expect(req).toMatchObject({ url: `https://api.adsb.lol/v2/point/${KIEL.lat}/${KIEL.lon}/${KIEL.radiusNm}`, retries: 0, staleIfError: false, cacheTtlSec: 20, sourceId: 'adsblol' });
    expect(req.headers).toBeUndefined();
  });
  it('sendet den Schlüssel nur, wenn er hinterlegt ist', async () => {
    core({ ...present('adsblol'), 'net.fetch': answer(sample('adsblol_point.json')) });
    await fetchAdsbLol(KIEL);
    expect(fetches()[0].headers).toEqual({ 'x-api-key': '{{secret:adsblol}}' });
  });
  it('fehlt der Schlüssel im Kern doch, geht es ohne weiter', async () => {
    core({
      ...present('adsblol'),
      'net.fetch': (req) => {
        if (req.headers?.['x-api-key']) throw new CoreError({ code: 'missing_secret', message: 'secret adsblol is not set' });
        return answer(sample('adsblol_point.json'))(req);
      },
    });
    expect((await fetchAdsbLol(KIEL)).data.aircraft).toHaveLength(3);
    expect(fetches().map((r) => !!r.headers)).toEqual([true, false]);
  });
  it('fragt keinen zu großen Ausschnitt ab', async () => {
    const world = adsbArea([-180, -85, 180, 85]);
    expect(world.tooLarge).toBe(true);
    expect(await kindOf(fetchAdsbLol(world))).toBe('http');
    expect(fetches()).toHaveLength(0);
  });
  it('Kontingent-Header haben Vorrang vor der eigenen Zählung', async () => {
    core({ 'net.fetch': answer(sample('adsblol_point.json'), { 'x-ratelimit-limit': '1000, 1000;w=86400', 'x-ratelimit-remaining': '990' }) });
    await fetchAdsbLol(KIEL);
    expect(getQuota('adsblol')).toMatchObject({ limit: 1000, remaining: 990, used: 10 });
    expect(budget()).toMatchObject({ limit: 1000, remaining: 990, fromHeader: true });
  });
  it('429 bei verbrauchtem Tageskontingent: Zustand quota, danach kein Abruf mehr', async () => {
    core({
      'net.fetch': () => {
        throw new CoreError({ code: 'rate_limited', message: '429', detail: { status: 429, headers: { 'retry-after': '3600', 'x-ratelimit-limit': '500, 500;w=86400', 'x-ratelimit-remaining': '0' } } });
      },
    });
    expect(await kindOf(fetchAdsbLol(KIEL))).toBe('quota');
    expect(getQuota('adsblol').remaining).toBe(0);
    expect(await kindOf(fetchAdsbLol(KIEL))).toBe('quota');
    expect(fetches()).toHaveLength(1);
    expect(budget()).toMatchObject({ exhausted: true, runtimeLeftSec: 0 });
  });
  it('eigene Zählung stoppt bei 500 ohne Header', async () => {
    core({ 'net.fetch': answer(sample('adsblol_point.json')) });
    for (let i = 0; i < 500; i++) await fetchAdsbLol(KIEL, { cacheTtlSec: 0 });
    expect(await kindOf(fetchAdsbLol(KIEL, { cacheTtlSec: 0 }))).toBe('quota');
    expect(fetches()).toHaveLength(500);
  });
});

describe('adsb.lol /v2/mil (AIR2)', () => {
  it('ein Abruf weltweit, gleiches Kontingent wie die Bereichsabrufe', async () => {
    core({ 'net.fetch': answer(sample('adsblol_mil.json'), { 'x-ratelimit-limit': '500, 500;w=86400', 'x-ratelimit-remaining': '471' }) });
    await fetchAdsbLol(KIEL);
    const { data } = await fetchAdsbLolMilitary({ cacheTtlSec: 240 });
    expect(data.aircraft).toHaveLength(135);
    expect(fetches().map((r) => [r.url, r.sourceId])).toEqual([
      [`https://api.adsb.lol/v2/point/${KIEL.lat}/${KIEL.lon}/${KIEL.radiusNm}`, 'adsblol'], ['https://api.adsb.lol/v2/mil', 'adsblol'],
    ]);
    expect(fetches()[1]).toMatchObject({ retries: 0, staleIfError: false, cacheTtlSec: 240 });
    expect(getQuota('adsblol')).toMatchObject({ limit: 500, remaining: 471 });
  });
  it('sendet den Schlüssel nur, wenn er hinterlegt ist', async () => {
    core({ ...present('adsblol'), 'net.fetch': answer(sample('adsblol_mil.json')) });
    await fetchAdsbLolMilitary();
    expect(fetches()[0].headers).toEqual({ 'x-api-key': '{{secret:adsblol}}' });
  });
});

describe('Wikidata: Militärflugplätze (AIR2)', () => {
  it('fragt den SPARQL-Dienst ab und liest die Probe; eine Woche zwischengespeichert', async () => {
    core({ 'net.fetch': answer(sample('wikidata_airbases_de.json')) });
    const { data } = await fetchWikidataAirbases();
    expect(data).toHaveLength(60);
    const [req] = fetches();
    expect(req).toMatchObject({ sourceId: 'wikidata-airbases', cacheTtlSec: 7 * 86_400, headers: { accept: 'application/sparql-results+json' } });
    expect(req.url).toBe(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(AIRBASE_QUERY)}`);
    expect(AIRBASE_QUERY).toMatch(/wd:Q695850/);
  });
  it('eine Antwort ganz ohne Einträge gilt als Fehler, nicht als „keine Militärflugplätze"', async () => {
    core({ 'net.fetch': () => netResponse({ head: { vars: [] }, results: { bindings: [] } }) });
    expect(await kindOf(fetchWikidataAirbases())).toBe('bad_payload');
  });
  it('Verbindungstest nennt die Zahl für Deutschland', async () => {
    core({ 'net.fetch': answer(sample('wikidata_airbases_de.json')) });
    expect(await testSource('wikidata-airbases')).toMatchObject({ ok: true, count: 60, message: '60 Einträge mit ICAO-Kennung empfangen, davon 60 in Deutschland' });
  });
});

describe('OpenSky', () => {
  const area = openskyArea([9.5, 53.4, 10.3, 53.9]);
  it('ausgeschaltet oder ohne Zugang: kein Abruf', async () => {
    expect(await kindOf(fetchOpenSky(area))).toBe('disabled');
    core(enabled('opensky'));
    resetCore(sources);
    expect(await kindOf(fetchOpenSky(area))).toBe('missing_secret');
    expect(fetches()).toHaveLength(0);
  });
  it('das Token holt und hält der Kern: hier steht nur der Platzhalter (Review Punkt 6)', async () => {
    core({ ...present('opensky_id', 'opensky_secret'), ...enabled('opensky'), 'net.fetch': answer(sample('opensky_states.json')) });
    const { data } = await fetchOpenSky(area);
    expect(data.aircraft).toHaveLength(3);
    const [states, ...rest] = fetches();
    expect(rest).toEqual([]);
    expect(states.url).toBe(`https://opensky-network.org/api/states/all?lamin=${area.bbox![1]}&lomin=${area.bbox![0]}&lamax=${area.bbox![3]}&lomax=${area.bbox![2]}&extended=1`);
    expect(states.headers).toEqual({ authorization: 'Bearer {{secret:opensky_token}}' });
    expect(fetches().some((r) => r.method === 'POST' || r.url.includes('auth.opensky-network.org'))).toBe(false);
  });
  it('versucht es nach HTTP 401 einmal neu (der Kern hat das Token dann verworfen)', async () => {
    let n = 0;
    core({
      ...present('opensky_id', 'opensky_secret'), ...enabled('opensky'),
      'net.fetch': (req) => {
        if (++n === 1) throw new CoreError({ code: 'http_status', message: '401', detail: { status: 401, body: '' } });
        return answer(sample('opensky_states.json'))(req);
      },
    });
    expect((await fetchOpenSky(area)).data.aircraft).toHaveLength(3);
    expect(fetches().map((r) => r.headers?.authorization)).toEqual(['Bearer {{secret:opensky_token}}', 'Bearer {{secret:opensky_token}}']);
  });
  it('ein zweites 401 wird gemeldet, ohne weitere Versuche', async () => {
    core({
      ...present('opensky_id', 'opensky_secret'), ...enabled('opensky'),
      'net.fetch': () => { throw new CoreError({ code: 'http_status', message: '401', detail: { status: 401, body: '' } }); },
    });
    expect(await kindOf(fetchOpenSky(area))).toBe('http');
    expect(fetches()).toHaveLength(2);
  });
});

describe('Stammdaten, Wetter, Flughäfen, FAA', () => {
  it('adsbdb und hexdb lesen die Proben; 404 heißt „unbekannt"', async () => {
    core({
      'net.fetch': (req) => {
        if (req.url.endsWith('/aircraft/3c6444') && req.url.includes('adsbdb')) return answer(sample('adsbdb_aircraft.json'))(req);
        if (req.url.endsWith('/callsign/DLH400')) return answer(sample('adsbdb_callsign.json'))(req);
        if (req.url.includes('hexdb.io')) return answer(sample('hexdb_aircraft.json'))(req);
        throw new CoreError({ code: 'http_status', message: '404', detail: { status: 404, body: '{"response":"unknown aircraft"}' } });
      },
    });
    expect(await fetchAdsbdbAircraft('3C6444')).toMatchObject({ registration: 'D-AIBD' });
    expect(await fetchAdsbdbRoute('dlh400')).toMatchObject({ callsign: 'DLH400' });
    expect(await fetchHexdbAircraft('3c6444')).toMatchObject({ registration: 'D-AIBD' });
    expect(await fetchAdsbdbAircraft('000000')).toBeNull();
    expect(fetches().map((r) => r.url)).toEqual([
      'https://api.adsbdb.com/v0/aircraft/3c6444', 'https://api.adsbdb.com/v0/callsign/DLH400', 'https://hexdb.io/api/v1/aircraft/3c6444', 'https://api.adsbdb.com/v0/aircraft/000000',
    ]);
  });
  it('METAR, TAF, OurAirports und FAA aus den Proben', async () => {
    core({
      'net.fetch': (req) => answer(sample(
        req.url.includes('/metar') ? 'aviationweather_metar.json' : req.url.includes('/taf') ? 'aviationweather_taf.json'
          : req.url.includes('ourairports') ? 'ourairports_airports_head.csv' : 'faa_nas_status.xml',
      ))(req),
    });
    expect((await fetchMetars(['eddh', 'EDDK', 'x y'])).data).toHaveLength(3);
    expect(fetches()[0].url).toBe('https://aviationweather.gov/api/data/metar?ids=EDDH,EDDK&format=json');
    expect((await fetchTafs(['EDDH'])).data[0].station).toBe('EDDH');
    expect((await fetchOurAirports()).data).toHaveLength(3);
    expect((await fetchFaaStatus()).data.entries.length).toBeGreaterThanOrEqual(4);
  });
});

/** Jeder Adapter: Sperrseite mit HTTP 200 und leere Antwort sind Fehler, nie „keine Treffer" */
describe.each([
  ['adsb.lol', () => fetchAdsbLol(KIEL)],
  ['adsb.lol /v2/mil', () => fetchAdsbLolMilitary()],
  ['Wikidata Militärflugplätze', () => fetchWikidataAirbases()],
  ['adsbdb', () => fetchAdsbdbAircraft('3c6444')],
  ['hexdb', () => fetchHexdbAircraft('3c6444')],
  ['METAR', () => fetchMetars(['EDDH'])],
  ['TAF', () => fetchTafs(['EDDH'])],
  ['OurAirports', () => fetchOurAirports()],
  ['FAA', () => fetchFaaStatus()],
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
  it('429', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'rate_limited', message: '429', detail: { status: 429, headers: { 'retry-after': '30' } } }); } });
    expect(['rate_limited', 'quota']).toContain(await kindOf(run()));
  });
});
