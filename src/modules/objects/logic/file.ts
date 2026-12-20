/**
 * Objektakte (Anforderung 19): alles zu einem Objekt, jede Angabe mit Herkunft. Belegte Aussagen, manuelle Einschätzungen
 * und KI-Vorschläge stehen in getrennten Feldern. Fällt ein Teil aus, steht er in `partial`; die übrigen Teile sind vollständig.
 */
import type { Row, TableName, Where } from '@/core/contracts';
import { db } from '@/core/db';
import type { EvidenceRef } from '@/modules/graph/logic/evidence';
import { baseRegister, comparable, externalIds, fold, isCurrent, objectRef, objectRefs, objectTypeLabel, ORGANIZATION_TYPES, propertyLabel, SINGLE_VALUED, sourceRef } from './model';
import type {
  Basis, ClaimView, ExternalId, HistoryChange, MergeRecord, ObjectFile, ObjectHistoryEntry, ObjectRef, RelationView, SourceRef, StatementGroup, StatementValue,
} from './types';

const CHUNK = 400;

/** Zeilen zu vielen Kennungen, in Blöcken abgefragt */
export async function rowsIn(table: TableName, column: string, ids: (string | null | undefined)[], extra: Where[] = []): Promise<Row[]> {
  const wanted = [...new Set(ids.filter((id): id is string => typeof id === 'string' && id !== ''))];
  const out: Row[] = [];
  for (let i = 0; i < wanted.length; i += CHUNK) {
    const part = wanted.slice(i, i + CHUNK);
    out.push(...(await db.list(table, { where: [[column, 'in', part], ...extra], limit: 50_000 })));
  }
  return out;
}
const mapBy = (rows: Row[], key = 'id') => new Map(rows.map((r) => [r[key] as string, r]));

/** Folgt `merged_into` bis zum Objekt, in dem der Datensatz aufgegangen ist. */
export async function resolveObject(id: string): Promise<{ row: Row; redirectedFrom: string | null } | null> {
  const first: Row | null = await db.get('entities', id);
  if (!first) return null;
  let row: Row = first;
  const seen = new Set([id]);
  while (row.merged_into && !seen.has(row.merged_into)) {
    seen.add(row.merged_into);
    const next: Row | null = await db.get('entities', row.merged_into);
    if (!next) break;
    row = next;
  }
  return { row, redirectedFrom: row.id === id ? null : id };
}

/** Fundstellen aus `evidence`-Zeilen samt Dokument, Meldung und Quellendatensatz */
export async function evidenceRefs(rows: Row[]): Promise<{ refs: Map<string, EvidenceRef>; records: Map<string, Row>; documents: Map<string, Row>; articles: Map<string, Row> }> {
  const [documents, articles, records] = await Promise.all([
    rowsIn('documents', 'id', rows.map((r) => r.document_id)).then(mapBy),
    rowsIn('news_articles', 'id', rows.map((r) => r.article_id)).then(mapBy),
    rowsIn('source_records', 'id', rows.map((r) => r.source_record_id)).then(mapBy),
  ]);
  const refs = new Map<string, EvidenceRef>();
  for (const r of rows) {
    const doc = documents.get(r.document_id);
    const article = articles.get(r.article_id);
    const record = records.get(r.source_record_id);
    const url = r.url ?? article?.url ?? record?.url ?? null;
    refs.set(r.id, {
      id: r.id,
      kind: doc ? 'document' : article ? 'article' : record ? 'record' : url ? 'url' : 'none',
      title: doc?.title ?? article?.title ?? record?.title ?? url ?? '',
      quote: r.quote ?? null,
      documentId: r.document_id ?? null, version: r.version ?? null, page: r.page ?? null,
      startChar: r.start_char ?? null, endChar: r.end_char ?? null,
      articleId: r.article_id ?? null, url,
      publisher: article?.publisher ?? record?.source_id ?? null,
      publishedAt: article?.published_at ?? record?.published_at ?? null,
      fetchedAt: article?.fetched_at ?? record?.fetched_at ?? null,
      originKey: r.origin_key ?? article?.cluster_id ?? record?.origin_key ?? null,
      missing: !!((r.document_id && !doc) || (r.article_id && !article) || (r.source_record_id && !record)),
    });
  }
  return { refs, records, documents, articles };
}

/** Zahl unabhängiger Fundstellen: gleiche Herkunft (Agenturmeldung, derselbe Registerdatensatz) zählt einmal. */
export const independentCount = (refs: EvidenceRef[]) =>
  new Set(refs.filter((e) => !e.missing).map((e) => e.originKey ?? e.documentId ?? e.articleId ?? e.url ?? e.id)).size;

function basisOf(origin: string, source: SourceRef | null, evidence: EvidenceRef | null): Basis {
  if (origin === 'ai') return 'ai';
  if (source || (evidence && !evidence.missing)) return 'sourced';
  return origin === 'manual' ? 'manual' : 'unsourced';
}

/** Eigenschaften nach Schlüssel gruppiert, geltende Werte zuerst; Widersprüche und Bestätigungen je Wert ausgewiesen. */
export function groupStatements(values: (StatementValue & { key: string })[]): StatementGroup[] {
  const byKey = new Map<string, StatementValue[]>();
  for (const { key, ...v } of values) byKey.set(key, [...(byKey.get(key) ?? []), v]);
  return [...byKey.entries()].map(([key, list]): StatementGroup => {
    // geltende Werte zuerst, darin die zuletzt erfassten
    list.sort((a, b) => Number(b.current) - Number(a.current) || b.createdAt - a.createdAt);
    const support = new Map<string, { value: string; origins: Set<string>; sources: Set<string>; manual: boolean; ai: boolean }>();
    for (const v of list.filter((x) => x.current)) {
      const s = support.get(comparable(v.value)) ?? { value: v.value, origins: new Set<string>(), sources: new Set<string>(), manual: false, ai: false };
      if (v.basis === 'ai') s.ai = true;
      else if (v.source) { s.origins.add(v.source.originKey); s.sources.add(v.source.sourceName); }
      else if (v.evidence && !v.evidence.missing) { s.origins.add(v.evidence.originKey ?? v.evidence.id); s.sources.add(v.evidence.publisher ?? v.evidence.title); }
      else if (v.basis === 'manual') s.manual = true;
      support.set(comparable(v.value), s);
    }
    // KI-Vorschläge begründen keinen Widerspruch zwischen belegten Angaben, sie stehen nur daneben
    const firm = [...support.values()].filter((s) => s.origins.size > 0 || s.manual);
    return {
      key, label: propertyLabel(key), values: list,
      contradiction: SINGLE_VALUED.has(key) && firm.length > 1,
      support: [...support.values()].map((s) => ({ value: s.value, independent: s.origins.size, sources: [...s.sources], manual: s.manual, ai: s.ai })),
    };
  }).sort((a, b) => a.key.localeCompare(b.key));
}

const IGNORED_FIELDS = new Set(['updated_at', 'norm_name']);
function changesOf(before: unknown, after: unknown): HistoryChange[] {
  const b = (before && typeof before === 'object' ? before : {}) as Row;
  const a = (after && typeof after === 'object' ? after : {}) as Row;
  return [...new Set([...Object.keys(b), ...Object.keys(a)])]
    .filter((k) => !IGNORED_FIELDS.has(k) && JSON.stringify(b[k] ?? null) !== JSON.stringify(a[k] ?? null))
    .map((field) => ({ field, before: b[field] ?? null, after: a[field] ?? null }));
}
const historyEntry = (r: Row): ObjectHistoryEntry => ({
  id: r.id, at: r.at, actor: r.actor, action: r.action, table: r.table_name, rowId: r.row_id, label: r.label ?? '',
  changes: r.action === 'merge' || r.action === 'unmerge' ? [] : changesOf(r.before_json, r.after_json), undone: r.undone === 1,
});

/** Änderungshistorie eines Objekts aus dem Audit-Protokoll: das Objekt selbst und alle Zeilen, die es nennen. */
export async function objectHistory(id: string, limit = 500): Promise<ObjectHistoryEntry[]> {
  const related = ['entity_properties', 'relationships', 'claims', 'evidence', 'notes'];
  const pattern = `%"${id}"%`;
  const [own, after, before] = await Promise.all([
    db.list('audit_logs', { where: [['table_name', '=', 'entities'], ['row_id', '=', id]], orderBy: [{ col: 'id', desc: true }], limit }),
    db.list('audit_logs', { where: [['table_name', 'in', related], ['after_json', 'like', pattern]], orderBy: [{ col: 'id', desc: true }], limit }),
    db.list('audit_logs', { where: [['table_name', 'in', related], ['before_json', 'like', pattern]], orderBy: [{ col: 'id', desc: true }], limit }),
  ]);
  const all = new Map<number, Row>([...own, ...after, ...before].map((r) => [r.id as number, r]));
  return [...all.values()].sort((a, b) => b.id - a.id).slice(0, limit).map(historyEntry);
}

export interface LoadOptions {
  /** Betrachtungszeitpunkt für „gilt derzeit“ (Standard: jetzt) */
  at?: number;
  historyLimit?: number;
}

/** Lädt die vollständige Akte. null = Objekt nicht gefunden. Wirft nur, wenn das Objekt selbst nicht lesbar ist. */
export async function loadObject(id: string, opts: LoadOptions = {}): Promise<ObjectFile | null> {
  const resolved = await resolveObject(id);
  if (!resolved) return null;
  const { row: entity, redirectedFrom } = resolved;
  const eid = entity.id as string;
  const at = opts.at ?? Date.now();
  const partial: ObjectFile['partial'] = [];
  const section = async <T>(name: string, fallback: T, load: () => Promise<T>): Promise<T> => {
    try { return await load(); } catch (e) { partial.push({ section: name, message: e instanceof Error ? e.message : String(e) }); return fallback; }
  };
  const list = (table: TableName, where: Where[], limit = 5000) => db.list(table, { where, limit });

  const [propRows, relOut, relIn, ownEvidence, claimRows, noteRows, caseItems, mergeRows, mergedRows, proposals, history] = await Promise.all([
    section('properties', [], () => list('entity_properties', [['entity_id', '=', eid]])),
    section('relationships', [], () => list('relationships', [['from_id', '=', eid]])),
    section('relationships', [], () => list('relationships', [['to_id', '=', eid]])),
    section('evidence', [], () => list('evidence', [['entity_id', '=', eid]])),
    section('claims', [], async () => [...(await list('claims', [['subject_id', '=', eid]])), ...(await list('claims', [['object_id', '=', eid]]))]),
    section<Row[]>('notes', [], () => db.list('notes', { where: [['entity_id', '=', eid]], orderBy: [{ col: 'updated_at', desc: true }], limit: 2000 })),
    section('cases', [], () => list('case_items', [['kind', '=', 'entity'], ['ref_id', '=', eid]])),
    section('merges', [], async () => [...(await list('merge_log', [['winner_id', '=', eid]], 500)), ...(await list('merge_log', [['loser_id', '=', eid]], 500))]),
    section('merges', [], () => list('entities', [['merged_into', '=', eid]], 500)),
    section<Row[]>('aiProposals', [], () => db.list('ai_proposals', { where: [['status', '=', 'pending'], ['payload_json', 'like', `%${eid}%`]], orderBy: [{ col: 'created_at', desc: true }], limit: 200 })),
    section('history', [], () => objectHistory(eid, opts.historyLimit ?? 500)),
  ]);
  const relRows = [...mapBy([...relOut, ...relIn]).values()];
  const claims = [...mapBy(claimRows).values()];

  const [relEvidence, claimEvidence] = await Promise.all([
    section('evidence', [], () => rowsIn('evidence', 'relationship_id', relRows.map((r) => r.id))),
    section('evidence', [], () => rowsIn('evidence', 'claim_id', claims.map((c) => c.id))),
  ]);
  const evidenceRows = [...mapBy([...ownEvidence, ...relEvidence, ...claimEvidence]).values()];
  const propEvidenceRows = await section('evidence', [], () => rowsIn('evidence', 'id', propRows.map((p) => p.evidence_id)));
  const empty = { refs: new Map<string, EvidenceRef>(), records: new Map<string, Row>(), documents: new Map<string, Row>(), articles: new Map<string, Row>() };
  const ev = await section('evidence', empty, () => evidenceRefs([...evidenceRows, ...propEvidenceRows]));

  const otherIds = [...relRows.flatMap((r) => [r.from_id, r.to_id]), ...claims.flatMap((c) => [c.subject_id, c.object_id])].filter((x) => x && x !== eid);
  const [others, propRecords, cases, events, noteDocs] = await Promise.all([
    section('relationships', [], () => rowsIn('entities', 'id', otherIds)),
    section('sources', [], () => rowsIn('source_records', 'id', propRows.map((p) => p.source_record_id))),
    section('cases', [], () => rowsIn('cases', 'id', caseItems.map((i) => i.case_id))),
    section('events', [], () => rowsIn('events', 'id', evidenceRows.map((e) => e.event_id))),
    section('documents', [], () => rowsIn('documents', 'id', noteRows.map((n) => n.document_id))),
  ]);
  const refs = objectRefs([entity, ...others]);
  const records = new Map([...ev.records, ...mapBy(propRecords)]);
  const refOf = (otherId: string | null | undefined): ObjectRef | null => (otherId ? refs.get(otherId) ?? null : null);
  const evidenceFor = (column: string, value: string) => evidenceRows.filter((e) => e[column] === value).flatMap((e) => (ev.refs.get(e.id) ? [ev.refs.get(e.id)!] : []));

  /* Eigenschaften */
  const traceability: Record<Basis, number> = { sourced: 0, manual: 0, ai: 0, unsourced: 0 };
  const statements = propRows.map((p): StatementValue & { key: string } => {
    const record = p.source_record_id ? records.get(p.source_record_id) : undefined;
    const source = record ? sourceRef(record) : null;
    const evidence = p.evidence_id ? ev.refs.get(p.evidence_id) ?? null : null;
    const basis = basisOf(p.origin ?? 'manual', source, evidence);
    traceability[basis]++;
    return {
      key: p.key, id: p.id, value: String(p.value ?? ''), validFrom: p.valid_from ?? null, validTo: p.valid_to ?? null,
      current: isCurrent(p.valid_from, p.valid_to, at), origin: p.origin ?? 'manual', basis, source, evidence, createdAt: p.created_at,
    };
  });

  /* Beziehungen */
  const relations = relRows.map((r): RelationView => {
    const direction = r.from_id === eid ? 'out' : 'in';
    const evidence = evidenceFor('relationship_id', r.id);
    const independent = independentCount(evidence);
    if (r.status !== 'rejected') traceability[r.origin === 'ai' && r.status !== 'confirmed' ? 'ai' : independent > 0 ? 'sourced' : r.origin === 'manual' ? 'manual' : 'unsourced']++;
    return {
      id: r.id, type: r.type, label: r.label ?? null, direction, other: refOf(direction === 'out' ? r.to_id : r.from_id),
      status: r.status, origin: r.origin ?? 'manual', confidence: r.confidence ?? null, rationale: r.rationale ?? null,
      validFrom: r.valid_from ?? null, validTo: r.valid_to ?? null, current: isCurrent(r.valid_from, r.valid_to, at),
      evidence, independent, unsupported: r.status === 'confirmed' && independent === 0, row: r,
    };
  }).sort((a, b) => Number(b.current) - Number(a.current) || (a.other?.name ?? '').localeCompare(b.other?.name ?? ''));
  const confirmed = relations.filter((r) => r.status === 'confirmed');
  // alles, was nicht ausdrücklich bestätigt oder verworfen ist, gilt als ungeprüft
  const proposed = relations.filter((r) => r.status !== 'confirmed' && r.status !== 'rejected');

  const claimViews = claims.map((c): ClaimView => {
    const role = c.subject_id === eid ? 'subject' : 'object';
    const evidence = evidenceFor('claim_id', c.id);
    return {
      id: c.id, predicate: c.predicate, value: c.value ?? null, object: refOf(role === 'subject' ? c.object_id : c.subject_id), role,
      status: c.status, origin: c.origin ?? 'manual', confidence: c.confidence ?? null, caseId: c.case_id ?? null,
      validFrom: c.valid_from ?? null, validTo: c.valid_to ?? null, evidence, independent: independentCount(evidence), row: c,
    };
  });

  /* Dokumente, Ereignisse, Meldungen aus den Fundstellen */
  const documents = new Map<string, ObjectFile['documents'][number]>();
  for (const e of ev.refs.values()) {
    if (e.documentId && !documents.has(e.documentId)) documents.set(e.documentId, { id: e.documentId, title: ev.documents.get(e.documentId)?.title ?? '', via: 'evidence', page: e.page, missing: !ev.documents.has(e.documentId) });
  }
  const noteDocById = mapBy(noteDocs);
  for (const n of noteRows) {
    if (n.document_id && !documents.has(n.document_id)) documents.set(n.document_id, { id: n.document_id, title: noteDocById.get(n.document_id)?.title ?? '', via: 'note', page: null, missing: !noteDocById.has(n.document_id) });
  }
  const eventById = mapBy(events);
  const eventIds = [...new Set(evidenceRows.map((e) => e.event_id as string | null).filter((x): x is string => !!x))];

  /* Verschmelzungen */
  const ownIds = externalIds(entity);
  const mergedById = mapBy(mergedRows);
  const mergeIds = [...new Set(mergeRows.flatMap((m) => [m.winner_id, m.loser_id]))].filter((x) => x !== eid && !mergedById.has(x));
  const mergeNames = mapBy(await section('merges', [], () => rowsIn('entities', 'id', mergeIds)));
  const merges = [...mapBy(mergeRows).values()].map((m): MergeRecord => {
    const role = m.winner_id === eid ? 'winner' : 'loser';
    const otherId = role === 'winner' ? m.loser_id : m.winner_id;
    const other = mergedById.get(otherId) ?? mergeNames.get(otherId);
    const otherIdsList: ExternalId[] = role === 'winner' && other && m.undone_at == null
      ? externalIds(other).filter((x) => !ownIds.some((o) => baseRegister(o.register) === baseRegister(x.register) && fold(o.value) === fold(x.value)))
      : [];
    return { mergeId: m.id, role, other: { id: otherId, name: other?.name ?? null }, at: m.at, undoneAt: m.undone_at ?? null, otherIds: otherIdsList };
  }).sort((a, b) => b.at - a.at);

  const sources = new Map<string, SourceRef>();
  for (const r of records.values()) sources.set(r.id, sourceRef(r));
  const aiSummary = typeof entity.ai_summary === 'string' && entity.ai_summary.trim() ? { text: entity.ai_summary.trim(), generatedByAi: true as const } : null;
  const caseById = mapBy(cases);
  const kindOf = (n: Row) => n.kind ?? 'note';

  return {
    id: eid, redirectedFrom, ref: refs.get(eid) ?? objectRef(entity),
    name: entity.name, type: entity.type, typeLabel: objectTypeLabel(entity.type),
    aliases: Array.isArray(entity.aliases_json) ? entity.aliases_json.filter((a: unknown): a is string => typeof a === 'string' && !!a.trim()) : [],
    description: entity.description ?? null, country: entity.country ?? null, lat: entity.lat ?? null, lon: entity.lon ?? null,
    externalIds: ownIds, origin: entity.origin ?? 'manual', createdAt: entity.created_at, updatedAt: entity.updated_at,
    properties: groupStatements(statements),
    organizations: confirmed.filter((r) => r.other && ORGANIZATION_TYPES.includes(r.other.type)),
    relationships: { confirmed, proposed, rejectedCount: relations.filter((r) => r.status === 'rejected').length },
    claims: claimViews,
    documents: [...documents.values()],
    events: eventIds.map((id) => {
      const e = eventById.get(id);
      return { id, title: e?.title ?? '', eventTime: e?.event_time ?? null, publishedAt: e?.published_at ?? null, firstSeenAt: e?.first_seen_at ?? null, sourceId: e?.source_id ?? null, missing: !e };
    }),
    articles: [...ev.articles.values()].map((a) => ({ id: a.id, title: a.title, publisher: a.publisher ?? null, publishedAt: a.published_at ?? null, url: a.url ?? null, clusterId: a.cluster_id ?? null })),
    evidence: evidenceFor('entity_id', eid),
    sources: [...sources.values()].sort((a, b) => (b.fetchedAt ?? 0) - (a.fetchedAt ?? 0)),
    history, merges,
    notes: noteRows.filter((n) => kindOf(n) === 'note'),
    assessments: noteRows.filter((n) => kindOf(n) === 'assessment'),
    hypotheses: noteRows.filter((n) => kindOf(n) === 'hypothesis'),
    openQuestions: noteRows.filter((n) => kindOf(n) === 'question' && !['answered', 'closed', 'done'].includes(n.status ?? '')),
    aiSummary, aiProposals: proposals,
    cases: caseItems.flatMap((i) => { const c = caseById.get(i.case_id); return c ? [{ id: c.id, caseNo: c.case_no, title: c.title, status: c.status }] : []; }),
    traceability,
    partial: [...new Map(partial.map((p) => [`${p.section}:${p.message}`, p])).values()],
  };
}
