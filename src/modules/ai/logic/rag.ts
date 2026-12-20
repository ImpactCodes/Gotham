/**
 * Lokales RAG (Anforderung 23.4). Abschnitte, Metadaten und Fundstellen liegen im Kern (`docs.search_chunks`: BM25,
 * je Abschnitt Dokument, Version, Seite und Zeichenbereich). Hier: Auswahl nach Relevanz innerhalb eines Kontextbudgets,
 * lokale Deduplizierung, Übergabe als Dokumentblöcke mit den nativen Citations des SDK und Rückführung jedes Zitats
 * auf Dokument, Version, Seite und Zeichenbereich samt Prüfung gegen den gespeicherten Text.
 *
 * Form der Übergabe (SDK-Typen `DocumentBlockParam`, `PlainTextSource`, `CitationsConfigParam`): je Abschnitt ein
 * `document`-Block mit `source: { type: 'text', media_type: 'text/plain', data }` und `citations: { enabled: true }`.
 * Laut `TextBlock.citations` liefert Klartext Zitate vom Typ `char_location` (`document_index`, `start_char_index`,
 * `end_char_index`, `cited_text`). `document_index` zählt die Dokumentblöcke der Anfrage; die Zuordnung hier verlässt sich
 * darauf nicht allein, sondern prüft `cited_text` immer gegen den Abschnitt und den gespeicherten Seitentext.
 */
import type { ContentBlock, DocumentBlockParam, MessageParam, TextCitation } from '@anthropic-ai/sdk/resources/messages';
import type { ChunkHit } from '@/core/contracts';
import { db } from '@/core/db';
import { rpc } from '@/core/rpc';
import { estimateTokens } from './budget';
import { scrub } from './errors';
import { cleanMeta } from './prompt';
import { docTextCache, findQuote, loadDocText, locateInDoc, MIN_QUOTE_CHARS, type DocText } from './quotes';
import { webSourceOf, type WebSearchCall, type WebSource } from './web';

export interface Passage {
  documentId: string; documentTitle: string; version: number;
  page: number; startChar: number; endChar: number;
  /** genauer Ausschnitt des gespeicherten Seitentexts */
  text: string;
  score: number;
  /** wie der Abschnitt ausgewählt wurde: Suchtreffer oder Dokumentanfang (keine Treffer zur Frage) */
  via: 'search' | 'lead';
  tokens: number;
}

export interface Selection {
  passages: Passage[];
  /** Zahl der Abschnitte, die der Kern geliefert hat */
  found: number;
  /** lokal entfernt: wortgleiche Abschnitte anderer Dokumente oder Versionen */
  duplicates: number;
  /** wegen des Kontextbudgets nicht gesendet */
  overBudget: number;
  chars: number; tokens: number;
  budgetTokens: number;
  /** Dokumente ohne durchsuchbaren Text (z. B. Bild ohne OCR) */
  withoutText: string[];
}

export interface RetrieveOptions {
  documentIds?: string[];
  caseId?: string;
  /** Kontextbudget in (geschätzten) Tokens; Standard `DEFAULT_CONTEXT_TOKENS` */
  budgetTokens?: number;
  /** so viele Abschnitte fragt die Suche höchstens an (1 bis 200) */
  limit?: number;
}
/**
 * Budgets für Dokumenttext, in Zeichen festgelegt und in geschätzte Tokens umgerechnet: Die Kalibrierung der Schätzung
 * (`CHARS_PER_TOKEN`, 19.12.2026) ändert so nur die angezeigte Tokenzahl, nicht die Menge des gesendeten Texts.
 * Standard für Fragen: 18.000 Zeichen (11.250 geschätzte Tokens); kleinstes Budget 600 Zeichen.
 */
export const DEFAULT_CONTEXT_TOKENS = estimateTokens(18_000);
export const MIN_CONTEXT_TOKENS = estimateTokens(600);

const sameText = (s: string) => s.replace(/\s+/g, ' ').trim();
const order = (a: Passage, b: Passage) => a.documentId.localeCompare(b.documentId) || a.page - b.page || a.startChar - b.startChar;

/** Überlappende oder aneinanderstoßende Abschnitte derselben Seite zu einem zusammenfassen (der Kern schneidet mit Überlappung). */
export function mergePassages(list: Passage[]): Passage[] {
  const out: Passage[] = [];
  for (const p of [...list].sort(order)) {
    const last = out.at(-1);
    if (last && last.documentId === p.documentId && last.version === p.version && last.page === p.page && p.startChar <= last.endChar) {
      if (p.endChar > last.endChar) {
        last.text += p.text.slice(last.endChar - p.startChar);
        last.endChar = p.endChar;
      }
      last.score = Math.max(last.score, p.score);
      last.tokens = estimateTokens(last.text);
      if (p.via === 'search') last.via = 'search';
    } else out.push({ ...p });
  }
  return out;
}

const toPassage = (h: ChunkHit): Passage => ({
  documentId: h.documentId, documentTitle: h.documentTitle, version: h.version, page: h.page, startChar: h.startChar, endChar: h.endChar,
  text: h.text, score: h.score, via: 'search', tokens: estimateTokens(h.text),
});

/** Abschnitte vom Dokumentanfang, wenn die Frage keine Treffer hat („Fasse zusammen“). Schneidet an Absatz- oder Satzgrenzen. */
export function leadPassages(doc: DocText, budgetTokens: number, size = 1200): Passage[] {
  const out: Passage[] = [];
  let left = budgetTokens;
  for (const page of doc.pages) {
    let start = 0;
    while (start < page.text.length && left > 0) {
      while (start < page.text.length && /\s/.test(page.text[start])) start++;
      if (start >= page.text.length) break;
      let end = Math.min(page.text.length, start + size);
      if (end < page.text.length) {
        const window = page.text.slice(start, end);
        const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('. '), window.lastIndexOf('\n'));
        if (cut > size / 2) end = start + cut + 1;
      }
      const text = page.text.slice(start, end).replace(/\s+$/, '');
      const tokens = estimateTokens(text);
      if (tokens > left && out.length) return out;
      out.push({ documentId: doc.documentId, documentTitle: doc.title, version: doc.version, page: page.page, startChar: start, endChar: start + text.length, text, score: 0, via: 'lead', tokens });
      left -= tokens;
      start = end;
    }
    if (left <= 0) break;
  }
  return out;
}

/**
 * Sucht die relevanten Abschnitte zur Frage und wählt innerhalb des Budgets aus. Reihenfolge der Auswahl: Relevanz;
 * Reihenfolge der Ausgabe: Dokument, Seite, Position (stabil, damit der Kontext als Cache-Präfix wiederverwendbar ist).
 */
export async function retrieve(question: string, opts: RetrieveOptions = {}): Promise<Selection> {
  const budgetTokens = Math.max(MIN_CONTEXT_TOKENS, opts.budgetTokens ?? DEFAULT_CONTEXT_TOKENS);
  const documentIds = opts.documentIds?.length ? [...new Set(opts.documentIds)] : undefined;
  const limit = Math.max(1, Math.min(200, opts.limit ?? 40));
  const hits = question.trim() ? await rpc('docs.search_chunks', { text: question, documentIds, caseId: opts.caseId, limit }) : [];

  // wortgleiche Abschnitte (dasselbe Schreiben in zwei Akten) nur einmal senden: der beste bleibt
  const seen = new Set<string>();
  let duplicates = 0;
  const unique: Passage[] = [];
  for (const h of [...hits].sort((a, b) => b.score - a.score)) {
    const key = sameText(h.text);
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    unique.push(toPassage(h));
  }
  let candidates = mergePassages(unique).sort((a, b) => b.score - a.score);

  // ausgewählte Dokumente ohne Treffer: vom Anfang lesen, damit „diese Dokumente“ nie leer bleibt
  const withoutText: string[] = [];
  if (documentIds) {
    const missing = documentIds.filter((id) => !candidates.some((p) => p.documentId === id));
    const share = Math.floor(budgetTokens / Math.max(1, documentIds.length));
    for (const id of missing) {
      const doc = await loadDocText(id);
      const lead = doc ? leadPassages(doc, share) : [];
      if (!lead.length) withoutText.push(id);
      candidates = [...candidates, ...lead];
    }
  }

  const chosen: Passage[] = [];
  let tokens = 0, overBudget = 0;
  for (const p of candidates) {
    if (tokens + p.tokens > budgetTokens && chosen.length) { overBudget++; continue; }
    chosen.push(p);
    tokens += p.tokens;
  }
  const passages = chosen.sort(order);
  return { passages, found: hits.length, duplicates, overBudget, chars: passages.reduce((n, p) => n + p.text.length, 0), tokens, budgetTokens, withoutText };
}

/* ── Übergabe an die API ──────────────────────────────────────────────── */
/**
 * Dokumentblöcke, einer je Abschnitt, Text unverändert (`source.type: 'text'`). Titel und Seitenangabe sind Daten des
 * Blocks, kein Anweisungstext. `citations: true` schaltet die nativen Zitate ein; für strukturierte Ausgabe muss es aus
 * bleiben (Referenz: Zitate und `output_config.format` im selben Aufruf ergeben HTTP 400). Eine eigene Cache-Marke braucht
 * es nicht: In Unterhaltungen setzt `client.ts` die automatische Marke hinter den Verlauf.
 */
export function documentBlocks(passages: Passage[], opts: { citations?: boolean } = {}): DocumentBlockParam[] {
  const citations = opts.citations ?? true;
  return passages.map((p, i) => ({
    type: 'document' as const,
    source: { type: 'text' as const, media_type: 'text/plain' as const, data: p.text },
    title: cleanMeta(`${p.documentTitle} (Seite ${p.page})`, 240),
    context: `Abschnitt ${i + 1} von ${passages.length}; Version ${p.version}; Seite ${p.page}; Zeichen ${p.startChar} bis ${p.endChar}`,
    ...(citations ? { citations: { enabled: true } } : {}),
  }));
}

/** Zahl der Dokumentblöcke in einer Nachrichtenfolge, in Sendereihenfolge (auch in Werkzeugergebnissen) */
export function countDocumentBlocks(messages: MessageParam[]): number {
  let n = 0;
  for (const m of messages) {
    if (typeof m.content === 'string') continue;
    for (const b of m.content) {
      if (b.type === 'document') n++;
      else if (b.type === 'tool_result' && Array.isArray(b.content)) n += b.content.filter((c) => c.type === 'document').length;
    }
  }
  return n;
}

/* ── Zitate zurückführen ──────────────────────────────────────────────── */
export interface SourceRef {
  /** laufende Nummer in der Antwort, ab 1 */
  n: number;
  documentId: string | null; documentTitle: string | null; version: number | null;
  page: number | null; startChar: number | null; endChar: number | null;
  /** Wortlaut: bei geprüften Zitaten aus dem gespeicherten Text, sonst die Angabe des Modells */
  quote: string;
  /** true: steht wörtlich im gespeicherten Dokument an der angegebenen Stelle */
  verified: boolean;
  match: 'exact' | 'normalized' | 'none';
  /** Grund, wenn ungeprüft */
  problem: null | 'not_in_passage' | 'not_in_document' | 'unknown_document' | 'document_missing' | 'unsupported_citation';
}

export interface AnswerSegment {
  text: string;
  /** Nummern der Dokumentquellen (`sources[n-1]`) */
  refs: number[];
  /** Nummern der Webquellen (`webSources[n-1]`), eigene Zählung; fehlt ohne Websuche */
  webRefs?: number[];
}
export interface CitedAnswer {
  /** Antworttext in Stücken; `refs` nennt die Quellenverweise, die das Stück stützen */
  segments: AnswerSegment[];
  text: string;
  sources: SourceRef[];
  verified: number; unverified: number;
  /** Zitate aus der Websuche (`web_search_result_location`): immer Webquelle, nie lokal geprüft, nie direkt ein Beleg */
  webSources: WebSource[];
}

const unverified = (n: number, quote: string, problem: SourceRef['problem'], p?: Passage): SourceRef => ({
  n, documentId: p?.documentId ?? null, documentTitle: p?.documentTitle ?? null, version: p?.version ?? null, page: p?.page ?? null,
  startChar: null, endChar: null, quote: scrub(quote), verified: false, match: 'none', problem,
});

/**
 * Führt ein natives Zitat auf die lokale Fundstelle zurück. `passages` sind die gesendeten Abschnitte in der Reihenfolge
 * ihrer Dokumentblöcke über die ganze Anfrage (`document_index`).
 */
export async function resolveCitation(c: TextCitation, passages: Passage[], n: number, docs = docTextCache()): Promise<SourceRef> {
  if (c.type !== 'char_location' && c.type !== 'content_block_location' && c.type !== 'page_location') {
    return unverified(n, 'cited_text' in c ? String(c.cited_text ?? '') : '', 'unsupported_citation');
  }
  const cited = c.cited_text ?? '';
  let passage: Passage | undefined = passages[c.document_index];
  // Zuerst der genannte Zeichenbereich selbst: steht dort wörtlich das Zitat?
  let inPassage: ReturnType<typeof findQuote> = null;
  if (passage && c.type === 'char_location' && cited.trim().length >= MIN_QUOTE_CHARS
    && passage.text.slice(c.start_char_index, c.end_char_index) === cited) {
    inPassage = { start: c.start_char_index, end: c.end_char_index, match: 'exact' };
  }
  inPassage ??= passage ? findQuote(passage.text, cited, c.type === 'char_location' ? c.start_char_index : undefined) : null;
  if (!inPassage) {
    // Index passt nicht zum Wortlaut: nur übernehmen, wenn genau ein gesendeter Abschnitt das Zitat enthält
    const holders = passages.filter((p) => findQuote(p.text, cited));
    if (holders.length === 1) { passage = holders[0]; inPassage = findQuote(passage.text, cited); }
  }
  if (!passage) return unverified(n, cited, 'unknown_document');
  if (!inPassage) return unverified(n, cited, 'not_in_passage', passage);
  const doc = await docs(passage.documentId, passage.version);
  if (!doc) return unverified(n, cited, 'document_missing', passage);
  const loc = locateInDoc(doc, cited, { page: passage.page, near: passage.startChar + inPassage.start });
  if (!loc) return unverified(n, cited, 'not_in_document', passage);
  return {
    n, documentId: loc.documentId, documentTitle: loc.documentTitle, version: loc.version, page: loc.page, startChar: loc.startChar, endChar: loc.endChar,
    quote: loc.quote, verified: true, match: loc.match, problem: null,
  };
}

/** Fundstelle eines Zitats, das ein Modell in strukturierter Ausgabe mit Abschnittsnummer nennt */
export interface QuoteLocation {
  verified: boolean;
  problem: null | 'unknown_passage' | 'not_in_passage' | 'not_in_document' | 'document_missing';
  documentId: string | null; documentTitle: string | null; version: number | null;
  page: number | null; startChar: number | null; endChar: number | null;
  /** geprüft: Wortlaut aus dem gespeicherten Text; sonst die Angabe des Modells */
  quote: string;
  match: 'exact' | 'normalized' | 'none';
}

/**
 * Prüft ein Zitat aus Abschnitt `passageNo` (ab 1, wie im Kontext der Dokumentblöcke) gegen den gesendeten Abschnitt und den
 * gespeicherten Seitentext. Nur ein wörtlich gefundenes Zitat gilt als belegt; alles andere ist „unbelegt“ mit Grund.
 */
export async function locatePassageQuote(passages: Passage[], passageNo: number, quote: string, docs = docTextCache()): Promise<QuoteLocation> {
  const passage = Number.isInteger(passageNo) ? passages[passageNo - 1] : undefined;
  const base = (problem: QuoteLocation['problem'], p?: Passage): QuoteLocation => ({
    verified: false, problem, documentId: p?.documentId ?? null, documentTitle: p?.documentTitle ?? null, version: p?.version ?? null, page: p?.page ?? null,
    startChar: null, endChar: null, quote: scrub(quote), match: 'none',
  });
  if (!passage) return base('unknown_passage');
  const inPassage = findQuote(passage.text, quote);
  if (!inPassage) return base('not_in_passage', passage);
  const doc = await docs(passage.documentId, passage.version);
  if (!doc) return base('document_missing', passage);
  const loc = locateInDoc(doc, quote, { page: passage.page, near: passage.startChar + inPassage.start });
  if (!loc) return base('not_in_document', passage);
  return {
    verified: true, problem: null, documentId: loc.documentId, documentTitle: loc.documentTitle, version: loc.version, page: loc.page,
    startChar: loc.startChar, endChar: loc.endChar, quote: loc.quote, match: loc.match,
  };
}

/**
 * Antwort mit Zitaten: jedes Dokumentzitat geprüft und nummeriert, gleiche Fundstellen nur einmal. Webzitate
 * (`web_search_result_location`) bekommen eine eigene Zählung als Webquellen mit URL, Titel und Abrufzeit (aus `webCalls`, den
 * Suchen der laufenden Frage); sie sind keine geprüften Belege und erscheinen nie unter den Dokumentquellen.
 */
export async function citedAnswer(content: ContentBlock[], passages: Passage[], webCalls: readonly WebSearchCall[] = []): Promise<CitedAnswer> {
  const docs = docTextCache();
  const sources: SourceRef[] = [];
  const webSources: WebSource[] = [];
  const segments: AnswerSegment[] = [];
  const keyOf = (r: SourceRef) => (r.verified ? `${r.documentId}@${r.version}:${r.page}:${r.startChar}-${r.endChar}` : `?${r.documentId}:${r.quote}`);
  const byKey = new Map<string, number>();
  const byWebKey = new Map<string, number>();
  for (const block of content) {
    if (block.type !== 'text') continue;
    const refs: number[] = [];
    const webRefs: number[] = [];
    for (const c of block.citations ?? []) {
      if (c.type === 'web_search_result_location') {
        const src = webSourceOf(c, webSources.length + 1, webCalls);
        const key = `${src.rawUrl}\n${src.citedText}`;
        let n = byWebKey.get(key);
        if (n == null) { webSources.push(src); n = src.n; byWebKey.set(key, n); }
        if (!webRefs.includes(n)) webRefs.push(n);
        continue;
      }
      const ref = await resolveCitation(c, passages, sources.length + 1, docs);
      const key = keyOf(ref);
      let n = byKey.get(key);
      if (n == null) { sources.push(ref); n = ref.n; byKey.set(key, n); }
      if (!refs.includes(n)) refs.push(n);
    }
    segments.push({ text: scrub(block.text), refs, ...(webRefs.length ? { webRefs } : {}) });
  }
  const verified = sources.filter((s) => s.verified).length;
  return { segments, text: segments.map((s) => s.text).join(''), sources, verified, unverified: sources.length - verified, webSources };
}

/* ── Beleg speichern ──────────────────────────────────────────────────── */
export interface EvidenceTarget { claimId?: string; relationshipId?: string; entityId?: string; eventId?: string }
export type EvidenceOutcome = { status: 'saved'; id: string } | { status: 'refused'; reason: 'unverified' | 'no_target' };

/**
 * Speichert einen Quellenverweis als Fundstelle (`evidence`). Nur geprüfte Zitate werden Belege; ein ungeprüftes wird
 * abgewiesen. Geschrieben wird als Handlung des Nutzers (er hat den Verweis übernommen).
 */
export async function saveAsEvidence(ref: SourceRef, target: EvidenceTarget, group?: string): Promise<EvidenceOutcome> {
  if (!ref.verified || !ref.documentId || ref.page == null || ref.startChar == null || ref.endChar == null) return { status: 'refused', reason: 'unverified' };
  if (!target.claimId && !target.relationshipId && !target.entityId) return { status: 'refused', reason: 'no_target' };
  const row = await db.save<{ id: string }>('evidence', {
    claim_id: target.claimId ?? null, relationship_id: target.relationshipId ?? null, entity_id: target.entityId ?? null, event_id: target.eventId ?? null,
    document_id: ref.documentId, version: ref.version, page: ref.page, start_char: ref.startChar, end_char: ref.endChar, quote: ref.quote,
  }, { actor: 'user', group });
  return { status: 'saved', id: row.id };
}
