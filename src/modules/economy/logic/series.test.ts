/**
 * Katalog und `series()`: DAX ohne Abruf, Gold und Silber monatlich, Verzögerung je Reihe, Zeitraumfilter, Veränderung,
 * Ersatzquellen, „Abruf fehlgeschlagen" getrennt von „keine Treffer", Schlüsselreihen, Zwischenspeicher, Hook.
 */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { loadSources } from '@/core/source';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import energy from '@/sources/energy.source';
import internet from '@/sources/internet.source';
import maritime from '@/sources/maritime.source';
import markets, { resetFredBlock, resetPinkSheet } from '@/sources/markets.source';
import statistics from '@/sources/statistics.source';
import trade from '@/sources/trade.source';
import { GROUPS, SERIES, seriesDef } from './catalog';
import { comtradeRow, ecbHicpCsv, eurostatFull, PINK_PAGE, pinkSheetXlsx, sample, sampleText, smardSeries, toBase64 } from './fixtures.test-util';
import { PROVIDERS, SMARD_MAX_CHUNKS } from './providers';
import { availabilityNow, catalog, clearSeriesCache, rangesFor, series, useSeries, type SeriesView } from './series';

const SOURCES = [...markets, ...energy, ...statistics, ...internet, ...trade, ...maritime];
const NOW = Date.UTC(2026, 11, 17, 21, 0);
const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);
const http = (status: number) => () => { throw new CoreError({ code: 'http_status', message: String(status), detail: { status, body: '' } }); };
const text = (body: string) => () => netResponse(body);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore(SOURCES);
  resetPinkSheet();
  resetFredBlock();
  clearSeriesCache();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Katalog', () => {
  it('jede Reihe aus Anforderung 27 hat Name, Einheit, Frequenz, Quelle, Lizenz, Verzögerung und Verfügbarkeit', () => {
    expect(SERIES.length).toBeGreaterThanOrEqual(29);
    for (const s of SERIES) {
      expect(s.name.de && s.name.en, s.id).toBeTruthy();
      expect(s.delay.de.length, s.id).toBeGreaterThan(8);
      expect(s.delay.en.length, s.id).toBeGreaterThan(8);
      expect(s.updates.de && s.updates.en, s.id).toBeTruthy();
      expect(s.unit, s.id).toBeTruthy();
      expect(GROUPS.map((g) => g.id), s.id).toContain(s.group);
      if (s.availability === 'unavailable') {
        expect(s.reason?.de.length, s.id).toBeGreaterThan(80);
        expect(PROVIDERS[s.id], s.id).toBeUndefined();
      } else {
        expect(s.license.length, s.id).toBeGreaterThan(3);
        // Katalog und Anbieterliste nennen dieselben Quellen in derselben Reihenfolge
        expect(PROVIDERS[s.id].map((p) => p.sourceId), s.id).toEqual(s.sources);
        for (const id of s.sources) expect(SOURCES.some((d) => d.id === id), `${s.id}: ${id}`).toBe(true);
        expect(rangesFor(s.id).length, s.id).toBeGreaterThan(0);
      }
      if (s.availability === 'key') expect(s.reason?.de, s.id).toMatch(/Schlüssel/);
    }
    // Abdeckung von Anforderung 27
    const groups = new Set(SERIES.map((s) => s.group));
    for (const g of ['indices', 'fx', 'precious-metals', 'oil-gas', 'power', 'industrial-metals', 'steel', 'inflation', 'trade']) expect(groups.has(g as never), g).toBe(true);
    for (const id of ['dax', 'sp500', 'nasdaq', 'gold', 'silver', 'brent', 'gas-europe', 'power-de', 'copper', 'steel-ppi-us', 'hicp-de', 'trade-de-exports']) expect(seriesDef(id), id).not.toBeNull();
  });
  it('DAX und Euro Stoxx: nicht verfügbar mit Begründung (Entscheidung 1)', () => {
    for (const id of ['dax', 'eurostoxx50']) {
      expect(seriesDef(id)).toMatchObject({ availability: 'unavailable', sources: [] });
      expect(seriesDef(id)!.reason!.de).toMatch(/Yahoo.*nicht verwendet/);
      expect(rangesFor(id)).toEqual([]);
      expect(availabilityNow(id).status).toBe('unavailable');
    }
    expect(SERIES.filter((s) => s.availability === 'unavailable').map((s) => s.id)).toEqual(['dax', 'eurostoxx50']);
  });
  it('Gold und Silber: monatlich, Weltbank, so gekennzeichnet', () => {
    for (const id of ['gold', 'silver']) {
      expect(seriesDef(id)).toMatchObject({ frequency: 'monthly', sources: ['worldbank-commodities'], availability: 'ok' });
      expect(seriesDef(id)!.name.de).toMatch(/Monatsdurchschnitt/);
      expect(seriesDef(id)!.delay.de).toMatch(/Monatsdurchschnitt.*keine Tageskurse/);
      expect(rangesFor(id)).toEqual(['1Y', '5Y', 'MAX']);
    }
  });
  it('Zeiträume je Reihe folgen Frequenz und Anbietern', () => {
    expect(rangesFor('sp500')).toEqual(['1W', '1M', '3M', '1Y', '5Y', 'MAX']);
    expect(rangesFor('power-de')).toEqual(['1D', '1W', '1M', '3M', '1Y', '5Y', 'MAX']);
    expect(rangesFor('fx-eur-usd-hourly')).toEqual(['1D', '1W', '1M']);
    expect(rangesFor('trade-de-exports')).toEqual(['5Y', 'MAX']);
    expect(rangesFor('hicp-de')).toEqual(['1Y', '5Y', 'MAX']);
  });
  it('keine inoffizielle Quelle; Katalog mit Verfügbarkeit jetzt', () => {
    const list = catalog();
    expect(list).toHaveLength(SERIES.length);
    expect(list.find((c) => c.def.id === 'fx-eur-usd-hourly')!.availability.status).toBe('ok'); // Zustand der Quellen noch unbekannt
  });
});

describe('series(): DAX, Gold, Zeiträume', () => {
  it('DAX: „nicht verfügbar" mit Grund und ohne Abruf', async () => {
    const r = await series('dax', '1M');
    expect(r).toMatchObject({ status: 'unavailable', points: [], source: null, unofficial: false, reason: { de: expect.stringMatching(/Bundesbank/) } });
    expect(r.delay.status.de).toBe('Noch nicht abgerufen');
    expect(rpc.mock.calls.filter(([c]) => c === 'net.fetch')).toHaveLength(0);
  });
  it('unbekannte Reihe oder unpassender Zeitraum: RangeError ohne Abruf', async () => {
    await expect(series('nope', '1Y')).rejects.toThrow(RangeError);
    await expect(series('gold', '1W')).rejects.toThrow(/passt nicht/);
    await expect(series('sp500', '1D')).rejects.toThrow(RangeError);
    expect(fetches()).toHaveLength(0);
  });
  it('Gold monatlich aus dem Pink Sheet (erfundene Testwerte): zwölf Monate, Lücke „…" fehlend, Stand laut Anbieter', async () => {
    const xlsx = toBase64(await pinkSheetXlsx({ goldGapAt: 5 }));
    core({ 'net.fetch': (req) => netResponse(req.url.endsWith('.xlsx') ? xlsx : PINK_PAGE) });
    const r = await series('gold', '1Y', { now: NOW });
    expect(r).toMatchObject({ status: 'ok', resolution: 'monthly', unit: 'USD/troy oz', unofficial: false, source: { id: 'worldbank-commodities', license: 'CC BY 4.0 (Weltbank)' } });
    expect(r.points.map((p) => p.period)).toEqual(['2025-12', '2026-01', '2026-02', '2026-03', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
    expect(r.missing).toEqual(['2026-04']);
    expect(r.latest!.period).toBe('2026-11');
    expect(r.change).toMatchObject({ unit: 'percent', label: { de: 'gegenüber dem Vormonat (Oktober 2026)' } });
    expect(r.delay).toMatchObject({ latestPeriod: '2026-11', providerUpdatedAt: Date.UTC(2026, 11, 2), stale: false, nominal: { de: expect.stringMatching(/Monatsdurchschnitt/) } });
    expect(r.delay.status.de).toMatch(/^Letzter Wert: November 2026 \(Ende des Zeitraums vor 17 Tagen\)$/);
    // Silber aus derselben Datei, ohne zweiten Download der Excel-Datei
    const n = fetches().filter((f) => f.url.endsWith('.xlsx')).length;
    expect((await series('silver', 'MAX', { now: NOW })).points).toHaveLength(13);
    expect(fetches().filter((f) => f.url.endsWith('.xlsx'))).toHaveLength(n);
  });
  it('S&P 500 aus der FRED-Probe: Zeitraum, Veränderung zum vorherigen Handelstag, Verzögerung', async () => {
    core({ 'net.fetch': text(sampleText('fred_SP500.csv')) });
    const r = await series('sp500', '1W', { now: NOW });
    expect(r.points.map((p) => p.v)).toEqual([6984.58, 6893.46, 6974.08]);
    expect(r.change!.label.de).toBe('gegenüber dem vorherigen Handelstag (15.12.2026)');
    expect(r.change!.pct).toBeCloseTo(((6974.08 - 6893.46) / 6893.46) * 100, 6);
    expect(r.rangeChange).toMatchObject({ basis: 'range', label: { de: 'im Zeitraum (seit 14.12.2026)' } });
    expect(r.delay).toMatchObject({ latestPeriod: '2026-12-16', ageMinutes: 21 * 60, nominal: { de: expect.stringMatching(/1 Handelstag verzögert/) } });
    expect(r.unit).toBe('Punkte');
    expect(fetches()[0].url).toBe('https://fred.stlouisfed.org/graph/fredgraph.csv?id=SP500&cosd=2026-06-17');
    expect(fetches()[0].cacheTtlSec).toBe(3 * 3600);
  });
  it('FRED gesperrt (FIX1): erste Reihe meldet „Vom Anbieter gesperrt" mit nächstem Versuch, weitere Reihen ohne Abruf', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'timeout', message: 'error sending request' }); } });
    const e = await series('sp500', '1W', { now: NOW }).catch((x) => x);
    expect(e).toMatchObject({ kind: 'blocked', sourceId: 'fred', retryAt: expect.any(Number) });
    for (const id of ['nasdaq', 'brent', 'copper', 'steel-ppi-us']) {
      const period = seriesDef(id)!.frequency === 'monthly' ? '1Y' : '1W';
      expect(await series(id, period, { now: NOW }).catch((x) => x.kind)).toBe('blocked');
    }
    expect(fetches()).toHaveLength(1);
    expect(fetches()[0]).toMatchObject({ timeoutMs: 12_000, retries: 0 });
  });
  it('FRED mit Schlüssel: offizielle API statt fredgraph.csv, Quelle „FRED API" genannt', async () => {
    core({
      'secrets.status': () => [{ name: 'fred', present: true, hint: null, hosts: [] }],
      'repo.list': ({ table }) => (table === 'sources' ? [{ id: 'fred', enabled: 1 }, { id: 'fred-api', enabled: 1 }] : []),
      'net.fetch': (req) => (req.url.includes('/series/observations')
        ? netResponse({ observations: [{ date: '2026-12-15', value: '6893.46' }, { date: '2026-12-16', value: '6974.08' }] })
        : netResponse({ seriess: [{ id: 'SP500', last_updated: '2026-12-16 19:11:03-06' }] })),
    });
    await loadSources(); // in der App beim Start
    const r = await series('sp500', '1W', { now: NOW });
    expect(r.points.map((p) => p.v)).toEqual([6893.46, 6974.08]);
    expect(r.source!.id).toBe('fred-api');
    expect(r.delay.providerUpdatedAt).toBe(Date.parse('2026-12-17T01:11:03Z'));
    expect(fetches().some((f) => f.url.startsWith('https://fred.stlouisfed.org/'))).toBe(false);
  });
  it('FRED-Lücken bleiben fehlend und werden nicht als Wert gezeigt', async () => {
    core({ 'net.fetch': text(`${sampleText('fred_DCOILBRENTEU.csv').trim()}\n2026-12-16,.\n2026-12-17,84.10\n`) });
    const r = await series('brent', '1W', { now: Date.UTC(2026, 11, 18, 12) });
    expect(r.points.map((p) => p.period)).toEqual(['2026-12-11', '2026-12-14', '2026-12-15', '2026-12-17']);
    expect(r.missing).toEqual(['2026-12-16']);
    expect(r.change).toMatchObject({ gap: true, from: { period: '2026-12-15' } });
  });
  it('Inflation in Prozentpunkten, Eurostat mit Stand laut Anbieter', async () => {
    core({ 'net.fetch': () => netResponse(eurostatFull()) });
    const r = await series('hicp-de', '1Y', { now: NOW });
    expect(r.points.map((p) => [p.period, p.v])).toEqual([['2026-10', 2.9], ['2026-11', 2.7]]);
    expect(r.change).toMatchObject({ unit: 'points', pct: null });
    expect(r.delay.providerUpdatedAt).toBe(Date.parse('2026-12-17T11:00:00+0100'));
    expect(r.source!.id).toBe('eurostat');
  });
  it('IWF-Prognosen: gekennzeichnet, nicht der aktuelle Wert', async () => {
    core({ 'net.fetch': () => netResponse({ values: { NGDP_RPCH: { DEU: { 2024: -0.5, 2025: 0.2, 2026: 0.9, 2027: 1.1 } } } }) });
    const r = await series('gdp-growth-de', '5Y', { now: NOW });
    expect(r.points.map((p) => [p.period, !!p.projection])).toEqual([['2024', false], ['2025', false], ['2026', true], ['2027', true]]);
    expect(r.latest!.period).toBe('2025');
    expect(r.change).toMatchObject({ unit: 'points', from: { period: '2024' } });
  });
  it('Durchfahrten Suezkanal und Ausfuhr Deutschland aus den Proben', async () => {
    const dc = sample('portwatch_dc.json');
    core({ 'net.fetch': () => netResponse({ ...dc, exceededTransferLimit: false }) });
    const s = await series('transits-suez', '1W', { now: NOW });
    expect(s.points).toEqual([{ t: Date.UTC(2026, 11, 13), v: 37, period: '2026-12-13' }]);
    expect(s.source!.id).toBe('imf-portwatch');
    expect(fetches()[0].url).toContain(encodeURIComponent("portid='chokepoint1' AND year>=2025"));
    const { body, row } = comtradeRow();
    core({ 'net.fetch': (req) => netResponse(req.url.includes('period=2023') ? { ...body, data: [row] } : { ...body, count: 0, data: [] }) });
    const t = await series('trade-de-exports', '5Y', { now: NOW });
    expect(t.points.map((p) => p.period)).toEqual(['2023']);
    // Die Vorschau nimmt nur einen Zeitraum je Abruf (live 18.12.2026): sieben Jahre = sieben Abrufe
    expect(fetches().filter((f) => f.sourceId === 'comtrade-preview').map((f) => new URL(f.url).searchParams.get('period')))
      .toEqual(['2019', '2020', '2021', '2022', '2023', '2024', '2025']);
  });
});

describe('series(): Strom', () => {
  it('1T von Energy-Charts (Viertelstunden der Probe)', async () => {
    core({ 'net.fetch': () => netResponse(sample('energycharts_price.json')) });
    const now = Date.UTC(2026, 11, 14, 23, 40);
    const r = await series('power-de', '1D', { now });
    expect(r).toMatchObject({ status: 'ok', resolution: 'quarterhour', source: { id: 'energy-charts' }, unit: 'EUR/MWh' });
    expect(r.points.map((p) => p.v)).toEqual([129.13, 126.99, 133.46]);
    expect(r.latest!.v).toBe(133.46);
    expect(r.change!.label.de).toBe('gegenüber der vorherigen Viertelstunde (14.12.2026 23:15 UTC)');
    expect(fetches()[0].url).toBe('https://api.energy-charts.info/price?bzn=DE-LU&start=2026-12-12&end=2026-12-15');
  });
  it('Energy-Charts fällt aus: SMARD springt ein, die gescheiterte Quelle wird genannt', async () => {
    // Zwei Tage zurück reichen nur in den jüngsten Wochenabschnitt
    const now = Date.UTC(2026, 11, 16, 6);
    const index = { timestamps: [1797202800000 - 7 * 86_400_000, 1797202800000] };
    core({ 'net.fetch': (req) => (req.url.includes('energy-charts') ? http(503)() : netResponse(req.url.includes('index_') ? index : smardSeries())) });
    const r = await series('power-de', '1D', { now });
    expect(r.source!.id).toBe('smard');
    expect(r.fallbackFrom).toEqual([{ sourceId: 'energy-charts', kind: 'http', message: expect.stringMatching(/503/) }]);
    expect(r.points.length).toBeGreaterThan(10);
    expect(fetches().map((f) => f.url).filter((u) => u.includes('smard'))).toEqual([
      'https://www.smard.de/app/chart_data/4169/DE-LU/index_quarterhour.json',
      'https://www.smard.de/app/chart_data/4169/DE-LU/4169_DE-LU_quarterhour_1797202800000.json',
    ]);
  });
  it('lange Zeiträume: SMARD in gröberer Auflösung, nie mehr als 16 Abschnitte', async () => {
    const now = Date.UTC(2026, 11, 14, 12);
    const weekly = Array.from({ length: 80 }, (_, i) => Date.UTC(2026, 11, 7) - (79 - i) * 7 * 86_400_000);
    const yearly = [Date.UTC(2024, 0, 1), Date.UTC(2025, 0, 1), Date.UTC(2026, 0, 1)];
    core({ 'net.fetch': (req) => netResponse(req.url.includes('index_day') || req.url.includes('index_week') ? { timestamps: weekly } : req.url.includes('index_') ? { timestamps: yearly } : { series: [[Date.UTC(2026, 0, 1), 120.5], [Date.UTC(2026, 1, 1), 99.1]] }) });
    const r = await series('power-de', '1Y', { now });
    expect(r.resolution).toBe('monthly');
    expect(fetches().filter((f) => !f.url.includes('index_')).length).toBeLessThanOrEqual(SMARD_MAX_CHUNKS);
    expect(fetches().filter((f) => f.url.includes('index_')).map((f) => f.url.split('index_')[1])).toEqual(['day.json', 'week.json', 'month.json']);
  });
});

describe('series(): Ersatzquellen, Fehler, keine Treffer, Schlüssel', () => {
  it('Wechselkurse: EZB fällt aus, Frankfurter springt ein', async () => {
    core({ 'net.fetch': (req) => (req.url.includes('ecb.europa.eu') ? http(503)() : netResponse(sample('frankfurter_latest.json'))) });
    const r = await series('fx-eur-usd', '1M', { now: NOW });
    expect(r).toMatchObject({ status: 'ok', source: { id: 'frankfurter' }, fallbackFrom: [{ sourceId: 'ecb-data', kind: 'http' }] });
    expect(r.points[0].v).toBe(1.0711);
  });
  it('alle Quellen scheitern: Abruf fehlgeschlagen mit dem Fehler der Hauptquelle', async () => {
    core({ 'net.fetch': (req) => (req.url.includes('ecb.europa.eu') ? http(503)() : netResponse('<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>cf-chl</body></html>')) });
    await expect(series('fx-eur-usd', '1M', { now: NOW })).rejects.toMatchObject({ name: 'SourceError', kind: 'http', sourceId: 'ecb-data' });
  });
  it('keine Treffer: Abruf erfolgreich, keine Werte im Zeitraum', async () => {
    core({ 'net.fetch': text('observation_date,SP500\n') });
    const r = await series('sp500', '1M', { now: NOW });
    expect(r).toMatchObject({ status: 'empty', points: [], latest: null, change: null });
    expect(r.delay.status.de).toBe('Kein Ist-Wert vorhanden');
  });
  it('abgeschaltete Hauptquelle wird übersprungen und genannt', async () => {
    core({
      'repo.list': ({ table }) => (table === 'sources' ? [{ id: 'eurostat', enabled: 0 }] : []),
      'net.fetch': text(ecbHicpCsv().replace(/HICP\.M\.U2/g, 'HICP.M.DE').replace(/,U2,/g, ',DE,')),
    });
    const { loadSources } = await import('@/core/source');
    await loadSources();
    const r = await series('hicp-de', '1Y', { now: NOW });
    expect(r.source!.id).toBe('ecb-data');
    expect(r.fallbackFrom).toEqual([{ sourceId: 'eurostat', kind: 'skipped', message: expect.any(String) }]);
    expect(fetches().every((f) => f.sourceId === 'ecb-data')).toBe(true);
  });
  it('Reihe mit Schlüssel ohne Schlüssel: „Schlüssel fehlt" bzw. abgeschaltet, kein Abruf', async () => {
    const { loadSources } = await import('@/core/source');
    await loadSources();
    expect(availabilityNow('fx-eur-usd-hourly').status).toBe('key');
    await expect(series('fx-eur-usd-hourly', '1D', { now: NOW })).rejects.toMatchObject({ kind: 'disabled' });
    core({ 'repo.list': ({ table }) => (table === 'sources' ? [{ id: 'twelvedata', enabled: 1 }] : []) });
    resetCore(SOURCES);
    await loadSources();
    await expect(series('fx-eur-usd-hourly', '1D', { now: NOW })).rejects.toMatchObject({ kind: 'missing_secret' });
    expect(fetches()).toHaveLength(0);
  });
  it('Zwischenspeicher: breiteres Fenster deckt engeres ab; neu laden umgeht ihn', async () => {
    core({ 'net.fetch': text(sampleText('fred_SP500.csv')) });
    await series('sp500', '1W', { now: NOW });
    await series('sp500', '3M', { now: NOW });
    expect(fetches()).toHaveLength(1);
    await series('sp500', 'MAX', { now: NOW });
    await series('sp500', '5Y', { now: NOW });
    expect(fetches()).toHaveLength(2);
    expect(fetches()[1].url).toBe('https://fred.stlouisfed.org/graph/fredgraph.csv?id=SP500');
    await series('sp500', '1W', { now: NOW, fresh: true });
    expect(fetches()).toHaveLength(3);
    expect(fetches()[2].cacheTtlSec).toBe(0);
  });
});

describe('useSeries', () => {
  function renderHook<T>(hook: () => T) {
    const result = { current: undefined as T };
    const Probe = () => { result.current = hook(); return null; };
    const root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(Probe)));
    return { result, unmount: () => act(() => root.unmount()) };
  }
  it('nicht verfügbar, ok, Abruf fehlgeschlagen sind getrennte Zustände', async () => {
    const dax = renderHook<SeriesView>(() => useSeries('dax', '1Y'));
    await act(async () => { await Promise.resolve(); });
    expect(dax.result.current).toMatchObject({ status: 'unavailable', result: { reason: { de: expect.stringMatching(/Yahoo/) } } });
    dax.unmount();

    core({ 'net.fetch': text(sampleText('fred_SP500.csv')) });
    const sp = renderHook<SeriesView>(() => useSeries('sp500', '1M'));
    expect(sp.result.current.status).toBe('loading');
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(sp.result.current.status).toBe('ok');
    core({ 'net.fetch': http(500) });
    await act(async () => { sp.result.current.refresh(); await new Promise((r) => setTimeout(r, 20)); });
    expect(sp.result.current).toMatchObject({ status: 'error', error: { kind: 'http' } });
    sp.unmount();
  });
});
