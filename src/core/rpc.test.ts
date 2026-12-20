/** Anfragen an die Dev-Brücke, die das Entladen der Seite überdauern sollen (FIX4). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KEEPALIVE_BUDGET, rpc } from './rpc';

const answer = () => new Response(JSON.stringify({ ok: true, result: null }), { headers: { 'content-type': 'application/json' } });
type FetchMock = ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
const calls = (fetch: FetchMock) => fetch.mock.calls.map(([, init]) => init?.keepalive ?? false);

afterEach(() => vi.unstubAllGlobals());

describe('rpc mit keepalive (Speichern beim Neuladen)', () => {
  it('setzt keepalive nur auf Wunsch', async () => {
    const fetch: FetchMock = vi.fn(async () => answer());
    vi.stubGlobal('fetch', fetch);
    await rpc('settings.set', { key: 'news.tickerSpeed', value: 45 }, { keepalive: true });
    await rpc('settings.set', { key: 'news.tickerSpeed', value: 50 });
    expect(calls(fetch)).toEqual([true, false]);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ cmd: 'settings.set', args: { key: 'news.tickerSpeed', value: 45 } });
  });

  it('hält das Budget von 64 KiB ein: was nicht mehr passt, geht als normale Anfrage', async () => {
    const gates: (() => void)[] = [];
    const fetch: FetchMock = vi.fn(() => new Promise<Response>((resolve) => gates.push(() => resolve(answer()))));
    vi.stubGlobal('fetch', fetch);
    const big = 'x'.repeat(40 * 1024);
    const a = rpc('settings.set', { key: 'a', value: big }, { keepalive: true });
    const b = rpc('settings.set', { key: 'b', value: big }, { keepalive: true }); // 80 KiB zusammen: zu viel
    const c = rpc('settings.set', { key: 'c', value: 1 }, { keepalive: true });
    const huge = rpc('settings.set', { key: 'd', value: 'x'.repeat(KEEPALIVE_BUDGET) }, { keepalive: true });
    expect(calls(fetch)).toEqual([true, false, true, false]);
    gates.forEach((g) => g());
    await Promise.all([a, b, c, huge]);
    // nach den Antworten ist das Budget wieder frei
    const d = rpc('settings.set', { key: 'e', value: big }, { keepalive: true });
    gates.at(-1)!();
    await d;
    expect(calls(fetch).at(-1)).toBe(true);
  });

  it('gibt das Budget auch bei Fehlern frei', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const big = 'x'.repeat(40 * 1024);
    for (let i = 0; i < 3; i++) await expect(rpc('settings.set', { key: 'a', value: big }, { keepalive: true })).rejects.toMatchObject({ code: 'network' });
    const fetch: FetchMock = vi.fn(async () => answer());
    vi.stubGlobal('fetch', fetch);
    await rpc('settings.set', { key: 'a', value: big }, { keepalive: true });
    expect(calls(fetch)).toEqual([true]);
  });
});
