/**
 * Widerspruchserkennung (Anforderung 23.6) zwischen mindestens zwei Dokumenten oder zwei Versionen eines Dokuments, als
 * strukturierte Ausgabe in einem eigenen Aufruf. Jeder Widerspruch hat zwei Zitate aus zwei verschiedenen Quellen; beide
 * werden gegen den gespeicherten Text geprüft und stehen in der Antwort nebeneinander (`a`, `b`). Gespeichert wird jeder
 * als offener Vorschlag `kind: 'contradiction'` in `ai_proposals` (der Bericht zeigt übernommene, siehe reports/build.ts).
 *
 *   const est = await estimateContradictions([idA, idB]);
 *   const r = await findContradictions([idA, idB], { confirm: est.scopeHash });
 */
import type { Row } from '@/core/contracts';
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { useSelection } from '@/core/store';
import { estimateTokens, type UsageRecord } from './budget';
import { cacheGet, cacheHas, cachePut } from './cache';
import { runStructured } from './client';
import { AiError, toAiError } from './errors';
import { assertAccess, type AiMode } from './models';
import { normalizeText } from './normalize';
import { systemBlocks } from './prompt';
import { docTextCache } from './quotes';
import { locatePassageQuote, type QuoteLocation } from './rag';
import { assertSendable, prepareTask, toDocRef, type DocRef, type PreparedTask, type TaskEstimate } from './task';
import type { ObjectSchema, Schema } from './validate';

export const CONTRADICTION_ASPECTS = ['time', 'amount', 'responsibility', 'description', 'location', 'event'] as const;
export type ContradictionAspect = (typeof CONTRADICTION_ASPECTS)[number];
export const ASPECT_LABEL: Record<ContradictionAspect, { de: string; en: string }> = {
  time: { de: 'Unterschiedliche Zeitangaben', en: 'Different dates or times' },
  amount: { de: 'Abweichende Geldbeträge', en: 'Diverging amounts' },
  responsibility: { de: 'Widersprüchliche Zuständigkeiten', en: 'Conflicting responsibilities' },
  description: { de: 'Veränderte Projektbeschreibung', en: 'Changed project description' },
  location: { de: 'Abweichende geografische Angaben', en: 'Diverging locations' },
  event: { de: 'Unterschiedliche Darstellung eines Ereignisses', en: 'Different accounts of an event' },
};

const side: Schema = {
  type: 'object', additionalProperties: false, required: ['passage', 'quote'],
  properties: {
    passage: { type: 'integer', minimum: 1, maximum: 10_000, description: 'Nummer des Abschnitts (Abschnitt N von M)' },
    quote: { type: 'string', maxLength: 600, description: 'wörtliches Zitat aus diesem Abschnitt, höchstens 300 Zeichen' },
  },
};
export const CONTRADICTIONS_SCHEMA: ObjectSchema = {
  type: 'object', additionalProperties: false, required: ['contradictions'],
  properties: {
    contradictions: {
      type: 'array', maxItems: 60,
      items: {
        type: 'object', additionalProperties: false, required: ['aspect', 'summary', 'a', 'b', 'rationale'],
        properties: {
          aspect: { type: 'string', enum: CONTRADICTION_ASPECTS, description: 'Art des Widerspruchs' },
          summary: { type: 'string', maxLength: 600, description: 'der Widerspruch in einem Satz' },
          a: side, b: side,
          rationale: { type: 'string', maxLength: 1000, description: 'warum beide Stellen denselben Sachverhalt verschieden darstellen' },
        },
      },
    },
  },
};
interface RawContradiction { aspect: ContradictionAspect; summary: string; a: { passage: number; quote: string }; b: { passage: number; quote: string }; rationale: string }

export const CONTRADICTIONS_VERSION = 'contradictions-1';
const INSTRUCTION = 'Finde in den vorstehenden Abschnitten Widersprüche zwischen verschiedenen Quellen oder Versionen nach dem Schema. Jede Seite des Widerspruchs mit wörtlichem Zitat und Abschnittsnummer.';
/** 48.000 Zeichen Dokumenttext für alle Dokumente zusammen, in geschätzten Tokens (siehe `DEFAULT_CONTEXT_TOKENS`) */
export const DEFAULT_CONTRADICTION_TOKENS = estimateTokens(48_000);

export interface ContradictionOptions {
  mode?: AiMode; pages?: number[]; contextTokens?: number; caseId?: string | null; force?: boolean; confirm?: string; signal?: AbortSignal;
}

function refsOf(ids: (string | DocRef)[]): DocRef[] {
  const refs = ids.map(toDocRef).filter((r) => typeof r.documentId === 'string' && r.documentId);
  const keys = new Set(refs.map((r) => `${r.documentId}@${r.version ?? ''}`));
  if (keys.size < 2) {
    throw new AiError('invalid_input', tr('Für den Vergleich braucht es mindestens zwei Dokumente oder zwei Versionen eines Dokuments.', 'The comparison needs at least two documents or two versions of a document.'));
  }
  return refs;
}

async function prepare(ids: (string | DocRef)[], o: ContradictionOptions): Promise<PreparedTask> {
  return prepareTask({
    task: 'contradictions', docs: refsOf(ids), mode: o.mode ?? 'standard', contextTokens: o.contextTokens ?? DEFAULT_CONTRADICTION_TOKENS, pages: o.pages,
    system: systemBlocks('contradictions'), instruction: INSTRUCTION, outputSchema: CONTRADICTIONS_SCHEMA, version: CONTRADICTIONS_VERSION,
  }, async (key) => !o.force && (await cacheHas(key)));
}

/** Umfang, Kosten und Sperren. Liest nur lokal und sendet nichts. */
export async function estimateContradictions(ids: (string | DocRef)[], o: Omit<ContradictionOptions, 'confirm' | 'signal'> = {}): Promise<TaskEstimate> {
  return (await prepare(ids, o)).estimate;
}

export interface Contradiction {
  /** Kennung in `ai_proposals` */
  id: string;
  aspect: ContradictionAspect; summary: string; rationale: string;
  /** die beiden Textstellen nebeneinander */
  a: QuoteLocation; b: QuoteLocation;
  /** beide Zitate stehen wörtlich in den gespeicherten Dokumenten */
  verified: boolean;
  isNew: boolean;
}
export interface ContradictionResult {
  status: 'done' | 'cached';
  contradictions: Contradiction[];
  /** verworfen, weil beide Zitate aus derselben Quelle stammen */
  sameSource: number;
  created: number; duplicates: number;
  usage: UsageRecord | null;
  estimate: TaskEstimate;
}

/**
 * Sucht Widersprüche. Ohne bestätigten Umfang wird nichts gesendet; ein vorliegendes Ergebnis für genau diesen Inhalt
 * wird ohne Anfrage wiederverwendet (außer `force`).
 */
export async function findContradictions(ids: (string | DocRef)[], o: ContradictionOptions = {}): Promise<ContradictionResult> {
  const p = await prepare(ids, o);
  let raw: RawContradiction[];
  let usage: UsageRecord | null = null;
  let status: ContradictionResult['status'] = 'done';
  const cached = !o.force ? await cacheGet<{ contradictions: RawContradiction[] }>(p.cacheKey) : null;
  if (cached && Array.isArray(cached.value.contradictions)) {
    raw = cached.value.contradictions;
    status = 'cached';
  } else {
    assertSendable(p, o.confirm);
    await assertAccess();
    try {
      const r = await runStructured<{ contradictions: RawContradiction[] }>({
        mode: o.mode ?? 'standard', purpose: 'contradictions', system: p.spec.system, messages: p.messages, outputSchema: CONTRADICTIONS_SCHEMA, signal: o.signal,
      });
      raw = r.data.contradictions;
      usage = r.result.usage;
      await cachePut(p.cacheKey, 'contradictions', r.result.model.id, { contradictions: raw, at: Date.now() });
    } catch (e) {
      throw toAiError(e);
    }
  }

  const caseId = o.caseId === undefined ? useSelection.getState().activeCaseId : o.caseId;
  const docs = docTextCache();
  const docIds = [...new Set(p.passages.map((x) => x.documentId))];
  const existing: Row[] = await rpc('repo.list', { table: 'ai_proposals', where: [['kind', '=', 'contradiction'], ['document_id', 'in', docIds]], limit: 5000 });
  const known = new Map<string, Row>(existing.map((r) => [String((r.payload_json as { dedupeKey?: string } | null)?.dedupeKey ?? ''), r]));
  const out: Contradiction[] = [];
  const seen = new Set<string>();
  let sameSource = 0, created = 0, duplicates = 0;
  for (const c of raw) {
    const pa = p.passages[c.a.passage - 1], pb = p.passages[c.b.passage - 1];
    if (pa && pb && pa.documentId === pb.documentId && pa.version === pb.version) { sameSource++; continue; }
    const [a, b] = await Promise.all([locatePassageQuote(p.passages, c.a.passage, c.a.quote, docs), locatePassageQuote(p.passages, c.b.passage, c.b.quote, docs)]);
    const verified = a.verified && b.verified;
    const key = ['contradiction', c.aspect, normalizeText(a.quote), normalizeText(b.quote)].join('|');
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    const prior = known.get(key);
    if (prior) {
      duplicates++;
      out.push({ id: prior.id, aspect: c.aspect, summary: c.summary, rationale: c.rationale, a, b, verified, isNew: false });
      continue;
    }
    const loc = (l: QuoteLocation) => ({ documentId: l.documentId, documentTitle: l.documentTitle, version: l.version, page: l.page, startChar: l.startChar, endChar: l.endChar, quote: l.quote, verified: l.verified, problem: l.problem, match: l.match });
    const row = await rpc('repo.upsert', {
      table: 'ai_proposals', actor: 'ai',
      row: {
        kind: 'contradiction', status: 'pending', case_id: caseId ?? null,
        document_id: a.documentId ?? pa?.documentId ?? null, page: a.page, quote: a.quote.slice(0, 2000), rationale: c.rationale.slice(0, 2000),
        payload_json: { origin: 'contradictions', aspect: c.aspect, summary: c.summary, a: loc(a), b: loc(b), verified, dedupeKey: key },
      },
    });
    created++;
    out.push({ id: row.id, aspect: c.aspect, summary: c.summary, rationale: c.rationale, a, b, verified, isNew: true });
  }
  if (created) bus.emit('data:changed', { table: 'ai_proposals' });
  return { status, contradictions: out, sameSource, created, duplicates, usage, estimate: p.estimate };
}
