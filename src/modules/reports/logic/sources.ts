/**
 * Quellenverzeichnis: macht aus Belegen, Meldungen und Ereignissen Einträge mit genauer Fundstelle und vergibt die Nummern in
 * der Reihenfolge der ersten Nennung. Gleiche Fundstelle (gleiches Dokument, gleiche Seite und Stelle, gleiche Adresse) erhält
 * dieselbe Nummer. Unabhängig sind Belege mit verschiedener Herkunft: gleichlautende Meldungen (`origin_key`, Meldungsgruppe)
 * und Stellen aus demselben Dokument zählen einmal (Anforderung 22, docs/ARCHITECTURE.md „Zeit, Vertrauen, Herkunft“).
 */
import type { Row } from '@/core/contracts';
import { registry } from '@/core/registry-store';
import type { CaseData } from './load';
import type { Sanitizer } from './sanitize';
import type { SourceEntry } from './types';

const QUOTE_CHARS = 280;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clip = (s: string, n: number) => {
  const chars = [...s];
  return chars.length > n ? `${chars.slice(0, n - 1).join('')}…` : s;
};

/** Datenquelle aus dem Register (Name, Lizenz); fehlt sie, bleibt die Kennung sichtbar */
function sourceInfo(sourceId: string | null | undefined): { name: string | null; license: string | null } {
  if (!sourceId) return { name: null, license: null };
  const def = registry.sources.get(sourceId);
  return { name: def ? def.name : sourceId, license: def ? [def.license, def.attribution].filter(Boolean).join(' · ') || null : null };
}

export class Citations {
  private entries: SourceEntry[] = [];
  private byKey = new Map<string, SourceEntry>();

  constructor(private data: CaseData, private clean: Sanitizer) {}

  get list(): SourceEntry[] { return this.entries; }

  private add(entry: Omit<SourceEntry, 'n'>): SourceEntry {
    const known = this.byKey.get(entry.key);
    if (known) return known;
    const full = { ...entry, n: this.entries.length + 1 };
    this.entries.push(full);
    this.byKey.set(entry.key, full);
    return full;
  }

  /** Beleg aus `evidence` → Eintrag mit Fundstelle */
  evidence(e: Row): SourceEntry {
    const { data, clean } = this;
    const doc = e.document_id ? data.documents.get(e.document_id) : undefined;
    const article = e.article_id ? data.articles.get(e.article_id) : undefined;
    const record = e.source_record_id ? data.records.get(e.source_record_id) : undefined;
    const event = e.event_id ? data.events.get(e.event_id) : undefined;
    const missing = !!((e.document_id && !doc) || (e.article_id && !article) || (e.source_record_id && !record));
    const quote = e.quote ? clip(clean.text(e.quote), QUOTE_CHARS) : null;
    const base = {
      quote, recordedAt: num(e.created_at), missing,
      documentId: null, fileName: null, version: null, page: null, startChar: null, endChar: null,
      publishedAt: null, fetchedAt: null, importedAt: null, license: null,
    };
    if (e.document_id) {
      const page = num(e.page), version = num(e.version) ?? num(doc?.current_version);
      return this.add({
        ...base, kind: 'document',
        key: `doc:${e.document_id}:${version ?? ''}:${page ?? ''}:${num(e.start_char) ?? ''}:${num(e.end_char) ?? ''}:${quote ?? ''}`,
        title: clean.text(doc?.title ?? doc?.file_name ?? '') || `Dokument ${e.document_id}`,
        publisher: null, url: clean.url(e.url), documentId: e.document_id, fileName: clean.maybe(doc?.file_name ?? null),
        version, page, startChar: num(e.start_char), endChar: num(e.end_char), importedAt: num(doc?.created_at),
        origin: `doc:${e.document_id}`, ref: { table: 'documents', id: e.document_id },
      });
    }
    if (e.article_id) {
      const a = article;
      return this.add({
        ...base, kind: 'article', key: `article:${e.article_id}:${quote ?? ''}`,
        title: clean.text(a?.title ?? '') || `Meldung ${e.article_id}`, publisher: clean.maybe(a?.publisher ?? null),
        url: clean.url(a?.url ?? e.url), publishedAt: a && a.published_at !== a.fetched_at ? num(a.published_at) : null, fetchedAt: num(a?.fetched_at),
        origin: e.origin_key ?? a?.cluster_id ?? `article:${e.article_id}`, ref: { table: 'news_articles', id: e.article_id },
      });
    }
    if (e.source_record_id) {
      const info = sourceInfo(record?.source_id);
      return this.add({
        ...base, kind: 'record', key: `record:${e.source_record_id}:${quote ?? ''}`,
        title: clean.text(record?.title ?? '') || `Datensatz ${clean.text(record?.native_id ?? e.source_record_id)}`, publisher: clean.maybe(info.name),
        url: clean.url(record?.url ?? e.url), publishedAt: num(record?.published_at), fetchedAt: num(record?.fetched_at), license: clean.maybe(info.license),
        origin: e.origin_key ?? record?.origin_key ?? `record:${e.source_record_id}`, ref: { table: 'source_records', id: e.source_record_id },
      });
    }
    if (e.event_id && event) return this.event(event, quote);
    const url = clean.url(e.url);
    if (url) {
      return this.add({
        ...base, kind: 'url', key: `url:${url}:${quote ?? ''}`, title: hostOf(url), publisher: null, url,
        origin: e.origin_key ?? `url:${url}`, ref: { table: 'evidence', id: e.id },
      });
    }
    return this.add({
      ...base, kind: 'none', key: `evidence:${e.id}`, title: quote ? 'Zitat ohne Fundstelle' : 'Beleg ohne Fundstelle', publisher: null, url: null,
      origin: e.origin_key ?? `evidence:${e.id}`, ref: { table: 'evidence', id: e.id },
    });
  }

  /** Gespeicherte Meldung als Quelle (Chronologie, Orte) */
  article(a: Row): SourceEntry {
    const { clean } = this;
    return this.add({
      kind: 'article', key: `article:${a.id}:`, title: clean.text(a.title) || `Meldung ${a.id}`, publisher: clean.maybe(a.publisher ?? null),
      url: clean.url(a.url), documentId: null, fileName: null, version: null, page: null, startChar: null, endChar: null, quote: null,
      publishedAt: a.published_at !== a.fetched_at ? num(a.published_at) : null, fetchedAt: num(a.fetched_at), importedAt: null, recordedAt: null,
      origin: a.cluster_id ?? `article:${a.id}`, license: null, missing: false, ref: { table: 'news_articles', id: a.id },
    });
  }

  /** Ereignis aus `events` oder einem abgelegten Kartenobjekt (`case_items.payload_json`) */
  event(ev: Row, quote: string | null = null): SourceEntry {
    const { clean } = this;
    const sourceId = ev.source_id ?? ev.sourceId ?? null;
    const info = sourceInfo(sourceId);
    const extra = (ev.props_json?.$ ?? {}) as Record<string, unknown>;
    return this.add({
      kind: 'event', key: `event:${ev.id}:${quote ?? ''}`, title: clean.text(ev.title) || `Ereignis ${ev.id}`,
      publisher: clean.maybe((typeof extra.sourceName === 'string' ? extra.sourceName : null) ?? ev.sourceName ?? info.name),
      url: clean.url(ev.url), documentId: null, fileName: null, version: null, page: null, startChar: null, endChar: null, quote,
      publishedAt: num(ev.published_at ?? ev.publishedAt), fetchedAt: num(ev.fetched_at ?? ev.fetchedAt), importedAt: null, recordedAt: null,
      origin: ev.group_key ?? ev.groupKey ?? `event:${ev.id}`, license: clean.maybe(info.license), missing: false, ref: { table: 'events', id: String(ev.id) },
    });
  }

  /** Abgelegtes Dokument ohne bestimmte Stelle */
  document(doc: Row): SourceEntry {
    const { clean } = this;
    return this.add({
      kind: 'document', key: `doc:${doc.id}:${doc.current_version ?? ''}::::`, title: clean.text(doc.title ?? doc.file_name) || `Dokument ${doc.id}`,
      publisher: null, url: null, documentId: doc.id, fileName: clean.maybe(doc.file_name ?? null), version: num(doc.current_version), page: null,
      startChar: null, endChar: null, quote: null, publishedAt: null, fetchedAt: null, importedAt: num(doc.created_at), recordedAt: null,
      origin: `doc:${doc.id}`, license: null, missing: false, ref: { table: 'documents', id: doc.id },
    });
  }

  /** Abgelegte Adresse (`case_items.kind = 'url'`) */
  link(url: string, label: string, addedAt: number | null): SourceEntry | null {
    const clean = this.clean.url(url);
    if (!clean) return null;
    return this.add({
      kind: 'url', key: `url:${clean}:`, title: this.clean.text(label) || hostOf(clean), publisher: null, url: clean, documentId: null, fileName: null,
      version: null, page: null, startChar: null, endChar: null, quote: null, publishedAt: null, fetchedAt: null, importedAt: null, recordedAt: addedAt,
      origin: `url:${clean}`, license: null, missing: false, ref: null,
    });
  }
}

export function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** Unabhängige Herkünfte einer Belegliste */
export const independentOf = (entries: SourceEntry[]) => new Set(entries.map((e) => e.origin ?? e.key)).size;
