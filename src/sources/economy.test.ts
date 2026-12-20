/**
 * Adapter für Märkte, Energie, Statistik, Internet und Handel gegen die Proben aus Bericht D, dazu je Adapter: Sperrseite mit
 * HTTP 200, leere Antwort, fehlender Schlüssel und 429.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { fetchSource, testSource, useSources } from '@/core/source';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import {
  BLOCK, comtradeRow, ecbHicpCsv, eurostatFull, PINK_PAGE, pinkSheetXlsx, sample, sampleText, smardIndex, smardSeries, toBase64,
} from '@/modules/economy/logic/fixtures.test-util';
import energy, {
  fetchEnergyChartsPower, fetchEnergyChartsPrice, fetchEnergyChartsSignal, fetchEntsoePrices, fetchPowerPlantHead, fetchPowerPlants, fetchSmardChunk, fetchSmardIndex,
} from './energy.source';
import internet, { fetchIodaEvents, fetchIodaSummary, fetchRadarOutages } from './internet.source';
import maritime from './maritime.source';
import markets, {
  fetchEcbFx, fetchFredCsv, fetchFredInfo, fetchFredObservations, fetchFrankfurter, fetchPinkSheet, fetchPinkSheetPath, fetchTwelveData, FRED_CSV_TIMEOUT_MS,
  FRED_RETREAT_MS, fredBlock, resetFredBlock, resetPinkSheet,
} from './markets.source';
import statistics, { fetchEcbHicp, fetchEurostatHicp, fetchImfIndicator, fetchWorldBankAll, fetchWorldBankIndicator } from './statistics.source';
import trade, {
  checkRailTiles, fetchChokepointHistory, fetchChokepoints, fetchComtradePartners, fetchComtradeTotals, fetchRecentChokepointDays, resetComtradeQueue,
} from './trade.source';

const OWN = [...markets, ...energy, ...statistics, ...internet, ...trade];
const KEYS = ['fred', 'twelvedata', 'entsoe', 'cloudflare'];

const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
/** Schlüssel hinterlegt und Schlüsselquellen eingeschaltet, wie nach der Einrichtung durch den Nutzer */
const withKeys = (h: RpcHandlers = {}) => core({
  'secrets.status': () => KEYS.map((name) => ({ name, present: true, hint: null, hosts: [] })),
  'repo.list': ({ table }) => (table === 'sources' ? OWN.map((d) => ({ id: d.id, enabled: d.access === 'unavailable' ? 0 : 1 })) : []),
  ...h,
});
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);
/** Antwort wie vom Kern: JSON geparst, Text unverändert, Bytes als Base64 */
const answer = (body: string) => (req: NetRequest) => netResponse(req.responseType === 'json' ? JSON.parse(body) : req.responseType === 'base64' ? btoa(body) : body);
const kindOf = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.kind ?? String(e));
const PNG = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13));
const ENTSOE_XML = '<Publication_MarketDocument><TimeSeries><curveType>A01</curveType><Period><timeInterval><start>2026-12-17T23:00Z</start><end>2026-12-18T00:00Z</end></timeInterval><resolution>PT60M</resolution><Point><position>1</position><price.amount>101.2</price.amount></Point></Period></TimeSeries></Publication_MarketDocument>';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore([...OWN, ...maritime]);
  resetPinkSheet();
  resetFredBlock();
  resetComtradeQueue();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Definitionen', () => {
  it('jede Quelle hat Test, Lizenz, Zweck, Intervall; nicht nutzbare nennen den Grund', () => {
    for (const d of OWN) {
      expect(typeof d.test, d.id).toBe('function');
      expect(d.license.length, d.id).toBeGreaterThan(3);
      expect(d.attribution.length, d.id).toBeGreaterThan(3);
      expect(d.purpose.de && d.purpose.en, d.id).toBeTruthy();
      expect(['economy', 'infrastructure']).toContain(d.category);
      if (d.access === 'unavailable') expect(d.accessNote?.de.length, d.id).toBeGreaterThan(60);
      else expect(d.intervalSec, d.id).toBeGreaterThanOrEqual(600);
      if (d.access === 'key') expect(d.secrets?.length, d.id).toBe(1);
    }
    expect(OWN.some((d) => d.access === 'paid')).toBe(false);
    expect(OWN.filter((d) => d.access === 'key').map((d) => d.secrets![0]).sort()).toEqual([...KEYS].sort());
    // PortWatch ist in maritime.source.ts definiert und wird hier nicht ein zweites Mal angelegt
    expect(OWN.map((d) => d.id)).not.toContain('imf-portwatch');
    expect(new Set(OWN.map((d) => d.id)).size).toBe(OWN.length);
    // Yahoo wird nach Entscheidung 1 nicht verwendet
    expect(OWN.find((d) => d.id === 'yahoo-finance')).toMatchObject({ access: 'unavailable', accessNote: { de: expect.stringMatching(/Entscheidung 1/) } });
  });
  it('Abrufintervall passt zur Frequenz: Monatsdaten nicht häufiger als täglich, Tagesdaten nicht minütlich', () => {
    const interval = (id: string) => OWN.find((d) => d.id === id)!.intervalSec;
    expect(interval('worldbank-commodities')).toBeGreaterThanOrEqual(86_400);
    expect(interval('worldbank')).toBeGreaterThanOrEqual(86_400);
    expect(interval('imf-datamapper')).toBeGreaterThanOrEqual(86_400);
    expect(interval('comtrade-preview')).toBeGreaterThanOrEqual(86_400);
    expect(interval('eurostat')).toBeGreaterThanOrEqual(86_400);
    expect(interval('fred')).toBeGreaterThanOrEqual(3600);
    expect(interval('ecb-data')).toBeGreaterThanOrEqual(3600);
    expect(interval('energy-charts')).toBe(900);
  });
  it('nicht nutzbare Anbieter werden nie abgerufen', async () => {
    withKeys();
    for (const d of OWN.filter((x) => x.access === 'unavailable')) {
      expect(await testSource(d.id), d.id).toMatchObject({ ok: false });
      expect(await kindOf(fetchSource(d.id, { url: 'https://example.org/', expect: 'json', validate: (b) => b })), d.id).toBe('disabled');
    }
    expect(fetches()).toHaveLength(0);
  });
  it('Anbieter mit Schlüssel: ohne Schlüssel „Schlüssel fehlt", kein Abruf (auch eingeschaltet)', async () => {
    core({ 'repo.list': ({ table }) => (table === 'sources' ? OWN.map((d) => ({ id: d.id, enabled: 1 })) : []) });
    const runs = [() => fetchFredInfo('SP500'), () => fetchTwelveData('EUR/USD', 2), () => fetchEntsoePrices('10Y1001A1001A82H', 0, 86_400_000), () => fetchRadarOutages(2)];
    for (const run of runs) expect(await kindOf(run())).toBe('missing_secret');
    for (const id of ['fred-api', 'twelvedata', 'entsoe', 'cloudflare-radar']) expect(await testSource(id), id).toMatchObject({ ok: false, kind: 'missing_secret' });
    expect(fetches()).toHaveLength(0);
  });
});

describe('Märkte', () => {
  it('FRED: Probe, Adresse mit Startdatum, ohne Schlüssel', async () => {
    core({ 'net.fetch': answer(sampleText('fred_SP500.csv')) });
    const r = await fetchFredCsv('SP500', 'business-daily', { from: '2026-12-10' });
    expect(r.data.points.map((p) => p.v)).toEqual([6984.58, 6893.46, 6974.08]);
    expect(fetches()[0]).toMatchObject({ url: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=SP500&cosd=2026-12-10', sourceId: 'fred', responseType: 'text', expect: 'csv' });
    expect(() => fetchFredCsv('SP500;DROP', 'daily')).toThrow(RangeError);
    expect(await testSource('fred')).toMatchObject({ ok: true, count: 3 });
  });
  it('FRED-API mit Schlüssel: Platzhalter im Query, nie im Pfad', async () => {
    withKeys({ 'net.fetch': () => netResponse({ seriess: [{ id: 'SP500', last_updated: '2026-12-16 19:11:03-06' }] }) });
    expect((await fetchFredInfo('SP500')).data.lastUpdated).toBe(Date.parse('2026-12-17T01:11:03Z'));
    expect(fetches()[0].url).toBe('https://api.stlouisfed.org/fred/series?series_id=SP500&api_key={{secret:fred}}&file_type=json');
  });
  it('FRED-API mit Schlüssel: Beobachtungen nach Dokumentation, „." fehlt, Fehlerantwort ist unbrauchbar', async () => {
    const obs = { observation_start: '2026-12-10', observations: [
      { realtime_start: '2026-12-19', realtime_end: '2026-12-19', date: '2026-12-10', value: '6984.58' },
      { realtime_start: '2026-12-19', realtime_end: '2026-12-19', date: '2026-12-11', value: '.' },
      { realtime_start: '2026-12-19', realtime_end: '2026-12-19', date: '2026-12-12', value: '6974.08' },
    ] };
    withKeys({ 'net.fetch': () => netResponse(obs) });
    const r = await fetchFredObservations('SP500', 'business-daily', { from: '2026-12-10' });
    expect(r.data).toEqual({ points: [{ t: Date.UTC(2026, 11, 10), v: 6984.58, period: '2026-12-10' }, { t: Date.UTC(2026, 11, 12), v: 6974.08, period: '2026-12-12' }], missing: ['2026-12-11'] });
    expect(fetches()[0]).toMatchObject({ sourceId: 'fred-api', url: 'https://api.stlouisfed.org/fred/series/observations?series_id=SP500&api_key={{secret:fred}}&file_type=json&observation_start=2026-12-10' });
    withKeys({ 'net.fetch': () => netResponse({ error_code: 400, error_message: 'Bad Request.  The value for variable api_key is not registered.' }) });
    const e = await fetchFredObservations('SP500', 'business-daily').catch((x) => x);
    expect(e).toMatchObject({ kind: 'bad_payload', message: expect.stringMatching(/api_key is not registered/) });
  });
});

/**
 * FRED sperrt fredgraph.csv für Programme (FIX1, live 19.12.2026): curl bekam nach 8 s HTTP 403 „Access Denied" (Probe
 * `fred_fredgraph_403_akamai_2026-12-19.html`), der Kern nach 25 s eine Zeitüberschreitung. Vorher wartete jede Reihe 2 × 30 s.
 */
describe('FRED gesperrt: kurzes Zeitlimit und Rückzug', () => {
  const AKAMAI = sampleText('fred_fredgraph_403_akamai_2026-12-19.html');
  const denied = () => { throw new CoreError({ code: 'http_status', message: 'answered HTTP 403', detail: { status: 403, body: AKAMAI, headers: { 'content-type': 'text/html' } } }); };
  const hangs = () => { throw new CoreError({ code: 'timeout', message: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=SP500: error sending request' }); };
  const csvCalls = () => fetches().filter((f) => f.url.startsWith('https://fred.stlouisfed.org/'));

  it('12 s Zeitlimit, keine Wiederholung', async () => {
    core({ 'net.fetch': answer(sampleText('fred_SP500.csv')) });
    await fetchFredCsv('SP500', 'business-daily');
    expect(fetches()[0]).toMatchObject({ timeoutMs: FRED_CSV_TIMEOUT_MS, retries: 0 });
    expect(FRED_CSV_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
  });

  it('Zeitüberschreitung: „Vom Anbieter gesperrt" mit Grund, danach 6 h kein Abruf für keine Reihe', async () => {
    core({ 'net.fetch': hangs });
    const first = await fetchFredCsv('SP500', 'business-daily').catch((x) => x);
    expect(first).toMatchObject({ kind: 'blocked', sourceId: 'fred' });
    expect(first.message).toMatch(/Akamai; zuletzt keine Antwort binnen 12 s.*nicht umgangen.*FRED-API-Schlüssel/);
    expect(first.retryAt - Date.now()).toBeGreaterThan(FRED_RETREAT_MS - 5_000);
    expect(fredBlock()).toMatchObject({ cause: 'timeout', status: null });
    // andere Reihen: sofort gesperrt, ohne Abruf
    for (const id of ['DCOILBRENTEU', 'PCOPPUSDM', 'NASDAQCOM']) expect(await kindOf(fetchFredCsv(id, 'business-daily'))).toBe('blocked');
    expect(csvCalls()).toHaveLength(1);
    // der Quellenmanager sieht den Zustand
    expect(useSources.getState().byId.fred).toMatchObject({ lastKind: 'blocked', lastError: expect.stringMatching(/Akamai/) });
  });

  it('HTTP 403 „Access Denied" (echte Antwort) ist eine Sperre; der Rückzug überdauert einen Neustart', async () => {
    core({ 'net.fetch': denied });
    expect(await kindOf(fetchFredCsv('SP500', 'business-daily'))).toBe('blocked');
    expect(fredBlock()).toMatchObject({ cause: 'denied', status: 403 });
    resetFredBlock({ keepStored: true });
    core({ 'net.fetch': answer(sampleText('fred_SP500.csv')) });
    const again = await fetchFredCsv('SP500', 'business-daily').catch((x) => x);
    expect(again).toMatchObject({ kind: 'blocked', status: 403, message: expect.stringMatching(/HTTP 403 „Access Denied"/) });
    expect(csvCalls()).toHaveLength(1);
  });

  it('gleichzeitiger Start: bis zum ersten Ergebnis nur ein Abruf, die übrigen warten nicht je 12 s', async () => {
    let calls = 0;
    core({ 'net.fetch': async () => { calls++; await new Promise((r) => setTimeout(r, 5)); return hangs(); } });
    const ids = ['SP500', 'NASDAQCOM', 'DJIA', 'NIKKEI225', 'DCOILBRENTEU', 'DCOILWTICO', 'DHHNGSP', 'PCOPPUSDM', 'PALUMUSDM', 'WPU101'];
    const kinds = await Promise.all(ids.map((id) => kindOf(fetchFredCsv(id, 'business-daily'))));
    expect(kinds).toEqual(ids.map(() => 'blocked'));
    expect(calls).toBe(1);
  });

  it('nach dem ersten Erfolg laden Reihen gleichzeitig; andere Fehler lösen keinen Rückzug aus', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'network', message: 'offline' }); } });
    expect(await kindOf(fetchFredCsv('SP500', 'business-daily'))).toBe('offline');
    expect(fredBlock()).toBeNull();
    let open = 0, most = 0;
    core({ 'net.fetch': async (req) => { open++; most = Math.max(most, open); await new Promise((r) => setTimeout(r, 5)); open--; return answer(sampleText('fred_SP500.csv'))(req); } });
    await fetchFredCsv('SP500', 'business-daily');
    await Promise.all(['SP500', 'SP500', 'SP500'].map((id, i) => fetchFredCsv(id, 'business-daily', { from: `2026-12-0${i + 1}` })));
    expect(most).toBe(3);
  });

  it('Verbindungstest und „Neu laden" versuchen es trotz Rückzug, aber nur einmal je neuer Sperre', async () => {
    core({ 'net.fetch': hangs });
    await fetchFredCsv('SP500', 'business-daily').catch(() => {});
    expect(csvCalls()).toHaveLength(1);
    expect(await testSource('fred')).toMatchObject({ ok: false, kind: 'blocked' });
    expect(csvCalls()).toHaveLength(2);
    // zwei gleichzeitige erzwungene Abrufe: der zweite sieht die frische Sperre des ersten
    await Promise.all([fetchFredCsv('SP500', 'business-daily', { force: true }), fetchFredCsv('DJIA', 'business-daily', { force: true })].map((p) => p.catch(() => {})));
    expect(csvCalls()).toHaveLength(3);
    // gelingt es wieder, ist der Rückzug vorbei
    core({ 'net.fetch': answer(sampleText('fred_SP500.csv')) });
    expect(await testSource('fred')).toMatchObject({ ok: true, count: 3 });
    expect(fredBlock()).toBeNull();
    expect(await kindOf(fetchFredCsv('SP500', 'business-daily'))).toBe('ok');
  });

  it('nach Ablauf des Rückzugs ein neuer Versuch', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.UTC(2026, 11, 19, 1, 0));
      core({ 'net.fetch': hangs });
      await fetchFredCsv('SP500', 'business-daily').catch(() => {});
      vi.setSystemTime(Date.UTC(2026, 11, 19, 1, 0) + FRED_RETREAT_MS - 1_000);
      expect(await kindOf(fetchFredCsv('SP500', 'business-daily'))).toBe('blocked');
      expect(csvCalls()).toHaveLength(1);
      vi.setSystemTime(Date.UTC(2026, 11, 19, 1, 0) + FRED_RETREAT_MS + 1_000);
      core({ 'net.fetch': answer(sampleText('fred_SP500.csv')) });
      expect(await kindOf(fetchFredCsv('SP500', 'business-daily'))).toBe('ok');
      expect(csvCalls()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('EZB: alle Katalogwährungen in einem Abruf, nur Daten', async () => {
    core({ 'net.fetch': answer(sampleText('ecb_exr.csv')) });
    const r = await fetchEcbFx({ from: '2026-06-18' });
    expect(r.data.map((x) => x.currency)).toEqual(['JPY', 'JPY', 'USD', 'USD']);
    expect(fetches()[0].url).toBe('https://data-api.ecb.europa.eu/service/data/EXR/D.USD+GBP+CHF+JPY+CNY.EUR.SP00.A?format=csvdata&detail=dataonly&startPeriod=2026-06-18');
    expect(await testSource('ecb-data')).toMatchObject({ ok: true, message: expect.stringMatching(/EUR\/USD 1\.0711 \(2026-12-17\)/) });
  });
  it('Frankfurter: neuester Kurs und Zeitreihe', async () => {
    core({ 'net.fetch': answer(sampleText('frankfurter_latest.json')) });
    expect((await fetchFrankfurter('USD')).data.points[0].v).toBe(1.0711);
    await fetchFrankfurter('JPY', { from: '2026-01-02' });
    expect(fetches().map((f) => f.url)).toEqual([
      'https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD', 'https://api.frankfurter.dev/v1/2026-01-02..?base=EUR&symbols=JPY',
    ]);
  });
  it('Pink Sheet: Link von der Seite, Excel-Datei über denselben Host, einmal entpackt (erfundene Testwerte)', async () => {
    const xlsx = toBase64(await pinkSheetXlsx());
    core({ 'net.fetch': (req) => netResponse(req.url.endsWith('.xlsx') ? xlsx : PINK_PAGE) });
    const a = await fetchPinkSheet();
    const b = await fetchPinkSheet();
    expect(a.value.columns.map((c) => c.name)).toContain('Gold');
    expect(b.value).toBe(a.value);
    expect(fetches().map((f) => [f.url, f.responseType])).toEqual([
      ['https://www.worldbank.org/en/research/commodity-markets', 'text'],
      ['https://thedocs.worldbank.org/en/doc/74e8be41ceb20fa0da750cda2f6b9e4e-0050012026/related/CMO-Historical-Data-Monthly.xlsx', 'base64'],
      ['https://www.worldbank.org/en/research/commodity-markets', 'text'],
    ]);
    expect(await testSource('worldbank-commodities')).toMatchObject({ ok: true, message: 'Monatsdatei gefunden: CMO-Historical-Data-Monthly.xlsx' });
  });
  it('Pink Sheet: echte Datei vom 02.12.2026 (gekürzt auf Kopf und drei Monate) liefert die Werte der Weltbank', async () => {
    const real = readFileSync('docs/research/samples/pinksheet_monthly_prices_tail.xlsx');
    const xlsx = toBase64(new Uint8Array(real));
    core({ 'net.fetch': (req) => netResponse(req.url.endsWith('.xlsx') ? xlsx : PINK_PAGE) });
    const { value } = await fetchPinkSheet();
    expect(value.updated).toBe(Date.UTC(2026, 11, 2));
    const last = (name: string) => {
      const c = value.columns.find((x) => x.name === name)!;
      return [c.unit, c.values.at(-1)];
    };
    expect(value.periods.slice(-3)).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(last('Gold')).toEqual(['($/troy oz)', 3821]);
    expect(last('Silver')).toEqual(['($/troy oz)', 47.4]);
    expect(last('Natural gas, Europe')).toEqual(['($/mmbtu)', 28.37]);
    expect(last('Iron ore, cfr spot')).toEqual(['($/dmtu)', 90.6]);
  });
  it('Pink Sheet: HTML statt Excel und Excel ohne Gold sind Abruffehler', async () => {
    core({ 'net.fetch': (req) => netResponse(req.url.endsWith('.xlsx') ? btoa('<!DOCTYPE html><html><head><title>Error</title></head></html>') : PINK_PAGE) });
    expect(await kindOf(fetchPinkSheet())).toBe('bad_payload');
    resetPinkSheet();
    const noGold = toBase64(await pinkSheetXlsx({ withoutGold: true }));
    core({ 'net.fetch': (req) => netResponse(req.url.endsWith('.xlsx') ? noGold : PINK_PAGE) });
    await expect(fetchPinkSheet()).rejects.toMatchObject({ kind: 'bad_payload', message: expect.stringMatching(/Gold/) });
  });
  it('Twelve Data: Fehler im Inhalt mit HTTP 200 (429 pausiert, 401 Schlüssel abgelehnt)', async () => {
    withKeys({ 'net.fetch': () => netResponse({ code: 401, message: 'apikey is incorrect', status: 'error' }) });
    await expect(fetchTwelveData('EUR/USD', 2)).rejects.toMatchObject({ kind: 'http', status: 401 });
    withKeys({ 'net.fetch': () => netResponse({ code: 429, message: 'run out of API credits', status: 'error' }) });
    expect(await kindOf(fetchTwelveData('EUR/USD', 2))).toBe('rate_limited');
    const n = fetches().length;
    expect(await kindOf(fetchTwelveData('EUR/USD', 2))).toBe('rate_limited');
    expect(fetches()).toHaveLength(n);
    expect(fetches()[1].url).toBe('https://api.twelvedata.com/time_series?symbol=EUR%2FUSD&interval=1h&outputsize=2&timezone=UTC&apikey={{secret:twelvedata}}');
  });
});

describe('Energie', () => {
  it('Energy-Charts: Preis, Erzeugung, Ampel aus den Proben', async () => {
    core({ 'net.fetch': (req) => answer(sampleText(req.url.includes('/price') ? 'energycharts_price.json' : req.url.includes('/signal') ? 'energycharts_signal.json' : 'energycharts_public_power.json'))(req) });
    expect((await fetchEnergyChartsPrice('DE-LU', '2026-12-15', '2026-12-16')).data.points).toHaveLength(3);
    expect(Object.keys((await fetchEnergyChartsPower('DE', '2026-12-16', '2026-12-17')).data.types)).toHaveLength(2);
    expect((await fetchEnergyChartsSignal('DE')).data.signal).toEqual([2, 2, 2]);
    expect(fetches().map((f) => f.url)).toEqual([
      'https://api.energy-charts.info/price?bzn=DE-LU&start=2026-12-15&end=2026-12-16',
      'https://api.energy-charts.info/public_power?country=de&start=2026-12-16&end=2026-12-17',
      'https://api.energy-charts.info/signal?country=de',
    ]);
    expect(() => fetchEnergyChartsPrice('DE-LU&x=1', '2026-12-15', '2026-12-16')).toThrow(RangeError);
  });
  it('SMARD: Index und Wochenabschnitt aus den (gekürzten) Proben', async () => {
    core({ 'net.fetch': (req) => netResponse(req.url.includes('index_') ? smardIndex() : smardSeries()) });
    const idx = await fetchSmardIndex(4169, 'DE-LU', 'hour');
    expect(idx.data[0]).toBe(1538344800000);
    const chunk = await fetchSmardChunk(4169, 'DE-LU', 'quarterhour', 1797202800000);
    expect(chunk.data.points[0].v).toBe(179.62);
    expect(fetches().map((f) => f.url)).toEqual([
      'https://www.smard.de/app/chart_data/4169/DE-LU/index_hour.json',
      'https://www.smard.de/app/chart_data/4169/DE-LU/4169_DE-LU_quarterhour_1797202800000.json',
    ]);
  });
  it('ENTSO-E mit Schlüssel: Token im Query, XML erwartet', async () => {
    withKeys({ 'net.fetch': () => netResponse(ENTSOE_XML) });
    const r = await fetchEntsoePrices('10Y1001A1001A82H', Date.UTC(2026, 11, 17, 23), Date.UTC(2026, 11, 18));
    expect(r.data.points).toEqual([{ t: Date.UTC(2026, 11, 17, 23), v: 101.2, period: '2026-12-17T23:00Z' }]);
    expect(fetches()[0]).toMatchObject({
      url: 'https://web-api.tp.entsoe.eu/api?documentType=A44&in_Domain=10Y1001A1001A82H&out_Domain=10Y1001A1001A82H&periodStart=202612172300&periodEnd=202612180000&securityToken={{secret:entsoe}}',
      expect: 'xml',
    });
  });
  it('WRI: Verbindungstest liest nur den Anfang, Ebene die ganze Datei', async () => {
    const csv = 'country,country_long,name,gppd_idnr,capacity_mw,latitude,longitude,primary_fuel\nDEU,Germany,A,X,10,52,10,Coal\n';
    core({ 'net.fetch': answer(csv) });
    expect(await testSource('wri-gppd')).toMatchObject({ ok: true, count: 8 });
    // Live 18.12.2026: ein Teilbereich der gzip-Antwort von GitHub lässt sich nicht entpacken, deshalb unkomprimiert anfordern
    expect(fetches()[0]).toMatchObject({ headers: { Range: 'bytes=0-2047', 'Accept-Encoding': 'identity' }, cacheTtlSec: 0 });
    expect((await fetchPowerPlants()).data[0]).toMatchObject({ iso3: 'DEU', capacityMw: 10 });
    expect(fetches()[1].url).toBe('https://raw.githubusercontent.com/wri/global-power-plant-database/master/output_database/global_power_plant_database.csv');
    expect(fetches()[1].headers).toBeUndefined();
  });
});

describe('Statistik', () => {
  it('Eurostat: Abruf je Gebiet ab Monat; Probe mit Dimensionen', async () => {
    core({ 'net.fetch': () => netResponse(eurostatFull()) });
    const r = await fetchEurostatHicp('DE', { since: '2025-01' });
    expect(r.data.byGeo.DE.points.at(-1)).toMatchObject({ period: '2026-11', v: 2.7 });
    expect(fetches()[0].url).toBe('https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_minr?format=JSON&lang=EN&geo=DE&coicop18=TOTAL&unit=RCH_A&sinceTimePeriod=2025-01');
    expect(await testSource('eurostat')).toMatchObject({ ok: true, message: 'HICP Deutschland 2026-11: 2.7 %' });
  });
  it('EZB-HICP als Ersatz', async () => {
    core({ 'net.fetch': answer(ecbHicpCsv()) });
    expect((await fetchEcbHicp('U2', { since: '2026-01' })).data.find((x) => x.key.endsWith('.ANR'))?.value).toBe(3.7);
    expect(fetches()[0].url).toBe('https://data-api.ecb.europa.eu/service/data/HICP/M.U2.N.000000.4D0.ANR?format=csvdata&detail=dataonly&startPeriod=2026-01');
  });
  it('Weltbank: ein Land und alle Länder seitenweise', async () => {
    core({ 'net.fetch': answer(sampleText('worldbank.json')) });
    expect((await fetchWorldBankIndicator('DEU', 'NY.GDP.MKTP.CD')).data.rows).toHaveLength(2);
    const pages = sample('worldbank.json');
    core({ 'net.fetch': (req) => netResponse([{ ...pages[0], pages: 2, page: Number(new URL(req.url).searchParams.get('page')) }, pages[1]]) });
    const all = await fetchWorldBankAll('NY.GDP.MKTP.CD', 2020, 2026);
    expect(all.rows).toHaveLength(4);
    expect(fetches().slice(-2).map((f) => new URL(f.url).searchParams.get('page'))).toEqual(['1', '2']);
    expect(fetches().at(-1)!.url).toContain('/country/all/indicator/NY.GDP.MKTP.CD?format=json&per_page=20000&date=2020:2026&page=2');
  });
  it('IWF: Prognosejahre gekennzeichnet', async () => {
    core({ 'net.fetch': answer(sampleText('imf_datamapper.json')) });
    const r = await fetchImfIndicator('NGDP_RPCH', 'DEU', 2027);
    expect(r.data.points.every((p) => p.projection)).toBe(true);
    expect(fetches()[0].url).toBe('https://www.imf.org/external/datamapper/api/v1/NGDP_RPCH/DEU');
  });
});

describe('Internet', () => {
  it('IODA: Fenster auf 10 Minuten gerundet, höchstens 7 Tage', async () => {
    core({ 'net.fetch': answer(sampleText('ioda_events.json')) });
    const until = Date.UTC(2026, 11, 17, 20, 58, 13);
    const r = await fetchIodaEvents(until - 30 * 86_400_000, until);
    expect(r.data.map((e) => e.country)).toEqual(['BW', 'PF']);
    const u = new URL(fetches()[0].url);
    expect(Number(u.searchParams.get('until')) % 600).toBe(0);
    expect(Number(u.searchParams.get('until')) - Number(u.searchParams.get('from'))).toBe(7 * 86_400);
    expect(u.origin + u.pathname).toBe('https://api.ioda.inetintel.cc.gatech.edu/v2/outages/events');
    core({ 'net.fetch': answer(sampleText('ioda_summary.json')) });
    expect((await fetchIodaSummary(3)).data).toHaveLength(2);
    expect(await testSource('ioda')).toMatchObject({ ok: true, count: 2 });
  });
  it('Cloudflare Radar: Token im Kopf, nicht in der Adresse', async () => {
    withKeys({ 'net.fetch': () => netResponse({ success: true, errors: [], result: { annotations: [] } }) });
    expect((await fetchRadarOutages(2)).data).toEqual([]);
    expect(fetches()[0]).toMatchObject({ url: 'https://api.cloudflare.com/client/v4/radar/annotations/outages?limit=2&dateRange=7d&format=json', headers: { Authorization: 'Bearer {{secret:cloudflare}}' } });
  });
});

describe('Handel', () => {
  it('Comtrade: ein Jahr je Abruf, Weltsumme, Partner', async () => {
    const { body, row } = comtradeRow();
    core({ 'net.fetch': (req) => netResponse(req.url.includes('period=2023') ? { ...body, data: [row] } : { ...body, count: 0, data: [] }) });
    expect((await fetchComtradeTotals(276, 'X', [2023, 2022])).data.points.map((p) => p.period)).toEqual(['2023']);
    expect(fetches().map((f) => f.url)).toEqual([
      'https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode=276&period=2022&cmdCode=TOTAL&flowCode=X&partnerCode=0',
      'https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode=276&period=2023&cmdCode=TOTAL&flowCode=X&partnerCode=0',
    ]);
    expect((await fetchComtradePartners(276, 'X', 2023)).data).toEqual([]);
    expect(fetches()[2].url).toContain('includeDesc=true');
    await expect(fetchComtradeTotals(276, 'X', Array.from({ length: 13 }, (_, i) => 2010 + i))).rejects.toThrow(RangeError);
  });
  it('Comtrade live (18.12.2026): echte Antwort je Jahr; mehrere Zeiträume lehnt die Vorschau mit HTTP 400 ab', async () => {
    const real = sample('comtrade_preview_total_2023.json');
    core({ 'net.fetch': (req) => {
      const periods = new URL(req.url).searchParams.get('period')!.split(',');
      if (periods.length > 1) throw new CoreError({ code: 'http_status', message: 'HTTP 400', detail: { status: 400, body: sampleText('comtrade_preview_400_periods.json') } });
      return netResponse(periods[0] === '2023' ? real : { ...real, count: 0, data: [] });
    } });
    const r = await fetchComtradeTotals(276, 'X', [2021, 2022, 2023]);
    expect(r.data.points).toEqual([{ t: Date.UTC(2023, 0, 1), v: 1711347832972.371, period: '2023' }]);
    expect(fetches()).toHaveLength(3);
    for (const f of fetches()) expect(new URL(f.url).searchParams.get('period')).toMatch(/^\d{4}$/);
  });
  it('Comtrade: Ausfuhr, Einfuhr und Partner gleichzeitig angefragt → Abrufe nacheinander (U10: sonst 429)', async () => {
    const { body, row } = comtradeRow();
    let open = 0, most = 0;
    const order: string[] = [];
    core({ 'net.fetch': async (req) => {
      open++; most = Math.max(most, open);
      const u = new URL(req.url);
      order.push(`${u.searchParams.get('flowCode')}${u.searchParams.get('period')}${u.searchParams.has('includeDesc') ? 'p' : ''}`);
      await new Promise((r) => setTimeout(r, 3));
      open--;
      return netResponse({ ...body, data: [row] });
    } });
    await Promise.all([
      fetchComtradeTotals(276, 'X', [2022, 2023]), fetchComtradeTotals(276, 'M', [2022, 2023]), fetchComtradePartners(276, 'X', 2023),
    ]);
    expect(most).toBe(1);
    expect(order).toEqual(['X2022', 'M2022', 'X2023p', 'X2023', 'M2023']);
  });
  it('Comtrade: Abbruch in der Schlange gibt den Platz frei, ohne die anderen zu stören', async () => {
    const { body, row } = comtradeRow();
    core({ 'net.fetch': async () => { await new Promise((r) => setTimeout(r, 3)); return netResponse({ ...body, data: [row] }); } });
    const ctl = new AbortController();
    const first = fetchComtradeTotals(276, 'X', [2023]);
    const second = fetchComtradeTotals(276, 'M', [2023], { signal: ctl.signal });
    const third = fetchComtradeTotals(276, 'X', [2022]);
    ctl.abort();
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    await Promise.all([first, third]);
    expect(fetches().map((f) => `${new URL(f.url).searchParams.get('flowCode')}${new URL(f.url).searchParams.get('period')}`)).toEqual(['X2023', 'X2022']);
  });
  it('PortWatch über die vorhandene Quelle imf-portwatch: Engpässe, jüngste Tage, Verlauf seitenweise', async () => {
    const dc = sample('portwatch_dc.json');
    core({ 'net.fetch': (req) => netResponse(req.url.includes('chokepoints_database') ? sample('portwatch_chdb.json') : req.url.includes('resultOffset=0') ? dc : { ...dc, exceededTransferLimit: false }) });
    expect((await fetchChokepoints()).data.list).toHaveLength(2);
    expect((await fetchRecentChokepointDays(1000)).data.days).toHaveLength(2);
    const h = await fetchChokepointHistory('chokepoint1', 2025);
    expect(h.days).toHaveLength(4);
    expect(fetches().every((f) => f.sourceId === 'imf-portwatch')).toBe(true);
    expect(fetches().at(-2)!.url).toBe("https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Chokepoints_Data/FeatureServer/0/query?where=portid%3D'chokepoint1'%20AND%20year%3E%3D2025&outFields=date,year,month,day,portid,portname,n_total,n_tanker,n_container,n_dry_bulk,n_general_cargo,n_roro,n_cargo,capacity&orderByFields=date%20ASC&resultOffset=0&resultRecordCount=2000&returnGeometry=false&f=json");
    await expect(fetchChokepointHistory("chokepoint1' OR 1=1", 2025)).rejects.toThrow(RangeError);
  });
  it('OpenRailwayMap: Kachel als PNG; Sperrseite ist gesperrt', async () => {
    core({ 'net.fetch': () => netResponse(PNG) });
    expect(await testSource('openrailwaymap')).toMatchObject({ ok: true });
    expect(fetches()[0]).toMatchObject({ url: 'https://tiles.openrailwaymap.org/standard/5/16/10.png', responseType: 'base64' });
  });
});

/** Jeder Adapter: Sperrseite mit HTTP 200 und leere Antwort sind Fehler, nie „keine Treffer"; 429 pausiert; fehlender Schlüssel bleibt erkennbar */
describe.each([
  ['FRED CSV', () => fetchFredCsv('SP500', 'business-daily')],
  ['FRED API', () => fetchFredInfo('SP500')],
  ['EZB Kurse', () => fetchEcbFx()],
  ['EZB HICP', () => fetchEcbHicp('DE')],
  ['Frankfurter', () => fetchFrankfurter('USD')],
  ['Pink-Sheet-Seite', () => fetchPinkSheetPath()],
  ['Pink-Sheet-Datei', () => fetchPinkSheet()],
  ['Twelve Data', () => fetchTwelveData('EUR/USD', 2)],
  ['Energy-Charts Preis', () => fetchEnergyChartsPrice('DE-LU', '2026-12-15', '2026-12-16')],
  ['Energy-Charts Erzeugung', () => fetchEnergyChartsPower('DE', '2026-12-16', '2026-12-17')],
  ['Energy-Charts Ampel', () => fetchEnergyChartsSignal('DE')],
  ['SMARD Index', () => fetchSmardIndex(4169, 'DE-LU', 'hour')],
  ['SMARD Abschnitt', () => fetchSmardChunk(4169, 'DE-LU', 'hour', 1797202800000)],
  ['ENTSO-E', () => fetchEntsoePrices('10Y1001A1001A82H', 0, 86_400_000)],
  ['WRI Kopf', () => fetchPowerPlantHead()],
  ['WRI', () => fetchPowerPlants()],
  ['Eurostat', () => fetchEurostatHicp('DE')],
  ['Weltbank', () => fetchWorldBankIndicator('DEU', 'NY.GDP.MKTP.CD')],
  ['IWF', () => fetchImfIndicator('NGDP_RPCH', 'DEU', 2026)],
  ['IODA Ereignisse', () => fetchIodaEvents(Date.now() - 86_400_000, Date.now())],
  ['IODA Übersicht', () => fetchIodaSummary()],
  ['Cloudflare Radar', () => fetchRadarOutages()],
  ['Comtrade', () => fetchComtradeTotals(276, 'X', [2023])],
  ['PortWatch Engpässe', () => fetchChokepoints()],
  ['PortWatch Tage', () => fetchRecentChokepointDays()],
  ['OpenRailwayMap', () => checkRailTiles()],
] as const)('%s', (_, run) => {
  const body = (text: string) => (req: NetRequest) => netResponse(req.responseType === 'base64' ? btoa(text) : text);
  it('Sperrseite mit HTTP 200 (vom Frontend erkannt)', async () => {
    withKeys({ 'net.fetch': body(BLOCK) });
    expect(await kindOf(run())).toBe('blocked');
  });
  it('Sperrseite (vom Kern gemeldet)', async () => {
    withKeys({ 'net.fetch': () => { throw new CoreError({ code: 'blocked', message: 'challenge', detail: { status: 200 } }); } });
    expect(await kindOf(run())).toBe('blocked');
  });
  it('leere Antwort', async () => {
    withKeys({ 'net.fetch': body('') });
    expect(await kindOf(run())).toBe('bad_payload');
    withKeys({ 'net.fetch': () => { throw new CoreError({ code: 'invalid', message: 'empty', detail: { reason: 'empty' } }); } });
    expect(await kindOf(run())).toBe('bad_payload');
  });
  it('fehlender Schlüssel (vom Kern gemeldet) bleibt erkennbar; freie Quellen senden keinen Platzhalter', async () => {
    withKeys({ 'net.fetch': () => { throw new CoreError({ code: 'missing_secret', message: 'secret x is not set' }); } });
    expect(await kindOf(run())).toBe('missing_secret');
    for (const f of fetches()) if (!['fred-api', 'twelvedata', 'entsoe', 'cloudflare-radar'].includes(f.sourceId!)) expect(JSON.stringify(f)).not.toContain('{{secret:');
  });
  it('429 pausiert die Quelle', async () => {
    withKeys({ 'net.fetch': () => { throw new CoreError({ code: 'rate_limited', message: '429', detail: { status: 429, headers: { 'retry-after': '120' } } }); } });
    expect(await kindOf(run())).toBe('rate_limited');
    const n = fetches().length;
    expect(await kindOf(run())).toBe('rate_limited');
    expect(fetches()).toHaveLength(n);
  });
});
