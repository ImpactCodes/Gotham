/** Hooks für U5: Zustand, Filter und Kontingent folgen Ebenen, Karte und Abrufen. */
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import { noteRequest } from '@/core/quota';
import { DEFAULTS, useSettings } from '@/core/settings';
import { useMap } from '@/core/store';
import { netResponse, resetCore, rpcMock } from '@/core/testing';
import sources, { clearAviationSourceCache } from '@/sources/aviation.source';
import { useBudget } from './budget';
import { loadTraffic, resetFeed, useAircraft, type AircraftView } from './feed';
import type { BudgetInfo } from './budget';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const SAMPLE = JSON.parse(readFileSync('docs/research/samples/adsblol_point.json', 'utf8'));
const VIEW: [number, number, number, number] = [8.5, 53.8, 10.0, 55.3];

function renderHook<T>(hook: () => T) {
  const result = { current: undefined as T };
  const Probe = () => { result.current = hook(); return null; };
  const root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(Probe)));
  return { result, unmount: () => act(() => root.unmount()) };
}
const settings = (p: Partial<typeof DEFAULTS> = {}) => act(() => useSettings.setState({ values: { ...DEFAULTS, ...p }, loaded: true }));

let unmount = () => {};
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  rpc.mockImplementation(rpcMock({ 'net.fetch': () => netResponse(SAMPLE) }));
  resetCore(sources);
  resetFeed();
  clearAviationSourceCache();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useMap.setState({ bbox: VIEW, zoom: 8, ready: true });
});
afterEach(() => unmount());

describe('useAircraft', () => {
  it('Zustand folgt Ebene, Karte, Ausschnitt und Abruf', async () => {
    const h = renderHook<AircraftView>(() => useAircraft({ inView: true }));
    unmount = h.unmount;
    expect(h.result.current.status).toBe('off');
    settings({ 'map.activeLayers': ['aviation-live'] });
    expect(h.result.current.status).toBe('loading');
    act(() => useMap.setState({ ready: false }));
    expect(h.result.current).toMatchObject({ status: 'hidden', note: { de: expect.stringMatching(/Karte nicht sichtbar/) } });
    act(() => useMap.setState({ ready: true, bbox: [-30, 30, 40, 70] }));
    expect(h.result.current).toMatchObject({ status: 'too-large', note: { de: expect.stringMatching(/Ausschnitt zu groß/) } });
    act(() => useMap.setState({ bbox: VIEW }));
    await act(async () => { await loadTraffic({ bbox: VIEW }); });
    expect(h.result.current).toMatchObject({ status: 'ok', total: 3, counts: { received: 3, military: 0 } });
    expect(h.result.current.aircraft.map((a) => a.callsign)).toEqual(['RYR560P', 'EZY98FB', 'ADZ6809']);
    // nur im Ausschnitt
    act(() => useMap.setState({ bbox: [9.2, 54.9, 9.5, 55.2] }));
    expect(h.result.current.aircraft.map((a) => a.callsign)).toEqual(['ADZ6809']);
  });
  it('Suche und Typfilter, Kontingent verbraucht', async () => {
    settings({ 'map.activeLayers': ['aviation-passenger'] });
    await loadTraffic({ bbox: VIEW });
    const h = renderHook<AircraftView>(() => useAircraft({ text: 'easyjet' }));
    unmount = h.unmount;
    expect(h.result.current.aircraft.map((a) => a.hex)).toEqual(['407f61']);
    act(() => noteRequest('adsblol', { 'x-ratelimit-limit': '500, 500;w=86400', 'x-ratelimit-remaining': '0' }));
    expect(h.result.current).toMatchObject({ status: 'quota', note: { de: expect.stringMatching(/Tageskontingent verbraucht.*bis 00:00 UTC/) } });
  });
});

describe('useBudget', () => {
  it('folgt Modus und Kontingent', () => {
    const h = renderHook<BudgetInfo>(() => useBudget());
    unmount = h.unmount;
    expect(h.result.current).toMatchObject({ mode: 'balanced', intervalSec: 30, remaining: 500, runtimeLeftSec: 15_000, costPerRequest: 1 });
    settings({ 'aviation.mode': 'eco' });
    expect(h.result.current).toMatchObject({ mode: 'eco', intervalSec: 90, runtimeLeftSec: 45_000 });
    act(() => { for (let i = 0; i < 50; i++) noteRequest('adsblol'); });
    expect(h.result.current).toMatchObject({ used: 50, remaining: 450, runtimeLeftSec: 40_500 });
  });
});
