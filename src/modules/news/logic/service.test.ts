import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row, Where } from '@/core/contracts';

const core = vi.hoisted(() => ({ handle: async (_cmd: any, _args: any): Promise<unknown> => null }));
vi.mock('@/core/rpc', async (original) => ({ ...(await original<object>()), rpc: (cmd: string, args: unknown) => core.handle(cmd, args) }));

import { netResponse, resetCore, rpcMock } from '@/core/testing';
import { loadSources } from '@/core/source';
import { setSetting } from '@/core/settings';
import type { FeedItem } from '@/core/parse';
import sources from '@/sources/news.source';
import layers from '@/layers/news.layers';
import { FEEDS } from './feeds';
import { isDateUnknown, NewsIngest } from './ingest';
import { clusterOf, loadNews } from './query';
import services, { refreshFeed } from './service';
import { useFeedStates } from './status';
import type { ArticleRow } from './types';

const HOUR = 3_600_000, AGE = 60 * 24 * HOUR;
const table = new Map<string, Row>();
let failWrites = false;
let reply: (url: string) => unknown = () => netResponse('');
const feed = (id: string) => FEEDS.find((f) => f.id === id)!;
const item = (n: string, o: Partial<FeedItem> = {}): FeedItem => ({ id: n, title: `Titel ${n}`, summary: '', url: `https://example.org/${n}`, publishedAt: Date.now() - HOUR, categories: [], author: null, image: null, lat: null, lon: null, ...o });
const matches = (r: Row, [c, op, v]: Where) =>
  op === 'in' ? v.includes(r[c]) : op === '>=' ? r[c] >= v : op === '=' ? r[c] === v : op === 'notnull' ? r[c] != null : false;

beforeEach(() => {
  table.clear();
  failWrites = false;
  core.handle = rpcMock({
    'repo.list': (q) => (q.table !== 'news_articles' ? [] : [...table.values()].filter((r) => (q.where ?? []).every((w) => matches(r, w))).sort((a, b) => b.published_at - a.published_at).slice(0, q.limit ?? 500)),
    'repo.get': ({ id }) => table.get(id) ?? null,
    'net.fetch': ({ url }) => reply(url) as never,
    'news.upsert_many': ({ articles }) => {
      if (failWrites) throw new Error('Datenbank gesperrt');
      const insertedIds: string[] = [];
      for (const a of articles) {
        if (!a.url || !a.title) throw new Error('Titel und Adresse sind Pflicht');
        if (!table.has(a.id)) insertedIds.push(a.id);
        table.set(a.id, { ...table.get(a.id), ...a });
      }
      return { inserted: insertedIds.length, insertedIds };
    },
  });
  resetCore(sources);
});

describe('Speichern', () => {
  it('speichert eine Meldung aus mehreren Feeds nur einmal und übernimmt die genauere Einordnung', async () => {
    const ingest = new NewsIngest(), now = Date.now();
    expect(await ingest.store([item('a')], feed('ts-all'), now, AGE)).toBe(1);
    expect(await ingest.store([item('a', { url: 'https://example.org/a?utm_source=rss#x' })], feed('ts-wirtschaft'), now, AGE)).toBe(0);
    expect([...table.values()]).toMatchObject([{ feed_id: 'ts-wirtschaft', category: 'economy' }]);
  });
  it('behält bei fehlendem Datum den ersten Abruf und die Kennzeichnung', async () => {
    const now = Date.now();
    await new NewsIngest().store([item('a', { publishedAt: null })], feed('ts-inland'), now - HOUR, AGE);
    await new NewsIngest().store([item('a', { publishedAt: null })], feed('ts-inland'), now, AGE);
    const [row] = [...table.values()] as ArticleRow[];
    expect([row.published_at, isDateUnknown(row)]).toEqual([now - HOUR, true]);
  });
  it('lässt Meldungen außerhalb der Aufbewahrung weg', async () => {
    expect(await new NewsIngest().store([item('a', { publishedAt: Date.now() - 70 * 24 * HOUR })], feed('ts-inland'), Date.now(), AGE)).toBe(0);
  });
  it('versucht es nach einem Schreibfehler erneut', async () => {
    const ingest = new NewsIngest();
    failWrites = true;
    await expect(ingest.store([item('a')], feed('ts-inland'), Date.now(), AGE)).rejects.toThrow('gesperrt');
    failWrites = false;
    expect(await ingest.store([item('a')], feed('ts-inland'), Date.now(), AGE)).toBe(1);
  });
  it('gleiche Agenturmeldung zählt einmal, drei eigene Berichte heben die Priorität', async () => {
    const ingest = new NewsIngest(), now = Date.now();
    const title = 'EZB hebt Leitzins überraschend auf 2,75 Prozent an';
    await ingest.store([item('1', { title, summary: 'Frankfurt (dpa) - Die Notenbank erhöht.' })], feed('zdf-top'), now, AGE);
    await ingest.store([item('2', { title: `${title}: Reaktionen`, summary: 'Frankfurt (dpa) - Die Währungshüter handeln.' })], feed('spiegel-top'), now, AGE);
    const id = [...table.keys()][0];
    expect(await clusterOf(id)).toMatchObject({ independent: 1, agencies: ['dpa'], articles: [{}, {}] });
    await ingest.store([item('3', { title: `Finanzen - ${title}` })], feed('dlf-wirt'), now, AGE);
    expect([...table.values()].every((r) => r.priority === 0)).toBe(true);
    await ingest.store([item('4', { title: `${title}, Börse reagiert` })], feed('zeit-wirt'), now, AGE);
    expect((await clusterOf(id))?.independent).toBe(3);
    expect([...table.values()].every((r) => r.priority === 1)).toBe(true);
    expect(await loadNews({ scope: 'DE', limit: 10 })).toHaveLength(1);
  });
  it('hebt gespeicherte Meldungen einer Gruppe an, wenn in einer neuen Sitzung die dritte unabhängige Quelle dazukommt (Befund 23)', async () => {
    const now = Date.now();
    const title = 'EZB hebt Leitzins überraschend auf 2,75 Prozent an';
    const first = new NewsIngest();
    await first.store([item('1', { title })], feed('zdf-top'), now, AGE);
    await first.store([item('3', { title: `Finanzen - ${title}` })], feed('dlf-wirt'), now, AGE);
    expect([...table.values()].map((r) => r.priority)).toEqual([0, 0]);
    // Neustart: Die Gruppen kommen aus der Datenbank, die beiden ersten Meldungen sind nur noch gespeichert
    const second = new NewsIngest();
    expect(await second.store([item('4', { title: `${title}, Börse reagiert` })], feed('zeit-wirt'), now, AGE)).toBe(1);
    expect([...table.values()].map((r) => [r.priority, r.cluster_id === [...table.values()][0].cluster_id])).toEqual([[1, true], [1, true], [1, true]]);
    // Teiländerungen tragen Titel und Adresse, wie der Kern sie verlangt, und überschreiben nichts anderes
    expect([...table.values()].map((r) => r.feed_id)).toEqual(['zdf-top', 'dlf-wirt', 'zeit-wirt']);
  });
  it('gruppiert automatische Einzelmeldungen nicht', async () => {
    const same = { title: 'Green forest fire notification in Ghana' };
    await new NewsIngest().store([item('1', same), item('2', same)], feed('gdacs'), Date.now(), AGE);
    expect(new Set([...table.values()].map((r) => r.cluster_id)).size).toBe(2);
  });
});

describe('Abrufdienst', () => {
  it('isoliert Fehler je Feed und unterscheidet leer, gesperrt und unbrauchbar', async () => {
    await loadSources();
    const rss = (items: string) => `<?xml version="1.0"?><rss version="2.0"><channel><title>x</title>${items}</channel></rss>`;
    const ok = feed('ts-inland'), empty = feed('ndr-sh'), blocked = feed('zdf-top'), broken = feed('spiegel-top');
    reply = (url) => netResponse(
      url === blocked.url ? '<!doctype html><html><head><title>Just a moment...</title></head><body></body></html>'
        : url === broken.url ? '<html><body>Wartung</body></html>'
        : url === ok.url ? rss('<item><title>Meldung</title><link>https://www.tagesschau.de/a</link><pubDate>' + new Date(Date.now() - HOUR).toUTCString() + '</pubDate></item>') : rss(''));
    setSetting('news.disabledFeeds', FEEDS.map((f) => f.id)); // nur gezielte Abrufe
    const stop = services[0].start();
    await Promise.all([ok, empty, blocked, broken].map((f) => refreshFeed(f.id)));
    stop();
    setSetting('news.disabledFeeds', []);
    const states = useFeedStates.getState().byId;
    expect(states[ok.id]).toMatchObject({ status: 'ok', count: 1, error: null });
    expect(states[empty.id]).toMatchObject({ status: 'empty', error: null });
    expect(states[blocked.id].error?.kind).toBe('blocked');
    expect(states[broken.id].error?.kind).toBe('bad_payload');
    expect(table.size).toBe(1);
  });
});

describe('Kartenebenen', () => {
  it('zeigen nur Meldungen mit sicherem Ort', async () => {
    await new NewsIngest().store([item('1', { title: 'Großbrand in Kiel: Lagerhalle zerstört' }), item('2', { title: 'Landtag berät Haushalt' })], feed('ts-sh'), Date.now(), AGE);
    const layer = layers.find((l) => l.id === 'news-de')!;
    const items = await layer.load!({ bbox: [-180, -90, 180, 90], zoom: 3, from: 0, to: Date.now(), live: true, signal: new AbortController().signal });
    expect(items.map((i) => i.props?.place)).toEqual(['Kiel']);
  });
});
