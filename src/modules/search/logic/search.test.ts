/** Suche: Syntaxprüfung, Zustände, getrennte Zählung, Zeitzone, Vorschläge, gespeicherte Abfragen, Umwandlungen. Kern nachgebildet. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import { bus } from '@/core/bus';
import type { Row, SearchHit, SearchQuery, SearchResult } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { resetCore, rpcMock, sourceDef, type RpcHandlers } from '@/core/testing';
import {
  analyzeQuery, bboxAround, highlight, history, openAsGraph, parseDay, runSearch, saved, snippetParts, suggest, tableCsv, toGeoItems, toGraphInput, toTable,
  toTimelineInput, tokenize, type Calendar, type SearchPage,
} from './index';

const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const queries = () => rpc.mock.calls.filter(([c]) => c === 'search.query').map(([, a]) => a as SearchQuery);

const hit = (p: Partial<SearchHit>): SearchHit => ({
  kind: 'entity', refId: 'e1', title: 'Deutsche Bahn AG', snippet: '', type: 'company', source: 'manual', country: 'DE', place: null, at: 1_700_000_000_000,
  lat: null, lon: null, atKind: 'updated', score: 1, fuzzy: false, matchedIn: 'text', truncated: false, page: null, ...p,
});
const result = (hits: SearchHit[], p: Partial<SearchResult> = {}): SearchResult => ({
  total: hits.filter((h) => !h.fuzzy).length, fuzzyTotal: hits.filter((h) => h.fuzzy).length, hits, tookMs: 3,
  facets: { kind: {}, source: {}, type: {} }, parsed: '', ...p,
});

/** Kalender wie Europe/Berlin: Sommerzeit vom letzten Sonntag im März bis zum letzten Sonntag im Oktober (vereinfacht auf April bis Oktober) */
const BERLIN: Calendar = {
  midnight: (y, m, d) => Date.UTC(y, m - 1, d) - (m >= 4 && m <= 10 ? 120 : 60) * 60_000,
  offsetMin: (t) => { const m = new Date(t + 3_600_000).getUTCMonth() + 1; return m >= 4 && m <= 10 ? 120 : 60; },
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore([sourceDef('usgs', { name: 'USGS' }), sourceDef('news-tagesschau', { name: 'tagesschau.de' })]);
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Syntax', () => {
  it('liest die fünf Beispielanfragen aus Anforderung 17 ohne Fehler', () => {
    const examples = ['"Deutsche Bahn" AND Infrastruktur', 'type:organization country:DE', 'source:Bundestag after:2025-01-01', 'type:event location:Flensburg', '"Hochwasser" OR "Sturmflut"'];
    for (const q of examples) expect(analyzeQuery(q, BERLIN).problems, q).toEqual([]);
    const a = analyzeQuery(examples[0], BERLIN);
    expect(a.terms).toEqual([{ text: 'Deutsche Bahn', prefix: false }, { text: 'Infrastruktur', prefix: false }]);
    const b = analyzeQuery(examples[1], BERLIN);
    expect(b.filters.type).toEqual(['organization']);
    expect(b.filters.country).toEqual(['DE']);
    expect(analyzeQuery(examples[3], BERLIN).filters.location).toEqual(['Flensburg']);
  });

  it('zerlegt wie der Kern: Felder ohne Groß-/Kleinschreibung, deutsche Operatoren, Präfix, Minus nur am Wortanfang', () => {
    const kinds = (q: string) => tokenize(q).map((t) => t.kind);
    expect(kinds('TYPE:event a UND b ODER NICHT c')).toEqual(['field', 'word', 'and', 'word', 'or', 'not', 'word']);
    expect(tokenize('bahn*')[0]).toMatchObject({ kind: 'word', text: 'bahn', prefix: true });
    expect(kinds('nord-ostsee -kanal')).toEqual(['word', 'minus', 'word']);
    expect(tokenize('source:"Deutscher Bundestag" x')[0]).toMatchObject({ kind: 'field', field: 'source', text: 'Deutscher Bundestag' });
    expect(tokenize('„Hochwasser“')[0]).toMatchObject({ kind: 'phrase', text: 'Hochwasser' });
  });

  it('meldet fehlerhafte Abfragen mit Grund und Stelle', () => {
    const codes = (q: string) => analyzeQuery(q, BERLIN).problems.filter((p) => p.level === 'error').map((p) => p.code);
    expect(codes('"Deutsche Bahn')).toEqual(['unclosed_quote']);
    expect(codes('(bahn OR bus')).toEqual(['unbalanced_paren']);
    expect(codes('bahn)')).toEqual(['unbalanced_paren']);
    expect(codes('after:2025-13-01')).toEqual(['bad_date']);
    expect(codes('before:2025-02-30')).toEqual(['bad_date']);
    expect(codes('after:gestern')).toEqual(['bad_date']);
    expect(codes('type: bahn')).toEqual(['empty_field']);
    expect(codes('bahn AND')).toEqual(['dangling_operator']);
    expect(codes('OR bahn')).toEqual(['dangling_operator']);
    expect(codes('bahn NOT')).toEqual(['dangling_operator']);
    expect(codes('after:2025-06-01 before:2025-01-01')).toEqual(['empty_range']);
    const p = analyzeQuery('bahn after:2025-13-01', BERLIN).problems[0];
    expect([p.start, p.end]).toEqual([5, 21]);
  });

  it('warnt bei unbekanntem Feld, ohne die Suche zu verhindern; Adressen und Uhrzeiten sind kein Feld', () => {
    const a = analyzeQuery('typ:organization', BERLIN);
    expect(a.ok).toBe(true);
    expect(a.problems.map((p) => p.code)).toEqual(['unknown_field']);
    expect(analyzeQuery('https://example.org 12:30', BERLIN).problems).toEqual([]);
  });

  it('parseDay nimmt Jahr, Monat und Tag wie der Kern', () => {
    expect(parseDay('2025')).toEqual({ year: 2025, month: 1, day: 1 });
    expect(parseDay('2025-07')).toEqual({ year: 2025, month: 7, day: 1 });
    expect(parseDay('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 });
    expect(parseDay('2025-02-29')).toBeNull();
    expect(parseDay('25-01-01')).toBeNull();
    expect(parseDay('2025-01-01-01')).toBeNull();
  });

  it('rechnet Datumsfilter im Kalender der Oberfläche: Winter- und Sommerdatum bekommen je ihren Versatz', () => {
    const a = analyzeQuery('bahn after:2025-01-01 before:2025-07-01', BERLIN);
    expect(a.after).toBe(Date.UTC(2024, 11, 31, 23, 0));   // 1. Januar 00:00 in Berlin = 23:00 UTC am Vortag
    expect(a.before).toBe(Date.UTC(2025, 5, 30, 22, 0));   // 1. Juli 00:00 Sommerzeit = 22:00 UTC am Vortag
    expect(a.coreText).toBe('bahn');
    expect(a.tzOffsetMin).toBe(60);
  });

  it('verneinte Datumsfilter kehren sich um, mehrere engen ein, ein ausdrückliches UND geht mit', () => {
    const a = analyzeQuery('bahn -after:2025-03-01', BERLIN);
    expect(a.after).toBeNull();
    expect(a.before).toBe(BERLIN.midnight(2025, 3, 1));
    const b = analyzeQuery('after:2024 after:2025-02 bahn', BERLIN);
    expect(b.after).toBe(BERLIN.midnight(2025, 2, 1));
    expect(analyzeQuery('bahn AND after:2025-01-01', BERLIN).coreText).toBe('bahn');
    expect(analyzeQuery('after:2025-01-01 AND bahn', BERLIN).coreText).toBe('bahn');
    expect(analyzeQuery('source:Bundestag NOT before:2025-01-01', BERLIN)).toMatchObject({ coreText: 'source:Bundestag', after: BERLIN.midnight(2025, 1, 1) });
  });

  it('lässt Datumsfilter in Klammern oder neben ODER im Text und gibt dem Kern den Versatz dieses Datums', () => {
    const a = analyzeQuery('(bahn after:2025-07-01) OR bus', BERLIN);
    expect(a.coreText).toBe('(bahn after:2025-07-01) OR bus');
    expect(a.after).toBeNull();
    expect(a.tzOffsetMin).toBe(120);
    expect(analyzeQuery('bahn OR after:2025-07-01', BERLIN).coreText).toBe('bahn OR after:2025-07-01');
  });

  it('markiert Fundstellen im Ausschnitt und Suchwörter im Titel, auch mit Umlaut, ß und Präfix', () => {
    expect(snippetParts('Die \u0001Deutsche Bahn\u0002 baut')).toEqual([{ text: 'Die ', match: false }, { text: 'Deutsche Bahn', match: true }, { text: ' baut', match: false }]);
    expect(snippetParts('<b>kein HTML</b>')).toEqual([{ text: '<b>kein HTML</b>', match: false }]);
    const marked = (title: string, ...terms: string[]) => highlight(title, terms.map((t) => ({ text: t.replace('*', ''), prefix: t.endsWith('*') }))).filter((p) => p.match).map((p) => p.text);
    expect(marked('Bahnhofstraße in München', 'strasse')).toEqual([]);            // kein ganzes Wort
    expect(marked('Große Straße in München', 'strasse', 'MUNCHEN')).toEqual(['Straße', 'München']);
    expect(marked('Bahnhof und Bahn', 'bahn')).toEqual(['Bahn']);
    expect(marked('Bahnhof und Bahn', 'bahn*')).toEqual(['Bahn', 'Bahn']);
    expect(marked('Die Deutsche Bahn AG', 'deutsche bahn')).toEqual(['Deutsche Bahn']);
  });
});

describe('runSearch', () => {
  it('leere Eingabe ist kein Suchlauf', async () => {
    expect((await runSearch('   ')).state).toBe('idle');
    expect(queries()).toHaveLength(0);
  });

  it('fehlerhafte Abfrage wird nicht an den Kern gegeben', async () => {
    const r = await runSearch('"Deutsche Bahn');
    expect(r.state).toBe('invalid');
    expect(r.state === 'invalid' && r.problems[0].code).toBe('unclosed_quote');
    expect((await runSearch({ text: 'bahn', bbox: [10, 60, 11, 50] })).state).toBe('invalid');
    expect((await runSearch({ text: 'bahn', from: 10, to: 5 })).state).toBe('invalid');
    expect(queries()).toHaveLength(0);
  });

  it('Datenbankfehler, nicht erreichbarer Kern und keine Treffer sind verschiedene Zustände', async () => {
    core({ 'search.query': () => { throw new CoreError({ code: 'db', message: 'fts5: syntax error' }); } });
    const failed = await runSearch('bahn');
    expect(failed).toMatchObject({ state: 'error', error: { kind: 'database', code: 'db' } });
    core({ 'search.query': () => { throw new CoreError({ code: 'network', message: 'Dev-Core nicht erreichbar' }); } });
    expect(await runSearch('bahn')).toMatchObject({ state: 'error', error: { kind: 'unreachable' } });
    core({ 'search.query': () => result([]) });
    const none = await runSearch('bahn');
    expect(none).toMatchObject({ state: 'empty', total: 0, fuzzyTotal: 0, exact: [], suggestions: [] });
  });

  it('zählt Vorschläge und KI-Treffer getrennt von exakten Treffern aus Originaltext', async () => {
    const hits = [
      hit({ refId: 'a', title: 'Deutsche Bahn AG', snippet: 'Die \u0001Bahn\u0002 fährt' }),
      hit({ refId: 'b', kind: 'document', title: 'Gutachten', matchedIn: 'ai', snippet: 'KI: \u0001Bahn\u0002 erwähnt', atKind: 'created' }),
      hit({ refId: 'c', title: 'Bahr GmbH', fuzzy: true }),
      hit({ refId: 'd', title: 'Baan NV', fuzzy: true }),
    ];
    core({ 'search.query': (q) => (q.includeAi === false ? result([hits[0]]) : result(hits, { facets: { kind: { entity: 1, document: 1 }, source: {}, type: {} } })) });
    const r = await runSearch('bahn') as SearchPage;
    expect(r.state).toBe('ok');
    expect(r.total).toBe(2);
    expect(r.fuzzyTotal).toBe(2);
    expect(r.aiTotal).toBe(1);
    expect(r.textTotal).toBe(1);
    expect(r.exact.map((h) => h.refId)).toEqual(['a', 'b']);
    expect(r.suggestions.map((h) => h.refId)).toEqual(['c', 'd']);
    expect(r.exact[1]).toMatchObject({ isAi: true, origin: 'exact', dateLabel: { de: 'Importiert am' } });
    expect(r.exact[0]).toMatchObject({ isAi: false, dateLabel: { de: 'Geändert am' }, typeLabel: { de: 'Unternehmen' } });
    expect(r.suggestions[0]).toMatchObject({ origin: 'suggestion', titleParts: [{ text: 'Bahr GmbH', match: false }] });
    expect(r.exact[0].titleParts.filter((p) => p.match).map((p) => p.text)).toEqual(['Bahn']);
    // Facetten beschreiben die exakten Treffer, keine Vorschläge
    expect(Object.values(r.facets.kind).reduce((a, b) => a + b, 0)).toBe(r.total);
  });

  it('nur Vorschläge: Zustand bleibt „keine Treffer“, die Vorschläge stehen getrennt', async () => {
    core({ 'search.query': () => result([hit({ refId: 'c', title: 'Hamburg', fuzzy: true })]) });
    const r = await runSearch('Hamburk') as SearchPage;
    expect(r).toMatchObject({ state: 'empty', total: 0, fuzzyTotal: 1 });
    expect(r.suggestions).toHaveLength(1);
    expect(r.exact).toHaveLength(0);
  });

  it('gibt Zeitzone, Seite, Filter und Zeitraum an den Kern; Text und Datumsauswahl engen sich ein', async () => {
    core({ 'search.query': () => result([]) });
    await runSearch({
      text: 'source:Bundestag after:2025-01-01', kinds: ['article'], types: ['organization', 'company'], country: ' de ', from: Date.UTC(2025, 2, 1), to: Date.UTC(2025, 5, 1),
      bbox: [5.8, 47.2, 15.1, 55.1], page: 2, pageSize: 20, fuzzy: false, includeAi: false,
    }, { calendar: BERLIN });
    expect(queries()).toHaveLength(1);
    expect(queries()[0]).toEqual({
      text: 'source:Bundestag', limit: 20, offset: 40, fuzzy: false, includeAi: false, tzOffsetMin: 60, kinds: ['article'], type: 'organization|company', country: 'de',
      after: Date.UTC(2025, 2, 1), before: Date.UTC(2025, 5, 1), bbox: [5.8, 47.2, 15.1, 55.1],
    });
  });

  it('Filter ohne Suchwort sind eine Abfrage; die unscharfe Suche folgt der Einstellung', async () => {
    core({ 'search.query': () => result([hit({})]) });
    expect((await runSearch({ text: '', kinds: ['entity'] })).state).toBe('ok');
    expect(queries()[0]).toMatchObject({ text: '', kinds: ['entity'], fuzzy: true });
    useSettings.setState({ values: { ...DEFAULTS, 'search.fuzzy': false }, loaded: true });
    await runSearch('type:event location:Flensburg');
    expect(queries().at(-1)).toMatchObject({ text: 'type:event location:Flensburg', fuzzy: false });
  });

  it('übernimmt Hinweise des Kerns als Warnung', async () => {
    core({ 'search.query': () => result([], { parsed: '"bahn" OR "bus" country:DE (field filters apply to the whole query)' }) });
    const r = await runSearch('bahn OR (bus country:DE)') as SearchPage;
    expect(r.warnings.map((w) => w.code)).toEqual(['filter_scope']);
  });

  it('schreibt die Suchhistorie nur für Seite 0, fasst Wiederholungen zusammen und scheitert nicht an ihr', async () => {
    const saves: Row[] = [];
    let last: Row[] = [];
    core({
      'search.query': () => result([hit({})]),
      'repo.list': ({ table }) => (table === 'search_history' ? last : []),
      'repo.upsert': ({ table, row }) => { if (table === 'search_history') saves.push(row); return { id: 7, ...row }; },
    });
    await runSearch('bahn');
    await vi.waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toMatchObject({ query: 'bahn', hits: 1 });
    last = [{ id: 7, query: 'bahn', hits: 1, at: 1 }];
    await runSearch('bahn');
    await vi.waitFor(() => expect(saves).toHaveLength(2));
    expect(saves[1]).toMatchObject({ id: 7, hits: 1 });
    await runSearch({ text: 'bahn', page: 1 });
    await runSearch({ text: 'bahn', record: false });
    await new Promise((r) => setTimeout(r, 5));
    expect(saves).toHaveLength(2);
    core({ 'search.query': () => result([hit({})]), 'repo.list': () => { throw new CoreError({ code: 'db', message: 'x' }); } });
    expect((await runSearch('bus')).state).toBe('ok');
  });

  it('bboxAround bildet ein Rechteck um den Punkt und bleibt im Wertebereich', () => {
    const [w, s, e, n] = bboxAround(54.78, 9.43, 10);
    expect(n - s).toBeCloseTo(0.18, 2);
    expect(e - w).toBeCloseTo(0.31, 2);
    expect(bboxAround(89.99, 0, 500)).toEqual([-180, expect.any(Number), 180, 90]);
  });
});

describe('suggest', () => {
  it('ergänzt Feldnamen, Feldwerte und vorhandene Einträge', async () => {
    core({ 'search.suggest': ({ prefix }) => (prefix === 'Deut' ? [{ kind: 'entity', refId: 'e1', title: 'Deutsche Bahn AG' }] : []) });
    expect((await suggest('ty')).items[0]).toMatchObject({ type: 'field', text: 'type:' });
    const values = (await suggest('bahn type:org')).items;
    expect(values[0]).toMatchObject({ type: 'value', text: 'bahn type:organization ', detail: { de: 'Organisation' } });
    expect((await suggest('source:us')).items[0]).toMatchObject({ type: 'value', label: 'source:usgs' });
    const objects = (await suggest('Infrastruktur Deut')).items.filter((i) => i.type === 'object');
    expect(objects).toEqual([expect.objectContaining({ text: 'Infrastruktur "Deutsche Bahn AG" ', refId: 'e1', kind: 'entity' })]);
  });

  it('nennt frühere und gespeicherte Abfragen und meldet einen Fehler des Kerns, statt ihn zu verschlucken', async () => {
    core({
      'search.suggest': () => { throw new CoreError({ code: 'db', message: 'kaputt' }); },
      'repo.list': ({ table }) => (table === 'saved_searches' ? [{ id: 's1', name: 'Bahnprojekte', query: 'bahn type:project', created_at: 1 }]
        : table === 'search_history' ? [{ id: 2, query: 'bahn streik', hits: 4, at: 2 }, { id: 1, query: 'bahn', hits: 9, at: 1 }] : []),
    });
    const r = await suggest('bahn');
    expect(r.error).toMatchObject({ kind: 'database' });
    expect(r.items.map((i) => [i.type, i.text])).toEqual([['saved', 'bahn type:project'], ['history', 'bahn streik']]);
  });
  it('viele Einträge mit passendem Titelanfang verdrängen frühere und gespeicherte Abfragen nicht', async () => {
    core({
      'search.suggest': () => Array.from({ length: 8 }, (_, i) => ({ kind: 'article', refId: `n${i}`, title: `Bahn Meldung ${i}` })),
      'repo.list': ({ table }) => (table === 'saved_searches' ? [{ id: 's1', name: 'Bahnprojekte', query: 'bahn type:project', created_at: 1 }]
        : table === 'search_history' ? [{ id: 2, query: 'bahn streik', hits: 4, at: 2 }] : []),
    });
    const r = await suggest('bahn');
    expect(r.items).toHaveLength(8);
    expect(r.items.map((i) => i.type)).toEqual(['object', 'object', 'object', 'object', 'object', 'object', 'saved', 'history']);
    // ohne frühere Abfragen gehören alle Plätze den Einträgen
    expect((await suggest('bahn', { withHistory: false })).items.filter((i) => i.type === 'object')).toHaveLength(8);
  });
});

describe('gespeicherte Abfragen und Historie', () => {
  it('speichert Text und Filter, liest Unbekanntes tolerant und führt die Abfrage wieder aus', async () => {
    const rows = new Map<string, Row>();
    core({
      'repo.upsert': ({ row }) => { const full = { id: row.id ?? 's1', created_at: 5, ...rows.get(row.id ?? 's1'), ...row }; rows.set(full.id, full); return full; },
      'repo.get': ({ id }) => rows.get(id) ?? null,
      'repo.list': ({ table }) => (table === 'saved_searches' ? [...rows.values()] : []),
      'search.query': () => result([hit({})]),
    });
    const s = await saved.save(' Bahn ', { text: 'bahn', kinds: ['article'], from: 100, page: 3, record: false });
    expect(s).toMatchObject({ id: 's1', name: 'Bahn', request: { text: 'bahn', kinds: ['article'], from: 100 } });
    expect(rows.get('s1')!.filters_json).toEqual({ kinds: ['article'], from: 100 });
    rows.set('s2', { id: 's2', name: 'alt', query: 'bus', filters_json: { kinds: ['unsinn', 'entity'], bbox: [1, 2], fuzzy: 'ja' }, created_at: 1 });
    expect((await saved.list()).find((x) => x.id === 's2')!.request).toEqual({ text: 'bus', kinds: ['entity'] });
    expect((await saved.run('s1'))!.state).toBe('ok');
    expect(queries().at(-1)).toMatchObject({ text: 'bahn', kinds: ['article'], after: 100, offset: 0 });
    expect(await saved.run('fehlt')).toBeNull();
    await expect(saved.save('', { text: 'x' })).rejects.toThrow();
    await expect(saved.save('leer', { text: '  ' })).rejects.toThrow();
  });

  it('Historie: jede Abfrage einmal, löschen meldet die Änderung', async () => {
    const deleted: unknown[] = [];
    core({
      'repo.list': () => [{ id: 3, query: 'bahn', hits: 2, at: 30 }, { id: 2, query: 'bus', hits: 0, at: 20 }, { id: 1, query: 'bahn', hits: 1, at: 10 }],
      'repo.delete_where': (a) => { deleted.push(a.where); return { deleted: 3 }; },
    });
    expect((await history.list()).map((h) => h.id)).toEqual([3, 2, 1]);
    expect((await history.list({ distinct: true })).map((h) => h.query)).toEqual(['bahn', 'bus']);
    const seen = vi.fn();
    const off = bus.on('data:changed', seen);
    expect(await history.clear()).toBe(3);
    await history.remove(2);
    off();
    expect(deleted).toEqual([[['id', '>', 0]], [['id', '=', 2]]]);
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

describe('Ergebnis als Karte, Graph, Zeitleiste, Tabelle', () => {
  const hits = [
    hit({ kind: 'event', refId: 'usgs:1', title: 'Erdbeben', lat: 54.8, lon: 9.4, at: 2000, atKind: 'event', source: 'usgs' }),
    hit({ kind: 'article', refId: 'n1', title: 'Hochwasser in Flensburg', lat: 54.78, lon: 9.43, at: 1000, atKind: 'published', source: 'NDR' }),
    hit({ kind: 'event', refId: 'x:2', title: 'ohne Zeit', at: 500, atKind: 'seen' }),
    hit({ kind: 'entity', refId: 'e1', title: 'Stadt Flensburg', lat: 54.79, lon: 9.44 }),
    hit({ kind: 'entity', refId: 'e1', title: 'Stadt Flensburg' }),
    hit({ kind: 'document', refId: 'd1', title: 'Gutachten', matchedIn: 'ai', atKind: 'created', snippet: 'a \u0001b\u0002' }),
    hit({ kind: 'entity', refId: 'e2', title: 'Flensborg', fuzzy: true }),
  ];

  it('Karte: nur Treffer mit Ort, Ereignisse behalten ihre Kennung, Änderungszeit ist keine Ereigniszeit', () => {
    const { items, withoutPlace } = toGeoItems(hits, 9999);
    expect(items.map((i) => i.id)).toEqual(['usgs:1', 'search:article:n1', 'search:entity:e1']);
    expect(withoutPlace).toBe(4);
    expect(items[0]).toMatchObject({ eventTime: 2000, sourceId: 'usgs', fetchedAt: 9999 });
    expect(items[1]).toMatchObject({ publishedAt: 1000, eventTime: undefined, sourceName: 'NDR' });
    expect(items[2].eventTime).toBeUndefined();
    expect(items[2].publishedAt).toBeUndefined();
  });

  it('Graph: Objekte ohne Doppelte, der Auftrag geht über den Bus', () => {
    expect(toGraphInput(hits)).toEqual({ entityIds: ['e1', 'e2'], other: 4 });
    const seen = vi.fn();
    const off = bus.on('graph:open', seen);
    expect(openAsGraph(hits, 'Flensburg')).toBe(true);
    expect(openAsGraph([hits[0]])).toBe(false);
    off();
    expect(seen).toHaveBeenCalledWith({ entityIds: ['e1', 'e2'], expand: false, title: 'Flensburg' });
  });

  it('Zeitleiste: Ereignis- und Veröffentlichungszeit auf der Achse, Abrufzeit und Bearbeitungszeit nicht', () => {
    const t = toTimelineInput(hits);
    expect(t.entries.map((e) => [e.id, e.basis, e.at])).toEqual([['article:n1', 'published', 1000], ['event:usgs:1', 'event', 2000]]);
    expect(t.undated.map((e) => [e.id, e.at, e.fetchedAt])).toEqual([['event:x:2', null, 500]]);
    expect(t.other).toBe(4);
    expect(t.range).toEqual({ from: 1000, to: 2001 });
    expect(toTimelineInput([]).range).toBeNull();
  });

  it('Tabelle und CSV nennen die Fundart je Zeile', () => {
    const { rows, columns } = toTable(hits);
    expect(columns.map((c) => c.id)).toContain('match');
    expect(rows.map((r) => r.match)).toEqual(['Originaltext', 'Originaltext', 'Originaltext', 'Originaltext', 'Originaltext', 'KI-Text', 'Vorschlag (unscharf)']);
    expect(rows[5].snippet).toBe('a b');
    const csv = tableCsv(hits).split('\r\n');
    expect(csv[0].split(';').slice(0, 3)).toEqual(['Titel', 'Art', 'Typ']);
    expect(csv).toHaveLength(hits.length + 1);
  });
});
