/** Lesen gegen eine nachgebildete Datenbank: ganze Gruppen (N13) und Archivabfrage mit Zeitraum und Blättern (Wunsch U4). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row, SearchHit, Where } from '@/core/contracts';

const core = vi.hoisted(() => ({ handle: async (_cmd: any, _args: any): Promise<unknown> => null }));
vi.mock('@/core/rpc', async (original) => ({ ...(await original<object>()), rpc: (cmd: string, args: unknown) => core.handle(cmd, args) }));

import { rpcMock } from '@/core/testing';
import { queryArchive } from './archive';
import { loadNews } from './query';
import type { ArticleRow } from './types';

const NOW = Date.UTC(2026, 11, 17, 21, 0, 0);
const HOUR = 3_600_000;
const table = new Map<string, Row>();
const calls: { cmd: string; args: any }[] = [];
let searchHits: SearchHit[] = [];
let searchTotal = 0;

const matches = (r: Row, [c, op, v]: Where) =>
  op === 'in' ? v.includes(r[c]) : op === '>=' ? r[c] >= v : op === '<' ? r[c] < v : op === '=' ? r[c] === v : false;
const sortRows = (rows: Row[], orderBy: { col: string; desc?: boolean }[] = []) => [...rows].sort((a, b) => {
  for (const { col, desc } of orderBy) {
    const d = a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0;
    if (d) return desc ? -d : d;
  }
  return 0;
});
let n = 0;
const put = (o: Partial<ArticleRow>) => {
  const r: ArticleRow = {
    id: `a${String(++n).padStart(3, '0')}`, feed_id: 'zdf-top', publisher: 'ZDF', title: `Titel ${n}`, summary: null, url: `https://example.org/${n}`,
    published_at: NOW - HOUR, fetched_at: NOW, scope: 'DE', category: 'federal', lang: 'de', region: null, country: null,
    lat: null, lon: null, place: null, priority: 0, cluster_id: null, agency: null, ...o,
  };
  table.set(r.id, r);
  return r;
};
const hit = (refId: string, fuzzy = false): SearchHit => ({
  kind: 'article', refId, title: '', snippet: `\u0001${refId}\u0002`, type: null, source: null, country: null, place: null, at: null,
  lat: null, lon: null, atKind: 'published', score: 1, fuzzy, matchedIn: 'text', truncated: false, page: null,
});

beforeEach(() => {
  table.clear();
  calls.length = 0;
  searchHits = [];
  searchTotal = 0;
  core.handle = async (cmd, args) => {
    calls.push({ cmd, args });
    return rpcMock({
      'repo.list': (q) => {
        const rows = sortRows([...table.values()].filter((r) => (q.where ?? []).every((w) => matches(r, w))), q.orderBy);
        return rows.slice(q.offset ?? 0, (q.offset ?? 0) + (q.limit ?? 500));
      },
      'repo.count': (q) => [...table.values()].filter((r) => (q.where ?? []).every((w) => matches(r, w))).length,
      'search.query': (q) => ({
        total: searchTotal, fuzzyTotal: searchHits.filter((h) => h.fuzzy).length, tookMs: 1, parsed: q.text,
        facets: { kind: {}, source: {}, type: {} }, hits: searchHits.slice(0, q.limit ?? 50),
      }),
    })(cmd, args);
  };
});

describe('N13: Unabhängigkeit über die ganze Gruppe', () => {
  it('zählt in einer Kategorieansicht auch Meldungen der Gruppe aus anderen Kategorien', async () => {
    put({ cluster_id: 'g', category: 'economy', publisher: 'ZDF', feed_id: 'zdf-top', title: 'EZB hebt Leitzins an', priority: 1 });
    put({ cluster_id: 'g', category: 'federal', publisher: 'DER SPIEGEL', feed_id: 'spiegel-top', title: 'Zinsentscheid: Notenbank erhöht', published_at: NOW - 2 * HOUR });
    put({ cluster_id: 'g', category: 'society', publisher: 'ZEIT ONLINE', feed_id: 'zeit-all', title: 'Was der höhere Zins für Sparer bedeutet', published_at: NOW - 3 * HOUR });
    put({ cluster_id: 'h', category: 'economy', title: 'Einzelmeldung' });
    const [g, h] = await loadNews({ scope: 'DE', category: 'economy', limit: 10 });
    expect(g).toMatchObject({ id: 'g', independent: 3, size: 3, publishers: ['ZDF'], allPublishers: ['ZDF', 'DER SPIEGEL', 'ZEIT ONLINE'] });
    expect(g.articles).toHaveLength(1);
    expect(h).toMatchObject({ id: 'h', independent: 1, size: 1, allPublishers: ['ZDF'] });
  });
});

describe('Archiv: Zeitraum und Blättern', () => {
  it('blättert lückenlos in fester Reihenfolge und zählt alle Treffer', async () => {
    // fünf Artikel mit gleicher Zeit: Die Reihenfolge darf zwischen den Seiten nicht wechseln
    for (let i = 0; i < 5; i++) put({ published_at: NOW - HOUR });
    put({ published_at: NOW - 30 * HOUR });
    put({ published_at: NOW - 80 * HOUR });
    const from = NOW - 48 * HOUR;
    const first = await queryArchive({ from, to: NOW, limit: 4 }, NOW);
    expect([first.rows.length, first.total, first.next]).toEqual([4, 6, 4]);
    const second = await queryArchive({ from, to: NOW, limit: 4, offset: first.next! }, NOW);
    expect([second.rows.length, second.total, second.next]).toEqual([2, 6, null]);
    const ids = [...first.rows, ...second.rows].map((r) => r.id);
    expect(new Set(ids).size).toBe(6);
    expect(ids.slice(0, 5)).toEqual([...ids.slice(0, 5)].sort());
    expect(first.rows[0]).toMatchObject({ dateUnknown: false, feedOrigin: { country: 'DE', region: null } });
  });
  it('filtert nach Bereich, Region, Kategorie und Quelle', async () => {
    put({ feed_id: 'ndr-sh', publisher: 'NDR', region: 'Schleswig-Holstein', country: 'DE', category: 'schleswig-holstein' });
    put({ feed_id: 'bbc-world', publisher: 'BBC News', scope: 'WORLD', category: 'politics' });
    expect((await queryArchive({ region: 'Schleswig-Holstein' }, NOW)).rows.map((r) => r.publisher)).toEqual(['NDR']);
    expect((await queryArchive({ scope: 'WORLD', categories: ['politics'], publishers: ['BBC News'] }, NOW)).total).toBe(1);
  });
  it('sucht im Volltext des Kerns, behält dessen Rangfolge und blättert über die genauen Treffer', async () => {
    const [a, b, c] = [put({}), put({ category: 'economy' }), put({})];
    searchHits = [hit(c.id), hit(a.id), hit(b.id)];
    searchTotal = 7;
    const page = await queryArchive({ text: 'Zins', limit: 3, from: NOW - 48 * HOUR }, NOW);
    expect(page.rows.map((r) => r.id)).toEqual([c.id, a.id, b.id]);
    expect([page.total, page.next, page.snippets[a.id]]).toEqual([7, 3, `\u0001${a.id}\u0002`]);
    expect(calls.find((x) => x.cmd === 'search.query')?.args).toMatchObject({ text: 'Zins', kinds: ['article'], limit: 3, offset: 0, after: NOW - 48 * HOUR, includeAi: false });
    // Weitere Filter kennt die Suche nicht: Gesamtzahl unbekannt, Treffer außerhalb fallen weg
    const narrowed = await queryArchive({ text: 'Zins', categories: ['economy'] }, NOW);
    expect([narrowed.rows.map((r) => r.id), narrowed.total]).toEqual([[b.id], null]);
  });
  it('zählt unscharfe Vorschläge getrennt und blättert nicht über sie hinaus', async () => {
    const a = put({});
    searchHits = [hit(a.id, true)];
    searchTotal = 0;
    const page = await queryArchive({ text: 'Zinz' }, NOW);
    expect([page.rows.length, page.fuzzy, page.next, page.total]).toEqual([1, 1, null, 1]);
  });
});
