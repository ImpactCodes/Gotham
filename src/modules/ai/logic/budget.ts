/**
 * Tokens, Kosten, Budgets und Verbrauchshistorie.
 *  - Verbrauch kommt ausschließlich aus den `usage`-Feldern der Antwort (SDK-Typ `Usage`: `input_tokens`, `output_tokens`,
 *    `cache_read_input_tokens`, `cache_creation_input_tokens`) und steht je Aufruf in `ai_usage`.
 *  - Kosten nach `prices.ts`. Ohne Preis bleibt `price_known = 0`, die Kosten zählen nicht in USD. Websuchen
 *    (`usage.server_tool_use.web_search_requests`) kosten je Suche den Preis aus `prices.ts`; ihre Zahl steht im Zweck.
 *  - Budgets sperren hart vor dem Senden: Eine Anfrage, deren Eingabe plus höchstmögliche Ausgabe das Tages- oder
 *    Monatsbudget überschritte, wird nicht gesendet; `max_tokens` wird auf den bezahlbaren Rest begrenzt. Laufende Anfragen
 *    sind reserviert, damit zwei gleichzeitige Anfragen das Budget nicht gemeinsam überschreiten.
 *  - Modelle ohne Preis („Preis unbekannt“) werden ohne ausdrückliche Freigabe (`ai.allowUnknownPrice`) nicht benutzt; mit
 *    Freigabe gilt statt des USD-Budgets ein Token-Budget.
 */
import { useEffect, useState } from 'react';
import type { Usage } from '@anthropic-ai/sdk/resources/messages';
import { bus } from '@/core/bus';
import type { Row } from '@/core/contracts';
import { db } from '@/core/db';
import { tr } from '@/core/i18n';
import { getCustom, getSetting } from '@/core/settings';
import { AiError } from './errors';
import { CACHE_WRITE_FACTOR, priceFor, priceOf, webSearchUsd, type Price } from './prices';

/* ── Tokens ───────────────────────────────────────────────────────────── */
/**
 * Lokale Schätzung, ausdrücklich keine Zählung: ein Token je `CHARS_PER_TOKEN` Zeichen der Anfrage (JSON von System,
 * Werkzeugen, Nachrichten und Ausgabeschema), aufgerundet. Sie soll eher zu hoch liegen, damit Obergrenze und Budgetsperre
 * vor dem Senden auf der sicheren Seite sind. Die genaue Zahl liefert nur der Zähl-Endpunkt der API (`countTokens` in
 * `client.ts`), und dafür verlässt der Inhalt bereits den Rechner.
 *
 * Kalibriert am Live-Test vom 18.12.2026 (docs/TESTPROTOKOLL-KI.md, Befund 2). Der frühere Wert 3 lag in allen Fällen rund
 * ein Drittel zu niedrig. Gemessen (Zeichen der Anfrage je echtem Eingabe-Token, Eingabe = input + Cache lesen + Cache schreiben):
 *  - Chat „Hallo“ mit System und 14 strengen Werkzeugen, Haiku 5.5: ≥ 18.811 Zeichen, count_tokens 9.290 → 2,02
 *  - Chat „Hallo“ ohne `strict`, Haiku 5.5: ≥ 18.160 Zeichen, echte Eingabe bis 9.107 → 1,99
 *  - Extraktion (Dokument, JSON-Schema), Haiku 5.5: ≥ 5.068 Zeichen, echte Eingabe 2.818 → 1,80
 *  - Widersprüche (zwei Dokumente, JSON-Schema), Sonnet 5.5: ≥ 5.497 Zeichen, echte Eingabe 3.047 → 1,80
 * Die API zählt mehr als den sichtbaren Text (eigene Anweisungen für Werkzeuge und strukturierte Ausgabe), JSON und deutscher
 * Text zerfallen in kurze Tokens. 1,6 liegt gut 10 % unter dem kleinsten gemessenen Wert: Die Schätzung lag damit in allen
 * belegten Fällen 12 bis 27 % über dem echten Wert. Längerer Fließtext wird eher noch stärker überschätzt; das ist gewollt.
 * Budgets in Tokens, die eine Textmenge begrenzen (Dokumentabschnitte, Verlauf), sind in Zeichen festgelegt, damit die
 * Kalibrierung nicht ändert, wie viel Text gesendet wird.
 */
export const CHARS_PER_TOKEN = 1.6;
export const estimateTokens = (text: string | number): number => Math.ceil((typeof text === 'number' ? text : text.length) / CHARS_PER_TOKEN);
/** Hinweis für Schätzungen in der Oberfläche */
export const tokenEstimateNote = (): string => tr(
  `Tokenzahlen sind lokal geschätzt (ein Token je ${String(CHARS_PER_TOKEN).replace('.', ',')} Zeichen, bewusst eher zu hoch), keine Zählung der API.`,
  `Token numbers are estimated locally (one token per ${CHARS_PER_TOKEN} characters, deliberately on the high side), not counted by the API.`,
);

export interface TokenUsage {
  input: number; output: number; cacheRead: number; cacheWrite: number;
  /** Websuchen dieses Aufrufs (`usage.server_tool_use.web_search_requests`), je Suche zum Preis aus `prices.ts` berechnet */
  webSearches?: number;
}
/** `usage` der API; `server_tool_use` nur bei Server-Werkzeugen (Websuche) */
export type ApiUsage = Pick<Usage, 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens'> & {
  server_tool_use?: { web_search_requests?: number | null } | null;
};
export const fromApiUsage = (u: ApiUsage): TokenUsage => {
  const searches = Math.max(0, Math.floor(Number(u.server_tool_use?.web_search_requests ?? 0)) || 0);
  return {
    input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0,
    ...(searches > 0 ? { webSearches: searches } : {}),
  };
};
export const totalTokens = (u: TokenUsage) => u.input + u.output + u.cacheRead + u.cacheWrite;
/** Größe der Eingabe insgesamt: `input_tokens` ist nur der nicht gecachte Rest (Referenz `prompt-caching.md`). */
export const promptTokens = (u: TokenUsage) => u.input + u.cacheRead + u.cacheWrite;

/* ── Verbrauch eines nicht regulär beendeten Aufrufs ──────────────────── */
/**
 * Pauschale in Ausgabe-Tokens für das, was das Modell nach dem letzten empfangenen Ereignis noch erzeugt haben kann, bis der
 * Abbruch beim Anbieter ankommt. Nicht messbar und nicht dokumentiert, deshalb eine Annahme zur sicheren Seite (verbucht
 * wird lieber zu viel). Deckt auch Denken, dessen Text nicht übertragen wird. Gedeckelt durch `max_tokens` der Anfrage.
 */
export const ABORT_OUTPUT_ALLOWANCE = 256;

/** Was von einem gestreamten Aufruf angekommen ist, bevor er abbrach oder scheiterte */
export interface StreamProgress {
  /** Der Anbieter hat die Anfrage angenommen (HTTP 200, Strom geöffnet) */
  connected: boolean;
  /** `usage` aus `message_start`, ergänzt um `message_delta`, falls angekommen; null ohne `message_start` */
  reported: ApiUsage | null;
  /** `message_delta` ist angekommen: `output_tokens` ist der Endwert */
  final: boolean;
  /** empfangene Ausgabe in Zeichen: Text, übertragenes Denken, Werkzeugnamen und -eingaben */
  outputChars: number;
  /** im Strom angekommene, gelungene Suchergebnisse (berechnet auch bei Abbruch; Fehlerergebnisse kosten nichts) */
  webSearches?: number;
}

/**
 * Verbrauch eines Aufrufs, der nicht regulär endete (Abbruch, Fehlerereignis im Strom, unlesbare Antwort). null: nichts zu
 * verbuchen, weil der Anbieter die Anfrage nicht angenommen hat.
 *
 * Die API meldet die Ausgabe-Tokens nur zweimal: in `message_start` (ein bis wenige Tokens) und als Endwert in `message_delta`
 * kurz vor `message_stop` (Referenz `typescript/claude-api/streaming.md`). Nach einem Abbruch fehlt der Endwert fast immer
 * (Live-Test 18.12., Schritt 11: verbucht wurden die 8 Tokens aus `message_start`). Deshalb:
 *  - `message_delta` angekommen: die gemeldeten Werte, genau.
 *  - sonst Eingabe und Cache aus `message_start` (dort schon vollständig), Ausgabe geschätzt: gemeldete Tokens plus empfangene
 *    Zeichen nach `estimateTokens` (eher zu hoch) plus `ABORT_OUTPUT_ALLOWANCE`, höchstens `max_tokens`.
 *  - angenommen, aber noch kein `message_start`: Eingabe nach der Schätzung bzw. Zählung vor dem Senden, Ausgabe wie oben.
 * Geschätzte Werte sind als solche gekennzeichnet (`estimated`, Zweck mit Zusatz „geschätzt“).
 */
export function partialUsage(p: StreamProgress & { inputTokens: number; maxOutputTokens: number }): { usage: TokenUsage; estimated: boolean } | null {
  // Suchen, deren Ergebnis schon ankam, sind beim Anbieter gelaufen und werden berechnet, auch ohne Endwert
  const withSearches = (u: TokenUsage): TokenUsage => {
    const n = Math.max(u.webSearches ?? 0, p.webSearches ?? 0);
    return n > 0 ? { ...u, webSearches: n } : u;
  };
  if (p.reported && p.final) return { usage: withSearches(fromApiUsage(p.reported)), estimated: false };
  if (!p.reported && !p.connected) return null;
  const base: TokenUsage = p.reported ? fromApiUsage(p.reported) : { input: Math.max(0, p.inputTokens), output: 0, cacheRead: 0, cacheWrite: 0 };
  const estimatedOutput = base.output + estimateTokens(Math.max(0, p.outputChars)) + ABORT_OUTPUT_ALLOWANCE;
  return { usage: withSearches({ ...base, output: Math.max(base.output, Math.min(estimatedOutput, Math.max(1, p.maxOutputTokens))) }), estimated: true };
}

/* ── Zweck eines Aufrufs ──────────────────────────────────────────────── */
export type UsageOutcome = 'done' | 'aborted' | 'failed';
const OUTCOME_WORD: Record<Exclude<UsageOutcome, 'done'>, string> = { aborted: 'abgebrochen', failed: 'fehlgeschlagen' };
const ESTIMATED_WORD = 'geschätzt';
const webWord = (n: number) => `${n} ${n === 1 ? 'Websuche' : 'Websuchen'}`;
const WEB_WORD = /^(\d{1,4}) Websuchen?$/;
/**
 * Zweck für `ai_usage`: „chat“, „chat (abgebrochen)“, „chat (abgebrochen, geschätzt)“, „extract (fehlgeschlagen, geschätzt)“,
 * „chat (2 Websuchen)“ … Die Tabelle hat keine eigene Spalte für Suchen; ihre Zahl steht deshalb im Zweck, ihr Preis in `cost_usd`.
 */
export function usagePurpose(base: string, outcome: UsageOutcome, estimated = false, webSearches = 0): string {
  const b = base.trim().slice(0, 50);
  const words = [...(outcome === 'done' ? [] : [OUTCOME_WORD[outcome]]), ...(estimated ? [ESTIMATED_WORD] : []), ...(webSearches > 0 ? [webWord(Math.floor(webSearches))] : [])];
  return words.length ? `${b} (${words.join(', ')})` : b;
}
/** Zerlegt den gespeicherten Zweck: Grundzweck, Ausgang, ob die Werte geschätzt sind, Zahl der Websuchen */
export function purposeParts(purpose: string): { base: string; outcome: UsageOutcome; estimated: boolean; webSearches: number } {
  const plain = { base: purpose, outcome: 'done' as UsageOutcome, estimated: false, webSearches: 0 };
  const m = /^(.*?)\s*\(([^()]*)\)$/.exec(purpose);
  if (!m) return plain;
  let outcome: UsageOutcome = 'done';
  let estimated = false;
  let webSearches = 0;
  for (const w of m[2].split(', ')) {
    const web = WEB_WORD.exec(w);
    if (w === OUTCOME_WORD.aborted && outcome === 'done') outcome = 'aborted';
    else if (w === OUTCOME_WORD.failed && outcome === 'done') outcome = 'failed';
    else if (w === ESTIMATED_WORD && !estimated) estimated = true;
    else if (web && !webSearches && Number(web[1]) > 0) webSearches = Number(web[1]);
    else return plain; // fremder Zusatz, z. B. „chat (Live-Test DEEP)“: gehört zum Grundzweck
  }
  return { base: m[1], outcome, estimated, webSearches };
}

/* ── Kosten ───────────────────────────────────────────────────────────── */
export interface Cost {
  /** Summe der Anteile mit bekanntem Preis */
  usd: number;
  /** false: kein Preis oder mindestens ein Anteil ohne Preis; `usd` ist dann unvollständig */
  known: boolean;
}
const PER = 1_000_000;
/**
 * Kosten eines Verbrauchs. Stufenpreise richten sich nach der gesamten Eingabe der Anfrage. Websuchen kommen zum Preis je Suche
 * hinzu (`webSearchUsd`, unabhängig vom Modell); ohne Modellpreis bleibt das Ergebnis unvollständig (`known: false`).
 */
export function costOf(u: TokenUsage, price: Price | null): Cost {
  const search = u.webSearches ? webSearchUsd(u.webSearches) : 0;
  if (!price) return { usd: search, known: false };
  const p = priceFor(price, promptTokens(u));
  let usd = (u.input * p.in + u.output * p.out) / PER + search;
  let known = true;
  if (u.cacheRead) { if (p.cacheRead != null) usd += (u.cacheRead * p.cacheRead) / PER; else known = false; }
  if (u.cacheWrite) { if (p.cacheWrite != null) usd += (u.cacheWrite * p.cacheWrite) / PER; else known = false; }
  return { usd, known };
}

/**
 * Obergrenze einer Anfrage vor dem Senden: jede Eingabe zum teuersten möglichen Eingabepreis (mit Prompt Caching kann jedes
 * Token als Cache-Schreibvorgang berechnet werden, Faktor 1,25) plus die volle Ausgabe `maxOutput`. Cache-Rabatte werden
 * nicht vorweggenommen, mit einer Ausnahme: `rereadTokens` (Teil von `inputTokens`) sind Tokens, die die serverseitige
 * Schleife der Websuche erneut liest, nachdem der vorige Durchlauf sie in den Cache geschrieben hat (`webReserve` in `web.ts`).
 * Sie zählen mit Prompt Caching zum Cache-Lesepreis (Entscheidung des Nutzers vom 19.12.2026; üblich, aber nicht garantiert),
 * ohne Prompt Caching oder ohne bekannten Cache-Lesepreis wie alles andere. Der Stufenpreis richtet sich nach `inputTokens`.
 */
export function worstCaseUsd(price: Price, inputTokens: number, maxOutput: number, caching = !!getSetting('ai.promptCaching'), rereadTokens = 0): number {
  const p = priceFor(price, inputTokens);
  const inRate = caching ? Math.max(p.in, p.cacheWrite ?? p.in * CACHE_WRITE_FACTOR) : p.in;
  const readRate = caching && p.cacheRead != null ? Math.min(p.cacheRead, inRate) : inRate;
  const reread = Math.min(Math.max(0, rereadTokens || 0), Math.max(0, inputTokens));
  return ((inputTokens - reread) * inRate + reread * readRate + maxOutput * p.out) / PER;
}

/* ── Verbrauch schreiben und lesen ────────────────────────────────────── */
export interface UsageRecord extends TokenUsage {
  id: string; at: number; model: string; purpose: string; conversationId: string | null; costUsd: number; priceKnown: boolean;
  /** Ausgabe (bzw. Eingabe) geschätzt statt von der API gemeldet, nach einem Abbruch; eher zu hoch (`partialUsage`) */
  estimated: boolean;
  /** Websuchen dieses Aufrufs (aus dem Zweck gelesen, ihr Preis steckt in `costUsd`) */
  webSearches: number;
}
const toRecord = (r: Row): UsageRecord => {
  const parts = purposeParts(String(r.purpose ?? ''));
  return {
    id: r.id, at: r.at, model: r.model, purpose: r.purpose, conversationId: r.conversation_id ?? null,
    input: r.input_tokens ?? 0, output: r.output_tokens ?? 0, cacheRead: r.cache_read_tokens ?? 0, cacheWrite: r.cache_write_tokens ?? 0,
    costUsd: Number(r.cost_usd) || 0, priceKnown: !!r.price_known, estimated: parts.estimated, webSearches: parts.webSearches,
  };
};

/**
 * Verbucht einen Aufruf. `purpose`: chat, extract, contradictions, summary …; nicht regulär beendete Aufrufe tragen den
 * Zusatz „(abgebrochen)“ bzw. „(fehlgeschlagen)“, geschätzte Werte zusätzlich „geschätzt“ (`usagePurpose`). Websuchen
 * (`usage.webSearches`) werden mit ihrem Preis in `cost_usd` verbucht und mit ihrer Zahl im Zweck genannt.
 */
export async function recordUsage(p: { model: string; purpose: string; conversationId?: string | null; usage: TokenUsage; at?: number }): Promise<UsageRecord> {
  const cost = costOf(p.usage, priceOf(p.model));
  const parts = purposeParts(p.purpose);
  const purpose = p.usage.webSearches ? usagePurpose(parts.base, parts.outcome, parts.estimated, p.usage.webSearches) : p.purpose;
  const row = await db.save<Row>('ai_usage', {
    at: p.at ?? Date.now(), model: p.model, purpose: purpose.slice(0, 80), conversation_id: p.conversationId ?? null,
    input_tokens: p.usage.input, output_tokens: p.usage.output, cache_read_tokens: p.usage.cacheRead, cache_write_tokens: p.usage.cacheWrite,
    cost_usd: cost.usd, price_known: cost.known ? 1 : 0,
  }, { actor: 'system' });
  return toRecord(row);
}

export interface UsageQuery { from?: number; to?: number; conversationId?: string; limit?: number }
/** Verbrauchshistorie, neueste zuerst */
export async function usageHistory(q: UsageQuery = {}): Promise<UsageRecord[]> {
  const where: [string, '>=' | '<' | '=', unknown][] = [];
  if (q.from != null) where.push(['at', '>=', q.from]);
  if (q.to != null) where.push(['at', '<', q.to]);
  if (q.conversationId) where.push(['conversation_id', '=', q.conversationId]);
  const rows = await db.list<Row>('ai_usage', { where, orderBy: [{ col: 'at', desc: true }], limit: Math.min(Math.max(q.limit ?? 500, 1), 50_000) });
  return rows.map(toRecord);
}

export interface UsageTotals {
  requests: number; usd: number; tokens: number; unpricedRequests: number; unpricedTokens: number;
  /** Aufrufe mit geschätztem Verbrauch (Abbruch); ihr Anteil an `usd` ist eher zu hoch */
  estimatedRequests: number;
  /** Websuchen insgesamt (ihr Preis steckt in `usd`) */
  webSearches: number;
}
export function sumUsage(rows: UsageRecord[]): UsageTotals {
  const t: UsageTotals = { requests: 0, usd: 0, tokens: 0, unpricedRequests: 0, unpricedTokens: 0, estimatedRequests: 0, webSearches: 0 };
  for (const r of rows) {
    t.requests++; t.usd += r.costUsd; t.tokens += totalTokens(r); t.webSearches += r.webSearches ?? 0;
    if (!r.priceKnown) { t.unpricedRequests++; t.unpricedTokens += totalTokens(r); }
    if (r.estimated) t.estimatedRequests++;
  }
  return t;
}
/** Summen je Kalendertag (lokale Zeit) und Modell, für Verlaufsdiagramme */
export function usageByDay(rows: UsageRecord[]): { day: string; model: string; requests: number; usd: number; tokens: number; priceKnown: boolean }[] {
  const out = new Map<string, { day: string; model: string; requests: number; usd: number; tokens: number; priceKnown: boolean }>();
  for (const r of rows) {
    const d = new Date(r.at);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const key = `${day} ${r.model}`;
    const e = out.get(key) ?? { day, model: r.model, requests: 0, usd: 0, tokens: 0, priceKnown: true };
    e.requests++; e.usd += r.costUsd; e.tokens += totalTokens(r); e.priceKnown &&= r.priceKnown;
    out.set(key, e);
  }
  return [...out.values()].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.model.localeCompare(b.model)));
}

/* ── Reservierung laufender Anfragen ──────────────────────────────────── */
interface Reservation { usd: number; tokens: number; at: number }
const reservations = new Map<string, Reservation>();
/** Eine Reservierung verfällt spätestens nach dieser Zeit (Schutz gegen eine nie freigegebene Reservierung) */
const RESERVATION_MS = 15 * 60_000;
const reservedTotals = (now: number) => {
  let usd = 0, tokens = 0;
  for (const [id, r] of reservations) {
    if (now - r.at > RESERVATION_MS) { reservations.delete(id); continue; }
    usd += r.usd; tokens += r.tokens;
  }
  return { usd, tokens };
};
/** Gibt die Reservierung einer beendeten Anfrage frei (nach dem Verbuchen des echten Verbrauchs). */
export function releaseReservation(id: string | null | undefined): void { if (id) reservations.delete(id); }

/* ── Budgets ──────────────────────────────────────────────────────────── */
/** Token-Budgets für Modelle ohne Preis, nur mit Freigabe `ai.allowUnknownPrice` (freie Einstellungen `ai.budgetDailyTokens`, `ai.budgetMonthlyTokens`) */
export const DEFAULT_TOKEN_BUDGET = { day: 200_000, month: 2_000_000 };
/** Darunter lohnt keine Antwort: Die Anfrage wird dann gesperrt statt mit abgeschnittener Ausgabe gesendet. */
export const MIN_OUTPUT_TOKENS = 256;
/** Ein Modell ohne Preis darf nur mit dieser Freigabe benutzt werden (freie Einstellung, Standard aus). */
export const allowUnknownPrice = (): boolean => getCustom<boolean>('ai.allowUnknownPrice', false) === true;

export interface BudgetPeriod {
  from: number;
  spentUsd: number; limitUsd: number; remainingUsd: number;
  /** Tokens der Aufrufe ohne bekannten Preis */
  unpricedTokens: number; tokenLimit: number; remainingTokens: number;
  requests: number;
}
export interface BudgetState {
  day: BudgetPeriod; month: BudgetPeriod;
  /** für laufende Anfragen reserviert (schon von `remaining*` abgezogen) */
  reservedUsd: number; reservedTokens: number;
  /** Welches Limit bereits erreicht ist; null = es darf gesendet werden (vorbehaltlich der Größe der Anfrage) */
  blocked: null | 'day' | 'month' | 'day_tokens' | 'month_tokens';
  loadedAt: number;
}

const startOfDay = (now: number) => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
const startOfMonth = (now: number) => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); };
const limit = (n: unknown, fallback: number) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : fallback);

/** Stand von Tages- und Monatsbudget (Kalender des Rechners) aus `ai_usage`, abzüglich laufender Reservierungen. 0 sperrt vollständig. */
export async function budget(now = Date.now()): Promise<BudgetState> {
  const dayFrom = startOfDay(now), monthFrom = startOfMonth(now);
  const rows = await usageHistory({ from: monthFrom, limit: 50_000 });
  const reserved = reservedTotals(now);
  const period = (from: number, limitUsd: number, tokenLimit: number): BudgetPeriod => {
    const t = sumUsage(rows.filter((r) => r.at >= from));
    return {
      from, spentUsd: t.usd, limitUsd, remainingUsd: Math.max(0, limitUsd - t.usd - reserved.usd),
      unpricedTokens: t.unpricedTokens, tokenLimit, remainingTokens: Math.max(0, tokenLimit - t.unpricedTokens - reserved.tokens), requests: t.requests,
    };
  };
  const day = period(dayFrom, limit(getSetting('ai.budgetDailyUsd'), 0), limit(getCustom('ai.budgetDailyTokens', DEFAULT_TOKEN_BUDGET.day), DEFAULT_TOKEN_BUDGET.day));
  const month = period(monthFrom, limit(getSetting('ai.budgetMonthlyUsd'), 0), limit(getCustom('ai.budgetMonthlyTokens', DEFAULT_TOKEN_BUDGET.month), DEFAULT_TOKEN_BUDGET.month));
  const blocked = day.spentUsd >= day.limitUsd ? 'day' : month.spentUsd >= month.limitUsd ? 'month'
    : day.unpricedTokens >= day.tokenLimit ? 'day_tokens' : month.unpricedTokens >= month.tokenLimit ? 'month_tokens' : null;
  return { day, month, reservedUsd: reserved.usd, reservedTokens: reserved.tokens, blocked, loadedAt: now };
}

const usd = (n: number) => `${n.toFixed(n < 0.1 ? 4 : 2)} USD`;
const blockedText = (which: NonNullable<BudgetState['blocked']>, b: BudgetState): string => {
  switch (which) {
    case 'day': return tr(`Tagesbudget erreicht (${usd(b.day.spentUsd)} von ${usd(b.day.limitUsd)}). Heute wird nichts mehr gesendet; das Limit steht in den Einstellungen.`, `Daily budget reached (${usd(b.day.spentUsd)} of ${usd(b.day.limitUsd)}). Nothing more is sent today; the limit is in settings.`);
    case 'month': return tr(`Monatsbudget erreicht (${usd(b.month.spentUsd)} von ${usd(b.month.limitUsd)}). Das Limit steht in den Einstellungen.`, `Monthly budget reached (${usd(b.month.spentUsd)} of ${usd(b.month.limitUsd)}). The limit is in settings.`);
    case 'day_tokens': return tr(`Tages-Tokenbudget für Modelle ohne Preisangabe erreicht (${b.day.unpricedTokens} von ${b.day.tokenLimit}).`, `Daily token budget for models without a price reached (${b.day.unpricedTokens} of ${b.day.tokenLimit}).`);
    default: return tr(`Monats-Tokenbudget für Modelle ohne Preisangabe erreicht (${b.month.unpricedTokens} von ${b.month.tokenLimit}).`, `Monthly token budget for models without a price reached (${b.month.unpricedTokens} of ${b.month.tokenLimit}).`);
  }
};

export interface Affordable {
  /** zulässiges `max_tokens` für diesen Aufruf */
  maxOutputTokens: number;
  /** nach Preis gerechnet (USD) oder, ohne Preis und mit Freigabe, nach Tokens */
  basis: 'usd' | 'tokens';
  /** reservierte Obergrenze dieser Anfrage */
  reservedUsd: number; reservedTokens: number;
  reservationId: string;
  state: BudgetState;
}

/** Gründe der Sperre für die Oberfläche (`AiError.detail.reason`) */
export type BudgetBlock = 'day' | 'month' | 'day_tokens' | 'month_tokens' | 'price_unknown' | 'request_too_expensive';

/**
 * Zusätzliche Obergrenze eines Aufrufs mit Server-Werkzeugen: `usd` Kosten der höchstens möglichen Websuchen,
 * `inputTokens` Rücklage für ihre Ergebnisse und das erneute Lesen (sie zählen als Eingabe), `rereadTokens` der Teil davon,
 * der nur erneut gelesen wird (mit Prompt Caching zum Cache-Lesepreis, siehe `worstCaseUsd`).
 */
export interface BudgetExtra { usd?: number; inputTokens?: number; rereadTokens?: number }

/**
 * Harte Sperre vor dem Senden. Liefert das höchste `max_tokens`, das Tages- und Monatsbudget noch decken, und reserviert die
 * Obergrenze bis `releaseReservation`. Wirft `budget`, wenn schon die Eingabe nicht mehr passt, weniger als
 * `MIN_OUTPUT_TOKENS` Ausgabe bezahlbar wären oder der Preis unbekannt ist (ohne Freigabe).
 * `inputTokens`: genaue Zählung der API, sonst die (eher zu hohe) lokale Schätzung. `extra`: Websuchen (Preis je Suche und
 * Rücklage für Ergebnisse und erneutes Lesen), die zur Eingabe hinzukommen können. Das erneute Lesen zählt mit Prompt Caching
 * zum Cache-Lesepreis; kostet ein Aufruf deshalb mehr als reserviert, zählt nach dem Aufruf trotzdem der echte Verbrauch aus
 * `usage`, und Tages- und Monatsbudget sperren danach entsprechend früher.
 */
export async function assertBudget(model: string, inputTokens: number, wantedOutput: number, now = Date.now(), extra: BudgetExtra = {}): Promise<Affordable> {
  const extraUsd = Math.max(0, extra.usd ?? 0);
  const reserve = Math.max(0, Math.ceil(extra.inputTokens ?? 0));
  const rereadTokens = Math.min(reserve, Math.max(0, Math.floor(extra.rereadTokens ?? 0)));
  inputTokens += reserve;
  const caching = !!getSetting('ai.promptCaching');
  const state = await budget(now);
  const price = priceOf(model);
  if (!price && !allowUnknownPrice()) {
    throw new AiError('budget',
      tr(`Für das Modell „${model}“ ist kein Preis bekannt. Ohne Preis lässt sich das Budget nicht einhalten; es wird nicht gesendet. Preis in den Einstellungen eintragen oder Modelle ohne Preis ausdrücklich freigeben.`,
        `No price is known for the model "${model}". Without a price the budget cannot be enforced; nothing is sent. Enter a price in settings or explicitly allow models without a price.`),
      { detail: { reason: 'price_unknown' satisfies BudgetBlock, model, state } });
  }
  if (price ? state.blocked === 'day' || state.blocked === 'month' : state.blocked) {
    throw new AiError('budget', blockedText(state.blocked!, state), { detail: { reason: state.blocked, state } });
  }
  let room: number;
  let which: 'day' | 'month' | 'day_tokens' | 'month_tokens';
  if (price) {
    const remaining = Math.min(state.day.remainingUsd, state.month.remainingUsd);
    which = state.day.remainingUsd <= state.month.remainingUsd ? 'day' : 'month';
    const p = priceFor(price, inputTokens);
    const afterInput = remaining - worstCaseUsd(price, inputTokens, 0, caching, rereadTokens) - extraUsd;
    room = p.out > 0 ? Math.floor((afterInput * PER) / p.out) : afterInput >= 0 ? wantedOutput : -1;
  } else {
    const remaining = Math.min(state.day.remainingTokens, state.month.remainingTokens);
    which = state.day.remainingTokens <= state.month.remainingTokens ? 'day_tokens' : 'month_tokens';
    room = remaining - inputTokens;
  }
  const maxOutputTokens = Math.min(wantedOutput, room);
  if (maxOutputTokens < Math.min(MIN_OUTPUT_TOKENS, wantedOutput)) {
    const name = { day: tr('Tagesbudget', 'daily budget'), month: tr('Monatsbudget', 'monthly budget'), day_tokens: tr('Tages-Tokenbudget', 'daily token budget'), month_tokens: tr('Monats-Tokenbudget', 'monthly token budget') }[which];
    const per = which.startsWith('day') ? state.day : state.month;
    const rest = price ? usd(per.remainingUsd) : `${per.remainingTokens} Tokens`;
    const web = extraUsd > 0 ? tr(`, Websuche bis ${usd(extraUsd)}`, `, web search up to ${usd(extraUsd)}`) : '';
    throw new AiError('budget',
      tr(`Diese Anfrage würde das ${name} überschreiten und wird nicht gesendet (Rest: ${rest}, Eingabe: ${inputTokens} Tokens${web}).`,
        `This request would exceed the ${name} and is not sent (left: ${rest}, input: ${inputTokens} tokens${web}).`),
      { detail: { reason: 'request_too_expensive' satisfies BudgetBlock, period: which, state, inputTokens, ...(extraUsd > 0 ? { webSearchUsd: extraUsd } : {}) } });
  }
  const reservedUsd = price ? worstCaseUsd(price, inputTokens, maxOutputTokens, caching, rereadTokens) + extraUsd : 0;
  const reservedTokens = price ? 0 : inputTokens + maxOutputTokens;
  const reservationId = crypto.randomUUID();
  reservations.set(reservationId, { usd: reservedUsd, tokens: reservedTokens, at: now });
  return { maxOutputTokens, basis: price ? 'usd' : 'tokens', reservedUsd, reservedTokens, reservationId, state };
}

/** Budgetstand für Komponenten; lädt nach jedem verbuchten Aufruf und nach Änderungen der Limits neu. */
export function useBudget(): { state: BudgetState | null; error: string | null; reload(): void } {
  const [state, setState] = useState<BudgetState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const limits = [getSetting('ai.budgetDailyUsd'), getSetting('ai.budgetMonthlyUsd')].join('|');
  useEffect(() => {
    let live = true;
    budget().then((b) => { if (live) { setState(b); setError(null); } }, (e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    const off = bus.on('data:changed', ({ table }) => { if (table === 'ai_usage' || table === '*') setTick((n) => n + 1); });
    return () => { live = false; off(); };
  }, [tick, limits]);
  return { state, error, reload: () => setTick((n) => n + 1) };
}

/** Nur für Tests */
export function resetReservations(): void { reservations.clear(); }
