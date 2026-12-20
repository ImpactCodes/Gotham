import type { Row, TableName } from '@/core/contracts';
import { db } from '@/core/db';

export interface EvidenceRef {
  id: string;
  /** document: Seite im Dokument öffnen · article/record/url: Link öffnen · none: nur Zitat */
  kind: 'document' | 'article' | 'record' | 'url' | 'none';
  title: string;
  quote: string | null;
  documentId: string | null; version: number | null; page: number | null;
  startChar: number | null; endChar: number | null;
  articleId: string | null;
  url: string | null;
  publisher: string | null;
  publishedAt: number | null; fetchedAt: number | null;
  /** gemeinsame Herkunft gleichlautender Meldungen */
  originKey: string | null;
  /** Der Verweis zeigt auf einen gelöschten Eintrag. */
  missing: boolean;
}
export interface EvidenceList { items: EvidenceRef[]; /** Unabhängige Quellen; gleiche Herkunft zählt einmal */ independent: number }

async function byId(table: TableName, rows: Row[], column: string): Promise<Map<string, Row>> {
  const ids = [...new Set(rows.map((r) => r[column] as string | null).filter((id) => id != null))];
  if (!ids.length) return new Map();
  const found = await db.list(table, { where: [['id', 'in', ids]], limit: ids.length });
  return new Map(found.map((r) => [r.id, r]));
}

async function load(column: 'relationship_id' | 'entity_id', id: string): Promise<EvidenceList> {
  const rows = await db.list('evidence', { where: [[column, '=', id]], orderBy: [{ col: 'created_at' }], limit: 1000 });
  const [documents, articles, records] = await Promise.all([
    byId('documents', rows, 'document_id'), byId('news_articles', rows, 'article_id'), byId('source_records', rows, 'source_record_id'),
  ]);
  const items = rows.map((r): EvidenceRef => {
    const doc = documents.get(r.document_id);
    const article = articles.get(r.article_id);
    const record = records.get(r.source_record_id);
    const url = r.url ?? article?.url ?? record?.url ?? null;
    return {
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
    };
  });
  const origins = new Set(items.map((e) => e.originKey ?? e.documentId ?? e.articleId ?? e.url ?? e.id));
  return { items, independent: origins.size };
}

/** Fundstellen einer Beziehung. Leere Liste = keine hinterlegt; Ladefehler werden geworfen. */
export const relationshipEvidence = (relationshipId: string) => load('relationship_id', relationshipId);
/** Fundstellen eines Objekts („Show Sources"). */
export const entityEvidence = (entityId: string) => load('entity_id', entityId);

/** Dokumente, in denen das Objekt oder eine seiner Beziehungen belegt ist („Related Documents"). */
export async function relatedDocuments(entityId: string): Promise<Row[]> {
  const [out, into] = await Promise.all((['from_id', 'to_id'] as const).map((col) =>
    db.list('relationships', { where: [[col, '=', entityId], ['status', '!=', 'rejected']], limit: 10_000 })));
  const relations = [...new Set([...out, ...into].map((r) => r.id as string))];
  const [direct, viaRelation] = await Promise.all([
    db.list('evidence', { where: [['entity_id', '=', entityId], ['document_id', 'notnull']], limit: 10_000 }),
    relations.length
      ? db.list('evidence', { where: [['relationship_id', 'in', relations.slice(0, 10_000)], ['document_id', 'notnull']], limit: 10_000 })
      : [],
  ]);
  return [...(await byId('documents', [...direct, ...viaRelation], 'document_id')).values()];
}
