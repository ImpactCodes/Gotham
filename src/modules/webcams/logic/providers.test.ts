/** Windy: nur Adressen von windy.com (Review Punkt 5), Seiten, Länderkatalog und Pflichtangaben. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NetRequest } from '@/core/contracts';
import { netResponse, resetCore, rpcMock, sourceDef, type RpcHandlers } from '@/core/testing';
import { parseWindy, WINDY_COURTESY, windyBox, windyCameras, windyCatalog, windyCountry, windyDetail, windyPages } from './providers';

const handlers = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('@/core/rpc', async (original) => ({
  ...(await original<typeof import('@/core/rpc')>()),
  rpc: (cmd: never, args: unknown) => rpcMock(handlers.current as RpcHandlers)(cmd, args),
}));

const NOW = Date.UTC(2026, 11, 18, 12);
const cam = (webcamId: number, p: object) => ({ webcamId, title: 't', status: 'active', location: { latitude: 1, longitude: 2 }, ...p });
const sample = (f: string) => JSON.parse(readFileSync(`docs/research/samples/${f}`, 'utf8'));

beforeEach(() => {
  resetCore([sourceDef('windy')]);
  handlers.current = {};
});

describe('Windy: nur Adressen von windy.com', () => {
  it('übernimmt Player, Bild und Seite unter windy.com über https', () => {
    const [c] = parseWindy({ webcams: [cam(1, {
      player: { live: 'https://webcams.windy.com/webcams/public/embed/player/1/live', day: 'https://webcams.windy.com/1/day' },
      images: { current: { preview: 'https://imgproxy.windy.com/_/preview/1.jpg' } },
      urls: { detail: 'https://www.windy.com/webcams/1' },
    })] }, NOW);
    expect(c).toMatchObject({ kind: 'live', embed: 'iframe', url: 'https://webcams.windy.com/webcams/public/embed/player/1/live', stillUrl: 'https://imgproxy.windy.com/_/preview/1.jpg', pageUrl: 'https://www.windy.com/webcams/1' });
  });

  it('verwirft fremde Hosts, http, javascript: und Anmeldedaten in der Adresse', () => {
    const bad = [
      'https://evil.example/player', 'http://webcams.windy.com/1/live', 'javascript:alert(1)', 'data:text/html,<script>alert(1)</script>',
      'https://windy.com.evil.example/1', 'https://evilwindy.com/1', 'https://user:pw@webcams.windy.com/1', '//webcams.windy.com/1', 'webcams.windy.com/1',
    ];
    for (const url of bad) {
      const cams = parseWindy({ webcams: [cam(2, { player: { live: url, day: url }, images: { current: { preview: url } } })] }, NOW);
      expect(cams, url).toEqual([]);
    }
    // nur der Player ist fremd: das Standbild von windy.com bleibt, ohne iframe
    const [still] = parseWindy({ webcams: [cam(3, { player: { live: 'https://evil.example/p' }, images: { current: { preview: 'https://images-webcams.windy.com/3.jpg' } } })] }, NOW);
    expect(still).toMatchObject({ kind: 'still', embed: 'image', url: 'https://images-webcams.windy.com/3.jpg' });
    // eine fremde Detailseite fällt auf die Seite bei windy.com zurück
    const [page] = parseWindy({ webcams: [cam(4, { images: { current: { preview: 'https://images-webcams.windy.com/4.jpg' } }, urls: { detail: 'javascript:alert(1)' } })] }, NOW);
    expect(page.pageUrl).toBe('https://www.windy.com/webcams/4');
  });

  it('setzt die Kennung kodiert in die Rückfalladresse ein', () => {
    const [c] = parseWindy({ webcams: [cam(5, { webcamId: '5/../../x?y', images: { current: { preview: 'https://images-webcams.windy.com/5.jpg' } } })] }, NOW);
    expect(c.pageUrl).toBe('https://www.windy.com/webcams/5%2F..%2F..%2Fx%3Fy');
  });
});

describe('Windy: echte Antworten vom 19.12.2026', () => {
  it('liest Liste und Cluster aus Hamburg mit Pflichtangabe, Klickziel und Originaladresse', () => {
    const list = parseWindy(sample('cam2_windy_webcams_hamburg.json'), NOW);
    expect(list).toHaveLength(21);
    const clusters = parseWindy(sample('cam2_windy_clusters_hamburg.json'), NOW);
    expect(clusters).toHaveLength(7);
    const c = list.find((x) => x.id === 'windy-1575671482')!;
    expect(c).toMatchObject({ kind: 'live', embed: 'iframe', analysisAllowed: false, providerUrl: 'https://realestate.union-investment.de/', display: { credit: WINDY_COURTESY, clickTo: c.pageUrl } });
    expect(c.urlExpiresAt).toBe(NOW + 9 * 60_000);
    expect(list.find((x) => x.id === 'windy-1793910057')!.providerOffline).toBe(true); // Status inactive
  });
  it('überspringt Kameras, die Windy als Dublette oder zusammengelegt führt', () => {
    const body = sample('cam2_windy_webcams_hamburg.json');
    body.webcams[0].status = 'duplicate';
    body.webcams[1].status = 'merged';
    expect(parseWindy(body, NOW)).toHaveLength(19);
  });
});

describe('Windy: Abfragen', () => {
  const capture = (answer: (r: NetRequest) => unknown) => {
    const urls: string[] = [];
    handlers.current = { 'net.fetch': (r: NetRequest) => { urls.push(r.url); expect(r.headers?.['x-windy-api-key']).toBe('{{secret:windy}}'); return netResponse(answer(r)); } };
    return urls;
  };
  it('rundet den Ausschnitt nach außen und wählt die Seitenzahl nach Zoom', () => {
    expect(windyBox([9.73, 53.41, 10.27, 53.69])).toBe('53.70,10.30,53.40,9.70');
    expect(windyBox([-200, -95, 200, 95])).toBe('90.00,180.00,-90.00,-180.00');
    expect([windyPages(undefined), windyPages(5), windyPages(8), windyPages(12)]).toEqual([2, 2, 3, 4]);
  });
  it('lädt im Ausschnitt nur so viele Seiten, wie es gibt', async () => {
    const urls = capture(() => ({ total: 120, webcams: [] }));
    await windyCameras([9.7, 53.4, 10.3, 53.7], { zoom: 12 });
    expect(urls.map((u) => new URL(u).searchParams.get('offset'))).toEqual(['0', '50', '100']);
    expect(new URL(urls[0]).searchParams.get('sortKey')).toBe('popularity');
  });
  it('Deutschland-Katalog je Bundesland, nur Ort und Seite, einen Tag gespeichert', async () => {
    const totals: Record<string, number> = { 'DE.02': 120 };
    const ttls: number[] = [];
    handlers.current = { 'net.fetch': (r: NetRequest) => {
      ttls.push(r.cacheTtlSec ?? 0);
      const region = new URL(r.url).searchParams.get('regions')!;
      expect(new URL(r.url).searchParams.get('include')).toBe('location,urls,categories');
      return netResponse({ total: totals[region] ?? 0, webcams: [] });
    } };
    const cat = await windyCatalog('DE');
    expect(cat).toMatchObject({ country: 'DE', total: 120, requests: 18, cut: 0 });
    expect(ttls.every((t) => t === 86_400)).toBe(true);
  });
  it('meldet, was über dem höchsten Versatz liegt', async () => {
    capture((r) => ({ total: new URL(r.url).searchParams.get('regions') === 'DE.02' ? 1200 : 0, webcams: [] }));
    const cat = await windyCatalog('DE');
    expect(cat.cut).toBe(150);
  });
  it('holt eine einzelne Kamera mit Bild und Player', async () => {
    const urls = capture(() => sample('cam2_windy_webcams_hamburg.json').webcams[0]);
    const c = await windyDetail('windy-1240141569');
    expect(urls).toEqual(['https://api.windy.com/webcams/api/v3/webcams/1240141569?include=images,location,player,urls,categories&lang=de']);
    expect(c?.url?.startsWith('https://imgproxy.windy.com/')).toBe(true);
    expect(await windyDetail('yt-abc')).toBeNull();
  });
  it('lehnt ungültige Ländercodes ab', async () => {
    await expect(windyCountry('de')).rejects.toThrow();
    await expect(windyCatalog('DEU')).rejects.toThrow();
  });
});
