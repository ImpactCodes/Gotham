import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const net = vi.hoisted(() => ({ reply: (_req: any): any => null, urls: [] as string[] }));
vi.mock('@/core/rpc', async (original) => {
  const real = await original<typeof import('@/core/rpc')>();
  return {
    ...real,
    rpc: async (cmd: any, args: any) => {
      const { rpcMock } = await import('@/core/testing');
      return rpcMock({ 'net.fetch': (req) => { net.urls.push(req.url); return net.reply(req); } })(cmd, args);
    },
  };
});

import { CoreError } from '@/core/rpc';
import { testSource } from '@/core/source';
import { netResponse, resetCore } from '@/core/testing';
import type { SourceDef } from '@/core/types';
import sources, { BASEMAP_PROVIDERS, basemapProvider, imageKind, OMT_LAYERS, parseTileJson } from './basemaps.source';

const sample = (f: string) => JSON.parse(readFileSync(`docs/research/samples/${f}`, 'utf8'));
const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46];
const BLOCK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>cf-chl</body></html>';

beforeEach(() => { resetCore(sources); net.urls.length = 0; });

describe('Anbieterliste', () => {
  it('führt jeden Anbieter als Quelle mit Lizenz und Pflichtangabe', () => {
    expect(sources.map((s) => s.id).sort()).toEqual(Object.keys(BASEMAP_PROVIDERS).sort());
    for (const s of sources) {
      const p = basemapProvider(s.id)!;
      expect(s).toMatchObject({ category: 'geo', access: 'free', license: p.license, attribution: p.attribution });
      expect(p.attribution.length).toBeGreaterThan(8);
      expect(p.hosts.length).toBeGreaterThan(0);
      for (const url of [p.tilejson, p.styleUrl, ...(p.tiles ?? [])].filter(Boolean) as string[]) expect(p.hosts).toContain(new URL(url.replace(/[{}]/g, '')).host);
    }
    expect((sources as SourceDef[]).find((s) => s.id === 'opentopomap')!.defaultEnabled).toBe(false); // nur leichte Nutzung erlaubt
  });
  it('verwendet die Adressen aus dem Recherchebericht', () => {
    expect(BASEMAP_PROVIDERS.openfreemap.tilejson).toBe('https://tiles.openfreemap.org/planet');
    expect(BASEMAP_PROVIDERS.mapterhorn.tiles).toEqual(sample('mapterhorn_tilejson.json').tiles);
    expect(BASEMAP_PROVIDERS.mapterhorn).toMatchObject({ tileSize: sample('mapterhorn_tilejson.json').tileSize, encoding: sample('mapterhorn_tilejson.json').encoding });
    expect(BASEMAP_PROVIDERS.basemapde).toMatchObject({ maxzoom: sample('basemapde_tilejson.json').maxzoom, bounds: sample('basemapde_tilejson.json').bounds });
  });
});

describe('Prüfung der Antworten', () => {
  it('liest die TileJSON-Proben', () => {
    const ofm = parseTileJson(sample('openfreemap_planet_tilejson.json'), OMT_LAYERS);
    expect(ofm.tiles[0]).toMatch(/^https:\/\/tiles\.openfreemap\.org\/planet\/.+\/\{z\}\/\{x\}\/\{y\}\.pbf$/);
    expect(ofm.maxzoom).toBe(14);
    expect(parseTileJson(sample('basemapde_tilejson.json')).tiles).toHaveLength(1);
    expect(parseTileJson(sample('mapterhorn_tilejson.json')).maxzoom).toBeUndefined();
  });
  it('wirft bei fehlender Vorlage und fehlenden Ebenen', () => {
    expect(() => parseTileJson({})).toThrow();
    expect(() => parseTileJson({ tiles: [] })).toThrow();
    expect(() => parseTileJson({ tiles: ['https://example.org/tiles'] })).toThrow();
    expect(() => parseTileJson(sample('versatiles_osm_tilejson.json'), OMT_LAYERS)).toThrow(/water/); // anderes Schema
  });
  it('erkennt Bildkacheln am Dateianfang', () => {
    expect(imageKind(new Uint8Array(PNG))).toBe('png');
    expect(imageKind(new Uint8Array(JPEG))).toBe('jpeg');
    expect(imageKind(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe('webp');
    expect(() => imageKind(new TextEncoder().encode('<html>'))).toThrow();
  });
});

describe('Verbindungstests über den Kern', () => {
  it('bestehen mit den Proben und fragen die dokumentierten Adressen ab', async () => {
    net.reply = (req) => (req.url.includes('openfreemap') ? netResponse(sample('openfreemap_planet_tilejson.json'))
      : req.url.includes('bm_web_de_3857.json') ? netResponse(sample('basemapde_tilejson.json'))
      : req.url.includes('mapterhorn') ? netResponse(sample('mapterhorn_tilejson.json'))
      : netResponse(b64(req.url.endsWith('.jpg') ? JPEG : PNG)));
    for (const s of sources) expect(await testSource(s.id), s.id).toMatchObject({ ok: true });
    expect(net.urls.sort()).toEqual([
      'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/5/17/10.png',
      'https://sgx.geodatenzentrum.de/gdz_basemapde_vektor/tiles/v2/bm_web_de_3857/bm_web_de_3857.json',
      'https://sgx.geodatenzentrum.de/wmts_topplus_open/tile/1.0.0/web/default/WEBMERCATOR/5/10/17.png', // WMTS: Zeile vor Spalte
      'https://tile.opentopomap.org/5/17/10.png',
      'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/5/10/17.jpg', // WMTS: Zeile vor Spalte
      'https://tiles.mapterhorn.com/tilejson.json',
      'https://tiles.openfreemap.org/planet',
    ]);
  });
  it('melden eine Sperrseite mit HTTP 200 als gesperrt', async () => {
    net.reply = (req) => {
      if (req.responseType === 'json') throw new CoreError({ code: 'invalid', message: 'json', detail: { excerpt: BLOCK } });
      return netResponse(btoa(BLOCK));
    };
    for (const s of sources) expect(await testSource(s.id), s.id).toMatchObject({ ok: false, kind: 'blocked' });
  });
  it('melden leere und falsche Antworten als unbrauchbar, nie als Erfolg', async () => {
    net.reply = (req) => netResponse(req.responseType === 'json' ? {} : '');
    for (const s of sources) expect(await testSource(s.id), s.id).toMatchObject({ ok: false, kind: 'bad_payload' });
    net.reply = (req) => netResponse(req.responseType === 'json' ? { tiles: 'x' } : b64([1, 2, 3, 4]));
    for (const s of sources) expect(await testSource(s.id), s.id).toMatchObject({ ok: false, kind: 'bad_payload' });
  });
  it('melden den gesperrten Host der Cloud als nicht freigegeben', async () => {
    net.reply = () => { throw new CoreError({ code: 'forbidden_host', message: 'tiles.openfreemap.org' }); };
    expect(await testSource('openfreemap')).toMatchObject({ ok: false, kind: 'disabled' });
  });
});
