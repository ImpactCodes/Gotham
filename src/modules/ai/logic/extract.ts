/**
 * Automatische Datenextraktion (Anforderung 23.5) als strukturierte Ausgabe in einem eigenen Aufruf (`output_config.format`,
 * ohne Zitate im selben Aufruf). Jeder Fund nennt Abschnitt, wörtliches Zitat und Begründung; das Zitat wird gegen den
 * gespeicherten Text geprüft. Ergebnisse landen ausschließlich als offene Vorschläge in `ai_proposals` (nie im Bestand),
 * auch unbelegte, dann mit `verified: false` und Grund. Übernehmen oder verwerfen: `proposals.ts`.
 *
 *   const est = await estimateExtraction(docId);               // lokal: Umfang, Kosten, Sperren
 *   const r = await extractEntities(docId, { confirm: est.scopeHash });
 */
import type { Row } from '@/core/contracts';
import { bus } from '@/core/bus';
import { rpc } from '@/core/rpc';
import { getSetting } from '@/core/settings';
import { useSelection } from '@/core/store';
import { normalizeText } from './normalize';
import { cacheGet, cacheHas, cachePut } from './cache';
import { runStructured } from './client';
import { toAiError } from './errors';
import { assertAccess, type AiMode } from './models';
import { systemBlocks } from './prompt';
import { docTextCache } from './quotes';
import { locatePassageQuote, type QuoteLocation } from './rag';
import { assertSendable, prepareTask, type DocRef, type PreparedTask, type TaskEstimate, toDocRef } from './task';
import { RELATION_TYPES } from './tools';
import { estimateTokens, type UsageRecord } from './budget';
import type { ObjectSchema, Schema } from './validate';

export const EXTRACT_CATEGORIES = ['organization', 'company', 'authority', 'place', 'project', 'event', 'date', 'amount', 'contract', 'responsibility', 'relationship'] as const;
export type ExtractCategory = (typeof EXTRACT_CATEGORIES)[number];
/** Art des Vorschlags in `ai_proposals.kind` */
export type ProposalKind = 'entity' | 'relationship' | 'event' | 'fact' | 'contradiction';
/** Kategorie → Vorschlagsart und Objekttyp (`OBJECT_TYPES` des Graphmoduls) */
export const CATEGORY_KIND: Record<ExtractCategory, { kind: ProposalKind; entityType?: string }> = {
  organization: { kind: 'entity', entityType: 'organization' }, company: { kind: 'entity', entityType: 'company' },
  authority: { kind: 'entity', entityType: 'authority' }, place: { kind: 'entity', entityType: 'place' },
  project: { kind: 'entity', entityType: 'project' }, contract: { kind: 'entity', entityType: 'contract' },
  event: { kind: 'event' }, date: { kind: 'fact' }, amount: { kind: 'fact' }, responsibility: { kind: 'fact' },
  relationship: { kind: 'relationship' },
};

const str = (maxLength: number, description: string): Schema => ({ type: 'string', maxLength, description });
/** Schema der Antwort. Bewusst großzügig: Ein einzelner schlechter Eintrag soll nicht das ganze Ergebnis ungültig machen. */
export const FINDINGS_SCHEMA: ObjectSchema = {
  type: 'object', additionalProperties: false, required: ['findings'],
  properties: {
    findings: {
      type: 'array', maxItems: 120, description: 'Funde, höchstens 120',
      items: {
        type: 'object', additionalProperties: false, required: ['category', 'name', 'quote', 'passage', 'rationale'],
        properties: {
          category: { type: 'string', enum: EXTRACT_CATEGORIES, description: 'Art des Fundes' },
          name: str(300, 'Bezeichnung (Name, Datum, Betrag, Zuständigkeit) wie im Text'),
          value: str(200, 'normierter Wert, falls sinnvoll: Datum als JJJJ-MM-TT, Betrag als Zahl mit Währung (z. B. "1250000 EUR")'),
          country: { type: 'string', pattern: '^[A-Z]{2}$', description: 'Land als ISO-3166-Code, nur wenn im Text eindeutig' },
          from: str(300, 'nur bei relationship: Bezeichnung des Ausgangsobjekts'),
          to: str(300, 'nur bei relationship: Bezeichnung des Zielobjekts'),
          relation: { type: 'string', enum: RELATION_TYPES, description: 'nur bei relationship: Art der Beziehung' },
          quote: str(600, 'wörtliches Zitat aus dem Abschnitt, Zeichen für Zeichen, höchstens 300 Zeichen'),
          passage: { type: 'integer', minimum: 1, maximum: 10_000, description: 'Nummer des Abschnitts (Abschnitt N von M)' },
          rationale: str(800, 'kurze, nachvollziehbare Begründung'),
        },
      },
    },
  },
};
export interface RawFinding {
  category: ExtractCategory; name: string; value?: string; country?: string; from?: string; to?: string; relation?: string;
  quote: string; passage: number; rationale: string;
}

export const EXTRACT_VERSION = 'extract-1';
const INSTRUCTION = 'Extrahiere aus den vorstehenden Abschnitten alle Funde nach dem Schema. Nur was im Text steht; jedes Zitat wörtlich.';

export interface ExtractOptions {
  version?: number;
  mode?: AiMode;
  /** nur diese Seiten */
  pages?: number[];
  /** Budget für Dokumenttext in geschätzten Tokens (Standard `DEFAULT_EXTRACT_TOKENS`) */
  contextTokens?: number;
  /** Fall, dem die Vorschläge zugeordnet werden (Standard: aktiver Fall) */
  caseId?: string | null;
  /** neu berechnen, auch wenn ein Ergebnis für genau diesen Inhalt vorliegt */
  force?: boolean;
  confirm?: string;
  signal?: AbortSignal;
}
/** 36.000 Zeichen Dokumenttext, in geschätzten Tokens (siehe `DEFAULT_CONTEXT_TOKENS`) */
export const DEFAULT_EXTRACT_TOKENS = estimateTokens(36_000);

async function prepare(documentId: string, o: ExtractOptions): Promise<PreparedTask> {
  const ref: DocRef = toDocRef({ documentId, version: o.version });
  return prepareTask({
    task: 'extract', docs: [ref], mode: o.mode ?? 'fast', contextTokens: o.contextTokens ?? DEFAULT_EXTRACT_TOKENS, pages: o.pages,
    system: systemBlocks('extract'), instruction: INSTRUCTION, outputSchema: FINDINGS_SCHEMA, version: EXTRACT_VERSION,
  }, async (key) => !o.force && (await cacheHas(key)));
}

/** Umfang, Kosten und Sperren der Extraktion. Liest nur lokal und sendet nichts. */
export async function estimateExtraction(documentId: string, o: Omit<ExtractOptions, 'confirm' | 'signal'> = {}): Promise<TaskEstimate> {
  return (await prepare(documentId, o)).estimate;
}

export interface ExtractedProposal {
  id: string; kind: ProposalKind; category: ExtractCategory; name: string; value: string | null;
  rationale: string; location: QuoteLocation; isNew: boolean;
}
export interface ExtractionResult {
  /** done: neu berechnet · cached: vorliegendes Ergebnis wiederverwendet, nichts gesendet */
  status: 'done' | 'cached';
  documentId: string;
  proposals: ExtractedProposal[];
  created: number; duplicates: number; verified: number; unverified: number;
  usage: UsageRecord | null;
  estimate: TaskEstimate;
}

const dedupeKey = (kind: ProposalKind, f: RawFinding, quote: string) => [kind, normalizeText(f.name), normalizeText(f.from ?? ''), normalizeText(f.to ?? ''), normalizeText(quote)].join('|');

/**
 * Extraktion aus einem Dokument. Ohne bestätigten Umfang (`confirm` = `scopeHash`) wird nichts gesendet. Liegt für genau
 * diesen Inhalt ein Ergebnis vor, wird es ohne Anfrage wiederverwendet (es sei denn `force`). Schon vorhandene Vorschläge
 * desselben Dokuments werden nicht doppelt angelegt.
 */
export async function extractEntities(documentId: string, o: ExtractOptions = {}): Promise<ExtractionResult> {
  const p = await prepare(documentId, o);
  const mode = o.mode ?? 'fast';
  let findings: RawFinding[];
  let usage: UsageRecord | null = null;
  let status: ExtractionResult['status'] = 'done';
  const cached = !o.force ? await cacheGet<{ findings: RawFinding[] }>(p.cacheKey) : null;
  if (cached && Array.isArray(cached.value.findings)) {
    findings = cached.value.findings;
    status = 'cached';
  } else {
    assertSendable(p, o.confirm);
    await assertAccess();
    try {
      const r = await runStructured<{ findings: RawFinding[] }>({
        mode, purpose: 'extract', system: p.spec.system, messages: p.messages, outputSchema: FINDINGS_SCHEMA, signal: o.signal,
      });
      findings = r.data.findings;
      usage = r.result.usage;
      await cachePut(p.cacheKey, 'extract', r.result.model.id, { findings, documentId, at: Date.now() });
    } catch (e) {
      throw toAiError(e);
    }
  }
  return { ...(await storeFindings(documentId, findings, p, o.caseId)), status, usage, estimate: p.estimate };
}

async function storeFindings(documentId: string, findings: RawFinding[], p: PreparedTask, caseIdOpt: string | null | undefined) {
  const caseId = caseIdOpt === undefined ? useSelection.getState().activeCaseId : caseIdOpt;
  const docs = docTextCache();
  const existing: Row[] = await rpc('repo.list', { table: 'ai_proposals', where: [['document_id', '=', documentId]], limit: 5000 });
  const known = new Map<string, Row>(existing.map((r) => [String((r.payload_json as { dedupeKey?: string } | null)?.dedupeKey ?? ''), r]));
  const out: ExtractedProposal[] = [];
  const seen = new Set<string>();
  let created = 0, duplicates = 0;
  for (const f of findings) {
    const map = CATEGORY_KIND[f.category];
    if (!map) continue;
    const location = await locatePassageQuote(p.passages, f.passage, f.quote, docs);
    const key = dedupeKey(map.kind, f, location.verified ? location.quote : f.quote);
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    const prior = known.get(key);
    if (prior) {
      duplicates++;
      out.push({ id: prior.id, kind: map.kind, category: f.category, name: f.name, value: f.value ?? null, rationale: f.rationale, location, isNew: false });
      continue;
    }
    const row = await rpc('repo.upsert', {
      table: 'ai_proposals', actor: 'ai',
      row: {
        kind: map.kind, status: 'pending', case_id: caseId ?? null,
        document_id: location.documentId ?? documentId, page: location.page, quote: location.quote.slice(0, 2000), rationale: f.rationale.slice(0, 2000),
        payload_json: {
          origin: 'extract', category: f.category, entityType: map.entityType ?? null, name: f.name, value: f.value ?? null, country: f.country ?? null,
          from: f.from ?? null, to: f.to ?? null, relation: f.relation ?? null, summary: `${f.category}: ${f.name}`,
          verified: location.verified, problem: location.problem, dedupeKey: key,
          location: location.verified ? { documentId: location.documentId, version: location.version, page: location.page, startChar: location.startChar, endChar: location.endChar, match: location.match } : null,
          modelQuote: f.quote.slice(0, 600),
        },
      },
    });
    created++;
    out.push({ id: row.id, kind: map.kind, category: f.category, name: f.name, value: f.value ?? null, rationale: f.rationale, location, isNew: true });
  }
  if (created) bus.emit('data:changed', { table: 'ai_proposals' });
  const verified = out.filter((x) => x.location.verified).length;
  return { documentId, proposals: out, created, duplicates, verified, unverified: out.length - verified };
}

/** Lässt die Einstellung KI-Aufgaben überhaupt zu (für Schaltflächen)? Wirft nicht, sendet nichts. */
export const extractionAvailable = (): boolean => !!getSetting('ai.enabled') && !getSetting('ai.offline');
