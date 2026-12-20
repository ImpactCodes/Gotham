/** Weltradio (RADIO): Ebene gegen echte Antworten von Radio Browser vom 19.12.2026 (gekürzt). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import type { BBox, LayerContext } from '@/core/types';
import { regionFor, resetCatalog, stepStation, tunerStations, useRadioView, VIEW_LIMIT } from '@/modules/radio/logic/catalog';
import kiel from '@/modules/radio/logic/fixtures/search_kiel.json';
import servers from '@/modules/radio/logic/fixtures/servers.json';
import top from '@/modules/radio/logic/fixtures/search_top.json';
import { stationOf } from '@/modules/radio/logic/layer';
import sources, { resetMirrors, SERVERS_URL } from '@/sources/radio.source';
import layers from './radio.layers';

const DLF = '1c3e8be2-5b14-4933-bad3-87cbc227cba4';
const WORLD: BBox = [-180, -85, 180, 85];
const KIEL_HAMBURG: BBox = [9.5, 53.3, 10.8, 54.6];

const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => new URL((a as NetRequest).url));
const ctx = (bbox: BBox, zoom: number): LayerContext => ({ bbox, zoom, from: 0, to: Date.now(), live: true, signal: new AbortController().signal });
const [layer] = layers;

/** Verzeichnis: Serverliste, breite Abfrage, Fachabfrage „news" mit Deutschlandfunk, Umkreis Kiel */
function directory(broad: unknown[] = top) {
  core({
    'net.fetch': (a) => {
      const u = new URL(a.url);
      if (a.url === SERVERS_URL) return netResponse(servers);
      if (u.searchParams.has('geo_lat')) return netResponse(kiel);
      if (u.searchParams.get('tag') === 'news') return netResponse(top.filter((s) => s.stationuuid === DLF));
      if (u.searchParams.has('tag')) return netResponse([]);
      return netResponse(broad);
    },
  });
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  resetCore(sources);
  resetMirrors();
  resetCatalog();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Definition', () => {
  it('Punktebene mit Clustern, Klick öffnet das Senderfenster', () => {
    expect(layer).toMatchObject({
      id: 'radio-stations', render: 'point', cluster: true, bboxDependent: true, timeless: true, inspector: 'radio', sourceIds: ['radio-browser'],
      quality: 'community', attribution: 'Radio Browser (radio-browser.info) · Programme: der jeweilige Sender',
    });
    expect(layer.persist).toBeFalsy();
  });

  it('Beschreibung: Klick öffnet das Senderfenster, gespielt wird dort (nicht direkt beim Klick)', () => {
    expect(layer.description?.de).toContain('Klick öffnet das Senderfenster; dort abspielen.');
    expect(layer.description?.en).toContain('Click opens the station window; play it there.');
    expect(layer.description?.de).not.toContain('spielt ihn');
    expect(layer.description?.en).not.toContain('to play it;');
  });
});

describe('Laden', () => {
  it('weltweit: abspielbare Sender als Kartenobjekte mit Link zum Sender', async () => {
    directory();
    const items = await layer.load!(ctx(WORLD, 2));
    expect(items).toHaveLength(8);
    const dlf = items.find((i) => i.id === `radio-browser:${DLF}`)!;
    expect(dlf).toMatchObject({
      layerId: 'radio-stations', title: 'Deutschlandfunk | DLF | MP3 128k', url: 'https://www.deutschlandfunk.de/', category: 'news',
      color: 'var(--series-1)', country: 'DE', region: 'Berlin', sourceId: 'radio-browser', sourceName: 'Radio Browser',
    });
    expect(dlf.summary).toBe('Berlin, Germany · MP3 128 kbit/s · Nachrichten');
    expect(stationOf(dlf)?.uuid).toBe(DLF);
    expect(stationOf({ layerId: 'webcams', props: dlf.props })).toBeNull();
    // breite Abfrage plus acht Fachabfragen, alle nach Beliebtheit und nur https mit Standort
    const searches = fetches().filter((u) => u.pathname === '/json/stations/search');
    expect(searches).toHaveLength(9);
    expect(searches.every((u) => u.searchParams.get('is_https') === 'true' && u.searchParams.get('has_geo_info') === 'true' && u.searchParams.get('order') === 'clickcount')).toBe(true);
    expect(useRadioView.getState().view).toMatchObject({ scope: 'world', inView: 8 });
  });

  it('nah heran: Umkreis um die Kartenmitte, aus dem Speicher bei kleinen Verschiebungen', async () => {
    directory();
    const items = await layer.load!(ctx(KIEL_HAMBURG, 8));
    expect(items.map((i) => i.title)).toContain('R.SH Live');
    expect(items).toHaveLength(8);
    const near = fetches().find((u) => u.searchParams.has('geo_lat'))!;
    expect(Number(near.searchParams.get('geo_distance'))).toBeGreaterThanOrEqual(100_000);
    expect(useRadioView.getState().view).toMatchObject({ scope: 'region', inView: 8, zoom: 8 });
    const before = fetches().length;
    await layer.load!(ctx([9.52, 53.31, 10.82, 54.61], 8));
    expect(fetches().length).toBe(before);
    expect(regionFor([9.52, 53.31, 10.82, 54.61]).key).toBe(regionFor(KIEL_HAMBURG).key);
  });

  it(`höchstens ${VIEW_LIMIT} Sender je Ausschnitt, die beliebtesten`, async () => {
    const base = top.find((s) => s.stationuuid === DLF)!;
    const many = Array.from({ length: 1200 }, (_, i) => ({
      ...base, stationuuid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, name: `Sender ${i}`, clickcount: i, geo_lat: 50 + (i % 10) / 10,
    }));
    directory(many);
    const items = await layer.load!(ctx(WORLD, 2));
    expect(items).toHaveLength(VIEW_LIMIT);
    expect(items.some((i) => i.title === 'Sender 1199')).toBe(true);
    expect(items.some((i) => i.title === 'Sender 0')).toBe(false);
  });

  it('ohne Netz: Fehler der Quelle, keine erfundenen Sender', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'network', message: 'offline' }); } });
    await expect(layer.load!(ctx(WORLD, 2))).rejects.toMatchObject({ kind: 'offline' });
    expect(useRadioView.getState().view).toBeNull();
  });

  it('Tuner: nächstgelegene zur Kartenmitte zuerst', async () => {
    directory();
    await layer.load!(ctx([9.6, 53.5, 10.66, 55.14], 7)); // Mitte Kiel
    const list = tunerStations();
    expect(list.length).toBe(8);
    expect(list[0].name).toBe('R.SH Live');
    expect(stepStation(list[0].uuid, 1)?.uuid).toBe(list[1].uuid);
  });
});
