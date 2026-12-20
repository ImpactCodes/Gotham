/**
 * Overpass-Ausweichkette: höchstens eine Abfrage zugleich, Abbruch ohne zweite gleichzeitige Abfrage (späte Antwort landet im
 * Zwischenspeicher), regionale Abdeckung, im Quellenmanager abgeschaltete Instanzen, Rückzug mit wachsendem Abstand und
 * Reserve aus dem Zwischenspeicher, wenn keine Instanz antwortet. Antworten im Format von `overpass_bielefeld_poi.json`.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest, NetResponse } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { loadSources } from '@/core/source';
import { netResponse, resetCore, rpcMock } from '@/core/testing';
import geocoding from '@/sources/geocoding.source';
import poi from '@/sources/poi.source';
import { clearPoiCache } from './cache';
import { backoffMs, chainOrder, overpassBusy, resetChain, useOverpassChain } from './chain';
import { runOverpass } from './overpass';
import { searchPois } from './poi';

const SAMPLE = JSON.parse(readFileSync('docs/research/samples/overpass_bielefeld_poi.json', 'utf8'));
const BIELEFELD = [8.52, 52.0, 8.56, 52.04] as [number, number, number, number];
const QUERY = '[out:json][timeout:20];nwr["amenity"="restaurant"](52.0,8.52,52.04,8.56);out tags center 100;';

type Net = (req: NetRequest) => NetResponse | Promise<NetResponse>;
let net: Net = () => { throw new CoreError({ code: 'network', message: 'kein Netz' }); };
const core = (h: Record<string, unknown> = {}) => rpc.mockImplementation(rpcMock({ 'net.fetch': (a) => net(a), ...h }));
const hosts = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => new URL((a as NetRequest).url).host);
const fail = (status: number) => () => { throw new CoreError({ code: 'http_status', message: String(status), detail: { status, body: '' } }); };
const deferred = <T>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  net = () => netResponse(JSON.parse(JSON.stringify(SAMPLE)));
  core();
  resetCore([...poi, ...geocoding]);
  resetChain();
  clearPoiCache();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});
afterEach(() => vi.useRealTimers());

describe('Reihenfolge', () => {
  it('Standard: VK, Private.coffee, dresel (nur in Mitteleuropa), FOSSGIS zuletzt; dann ab der zuletzt erfolgreichen', () => {
    expect(chainOrder(BIELEFELD).map((s) => [s.inst.id, s.skip])).toEqual([['vk', null], ['coffee', null], ['dresel', null], ['fossgis', null]]);
    // Rom liegt außerhalb der Abdeckung von dresel.systems
    expect(chainOrder([12.4, 41.8, 12.6, 42.0]).find((s) => s.inst.id === 'dresel')?.skip).toBe('coverage');
    useOverpassChain.setState({ lastGood: 'dresel' });
    expect(chainOrder(BIELEFELD).map((s) => s.inst.id)).toEqual(['dresel', 'vk', 'coffee', 'fossgis']);
  });
  it('im Quellenmanager abgeschaltete Instanz wird ohne Abruf übersprungen', async () => {
    core({ 'repo.list': ({ table }: { table: string }) => (table === 'sources' ? [{ id: 'overpass-vk', enabled: 0 }] : []) });
    await loadSources();
    const r = await runOverpass(QUERY, { area: BIELEFELD });
    expect(r.instance.host).toBe('overpass.private.coffee');
    expect(r.tried[0]).toMatchObject({ host: 'maps.mail.ru', status: 'skipped', reason: { de: 'im Quellenmanager abgeschaltet' } });
    expect(hosts()).toEqual(['overpass.private.coffee']);
  });
});

describe('Rückzug', () => {
  it('Abstand je Ausfallart, verdoppelt je Ausfall in Folge, mit Obergrenze; 429 achtet auf retry-after', () => {
    expect([1, 2, 3, 10].map((n) => backoffMs('overloaded', n, 0))).toEqual([30_000, 60_000, 120_000, 900_000]);
    expect(backoffMs('unavailable', 1, 0)).toBe(120_000);
    expect(backoffMs('rate_limited', 1, 0, 600_000)).toBe(600_000);
    expect(backoffMs('disabled', 3, 0)).toBe(0);
  });
  it('alle Instanzen pausiert: Fehler ohne Abruf, mit frühestem nächsten Versuch', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 19, 0) });
    net = fail(502);
    await expect(runOverpass(QUERY, { area: BIELEFELD })).rejects.toMatchObject({ failure: 'overloaded', attempts: 4 });
    const err = await runOverpass(QUERY, { area: BIELEFELD }).catch((e) => e);
    expect(err).toMatchObject({ failure: 'overloaded', attempts: 0, retryAt: Date.now() + 30_000 });
    expect(err.message).toContain('pausiert bis');
    expect(hosts()).toHaveLength(4);
  });
});

describe('Eine Abfrage zugleich', () => {
  it('die zweite Abfrage wartet, bis die erste fertig ist', async () => {
    const gate = deferred<void>();
    let open = 0;
    let most = 0;
    net = async () => { open++; most = Math.max(most, open); await gate.promise; open--; return netResponse(JSON.parse(JSON.stringify(SAMPLE))); };
    const a = runOverpass(QUERY, { area: BIELEFELD });
    const b = runOverpass(QUERY.replace('restaurant', 'fuel'), { area: BIELEFELD });
    await new Promise((r) => setTimeout(r, 20));
    expect(hosts()).toHaveLength(1);
    expect(overpassBusy()).toBe(true);
    gate.resolve();
    await Promise.all([a, b]);
    expect(most).toBe(1);
    expect(hosts()).toHaveLength(2);
  });
  it('Abbruch: der Aufrufer bekommt sofort AbortError, die Abfrage läuft zu Ende und landet im Zwischenspeicher', async () => {
    const gate = deferred<void>();
    net = async () => { await gate.promise; return netResponse(JSON.parse(JSON.stringify(SAMPLE))); };
    const ctl = new AbortController();
    const first = searchPois({ kind: 'bbox', bbox: BIELEFELD }, ['restaurant', 'fast_food', 'supermarket'], { signal: ctl.signal });
    await new Promise((r) => setTimeout(r, 10));
    ctl.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    // Neue Suche während die alte noch läuft: wartet, statt eine zweite Abfrage zu schicken
    const second = searchPois({ kind: 'bbox', bbox: BIELEFELD }, ['restaurant', 'fast_food', 'supermarket']);
    await new Promise((r) => setTimeout(r, 10));
    expect(hosts()).toHaveLength(1);
    gate.resolve();
    const r = await second;
    expect(hosts()).toHaveLength(1); // die späte Antwort deckt den Ausschnitt, kein zweiter Abruf
    expect(r.runs.find((x) => x.provider === 'overpass')).toMatchObject({ status: 'ok', fromCache: true });
    expect(r.places.length).toBeGreaterThan(0);
  });
});

describe('Zeitrahmen der Kette (FIX3)', () => {
  it('gilt samt Warten auf eine andere Abfrage: danach „Zeitüberschreitung“ ohne Rückzug; die gesendete Abfrage läuft zu Ende und gibt den Platz frei', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 19, 0) });
    const gate = deferred<void>();
    net = async () => { await gate.promise; return netResponse(JSON.parse(JSON.stringify(SAMPLE))); };
    const first = runOverpass(QUERY, { area: BIELEFELD, budgetMs: 10_000 }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(10);
    const second = runOverpass(QUERY.replace('restaurant', 'fuel'), { area: BIELEFELD, budgetMs: 6_000 }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(6_000);
    // die zweite hat nie gefragt; ihr Fehler sagt warum
    const err = await second;
    expect(err).toMatchObject({ name: 'PoiError', failure: 'timeout', kind: 'timeout', attempts: 0 });
    expect(err.tried[0]).toMatchObject({ host: 'maps.mail.ru', status: 'skipped', failure: 'timeout', reason: { de: expect.stringContaining('während eine andere Overpass-Abfrage lief') } });
    await vi.advanceTimersByTimeAsync(4_000);
    // die erste hat gefragt, aber nicht rechtzeitig Antwort bekommen
    const late = await first;
    expect(late).toMatchObject({ failure: 'timeout', attempts: 1 });
    expect(late.tried.map((a: any) => [a.host, a.status])).toEqual([['maps.mail.ru', 'error'], ['overpass.private.coffee', 'skipped'], ['ovp.dresel.systems', 'skipped'], ['overpass-api.de', 'skipped']]);
    expect(useOverpassChain.getState().health.vk?.until ?? 0).toBe(0); // kein Rückzug: die Instanz hat nichts falsch gemacht
    expect(hosts()).toEqual(['maps.mail.ru']);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(10);
    expect(overpassBusy()).toBe(false);
  });
});

describe('Reserve', () => {
  it('nach 30 min ohne erreichbare Instanz: alter, vollständiger Stand, als veraltet gekennzeichnet, kein Photon', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 19, 0) });
    const cats = ['restaurant', 'fast_food', 'supermarket'] as const;
    const fresh = await searchPois({ kind: 'bbox', bbox: BIELEFELD }, cats);
    expect(fresh.runs.find((x) => x.provider === 'overpass')).toMatchObject({ status: 'ok', host: 'maps.mail.ru' });
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    net = fail(502);
    const old = await searchPois({ kind: 'bbox', bbox: BIELEFELD }, cats);
    expect(old.stale).toBe(true);
    expect(old.places.length).toBe(fresh.places.length);
    expect(old.runs.map((x) => [x.provider, x.status, !!x.stale])).toEqual([['geoapify', 'skipped', false], ['overpass', 'error', false], ['overpass', 'ok', true]]);
    expect(old.origin?.label.de).toContain('veralteter Zwischenspeicher');
    expect(hosts().filter((h) => h === 'photon.komoot.io')).toHaveLength(0);
  });
});
