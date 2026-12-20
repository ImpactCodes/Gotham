/** Fälle: Anlegen, Ändern, Archiv, Duplikat, Fallakte, mehrere geöffnete Fälle, `addToCase`, Export und Wiederherstellen. Kern nachgebildet. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import { addToCase } from '@/core/actions';
import type { Row } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { useSelection, useToasts } from '@/core/store';
import { resetCore, rpcMock, sourceDef, type RpcHandlers } from '@/core/testing';
import { fakeDb, type FakeDb } from '@/modules/objects/logic/test-db';
import {
  activateCase, addItem, addNote, archive, backupCase, CASE_NO, caseJson, caseMarkdown, CaseInputError, closeCase, collectSources, createCase, deleteCase, duplicate,
  exportCase, listCases, loadCase, MAX_OPEN_CASES, openCase, parseCaseNo, restoreCase, restoreOpenCases, unarchive, updateCase, useOpenCases, watchCase,
} from './index';

const NOW = 1_800_000_000_000;
let db: FakeDb;
const core = (seed: Record<string, Row[]> = {}, extra: RpcHandlers = {}) => {
  db = fakeDb(seed);
  let seq = db.rows('cases').length;
  rpc.mockImplementation(rpcMock({
    ...db.handlers,
    'cases.create': (a) => (db.handlers['repo.upsert'] as (x: unknown) => Row)({
      table: 'cases', row: { case_no: `GTH-2026-${String(++seq).padStart(4, '0')}`, title: a.title, description: a.description ?? null, question: a.question ?? null, priority: a.priority ?? 'normal', tags_json: a.tags ?? [], status: 'open', archived_at: null },
    }),
    ...extra,
  }));
  return db;
};
const kase = (id: string, p: Row = {}): Row => ({
  id, case_no: `GTH-2026-000${id.slice(-1)}`, title: `Fall ${id}`, description: null, question: null, status: 'open', priority: 'normal', tags_json: [],
  period_from: null, period_to: null, created_at: NOW - 1000, updated_at: NOW - 100, archived_at: null, ...p,
});

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  resetCore([sourceDef('usgs', { name: 'USGS', license: 'Public Domain', homepage: 'https://earthquake.usgs.gov' }), sourceDef('gleif', { name: 'GLEIF', license: 'CC0 1.0' })]);
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useOpenCases.setState({ open: [], activeId: null });
  useSelection.setState({ items: [], activeCaseId: null });
  useToasts.setState({ list: [] });
});

describe('Anlegen und Ändern', () => {
  it('prüft die Eingabe und übergibt bereinigte Werte; die Fallnummer folgt dem Schema', async () => {
    core();
    await expect(createCase({ title: '  ' })).rejects.toBeInstanceOf(CaseInputError);
    await expect(createCase({ title: 'x', priority: 'dringend' as never })).rejects.toMatchObject({ field: 'priority' });
    await expect(createCase({ title: 'x', periodFrom: 5, periodTo: 1 })).rejects.toMatchObject({ field: 'periodTo' });
    expect(rpc.mock.calls.some(([c]) => c === 'cases.create')).toBe(false);
    const c = await createCase({ title: ' Hafenausbau ', question: ' Wer zahlt? ', priority: 'high', tags: ['Hafen', 'hafen', ' Kiel  Ost ', ''], periodFrom: 10, periodTo: 20 });
    expect(rpc.mock.calls.find(([cmd]) => cmd === 'cases.create')![1]).toEqual({ title: 'Hafenausbau', priority: 'high', tags: ['Hafen', 'Kiel Ost'], description: undefined, question: 'Wer zahlt?' });
    expect(c).toMatchObject({ title: 'Hafenausbau', priority: 'high', period_from: 10, period_to: 20, status: 'open' });
    expect(CASE_NO.test(c.case_no)).toBe(true);
    expect(parseCaseNo('GTH-2026-0042')).toEqual({ year: 2026, seq: 42 });
    expect(parseCaseNo('GTH-26-42')).toBeNull();
  });

  it('archiviert mit Zeitpunkt und holt mit dem früheren Status zurück (laut Protokoll)', async () => {
    const d = core({ cases: [kase('k1', { status: 'review' })] });
    const archived = await archive('k1');
    expect(archived).toMatchObject({ status: 'archived' });
    expect(archived.archived_at).toBeGreaterThan(0);
    d.rows('audit_logs').push({ id: 1, table_name: 'cases', row_id: 'k1', action: 'update', before_json: { status: 'review' }, after_json: { status: 'archived' } });
    expect(await unarchive('k1')).toMatchObject({ status: 'review', archived_at: null });
    d.tables.audit_logs = [];
    await archive('k1');
    expect(await unarchive('k1')).toMatchObject({ status: 'open' });
    await expect(updateCase('k1', { status: 'erledigt' as never })).rejects.toMatchObject({ field: 'status' });
    await expect(updateCase('k1', {})).rejects.toMatchObject({ field: 'patch' });
  });

  it('listet nach Status, Priorität, Tags und Text; Archiviertes nur auf Wunsch', async () => {
    core({ cases: [
      kase('k1', { title: 'Hafen Kiel', tags_json: ['Hafen', 'Kiel'], priority: 'high', updated_at: 3 }),
      kase('k2', { title: 'Windpark', question: 'Wer baut im Hafen?', tags_json: ['Energie'], priority: 'critical', updated_at: 2 }),
      kase('k3', { title: 'Alt', status: 'archived', archived_at: 1, tags_json: ['Hafen'], updated_at: 9 }),
      kase('k4', { title: 'Brücke', status: 'closed', priority: 'low', updated_at: 1 }),
    ] });
    expect((await listCases()).map((c) => c.id)).toEqual(['k1', 'k2', 'k4']);
    expect((await listCases({ archived: 'include' })).map((c) => c.id)).toEqual(['k3', 'k1', 'k2', 'k4']);
    expect((await listCases({ archived: 'only' })).map((c) => c.id)).toEqual(['k3']);
    expect((await listCases({ text: 'hafen' })).map((c) => c.id)).toEqual(['k1', 'k2']);
    expect((await listCases({ tags: ['hafen', 'KIEL'] })).map((c) => c.id)).toEqual(['k1']);
    expect((await listCases({ status: ['closed'] })).map((c) => c.id)).toEqual(['k4']);
    expect((await listCases({ sort: 'priority' })).map((c) => c.id)).toEqual(['k2', 'k1', 'k4']);
    expect((await listCases({ sort: 'caseNo' }))[0]).toMatchObject({ caseNo: 'GTH-2026-0001', statusLabel: { de: 'Offen' }, priorityLabel: { de: 'Hoch' }, caseNoValid: true });
    core({}, { 'repo.list': () => { throw new CoreError({ code: 'db', message: 'x' }); } });
    await expect(listCases()).rejects.toMatchObject({ code: 'db' });
  });
});

describe('Fallobjekte und addToCase', () => {
  it('legt jeden Verweis je Fall nur einmal ab und meldet die Änderung', async () => {
    core({ cases: [kase('k1')] });
    const seen = vi.fn();
    const off = watchCase('k1', seen);
    expect(await addItem('k1', { kind: 'entity', refId: 'e1', label: ' Siemens AG ' })).toMatchObject({ status: 'added', item: { case_id: 'k1', kind: 'entity', ref_id: 'e1', label: 'Siemens AG' } });
    expect(await addItem('k1', { kind: 'entity', refId: 'e1', label: 'Siemens AG' })).toEqual({ status: 'exists' });
    await expect(addItem('k1', { kind: 'unsinn' as never, label: 'x' })).rejects.toMatchObject({ field: 'kind' });
    await expect(addItem('k1', { kind: 'url', refId: 'javascript:alert(1)', label: 'x' })).rejects.toMatchObject({ field: 'refId' });
    await new Promise((r) => setTimeout(r, 80));
    off();
    // mehrere Änderungen eines Schritts lösen ein Nachladen aus
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('addToCase aus den gemeinsamen Aktionen legt im aktiven Fall ab; ohne aktiven Fall geschieht nichts', async () => {
    const d = core({ cases: [kase('k1'), kase('k2')] });
    expect(await addToCase({ kind: 'article', id: 'n1', label: 'Meldung' })).toBe(false);
    expect(d.rows('case_items')).toEqual([]);
    openCase('k1');
    openCase('k2');
    expect(useSelection.getState().activeCaseId).toBe('k2');
    const seen = vi.fn();
    const off = watchCase('k2', seen);
    expect(await addToCase({ kind: 'geoitem', id: 'usgs:1', label: 'Erdbeben', data: { lat: 1 } })).toBe(true);
    expect(d.rows('case_items')).toEqual([expect.objectContaining({ case_id: 'k2', kind: 'event', ref_id: 'usgs:1', label: 'Erdbeben', payload_json: { lat: 1 } })]);
    activateCase('k1');
    expect(await addToCase({ kind: 'article', id: 'n1', label: 'Meldung' })).toBe(true);
    expect(d.rows('case_items')[1]).toMatchObject({ case_id: 'k1', kind: 'article' });
    await new Promise((r) => setTimeout(r, 80));
    off();
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe('mehrere geöffnete Fälle', () => {
  it('hält die Reihenfolge, aktiviert beim Schließen den Nachbarn und begrenzt die Zahl', () => {
    core();
    ['a', 'b', 'c'].forEach(openCase);
    expect(useOpenCases.getState()).toMatchObject({ open: ['a', 'b', 'c'], activeId: 'c' });
    openCase('a');
    expect(useOpenCases.getState()).toMatchObject({ open: ['a', 'b', 'c'], activeId: 'a' });
    closeCase('a');
    expect(useOpenCases.getState()).toMatchObject({ open: ['b', 'c'], activeId: 'b' });
    closeCase('c');
    expect(useOpenCases.getState()).toMatchObject({ open: ['b'], activeId: 'b' });
    closeCase('b');
    expect(useOpenCases.getState()).toMatchObject({ open: [], activeId: null });
    expect(useSelection.getState().activeCaseId).toBeNull();
    for (let i = 0; i < MAX_OPEN_CASES + 3; i++) openCase(`k${i}`);
    expect(useOpenCases.getState().open).toHaveLength(MAX_OPEN_CASES);
    expect(useOpenCases.getState().open[0]).toBe('k3');
    activateCase(null);
    expect(useSelection.getState().activeCaseId).toBeNull();
  });

  it('stellt nach dem Start die geöffneten Fälle wieder her und lässt gelöschte weg', async () => {
    core({ cases: [kase('k1'), kase('k3', { status: 'archived' })] });
    useSettings.setState({ values: { ...DEFAULTS, 'cases.open': { open: ['k1', 'k2', 'k3'], activeId: 'k2' } } as never, loaded: true });
    expect(await restoreOpenCases()).toEqual({ open: ['k1', 'k3'], activeId: 'k3' });
    expect(useSelection.getState().activeCaseId).toBe('k3');
    openCase('k1');
    expect((useSettings.getState().values as Record<string, unknown>)['cases.open']).toEqual({ open: ['k1', 'k3'], activeId: 'k1' });
    useSettings.setState({ values: { ...DEFAULTS, 'cases.open': 'kaputt' } as never, loaded: true });
    expect(await restoreOpenCases()).toEqual({ open: [], activeId: null });
  });
});

describe('loadCase', () => {
  const seed = (): Record<string, Row[]> => ({
    cases: [kase('k1', { title: 'Hafenausbau', question: 'Wer zahlt?', tags_json: ['Hafen'], priority: 'high' })],
    case_items: [
      { id: 'i1', case_id: 'k1', kind: 'entity', ref_id: 'e1', label: 'Siemens', added_at: 9 },
      { id: 'i2', case_id: 'k1', kind: 'entity', ref_id: 'e2', label: 'Siemens', added_at: 8 },
      { id: 'i3', case_id: 'k1', kind: 'article', ref_id: 'n1', label: 'Meldung NDR', added_at: 7 },
      { id: 'i4', case_id: 'k1', kind: 'article', ref_id: 'n2', label: 'Meldung shz', added_at: 6 },
      { id: 'i5', case_id: 'k1', kind: 'article', ref_id: 'n3', label: 'Zweite Meldung NDR', added_at: 5 },
      { id: 'i6', case_id: 'k1', kind: 'event', ref_id: 'usgs:1', label: 'Erdbeben', payload_json: { lat: 1 }, added_at: 4 },
      { id: 'i7', case_id: 'k1', kind: 'event', ref_id: 'weg:9', label: 'nur abgelegt', payload_json: { title: 'x' }, added_at: 3 },
      { id: 'i8', case_id: 'k1', kind: 'document', ref_id: 'gelöscht', label: 'Gutachten', added_at: 2 },
      { id: 'i9', case_id: 'k1', kind: 'map_view', ref_id: null, label: 'Kieler Förde', payload_json: { zoom: 11 }, added_at: 1 },
      { id: 'i10', case_id: 'k1', kind: 'url', ref_id: 'https://www.kiel.de/hafen', label: 'Stadt Kiel', added_at: 1 },
      { id: 'i11', case_id: 'k1', kind: 'search', ref_id: null, label: 'hafen kiel', payload_json: { text: 'hafen kiel' }, added_at: 1 },
      { id: 'x', case_id: 'k2', kind: 'entity', ref_id: 'e1', label: 'fremd', added_at: 1 },
    ],
    entities: [
      { id: 'e1', type: 'company', name: 'Siemens', country: 'DE', external_ids_json: { lei: 'L1' }, created_at: 1 },
      { id: 'e2', type: 'organization', name: 'Siemens', country: 'CH', external_ids_json: {}, created_at: 1 },
    ],
    news_articles: [
      { id: 'n1', title: 'A', publisher: 'NDR', published_at: 10, fetched_at: 11, cluster_id: 'cl1' },
      { id: 'n2', title: 'A', publisher: 'shz', published_at: 10, fetched_at: 12, cluster_id: 'cl1' },
      { id: 'n3', title: 'B', publisher: 'NDR', published_at: 20, fetched_at: 21, cluster_id: 'cl1' },
    ],
    events: [{ id: 'usgs:1', title: 'Erdbeben', source_id: 'usgs', event_time: 5, fetched_at: 6 }],
    notes: [
      { id: 'no1', case_id: 'k1', kind: 'note', body: 'Notiz', updated_at: 4 }, { id: 'no2', case_id: 'k1', kind: 'hypothesis', body: 'These', status: 'open', updated_at: 3 },
      { id: 'no3', case_id: 'k1', kind: 'question', body: 'Frage', updated_at: 2 }, { id: 'no4', case_id: 'k1', kind: 'assessment', body: 'Einschätzung', updated_at: 1 },
    ],
    claims: [{ id: 'c1', case_id: 'k1', subject_id: 'e1', predicate: 'baut', value: 'Terminal', status: 'supported', origin: 'manual', updated_at: 1 }],
    evidence: [{ id: 'v1', claim_id: 'c1', source_record_id: 'gleif:L1@v1' }, { id: 'v2', claim_id: 'c1', article_id: 'n1' }],
    source_records: [{ id: 'gleif:L1@v1', source_id: 'gleif', native_id: 'L1@v1', published_at: 30, fetched_at: 31, origin_key: 'gleif:L1' }],
    graph_layouts: [{ id: 'g1', case_id: 'k1', name: 'Netz', updated_at: 1 }],
    map_layouts: [],
    reports: [{ id: 'r1', case_id: 'k1', title: 'Zwischenbericht', updated_at: 1 }],
    ai_conversations: [{ id: 'a1', case_id: 'k1', title: 'Analyse', mode: 'chat', updated_at: 1 }],
    locations: [{ id: 'l1', case_id: 'k1', name: 'Ostuferhafen', lat: 54.3, lon: 10.2, updated_at: 1 }],
    audit_logs: [
      { id: 1, at: 100, actor: 'user', action: 'insert', table_name: 'cases', row_id: 'k1', case_id: 'k1', label: 'create cases: Hafenausbau', undone: 0 },
      { id: 2, at: 200, actor: 'ai', action: 'insert', table_name: 'notes', row_id: 'no2', case_id: 'k1', label: 'create notes: These', undone: 1 },
      { id: 3, at: 300, actor: 'user', action: 'update', table_name: 'cases', row_id: 'k2', case_id: 'k2', label: 'fremd', undone: 0 },
    ],
  });

  it('liefert alle Teile der Fallakte', async () => {
    core(seed());
    const f = (await loadCase('k1'))!;
    expect(f.summary).toMatchObject({ caseNo: 'GTH-2026-0001', title: 'Hafenausbau', question: 'Wer zahlt?', priority: 'high', tags: ['Hafen'] });
    expect(f.items).toHaveLength(11);
    // gleichnamige Objekte im Fall bleiben unterscheidbar
    expect(f.objects.map((o) => o.ref.distinction.join(' · '))).toEqual(['Unternehmen · DE · LEI L1', 'Organisation · CH']);
    expect(f.articles).toHaveLength(3);
    expect(f.events.map((e) => [e.refId, e.missing])).toEqual([['usgs:1', false], ['weg:9', false]]);
    expect(f.documents.map((d) => [d.label, d.missing])).toEqual([['Gutachten', true]]);
    expect(f.mapViews).toMatchObject({ items: [{ label: 'Kieler Förde', payload: { zoom: 11 } }], layouts: [] });
    expect(f.graphViews.layouts.map((g) => g.id)).toEqual(['g1']);
    expect(f.searches.map((s) => s.label)).toEqual(['hafen kiel']);
    expect([f.notes, f.hypotheses, f.questions, f.assessments].map((l) => l.map((n) => n.id))).toEqual([['no1'], ['no2'], ['no3'], ['no4']]);
    expect(f.claims[0]).toMatchObject({ predicate: 'baut', subject: { id: 'e1' }, independent: 2 });
    expect(f.reports.map((r) => r.id)).toEqual(['r1']);
    expect(f.conversations.map((c) => c.id)).toEqual(['a1']);
    expect(f.locations.map((l) => l.id)).toEqual(['l1']);
    expect(f.activity.map((a) => [a.id, a.actor, a.undone])).toEqual([[2, 'ai', true], [1, 'user', false]]);
    expect(f.counts).toMatchObject({ items: 11, objects: 2, articles: 3, events: 2, mapViews: 1, graphViews: 1, notes: 4, hypotheses: 1, claims: 1, conversations: 1, reports: 1, missing: 1 });
    expect(f.partial).toEqual([]);
    expect(await loadCase('fehlt')).toBeNull();
  });

  it('zählt Quellen nach Herkunft: dieselbe Agenturmeldung in zwei Blättern ist keine zweite Bestätigung', async () => {
    core(seed());
    const f = (await loadCase('k1'))!;
    const src = Object.fromEntries(f.sources.map((s) => [`${s.kind}:${s.name}`, s]));
    expect(src['publisher:NDR']).toMatchObject({ count: 2, independent: 1, publishedAt: 20, fetchedAt: 21 });
    expect(src['publisher:shz']).toMatchObject({ count: 1, independent: 1 });
    expect(src['register:USGS']).toMatchObject({ count: 1, license: 'Public Domain', url: 'https://earthquake.usgs.gov' });
    expect(src['register:GLEIF']).toMatchObject({ count: 1, license: 'CC0 1.0' });
    expect(src['url:www.kiel.de']).toMatchObject({ count: 1, url: 'https://www.kiel.de/hafen' });
    expect(collectSources({ articles: [], events: [], documents: [{ id: 'd1', title: 'Gutachten', sha256: 'abc' }, { id: 'd2', title: 'Gutachten Kopie', sha256: 'abc' }], urls: [], records: [] }))
      .toHaveLength(2);
  });

  it('ein ausgefallener Teil steht in `partial`', async () => {
    const d = core(seed());
    rpc.mockImplementation(rpcMock({ ...d.handlers, 'repo.list': (q) => { if (q.table === 'reports') throw new CoreError({ code: 'db', message: 'reports kaputt' }); return (d.handlers['repo.list'] as (x: typeof q) => Row[])(q); } }));
    const f = (await loadCase('k1'))!;
    expect(f.partial).toEqual([{ section: 'reports', message: 'reports kaputt' }]);
    expect(f.items).toHaveLength(11);
  });

  it('Markdown und JSON der Akte: Texte aus Quellen bleiben Text', async () => {
    const s = seed();
    s.cases[0].title = 'Hafen <script>alert(1)</script> [x](javascript:1)';
    core(s);
    const f = (await loadCase('k1'))!;
    const text = caseMarkdown(f);
    expect(text.split('\n')[0]).toBe('# GTH-2026-0001 · Hafen \\<script\\>alert(1)\\</script\\> \\[x\\](javascript:1)');
    expect(text).toContain('## Quellen');
    expect(text).toContain('- NDR: 2 Einträge, 1 unabhängig');
    expect(text).toContain('- Dokument: Gutachten (Eintrag fehlt)');
    const json = JSON.parse(caseJson(f));
    expect(json).toMatchObject({ format: 'gotham-case-overview', case: { caseNo: 'GTH-2026-0001' } });
    expect(json.claims[0]).toMatchObject({ subject: 'Siemens', predicate: 'baut', independentSources: 2 });
    expect(json.items).toHaveLength(11);
  });
});

describe('Duplizieren, Löschen, Sichern, Wiederherstellen', () => {
  it('ergänzt die Kopie des Kerns um Aussagen mit Fundstellen, Ansichten und Orte; Unterhaltungen und Berichte bleiben beim Original', async () => {
    const d = core({
      cases: [kase('k1')],
      claims: [{ id: 'c1', case_id: 'k1', predicate: 'baut', created_at: 1, updated_at: 1 }],
      evidence: [{ id: 'v1', claim_id: 'c1', url: 'https://example.org', created_at: 1 }],
      graph_layouts: [{ id: 'g1', case_id: 'k1', name: 'Netz', data_json: { n: 1 }, created_at: 1, updated_at: 1 }],
      map_layouts: [{ id: 'm1', case_id: 'k1', name: 'Karte', data_json: {}, created_at: 1, updated_at: 1 }],
      locations: [{ id: 'l1', case_id: 'k1', name: 'Hafen', lat: 1, lon: 2, created_at: 1, updated_at: 1 }],
      reports: [{ id: 'r1', case_id: 'k1', title: 'Bericht' }], ai_conversations: [{ id: 'a1', case_id: 'k1', title: 'Chat' }],
    }, { 'cases.duplicate': () => ({ id: 'k9', case_no: 'GTH-2026-0009', title: 'Fall k1 (Kopie)', status: 'open' }) });
    const r = await duplicate('k1');
    expect(r).toMatchObject({ case: { id: 'k9', case_no: 'GTH-2026-0009' }, copied: { claims: 1, evidence: 1, graphLayouts: 1, mapLayouts: 1, locations: 1 }, notCopied: { conversations: 1, reports: 1 } });
    const copy = d.rows('claims').find((c) => c.case_id === 'k9')!;
    expect(copy.id).not.toBe('c1');
    expect(d.rows('evidence').find((e) => e.claim_id === copy.id)).toMatchObject({ url: 'https://example.org' });
    expect(d.rows('graph_layouts').filter((g) => g.case_id === 'k9')).toEqual([expect.objectContaining({ name: 'Netz', data_json: { n: 1 } })]);
    expect(d.rows('reports').filter((x) => x.case_id === 'k9')).toEqual([]);
    // die Ergänzungen sind ein Schritt für „Rückgängig“
    expect(new Set(d.writes.map((w) => w.group)).size).toBe(1);
  });

  it('löscht den Fall samt Notizen und Ansichten in einer Gruppe; Orte und Unterhaltungen bleiben ohne Bezug', async () => {
    const d = core({
      cases: [kase('k1'), kase('k2')], notes: [{ id: 'n1', case_id: 'k1' }, { id: 'n2', case_id: 'k2' }], graph_layouts: [{ id: 'g1', case_id: 'k1' }],
      locations: [{ id: 'l1', case_id: 'k1', name: 'Hafen' }], ai_conversations: [{ id: 'a1', case_id: 'k1' }],
    });
    await deleteCase('k1');
    expect(d.rows('cases').map((c) => c.id)).toEqual(['k2']);
    expect(d.rows('notes').map((n) => n.id)).toEqual(['n2']);
    expect(d.rows('graph_layouts')).toEqual([]);
    expect(d.rows('locations')[0]).toMatchObject({ id: 'l1', case_id: null });
    expect(d.rows('ai_conversations')[0]).toMatchObject({ case_id: null });
    expect(new Set(d.writes.map((w) => w.group)).size).toBe(1);
  });

  it('exportiert das Archiv des Kerns, speichert es auf Wunsch und stellt es wieder her', async () => {
    const zip = btoa('PK\u0003\u0004 archiv');
    const saved: unknown[] = [];
    core({ cases: [kase('k1')] }, {
      'cases.export': (a) => ({ fileName: `GTH-2026-0001${a.includeDocuments ? '' : '-ohne'}.gcase.zip`, dataBase64: zip }),
      'export.save': (a) => { saved.push(a); return { path: `/home/x/Downloads/${a.fileName}` }; },
      'cases.import': () => ({ id: 'k7', case_no: 'GTH-2026-0007', title: 'Fall k1' }),
    });
    expect(await exportCase('k1', { includeDocuments: false, save: false })).toEqual({ fileName: 'GTH-2026-0001-ohne.gcase.zip', size: 11, includesDocuments: false, path: null, dataBase64: zip });
    expect(saved).toEqual([]);
    expect(await backupCase('k1')).toMatchObject({ includesDocuments: true, path: '/home/x/Downloads/GTH-2026-0001.gcase.zip' });
    expect(saved).toEqual([{ fileName: 'GTH-2026-0001.gcase.zip', dataBase64: zip }]);
    expect(await restoreCase(zip, 'GTH-2026-0001')).toEqual({ status: 'restored', case: { id: 'k7', case_no: 'GTH-2026-0007', title: 'Fall k1' }, renumbered: true });
    expect(await restoreCase(Uint8Array.from(atob(zip), (c) => c.charCodeAt(0)), 'GTH-2026-0007')).toMatchObject({ status: 'restored', renumbered: false });
  });

  it('ein unbrauchbares Archiv ist ein eigener Zustand und legt nichts an', async () => {
    let imports = 0;
    core({}, { 'cases.import': () => { imports++; throw new CoreError({ code: 'invalid', message: 'not a GOTHAM case export' }); } });
    expect(await restoreCase(btoa('<html>kein zip</html>'))).toMatchObject({ status: 'invalid' });
    expect(imports).toBe(0);
    expect(await restoreCase(btoa('PK\u0003\u0004 fremdes zip'))).toEqual({ status: 'invalid', message: 'not a GOTHAM case export' });
    expect(imports).toBe(1);
    core({}, { 'cases.import': () => { throw new CoreError({ code: 'db', message: 'voll' }); } });
    await expect(restoreCase(btoa('PK\u0003\u0004'))).rejects.toMatchObject({ code: 'db' });
  });

  it('Notizen und Hypothesen: geprüfte Art und Stand', async () => {
    const d = core({ cases: [kase('k1')] });
    expect(await addNote('k1', { kind: 'hypothesis', body: ' These ' })).toMatchObject({ case_id: 'k1', kind: 'hypothesis', body: 'These', status: 'open' });
    await expect(addNote('k1', { kind: 'hypothesis', body: 'x', status: 'bewiesen' })).rejects.toMatchObject({ field: 'status' });
    await expect(addNote('k1', { body: '  ' })).rejects.toMatchObject({ field: 'body' });
    expect(d.rows('notes')).toHaveLength(1);
  });
});
