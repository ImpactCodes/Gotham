/** Radio Browser (RADIO): Serverliste, Ausweichen auf andere Server, Adressen und Fehlerarten gegen echte Antworten vom 19.12.2026. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { loadSources, testSource } from '@/core/source';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import servers from '@/modules/radio/logic/fixtures/servers.json';
import stats from '@/modules/radio/logic/fixtures/stats.json';
import top from '@/modules/radio/logic/fixtures/search_top.json';
import sources, { FALLBACK_MIRRORS, fetchDirectory, mirrors, mirrorsFrom, RADIO_SOURCE, resetMirrors, searchPath, searchStations, SERVERS_URL } from './radio.source';

const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);
const offline = () => { throw new CoreError({ code: 'network', message: 'connection failed' }); };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore(sources);
  resetMirrors();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Definition', () => {
  it('frei, mit Pflichtangabe und ehrlichem Hinweis auf Nutzerdaten', () => {
    const [d] = sources;
    expect(d).toMatchObject({ id: RADIO_SOURCE, access: 'free', homepage: 'https://www.radio-browser.info' });
    expect(d.attribution).toBe('Radio Browser (radio-browser.info) und der jeweilige Sender');
    expect(d.accessNote!.de).toMatch(/nicht geprüft.*https-Adresse und MP3 oder AAC.*IP-Adresse/s);
    // Kartenbewegungen dürfen nicht stundenlang warten (layer-runtime nimmt minIntervalSec als Abstand)
    expect(d.minIntervalSec).toBeLessThanOrEqual(5);
  });

  it('Verbindungstest liest die Statistik frisch', async () => {
    core({ 'net.fetch': (a) => netResponse(a.url === SERVERS_URL ? servers : stats) });
    expect(await testSource(RADIO_SOURCE)).toMatchObject({ ok: true, count: 69_345, message: 'Verzeichnis antwortet: 69.345 Sender, 96 als gestört markiert' });
    const stat = fetches().find((f) => f.url.endsWith('/json/stats'))!;
    expect(stat.url).toBe('https://de1.api.radio-browser.info/json/stats');
    expect(stat.cacheTtlSec).toBe(0);
    expect(stat.sourceId).toBe(RADIO_SOURCE);
  });
});

describe('Server', () => {
  it('Serverliste zuerst, bekannte Server dahinter, nur Namen unter api.radio-browser.info', async () => {
    core({ 'net.fetch': () => netResponse(servers) });
    expect(await mirrors()).toEqual(['de1.api.radio-browser.info', 'fi1.api.radio-browser.info', 'de2.api.radio-browser.info']);
    expect(fetches()[0]).toMatchObject({ url: SERVERS_URL, cacheTtlSec: 6 * 3600, expect: 'json' });
    expect(mirrorsFrom([{ name: 'evil.example' }, { name: 'x.api.radio-browser.info.evil.example' }, { name: 'NL1.api.radio-browser.info.' }, { ip: '1.2.3.4' }]))
      .toEqual(['nl1.api.radio-browser.info']);
    expect(() => mirrorsFrom({ error: 1 })).toThrow();
  });

  it('ohne Serverliste die bekannten Server', async () => {
    core({ 'net.fetch': offline });
    expect(await mirrors()).toEqual([...FALLBACK_MIRRORS]);
  });

  it('weicht bei Serverfehlern aus und merkt sich den schlechten Server', async () => {
    let hits = 0;
    core({
      'net.fetch': (a) => {
        if (a.url === SERVERS_URL) return netResponse([{ name: 'de1.api.radio-browser.info' }]);
        if (a.url.startsWith('https://de1.')) { hits++; throw new CoreError({ code: 'timeout', message: 'slow' }); }
        return netResponse(top);
      },
    });
    const r = await searchStations({ limit: 10 });
    expect(r.data.stations).toHaveLength(8);
    expect(fetches().map((f) => new URL(f.url).hostname)).toEqual(['all.api.radio-browser.info', 'de1.api.radio-browser.info', 'fi1.api.radio-browser.info']);
    await searchStations({ limit: 11 });
    expect(hits).toBe(1);
    expect(new URL(fetches().at(-1)!.url).hostname).toBe('fi1.api.radio-browser.info');
  });

  it('abgeschaltet heißt abgeschaltet: kein Ausweichen', async () => {
    core({ 'net.fetch': () => netResponse(top), 'repo.list': () => [{ id: RADIO_SOURCE, enabled: 0 }] });
    await loadSources();
    await expect(searchStations({ limit: 1 })).rejects.toMatchObject({ kind: 'disabled' });
    expect(fetches()).toHaveLength(0);
  });

  it('alle Server aus: offline mit dem letzten Fehler', async () => {
    core({ 'net.fetch': offline });
    await expect(searchStations({ limit: 1 })).rejects.toMatchObject({ kind: 'offline' });
    expect(fetches().length).toBe(4); // Serverliste und drei Server
  });

  it('eine Sperrseite gilt als Serverfehler', async () => {
    const block = '<html><head><title>Just a moment...</title></head><body>cf-chl</body></html>';
    core({ 'net.fetch': (a) => (a.url === SERVERS_URL ? netResponse(servers) : a.url.includes('de1.') ? netResponse(block) : netResponse(top)) });
    expect((await searchStations({ limit: 1 })).data.stations.length).toBe(8);
  });
});

describe('Adressen', () => {
  it('nur abspielbare Sender mit Standort, nach Beliebtheit', () => {
    const p = new URL(`https://x${searchPath({ tag: 'news', limit: 200 })}`);
    expect(p.pathname).toBe('/json/stations/search');
    expect(Object.fromEntries(p.searchParams)).toEqual({ has_geo_info: 'true', is_https: 'true', hidebroken: 'true', order: 'clickcount', reverse: 'true', tag: 'news', limit: '200' });
  });
  it('nur Pfade unter /json (Freigabe im Kern)', async () => {
    await expect(fetchDirectory('/admin', (b) => b)).rejects.toThrow(RangeError);
  });
});
