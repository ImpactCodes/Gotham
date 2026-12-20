/** Zusammenspiel mehrerer Fenster: führendes Fenster und gemeinsamer Bus. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
const pause = () => new Promise((r) => setTimeout(r, 20));

describe('führendes Fenster', () => {
  // Nachbildung von navigator.locks: ein Halter, weitere Anfragen warten
  let queue: (() => Promise<unknown>)[] = [];
  let release: (() => void) | null = null;
  const next = () => {
    const run = queue.shift();
    if (!run) return;
    release = () => { release = null; next(); };
    void run();
  };
  beforeEach(() => {
    queue = [];
    release = null;
    vi.resetModules();
    vi.stubGlobal('navigator', { locks: { request: (_: string, cb: () => Promise<unknown>) => { queue.push(cb); if (!release) next(); return new Promise(() => {}); } } });
  });

  it('startet Dienste nur in einem Fenster; nach dessen Ende rückt das nächste nach', async () => {
    const a = await import('./leader');
    vi.resetModules();
    const b = await import('./leader');
    const [startA, startB, stopB] = [vi.fn(() => () => {}), vi.fn(() => stopB), vi.fn()];
    a.whenLeader(startA);
    const off = b.whenLeader(startB);
    expect([startA.mock.calls.length, startB.mock.calls.length]).toEqual([1, 0]);
    expect([a.isLeader(), b.isLeader()]).toEqual([true, false]);
    release!(); // erstes Fenster geschlossen
    expect(startB).toHaveBeenCalledTimes(1);
    off();
    expect(stopB).toHaveBeenCalledTimes(1);
  });
});

describe('Bus zwischen Fenstern', () => {
  it('teilt Datenänderungen, behält Bedienereignisse aber im eigenen Fenster', async () => {
    vi.resetModules();
    const { bus } = await import('./bus');
    const other = new BroadcastChannel('gotham-bus');
    const seen: string[] = [];
    other.onmessage = (e) => seen.push(e.data.type);
    const local = vi.fn();
    bus.on('news:new', local);
    bus.emit('data:changed', { table: 'cases' });
    bus.emit('panel:focus', { panelId: 'ai' });
    other.postMessage({ type: 'news:new', payload: { ids: ['1'] } });
    await pause();
    other.close();
    expect(seen).toEqual(['data:changed']);
    expect(local).toHaveBeenCalledWith({ ids: ['1'] });
  });
});
