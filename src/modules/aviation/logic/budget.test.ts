/** Aktualisierungsmodi und Kontingent: Die Rechnung aus PLAN Abschnitt 6 muss herauskommen. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import { getQuota, noteRequest } from '@/core/quota';
import { DEFAULTS, getSetting, useSettings } from '@/core/settings';
import { loadSources, useSources } from '@/core/source';
import { resetCore, rpcMock } from '@/core/testing';
import sources from '@/sources/aviation.source';
import { openskyArea, openskyCredits } from './area';
import { aviationIntervalSec, budget, buildBudget, MODES, modeIntervalSec, runtimeSec, setMode } from './budget';

const HOUR = 3600;

beforeEach(() => {
  rpc.mockReset();
  rpc.mockImplementation(rpcMock({}));
  resetCore(sources);
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Betriebsdauer je Modus', () => {
  it('500 Abrufe: ECO 12,5 h, BALANCED gut 4 h, LIVE rund 83 min, HIGH FREQUENCY rund 42 min', () => {
    const b = budget();
    expect(b).toMatchObject({ limit: 500, remaining: 500, used: 0, mode: 'balanced', intervalSec: 30, fromHeader: false, exhausted: false });
    const full = Object.fromEntries(b.modes.map((m) => [m.mode, m.fullBudgetSec]));
    expect(full.eco! / HOUR).toBe(12.5);
    expect(full.balanced! / HOUR).toBeCloseTo(4.17, 2);
    expect(Math.round(full.live! / 60)).toBe(83);
    expect(Math.round(full.high! / 60)).toBe(42);
    expect(b.runtimeLeftSec).toBe(15_000);
  });
  it('Restkontingent bestimmt die verbleibende Dauer', () => {
    for (let i = 0; i < 100; i++) noteRequest('adsblol');
    const b = budget();
    expect(b).toMatchObject({ used: 100, remaining: 400, runtimeLeftSec: 400 * 30 });
    expect(b.modes.find((m) => m.mode === 'eco')!.runtimeLeftSec).toBe(400 * 90);
    expect(b.exhaustsAt).toBeGreaterThan(Date.now());
  });
  it('Header des Anbieters haben Vorrang (Schlüssel mit 1000 Abrufen)', () => {
    noteRequest('adsblol');
    noteRequest('adsblol', { 'x-ratelimit-limit': '1000, 1000;w=86400', 'x-ratelimit-remaining': '700' });
    expect(getQuota('adsblol')).toMatchObject({ limit: 1000, remaining: 700, used: 300 });
    expect(budget().modes.find((m) => m.mode === 'eco')!.runtimeLeftSec).toBe(700 * 90);
  });
  it('OpenSky: Credits je Abruf nach Fläche', () => {
    expect([openskyCredits(10), openskyCredits(50), openskyCredits(300), openskyCredits(500)]).toEqual([1, 2, 3, 4]);
    expect(openskyArea([5, 50, 15, 55]).cost).toBe(2);
    expect(runtimeSec(4000, 10, 3)).toBe(Math.floor(4000 / 3) * 10);
    const b = buildBudget({
      provider: 'opensky', mode: 'live', customSec: 60, intervalSec: 10, costPerRequest: 3, fromHeader: true, pausedUntil: null, now: 0,
      quota: { limit: 4000, used: 0, remaining: 4000, resetsAt: 86_400_000, runtimeLeftSec: () => null },
    });
    expect(b.runtimeLeftSec).toBe(1333 * 10);
    expect(b.modes.find((m) => m.mode === 'eco')!.lastsUntilReset).toBe(true);
    expect(b.modes.find((m) => m.mode === 'high')!.lastsUntilReset).toBe(false);
  });
  it('ohne bekanntes Kontingent keine Dauer', () => {
    expect(runtimeSec(null, 30)).toBeNull();
  });
  it('empfiehlt den schnellsten Modus, der bis zum Zurücksetzen reicht', () => {
    const at = (hourUtc: number) => buildBudget({
      provider: 'adsblol', mode: 'balanced', customSec: 60, intervalSec: 30, costPerRequest: 1, fromHeader: false, pausedUntil: null,
      now: Date.UTC(2026, 11, 17, hourUtc), quota: { limit: 500, used: 0, remaining: 500, resetsAt: Date.UTC(2026, 11, 18), runtimeLeftSec: () => null },
    });
    expect(at(12).recommended).toBe('eco');   // 12 h übrig: nur ECO (12,5 h) reicht
    expect(at(23).recommended).toBe('live');  // 1 h übrig: LIVE (83 min) reicht, HIGH FREQUENCY (42 min) nicht
    expect(at(0).modes.find((m) => m.mode === 'eco')!.lastsUntilReset).toBe(false);
    expect(at(0).recommended).toBe('eco');
  });
});

describe('Modus wechseln', () => {
  it('setzt das Intervall sofort und begrenzt CUSTOM auf 5 bis 3600 s', () => {
    expect(MODES.map((m) => [m.label, m.intervalSec])).toEqual([['ECO', 90], ['BALANCED', 30], ['LIVE', 10], ['HIGH FREQUENCY', 5], ['CUSTOM', null]]);
    setMode('live');
    expect(aviationIntervalSec()).toBe(10);
    setMode('custom', 2);
    expect([getSetting('aviation.mode'), getSetting('aviation.customSec'), aviationIntervalSec()]).toEqual(['custom', 5, 5]);
    setMode('custom', 120);
    expect(aviationIntervalSec()).toBe(120);
    expect(modeIntervalSec('custom', 99_999)).toBe(3600);
    expect(() => setMode('turbo' as never)).toThrow(RangeError);
  });
  it('eine abweichende Vorgabe im Quellenmanager wird zurückgesetzt', async () => {
    // Quellenzeilen wie in der Datenbank: Änderungen bleiben erhalten
    const rows = new Map<string, Record<string, unknown>>([['adsblol', { id: 'adsblol', enabled: 1, interval_sec: 600 }]]);
    rpc.mockImplementation(rpcMock({
      'repo.list': ({ table }) => (table === 'sources' ? [...rows.values()] : []),
      'repo.upsert': ({ table, row }) => {
        if (table === 'sources') rows.set(row.id, { ...rows.get(row.id), ...row });
        return row;
      },
    }));
    await loadSources();
    expect(aviationIntervalSec()).toBe(600);
    setMode('eco');
    await vi.waitFor(() => expect(useSources.getState().byId.adsblol.intervalSec).toBeNull());
    expect(aviationIntervalSec()).toBe(90);
    expect(rpc.mock.calls.some(([c, a]) => c === 'repo.upsert' && a.row.id === 'adsblol' && a.row.interval_sec === null)).toBe(true);
  });
});
