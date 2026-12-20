/**
 * Fallakte (Anforderung 20): der Fall mit allem, was dazugehört. Fällt ein Teil aus, steht er in `partial`.
 * Quellen werden nach Herkunft gezählt: dieselbe Agenturmeldung in mehreren Blättern ist eine Herkunft.
 */
import type { CaseItemKind } from '@/core/actions';
import type { Row, TableName } from '@/core/contracts';
import { db } from '@/core/db';
import { registry } from '@/core/registry-store';
import type { Bi } from '@/core/types';
import { evidenceRefs, independentCount, rowsIn } from '@/modules/objects/logic/file';
import { objectRefs } from '@/modules/objects/logic/model';
import type { EvidenceRef, ObjectRef } from '@/modules/objects/logic/types';
import { CASE_ITEM_KINDS, caseSummary, type CaseSummary } from './cases';

export interface CaseItemView {
  id: string; kind: CaseItemKind | string; kindLabel: Bi;
  refId: string | null; label: string;
  /** mit abgelegter Inhalt (Kartenobjekt, Zustand einer Ansicht …) */
  payload: unknown;
  addedAt: number;
  /** der verknüpfte Eintrag, soweit er in der Datenbank liegt */
  target: Row | null;
  /** Der Verweis zeigt auf einen Eintrag, den es nicht mehr gibt (der abgelegte Inhalt bleibt). */
  missing: boolean;
}

export interface CaseSource {
  /** publisher: Verlag oder Sender · register: Datenquelle der App · document: importierte Datei · url: Verweis */
  kind: 'publisher' | 'register' | 'document' | 'url';
  key: string; name: string;
  /** Zahl der Einträge aus dieser Quelle im Fall */
  count: number;
  /** davon voneinander unabhängige (gleiche Herkunft zählt einmal) */
  independent: number;
  license: string | null;
  url: string | null;
  /** jüngster Stand (Veröffentlichung) und jüngster Abruf */
  publishedAt: number | null; fetchedAt: number | null;
}

export interface ActivityEntry {
  id: number; at: number;
  actor: 'user' | 'ai' | 'system' | string;
  action: string; table: string; rowId: string;
  label: string;
  undone: boolean;
}

export interface CaseClaim {
  id: string; predicate: string; value: string | null;
  subject: ObjectRef | null; object: ObjectRef | null;
  status: string; origin: string; confidence: number | null;
  evidence: EvidenceRef[]; independent: number;
  row: Row;
}

export interface CaseFile {
  id: string;
  summary: CaseSummary;
  row: Row;
  items: CaseItemView[];
  /** Fallobjekte nach Art */
  byKind: Record<string, CaseItemView[]>;
  objects: { item: CaseItemView; ref: ObjectRef }[];
  documents: CaseItemView[];
  articles: CaseItemView[];
  events: CaseItemView[];
  /** gespeicherte Kartenansichten: als Fallobjekt abgelegte und Kartenlayouts des Falls */
  mapViews: { items: CaseItemView[]; layouts: Row[] };
  graphViews: { items: CaseItemView[]; layouts: Row[] };
  searches: CaseItemView[];
  /** Orte: als Fallobjekt verknüpfte und dem Fall zugeordnete eigene Marker */
  locations: Row[];
  notes: Row[];
  hypotheses: Row[];
  questions: Row[];
  /** manuelle Einschätzungen, getrennt von belegten Aussagen */
  assessments: Row[];
  claims: CaseClaim[];
  sources: CaseSource[];
  conversations: Row[];
  reports: Row[];
  activity: ActivityEntry[];
  counts: Record<string, number>;
  partial: { section: string; message: string }[];
}

const TARGET_TABLE: Partial<Record<string, TableName>> = {
  entity: 'entities', document: 'documents', article: 'news_articles', event: 'events', location: 'locations', report: 'reports', conversation: 'ai_conversations',
};
const mapBy = (rows: Row[]) => new Map(rows.map((r) => [r.id as string, r]));
const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };

export const activityEntry = (r: Row): ActivityEntry => ({ id: r.id, at: r.at, actor: r.actor, action: r.action, table: r.table_name, rowId: r.row_id, label: r.label ?? '', undone: r.undone === 1 });

/** Aktivitätsprotokoll eines Falls aus dem Audit-Protokoll, neueste zuerst, seitenweise */
export async function caseActivity(caseId: string, opts: { limit?: number; offset?: number } = {}): Promise<ActivityEntry[]> {
  const rows = await db.list('audit_logs', { where: [['case_id', '=', caseId]], orderBy: [{ col: 'id', desc: true }], limit: opts.limit ?? 200, offset: opts.offset ?? 0 });
  return rows.map(activityEntry);
}

/** Quellen eines Falls: Verlage der Meldungen, Datenquellen der Ereignisse und Belege, Dokumente und Verweise */
export function collectSources(parts: { articles: Row[]; events: Row[]; documents: Row[]; urls: { url: string; label: string }[]; records: Row[] }): CaseSource[] {
  const out = new Map<string, CaseSource & { origins: Set<string> }>();
  const add = (kind: CaseSource['kind'], key: string, name: string, origin: string, p: Partial<CaseSource> = {}) => {
    const id = `${kind}:${key.toLowerCase()}`;
    const s = out.get(id) ?? { kind, key, name, count: 0, independent: 0, license: null, url: null, publishedAt: null, fetchedAt: null, origins: new Set<string>() };
    s.count++;
    s.origins.add(origin);
    s.license ??= p.license ?? null;
    s.url ??= p.url ?? null;
    s.publishedAt = Math.max(s.publishedAt ?? 0, p.publishedAt ?? 0) || null;
    s.fetchedAt = Math.max(s.fetchedAt ?? 0, p.fetchedAt ?? 0) || null;
    out.set(id, s);
  };
  for (const a of parts.articles) add('publisher', a.publisher ?? a.feed_id ?? 'unbekannt', a.publisher ?? a.feed_id ?? 'unbekannt', a.cluster_id ?? a.id, { publishedAt: a.published_at, fetchedAt: a.fetched_at });
  const register = (sourceId: string, origin: string, p: Partial<CaseSource>) => {
    const def = registry.sources.get(sourceId);
    add('register', sourceId, def?.name ?? sourceId, origin, { license: def?.license ?? null, url: def?.homepage ?? null, ...p });
  };
  for (const e of parts.events) register(e.source_id ?? 'unbekannt', e.group_key ?? e.id, { publishedAt: e.published_at ?? e.event_time, fetchedAt: e.fetched_at });
  for (const r of parts.records) register(r.source_id ?? 'unbekannt', r.origin_key ?? r.id, { publishedAt: r.published_at, fetchedAt: r.fetched_at });
  for (const d of parts.documents) add('document', d.id, d.title ?? d.file_name ?? d.id, d.sha256 ?? d.id, { fetchedAt: d.created_at });
  for (const u of parts.urls) add('url', hostOf(u.url), hostOf(u.url), u.url, { url: u.url });
  return [...out.values()].map(({ origins, ...s }) => ({ ...s, independent: origins.size })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Lädt die Fallakte. null = Fall nicht gefunden. Wirft nur, wenn der Fall selbst nicht lesbar ist. */
export async function loadCase(id: string, opts: { activityLimit?: number } = {}): Promise<CaseFile | null> {
  const row = await db.get('cases', id);
  if (!row) return null;
  const partial: CaseFile['partial'] = [];
  const section = async <T>(name: string, fallback: T, load: () => Promise<T>): Promise<T> => {
    try { return await load(); } catch (e) { partial.push({ section: name, message: e instanceof Error ? e.message : String(e) }); return fallback; }
  };
  const own = (table: TableName, name: string, order = 'updated_at') => section(name, [] as Row[], () => db.list(table, { where: [['case_id', '=', id]], orderBy: [{ col: order, desc: true }], limit: 10_000 }));

  const [itemRows, noteRows, claimRows, ownLocations, reports, conversations, graphLayouts, mapLayouts, activity] = await Promise.all([
    section('items', [] as Row[], () => db.list('case_items', { where: [['case_id', '=', id]], orderBy: [{ col: 'added_at', desc: true }], limit: 50_000 })),
    own('notes', 'notes'), own('claims', 'claims'), own('locations', 'locations'), own('reports', 'reports'), own('ai_conversations', 'conversations'),
    own('graph_layouts', 'graphViews'), own('map_layouts', 'mapViews'),
    section('activity', [] as ActivityEntry[], () => caseActivity(id, { limit: opts.activityLimit ?? 200 })),
  ]);

  /* verknüpfte Einträge je Art in einem Abruf */
  const targets = new Map<string, Map<string, Row>>();
  await Promise.all(Object.entries(TARGET_TABLE).map(async ([kind, table]) => {
    const ids = itemRows.filter((i) => i.kind === kind && i.ref_id).map((i) => i.ref_id as string);
    targets.set(kind, mapBy(await section('items', [] as Row[], () => rowsIn(table!, 'id', ids))));
  }));
  const items = itemRows.map((i): CaseItemView => {
    const target = i.ref_id ? targets.get(i.kind)?.get(i.ref_id) ?? null : null;
    return {
      id: i.id, kind: i.kind, kindLabel: CASE_ITEM_KINDS[i.kind as CaseItemKind] ?? { de: i.kind, en: i.kind }, refId: i.ref_id ?? null, label: i.label,
      payload: i.payload_json ?? null, addedAt: i.added_at, target,
      // Ereignisse werden samt Inhalt abgelegt, weil nicht jede Ebene speichert: Dort ist ein fehlender Eintrag kein Fehler
      missing: !!i.ref_id && !!TARGET_TABLE[i.kind] && !target && !(i.kind === 'event' && i.payload_json != null),
    };
  });
  const byKind: Record<string, CaseItemView[]> = {};
  for (const item of items) (byKind[item.kind] ??= []).push(item);
  const of = (kind: string) => byKind[kind] ?? [];

  /* Aussagen mit Fundstellen */
  const claimEvidence = await section('claims', [] as Row[], () => rowsIn('evidence', 'claim_id', claimRows.map((c) => c.id)));
  const empty = { refs: new Map<string, EvidenceRef>(), records: new Map<string, Row>(), documents: new Map<string, Row>(), articles: new Map<string, Row>() };
  const ev = await section('claims', empty, () => evidenceRefs(claimEvidence));
  const entityRows = [...(targets.get('entity')?.values() ?? [])];
  const claimEntities = await section('claims', [] as Row[], () => rowsIn('entities', 'id', claimRows.flatMap((c) => [c.subject_id, c.object_id]).filter((x) => x && !targets.get('entity')?.has(x))));
  const refs = objectRefs([...entityRows, ...claimEntities]);
  const claims = claimRows.map((c): CaseClaim => {
    const evidence = claimEvidence.filter((e) => e.claim_id === c.id).flatMap((e) => (ev.refs.get(e.id) ? [ev.refs.get(e.id)!] : []));
    return {
      id: c.id, predicate: c.predicate, value: c.value ?? null, subject: refs.get(c.subject_id) ?? null, object: refs.get(c.object_id) ?? null,
      status: c.status, origin: c.origin ?? 'manual', confidence: c.confidence ?? null, evidence, independent: independentCount(evidence), row: c,
    };
  });

  /* Quellen */
  const sources = collectSources({
    articles: [...new Map([...(targets.get('article')?.values() ?? []), ...ev.articles.values()].map((a) => [a.id, a])).values()],
    events: [...(targets.get('event')?.values() ?? [])],
    documents: [...new Map([...(targets.get('document')?.values() ?? []), ...ev.documents.values()].map((d) => [d.id, d])).values()],
    urls: of('url').flatMap((i) => (i.refId ? [{ url: i.refId, label: i.label }] : [])),
    records: [...ev.records.values()],
  });

  const linkedLocations = [...(targets.get('location')?.values() ?? [])];
  const linkedReports = [...(targets.get('report')?.values() ?? [])];
  const linkedConversations = [...(targets.get('conversation')?.values() ?? [])];
  const merge = (a: Row[], b: Row[]) => [...new Map([...a, ...b].map((r) => [r.id as string, r])).values()];
  const kindOf = (n: Row) => n.kind ?? 'note';
  const allReports = merge(reports, linkedReports);
  const allConversations = merge(conversations, linkedConversations);
  const allLocations = merge(ownLocations, linkedLocations);

  return {
    id, summary: caseSummary(row), row, items, byKind,
    objects: of('entity').flatMap((item) => (item.target ? [{ item, ref: refs.get(item.target.id)! }] : [])),
    documents: of('document'), articles: of('article'), events: of('event'),
    mapViews: { items: of('map_view'), layouts: mapLayouts }, graphViews: { items: of('graph_view'), layouts: graphLayouts },
    searches: of('search'), locations: allLocations,
    notes: noteRows.filter((n) => kindOf(n) === 'note'), hypotheses: noteRows.filter((n) => kindOf(n) === 'hypothesis'),
    questions: noteRows.filter((n) => kindOf(n) === 'question'), assessments: noteRows.filter((n) => kindOf(n) === 'assessment'),
    claims, sources, conversations: allConversations, reports: allReports, activity,
    counts: {
      items: items.length, objects: of('entity').length, documents: of('document').length, articles: of('article').length, events: of('event').length,
      mapViews: of('map_view').length + mapLayouts.length, graphViews: of('graph_view').length + graphLayouts.length, notes: noteRows.length,
      hypotheses: noteRows.filter((n) => kindOf(n) === 'hypothesis').length, claims: claims.length, sources: sources.length,
      conversations: allConversations.length, reports: allReports.length, missing: items.filter((i) => i.missing).length,
    },
    partial: [...new Map(partial.map((p) => [`${p.section}:${p.message}`, p])).values()],
  };
}
