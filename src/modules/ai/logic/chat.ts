/**
 * Unterhaltungen mit GOTHAM AI: Zustand für Arbeitsbereich und Seitenpanel, Schätzung vor dem Senden, Senden mit
 * bestätigtem Datenumfang, Werkzeugrunden mit Validierung und Bestätigung, Websuche nur mit Freigabe je Frage, Zitate,
 * Verlauf in `ai_conversations` und `ai_messages`.
 *
 *   const est = await estimate({ convId, prompt, ctx, mode, webSearch });   // lokal, sendet nichts
 *   const exact = await estimate({ ..., confirm: est.scopeHash }, { exact: true });  // optional: genaue Zählung nach Freigabe
 *   const r = await send({ convId, prompt, ctx, mode, webSearch, confirm: est.scopeHash });
 *   if (r.status === 'awaiting_confirmation') await decideTool(convId, r.pending[0].id, true);
 *
 * Verlauf: Er wird unverändert wieder gesendet (nur angehängt, nie bearbeitet), mit festem Systemtext. So bleiben Prompt-Cache
 * und die an den Verlauf gebundenen Denkblöcke gültig (Referenz `shared/prompt-caching.md`, `shared/error-codes.md`
 * „history-editing check“). Zwei Ausnahmen, beide nur durch Weglassen von Denkblöcken abgeschlossener Runden, nie durch
 * Ändern von Text oder Werkzeugaufrufen:
 *  - Sprengt der Verlauf das Verlaufsbudget, fallen die ältesten Runden weg und die Denkblöcke davor (`historyCut`).
 *  - Die Werkzeugliste ist nur innerhalb einer Frage fest. Mit freigegebener Websuche steht das Server-Werkzeug `web_search`
 *    zusätzlich in der Liste; ändert sich die Liste gegenüber früheren Fragen (Websuche an oder aus, andere Einstellungen),
 *    entfallen die Denkblöcke aller Fragen vor dem Wechsel (`toolEpoch`), weil sie an die alte Liste gebunden sind.
 * Der Schnitt wird je Frage einmal festgelegt und gilt für alle Runden dieser Frage.
 *
 * Websuche (Einzelheiten `web.ts`): nur mit `webSearch: true` in der Anfrage; die Obergrenze (`max_uses` × Preis plus Rücklage für
 * neue Ergebnisse zum höchsten Eingabepreis und für das erneute Lesen, mit Prompt Caching zum Cache-Lesepreis) steht in der
 * Schätzung und in der Budgetsperre. `pause_turn` wird fortgesetzt (höchstens `MAX_PAUSE_RESUMES`
 * Mal): Die pausierte Antwort wird unverändert angehängt und ohne neue Nutzernachricht erneut gesendet. Antworten mit
 * Suchergebnissen gelten als fremder Inhalt (Werkzeuge mit Wirkung danach nur mit Bestätigung).
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { ContentBlock, ContentBlockParam, MessageParam, TextCitationParam, ToolResultBlockParam, WebSearchTool20260318 } from '@anthropic-ai/sdk/resources/messages';
import type { AiContextRef } from '@/core/bus';
import { bus } from '@/core/bus';
import type { Row } from '@/core/contracts';
import { db } from '@/core/db';
import { tr } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { getCustom, getSetting } from '@/core/settings';
import { useSelection } from '@/core/store';
import type { Bi } from '@/core/types';
import { allowUnknownPrice, budget, costOf, estimateTokens, MIN_OUTPUT_TOKENS, tokenEstimateNote, worstCaseUsd, type BudgetState, type UsageRecord } from './budget';
import { countTokens, requestChars, runMessage, textOf, webSearchExtra, type RetryInfo, type WebSearchEvent } from './client';
import { buildContext, type BuiltContext, type ContextSection } from './context';
import { AiError, errorView, refusalError, scrub, toAiError, type AiErrorView } from './errors';
import { sha256 } from './hash';
import { accessState, assertAccess, assignment, isMode, modeDef, resolveModel, type AccessState, type AiMode, type Availability } from './models';
import { CACHE_WRITE_FACTOR, priceFor, priceLabel, priceOf, webSearchPrice } from './prices';
import { systemBlocks, toolResultText, WEB_ONLY_NOTICE } from './prompt';
import { citedAnswer, type AnswerSegment, type Passage, type Selection, type SourceRef } from './rag';
import { executeTool, policyFor, toolDefinitions, ToolFailure, TOOLS, validateToolCall, type ToolEffect, type ToolName } from './tools';
import {
  hasWebResults, MAX_PAUSE_RESUMES, WEB_RESULT_TOKENS_PER_SEARCH, WEB_SEARCH_TOOL_NAME, webSearchesOf, webSearchSettings, webSearchTool,
  type WebSearchCall, type WebSource,
} from './web';

/* ── Grenzen ──────────────────────────────────────────────────────────── */
/** Werkzeugrunden je Anfrage (freie Einstellung `ai.maxToolRounds`, 1 bis 12). Danach muss das Modell ohne Werkzeuge antworten. */
export const MAX_TOOL_ROUNDS = 6;
/** Höchste Größe eines Werkzeugergebnisses, das an das Modell zurückgeht */
export const MAX_TOOL_RESULT_CHARS = 12_000;
/**
 * So viel Verlauf (lokal geschätzte Tokens) wird höchstens erneut gesendet: 90.000 Zeichen, wie vor der Kalibrierung der
 * Schätzung (`CHARS_PER_TOKEN`); geändert hat sich nur die angezeigte Tokenzahl.
 */
export const HISTORY_TOKENS = estimateTokens(90_000);
const MAX_CALLS_PER_ROUND = 8;

export type ToolAccess = 'none' | 'public' | 'own';

/* ── Typen ────────────────────────────────────────────────────────────── */
export type ToolCallStatus = 'rejected' | 'denied' | 'awaiting' | 'running' | 'done' | 'failed' | 'declined' | 'expired';
export interface ToolCallView {
  id: string;
  name: string;
  /** bekannter Name aus dem Katalog; null bei einem unbekannten Werkzeug */
  tool: ToolName | null;
  label: Bi | null;
  input: unknown;
  status: ToolCallStatus;
  /** Grund für Ablehnung, Bestätigungspflicht oder Fehler */
  note: string | null;
  effects: ToolEffect[];
  /** Größe des Ergebnisses, das an das Modell zurückging */
  resultChars: number | null;
}

export interface ChatMessage {
  id: string; seq: number; at: number;
  role: 'user' | 'assistant';
  /** prompt: Frage mit Kontext · tool_results: Werkzeugergebnisse an das Modell · answer: Antwort des Modells */
  kind: 'prompt' | 'tool_results' | 'answer';
  /** Anzeigetext: Frage bzw. Antwort */
  text: string;
  /** Inhalt in der Form der Messages API, wie gesendet bzw. empfangen */
  content: ContentBlockParam[];
  segments?: AnswerSegment[];
  sources?: SourceRef[];
  /** Aufstellung dessen, was mit dieser Frage gesendet wurde */
  scope?: ContextSection[];
  passages?: Passage[];
  toolCalls?: ToolCallView[];
  usage?: Pick<UsageRecord, 'model' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'costUsd' | 'priceKnown'> & { webSearches?: number };
  /** `pause_turn`: Die Antwort wird in der nächsten Nachricht derselben Frage fortgesetzt (ohne `error`, solange es weitergeht). */
  stopReason?: string | null;
  error?: AiErrorView;
  /** enthält fremde Inhalte (Dokumente, Meldungen, Werkzeugergebnisse, Suchergebnisse aus dem Web) */
  foreign?: boolean;
  /** bei Fragen: die bestätigte Datenfreigabe für Werkzeuge */
  toolAccess?: ToolAccess;
  /** bei Fragen: Websuche für diese Frage freigegeben */
  webSearch?: boolean;
  /** bei Fragen: Definition der Websuche, die für alle Runden dieser Frage gilt (intern, für Fortsetzung und Wiederholung) */
  webTool?: WebSearchTool20260318 | null;
  /** bei Fragen: Kennzeichen der Werkzeugliste dieser Frage (intern, für die Bindung der Denkblöcke) */
  toolsKey?: string;
  /** bei Antworten: Suchen dieser Antwort mit Anfrage, Treffern (URL, Titel, Abrufzeit), „keine Treffer“ oder Fehlerzustand */
  webSearches?: WebSearchCall[];
  /** bei Antworten: Webquellen der Zitate; `segments[].webRefs` zeigt auf `webSources[n-1]` */
  webSources?: WebSource[];
}

export type ChatStatus = 'idle' | 'loading' | 'sending' | 'retrying' | 'awaiting_confirmation' | 'error';
/** Stand der Websuche während des Streamens */
export interface StreamingWeb {
  /** Suchanfrage, deren Ergebnis noch aussteht */
  query: string | null;
  /** angekommene Ergebnisse dieser Frage (gelungen bzw. mit Fehlerobjekt) */
  done: number; failed: number;
}
export interface ChatState {
  convId: string;
  loaded: boolean;
  title: string; mode: AiMode; model: string | null; caseId: string | null;
  createdAt: number | null; updatedAt: number | null;
  messages: ChatMessage[];
  status: ChatStatus;
  /** laufende Antwort, solange gestreamt wird; `web` nur bei freigegebener Websuche */
  streaming: { text: string; citations: number; web?: StreamingWeb } | null;
  retry: RetryInfo | null;
  /** Werkzeugaufrufe, die auf die Entscheidung des Nutzers warten */
  pending: ToolCallView[];
  error: AiErrorView | null;
  /** Summen dieser Unterhaltung */
  totals: { requests: number; inputTokens: number; outputTokens: number; costUsd: number; unpriced: number; webSearches: number };
}

export interface SendRequest {
  convId?: string | null;
  prompt: string;
  ctx?: AiContextRef[];
  mode?: AiMode;
  caseId?: string | null;
  /** Was Werkzeuge an das Modell zurückgeben dürfen. Standard: `own`, wenn eigener Kontext oder ein Fall dabei ist, sonst `public`. */
  toolAccess?: ToolAccess;
  /**
   * Websuche für diese Frage freigeben (Standard aus). Nur durch eine Handlung des Nutzers; nie im Hintergrund. Mit `none` als
   * Datenfreigabe sucht das Modell nur im Web, Anwendungswerkzeuge bleiben gesperrt.
   */
  webSearch?: boolean;
  /** Budget für Dokumentabschnitte in Tokens */
  contextTokens?: number;
  /** `scopeHash` der Schätzung, die der Nutzer gesehen und bestätigt hat */
  confirm?: string;
  /** ohne unmittelbare Nutzeraktion (Watchlist-Briefing): nur mit aktivierter Einstellung `ai.background` */
  background?: boolean;
  signal?: AbortSignal;
}

/** Websuche in der Schätzung: Freigabe, Grenzen, Preis und Obergrenze */
export interface WebSearchEstimate {
  enabled: boolean;
  /** Modell kann laut Modellliste im Web suchen; null = keine Angabe */
  supported: boolean | null;
  maxUses: number;
  usdPerSearch: number;
  priceSource: 'table' | 'user';
  /** Obergrenze der Suchkosten dieser Frage: `maxUses × usdPerSearch` (0, wenn nicht freigegeben) */
  maxSearchUsd: number;
  /**
   * Rücklage an Eingabe-Tokens für Suchergebnisse und das erneute Lesen der Anfrage nach jeder Suche (`webReserve`); in
   * `cost.maxUsd` und der Budgetsperre enthalten (0, wenn nicht freigegeben)
   */
  reserveTokens: number;
  /** Teil von `reserveTokens`, der nur erneut gelesen wird (Anfrage und frühere Ergebnisse); der Rest sind neue Suchergebnisse */
  rereadTokens: number;
  /**
   * true: `rereadTokens` sind in `cost.maxUsd` zum Cache-Lesepreis gerechnet (Prompt Caching an, Cache-Lesepreis bekannt). Üblich,
   * aber nicht garantiert; ohne Cache-Treffer kann die Frage bis `maxUsdWithoutCache` kosten.
   */
  rereadAtCacheRead: boolean;
  /** Obergrenze, wenn das erneute Lesen nicht aus dem Cache käme (alles zum höchsten Eingabepreis); null ohne Preis oder Websuche */
  maxUsdWithoutCache: number | null;
  blockedDomains: string[];
  invalidDomains: { entry: string; reason: string }[];
}

export interface Estimate {
  /** Kennzeichen genau dieses Umfangs; `send` verlangt es als `confirm` */
  scopeHash: string;
  mode: AiMode;
  model: { id: string; availability: Availability };
  access: AccessState;
  sections: ContextSection[];
  selection: Selection | null;
  /** eigene Inhalte (Dokumente, Fallmaterial, Objekte) sind Teil der Anfrage */
  ownContent: boolean;
  /** `send` verlangt die Bestätigung dieses Umfangs */
  needsConfirmation: boolean;
  toolAccess: ToolAccess;
  /** Werkzeuge, die in dieser Anfrage eigene Inhalte nachladen dürfen */
  ownDataTools: ToolName[];
  maxToolRounds: number; maxToolResultChars: number;
  chars: number;
  /** Eingabe-Tokens des ersten Aufrufs: lokal geschätzt oder (nach Freigabe, `exact`) vom Zähl-Endpunkt der API */
  inputTokens: number;
  tokenMethod: 'local' | 'api';
  maxOutputTokens: number;
  cost: {
    /** false: „Preis unbekannt“; ohne Freigabe `ai.allowUnknownPrice` wird nicht gesendet */
    priceKnown: boolean;
    /** Herkunft des Preises: Tabelle der Referenz oder eigener Eintrag */
    priceSource: 'table' | 'user' | null;
    priceLabel: string;
    /** Eingabe zum vollen Eingabepreis */
    inputUsd: number | null;
    /**
     * Obergrenze des ersten Aufrufs: Eingabe zum höchstmöglichen Preis (Cache-Schreiben) plus volle Ausgabe; mit Websuche
     * zusätzlich alle möglichen Suchen und die Rücklage, neue Ergebnisse zum höchsten Eingabepreis, erneutes Lesen mit Prompt
     * Caching zum Cache-Lesepreis (`webSearch.rereadAtCacheRead`, `webSearch.maxUsdWithoutCache`)
     */
    maxUsd: number | null;
    note: string;
  };
  /** Websuche dieser Frage (auch wenn nicht freigegeben: dann `enabled: false` mit den Einstellungen für die Anzeige) */
  webSearch: WebSearchEstimate;
  budget: BudgetState;
  /** Grund, warum derzeit nicht gesendet werden kann (Budget, Schlüssel, Modell …); null = sendbar nach Bestätigung */
  blocked: AiErrorView | null;
  notes: string[];
}

export type SendResult =
  | { status: 'done'; convId: string; message: ChatMessage }
  | { status: 'awaiting_confirmation'; convId: string; pending: ToolCallView[] }
  | { status: 'error'; convId: string; error: AiErrorView };

/* ── Zustand ──────────────────────────────────────────────────────────── */
const emptyTotals = () => ({ requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unpriced: 0, webSearches: 0 });
const blank = (convId: string): ChatState => ({
  convId, loaded: false, title: '', mode: getSetting('ai.defaultMode'), model: null, caseId: null, createdAt: null, updatedAt: null,
  messages: [], status: 'idle', streaming: null, retry: null, pending: [], error: null, totals: emptyTotals(),
});
export const useChats = create<{ byId: Record<string, ChatState> }>(() => ({ byId: {} }));
const get = (id: string): ChatState => useChats.getState().byId[id] ?? blank(id);
const patch = (id: string, p: Partial<ChatState>) => useChats.setState((s) => ({ byId: { ...s.byId, [id]: { ...(s.byId[id] ?? blank(id)), ...p } } }));
/** Laufende Antwort fortschreiben, ohne die übrigen Angaben zu verlieren */
const patchStream = (id: string, p: Partial<NonNullable<ChatState['streaming']>>) => {
  const cur = get(id).streaming ?? { text: '', citations: 0 };
  patch(id, { streaming: { ...cur, ...p } });
};

interface Run {
  mode: AiMode; toolAccess: ToolAccess; maxRounds: number; rounds: number;
  /** Schnitt des Verlaufs für alle Runden dieser Frage (siehe `historyCut`, `toolEpoch`) */
  cut: HistoryCut;
  /** genaue Eingabegröße des ersten Aufrufs, wenn vorher gezählt */
  firstInputTokens?: number;
  background?: boolean;
  /** Websuche dieser Frage (fest für alle Runden); null = nicht freigegeben */
  web: WebSearchTool20260318 | null;
  /** Suchaufrufe dieser Frage bisher (zählen gegen `max_uses`, auch fehlgeschlagene) */
  webUsed: number;
  /** Fortsetzungen nach `pause_turn` in dieser Frage */
  resumes: number;
  controller: AbortController;
  /** Antwortnachricht mit den offenen Werkzeugaufrufen und deren Ergebnisse */
  results: Map<string, ToolResultBlockParam>;
  calls: ToolCallView[];
  foreignResult: boolean;
}
const runs = new Map<string, Run>();

const totalsOf = (messages: ChatMessage[]) => messages.reduce((t, m) => {
  if (!m.usage) return t;
  t.requests++; t.inputTokens += m.usage.input + m.usage.cacheRead + m.usage.cacheWrite; t.outputTokens += m.usage.output; t.costUsd += m.usage.costUsd;
  t.webSearches += m.usage.webSearches ?? 0;
  if (!m.usage.priceKnown) t.unpriced++;
  return t;
}, emptyTotals());

/* ── Speichern und Laden ──────────────────────────────────────────────── */
const fromRow = (r: Row): ChatMessage => {
  const meta = (r.meta_json ?? {}) as Partial<ChatMessage>;
  return {
    id: r.id, seq: r.seq, at: r.created_at, role: r.role === 'assistant' ? 'assistant' : 'user', kind: meta.kind ?? (r.role === 'assistant' ? 'answer' : 'prompt'),
    text: meta.text ?? '', content: Array.isArray(r.content_json) ? r.content_json : [], segments: meta.segments, sources: meta.sources, scope: meta.scope,
    passages: meta.passages, toolCalls: meta.toolCalls, usage: meta.usage, stopReason: meta.stopReason, error: meta.error, foreign: meta.foreign, toolAccess: meta.toolAccess,
    webSearch: meta.webSearch, webTool: meta.webTool, toolsKey: meta.toolsKey, webSearches: meta.webSearches, webSources: meta.webSources,
  };
};

async function append(convId: string, m: Omit<ChatMessage, 'id' | 'seq' | 'at'>): Promise<ChatMessage> {
  const st = get(convId);
  const seq = (st.messages.at(-1)?.seq ?? 0) + 1;
  const { role, content, ...meta } = m;
  const row = await rpc('repo.upsert', { table: 'ai_messages', actor: role === 'assistant' ? 'ai' : 'user', row: { conversation_id: convId, seq, role, content_json: content, meta_json: meta } });
  const msg: ChatMessage = { ...m, id: row.id, seq, at: row.created_at ?? Date.now() };
  const messages = [...get(convId).messages, msg];
  patch(convId, { messages, totals: totalsOf(messages), updatedAt: msg.at });
  return msg;
}
async function updateMeta(convId: string, msg: ChatMessage): Promise<void> {
  const { id, seq: _s, at: _a, role: _r, content: _c, ...meta } = msg;
  patch(convId, { messages: get(convId).messages.map((m) => (m.id === id ? msg : m)) });
  await rpc('repo.upsert', { table: 'ai_messages', actor: 'system', row: { id, meta_json: meta } });
}

export interface ConversationInfo { id: string; title: string; caseId: string | null; mode: AiMode; model: string | null; createdAt: number; updatedAt: number }
const infoOf = (r: Row): ConversationInfo => ({ id: r.id, title: r.title, caseId: r.case_id ?? null, mode: isMode(r.mode) ? r.mode : 'standard', model: r.model ?? null, createdAt: r.created_at, updatedAt: r.updated_at });

/** Legt eine Unterhaltung an. Der Titel entsteht sonst aus der ersten Frage. */
export async function createConversation(p: { title?: string; caseId?: string | null; mode?: AiMode } = {}): Promise<ConversationInfo> {
  const mode = p.mode ?? getSetting('ai.defaultMode');
  const row = await db.save<Row>('ai_conversations', { title: (p.title ?? '').trim().slice(0, 120) || tr('Neue Unterhaltung', 'New conversation'), case_id: p.caseId ?? null, mode, model: assignment(mode).modelId });
  const info = infoOf(row);
  patch(info.id, { ...blank(info.id), loaded: true, title: info.title, mode: info.mode, model: info.model, caseId: info.caseId, createdAt: info.createdAt, updatedAt: info.updatedAt });
  if (info.caseId) {
    // in der Fallakte sichtbar; schon vorhanden ist kein Fehler
    await db.save('case_items', { case_id: info.caseId, kind: 'conversation', ref_id: info.id, label: info.title }).catch(() => undefined);
  }
  return info;
}

/** Unterhaltungen, neueste zuerst; optional nur die eines Falls */
export async function listConversations(q: { caseId?: string; limit?: number } = {}): Promise<ConversationInfo[]> {
  const rows = await db.list<Row>('ai_conversations', { where: q.caseId ? [['case_id', '=', q.caseId]] : [], orderBy: [{ col: 'updated_at', desc: true }], limit: Math.min(q.limit ?? 200, 2000) });
  return rows.map(infoOf);
}

const loading = new Map<string, Promise<ChatState | null>>();
/** Lädt Verlauf und Stand einer Unterhaltung aus dem Kern. null = es gibt sie nicht (mehr). */
export function openConversation(convId: string, force = false): Promise<ChatState | null> {
  const st = useChats.getState().byId[convId];
  if (st?.loaded && !force) return Promise.resolve(st);
  if (!loading.has(convId)) {
    patch(convId, { status: st?.status === 'sending' ? 'sending' : 'loading' });
    loading.set(convId, (async () => {
      const [conv, rows] = await Promise.all([
        rpc('repo.get', { table: 'ai_conversations', id: convId }),
        rpc('repo.list', { table: 'ai_messages', where: [['conversation_id', '=', convId]], orderBy: [{ col: 'seq' }], limit: 5000 }),
      ]);
      if (!conv) { useChats.setState((s) => { const { [convId]: _gone, ...rest } = s.byId; return { byId: rest }; }); return null; }
      const messages = rows.map(fromRow);
      // offene Bestätigungen überleben einen Neustart nicht: als verfallen kennzeichnen
      for (const m of messages) m.toolCalls = m.toolCalls?.map((c) => (c.status === 'awaiting' || c.status === 'running' ? { ...c, status: 'expired' as const, note: 'Nicht ausgeführt: Die Anwendung wurde vor der Entscheidung beendet.' } : c));
      const info = infoOf(conv);
      const running = runs.has(convId);
      patch(convId, {
        loaded: true, title: info.title, mode: info.mode, model: info.model, caseId: info.caseId, createdAt: info.createdAt, updatedAt: info.updatedAt,
        messages, totals: totalsOf(messages), ...(running ? {} : { status: 'idle' as const, pending: [], streaming: null, retry: null }),
      });
      return get(convId);
    })().finally(() => loading.delete(convId)));
  }
  return loading.get(convId)!;
}

export async function renameConversation(convId: string, title: string): Promise<void> {
  const clean = title.trim().slice(0, 120);
  if (!clean) throw new AiError('invalid_input', tr('Der Titel ist leer.', 'The title is empty.'));
  await db.save('ai_conversations', { id: convId, title: clean });
  patch(convId, { title: clean });
}
export async function setConversationMode(convId: string, mode: AiMode): Promise<void> {
  await db.save('ai_conversations', { id: convId, mode, model: assignment(mode).modelId });
  patch(convId, { mode, model: assignment(mode).modelId });
}
/** Löscht Unterhaltung und Verlauf. Der verbuchte Verbrauch (`ai_usage`) bleibt als Kostennachweis erhalten. */
export async function deleteConversation(convId: string): Promise<void> {
  abort(convId);
  await rpc('repo.delete_where', { table: 'ai_messages', where: [['conversation_id', '=', convId]] });
  await db.remove('ai_conversations', convId);
  useChats.setState((s) => { const { [convId]: _gone, ...rest } = s.byId; return { byId: rest }; });
}

/* ── Nachrichten für die API ──────────────────────────────────────────── */
const citationParam = (c: NonNullable<Extract<ContentBlock, { type: 'text' }>['citations']>[number]): TextCitationParam | null => {
  switch (c.type) {
    case 'char_location': return { type: c.type, cited_text: c.cited_text, document_index: c.document_index, document_title: c.document_title, start_char_index: c.start_char_index, end_char_index: c.end_char_index };
    case 'page_location': return { type: c.type, cited_text: c.cited_text, document_index: c.document_index, document_title: c.document_title, start_page_number: c.start_page_number, end_page_number: c.end_page_number };
    case 'content_block_location': return { type: c.type, cited_text: c.cited_text, document_index: c.document_index, document_title: c.document_title, start_block_index: c.start_block_index, end_block_index: c.end_block_index };
    // Webzitate gehen mit `encrypted_index` unverändert zurück (Referenz: sonst HTTP 400 in Folgefragen)
    case 'web_search_result_location': return { type: c.type, cited_text: c.cited_text, url: c.url, title: c.title, encrypted_index: c.encrypted_index };
    default: return null;
  }
};
/**
 * Antwortinhalt in die Form, in der er als Verlauf zurückgesendet wird (Param-Typen des SDK). Suchaufrufe und -ergebnisse
 * bleiben genau so erhalten, wie sie kamen, samt `encrypted_content` (Referenz `web-search-tool.md`, „Search results“: fehlt
 * oder ändert sich der Wert, lehnt die API die Folgeanfrage ab).
 */
export function toParams(content: ContentBlock[]): ContentBlockParam[] {
  const out: ContentBlockParam[] = [];
  for (const b of content) {
    if (b.type === 'text') {
      if (!b.text) continue;
      const citations = (b.citations ?? []).map(citationParam).filter((c): c is TextCitationParam => !!c);
      out.push({ type: 'text', text: b.text, ...(citations.length ? { citations } : {}) });
    } else if (b.type === 'tool_use') out.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input });
    else if (b.type === 'thinking') out.push({ type: 'thinking', thinking: b.thinking, signature: b.signature });
    else if (b.type === 'redacted_thinking') out.push({ type: 'redacted_thinking', data: b.data });
    else if (b.type === 'server_tool_use' && b.name === WEB_SEARCH_TOOL_NAME) {
      out.push({ type: 'server_tool_use', id: b.id, name: b.name, input: b.input, ...(b.caller ? { caller: b.caller } : {}) });
    } else if (b.type === 'web_search_tool_result') {
      const c = b.content;
      out.push({
        type: 'web_search_tool_result', tool_use_id: b.tool_use_id,
        content: Array.isArray(c)
          ? c.map((r) => ({ type: 'web_search_result' as const, url: r.url, title: r.title, encrypted_content: r.encrypted_content, page_age: r.page_age ?? null }))
          : { type: 'web_search_tool_result_error' as const, error_code: c.error_code },
        ...(b.caller ? { caller: b.caller } : {}),
      });
    }
  }
  return out;
}

const toolUseIds = (m: ChatMessage) => m.content.flatMap((b) => (b.type === 'tool_use' ? [b.id] : []));
const resultIds = (m: ChatMessage | undefined) => new Set((m?.content ?? []).flatMap((b) => (b.type === 'tool_result' ? [b.tool_use_id] : [])));
const THINKING = new Set<string>(['thinking', 'redacted_thinking']);

/** Schnitt des Verlaufs: ab welcher Nachricht gesendet wird und vor welcher Nachricht Denkblöcke wegfallen (0 = keiner). */
export interface HistoryCut { fromSeq: number; dropped: number; stripThinkingBefore: number }
export const NO_CUT: HistoryCut = { fromSeq: 0, dropped: 0, stripThinkingBefore: 0 };

/**
 * Legt den Schnitt für eine Frage fest. Passt der ganze Verlauf ins Budget, bleibt er unverändert. Sonst beginnt er bei der
 * ältesten Frage, ab der er ins Budget passt (mindestens bei der jüngsten), und Denkblöcke vor der jüngsten Frage entfallen.
 */
export function historyCut(messages: ChatMessage[], budgetTokens = HISTORY_TOKENS): HistoryCut {
  const usable = messages.filter((m) => m.content.length > 0);
  const sizes = usable.map((m) => estimateTokens(JSON.stringify(m.content)));
  if (sizes.reduce((a, b) => a + b, 0) <= budgetTokens) return NO_CUT;
  const lastPrompt = [...usable].reverse().find((m) => m.kind === 'prompt');
  let start = -1;
  let tokens = 0;
  for (let i = usable.length - 1; i >= 0; i--) {
    tokens += sizes[i];
    if (usable[i].kind !== 'prompt') continue;
    if (tokens > budgetTokens && start >= 0) break;
    start = i;
  }
  const fromSeq = start >= 0 ? usable[start].seq : (lastPrompt?.seq ?? 0);
  return { fromSeq, dropped: usable.filter((m) => m.seq < fromSeq).length, stripThinkingBefore: lastPrompt?.seq ?? fromSeq };
}

/**
 * Bindung der Denkblöcke an die Werkzeugliste: Denkblöcke gelten nur, solange System, Werkzeuge und früherer Verlauf gleich
 * bleiben. Haben die Fragen bis zur jüngsten nicht alle dieselbe Werkzeugliste (`toolsKey`), beginnt die laufende „Epoche“
 * bei der ältesten Frage der jüngsten ununterbrochenen Folge mit gleicher Liste; Denkblöcke davor entfallen (Weglassen ist
 * erlaubt, Ändern nicht). Fragen ohne Kennzeichen (Verlauf von vor der Websuche) zählen als andere Liste. 0 = nichts entfällt.
 */
export function toolEpoch(messages: ChatMessage[]): number {
  const prompts = messages.filter((m) => m.kind === 'prompt');
  const last = prompts.at(-1);
  if (!last) return 0;
  let start = prompts.length - 1;
  while (start > 0 && prompts[start - 1].toolsKey != null && prompts[start - 1].toolsKey === last.toolsKey) start--;
  return start === 0 ? 0 : prompts[start].seq;
}
const withEpoch = (cut: HistoryCut, messages: ChatMessage[]): HistoryCut => {
  const epoch = toolEpoch(messages);
  return epoch > cut.stripThinkingBefore ? { ...cut, stripThinkingBefore: epoch } : cut;
};

/**
 * Verlauf für die API nach dem festgelegten Schnitt. Werkzeugaufrufe ohne Ergebnis (Abbruch, Neustart) bekommen ein
 * Fehlerergebnis, weil die API zu jedem `tool_use` ein `tool_result` verlangt. Liefert zugleich die gesendeten
 * Dokumentabschnitte in der Reihenfolge ihrer Blöcke (`document_index` der Zitate). Aufeinanderfolgende Antworten
 * (Fortsetzung nach `pause_turn`) gehen als eigene Nachrichten hinaus; die API fasst sie zu einem Zug zusammen.
 */
export function apiMessages(messages: ChatMessage[], cut: HistoryCut = NO_CUT): { messages: MessageParam[]; passages: Passage[]; dropped: number } {
  const kept = messages.filter((m) => m.content.length > 0 && m.seq >= cut.fromSeq);
  const out: MessageParam[] = [];
  const passages: Passage[] = [];
  kept.forEach((m, i) => {
    const content = cut.stripThinkingBefore && m.seq < cut.stripThinkingBefore ? m.content.filter((b) => !THINKING.has(b.type)) : m.content;
    if (!content.length) return;
    out.push({ role: m.role, content });
    if (m.passages) passages.push(...m.passages);
    if (m.role === 'assistant') {
      const have = resultIds(kept[i + 1]?.kind === 'tool_results' ? kept[i + 1] : undefined);
      const missing = toolUseIds(m).filter((id) => !have.has(id));
      if (missing.length) {
        out.push({ role: 'user', content: missing.map((id) => ({ type: 'tool_result' as const, tool_use_id: id, is_error: true, content: 'Nicht ausgeführt: Der Vorgang wurde abgebrochen.' })) });
      }
    }
  });
  return { messages: out, passages, dropped: cut.dropped };
}

/* ── Websuche im Verlauf ──────────────────────────────────────────────── */
/** Nachrichten der laufenden Frage (ab der jüngsten Frage) */
const turnOf = (messages: ChatMessage[]): ChatMessage[] => {
  const at = messages.map((m) => m.kind).lastIndexOf('prompt');
  return at < 0 ? [] : messages.slice(at);
};
/** Suchen der laufenden Frage aus früheren Antworten (für Abrufzeit und Anfrage nachgereichter Ergebnisse) */
const turnSearches = (messages: ChatMessage[]): WebSearchCall[] => turnOf(messages).flatMap((m) => (m.role === 'assistant' ? m.webSearches ?? [] : []));
/** Suchaufrufe in Antwortinhalten (jeder zählt gegen `max_uses`, auch ein fehlgeschlagener) */
const searchCalls = (content: readonly { type: string; name?: unknown }[]): number => content.filter((b) => b.type === 'server_tool_use' && b.name === WEB_SEARCH_TOOL_NAME).length;
/**
 * Wartet in der laufenden Frage ein Suchaufruf noch auf sein Ergebnis? (Modell rief Websuche und eigene Werkzeuge zugleich;
 * die API führt die Suche erst mit der nächsten Anfrage aus.) Dann darf diese Anfrage `tool_choice: none` nicht setzen.
 */
const pendingSearch = (messages: ChatMessage[]): boolean => {
  const asked = new Set<string>();
  for (const m of turnOf(messages)) {
    for (const b of m.content) {
      if (b.type === 'server_tool_use' && b.name === WEB_SEARCH_TOOL_NAME) asked.add(b.id);
      else if (b.type === 'web_search_tool_result') asked.delete(b.tool_use_id);
    }
  }
  return asked.size > 0;
};

/* ── Schätzung ────────────────────────────────────────────────────────── */
const OWN_TOOLS = TOOLS.filter((t) => t.ownData).map((t) => t.name);
const roundsLimit = () => Math.max(1, Math.min(12, Math.floor(getCustom('ai.maxToolRounds', MAX_TOOL_ROUNDS)) || MAX_TOOL_ROUNDS));
/** Werkzeugrunden: ohne Datenfreigabe keine; mit Websuche aber eine Runde, damit ein trotzdem gerufenes Werkzeug abgelehnt werden kann */
const roundsFor = (toolAccess: ToolAccess, web: boolean) => (toolAccess === 'none' ? (web ? 1 : 0) : roundsLimit());
/** Der Systemtext ist in jeder Unterhaltung gleich (Cache, Denkblöcke); die Freigabe steuert `tool_choice` und die Websuche. */
const chatSystem = () => systemBlocks('tools', 'web');
const toolsKeyOf = async (tools: readonly unknown[]) => (await sha256(JSON.stringify(tools))).slice(0, 16);
const fmtUsd = (n: number) => `${n.toFixed(n < 0.1 ? 4 : 2).replace('.', ',')} USD`;

interface Prepared {
  built: BuiltContext; mode: AiMode; toolAccess: ToolAccess; cut: HistoryCut;
  system: ReturnType<typeof chatSystem>; tools: ReturnType<typeof toolDefinitions>; web: WebSearchTool20260318 | null; toolsKey: string;
  messages: MessageParam[];
  estimate: Estimate;
}

/** Genaue Zählungen je bestätigtem Umfang (aus `estimate(..., { exact: true })`), höchstens 10 Minuten gültig */
const exactCounts = new Map<string, { tokens: number; at: number }>();
const EXACT_TTL_MS = 10 * 60_000;

async function prepare(req: SendRequest, exactTokens?: number): Promise<Prepared> {
  const st = req.convId ? get(req.convId) : null;
  const mode = req.mode ?? st?.mode ?? getSetting('ai.defaultMode');
  if (!isMode(mode)) throw new AiError('invalid_input', tr('Unbekannter Modus.', 'Unknown mode.'));
  if (req.webSearch != null && typeof req.webSearch !== 'boolean') throw new AiError('invalid_input', tr('Ungültige Freigabe der Websuche.', 'Invalid web search approval.'));
  const refs = req.ctx ?? [];
  const context = await buildContext({ prompt: req.prompt, refs, contextTokens: req.contextTokens });
  const ownContent = context.sections.some((s) => s.own);
  const caseId = req.caseId ?? st?.caseId ?? null;
  const toolAccess: ToolAccess = req.toolAccess ?? (ownContent || caseId ? 'own' : 'public');
  if (!['none', 'public', 'own'].includes(toolAccess)) throw new AiError('invalid_input', tr('Unbekannte Datenfreigabe.', 'Unknown tool access.'));
  const webOn = req.webSearch === true;
  // Nur Websuche freigegeben: fester Hinweis vor der Frage, damit das Modell keine gesperrten Werkzeuge versucht
  const built: BuiltContext = webOn && toolAccess === 'none'
    ? { ...context, content: [...context.content.slice(0, -1), { type: 'text', text: WEB_ONLY_NOTICE }, ...context.content.slice(-1)] }
    : context;
  const ws = webSearchSettings();
  const web = webOn ? webSearchTool(ws) : null;
  const tools = toolDefinitions();
  const system = chatSystem();
  const toolsKey = await toolsKeyOf([...tools, ...(web ? [web] : [])]);
  // dieselbe Auswahl des Verlaufs wie beim Senden: die neue Frage zählt mit
  const prior = st?.messages ?? [];
  const draft: ChatMessage = { id: '', seq: (prior.at(-1)?.seq ?? 0) + 1, at: 0, role: 'user', kind: 'prompt', text: '', content: built.content, passages: built.passages, toolsKey };
  const cut = withEpoch(historyCut([...prior, draft]), [...prior, draft]);
  const all = apiMessages([...prior, draft], cut);

  const sections: ContextSection[] = [];
  const sysChars = JSON.stringify(system).length;
  sections.push({ kind: 'system', label: tr('Feste Anweisungen der Anwendung', 'Fixed application instructions'), chars: sysChars, tokens: estimateTokens(sysChars), own: false });
  const toolChars = JSON.stringify([...tools, ...(web ? [web] : [])]).length;
  sections.push({
    kind: 'tools', own: false, chars: toolChars, tokens: estimateTokens(toolChars),
    label: web
      ? tr(`Werkzeugkatalog (${tools.length} Werkzeuge) und Websuche (höchstens ${web.max_uses} Suchen)`, `Tool catalogue (${tools.length} tools) and web search (at most ${web.max_uses} searches)`)
      : tr(`Werkzeugkatalog (${tools.length} Werkzeuge)`, `Tool catalogue (${tools.length} tools)`),
    ...(web?.blocked_domains?.length ? { detail: tr(`gesperrte Domains: ${web.blocked_domains.join(', ')}`, `blocked domains: ${web.blocked_domains.join(', ')}`) } : {}),
  });
  const history = all.messages.slice(0, -1);
  if (history.length) {
    const chars = JSON.stringify(history).length;
    const hadOwn = prior.some((m) => m.seq >= cut.fromSeq && (m.scope?.some((s) => s.own) || m.kind === 'tool_results'));
    sections.push({
      kind: 'history', label: tr(`Bisheriger Verlauf (${history.length} Nachrichten)`, `Conversation so far (${history.length} messages)`), chars, tokens: estimateTokens(chars), own: hadOwn,
      detail: cut.dropped ? tr(`${cut.dropped} ältere Nachrichten werden nicht mehr gesendet`, `${cut.dropped} older messages are no longer sent`) : undefined,
    });
  }
  sections.push(...built.sections);

  const chars = requestChars({ system, messages: all.messages, tools: [...tools, ...(web ? [web] : [])] });
  const inputTokens = exactTokens ?? estimateTokens(chars);
  const a = assignment(mode);
  const modeMax = modeDef(mode).maxOutputTokens;
  const maxOutputTokens = Math.min(modeMax, a.model?.maxOutputTokens ?? modeMax);
  const price = priceOf(a.modelId);
  const sp = webSearchPrice();
  const extra = webSearchExtra(web, undefined, inputTokens);
  const reserveTokens = extra.inputTokens ?? 0;
  const rereadTokens = extra.rereadTokens ?? 0;
  const maxSearchUsd = extra.usd ?? 0;
  // Gesendet wird mit automatischer Cache-Marke für den Verlauf: Das erneute Lesen zählt mit Prompt Caching zum Cache-Lesepreis
  const caching = !!getSetting('ai.promptCaching');
  const rereadAtCacheRead = !!price && caching && rereadTokens > 0 && priceFor(price, inputTokens + reserveTokens).cacheRead != null;
  const inputCost = costOf({ input: inputTokens, output: 0, cacheRead: 0, cacheWrite: 0 }, price);
  const maxUsd = price ? worstCaseUsd(price, inputTokens + reserveTokens, maxOutputTokens, caching, rereadTokens) + maxSearchUsd : null;
  const maxUsdWithoutCache = price && web ? worstCaseUsd(price, inputTokens + reserveTokens, maxOutputTokens, caching) + maxSearchUsd : null;
  const state = await budget();
  const access = await accessState();
  const maxToolRounds = roundsFor(toolAccess, !!web);
  const webSupported = a.model?.webSearch ?? null;

  let blocked: AiErrorView | null = null;
  const block = (e: AiError) => { blocked ??= errorView(e); };
  if (access === 'disabled' || access === 'source_disabled') block(new AiError('disabled', tr('GOTHAM AI ist deaktiviert.', 'GOTHAM AI is disabled.')));
  else if (access === 'offline_mode') block(new AiError('offline_mode', tr('Offline-Modus: Es wird nichts an Claude gesendet.', 'Offline mode: nothing is sent to Claude.')));
  else if (access === 'missing_key') block(new AiError('missing_key', tr('Es ist kein Anthropic-API-Schlüssel hinterlegt.', 'No Anthropic API key is stored.')));
  if (a.availability === 'unavailable' || a.availability === 'retired') {
    block(new AiError('model_required', tr(`Das zugewiesene Modell „${a.modelId}“ ist nicht verfügbar. Bitte ein Modell auswählen.`, `The assigned model "${a.modelId}" is not available. Please choose a model.`), { detail: { mode, modelId: a.modelId } }));
  }
  if (web && webSupported === false) {
    block(new AiError('model_required', tr(`Das Modell „${a.modelId}“ unterstützt laut Modellliste keine Websuche. Websuche ausschalten oder ein anderes Modell zuweisen.`, `According to the model list, "${a.modelId}" does not support web search. Switch web search off or assign another model.`), { detail: { mode, modelId: a.modelId, reason: 'web_search_unsupported' } }));
  }
  if (web && req.background) block(new AiError('disabled', tr('Die Websuche läuft nie im Hintergrund, nur auf Freigabe des Nutzers.', 'Web search never runs in the background, only on the user\'s approval.')));
  if (!price && !allowUnknownPrice()) {
    block(new AiError('budget', tr(`Preis unbekannt: Für „${a.modelId}“ ist kein Preis hinterlegt, deshalb wird nicht gesendet.`, `Price unknown: no price is stored for "${a.modelId}", so nothing is sent.`), { detail: { reason: 'price_unknown', model: a.modelId } }));
  } else if (price ? state.blocked === 'day' || state.blocked === 'month' : state.blocked) {
    block(new AiError('budget', tr('Das Budget ist erschöpft.', 'The budget is used up.'), { detail: { reason: state.blocked } }));
  } else {
    const room = price
      ? (Math.min(state.day.remainingUsd, state.month.remainingUsd) - worstCaseUsd(price, inputTokens + reserveTokens, 0, caching, rereadTokens) - maxSearchUsd) * 1_000_000 / Math.max(price.out, 1e-12)
      : Math.min(state.day.remainingTokens, state.month.remainingTokens) - inputTokens - reserveTokens;
    if (room < Math.min(MIN_OUTPUT_TOKENS, maxOutputTokens)) {
      block(new AiError('budget', web
        ? tr(`Diese Anfrage würde mit der Websuche (bis ${fmtUsd(maxSearchUsd)}) das Budget überschreiten.`, `With web search (up to ${maxSearchUsd.toFixed(4)} USD) this request would exceed the budget.`)
        : tr('Diese Anfrage würde das Budget überschreiten.', 'This request would exceed the budget.'), { detail: { reason: 'request_too_expensive', inputTokens, ...(web ? { webSearchUsd: maxSearchUsd } : {}) } }));
    }
  }

  const notes = [...built.notes];
  notes.push(toolAccess === 'own'
    ? tr(`Werkzeuge dürfen eigene Inhalte nachladen (Dokumentabschnitte, Objektakten): höchstens ${maxToolRounds} Runden, je Ergebnis höchstens ${MAX_TOOL_RESULT_CHARS} Zeichen. Jedes Ergebnis erscheint im Verlauf.`,
      `Tools may load own content (document passages, object files): at most ${maxToolRounds} rounds, ${MAX_TOOL_RESULT_CHARS} characters per result. Every result is shown in the conversation.`)
    : toolAccess === 'public'
      ? tr(`Werkzeuge liefern nur öffentliche Daten (Ereignisse, Meldungen): höchstens ${maxToolRounds} Runden. Eigene Inhalte sind nicht freigegeben.`, `Tools only return public data (events, news): at most ${maxToolRounds} rounds. Own content is not released.`)
      : web
        ? tr('Anwendungswerkzeuge sind für diese Frage abgeschaltet; freigegeben ist nur die Websuche. Ruft das Modell trotzdem ein Werkzeug, wird es abgelehnt (eine zusätzliche Runde).', 'Application tools are switched off for this question; only web search is released. If the model still calls a tool, it is declined (one extra round).')
        : tr('Werkzeuge sind für diese Frage abgeschaltet.', 'Tools are switched off for this question.'));
  if (maxToolRounds) notes.push(tr('Jede Werkzeugrunde ist ein weiterer Aufruf und wird einzeln gegen das Budget geprüft.', 'Every tool round is another request and is checked against the budget separately.'));
  if (web) {
    const priceFrom = sp.source === 'user' ? tr('eigener Eintrag', 'own entry') : tr('Preisseite der Claude-API', 'Claude API pricing page');
    notes.push(tr(
      `Websuche freigegeben: höchstens ${web.max_uses} Suchen in dieser Frage zu je ${fmtUsd(sp.usdPerSearch)} (${priceFrom}), zusammen höchstens ${fmtUsd(maxSearchUsd)}. Fehlgeschlagene Suchen kosten nichts.`,
      `Web search released: at most ${web.max_uses} searches in this question at ${sp.usdPerSearch} USD each (${priceFrom}), at most ${maxSearchUsd.toFixed(4)} USD in total. Failed searches are free.`));
    const num = (n: number) => n.toLocaleString('de-DE');
    const resultTokens = reserveTokens - rereadTokens;
    const reserveIntro = tr(
      `Suchergebnisse zählen als Eingabe-Tokens, auch in späteren Fragen dieser Unterhaltung, und nach jeder Suche liest das Modell die bisherige Anfrage erneut. Die Obergrenze rechnet deshalb mit ${num(reserveTokens)} zusätzlichen Eingabe-Tokens: ${num(resultTokens)} für neue Suchergebnisse (je Suche rund ${num(WEB_RESULT_TOKENS_PER_SEARCH)}) zum höchsten Eingabepreis und ${num(rereadTokens)} für das erneute Lesen`,
      `Search results count as input tokens, in later questions of this conversation too, and after each search the model reads the request so far again. The upper bound therefore reserves ${reserveTokens} extra input tokens: ${resultTokens} for new search results (about ${WEB_RESULT_TOKENS_PER_SEARCH} per search) at the highest input price and ${rereadTokens} for re-reading`);
    const measured = tr(
      'Zum Vergleich gemessen: Eine Suche mit 9 Treffern brachte rund 23.000 zusätzliche Eingabe-Tokens, gut die Hälfte davon aus dem Cache.',
      'Measured for comparison: one search with 9 results added about 23,000 input tokens, more than half of them from the cache.');
    if (rereadAtCacheRead && price) {
      const p = priceFor(price, inputTokens + reserveTokens);
      const rate = (n: number) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
      const top = Math.max(p.in, p.cacheWrite ?? p.in * CACHE_WRITE_FACTOR);
      const without = maxUsdWithoutCache ?? 0;
      notes.push(tr(
        `${reserveIntro} zum Cache-Lesepreis (${rate(p.cacheRead ?? 0)} statt ${rate(top)} USD je 1 Mio. Tokens). ${measured} Dass das erneute Lesen aus dem Cache kommt, ist üblich, aber nicht garantiert: Eine einzelne Anfrage kann daher etwas teurer werden als angezeigt, ganz ohne Cache-Treffer bis ${fmtUsd(without)}. Abgerechnet und auf Tages- und Monatsbudget angerechnet wird immer der echte Verbrauch.`,
        `${reserveIntro} at the cache read price (${p.cacheRead ?? 0} instead of ${top} USD per million tokens). ${measured} Re-reading from the cache is usual but not guaranteed: a single request can therefore cost somewhat more than shown, up to ${without.toFixed(4)} USD with no cache hit at all. The actual usage is what is billed and counted against the daily and monthly budget.`));
    } else {
      const why = !caching ? tr('Prompt Caching ist aus', 'prompt caching is off') : tr('kein Cache-Lesepreis bekannt', 'no cache read price known');
      notes.push(tr(
        `${reserveIntro}, alle zum höchsten Eingabepreis (${why}). ${measured}`,
        `${reserveIntro}, all at the highest input price (${why}). ${measured}`));
    }
    notes.push(tr(
      'Die Suchanfragen formuliert das Modell aus Ihrer Frage und dem gesendeten Kontext; sie gehen an die Websuche von Anthropic. Ergebnisse aus dem Web sind als Webquelle gekennzeichnet und gelangen nur als Vorschlag mit URL in Akten. Keine Suchen über Privatpersonen.',
      'The model writes the search queries from your question and the context sent; they go to Anthropic\'s web search. Web results are marked as web sources and only reach files as proposals with their URL. No searches about private individuals.'));
    if (ws.invalidDomains.length) notes.push(tr(`Ungültige gesperrte Domains werden nicht gesendet: ${ws.invalidDomains.map((d) => `${d.entry} (${d.reason})`).join('; ')}`, `Invalid blocked domains are not sent: ${ws.invalidDomains.map((d) => `${d.entry} (${d.reason})`).join('; ')}`));
    if (webSupported == null) notes.push(tr('Ob das Modell die Websuche unterstützt, nennt die gespeicherte Modellliste nicht (ein Verbindungstest lädt sie neu). Lehnt die API die Websuche für das Modell ab, entstehen keine Kosten.', 'The stored model list does not say whether the model supports web search (a connection test reloads it). If the API rejects web search for the model, no cost arises.'));
  }
  notes.push(exactTokens != null
    ? tr('Eingabe-Tokens vom Zähl-Endpunkt der API (kostenlos; der Inhalt wurde dafür nach Ihrer Freigabe übertragen).', 'Input tokens from the API count endpoint (free; the content was transmitted for it after your approval).')
    : tokenEstimateNote());
  const webCostNote = !web ? ''
    : rereadAtCacheRead
      ? tr(` Dazu Websuche bis ${fmtUsd(maxSearchUsd)} und ${reserveTokens.toLocaleString('de-DE')} Tokens Rücklage für Suchergebnisse und erneutes Lesen, davon ${rereadTokens.toLocaleString('de-DE')} zum Cache-Lesepreis (üblich, nicht garantiert; ohne Cache-Treffer bis ${fmtUsd(maxUsdWithoutCache ?? 0)}).`,
        ` Plus web search up to ${maxSearchUsd.toFixed(4)} USD and a reserve of ${reserveTokens} tokens for search results and re-reading, ${rereadTokens} of them at the cache read price (usual, not guaranteed; up to ${(maxUsdWithoutCache ?? 0).toFixed(4)} USD with no cache hit).`)
      : tr(` Dazu Websuche bis ${fmtUsd(maxSearchUsd)} und ${reserveTokens.toLocaleString('de-DE')} Tokens Rücklage für Suchergebnisse und erneutes Lesen.`, ` Plus web search up to ${maxSearchUsd.toFixed(4)} USD and a reserve of ${reserveTokens} tokens for search results and re-reading.`);
  const costNote = price
    ? tr(`Obergrenze des ersten Aufrufs: Eingabe zum höchstmöglichen Preis (Cache-Schreiben) plus volle Ausgabe. Preis: ${price.source === 'user' ? 'eigener Eintrag' : 'Tabelle der Claude-API-Referenz'}.`,
      `Upper bound of the first request: input at the highest possible price (cache write) plus the full output. Price: ${price.source === 'user' ? 'own entry' : 'Claude API reference table'}.`) + webCostNote
    : tr(`Preis unbekannt für „${a.modelId}“: Die Kosten sind nicht schätzbar.${allowUnknownPrice() ? ' Es gilt das Token-Budget.' : ''}`, `Price unknown for "${a.modelId}": the cost cannot be estimated.${allowUnknownPrice() ? ' The token budget applies.' : ''}`);

  const needsConfirmation = ownContent || toolAccess === 'own' || !!web || !!getSetting('ai.confirmBeforeSend');
  const scopeHash = await sha256(JSON.stringify([a.modelId, mode, toolAccess, maxToolRounds, system, tools, web, all.messages]));
  const estimate: Estimate = {
    scopeHash, mode, model: { id: a.modelId, availability: a.availability }, access, sections, selection: built.selection, ownContent, needsConfirmation,
    toolAccess, ownDataTools: toolAccess === 'own' ? OWN_TOOLS : [], maxToolRounds, maxToolResultChars: MAX_TOOL_RESULT_CHARS,
    chars, inputTokens, tokenMethod: exactTokens != null ? 'api' : 'local', maxOutputTokens,
    cost: { priceKnown: !!price, priceSource: price?.source ?? null, priceLabel: priceLabel(price), inputUsd: price ? inputCost.usd : null, maxUsd, note: costNote },
    webSearch: {
      enabled: !!web, supported: webSupported, maxUses: ws.maxUses, usdPerSearch: sp.usdPerSearch, priceSource: sp.source,
      maxSearchUsd, reserveTokens, rereadTokens, rereadAtCacheRead, maxUsdWithoutCache, blockedDomains: ws.blockedDomains, invalidDomains: ws.invalidDomains,
    },
    budget: state, blocked, notes,
  };
  return { built, mode, toolAccess, cut, system, tools, web, toolsKey, messages: all.messages, estimate };
}

/**
 * Was würde gesendet und was kostet es höchstens? Ohne `exact` liest das nur lokal und sendet nichts. Die Aufstellung nennt
 * jeden Abschnitt mit Größe; `scopeHash` bestätigt genau diesen Umfang gegenüber `send`.
 * `exact: true` zählt die Eingabe genau über den Zähl-Endpunkt der API (kostenlos, aber der Inhalt geht dafür an
 * Anthropic) und verlangt deshalb `confirm` mit dem bestätigten `scopeHash`. `send` nutzt die Zählung danach für die
 * Budgetprüfung des ersten Aufrufs.
 */
export async function estimate(req: SendRequest, opts: { exact?: boolean } = {}): Promise<Estimate> {
  if (req.convId) await openConversation(req.convId);
  const p = await prepare(req);
  if (!opts.exact) return p.estimate;
  if (req.confirm !== p.estimate.scopeHash) {
    throw new AiError('consent_required', tr('Für die genaue Zählung geht der Inhalt an Anthropic. Bitte zuerst den angezeigten Umfang bestätigen.', 'For the exact count the content goes to Anthropic. Please confirm the displayed scope first.'), { detail: { estimate: p.estimate } });
  }
  const none = p.toolAccess === 'none' && !p.web;
  const tokens = await countTokens({ mode: p.mode, system: p.system, messages: p.messages, tools: p.tools, webSearch: p.web, toolChoice: none ? { type: 'none' } : undefined, cacheConversation: true, signal: req.signal });
  exactCounts.set(p.estimate.scopeHash, { tokens, at: Date.now() });
  return (await prepare(req, tokens)).estimate;
}

/* ── Senden ───────────────────────────────────────────────────────────── */
const fail = (convId: string, e: unknown): SendResult => {
  const err = toAiError(e);
  runs.delete(convId);
  patch(convId, { status: err.kind === 'aborted' ? 'idle' : 'error', error: err.kind === 'aborted' ? null : errorView(err), streaming: null, retry: null, pending: [] });
  return { status: 'error', convId, error: errorView(err) };
};

const newRun = (p: { mode: AiMode; toolAccess: ToolAccess; maxRounds: number; cut: HistoryCut; web: WebSearchTool20260318 | null; webUsed?: number; firstInputTokens?: number; background?: boolean }, signal?: AbortSignal): Run => {
  const controller = new AbortController();
  signal?.addEventListener('abort', () => controller.abort(), { once: true });
  if (signal?.aborted) controller.abort();
  return { ...p, webUsed: p.webUsed ?? 0, rounds: 0, resumes: 0, controller, results: new Map(), calls: [], foreignResult: false };
};

/**
 * Sendet eine Frage. Vor jedem Netzaufruf stehen Zugang, Modell, Budget und die Bestätigung des Datenumfangs:
 * Ohne passendes `confirm` (siehe `estimate`) wird nichts gesendet, sobald eigene Inhalte beteiligt sind, die Websuche
 * freigegeben ist oder `ai.confirmBeforeSend` gilt. Wirft nicht; Fehler stehen im Ergebnis und im Zustand der Unterhaltung.
 */
export async function send(req: SendRequest): Promise<SendResult> {
  let convId = req.convId ?? '';
  try {
    if (convId) { if (!(await openConversation(convId))) throw new AiError('invalid_input', tr('Diese Unterhaltung gibt es nicht mehr.', 'This conversation no longer exists.')); }
    if (convId && runs.has(convId)) throw new AiError('invalid_input', tr('In dieser Unterhaltung läuft bereits eine Anfrage.', 'A request is already running in this conversation.'));
    const p = await prepare({ ...req, convId: convId || null });
    // Sperren (Schlüssel, Offline-Modus, Modell, Budget) vor allem anderen: Es wird nichts gespeichert und nichts gesendet
    if (p.estimate.blocked) throw new AiError(p.estimate.blocked.kind, p.estimate.blocked.message, { detail: p.estimate.blocked.detail });
    if (p.estimate.needsConfirmation && req.confirm !== p.estimate.scopeHash) {
      throw new AiError('consent_required',
        req.confirm
          ? tr('Der Umfang der Anfrage hat sich seit der Bestätigung geändert. Bitte die neue Aufstellung bestätigen.', 'The scope of the request changed since it was confirmed. Please confirm the new summary.')
          : tr('Vor dem Senden muss der angezeigte Datenumfang bestätigt werden.', 'The displayed data scope must be confirmed before sending.'),
        { detail: { estimate: p.estimate } });
    }
    await assertAccess({ background: req.background });
    const model = await resolveModel(p.mode, req.signal);
    // Erst jetzt ist die Modellliste sicher geladen: ein Modell ohne Websuche nicht mit Websuche anfragen
    if (p.web && model.webSearch === false) {
      throw new AiError('model_required', tr(`Das Modell „${model.id}“ unterstützt laut Modellliste keine Websuche.`, `According to the model list, "${model.id}" does not support web search.`), { detail: { mode: p.mode, modelId: model.id, reason: 'web_search_unsupported' } });
    }
    if (!convId) convId = (await createConversation({ title: req.prompt.trim().replace(/\s+/g, ' ').slice(0, 80), caseId: req.caseId ?? null, mode: p.mode })).id;
    else if (!get(convId).messages.length && get(convId).title === tr('Neue Unterhaltung', 'New conversation')) await renameConversation(convId, req.prompt.trim().replace(/\s+/g, ' ').slice(0, 80));
    if (get(convId).mode !== p.mode) await setConversationMode(convId, p.mode);

    const counted = exactCounts.get(p.estimate.scopeHash);
    exactCounts.delete(p.estimate.scopeHash);
    const firstInputTokens = counted && Date.now() - counted.at < EXACT_TTL_MS ? counted.tokens : undefined;
    runs.set(convId, newRun({ mode: p.mode, toolAccess: p.toolAccess, maxRounds: p.estimate.maxToolRounds, cut: p.cut, web: p.web, firstInputTokens, background: req.background }, req.signal));
    patch(convId, { status: 'sending', error: null, pending: [], streaming: { text: '', citations: 0, ...(p.web ? { web: { query: null, done: 0, failed: 0 } } : {}) }, retry: null });
    await append(convId, {
      role: 'user', kind: 'prompt', text: req.prompt.trim(), content: p.built.content, scope: p.estimate.sections, passages: p.built.passages, foreign: p.built.foreign,
      toolAccess: p.toolAccess, toolsKey: p.toolsKey, ...(p.web ? { webSearch: true, webTool: p.web } : {}),
    });
    return await loop(convId);
  } catch (e) {
    if (!convId) return { status: 'error', convId: '', error: errorView(toAiError(e)) };
    return fail(convId, e);
  }
}

/**
 * Wiederholt die letzte Anfrage nach einem Fehler (Netz, Überlast, Budget nach Anhebung), ohne die Frage erneut anzuhängen,
 * oder setzt eine pausierte Antwort fort (`pause_turn`). Der Datenumfang ist derselbe, den der Nutzer für diese Frage bestätigt
 * hat, ebenso die Websuche dieser Frage.
 */
export async function retry(convId: string, signal?: AbortSignal): Promise<SendResult> {
  try {
    const st = await openConversation(convId);
    if (!st) throw new AiError('invalid_input', tr('Diese Unterhaltung gibt es nicht mehr.', 'This conversation no longer exists.'));
    if (runs.has(convId)) throw new AiError('invalid_input', tr('In dieser Unterhaltung läuft bereits eine Anfrage.', 'A request is already running in this conversation.'));
    const lastMsg = st.messages.at(-1);
    const prompt = [...st.messages].reverse().find((m) => m.kind === 'prompt');
    if (!lastMsg || !prompt || (lastMsg.role === 'assistant' && !lastMsg.error && !lastMsg.toolCalls && lastMsg.stopReason !== 'pause_turn')) {
      throw new AiError('invalid_input', tr('Es gibt keine unbeantwortete Frage.', 'There is no unanswered question.'));
    }
    const toolAccess = prompt.toolAccess ?? 'public';
    const web = prompt.webSearch ? (prompt.webTool ?? webSearchTool()) : null;
    // Suchaufrufe dieser Frage zählen gegen `max_uses`, wenn die Anfrage die Runde fortsetzt (nach Werkzeugergebnissen oder Pause)
    const continues = lastMsg.kind === 'tool_results' || lastMsg.stopReason === 'pause_turn';
    const webUsed = web && continues ? turnOf(st.messages).reduce((n, m) => n + (m.role === 'assistant' ? searchCalls(m.content) : 0), 0) : 0;
    runs.set(convId, newRun({ mode: st.mode, toolAccess, maxRounds: roundsFor(toolAccess, !!web), cut: withEpoch(historyCut(st.messages), st.messages), web, webUsed }, signal));
    patch(convId, { status: 'sending', error: null, pending: [], streaming: { text: '', citations: 0, ...(web ? { web: { query: null, done: 0, failed: 0 } } : {}) }, retry: null });
    return await loop(convId);
  } catch (e) {
    return fail(convId, e);
  }
}

const isTainted = (messages: ChatMessage[]) => messages.some((m) => m.foreign);

/** Fehlerangabe zum Ende einer Antwort; null = vollständig */
function stopProblem(message: { stop_reason: string | null; stop_details?: { category?: string | null; explanation?: string | null } | null }, hasToolUse: boolean): AiError | null {
  switch (message.stop_reason) {
    case 'refusal': return refusalError(message.stop_details);
    case 'max_tokens': return new AiError('truncated', hasToolUse
      ? tr('Die Antwort wurde an der Ausgabegrenze abgeschnitten; der begonnene Werkzeugaufruf wird nicht ausgeführt.', 'The answer was cut off at the output limit; the started tool call is not executed.')
      : tr('Die Antwort wurde an der Ausgabegrenze abgeschnitten.', 'The answer was cut off at the output limit.'));
    case 'model_context_window_exceeded': return new AiError('too_large', tr('Der Verlauf ist zu groß für das Modell; die Antwort ist unvollständig.', 'The conversation is too large for the model; the answer is incomplete.'));
    case 'pause_turn': return new AiError('truncated', tr(
      `Das Modell hat die Antwort nach ${MAX_PAUSE_RESUMES} Fortsetzungen noch nicht abgeschlossen. „Erneut versuchen“ setzt sie fort (weiterer Aufruf, Budget wird geprüft).`,
      `The model has not finished the answer after ${MAX_PAUSE_RESUMES} continuations. "Retry" continues it (another request, budget is checked).`));
    default: return null;
  }
}

async function loop(convId: string): Promise<SendResult> {
  const run = runs.get(convId);
  if (!run) return fail(convId, new AiError('invalid_input', tr('Keine laufende Anfrage.', 'No running request.')));
  try {
    for (;;) {
      const st = get(convId);
      const { messages, passages } = apiMessages(st.messages, run.cut);
      // ohne Freigabe oder an der Rundengrenze: eigene Werkzeuge bleiben in der Liste (fester Präfix), dürfen aber nicht gerufen
      // werden. `tool_choice: none` sperrt auch die Websuche; deshalb nicht, solange ein Suchaufruf auf sein Ergebnis wartet.
      const last = (run.toolAccess === 'none' && !run.web) || run.rounds >= run.maxRounds;
      const noTools = last && !(run.web && pendingSearch(st.messages));
      const inputTokens = run.firstInputTokens;
      run.firstInputTokens = undefined;
      const earlierSearches = turnSearches(st.messages);
      patch(convId, { status: 'sending', streaming: { text: '', citations: 0, ...(run.web ? { web: get(convId).streaming?.web ?? { query: null, done: 0, failed: 0 } } : {}) }, retry: null });
      let res;
      try {
        res = await runMessage({
          mode: run.mode, purpose: 'chat', conversationId: convId, system: chatSystem(), messages, tools: toolDefinitions(),
          webSearch: run.web, webSearchesLeft: run.web ? Math.max(0, (run.web.max_uses ?? 0) - run.webUsed) : undefined,
          toolChoice: noTools ? { type: 'none' } : undefined, cacheConversation: true, inputTokens, background: run.background, signal: run.controller.signal,
          onText: (_d, snapshot) => patch(convId, { status: 'sending', retry: null, streaming: { ...(get(convId).streaming ?? { text: '', citations: 0 }), text: scrub(snapshot) } }),
          onCitation: () => patchStream(convId, { citations: (get(convId).streaming?.citations ?? 0) + 1 }),
          onRetry: (info) => patch(convId, { status: 'retrying', retry: info, streaming: { text: '', citations: 0, ...(run.web ? { web: get(convId).streaming?.web ?? { query: null, done: 0, failed: 0 } } : {}) } }),
          onWebSearch: (e: WebSearchEvent) => {
            const w = get(convId).streaming?.web ?? { query: null, done: 0, failed: 0 };
            patchStream(convId, { web: e.phase === 'query' ? { ...w, query: e.query } : { query: null, done: w.done + (e.errorCode ? 0 : 1), failed: w.failed + (e.errorCode ? 1 : 0) } });
          },
        });
      } catch (e) {
        const err = toAiError(e);
        const partial = get(convId).streaming?.text ?? '';
        // Was bis zum Abbruch ankam, bleibt sichtbar und als abgebrochen gekennzeichnet
        if (partial.trim()) await append(convId, { role: 'assistant', kind: 'answer', text: partial, content: [{ type: 'text', text: partial }], error: errorView(err), stopReason: err.kind });
        throw err;
      }
      const content = res.message.content;
      const uses = content.filter((b) => b.type === 'tool_use');
      const searches = webSearchesOf(content, res.webResultAt, Date.now(), earlierSearches);
      run.webUsed += searchCalls(content);
      const answer = await citedAnswer(content, passages, [...earlierSearches, ...searches]);
      const usage = {
        model: res.usage.model, input: res.usage.input, output: res.usage.output, cacheRead: res.usage.cacheRead, cacheWrite: res.usage.cacheWrite, costUsd: res.usage.costUsd, priceKnown: res.usage.priceKnown,
        ...(res.usage.webSearches ? { webSearches: res.usage.webSearches } : {}),
      };
      const paused = res.message.stop_reason === 'pause_turn';
      const resume = paused && run.resumes < MAX_PAUSE_RESUMES;
      const problem = resume ? null : stopProblem(res.message, uses.length > 0);
      // Werkzeuge nur bei regulärem `tool_use`: nie nach Ablehnung, abgeschnittener Eingabe oder an der Rundengrenze
      const wantsTools = res.message.stop_reason === 'tool_use' && uses.length > 0 && !last;
      const calls: ToolCallView[] = wantsTools ? uses.slice(0, MAX_CALLS_PER_ROUND).map((u) => {
        const def = TOOLS.find((t) => t.name === u.name);
        return { id: u.id, name: String(u.name).slice(0, 80), tool: def?.name ?? null, label: def ? { de: def.de, en: def.en } : null, input: u.input, status: 'running' as const, note: null, effects: [], resultChars: null };
      }) : [];
      const msg = await append(convId, {
        role: 'assistant', kind: 'answer', text: answer.text || textOf(res.message), content: toParams(content), segments: answer.segments, sources: answer.sources,
        usage, stopReason: res.message.stop_reason, toolCalls: calls.length ? calls : undefined,
        ...(searches.length ? { webSearches: searches } : {}),
        ...(answer.webSources.length ? { webSources: answer.webSources } : {}),
        // Suchergebnisse sind fremde Inhalte: danach brauchen Werkzeuge mit Wirkung eine Bestätigung
        ...(hasWebResults(content) ? { foreign: true } : {}),
        ...(problem ? { error: errorView(problem) } : {}),
      });
      patch(convId, { model: res.model.id });
      if (resume) {
        // `pause_turn`: Antwort unverändert im Verlauf, ohne neue Nutzernachricht erneut senden; die API setzt die Runde fort
        run.resumes++;
        continue;
      }
      patch(convId, { streaming: null });
      if (!wantsTools) {
        runs.delete(convId);
        patch(convId, { status: 'idle', pending: [], retry: null });
        bus.emit('data:changed', { table: 'ai_messages', id: convId });
        return { status: 'done', convId, message: msg };
      }

      run.rounds++;
      run.results = new Map();
      run.calls = calls;
      run.foreignResult = false;
      // überzählige Aufrufe einer Runde werden nicht ausgeführt
      for (const u of uses.slice(MAX_CALLS_PER_ROUND)) run.results.set(u.id, { type: 'tool_result', tool_use_id: u.id, is_error: true, content: `Nicht ausgeführt: höchstens ${MAX_CALLS_PER_ROUND} Werkzeugaufrufe je Runde.` });
      const tainted = isTainted(get(convId).messages);
      for (const call of calls) {
        if (run.toolAccess === 'none') {
          // nur die Websuche ist freigegeben: Anwendungswerkzeuge werden nicht ausgeführt
          settle(run, call, 'denied', tr('Für diese Frage ist nur die Websuche freigegeben; Werkzeuge der Anwendung sind abgeschaltet.', 'Only web search is released for this question; application tools are switched off.'), true,
            'Nicht ausgeführt: Für diese Frage sind Werkzeuge der Anwendung abgeschaltet; freigegeben ist nur die Websuche.');
          continue;
        }
        const v = validateToolCall(call.name, call.input);
        if (!v.ok) { settle(run, call, 'rejected', v.message, true, JSON.stringify({ abgelehnt: v.message, eingabe: JSON.stringify(call.input ?? null).slice(0, 2000) })); continue; }
        const policy = policyFor(v.tool, { tainted, ownDataAllowed: run.toolAccess === 'own' });
        if (policy.run === 'deny') { settle(run, call, 'denied', policy.reason.de, true); continue; }
        if (policy.run === 'confirm') { call.status = 'awaiting'; call.note = tr(policy.reason.de, policy.reason.en); continue; }
        await execute(convId, run, call);
      }
      await updateMeta(convId, { ...msg, toolCalls: [...calls] });
      const pending = calls.filter((c) => c.status === 'awaiting');
      if (pending.length) {
        patch(convId, { status: 'awaiting_confirmation', pending, streaming: null });
        return { status: 'awaiting_confirmation', convId, pending };
      }
      await finishRound(convId, run);
    }
  } catch (e) {
    return fail(convId, e);
  }
}

function settle(run: Run, call: ToolCallView, status: ToolCallStatus, note: string, isError: boolean, text?: string): void {
  call.status = status;
  call.note = note;
  const content = text ?? note;
  call.resultChars = content.length;
  run.results.set(call.id, { type: 'tool_result', tool_use_id: call.id, content, ...(isError ? { is_error: true } : {}) });
}

async function execute(convId: string, run: Run, call: ToolCallView): Promise<void> {
  const v = validateToolCall(call.name, call.input);
  if (!v.ok) return settle(run, call, 'rejected', v.message, true);
  call.status = 'running';
  try {
    const out = await executeTool(v, { signal: run.controller.signal, caseId: get(convId).caseId });
    call.effects = out.effects;
    if (out.foreign) run.foreignResult = true;
    settle(run, call, 'done', '', false, toolResultText(out.data, MAX_TOOL_RESULT_CHARS));
    call.note = null;
  } catch (e) {
    if (toAiError(e).kind === 'aborted' && run.controller.signal.aborted) throw e;
    // Nur Meldungen der Werkzeuge selbst gehen an das Modell; alles andere bleibt lokal im Protokoll
    const message = e instanceof ToolFailure ? e.message : 'Das Werkzeug ist fehlgeschlagen.';
    if (!(e instanceof ToolFailure)) console.error(`Werkzeug ${call.name} fehlgeschlagen`, e instanceof Error ? scrub(e.message) : e);
    settle(run, call, 'failed', scrub(message), true);
  }
}

/** Ergebnisse der Runde als Nutzernachricht mit `tool_result`-Blöcken anhängen. */
async function finishRound(convId: string, run: Run): Promise<void> {
  const content: ToolResultBlockParam[] = [...run.results.values()];
  const assistant = [...get(convId).messages].reverse().find((m) => m.role === 'assistant' && m.toolCalls);
  if (assistant) await updateMeta(convId, { ...assistant, toolCalls: [...run.calls] });
  await append(convId, { role: 'user', kind: 'tool_results', text: '', content, foreign: run.foreignResult, toolCalls: [...run.calls] });
}

/**
 * Entscheidung des Nutzers über einen wartenden Werkzeugaufruf. Erst wenn alle Aufrufe der Runde entschieden sind, geht es
 * weiter. Ein abgelehnter Aufruf wird nicht ausgeführt; das Modell erfährt nur die Ablehnung.
 */
export async function decideTool(convId: string, callId: string, approve: boolean): Promise<SendResult> {
  const run = runs.get(convId);
  const call = run?.calls.find((c) => c.id === callId);
  if (!run || !call || call.status !== 'awaiting') {
    return { status: 'error', convId, error: errorView(new AiError('invalid_input', tr('Dieser Werkzeugaufruf wartet nicht (mehr) auf eine Entscheidung.', 'This tool call is not (or no longer) waiting for a decision.'))) };
  }
  try {
    if (approve) {
      patch(convId, { status: 'sending' });
      await execute(convId, run, call);
    } else settle(run, call, 'declined', tr('Der Nutzer hat die Ausführung abgelehnt.', 'The user declined the execution.'), true, 'Der Nutzer hat die Ausführung abgelehnt.');
    await rpc('system.log', { level: 'info', scope: 'ai', message: `Werkzeug ${call.name} ${approve ? 'vom Nutzer bestätigt' : 'vom Nutzer abgelehnt'} (${call.status})` }).catch(() => undefined);
    const pending = run.calls.filter((c) => c.status === 'awaiting');
    patch(convId, { pending, status: pending.length ? 'awaiting_confirmation' : 'sending' });
    if (pending.length) {
      const assistant = [...get(convId).messages].reverse().find((m) => m.role === 'assistant' && m.toolCalls);
      if (assistant) await updateMeta(convId, { ...assistant, toolCalls: [...run.calls] });
      return { status: 'awaiting_confirmation', convId, pending };
    }
    await finishRound(convId, run);
    return await loop(convId);
  } catch (e) {
    return fail(convId, e);
  }
}

/** Bricht die laufende Anfrage ab (Streaming, Wartezeit vor einer Wiederholung oder offene Bestätigungen). */
export function abort(convId: string): void {
  const run = runs.get(convId);
  if (!run) return;
  run.controller.abort();
  // wartet die Unterhaltung nur auf eine Entscheidung, läuft kein Aufruf, der den Abbruch bemerken würde
  if (get(convId).status === 'awaiting_confirmation') {
    for (const c of run.calls) if (c.status === 'awaiting') { c.status = 'expired'; c.note = tr('Nicht ausgeführt: Die Anfrage wurde abgebrochen.', 'Not executed: the request was cancelled.'); }
    const assistant = [...get(convId).messages].reverse().find((m) => m.role === 'assistant' && m.toolCalls);
    if (assistant) updateMeta(convId, { ...assistant, toolCalls: [...run.calls] }).catch((e) => console.error('Verlauf nicht gespeichert', e instanceof Error ? e.message : e));
    runs.delete(convId);
    patch(convId, { status: 'idle', pending: [], streaming: null, retry: null });
  }
}

/* ── Hook ─────────────────────────────────────────────────────────────── */
export interface ChatApi {
  state: ChatState;
  send(req: Omit<SendRequest, 'convId'>): Promise<SendResult>;
  estimate(req: Omit<SendRequest, 'convId'>): Promise<Estimate>;
  decideTool(callId: string, approve: boolean): Promise<SendResult>;
  abort(): void;
}
const NONE = blank('');
/** Zustand und Aktionen einer Unterhaltung. `convId` null: leerer Zustand; `send` legt dann eine neue Unterhaltung an. */
export function useChat(convId: string | null): ChatApi {
  const state = useChats((s) => (convId ? s.byId[convId] : undefined)) ?? NONE;
  useEffect(() => {
    if (convId) openConversation(convId).catch((e) => patch(convId, { status: 'error', error: errorView(toAiError(e)) }));
  }, [convId]);
  return {
    state,
    send: (req) => send({ ...req, convId }),
    estimate: (req) => estimate({ ...req, convId }),
    decideTool: (callId, approve) => decideTool(convId ?? '', callId, approve),
    abort: () => { if (convId) abort(convId); },
  };
}

/** Auswahl der Anwendung als Kontextverweise: aktiver Fall, ausgewählte Objekte, Dokumente, Meldungen und Ereignisse. */
export function selectionContext(): { caseId: string | null; refs: AiContextRef[] } {
  const { items, activeCaseId } = useSelection.getState();
  const refs: AiContextRef[] = [];
  for (const i of items) {
    if (i.kind === 'entity' || i.kind === 'document' || i.kind === 'article' || i.kind === 'event' || i.kind === 'case') refs.push({ kind: i.kind, id: i.id, label: i.label });
    else if (i.kind === 'geoitem' && i.item) refs.push({ kind: 'geoitem', id: i.id, label: i.label, data: { title: i.item.title, summary: i.item.summary, lat: i.item.lat, lon: i.item.lon, eventTime: i.item.eventTime, sourceName: i.item.sourceName, url: i.item.url } });
  }
  return { caseId: activeCaseId, refs };
}

/** Nur für Tests */
export function resetChats(): void { runs.clear(); loading.clear(); useChats.setState({ byId: {} }); }
