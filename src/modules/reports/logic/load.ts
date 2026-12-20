/**
 * Liest eine Rechercheakte direkt über die Kern-Befehle (`repo.*`, `graph.case`). Keine Abhängigkeit vom Fallmodul, damit der
 * Bericht unabhängig davon entsteht. Alles in wenigen Abfragen je Tabelle; Kennungslisten werden in Stücken zu 500 abgefragt.
 */
import type { GraphData, Row, TableName, Where } from '@/core/contracts';
import { CoreError, rpc } from '@/core/rpc';

export interface CaseData {
  case: Row;
  items: Row[];
  notes: Row[];
  claims: Row[];
  locations: Row[];
  mapLayouts: Row[];
  graphLayouts: Row[];
  proposals: Row[];
  graph: GraphData;
  entities: Map<string, Row>;
  documents: Map<string, Row>;
  articles: Map<string, Row>;
  events: Map<string, Row>;
  records: Map<string, Row>;
  /** Belege zu Aussagen, Beziehungen, Objekten und Ereignissen der Akte */
  evidence: Row[];
}

const CHUNK = 500;
const LIMIT = 50_000;

const list = (table: TableName, where: Where[], orderBy?: { col: string; desc?: boolean }[]) =>
  rpc('repo.list', { table, where, ...(orderBy ? { orderBy } : {}), limit: LIMIT });

/** Zeilen, deren Spalte einen der Werte hat; leere Liste ohne Abfrage */
async function rowsIn(table: TableName, column: string, values: Iterable<string | null | undefined>): Promise<Row[]> {
  const ids = [...new Set([...values].filter((v): v is string => typeof v === 'string' && v !== ''))];
  const out: Row[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...await list(table, [[column, 'in', ids.slice(i, i + CHUNK)]]));
  return out;
}
const byId = (rows: Row[]) => new Map(rows.map((r) => [String(r.id), r]));

export class CaseNotFound extends Error {
  constructor(caseId: string) {
    super(`Fall ${caseId} nicht gefunden`);
    this.name = 'CaseNotFound';
  }
}

export async function loadCaseData(caseId: string): Promise<CaseData> {
  const kase = await rpc('repo.get', { table: 'cases', id: caseId });
  if (!kase) throw new CaseNotFound(caseId);
  const byCase: Where[] = [['case_id', '=', caseId]];
  const [items, notes, claims, locations, mapLayouts, graphLayouts, proposals, graph] = await Promise.all([
    list('case_items', byCase, [{ col: 'added_at' }]),
    list('notes', byCase, [{ col: 'created_at' }]),
    list('claims', byCase, [{ col: 'created_at' }]),
    list('locations', byCase, [{ col: 'created_at' }]),
    list('map_layouts', byCase, [{ col: 'created_at' }]),
    list('graph_layouts', byCase, [{ col: 'created_at' }]),
    list('ai_proposals', byCase, [{ col: 'created_at' }]),
    rpc('graph.case', { caseId }).catch((e: unknown) => {
      // Eine Akte ohne Objekte hat keinen Graphen; andere Fehler gelten
      if (e instanceof CoreError && e.code === 'not_found') return { nodes: [], edges: [], truncated: false } satisfies GraphData;
      throw e;
    }),
  ]);

  const ofKind = (kind: string) => items.filter((i) => i.kind === kind).map((i) => i.ref_id as string | null);
  // Objekte: Graph des Falls, Aussagen und abgelegte Objekte
  const entities = byId(graph.nodes);
  const wanted = [...ofKind('entity'), ...claims.flatMap((c) => [c.subject_id, c.object_id])].filter((id) => id && !entities.has(id));
  for (const r of await rowsIn('entities', 'id', wanted)) entities.set(r.id, r);
  // Verschmolzene Objekte zeigen den Gewinner
  const winners = [...entities.values()].map((e) => e.merged_into as string | null).filter((id) => id && !entities.has(id));
  for (const r of await rowsIn('entities', 'id', winners)) entities.set(r.id, r);

  const eventIds = ofKind('event');
  const evidence = dedupe([
    ...await rowsIn('evidence', 'claim_id', claims.map((c) => c.id)),
    ...await rowsIn('evidence', 'relationship_id', graph.edges.map((e) => e.id)),
    ...await rowsIn('evidence', 'entity_id', entities.keys()),
    ...await rowsIn('evidence', 'event_id', eventIds),
  ]);

  const [documents, articles, events, records] = await Promise.all([
    rowsIn('documents', 'id', [...ofKind('document'), ...evidence.map((e) => e.document_id)]).then(byId),
    rowsIn('news_articles', 'id', [...ofKind('article'), ...evidence.map((e) => e.article_id)]).then(byId),
    rowsIn('events', 'id', [...eventIds, ...evidence.map((e) => e.event_id)]).then(byId),
    rowsIn('source_records', 'id', evidence.map((e) => e.source_record_id)).then(byId),
  ]);
  return { case: kase, items, notes, claims, locations, mapLayouts, graphLayouts, proposals, graph, entities, documents, articles, events, records, evidence };
}

function dedupe(rows: Row[]): Row[] {
  const seen = new Set<string>();
  return rows.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
}
