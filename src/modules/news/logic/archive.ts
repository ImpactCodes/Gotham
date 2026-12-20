/**
 * Archivabfrage: gespeicherte Artikel nach Zeitraum, Bereich, Region, Kategorie und Quelle, mit Volltextsuche des Kerns und
 * Blättern. Jede Zeile ist ein Artikel (keine Gruppe). Die Reihenfolge ist fest, damit Seiten lückenlos aneinanderpassen:
 * ohne Suchtext neueste zuerst, bei gleicher Zeit nach Kennung; mit Suchtext in der Rangfolge des Kerns.
 */
import type { Where } from '@/core/contracts';
import { db } from '@/core/db';
import { rpc } from '@/core/rpc';
import { getSetting } from '@/core/settings';
import { present } from './query';
import type { ArticleRow, NewsArticle, NewsScope } from './types';

export interface ArchiveQuery {
  /** Suchsprache des Kerns (Wörter, "Phrase", OR, -wort …); leer = alle Artikel */
  text?: string;
  /** Veröffentlichungszeit in Epoch-ms; `to` ausschließlich. Undatierte Artikel zählen mit ihrem Abrufzeitpunkt. */
  from?: number; to?: number;
  scope?: NewsScope;
  /** Bundesland des Feeds (Spalte `region`, siehe `NewsArticle.feedOrigin`) */
  region?: string;
  categories?: string[];
  publishers?: string[];
  /** Beginn der Seite (Standard 0) */
  offset?: number;
  /** Seitengröße, Standard 200, höchstens 500 */
  limit?: number;
}

export interface ArchivePage {
  rows: NewsArticle[];
  /**
   * Zahl aller passenden Artikel. Mit Suchtext und weiteren Filtern (Bereich, Region, Kategorie, Quelle) unbekannt (null),
   * weil der Kern diese Filter bei der Suche nicht kennt.
   */
  total: number | null;
  /** `offset` der nächsten Seite; null = keine weitere */
  next: number | null;
  /** Fundstellen je Artikel bei Suchtext, Treffer zwischen \u0001 und \u0002 */
  snippets: Record<string, string>;
  /** Davon nur unscharf passende Treffer (Vorschläge für Tippfehler, nur auf der ersten Seite) */
  fuzzy: number;
}

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;

function whereOf(q: ArchiveQuery): Where[] {
  const where: Where[] = [];
  if (q.from != null && Number.isFinite(q.from)) where.push(['published_at', '>=', q.from]);
  if (q.to != null && Number.isFinite(q.to)) where.push(['published_at', '<', q.to]);
  if (q.scope) where.push(['scope', '=', q.scope]);
  if (q.region) where.push(['region', '=', q.region]);
  if (q.categories?.length) where.push(['category', 'in', q.categories]);
  if (q.publishers?.length) where.push(['publisher', 'in', q.publishers]);
  return where;
}

/** Eine Seite des Archivs. Wirft, wenn Kern oder Datenbank nicht antworten; eine leere Seite heißt „keine Treffer“. */
export async function queryArchive(q: ArchiveQuery, now = Date.now()): Promise<ArchivePage> {
  const offset = Math.max(0, Math.floor(q.offset ?? 0));
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(q.limit ?? DEFAULT_LIMIT)));
  const where = whereOf(q);
  const text = q.text?.trim() ?? '';

  if (!text) {
    // Eine Zeile mehr zeigt, ob es weitergeht, ohne eine zweite Zählung
    const [rows, total] = await Promise.all([
      db.list<ArticleRow>('news_articles', { where, orderBy: [{ col: 'published_at', desc: true }, { col: 'id' }], limit: limit + 1, offset }),
      db.count('news_articles', where),
    ]);
    return { rows: rows.slice(0, limit).map((r) => present(r, now)), total, next: rows.length > limit ? offset + limit : null, snippets: {}, fuzzy: 0 };
  }

  const res = await rpc('search.query', {
    text, kinds: ['article'], limit, offset, after: q.from, before: q.to, fuzzy: getSetting('search.fuzzy'), includeAi: false,
    tzOffsetMin: -new Date(now).getTimezoneOffset(),
  });
  const hits = res.hits.filter((h) => h.kind === 'article');
  const exact = hits.filter((h) => !h.fuzzy).length;
  const ids = hits.map((h) => h.refId);
  const found = ids.length ? await db.list<ArticleRow>('news_articles', { where: [['id', 'in', ids], ...where], limit: ids.length }) : [];
  const byId = new Map(found.map((r) => [r.id, r]));
  const rows = ids.flatMap((id) => byId.get(id) ?? []);
  const narrowed = where.some(([col]) => col !== 'published_at');
  return {
    rows: rows.map((r) => present(r, now)),
    total: narrowed ? null : res.total + res.fuzzyTotal,
    // Unscharfe Treffer gibt es nur auf der ersten Seite; weitergeblättert wird über die genauen
    next: offset + exact < res.total && exact > 0 ? offset + exact : null,
    snippets: Object.fromEntries(hits.filter((h) => byId.has(h.refId)).map((h) => [h.refId, h.snippet])),
    fuzzy: hits.filter((h) => h.fuzzy && byId.has(h.refId)).length,
  };
}
