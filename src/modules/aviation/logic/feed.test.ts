/** Lagebestand: Trennung militärischer Flugzeuge, Fristen, gemeinsame Abrufe, 250-NM-Grenze, Kontingent und Flugverläufe. */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { useLeader } from '@/core/leader';
import { noteRequest } from '@/core/quota';
import { DEFAULTS, useSettings } from '@/core/settings';
import { useMap } from '@/core/store';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import sources, { clearAviationSourceCache } from '@/sources/aviation.source';
import { adsbArea, areaCovers, MAX_RADIUS_NM } from './area';
import { feedStatus, loadTraffic, resetFeed, screen, useFeed } from './feed';
import { distanceNm } from './geo';
import { canExtrapolate, estimatePosition, RETAIN_SEC } from './interpolate';
import { parseAdsbLol } from './parse';
import { clearTrackMemory, flightProfile, loadTrack, recordPositions, shouldRecord } from './track';
import type { AircraftSnapshot } from './types';

const SAMPLE = JSON.parse(readFileSync('docs/research/samples/adsblol_point.json', 'utf8'));
const NOW = SAMPLE.now as number;
const KIEL: [number, number, number, number] = [9.6, 54.0, 10.6, 54.6];
const GERMANY: [number, number, number, number] = [5.5, 47.2, 15.5, 55.1];

const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);
const body = (extra: Record<string, unknown>[] = [], now = NOW) => ({ ...SAMPLE, now, ac: [...SAMPLE.ac, ...extra] });
const respond = (b: unknown) => (req: NetRequest) => netResponse(b, { fetchedAt: Date.now() });
const snap = (b: unknown, fetchedAt = NOW + 500): AircraftSnapshot => parseAdsbLol(b, fetchedAt);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW + 1000 });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore(sources);
  resetFeed();
  clearAviationSourceCache();
  clearTrackMemory();
  useLeader.setState({ leader: false });
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useMap.setState({ bbox: KIEL, zoom: 8, ready: true });
});
afterEach(() => vi.useRealTimers());

describe('Militärische Flugzeuge getrennt, Fristen', () => {
  it('führt als militärisch gekennzeichnete Flugzeuge getrennt und zählt sie (nie im zivilen Bestand)', () => {
    const { aircraft, military, counts } = screen(snap(body([
      { hex: 'ae01ce', flight: 'RCH871 ', t: 'C17', dbFlags: 1, lat: 54.3, lon: 10.1, seen_pos: 1 },
      { hex: '3f4a5b', flight: 'GAF615 ', t: 'A400', dbFlags: 3, lat: 54.2, lon: 10.2, seen_pos: 1 },
      { hex: '3f0002', flight: 'GAF1 ', dbFlags: 1 },
    ])));
    expect(aircraft.map((a) => a.hex)).toEqual(['4cae51', '407f61', '45212d']);
    expect(military.map((a) => [a.hex, a.kind, a.group])).toEqual([['ae01ce', 'military', 'military'], ['3f4a5b', 'military', 'military']]);
    expect(counts).toMatchObject({ received: 6, military: 3, shown: 3, noPosition: 0 });
  });
  it('Bodenstationen (TWR) zählen als Bodenziele, nicht als Flugzeuge', () => {
    const { aircraft, counts } = screen(snap(body([{ hex: '4ca331', flight: 'TXLU03  ', t: 'TWR', category: 'C0', lat: 53.8, lon: 10.7, seen_pos: 1 }])));
    expect(aircraft.map((a) => a.hex)).not.toContain('4ca331');
    expect(counts.surface).toBe(1);
  });
  it('behält ungekennzeichnete Flugzeuge, auch mit militärisch klingendem Rufzeichen', () => {
    const { aircraft } = screen(snap(body([{ hex: '3f0001', flight: 'GAF123 ', lat: 54.3, lon: 10.1, seen_pos: 1 }])));
    expect(aircraft.map((a) => a.hex)).toContain('3f0001');
  });
  it('lässt Bodenfahrzeuge, Ziele ohne Position und alte Positionen weg; „ground" bleibt im Bestand', () => {
    const { aircraft, counts } = screen(snap(body([
      { hex: '3c0001', category: 'C2', alt_baro: 'ground', lat: 53.63, lon: 9.99, seen_pos: 1 },
      { hex: '3c0002', flight: 'DLH1 ' },
      { hex: '3c0003', lat: 54, lon: 9, seen_pos: 75 },
      { hex: '3c0004', flight: 'EWG1 ', alt_baro: 'ground', gs: 15, lat: 53.63, lon: 9.98, seen_pos: 2 },
    ])));
    expect(counts).toMatchObject({ surface: 1, noPosition: 1, outdated: 1, ground: 1 });
    expect(aircraft.find((a) => a.hex === '3c0004')).toMatchObject({ onGround: true, altBaroFt: null });
  });
  it('fehlende Ziele bleiben höchstens RETAIN_SEC als geschätzt, nur im Abfragebereich', () => {
    // Bereich um die drei Flugzeuge der Probe (Schleswig-Holstein und Dänemark)
    const area = adsbArea([8.5, 53.8, 10, 55.3]);
    const first = screen(snap(body()), [], area).aircraft;
    // 30 s später fehlt RYR560P: bleibt als geschätzt
    const later = { ...SAMPLE, now: NOW + 30_000, ac: SAMPLE.ac.slice(1) };
    const second = screen(snap(later, NOW + 30_500), first, area);
    expect(second.counts.retained).toBe(1);
    expect(second.aircraft.find((a) => a.hex === '4cae51')).toMatchObject({ estimated: true, positionAt: first[0].positionAt });
    // nach der Frist entfernt
    const late = { ...SAMPLE, now: NOW + (RETAIN_SEC + 5) * 1000, ac: SAMPLE.ac.slice(1) };
    expect(screen(snap(late), second.aircraft, area).aircraft.map((a) => a.hex)).not.toContain('4cae51');
    // außerhalb des neuen Bereichs nicht übernommen
    expect(screen(snap(later), first, adsbArea([20, 60, 21, 61])).counts.retained).toBe(0);
  });
});

describe('Positionsschätzung', () => {
  const [ryr] = snap(body()).aircraft;
  it('rechnet aus Kurs und Geschwindigkeit weiter und kennzeichnet ab 20 s', () => {
    const p10 = estimatePosition(ryr, ryr.positionAt! + 10_000)!;
    expect(distanceNm(ryr.lat!, ryr.lon!, p10.lat, p10.lon)).toBeCloseTo((497.8 * 10) / 3600, 2);
    expect(p10.lat).toBeGreaterThan(ryr.lat!); // Kurs 045°: nach Nordosten
    expect(p10.lon).toBeGreaterThan(ryr.lon!);
    expect(p10.estimated).toBe(false);
    expect(estimatePosition(ryr, ryr.positionAt! + 30_000)!.estimated).toBe(true);
  });
  it('rechnet höchstens 90 s weiter und nie am Boden', () => {
    const far = estimatePosition(ryr, ryr.positionAt! + 600_000)!;
    expect(distanceNm(ryr.lat!, ryr.lon!, far.lat, far.lon)).toBeCloseTo((497.8 * 90) / 3600, 1);
    const ground = { ...ryr, onGround: true };
    expect(canExtrapolate(ground)).toBe(false);
    expect(estimatePosition(ground, ryr.positionAt! + 30_000)).toMatchObject({ lat: ryr.lat, lon: ryr.lon });
    expect(estimatePosition(ryr, ryr.positionAt! + 30_000, false)).toMatchObject({ lat: ryr.lat, lon: ryr.lon });
  });
});

describe('Abfragebereich', () => {
  it('Kiel passt in einen Abruf, Deutschland nicht', () => {
    const kiel = adsbArea(KIEL);
    expect(kiel).toMatchObject({ tooLarge: false, lat: 54.3, lon: 10.1 });
    expect(kiel.radiusNm).toBeLessThanOrEqual(MAX_RADIUS_NM);
    expect(kiel.radiusNm).toBeGreaterThanOrEqual(kiel.neededNm);
    expect(areaCovers(kiel, KIEL)).toBe(true);
    const de = adsbArea(GERMANY);
    expect(de.tooLarge).toBe(true);
    expect(de.neededNm).toBeGreaterThan(MAX_RADIUS_NM);
    expect(de.note?.de).toMatch(/Ausschnitt zu groß/);
  });
  it('Ausschnitt über die Datumsgrenze', () => {
    const a = adsbArea([179.5, -18, -179.5, -17]);
    expect(a.tooLarge).toBe(false);
    expect(Math.abs(Math.abs(a.lon) - 180)).toBeLessThan(0.01);
  });
});

describe('loadTraffic', () => {
  it('Ausschnitt größer als 250 NM: kein Abruf, ehrlicher Grund', async () => {
    core({ 'net.fetch': respond(body()) });
    await expect(loadTraffic({ bbox: GERMANY })).rejects.toMatchObject({ message: expect.stringMatching(/Ausschnitt zu groß/) });
    expect(fetches()).toHaveLength(0);
    expect(useFeed.getState().tooLarge?.tooLarge).toBe(true);
    expect(feedStatus({ active: true, mapReady: true, tooLarge: true, exhausted: false, state: useFeed.getState() })).toBe('too-large');
  });
  it('ein Abruf für alle Ebenen; Wiederverwendung im Intervall, neuer Abruf danach', async () => {
    core({ 'net.fetch': respond(body()) });
    const [a, b] = await Promise.all([loadTraffic({ bbox: KIEL }), loadTraffic({ bbox: KIEL })]);
    expect(a).toBe(b);
    expect(fetches()).toHaveLength(1);
    // kleine Verschiebung im abgedeckten Kreis
    await loadTraffic({ bbox: [9.7, 54.05, 10.5, 54.55] });
    expect(fetches()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 31_000);
    await loadTraffic({ bbox: KIEL });
    expect(fetches()).toHaveLength(2);
  });
  it('Abbruch eines Wartenden stoppt den gemeinsamen Abruf nicht', async () => {
    let release: () => void = () => {};
    core({ 'net.fetch': (req) => new Promise((r) => { release = () => r(respond(body())(req)); }) });
    const stop = new AbortController();
    const first = loadTraffic({ bbox: KIEL, signal: stop.signal });
    const second = loadTraffic({ bbox: KIEL });
    await vi.advanceTimersByTimeAsync(1);
    stop.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    release();
    expect(await second).toHaveLength(3);
  });
  it('Tageskontingent verbraucht: Zustand quota, kein Abruf', async () => {
    core({ 'net.fetch': respond(body()) });
    noteRequest('adsblol', { 'x-ratelimit-limit': '500, 500;w=86400', 'x-ratelimit-remaining': '0' });
    await expect(loadTraffic({ bbox: KIEL })).rejects.toMatchObject({ kind: 'quota' });
    expect(fetches()).toHaveLength(0);
    const s = useFeed.getState();
    expect(feedStatus({ active: true, mapReady: true, tooLarge: false, exhausted: true, state: s })).toBe('quota');
  });
  it('„Abruf fehlgeschlagen" und „keine Treffer" bleiben getrennt', async () => {
    core({ 'net.fetch': respond({ ac: [], msg: 'No error', now: NOW, total: 0 }) });
    expect(await loadTraffic({ bbox: KIEL })).toEqual([]);
    expect(feedStatus({ active: true, mapReady: true, tooLarge: false, exhausted: false, state: useFeed.getState() })).toBe('empty');
    resetFeed();
    core({ 'net.fetch': () => netResponse('<!DOCTYPE html><html><head><title>Just a moment...</title></head></html>') });
    await expect(loadTraffic({ bbox: KIEL })).rejects.toMatchObject({ kind: 'blocked' });
    expect(feedStatus({ active: true, mapReady: true, tooLarge: false, exhausted: false, state: useFeed.getState() })).toBe('blocked');
  });
  it('Status: aus, Karte unsichtbar, Pause des Anbieters', () => {
    const state = useFeed.getState();
    expect(feedStatus({ active: false, mapReady: true, tooLarge: false, exhausted: false, state })).toBe('off');
    expect(feedStatus({ active: true, mapReady: false, tooLarge: false, exhausted: false, state })).toBe('hidden');
    expect(feedStatus({ active: true, mapReady: true, tooLarge: false, exhausted: false, state })).toBe('loading');
  });
});

describe('Flugverläufe', () => {
  it('speichert nur im führenden Fenster und nur geänderte Positionen', async () => {
    const rows: unknown[][] = [];
    core({ 'traffic.record_aviation': ({ rows: r }) => { rows.push(r); return { count: r.length }; } });
    const list = snap(body()).aircraft;
    expect(recordPositions(list)).toBe(0);
    useLeader.setState({ leader: true });
    expect(recordPositions(list)).toBe(3);
    expect(recordPositions(list)).toBe(0); // dieselben Meldungen
    await vi.advanceTimersByTimeAsync(0);
    expect(rows[0][0]).toMatchObject({ hex: '4cae51', flight: 'RYR560P', reg: 'EI-IJA', type: 'B38M', alt_ft: 37000, gs_kt: 497.8, track: 44.84, vr_fpm: 0, squawk: '5513', source_id: 'adsblol' });
  });
  it('speichert militärische Flugzeuge des Bereichsabrufs mit', async () => {
    const rows: Record<string, unknown>[][] = [];
    core({
      'traffic.record_aviation': ({ rows: r }) => { rows.push(r); return { count: r.length }; },
      'net.fetch': respond(body([{ hex: 'ae01ce', flight: 'RCH871 ', t: 'C17', dbFlags: 1, lat: 54.3, lon: 10.1, seen_pos: 1 }])),
    });
    useLeader.setState({ leader: true });
    await loadTraffic({ bbox: KIEL });
    await vi.advanceTimersByTimeAsync(0);
    expect(rows.flat().map((r) => r.hex).sort()).toEqual(['407f61', '45212d', '4cae51', 'ae01ce']);
    expect(useFeed.getState().military.map((a) => a.hex)).toEqual(['ae01ce']);
  });
  it('neue Zeile bei Bewegung, Höhenwechsel oder nach 30 s', () => {
    const [a] = snap(body()).aircraft;
    const prev = { at: a.positionAt! - 5000, lat: a.lat!, lon: a.lon!, alt: a.altBaroFt, track: a.trackDeg, seenAt: 0 };
    expect(shouldRecord(prev, a)).toBe(false);
    expect(shouldRecord({ ...prev, alt: 36000 }, a)).toBe(true);
    expect(shouldRecord({ ...prev, at: a.positionAt! - 31_000 }, a)).toBe(true);
    expect(shouldRecord({ ...prev, lat: a.lat! - 0.05 }, a)).toBe(true);
    expect(shouldRecord({ ...prev, track: 10 }, a)).toBe(true);
  });
  it('liest nur innerhalb der Speicherfrist und baut Höhen- und Geschwindigkeitsprofil', async () => {
    let asked: { hex: string; from?: number } | null = null;
    core({
      'traffic.aviation_track': (a) => {
        asked = a;
        return [
          { seen_at: 2000, lat: 54.1, lon: 9.0, alt_ft: 36000, gs_kt: 480, track: 45, vr_fpm: 0, flight: 'RYR560P' },
          { seen_at: 1000, lat: 54.0, lon: 8.9, alt_ft: 35000, gs_kt: 470, track: 45, vr_fpm: 1000, flight: 'RYR560P' },
        ];
      },
    });
    const track = await loadTrack('4CAE51', { now: 10 * 3_600_000 });
    expect(asked).toEqual({ hex: '4cae51', from: 10 * 3_600_000 - 24 * 3_600_000 });
    expect(track.map((p) => p.at)).toEqual([1000, 2000]);
    const profile = flightProfile(track);
    expect(profile[0]).toMatchObject({ distanceNm: 0, altFt: 35000, gsKt: 470 });
    expect(profile[1].distanceNm).toBeCloseTo(distanceNm(54.0, 8.9, 54.1, 9.0), 5);
    expect(profile[1].altM).toBeCloseTo(36000 * 0.3048, 3);
    useSettings.setState({ values: { ...DEFAULTS, 'aviation.retentionHours': 0 }, loaded: true });
    expect(await loadTrack('4cae51')).toEqual([]);
  });
});
