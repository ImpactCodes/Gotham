/**
 * Öffentliche Logik von GOTHAM AI (Anforderung 23). Komponenten importieren nur von hier.
 *
 *   const est = await estimate({ prompt, ctx, mode });                  // lokal: Umfang, Tokens, Kosten, Sperren
 *   const r = await send({ prompt, ctx, mode, confirm: est.scopeHash });  // erst nach Bestätigung des Umfangs
 *   const { state } = useChat(convId);                                   // Verlauf, Streaming, offene Bestätigungen
 *
 * Kein Netzaufruf ohne Schlüssel, mit „KI aus“, im Offline-Modus oder über dem Budget. Dokumente, Meldungen und
 * Werkzeugergebnisse sind Daten. Bilder (auch Kamerabilder) werden nie gesendet. Ausführliche Beschreibung: docs/handover/L-AI.md.
 */
export {
  useChat, useChats, send, estimate, retry, decideTool, abort, createConversation, listConversations, openConversation,
  renameConversation, setConversationMode, deleteConversation, selectionContext, apiMessages, historyCut,
  MAX_TOOL_ROUNDS, MAX_TOOL_RESULT_CHARS, HISTORY_TOKENS,
  type ChatApi, type ChatMessage, type ChatState, type ChatStatus, type ConversationInfo, type Estimate, type SendRequest, type SendResult,
  type ToolAccess, type ToolCallStatus, type ToolCallView, type HistoryCut, type WebSearchEstimate, type StreamingWeb,
} from './chat';
export {
  webSearchSettings, setWebSearchSettings, normalizeDomain, webErrorText, safeUrl,
  DEFAULT_WEB_MAX_USES, MAX_WEB_MAX_USES, MAX_BLOCKED_DOMAINS, MAX_PAUSE_RESUMES, WEB_RESULT_TOKENS_PER_SEARCH, WEB_SEARCH_TOOL_TYPE,
  type WebSearchSettings, type WebSearchCall, type WebResult, type WebSource, type WebSearchErrorCode,
} from './web';
export {
  MODES, DEFAULT_MODELS, modeDef, isMode, useModels, refreshModels, restoreModels, testConnection, assignment, assignments, assignModel,
  selectableModels, resolveModel, accessState, assertAccess, keyPresent, setPrice,
  type AiMode, type Effort, type ModeDef, type ModelView, type Assignment, type Availability, type AccessState,
} from './models';
export {
  PRICE_TABLE, PRICE_TABLE_DATE, PRICE_TABLE_SOURCE, priceOf, priceLabel, webSearchPrice, webSearchUsd, setWebSearchPrice,
  WEB_SEARCH_USD_PER_SEARCH, WEB_SEARCH_PRICE_DATE, WEB_SEARCH_PRICE_SOURCE,
  type Price, type PriceInput, type TableEntry, type WebSearchPrice,
} from './prices';
export {
  budget, useBudget, usageHistory, sumUsage, usageByDay, costOf, worstCaseUsd, estimateTokens, allowUnknownPrice, DEFAULT_TOKEN_BUDGET, MIN_OUTPUT_TOKENS,
  CHARS_PER_TOKEN, tokenEstimateNote, purposeParts, ABORT_OUTPUT_ALLOWANCE,
  type BudgetState, type BudgetPeriod, type BudgetBlock, type UsageRecord, type UsageTotals, type TokenUsage, type Cost, type UsageOutcome,
} from './budget';
export { rateLimitPausedUntil, countTokens, type RetryInfo } from './client';
export { AiError, aiFailLabel, errorView, toAiError, type AiErrorView, type AiFailKind } from './errors';
export {
  TOOLS, validateToolCall, policyFor, toolDefinitions, toolDef, RELATION_TYPES, STRICT_OPTIONAL_PARAMS_LIMIT, strictSelection, optionalParamCount,
  type ToolDef, type ToolName, type ToolClass, type ToolEffect, type Policy,
} from './tools';
export { REGION_IDS, regionName } from './regions';
export { saveAsEvidence, type CitedAnswer, type SourceRef, type AnswerSegment, type Passage, type Selection, type QuoteLocation, type EvidenceTarget, type EvidenceOutcome } from './rag';
export type { ContextSection, SectionKind } from './context';
export type { TaskEstimate, TaskDocument, DocRef } from './task';
export {
  extractEntities, estimateExtraction, extractionAvailable, EXTRACT_CATEGORIES, CATEGORY_KIND,
  type ExtractionResult, type ExtractedProposal, type ExtractCategory, type ExtractOptions, type ProposalKind,
} from './extract';
export {
  findContradictions, estimateContradictions, CONTRADICTION_ASPECTS, ASPECT_LABEL,
  type Contradiction, type ContradictionResult, type ContradictionAspect, type ContradictionOptions,
} from './contradictions';
export { summarizeDocument, estimateSummary, type SummaryResult, type SummaryOptions } from './summary';
export {
  listProposals, acceptProposal, rejectProposal, proposeFromWeb, WEB_PROPOSAL_KINDS,
  type ProposalView, type ProposalQuery, type ProposalStatus, type Decision, type AcceptChoice, type Candidate,
  type WebEvidence, type WebProposalInput, type WebProposalKind,
} from './proposals';
