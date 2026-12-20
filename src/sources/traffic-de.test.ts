/** Autobahn-API gegen die Proben, dazu Sperrseite mit HTTP 200, leere Antwort, 429; nicht nutzbare Bahnquellen. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { fetchSource, testSource } from '@/core/source';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import { parseAutobahnList, parseAutobahnRoads, timesFromDescription, trafficItem, trafficSeverity } from '@/modules/germany/logic/parse';
import sources, { fetchAutobahnRoads, fetchAutobahnService } from './traffic-de.source';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
/** Die Probe der Autobahnliste ist gekürzt und endet mitten in der Liste; für den Test wird sie geschlossen. */
const ROADS = JSON.parse(`${sample('autobahn_roads.json').trim()}]}`);
const WARNING = JSON.parse(sample('autobahn_A1_warning.json'));
const CLOSURE = JSON.parse(sample('autobahn_A1_closure.json'));
const BLOCK = '<!DOCTYPE html><html><head><title>Access denied</title></head><body></body></html>';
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

describe('Definitionen', () => {
  it('Autobahn-API frei mit Test und Lizenz; Bahnquellen nicht nutzbar mit Grund', () => {
    expect(sources.map((s) => s.id)).toEqual(['autobahn', 'db-timetables', 'strecken-info', 'gtfs-de-rt', 'db-transport-rest']);
    const autobahn = sources[0];
    expect(autobahn).toMatchObject({ access: 'free', intervalSec: 300, minIntervalSec: 60 });
    expect(autobahn.license).toContain('Datenlizenz Deutschland');
    for (const d of sources.slice(1)) {
      expect(d.access, d.id).toBe('unavailable');
      expect(d.accessNote?.de.length, d.id).toBeGreaterThan(60);
    }
  });
  it('nicht nutzbare Quellen werden nie abgerufen', async () => {
    expect(await testSource('db-timetables')).toMatchObject({ ok: false });
    expect(await kindOf(fetchSource('strecken-info', { url: 'https://strecken-info.de/api/stoerungen', expect: 'json', validate: (b) => b }))).toBe('disabled');
    expect(fetches()).toHaveLength(0);
  });
});

describe('Autobahn-API', () => {
  it('liest die Liste der Autobahnen', async () => {
    core({ 'net.fetch': () => netResponse(ROADS) });
    const { data } = await fetchAutobahnRoads();
    expect(data.slice(0, 3)).toEqual(['A1', 'A2', 'A3']);
    expect(data).toHaveLength(50);
    expect(fetches()[0]).toMatchObject({ url: 'https://verkehr.autobahn.de/o/autobahn/', cacheTtlSec: 86_400, sourceId: 'autobahn' });
    expect(() => parseAutobahnRoads({ roads: 'A1' })).toThrow();
  });
  it('Warnungen: Stau mit Zeitverlust, Richtung, Linie und Beginn', async () => {
    core({ 'net.fetch': () => netResponse(WARNING) });
    const { data } = await fetchAutobahnService('A1', 'warning');
    expect(fetches()[0]).toMatchObject({ url: 'https://verkehr.autobahn.de/o/autobahn/A1/services/warning', cacheTtlSec: 240 });
    expect(data).toHaveLength(2);
    expect(data[0]).toMatchObject({
      id: 'INRIX--vi-avl.2026-12-17_20-27-00-000_003.de0', kind: 'warning', road: 'A1', direction: 'Dortmund → Köln', lat: 51.33209264551979,
      lon: 7.319367072666967, blocked: false, future: false, delayMin: 7, speedKmh: 15, trafficType: 'SLOW_TRAFFIC', origin: 'inrix',
      startsAt: Date.UTC(2026, 11, 17, 20, 27),
    });
    expect(data[0].geometry?.coordinates.length).toBeGreaterThan(10);
    expect(data[1]).toMatchObject({ startsAt: Date.parse('2026-12-17T14:15:00+01:00'), delayMin: null });
  });
  it('Sperrungen: Zeitraum aus der Beschreibung in Berliner Zeit, angekündigt', () => {
    const [a, b] = parseAutobahnList(CLOSURE, 'closure', 'A1', 1);
    expect(a).toMatchObject({ kind: 'closure', future: true, startsAt: Date.UTC(2026, 11, 17, 21), endsAt: Date.UTC(2026, 11, 17, 22, 45) });
    expect(b).toMatchObject({ startsAt: Date.UTC(2026, 11, 18, 21), endsAt: Date.UTC(2026, 11, 21, 3), impact: { lower: 'Wallenhorster Straße', upper: 'Hasetal' } });
    expect(trafficSeverity(a)).toBe(2);
    expect(trafficSeverity({ ...a, future: false })).toBe(3);
    expect(trafficSeverity({ ...a, blocked: true, future: false })).toBe(4);
  });
  it('Zeiten über Mitternacht und Sommerzeit', () => {
    expect(timesFromDescription(['20.06.26 von 22:00 bis 05:00 Uhr'])).toEqual({ startsAt: Date.UTC(2026, 5, 20, 20), endsAt: Date.UTC(2026, 5, 21, 3) });
    expect(timesFromDescription(['Kein Datum'])).toEqual({ startsAt: null, endsAt: null });
  });
  it('Kartenobjekt: Kennung, Schwere, Zeitverlust, Linie', () => {
    const [w] = parseAutobahnList(WARNING, 'warning', 'A1', 5);
    const item = trafficItem(w, 'de-traffic');
    expect(item).toMatchObject({
      id: 'autobahn:INRIX--vi-avl.2026-12-17_20-27-00-000_003.de0', layerId: 'de-traffic', severity: 1, status: 'active', category: 'warning',
      country: 'DE', region: 'A1', value: 7, unit: 'min', sourceId: 'autobahn', fetchedAt: 5, props: { icon: 'warning', delayMin: 7 },
    });
    expect(item.geometry?.type).toBe('LineString');
    expect(item.summary?.split('\n')[0]).toBe('Dortmund → Köln');
  });
  it('Koordinaten als Text und nur „point" werden gelesen, Einträge ohne Ort fallen weg', () => {
    const list = parseAutobahnList({ roadworks: [
      { identifier: 'x1', coordinate: { lat: '53.5', long: '10.0' }, title: 'A7 | Test', description: [] },
      { identifier: 'x2', point: '52.1,9.9', title: 'A7 | Test2' },
      { identifier: 'x3', title: 'ohne Ort' },
      { title: 'ohne Kennung', point: '52,9' },
    ] }, 'roadworks', 'A7', 1);
    expect(list.map((e) => [e.id, e.lat, e.lon, e.road])).toEqual([['x1', 53.5, 10, 'A7'], ['x2', 52.1, 9.9, 'A7']]);
  });
  it('leere Liste heißt keine Meldungen, fehlender Schlüssel ist unbrauchbar', () => {
    expect(parseAutobahnList({ warning: [] }, 'warning', 'A1', 1)).toEqual([]);
    expect(() => parseAutobahnList({ roadworks: [] }, 'warning', 'A1', 1)).toThrow();
    expect(() => parseAutobahnList([], 'warning', 'A1', 1)).toThrow();
  });
  it('Verbindungstest: Autobahnen und Warnungen der A1', async () => {
    core({ 'net.fetch': (req) => netResponse(req.url.endsWith('/autobahn/') ? ROADS : WARNING) });
    expect(await testSource('autobahn')).toMatchObject({ ok: true, count: 50 });
  });

  describe.each([
    ['Liste', () => fetchAutobahnRoads()],
    ['Dienst', () => fetchAutobahnService('A1', 'roadworks')],
  ] as const)('%s', (_, run) => {
    it('Sperrseite mit HTTP 200', async () => {
      core({ 'net.fetch': () => netResponse(BLOCK) });
      expect(await kindOf(run())).toBe('blocked');
      core({ 'net.fetch': () => { throw new CoreError({ code: 'blocked', message: 'challenge', detail: { status: 200 } }); } });
      expect(await kindOf(run())).toBe('blocked');
    });
    it('leere Antwort', async () => {
      core({ 'net.fetch': () => netResponse('') });
      expect(await kindOf(run())).toBe('bad_payload');
    });
    it('429', async () => {
      core({ 'net.fetch': () => { throw new CoreError({ code: 'rate_limited', message: '429', detail: { status: 429, headers: { 'retry-after': '30' } } }); } });
      expect(['rate_limited', 'quota']).toContain(await kindOf(run()));
    });
  });
});
