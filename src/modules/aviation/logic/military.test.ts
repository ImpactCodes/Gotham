/**
 * Militärluftfahrt (AIR2): weltweiter Abruf `/v2/mil` im eigenen Intervall, Zusammenführung mit den militärischen Zielen des
 * Bereichsabrufs, gemeinsames Kontingent, Rückhalten nach Fehlern. Gegen die echte Antwort `adsblol_mil.json` vom 18.12.2026.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { useLeader } from '@/core/leader';
import { getQuota, noteRequest } from '@/core/quota';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { useMap } from '@/core/store';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import sources, { clearAviationSourceCache } from '@/sources/aviation.source';
import { adsbArea } from './area';
import { budget, buildBudget, MILITARY_INTERVAL_KEY, militaryIntervalSec, setMilitaryInterval } from './budget';
import { aircraftDetail, clearDetailCache } from './detail';
import { loadTraffic, resetFeed, useFeed } from './feed';
import { aircraftLayerId } from './items';
import { getAircraft, loadMilitary, mergeMilitary, militaryAircraft, resetMilitary, screenMilitary, useMilitary } from './military';
import { parseAdsbLol } from './parse';
import { clearTrackMemory } from './track';

const MIL = JSON.parse(readFileSync('docs/research/samples/adsblol_mil.json', 'utf8'));
const POINT = JSON.parse(readFileSync('docs/research/samples/adsblol_point.json', 'utf8'));
const NOW = MIL.now as number;
/** Ausschnitt um Berlin: dort flog GAF876 (A319 der Flugbereitschaft) */
const BERLIN: [number, number, number, number] = [13.0, 52.2, 13.8, 52.6];

const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);
const json = (b: unknown, headers: Record<string, string> = {}) => () => netResponse(b, { headers, fetchedAt: Date.now() });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW + 1000 });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore(sources);
  resetFeed();
  resetMilitary();
  clearAviationSourceCache();
  clearTrackMemory();
  clearDetailCache();
  useLeader.setState({ leader: false });
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useMap.setState({ bbox: BERLIN, zoom: 8, ready: true });
});
afterEach(() => vi.useRealTimers());

describe('Antwort von /v2/mil', () => {
  it('zeigt die 93 Ziele mit Position, zählt den Rest', () => {
    const { aircraft, counts } = screenMilitary(parseAdsbLol(MIL, NOW));
    expect(counts).toEqual({ received: 135, shown: 93, unflagged: 0, noPosition: 36, outdated: 0, surface: 6, ground: 6, uav: 0 });
    expect(aircraft).toHaveLength(93);
    expect(aircraft.every((a) => a.military && a.lat != null)).toBe(true);
    // ohne Kennzeichnung (sollte /v2/mil nie liefern) nicht gezeigt
    expect(screenMilitary(parseAdsbLol({ now: NOW, ac: [{ hex: 'abc123', lat: 1, lon: 1, seen_pos: 1 }] }, NOW)).counts).toMatchObject({ unflagged: 1, shown: 0 });
  });
});

describe('loadMilitary', () => {
  it('ein Abruf weltweit, dann erst nach 0,9 Intervallen wieder; zählt auf das Kontingent von adsb.lol', async () => {
    core({ 'net.fetch': json(MIL, { 'x-ratelimit-limit': '500, 500;w=86400', 'x-ratelimit-remaining': '470' }) });
    const first = await loadMilitary();
    expect(first).toHaveLength(93);
    expect(fetches()).toHaveLength(1);
    expect(fetches()[0]).toMatchObject({ url: 'https://api.adsb.lol/v2/mil', sourceId: 'adsblol', retries: 0, staleIfError: false, cacheTtlSec: 240 });
    expect(getQuota('adsblol')).toMatchObject({ limit: 500, remaining: 470 });
    vi.setSystemTime(Date.now() + 260_000);
    await loadMilitary();
    expect(fetches()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 11_000);
    await loadMilitary();
    expect(fetches()).toHaveLength(2);
  });
  it('gleichzeitige Ladevorgänge teilen sich einen Abruf', async () => {
    core({ 'net.fetch': json(MIL) });
    const [a, b] = await Promise.all([loadMilitary(), loadMilitary()]);
    expect(a).toHaveLength(93);
    expect(b).toHaveLength(93);
    expect(fetches()).toHaveLength(1);
  });
  it('nach einem Fehlschlag erst nach einem vollen Intervall erneut (jeder Versuch kostet Kontingent)', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'http_status', message: '503', detail: { status: 503, body: '' } }); } });
    await expect(loadMilitary()).rejects.toMatchObject({ kind: 'http' });
    vi.setSystemTime(Date.now() + 200_000);
    await expect(loadMilitary()).rejects.toMatchObject({ kind: 'http' });
    expect(fetches()).toHaveLength(1);
    core({ 'net.fetch': json(MIL) });
    vi.setSystemTime(Date.now() + 101_000);
    expect(await loadMilitary()).toHaveLength(93);
    expect(useMilitary.getState()).toMatchObject({ error: null, loading: false });
  });
  it('ohne Verbindung schon nach einer Minute erneut', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'network', message: 'offline' }); } });
    await expect(loadMilitary()).rejects.toMatchObject({ kind: 'offline' });
    vi.setSystemTime(Date.now() + 61_000);
    await expect(loadMilitary()).rejects.toMatchObject({ kind: 'offline' });
    expect(fetches()).toHaveLength(2);
  });
  it('Tageskontingent verbraucht: kein Abruf', async () => {
    core({ 'net.fetch': json(MIL) });
    noteRequest('adsblol', { 'x-ratelimit-limit': '500, 500;w=86400', 'x-ratelimit-remaining': '0' });
    await expect(loadMilitary()).rejects.toMatchObject({ kind: 'quota' });
    expect(fetches()).toHaveLength(0);
  });
  it('speichert Verläufe nur im führenden Fenster', async () => {
    const rows: unknown[][] = [];
    core({ 'net.fetch': json(MIL), 'traffic.record_aviation': ({ rows: r }) => { rows.push(r); return { count: r.length }; } });
    useLeader.setState({ leader: true });
    await loadMilitary();
    await vi.advanceTimersByTimeAsync(0);
    expect(rows.flat()).toHaveLength(93);
  });
});

describe('Zusammenführen mit dem Bereichsabruf', () => {
  const global = screenMilitary(parseAdsbLol(MIL, NOW)).aircraft;
  const gaf = global.find((a) => a.hex === '3f551d')!;
  const area = adsbArea(BERLIN);

  it('je Kennung die jüngere Position; neu im Ausschnitt Empfangenes kommt hinzu', () => {
    const later = { ...gaf, lat: 52.36, lon: 13.45, positionAt: gaf.positionAt! + 30_000 };
    const other = { ...gaf, hex: '3f0099', id: 'adsblol:3f0099', callsign: 'GAF999' };
    const merged = mergeMilitary({ global, globalAt: NOW, regional: [later, other], regionalAt: NOW + 30_000, regionalArea: area, regionalProvider: 'adsblol' });
    expect(merged).toHaveLength(94);
    expect(merged.find((a) => a.hex === '3f551d')).toBe(later);
    expect(merged.some((a) => a.hex === '3f0099')).toBe(true);
  });
  it('fehlt ein Ziel im neueren Bereichsabruf, bleibt es dort höchstens 45 s; außerhalb des Bereichs bleibt der weltweite Stand', () => {
    const at = (t: number) => mergeMilitary({ global, globalAt: NOW, regional: [], regionalAt: t, regionalReportedAt: t, regionalArea: area, regionalProvider: 'adsblol' });
    expect(at(NOW + 30_000).some((a) => a.hex === '3f551d')).toBe(true);
    expect(at(NOW + 60_000).some((a) => a.hex === '3f551d')).toBe(false);
    expect(at(NOW + 60_000)).toHaveLength(92);
  });
  it('älterer Bereichsabruf oder OpenSky (ohne Kennzeichnung): nur der weltweite Stand', () => {
    const old = { ...gaf, lat: 1, lon: 1, positionAt: gaf.positionAt! - 60_000 };
    expect(mergeMilitary({ global, globalAt: NOW, regional: [old], regionalAt: NOW - 60_000, regionalArea: area, regionalProvider: 'adsblol' })).toBe(global);
    expect(mergeMilitary({ global, globalAt: NOW, regional: [], regionalAt: NOW + 30_000, regionalArea: area, regionalProvider: 'opensky' })).toBe(global);
  });
  it('über die echten Stores: Bereichsabruf mit militärischem Ziel und weltweiter Abruf ergeben ein Flugzeug', async () => {
    const regional = { ...POINT, now: NOW + 20_000, ac: [...POINT.ac, { ...MIL.ac.find((a: { hex: string }) => a.hex === '3f551d'), seen_pos: 0.5 }] };
    core({ 'net.fetch': (req: NetRequest) => netResponse(req.url.endsWith('/v2/mil') ? MIL : regional, { fetchedAt: Date.now() }) });
    await loadMilitary();
    vi.setSystemTime(NOW + 21_000);
    await loadTraffic({ bbox: [13.2, 52.3, 13.5, 52.4] });
    const list = militaryAircraft();
    expect(list.filter((a) => a.hex === '3f551d')).toHaveLength(1);
    expect(list.find((a) => a.hex === '3f551d')!.positionAt).toBe(NOW + 20_000 - 500);
    expect(useFeed.getState().aircraft.some((a) => a.hex === '3f551d')).toBe(false);
  });
});

describe('Inspector', () => {
  it('findet militärische Flugzeuge und kennzeichnet sie „militärisch (laut Datenbank-Flag)"', async () => {
    core({ 'net.fetch': (req: NetRequest) => (req.url.endsWith('/v2/mil') ? netResponse(MIL) : netResponse({ response: 'unknown aircraft' })) });
    await loadMilitary();
    expect(getAircraft('3F551D')).toMatchObject({ callsign: 'GAF876', military: true });
    const d = await aircraftDetail('3f551d', { now: NOW + 1000 });
    expect(d.live?.hex).toBe('3f551d');
    expect(d.classification).toEqual({ military: true, militaryLabel: { de: 'militärisch (laut Datenbank-Flag)', en: 'military (per database flag)' }, uav: false, uavLabel: null });
    expect(d.notes[0].de).toMatch(/^Militärisch laut Datenbank-Flag des Anbieters \(adsb\.lol, dbFlags Bit 1\)/);
  });
  it('Ebene eines Flugzeugs für Auswahl, Akte und KI', () => {
    const base = { military: false, uav: false, group: 'passenger' as const };
    expect(aircraftLayerId(base)).toBe('aviation-live');
    expect(aircraftLayerId(base, ['aviation-live', 'aviation-passenger'])).toBe('aviation-passenger');
    expect(aircraftLayerId({ ...base, military: true, group: 'military' })).toBe('aviation-military');
    expect(aircraftLayerId({ military: true, uav: true, group: 'military' })).toBe('aviation-military');
    expect(aircraftLayerId({ military: true, uav: true, group: 'military' }, ['aviation-drones'])).toBe('aviation-drones');
    expect(aircraftLayerId({ military: false, uav: true, group: 'drone' })).toBe('aviation-drones');
  });
});

describe('Intervall und Kontingent', () => {
  it('Intervall: Standard 300 s, 120 bis 3600 s', () => {
    expect(militaryIntervalSec()).toBe(300);
    setMilitaryInterval(30);
    expect(militaryIntervalSec()).toBe(120);
    setMilitaryInterval(9999);
    expect(militaryIntervalSec()).toBe(3600);
    useSettings.setState({ values: { ...DEFAULTS, [MILITARY_INTERVAL_KEY]: 'kaputt' } as typeof DEFAULTS, loaded: true });
    expect(militaryIntervalSec()).toBe(300);
    expect(() => setMilitaryInterval(Number.NaN)).toThrow(RangeError);
  });
  it('aktive Militärebene verkürzt die Betriebsdauer: BALANCED 13.636 s statt 15.000 s, ECO 9,6 h statt 12,5 h', () => {
    expect(budget()).toMatchObject({ runtimeLeftSec: 15_000, military: { active: false, requestsPerHour: 0, shared: true } });
    useSettings.setState({ values: { ...DEFAULTS, 'map.activeLayers': ['aviation-military'] }, loaded: true });
    const b = budget();
    expect(b).toMatchObject({ runtimeLeftSec: 13_636, military: { active: true, intervalSec: 300, requestsPerHour: 12, shared: true } });
    expect(b.modes.find((m) => m.mode === 'eco')!.runtimeLeftSec).toBe(34_615);
  });
  it('mit OpenSky zählt der Militärabruf nicht auf dessen Credits', () => {
    const b = buildBudget({
      provider: 'opensky', mode: 'balanced', customSec: 60, intervalSec: 30, costPerRequest: 1, fromHeader: false, pausedUntil: null, now: 0,
      quota: { limit: 4000, used: 0, remaining: 4000, resetsAt: 86_400_000, runtimeLeftSec: () => null }, military: { active: true, intervalSec: 300 },
    });
    expect(b).toMatchObject({ runtimeLeftSec: 120_000, military: { active: true, shared: false } });
  });
});
