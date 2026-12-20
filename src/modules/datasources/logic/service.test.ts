/** Aufbewahrungsfristen: Der Hintergrunddienst ruft `maintenance.prune` mit den Fristen aus den Einstellungen auf. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import { bus } from '@/core/bus';
import { useLeader } from '@/core/leader';
import { DEFAULTS, useSettings } from '@/core/settings';
import { rpcMock } from '@/core/testing';
import services, { pruneNow, PRUNE_INTERVAL_SEC, pruneArgs } from './service';

const HOUR = 3_600_000;
const pruned = () => rpc.mock.calls.filter(([c]) => c === 'maintenance.prune').map(([, a]) => a);

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 18, 12) });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  rpc.mockImplementation(rpcMock({ 'maintenance.prune': () => ({ deleted: { aviation_records: 3, maritime_records: 0, events: 2, http_cache: 1 } }) }));
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useLeader.setState({ leader: true });
});
afterEach(() => vi.useRealTimers());

describe('Aufbewahrung', () => {
  it('nimmt die Fristen aus den Einstellungen', () => {
    expect(pruneArgs()).toEqual({ aviationHours: 24, maritimeHours: 24, eventsDays: 90, newsDays: 60, logDays: 14 });
    useSettings.setState({ values: { ...DEFAULTS, 'aviation.retentionHours': 72, 'maritime.retentionHours': 6, 'privacy.eventsDays': 30, 'privacy.newsDays': 7, 'privacy.logDays': 2 }, loaded: true });
    expect(pruneArgs()).toEqual({ aviationHours: 72, maritimeHours: 6, eventsDays: 30, newsDays: 7, logDays: 2 });
  });
  it('Speicherdauer 0 heißt nichts aufheben; Tage gelten mindestens einen Tag', () => {
    useSettings.setState({ values: { ...DEFAULTS, 'aviation.retentionHours': 0, 'maritime.retentionHours': -5, 'privacy.eventsDays': 0, 'privacy.newsDays': 0, 'privacy.logDays': Number.NaN }, loaded: true });
    const a = pruneArgs();
    // der Kern lässt eine Tabelle bei 0 unberührt: ein Bruchteil einer Stunde löscht alles Ältere
    expect(a.aviationHours).toBeGreaterThan(0);
    expect(a.aviationHours).toBeLessThanOrEqual(1 / 60);
    expect(a.maritimeHours).toBe(a.aviationHours);
    expect([a.eventsDays, a.newsDays, a.logDays]).toEqual([1, 1, 1]);
  });
  it('ruft prune auf und meldet geänderte Tabellen', async () => {
    const changed: string[] = [];
    const off = bus.on('data:changed', ({ table }) => { changed.push(table); });
    const r = await pruneNow();
    off();
    expect(pruned()).toEqual([pruneArgs()]);
    expect(r).toEqual({ aviation_records: 3, maritime_records: 0, events: 2, http_cache: 1 });
    expect(changed.sort()).toEqual(['aviation_records', 'events']);
  });
  it('räumt danach verwaiste Register-Rohdatensätze auf (FIX2), ein Fehler dabei stört die Fristen nicht', async () => {
    const records = [{ id: 'gleif:L1@v1', source_id: 'gleif' }, { id: 'wikidata:Q1@v1', source_id: 'wikidata' }];
    const deleted: string[] = [];
    rpc.mockImplementation(rpcMock({
      'maintenance.prune': () => ({ deleted: { events: 0 } }),
      'repo.list': (q) => (q.table === 'source_records' ? records.filter((r) => r.source_id === q.where?.[0]?.[2]) : []),
      'repo.count': () => 0,
      'repo.delete': (a) => { deleted.push(a.id); return { deleted: 1 }; },
    }));
    expect(await pruneNow()).toEqual({ events: 0, source_records: 2 });
    expect(deleted).toEqual(['gleif:L1@v1', 'wikidata:Q1@v1']);
    expect(rpc.mock.calls.filter(([c]) => c === 'repo.delete').every(([, a]) => a.actor === 'system')).toBe(true);
    // nichts verwaist: keine Zeile im Ergebnis
    rpc.mockImplementation(rpcMock({ 'maintenance.prune': () => ({ deleted: { events: 1 } }) }));
    expect(await pruneNow()).toEqual({ events: 1 });
    // Fehler beim Aufräumen: die Fristen sind trotzdem gelaufen, der Fehler steht im Protokoll
    rpc.mockImplementation(rpcMock({ 'maintenance.prune': () => ({ deleted: { events: 1 } }), 'repo.list': () => { throw new Error('database is locked'); } }));
    expect(await pruneNow()).toEqual({ events: 1 });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Rohdatensätze'), expect.any(Error));
  });
  it('läuft nur im führenden Fenster, sofort beim Start und dann alle sechs Stunden', async () => {
    const [service] = services;
    expect(service).toMatchObject({ id: 'datasources-retention', leaderOnly: true });
    expect(PRUNE_INTERVAL_SEC).toBe(6 * 3600);
    const stop = service.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(pruned()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5 * HOUR);
    expect(pruned()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(HOUR + 2000);
    expect(pruned()).toHaveLength(2);
    stop();
    await vi.advanceTimersByTimeAsync(7 * HOUR);
    expect(pruned()).toHaveLength(2);
  });
  it('löscht nichts, solange die Einstellungen nicht geladen sind', async () => {
    useSettings.setState({ values: { ...DEFAULTS, 'aviation.retentionHours': 720 }, loaded: false });
    const stop = services[0].start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(pruned()).toEqual([]);
    useSettings.setState({ loaded: true });
    await vi.advanceTimersByTimeAsync(1500);
    expect(pruned()).toEqual([expect.objectContaining({ aviationHours: 720 })]);
    stop();
  });
});
