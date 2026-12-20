/**
 * KI-Zusammenfassung eines Dokuments (Anforderung 21) mit Wiederverwendung unveränderter Zusammenfassungen (23.8): Der
 * Schlüssel in `ai_cache` hängt am gesendeten Text, nicht am Modell. Solange sich der Text nicht ändert, wird nichts
 * gesendet und nichts berechnet. Gespeichert wird in `documents.ai_summary`; die Suche führt sie als KI-Text (`matchedIn: 'ai'`).
 */
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { estimateTokens, type UsageRecord } from './budget';
import { cacheGet, cacheHas, cachePut } from './cache';
import { runMessage, textOf } from './client';
import { AiError, refusalError, toAiError } from './errors';
import { assertAccess, type AiMode } from './models';
import { systemBlocks } from './prompt';
import { assertSendable, prepareTask, type PreparedTask, type TaskEstimate } from './task';

export const SUMMARY_VERSION = 'summary-1';
const INSTRUCTION = 'Fasse das vorstehende Dokument nach der Aufgabe zusammen.';
/** 36.000 Zeichen Dokumenttext, in geschätzten Tokens (siehe `DEFAULT_CONTEXT_TOKENS`) */
export const DEFAULT_SUMMARY_TOKENS = estimateTokens(36_000);

export interface SummaryOptions {
  version?: number; mode?: AiMode; pages?: number[]; contextTokens?: number;
  /** neu berechnen, auch wenn eine Zusammenfassung dieses Inhalts vorliegt */
  force?: boolean;
  /** in `documents.ai_summary` speichern (Standard: ja) */
  save?: boolean;
  confirm?: string; signal?: AbortSignal;
}
export interface SummaryResult {
  status: 'done' | 'cached';
  documentId: string; version: number;
  text: string;
  /** Modell, das die Zusammenfassung geschrieben hat */
  model: string;
  createdAt: number;
  usage: UsageRecord | null;
  estimate: TaskEstimate;
}
interface Stored { text: string; documentId: string; version: number; at: number }

async function prepare(documentId: string, o: SummaryOptions): Promise<PreparedTask> {
  return prepareTask({
    task: 'summary', docs: [{ documentId, version: o.version }], mode: o.mode ?? 'fast', contextTokens: o.contextTokens ?? DEFAULT_SUMMARY_TOKENS, pages: o.pages,
    system: systemBlocks('summary'), instruction: INSTRUCTION, version: SUMMARY_VERSION,
  }, async (key) => !o.force && (await cacheHas(key)));
}

/** Umfang und Kosten; `cached: true` heißt, es wird nichts gesendet. Liest nur lokal. */
export async function estimateSummary(documentId: string, o: Omit<SummaryOptions, 'confirm' | 'signal' | 'save'> = {}): Promise<TaskEstimate> {
  return (await prepare(documentId, o)).estimate;
}

export async function summarizeDocument(documentId: string, o: SummaryOptions = {}): Promise<SummaryResult> {
  const p = await prepare(documentId, o);
  const version = p.estimate.documents[0]?.version ?? o.version ?? 1;
  const cached = !o.force ? await cacheGet<Stored>(p.cacheKey) : null;
  let text: string, model: string, createdAt: number;
  let usage: UsageRecord | null = null;
  let status: SummaryResult['status'] = 'done';
  if (cached && typeof cached.value.text === 'string') {
    ({ text } = cached.value);
    model = cached.model; createdAt = cached.value.at ?? cached.createdAt; status = 'cached';
  } else {
    assertSendable(p, o.confirm);
    await assertAccess();
    try {
      const r = await runMessage({ mode: o.mode ?? 'fast', purpose: 'summary', system: p.spec.system, messages: p.messages, signal: o.signal });
      if (r.message.stop_reason === 'refusal') throw refusalError(r.message.stop_details);
      text = textOf(r.message).trim();
      if (!text) throw new AiError('bad_response', tr('Die Antwort enthält keinen Text.', 'The answer contains no text.'));
      if (r.message.stop_reason === 'max_tokens') text += tr(' [abgeschnitten]', ' [cut off]');
      model = r.model.id; createdAt = Date.now(); usage = r.usage;
      await cachePut<Stored>(p.cacheKey, 'summary', model, { text, documentId, version, at: createdAt });
    } catch (e) {
      throw toAiError(e);
    }
  }
  if (o.save !== false) {
    // nur bei Änderung schreiben: `documents` ist protokolliert (Rückgängig), eine gleiche Zusammenfassung ist kein Schritt
    const doc = await rpc('repo.get', { table: 'documents', id: documentId });
    if (doc && doc.ai_summary !== text) {
      await rpc('repo.upsert', { table: 'documents', actor: 'ai', row: { id: documentId, ai_summary: text } });
      bus.emit('data:changed', { table: 'documents', id: documentId });
    }
  }
  return { status, documentId, version, text, model, createdAt, usage, estimate: p.estimate };
}
