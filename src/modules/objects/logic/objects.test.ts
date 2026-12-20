/** Objektakte, Tabelle, Vergleich, Dubletten, Verschmelzen und Trennen. Kern nachgebildet (`fakeDb`). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { Row } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { resetCore, rpcMock, sourceDef, type RpcHandlers } from '@/core/testing';
import {
  addEvidence, addProperty, addRelationship, cellText, compare, confirmMerge, createObject, distinguish, expectedConflicts, explainReason, externalIds, findDuplicates, loadObject,
  mergeObjects, ObjectInputError, objectWhere, queryObjects, unmergeObjects, updateObject, type MergeOutcome,
} from './index';
import { fakeDb, type FakeDb } from './test-db';

const LEI_A = 'W38RGI023J3WT1HWRP32';
const NOW = 1_800_000_000_000;
let db: FakeDb;
const core = (seed: Record<string, Row[]>, extra: RpcHandlers = {}) => {
  db = fakeDb(seed);
  rpc.mockImplementation(rpcMock({ ...db.handlers, ...extra }));
  return db;
};
const entity = (id: string, p: Row = {}): Row => ({
  id, type: 'company', name: 'Siemens', aliases_json: [], description: null, country: 'DE', lat: null, lon: null, external_ids_json: {}, origin: 'manual',
  ai_summary: null, merged_into: null, created_at: NOW - 1000, updated_at: NOW - 500, ...p,
});

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  resetCore([sourceDef('gleif', { name: 'GLEIF (LEI-Register)', license: 'CC0 1.0', attribution: 'GLEIF' }), sourceDef('wikidata', { name: 'Wikidata', license: 'CC0 1.0' })]);
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('gleichnamige Objekte', () => {
  it('bleiben an Typ, Land und Kennungen unterscheidbar; reicht das nicht, kommen Beschreibung, Datum und Objekt-ID dazu', () => {
    const rows = [
      entity('aaaaaaaa-1', { external_ids_json: { lei: LEI_A } }),
      entity('bbbbbbbb-2', { type: 'organization', country: 'CH' }),
      entity('cccccccc-3', { description: 'Familienname' }),
      entity('dddddddd-4', { description: 'Familienname' }),
      entity('eeeeeeee-5', { name: 'Andere AG' }),
    ];
    const marks = distinguish(rows);
    expect(marks.get('aaaaaaaa-1')).toEqual(['Unternehmen', 'DE', `LEI ${LEI_A}`, 'angelegt 2027-01-15', 'ID aaaaaaaa']);
    expect(marks.get('bbbbbbbb-2')!.slice(0, 2)).toEqual(['Organisation', 'CH']);
    expect(marks.get('cccccccc-3')!.at(-1)).toBe('ID cccccccc');
    expect(new Set(rows.slice(0, 4).map((r) => marks.get(r.id)!.join('|'))).size).toBe(4);
    // ein Name, der nur einmal vorkommt, braucht nur die Grundmerkmale
    expect(marks.get('eeeeeeee-5')).toEqual(['Unternehmen', 'DE']);
  });
});

describe('Kennungen', () => {
  it('eine zweite Nummer desselben Registers nach einer Verschmelzung (hrb#2) bleibt lesbar und gilt als am Objekt vorhanden', async () => {
    const ids = externalIds({ external_ids_json: { hrb: 'HRB 1234', 'hrb#2': 'HRB 9999', LEI: LEI_A, 'eigen#3': 'x' } });
    expect(ids.map((x) => [x.register, x.label, x.unique])).toEqual([['lei', 'LEI', true], ['eigen#3', 'eigen (3)', false], ['hrb', 'Handelsregister', false], ['hrb#2', 'Handelsregister (2)', false]]);
    core({
      entities: [entity('w', { external_ids_json: { hrb: 'HRB 1234', 'hrb#2': 'HRB 9999' } }), entity('l', { merged_into: 'w', external_ids_json: { hrb: 'HRB 9999' } })],
      merge_log: [{ id: 'm1', winner_id: 'w', loser_id: 'l', at: 5, undone_at: null }],
    });
    expect((await loadObject('w'))!.merges[0].otherIds).toEqual([]);
  });
});

describe('loadObject', () => {
  const seed = (): Record<string, Row[]> => ({
    entities: [
      entity('e1', { name: 'Siemens AG', aliases_json: ['Siemens'], description: 'Technologiekonzern', external_ids_json: { LEI: LEI_A, wikidata: 'Q81230', hrb: 'HRB 6684' }, ai_summary: 'KI: Konzern aus München.' }),
      entity('e2', { name: 'Siemens Energy AG', type: 'company' }),
      entity('e3', { name: 'Stadt München', type: 'place' }),
      entity('e4', { name: 'Bundesnetzagentur', type: 'authority' }),
      entity('old', { name: 'Siemens Aktiengesellschaft', merged_into: 'e1', external_ids_json: { hrb: 'HRB 9999', lei: LEI_A } }),
    ],
    source_records: [
      { id: 'gleif:W38@v1', source_id: 'gleif', native_id: 'W38@v1', url: 'https://api.gleif.org/api/v1/lei-records/W38', title: 'Siemens Aktiengesellschaft', published_at: NOW - 9000, fetched_at: NOW - 100, origin_key: 'gleif:W38' },
      { id: 'wikidata:Q81230@rev1', source_id: 'wikidata', native_id: 'Q81230@rev1', url: 'https://www.wikidata.org/wiki/Q81230', title: 'Siemens', published_at: NOW - 8000, fetched_at: NOW - 200, origin_key: 'wikidata:Q81230' },
    ],
    entity_properties: [
      { id: 'p1', entity_id: 'e1', key: 'headquarters', value: 'München', valid_from: null, valid_to: null, source_record_id: 'gleif:W38@v1', origin: 'import', created_at: NOW - 90 },
      { id: 'p2', entity_id: 'e1', key: 'headquarters', value: 'München', valid_from: NOW - 5000, valid_to: null, source_record_id: 'wikidata:Q81230@rev1', origin: 'import', created_at: NOW - 80 },
      { id: 'p3', entity_id: 'e1', key: 'headquarters', value: 'Berlin', valid_from: null, valid_to: NOW - 5000, source_record_id: 'wikidata:Q81230@rev1', origin: 'import', created_at: NOW - 80 },
      { id: 'p4', entity_id: 'e1', key: 'founded', value: '1847-10-01', valid_from: null, valid_to: null, source_record_id: 'wikidata:Q81230@rev1', origin: 'import', created_at: NOW - 80 },
      { id: 'p5', entity_id: 'e1', key: 'founded', value: '1847-10-12', valid_from: null, valid_to: null, origin: 'manual', created_at: NOW - 70 },
      { id: 'p6', entity_id: 'e1', key: 'industry', value: 'Rüstung', valid_from: null, valid_to: null, origin: 'ai', created_at: NOW - 60 },
      { id: 'p7', entity_id: 'e1', key: 'status', value: 'ACTIVE', valid_from: null, valid_to: null, source_record_id: 'fehlt', origin: 'import', created_at: NOW - 50 },
    ],
    relationships: [
      { id: 'r1', from_id: 'e2', to_id: 'e1', type: 'subsidiary_of', status: 'confirmed', origin: 'import', created_at: 1, updated_at: 1 },
      { id: 'r2', from_id: 'e1', to_id: 'e3', type: 'located_in', status: 'confirmed', origin: 'manual', created_at: 1, updated_at: 1 },
      { id: 'r3', from_id: 'e1', to_id: 'e4', type: 'regulated_by', status: 'proposed', origin: 'ai', confidence: 0.6, rationale: 'laut Dokument', created_at: 1, updated_at: 1 },
      { id: 'r4', from_id: 'e1', to_id: 'e4', type: 'owns', status: 'rejected', origin: 'ai', created_at: 1, updated_at: 1 },
      { id: 'r5', from_id: 'e1', to_id: 'weg', type: 'partner', status: 'unklar', origin: 'manual', created_at: 1, updated_at: 1 },
    ],
    evidence: [
      { id: 'v1', relationship_id: 'r1', article_id: 'n1', created_at: 1 },
      { id: 'v2', relationship_id: 'r1', article_id: 'n2', created_at: 2 },
      { id: 'v3', relationship_id: 'r1', document_id: 'd1', page: 4, quote: 'Tochter der Siemens AG', created_at: 3 },
      { id: 'v4', entity_id: 'e1', source_record_id: 'gleif:W38@v1', url: 'https://api.gleif.org/api/v1/lei-records/W38', origin_key: 'gleif:W38', created_at: 4 },
      { id: 'v5', claim_id: 'c1', event_id: 'usgs:1', url: 'https://example.org/x', created_at: 5 },
    ],
    news_articles: [
      { id: 'n1', title: 'Abspaltung', publisher: 'NDR', url: 'https://ndr.example/a', published_at: 10, fetched_at: 11, cluster_id: 'cl1' },
      { id: 'n2', title: 'Abspaltung', publisher: 'shz', url: 'https://shz.example/a', published_at: 10, fetched_at: 12, cluster_id: 'cl1' },
    ],
    documents: [{ id: 'd1', title: 'Geschäftsbericht' }, { id: 'd2', title: 'Notizdokument' }],
    events: [{ id: 'usgs:1', title: 'Ereignis', event_time: 77, source_id: 'usgs' }],
    claims: [{ id: 'c1', subject_id: 'e1', predicate: 'beschäftigt', value: '300.000', status: 'open', origin: 'manual', case_id: 'k1', created_at: 1, updated_at: 1 }],
    notes: [
      { id: 'no1', entity_id: 'e1', kind: 'note', body: 'Notiz', document_id: 'd2', updated_at: 5 },
      { id: 'no2', entity_id: 'e1', kind: 'assessment', body: 'Halte ich für plausibel', updated_at: 4 },
      { id: 'no3', entity_id: 'e1', kind: 'question', body: 'Wem gehört die Tochter?', status: 'open', updated_at: 3 },
      { id: 'no4', entity_id: 'e1', kind: 'question', body: 'erledigt', status: 'answered', updated_at: 2 },
      { id: 'no5', entity_id: 'e1', kind: 'hypothesis', body: 'These', updated_at: 1 },
    ],
    case_items: [{ id: 'ci1', case_id: 'k1', kind: 'entity', ref_id: 'e1', label: 'Siemens AG' }],
    cases: [{ id: 'k1', case_no: 'GTH-2026-0001', title: 'Energie', status: 'open' }],
    merge_log: [{ id: 'm1', winner_id: 'e1', loser_id: 'old', at: NOW - 300, undone_at: null }],
    ai_proposals: [{ id: 'ap1', kind: 'relationship', status: 'pending', payload_json: { from: 'e1', to: 'e4' }, created_at: 9 }, { id: 'ap2', kind: 'fact', status: 'accepted', payload_json: { entity: 'e1' }, created_at: 8 }],
    audit_logs: [
      { id: 1, at: NOW - 1000, actor: 'user', action: 'insert', table_name: 'entities', row_id: 'e1', label: 'create entities: Siemens', before_json: null, after_json: { id: 'e1', name: 'Siemens', country: null }, undone: 0 },
      { id: 2, at: NOW - 900, actor: 'user', action: 'update', table_name: 'entities', row_id: 'e1', label: 'update entities: Siemens AG', before_json: { id: 'e1', name: 'Siemens', country: null, updated_at: 1 }, after_json: { id: 'e1', name: 'Siemens AG', country: 'DE', updated_at: 2 }, undone: 0 },
      { id: 3, at: NOW - 800, actor: 'ai', action: 'insert', table_name: 'entity_properties', row_id: 'p6', label: 'create entity_properties: industry', before_json: null, after_json: { id: 'p6', entity_id: 'e1', key: 'industry' }, undone: 1 },
      { id: 4, at: NOW - 700, actor: 'user', action: 'update', table_name: 'entities', row_id: 'e2', label: 'fremd', before_json: {}, after_json: {}, undone: 0 },
    ],
  });

  it('liefert die vollständige Akte; jede Angabe nennt ihre Herkunft', async () => {
    core(seed());
    const f = (await loadObject('e1', { at: NOW }))!;
    expect(f).toMatchObject({ id: 'e1', redirectedFrom: null, name: 'Siemens AG', type: 'company', typeLabel: { de: 'Unternehmen' }, aliases: ['Siemens'], description: 'Technologiekonzern', country: 'DE' });
    expect(f.externalIds.map((x) => [x.register, x.value, x.unique])).toEqual([['lei', LEI_A, true], ['wikidata', 'Q81230', true], ['hrb', 'HRB 6684', false]]);
    expect(f.externalIds[1].url).toBe('https://www.wikidata.org/wiki/Q81230');

    const hq = f.properties.find((p) => p.key === 'headquarters')!;
    expect(hq.label.de).toBe('Sitz');
    expect(hq.values.map((v) => [v.value, v.current, v.basis, v.source?.sourceName])).toEqual([
      ['München', true, 'sourced', 'Wikidata'], ['München', true, 'sourced', 'GLEIF (LEI-Register)'], ['Berlin', false, 'sourced', 'Wikidata'],
    ]);
    expect(hq.values[1].source).toMatchObject({ sourceId: 'gleif', nativeId: 'W38', license: 'CC0 1.0', publishedAt: NOW - 9000, fetchedAt: NOW - 100, url: 'https://api.gleif.org/api/v1/lei-records/W38' });
    // zwei verschiedene Register stützen denselben Wert; der frühere Sitz ist kein Widerspruch
    expect(hq.contradiction).toBe(false);
    expect(hq.support).toEqual([{ value: 'München', independent: 2, sources: ['Wikidata', 'GLEIF (LEI-Register)'], manual: false, ai: false }]);
    expect(f.sources.map((s) => s.sourceId)).toEqual(['gleif', 'wikidata']);
    expect(f.evidence.map((e) => [e.kind, e.url])).toEqual([['record', 'https://api.gleif.org/api/v1/lei-records/W38']]);
  });

  it('hält Widersprüche mit Herkunft, trennt Einschätzung und KI von belegten Aussagen und zählt die Belegarten', async () => {
    core(seed());
    const f = (await loadObject('e1', { at: NOW }))!;
    const founded = f.properties.find((p) => p.key === 'founded')!;
    expect(founded.contradiction).toBe(true);
    expect(founded.support).toEqual([
      { value: '1847-10-12', independent: 0, sources: [], manual: true, ai: false },
      { value: '1847-10-01', independent: 1, sources: ['Wikidata'], manual: false, ai: false },
    ]);
    expect(f.properties.find((p) => p.key === 'industry')!.values[0]).toMatchObject({ basis: 'ai', source: null });
    // Import ohne auffindbaren Quellendatensatz gilt nicht als belegt
    expect(f.properties.find((p) => p.key === 'status')!.values[0].basis).toBe('unsourced');
    expect(f.traceability).toEqual({ sourced: 5, manual: 3, ai: 2, unsourced: 1 });
    expect(f.aiSummary).toEqual({ text: 'KI: Konzern aus München.', generatedByAi: true });
    expect(f.assessments.map((n) => n.id)).toEqual(['no2']);
    expect(f.notes.map((n) => n.id)).toEqual(['no1']);
    expect(f.hypotheses.map((n) => n.id)).toEqual(['no5']);
    expect(f.openQuestions.map((n) => n.id)).toEqual(['no3']);
    expect(f.aiProposals.map((p) => p.id)).toEqual(['ap1']);
  });

  it('trennt belegte von vorgeschlagenen Beziehungen und zählt gleiche Herkunft nur einmal', async () => {
    core(seed());
    const f = (await loadObject('e1', { at: NOW }))!;
    expect(f.relationships.confirmed.map((r) => r.id).sort()).toEqual(['r1', 'r2']);
    expect(f.relationships.proposed.map((r) => r.id).sort()).toEqual(['r3', 'r5']);
    expect(f.relationships.rejectedCount).toBe(1);
    const r1 = f.relationships.confirmed.find((r) => r.id === 'r1')!;
    expect(r1).toMatchObject({ direction: 'in', other: { id: 'e2', name: 'Siemens Energy AG' }, unsupported: false });
    // zwei Blätter mit derselben Agenturmeldung (cluster cl1) und ein Dokument: zwei unabhängige Fundstellen, nicht drei
    expect(r1.evidence).toHaveLength(3);
    expect(r1.independent).toBe(2);
    expect(r1.evidence.find((e) => e.kind === 'document')).toMatchObject({ documentId: 'd1', page: 4, quote: 'Tochter der Siemens AG' });
    const r2 = f.relationships.confirmed.find((r) => r.id === 'r2')!;
    expect(r2).toMatchObject({ direction: 'out', unsupported: true, independent: 0 });
    expect(f.relationships.proposed.find((r) => r.id === 'r3')).toMatchObject({ origin: 'ai', confidence: 0.6, rationale: 'laut Dokument', other: { type: 'authority' } });
    expect(f.relationships.proposed.find((r) => r.id === 'r5')!.other).toBeNull();
    expect(f.organizations.map((r) => r.id)).toEqual(['r1']);
  });

  it('führt Dokumente, Ereignisse, Fälle, Änderungen und Verschmelzungen auf', async () => {
    core(seed());
    const f = (await loadObject('e1', { at: NOW }))!;
    expect(f.documents).toEqual([
      { id: 'd1', title: 'Geschäftsbericht', via: 'evidence', page: 4, missing: false },
      { id: 'd2', title: 'Notizdokument', via: 'note', page: null, missing: false },
    ]);
    expect(f.events).toEqual([{ id: 'usgs:1', title: 'Ereignis', eventTime: 77, publishedAt: null, firstSeenAt: null, sourceId: 'usgs', missing: false }]);
    expect(f.articles.map((a) => a.publisher)).toEqual(['NDR', 'shz']);
    expect(f.claims[0]).toMatchObject({ predicate: 'beschäftigt', value: '300.000', role: 'subject', independent: 1, caseId: 'k1' });
    expect(f.cases).toEqual([{ id: 'k1', caseNo: 'GTH-2026-0001', title: 'Energie', status: 'open' }]);
    expect(f.history.map((h) => [h.id, h.action, h.table, h.undone])).toEqual([[3, 'insert', 'entity_properties', true], [2, 'update', 'entities', false], [1, 'insert', 'entities', false]]);
    expect(f.history[1].changes).toEqual([{ field: 'name', before: 'Siemens', after: 'Siemens AG' }, { field: 'country', before: null, after: 'DE' }]);
    // die abweichende Registernummer des aufgegangenen Datensatzes bleibt sichtbar, die gleiche LEI nicht doppelt
    expect(f.merges).toEqual([{ mergeId: 'm1', role: 'winner', other: { id: 'old', name: 'Siemens Aktiengesellschaft' }, at: NOW - 300, undoneAt: null, otherIds: [expect.objectContaining({ register: 'hrb', value: 'HRB 9999' })] }]);
    expect(f.partial).toEqual([]);
  });

  it('löst einen verschmolzenen Datensatz zu seinem Objekt auf; unbekannte Kennung ist null', async () => {
    core(seed());
    expect(await loadObject('old')).toMatchObject({ id: 'e1', redirectedFrom: 'old' });
    expect(await loadObject('gibt-es-nicht')).toBeNull();
  });

  it('ein ausgefallener Teil steht in `partial`, der Rest der Akte bleibt nutzbar', async () => {
    const d = core(seed());
    rpc.mockImplementation(rpcMock({ ...d.handlers, 'repo.list': (q) => { if (q.table === 'notes') throw new CoreError({ code: 'db', message: 'notes kaputt' }); return (d.handlers['repo.list'] as (x: typeof q) => Row[])(q); } }));
    const f = (await loadObject('e1', { at: NOW }))!;
    expect(f.partial).toEqual([{ section: 'notes', message: 'notes kaputt' }]);
    expect(f.notes).toEqual([]);
    expect(f.properties.length).toBeGreaterThan(0);
  });
});

describe('queryObjects', () => {
  const many = () => Array.from({ length: 25 }, (_, i) => entity(`id-${String(i).padStart(2, '0')}`, {
    name: i < 3 ? 'Müller GmbH' : `Firma ${String(i).padStart(2, '0')}`, type: i % 2 ? 'company' : 'authority', country: i % 5 ? 'DE' : 'AT',
    external_ids_json: i % 4 === 0 ? { lei: `LEI${i}` } : {}, updated_at: NOW - i, merged_into: i === 24 ? 'id-00' : null,
  }));

  it('filtert, sortiert und blättert im Kern; verschmolzene Datensätze erscheinen nie', async () => {
    core({ entities: many() });
    const p = await queryObjects({ filter: { types: ['company'], countries: ['de'] }, sort: [{ column: 'updated_at', desc: true }, { column: 'gibt_es_nicht' }], pageSize: 4 });
    expect(p.where).toEqual([['merged_into', 'isnull'], ['type', 'in', ['company']], ['country', 'in', ['DE']]]);
    expect(p.total).toBe(10);
    expect(p.rows.map((r) => r.id)).toEqual(['id-01', 'id-03', 'id-07', 'id-09']);
    expect(p.hasMore).toBe(true);
    const calls = rpc.mock.calls.filter(([c, a]) => c === 'repo.list' && a.table === 'entities');
    expect(calls[0][1]).toMatchObject({ orderBy: [{ col: 'updated_at', desc: true }, { col: 'id', desc: false }], limit: 5, offset: 0 });
    const last = await queryObjects({ filter: { types: ['company'], countries: ['de'] }, sort: [{ column: 'updated_at', desc: true }], pageSize: 4, page: 2, count: false });
    expect(last).toMatchObject({ hasMore: false, total: null });
    expect(last.rows).toHaveLength(2);
    expect((await queryObjects({})).total).toBe(24);
  });

  it('gleichnamige Zeilen tragen Unterscheidungsmerkmale; Eigenschaften kommen als Spalten nur mit geltenden Werten', async () => {
    core({
      entities: many(),
      entity_properties: [
        { id: 'p1', entity_id: 'id-00', key: 'legal_form', value: 'GmbH', valid_from: null, valid_to: null },
        { id: 'p2', entity_id: 'id-00', key: 'legal_form', value: 'OHG', valid_from: null, valid_to: NOW - 10 },
        { id: 'p3', entity_id: 'id-01', key: 'headquarters', value: 'Kiel', valid_from: null, valid_to: null },
      ],
    });
    const p = await queryObjects({ filter: { nameContains: 'müller' }, propertyKeys: ['legal_form'], at: NOW });
    expect(p.rows.map((r) => r.name)).toEqual(['Müller GmbH', 'Müller GmbH', 'Müller GmbH']);
    expect(new Set(p.rows.map((r) => r.distinction.join('|'))).size).toBe(3);
    expect(p.rows[0].properties).toEqual({ legal_form: ['GmbH'] });
    expect(cellText(p.rows[0], 'prop:legal_form')).toBe('GmbH');
    expect(cellText(p.rows[0], 'ext:lei')).toBe('LEI0');
    expect(cellText(p.rows[1], 'distinction')).toContain('Unternehmen');
  });

  it('Filter auf Kennungen: vorhanden im Kern, „ohne“ an der Seite nachgeprüft und dann ohne Gesamtzahl', async () => {
    core({ entities: many() });
    expect(objectWhere({ hasExternalId: ['LEI', '!wikidata'], located: false, updatedFrom: 5, ids: ['a', 'a'] })).toEqual([
      ['merged_into', 'isnull'], ['external_ids_json', 'like', '%"lei":%'], ['lat', 'isnull'], ['updated_at', '>=', 5], ['id', 'in', ['a']],
    ]);
    expect((await queryObjects({ filter: { hasExternalId: ['lei'] } })).total).toBe(6);
    const without = await queryObjects({ filter: { hasExternalId: ['!lei'] } });
    expect(without.total).toBeNull();
    expect(without.rows).toHaveLength(18);
    expect((await queryObjects({ filter: { ids: [] } }))).toMatchObject({ rows: [], total: 0 });
  });

  it('ein Fehler des Kerns wird geworfen und ist nicht „keine Objekte“', async () => {
    core({}, { 'repo.list': () => { throw new CoreError({ code: 'db', message: 'gesperrt' }); } });
    await expect(queryObjects({})).rejects.toMatchObject({ code: 'db' });
  });
});

describe('compare', () => {
  it('stellt Merkmale nebeneinander; verschiedene LEI schließen dasselbe Objekt aus', async () => {
    core({
      entities: [
        entity('a', { name: 'Müller GmbH', external_ids_json: { lei: 'LEI-A' } }), entity('b', { name: 'Müller GmbH', country: 'CH', external_ids_json: { lei: 'LEI-B', hrb: 'CH-1' } }),
        entity('n', { name: 'Gemeinsame Bank', type: 'company' }),
      ],
      relationships: [
        { id: 'r1', from_id: 'a', to_id: 'n', type: 'kunde_von', status: 'confirmed', origin: 'manual' },
        { id: 'r2', from_id: 'b', to_id: 'n', type: 'kunde_von', status: 'confirmed', origin: 'manual' },
        { id: 'r3', from_id: 'a', to_id: 'b', type: 'schwester', status: 'confirmed', origin: 'manual' },
      ],
      entity_properties: [
        { id: 'p1', entity_id: 'a', key: 'legal_form', value: 'GmbH', created_at: 1 }, { id: 'p2', entity_id: 'b', key: 'legal_form', value: 'gmbh', created_at: 1 },
        { id: 'p3', entity_id: 'a', key: 'founded', value: '1990', created_at: 1 }, { id: 'p4', entity_id: 'b', key: 'founded', value: '2001', origin: 'ai', created_at: 1 },
      ],
    });
    const c = await compare(['a', 'b', 'a', 'fehlt']);
    expect(c.objects.map((o) => o.id)).toEqual(['a', 'b']);
    expect(c.missing).toEqual(['fehlt']);
    const row = (id: string) => c.rows.find((r) => r.id === id)!;
    expect(row('field:name').state).toBe('same');
    expect(row('field:country')).toMatchObject({ state: 'different', values: [['DE'], ['CH']], rulesOutIdentity: false });
    expect(row('ext:lei')).toMatchObject({ state: 'different', rulesOutIdentity: true });
    expect(row('ext:hrb').state).toBe('partial');
    expect(row('prop:legal_form').state).toBe('same');
    // der KI-Vorschlag zählt nicht als Wert des Objekts
    expect(row('prop:founded')).toMatchObject({ state: 'partial', values: [['1990'], []] });
    expect(c.distinctForSure).toBe(true);
    expect(c.sharedNeighbors).toEqual([{ object: expect.objectContaining({ id: 'n' }), linkedTo: ['a', 'b'] }]);
    await expect(compare(['a'])).rejects.toThrow();
  });
});

describe('Dubletten', () => {
  it('macht die Begründung des Kerns verständlich und sagt, wenn nur der Name spricht', async () => {
    const a = entity('a', { name: 'Müller GmbH' });
    const b = entity('b', { name: 'Müller AG', country: 'CH' });
    const c = entity('c', { name: 'Siemens AG', external_ids_json: { lei: LEI_A } });
    const d = entity('d', { name: 'Siemens', external_ids_json: { lei: LEI_A, wikidata: 'Q1' } });
    const e = entity('e', { name: 'Siemens', type: 'organization', external_ids_json: { lei: LEI_A, wikidata: 'Q2' } });
    core({}, {
      'entities.find_duplicates': () => [
        { a: c, b: d, score: 0.99, reason: 'same_external_id:lei' },
        { a: a, b: b, score: 0.5, reason: 'same_name;different_legal_form;different_country' },
        { a: d, b: e, score: 0.5, reason: 'same_external_id:lei;conflicting_external_id:wikidata' },
        { a: a, b: c, score: 0.3, reason: 'neuer_code' },
      ],
    });
    const pairs = await findDuplicates({ entityId: 'a', limit: 10 });
    expect(rpc.mock.calls.find(([cmd]) => cmd === 'entities.find_duplicates')![1]).toEqual({ entityId: 'a', limit: 10 });
    expect(pairs.map((p) => [p.verdict, p.nameOnly, p.conflictExpected])).toEqual([['likely', false, false], ['doubtful', true, false], ['doubtful', false, true], ['possible', true, false]]);
    expect(pairs[0].reasons[0]).toMatchObject({ weight: 'for', text: { de: 'Gleiche Kennung im Register LEI' } });
    expect(pairs[1].reasons.map((r) => r.weight)).toEqual(['for', 'against', 'against']);
    expect(pairs[3].reasons[0].text.de).toBe('Hinweis des Kerns: neuer_code');
    expect(explainReason('short_name').weight).toBe('neutral');
  });

  it('expectedConflicts: Typ und eindeutige Register sperren, andere Register werden als Hinweis vorgelegt', () => {
    const w = entity('w', { external_ids_json: { lei: LEI_A, hrb: 'HRB 1234', gnd: 'x' } });
    const l = entity('l', { type: 'authority', external_ids_json: { LEI: 'ANDERE', HRB: 'HRB 9999', gnd: 'X' } });
    expect(expectedConflicts(w, l)).toEqual([
      { field: 'type', label: { de: 'Kategorie', en: 'Category' }, winner: 'company', loser: 'authority', blocking: true },
      { field: 'lei', label: expect.anything(), winner: LEI_A, loser: 'ANDERE', blocking: true },
      { field: 'hrb', label: expect.anything(), winner: 'HRB 1234', loser: 'HRB 9999', blocking: false },
    ]);
  });
});

describe('Verschmelzen und Trennen', () => {
  const merges = () => rpc.mock.calls.filter(([c]) => c === 'entities.merge').map(([, a]) => a);

  it('ohne Widerspruch wird verschmolzen, nie mit force', async () => {
    core({ entities: [entity('w'), entity('l', { name: 'Siemens AG' })] }, { 'entities.merge': () => ({ mergeId: 'm1', kept: [], dropped: [] }) });
    expect(await mergeObjects('w', 'l')).toEqual({ status: 'merged', mergeId: 'm1', winnerId: 'w', loserId: 'l', kept: [], storedOnWinner: [], leftOnLoser: [] });
    expect(merges()).toEqual([{ winnerId: 'w', loserId: 'l' }]);
  });

  it('bei Widerspruch geschieht nichts; erst confirmMerge mit der vorgelegten Entscheidung setzt force', async () => {
    core({ entities: [entity('w', { external_ids_json: { lei: LEI_A, hrb: 'HRB 1' } }), entity('l', { type: 'authority', external_ids_json: { lei: 'ANDERE', hrb: 'HRB 2' } })] }, {
      'entities.merge': (a) => {
        if (!a.force) throw new CoreError({ code: 'conflict', message: 'the records contradict each other', detail: { conflicts: [{ field: 'type', winner: 'company', loser: 'authority' }, { field: 'lei', winner: LEI_A, loser: 'ANDERE' }] } });
        return { mergeId: 'm2', kept: [{ field: 'hrb', winner: 'HRB 1', loser: 'HRB 2', storedAs: 'hrb#2' }], dropped: [{ field: 'lei', winner: LEI_A, loser: 'ANDERE' }] };
      },
    });
    const first = await mergeObjects('w', 'l');
    expect(first.status).toBe('conflict');
    const decision = (first as Extract<MergeOutcome, { status: 'conflict' }>).decision;
    expect(decision.conflicts.map((c) => [c.field, c.blocking])).toEqual([['type', true], ['lei', true], ['hrb', false]]);
    expect(decision).toMatchObject({ winner: { id: 'w' }, loser: { id: 'l' } });
    expect(merges()).toEqual([{ winnerId: 'w', loserId: 'l' }]);
    const done = await confirmMerge(decision);
    expect(done).toMatchObject({ status: 'merged', mergeId: 'm2' });
    expect((done as Extract<MergeOutcome, { status: 'merged' }>).kept.map((c) => c.field)).toEqual(['type', 'lei', 'hrb']);
    expect(merges().at(-1)).toEqual({ winnerId: 'w', loserId: 'l', force: true });
    // was der Kern mit den abweichenden Werten gemacht hat, steht im Ergebnis
    expect(done).toMatchObject({ storedOnWinner: [{ field: 'hrb', storedAs: 'hrb#2', loser: 'HRB 2' }], leftOnLoser: [{ field: 'lei', loser: 'ANDERE' }] });
  });

  it('abweichende Werte anderer Register werden vorgelegt, obwohl der Kern sie nicht sperrt; bestätigt wird ohne force', async () => {
    core({ entities: [entity('w', { external_ids_json: { hrb: 'HRB 1234' } }), entity('l', { external_ids_json: { hrb: 'HRB 9999' } })] }, { 'entities.merge': () => ({ mergeId: 'm3', kept: [], dropped: [] }) });
    const first = await mergeObjects('w', 'l');
    expect(first).toMatchObject({ status: 'conflict', decision: { conflicts: [{ field: 'hrb', winner: 'HRB 1234', loser: 'HRB 9999', blocking: false }] } });
    expect(merges()).toEqual([]);
    const done = await confirmMerge((first as Extract<MergeOutcome, { status: 'conflict' }>).decision);
    expect(done).toMatchObject({ status: 'merged', kept: [{ field: 'hrb' }] });
    expect(merges()).toEqual([{ winnerId: 'w', loserId: 'l' }]);
  });

  it('eine veraltete oder überholte Entscheidung wird neu vorgelegt statt erzwungen', async () => {
    const d = core({ entities: [entity('w', { external_ids_json: { lei: LEI_A } }), entity('l', { external_ids_json: { lei: 'ANDERE' } })] }, {
      'entities.merge': (a) => { if (!a.force) throw new CoreError({ code: 'conflict', message: 'x', detail: { conflicts: [{ field: 'lei', winner: LEI_A, loser: 'ANDERE' }] } }); return { mergeId: 'm4', kept: [], dropped: [] }; },
    });
    const first = await mergeObjects('w', 'l') as Extract<MergeOutcome, { status: 'conflict' }>;
    // inzwischen hat jemand den Typ geändert: neuer Widerspruch, den der Nutzer nicht gesehen hat
    d.rows('entities').find((r) => r.id === 'l')!.type = 'authority';
    const again = await confirmMerge(first.decision);
    expect(again).toMatchObject({ status: 'conflict', decision: { conflicts: [{ field: 'type' }, { field: 'lei' }] } });
    const old = await confirmMerge({ ...first.decision, askedAt: Date.now() - 11 * 60_000 });
    expect(old.status).toBe('conflict');
    expect(merges().some((m) => m.force)).toBe(false);
  });

  it('meldet schon verschmolzene, fehlende und identische Objekte als Zustand', async () => {
    core({ entities: [entity('w'), entity('l')] }, { 'entities.merge': () => { throw new CoreError({ code: 'conflict', message: 'one of the entities is already merged' }); } });
    expect(await mergeObjects('w', 'l')).toMatchObject({ status: 'already_merged' });
    expect(await mergeObjects('w', 'w')).toMatchObject({ status: 'invalid' });
    expect(await mergeObjects('w', 'fehlt')).toMatchObject({ status: 'not_found' });
  });

  it('Trennen: Erfolg, spätere Verschmelzung im Weg (mit Namen), schon getrennt', async () => {
    core({ entities: [entity('a', { name: 'A AG' }), entity('c', { name: 'C AG' })], merge_log: [{ id: 'later', winner_id: 'c', loser_id: 'a', at: 5 }] }, {
      'entities.unmerge': ({ mergeId }) => {
        if (mergeId === 'first') throw new CoreError({ code: 'conflict', message: 'a later merge must be undone first', detail: { mergeId: 'later' } });
        if (mergeId === 'done') throw new CoreError({ code: 'conflict', message: 'merge was already undone' });
        if (mergeId === 'weg') throw new CoreError({ code: 'not_found', message: 'merge not found' });
        return null;
      },
    });
    expect(await unmergeObjects('ok')).toEqual({ status: 'unmerged', mergeId: 'ok' });
    expect(await unmergeObjects('first')).toMatchObject({ status: 'blocked_by_later', laterMergeId: 'later', later: { winner: 'C AG', loser: 'A AG' }, message: { de: expect.stringContaining('„A AG“ in „C AG“') } });
    expect(await unmergeObjects('done')).toMatchObject({ status: 'already_undone' });
    expect(await unmergeObjects('weg')).toMatchObject({ status: 'not_found' });
  });
});

describe('Anlegen und Ändern', () => {
  it('prüft Kategorie, Namen, Land, Koordinaten und Kennungen vor dem Schreiben', async () => {
    const d = core({});
    await expect(createObject({ type: 'person', name: 'X' })).rejects.toBeInstanceOf(ObjectInputError);
    await expect(createObject({ type: 'company', name: '  ' })).rejects.toMatchObject({ field: 'name' });
    await expect(createObject({ type: 'company', name: 'X', country: 'DEU' })).rejects.toMatchObject({ field: 'country' });
    await expect(createObject({ type: 'company', name: 'X', lat: 54 })).rejects.toMatchObject({ field: 'lat' });
    await expect(createObject({ type: 'company', name: 'X', externalIds: { lei: 'FALSCH' } })).rejects.toMatchObject({ field: 'externalIds.lei' });
    expect(d.writes).toEqual([]);
    const made = await createObject({ type: 'company', name: ' Siemens AG ', aliases: ['Siemens', 'siemens', ''], country: 'de', externalIds: { LEI: LEI_A.toLowerCase(), Wikidata: 'q81230' } });
    expect(made).toMatchObject({ status: 'created', object: { name: 'Siemens AG', type: 'company', country: 'DE', aliases_json: ['Siemens'], external_ids_json: { lei: LEI_A, wikidata: 'Q81230' }, origin: 'manual' } });
  });

  it('legt kein zweites Objekt mit derselben eindeutigen Kennung an', async () => {
    core({ entities: [entity('e1', { name: 'Siemens AG', external_ids_json: { LEI: LEI_A } })] });
    expect(await createObject({ type: 'company', name: 'Siemens Aktiengesellschaft', externalIds: { lei: LEI_A } })).toMatchObject({ status: 'exists', register: 'lei', existing: { id: 'e1' } });
  });

  it('Eigenschaften überschreiben nie; Beziehungen und Fundstellen schreiben Status, Herkunft und Ort ausdrücklich', async () => {
    const d = core({ entities: [entity('e1'), entity('e2')] });
    await addProperty('e1', { key: 'Legal Form', value: ' GmbH ' });
    await addProperty('e1', { key: 'legal_form', value: 'AG', validFrom: 10 });
    expect(d.rows('entity_properties').map((p) => [p.key, p.value, p.origin, p.valid_from])).toEqual([['legal_form', 'GmbH', 'manual', null], ['legal_form', 'AG', 'manual', 10]]);
    expect(() => addProperty('e1', { key: 'x', value: 'y', validFrom: 5, validTo: 1 })).toThrow(ObjectInputError);
    expect((await addRelationship({ fromId: 'e1', toId: 'e2', type: 'partner' }))).toMatchObject({ status: 'confirmed', origin: 'manual' });
    expect((await addRelationship({ fromId: 'e1', toId: 'e2', type: 'partner', origin: 'ai' }))).toMatchObject({ status: 'proposed', origin: 'ai' });
    expect(() => addRelationship({ fromId: 'e1', toId: 'e1', type: 'x' })).toThrow();
    expect(() => addEvidence({ entityId: 'e1' })).toThrow(/weder Dokument/);
    expect(() => addEvidence({ url: 'https://example.org' })).toThrow();
    expect(() => addEvidence({ entityId: 'e1', url: 'javascript:alert(1)' })).toThrow();
    expect(await addEvidence({ relationshipId: 'r', documentId: 'd', page: 3, quote: ' Zitat ' })).toMatchObject({ relationship_id: 'r', document_id: 'd', page: 3, quote: 'Zitat' });
    await expect(updateObject('e1', {})).rejects.toBeInstanceOf(ObjectInputError);
    expect(await updateObject('e1', { description: ' neu ' })).toMatchObject({ id: 'e1', description: 'neu', name: 'Siemens' });
  });
});
