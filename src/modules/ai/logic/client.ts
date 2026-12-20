/**
 * Ein Aufruf der Messages API: Zugang prüfen, Modell auflösen, Budget hart prüfen und reservieren, streamen, bei vorübergehenden
 * Störungen begrenzt wiederholen, Verbrauch aus `usage` verbuchen. Alle Aufrufe von GOTHAM AI an ein Modell laufen hier durch.
 * Formen und Feldnamen nach der Claude-API-Referenz (`typescript/claude-api/*.md`) und den Typen des installierten SDK (1.22):
 *  - Streaming mit `client.messages.stream(...)` und `finalMessage()`,
 *  - kein `thinking`-Parameter (adaptives Denken ist auf neueren Modellen Standard; `budget_tokens` gibt es nicht mehr),
 *    Tiefe nur über `output_config.effort` und nur, wenn die Modellliste die Stufe nennt,
 *  - strukturierte Ausgabe über `output_config.format` (`json_schema`), nie zusammen mit Zitaten,
 *  - kein erzwungenes `tool_choice` (`any`/`tool` lehnen neuere Modelle ab); nur `auto` (Standard) und `none`,
 *  - Prompt Caching: Marke am Ende des festen Systemtexts (deckt Werkzeuge und System) und für Unterhaltungen die
 *    automatische Marke `cache_control` auf oberster Ebene (Referenz `shared/prompt-caching.md`, „agent loops“).
 *  - Websuche (`webSearch`, Server-Werkzeug aus `web.ts`): steht hinter den eigenen Werkzeugen; die Budgetsperre rechnet die
 *    noch möglichen Suchen zum Preis je Suche und eine Rücklage für Ergebnisse (höchster Eingabepreis) und erneutes Lesen
 *    (mit Cache-Marke für den Verlauf zum Cache-Lesepreis) ein; gelungene Suchen aus
 *    `usage.server_tool_use` (bei Abbruch aus den angekommenen Ergebnisblöcken) werden mit ihrem Preis verbucht.
 *
 * Wiederholungen: Das SDK wiederholt nicht selbst (`maxRetries: 0` in `transport.ts`); es gibt genau eine Wiederholungsebene,
 * diese hier. Sie ist nötig, weil Fehlerereignisse mitten im Strom vom SDK nie wiederholt werden, weil vor jedem Versuch das
 * Budget neu geprüft wird und weil die Oberfläche Wartezeiten zeigen soll.
 */
import { AnthropicError, APIError } from '@anthropic-ai/sdk';
import type { MessageStream } from '@anthropic-ai/sdk/lib/MessageStream';
import { transformJSONSchema } from '@anthropic-ai/sdk/lib/transform-json-schema';
import type {
  ContentBlock, ContentBlockParam, Message, MessageCountTokensParams, MessageCreateParamsNonStreaming, MessageParam, MessageStreamEvent, OutputConfig, TextBlockParam,
  TextCitation, Tool, ToolChoice, WebSearchTool20260318,
} from '@anthropic-ai/sdk/resources/messages';
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { getCustom, getSetting } from '@/core/settings';
import { assertBudget, estimateTokens, fromApiUsage, partialUsage, recordUsage, releaseReservation, usagePurpose, type BudgetExtra, type StreamProgress, type UsageRecord } from './budget';
import { AiError, isRetryable, refusalError, scrub, toAiError } from './errors';
import { assertAccess, effortFor, invalidateModels, modeDef, resolveModel, type AiMode, type ModelView } from './models';
import { webSearchUsd } from './prices';
import { cleanMeta } from './prompt';
import { AI_SOURCE, getClient } from './transport';
import { check, describeIssues, type ObjectSchema } from './validate';
import { WEB_SEARCH_TOOL_NAME, webReserve } from './web';

/** Höchstens so viele Wiederholungen je Aufruf (zusätzlich zum ersten Versuch) */
export const MAX_RETRIES = 3;
/** Länger als das wird nicht gewartet: Der Fehler geht mit `retryAt` an die Oberfläche */
export const MAX_RETRY_WAIT_MS = 30_000;
const BACKOFF_MS = [1000, 2500, 6000];

export interface RetryInfo { attempt: number; waitMs: number; kind: string; message: string }

export interface RunOptions {
  mode: AiMode;
  /** Zweck für die Verbrauchshistorie: chat, extract, contradictions, summary */
  purpose: string;
  conversationId?: string | null;
  /** Systemtext: nur eigene, feste Anweisungen. Fremde Inhalte gehören in `messages`. */
  system: TextBlockParam[];
  messages: MessageParam[];
  /** fertige Werkzeugdefinitionen (`toolDefinitions` in `tools.ts`) */
  tools?: Tool[];
  /**
   * Server-Werkzeug Websuche (`webSearchTool` in `web.ts`), nur mit Freigabe des Nutzers. Steht hinter den eigenen Werkzeugen;
   * innerhalb einer Frage muss es in jeder Runde gleich bleiben (Referenz: gleiche `tools` nach `pause_turn`).
   */
  webSearch?: WebSearchTool20260318 | null;
  /** so viele Suchen kann dieser Aufruf noch auslösen (Rest von `max_uses` der laufenden Frage); Standard `max_uses` */
  webSearchesLeft?: number;
  /** nur `auto` oder `none`; erzwungene Werkzeuge lehnen neuere Modelle ab. `none` sperrt auch die Websuche. */
  toolChoice?: { type: 'auto' } | { type: 'none' };
  /** Schema für die strukturierte Ausgabe (`output_config.format`). Nicht zusammen mit Zitaten verwenden. */
  outputSchema?: ObjectSchema;
  maxTokens?: number;
  /** genaue Eingabegröße aus `countTokens`; sonst lokale Schätzung (eher zu hoch) */
  inputTokens?: number;
  /** automatische Cache-Marke für den wachsenden Verlauf (Unterhaltungen); Einzelaufrufe mit wechselndem Inhalt ohne */
  cacheConversation?: boolean;
  signal?: AbortSignal;
  /** Aufruf ohne unmittelbare Nutzeraktion: nur mit aktivierter Einstellung `ai.background` */
  background?: boolean;
  onText?(delta: string, snapshot: string): void;
  onCitation?(citation: TextCitation): void;
  /** Vor einer Wiederholung: bisher gestreamten Text verwerfen */
  onRetry?(info: RetryInfo): void;
  /** Websuche im Strom: Suchanfrage vollständig (`query`) bzw. Ergebnis angekommen (`result`, mit Fehlercode bei Fehlerobjekt) */
  onWebSearch?(e: WebSearchEvent): void;
}
export type WebSearchEvent =
  | { phase: 'query'; id: string; query: string | null }
  | { phase: 'result'; id: string; results: number; errorCode: string | null };
export interface RunResult {
  message: Message; model: ModelView; usage: UsageRecord; attempts: number; maxTokens: number;
  /** Ankunftszeit jedes Suchergebnisses im Strom (Kennung des Server-Aufrufs → Epoch-ms): Abrufzeit der Webquellen */
  webResultAt: Map<string, number>;
}

/* ── Abruflimit: Pause nach 429 ───────────────────────────────────────── */
let pausedUntil = 0;
/** Bis wann nach einem 429 lokal nichts gesendet wird (0 = keine Pause) */
export const rateLimitPausedUntil = () => (pausedUntil > Date.now() ? pausedUntil : 0);

const defaultSleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
  signal?.addEventListener('abort', stop, { once: true });
});
let sleeper = defaultSleep;
/** Tests ersetzen das Warten, damit Wiederholungen ohne echte Pause laufen. */
export function setSleep(fn: typeof defaultSleep): void { sleeper = fn; }
/** Nur für Tests */
export function resetClientState(): void { pausedUntil = 0; sleeper = defaultSleep; }

/* ── Quellenstatus ────────────────────────────────────────────────────── */
/** Gestreamte Aufrufe verbucht der Kern; das Ergebnis der Auswertung (z. B. Budget) trägt die Logik für den Quellenmanager nach. */
function bookSource(ok: boolean, message?: string): void {
  const at = Date.now();
  const row = ok ? { id: AI_SOURCE, last_ok_at: at, last_error: null } : { id: AI_SOURCE, last_err_at: at, last_error: scrub(message ?? '').slice(0, 300) };
  rpc('repo.upsert', { table: 'sources', row, actor: 'system' })
    .then(() => bus.emit('data:changed', { table: 'sources', id: AI_SOURCE }))
    .catch((e) => console.error('KI-Quellenstatus nicht gespeichert', e instanceof Error ? e.message : e));
}

/* ── Bilder und Binärdaten ────────────────────────────────────────────── */
/**
 * Zweite Sperre unter `context.ts`: Bilder (auch Kamerabilder) und Dateien gehen nie an die KI. Erlaubt sind nur Text,
 * Textdokumente (`source.type` `text`), Werkzeugaufrufe und -ergebnisse als Text sowie die Denkblöcke des Modells.
 */
export function assertNoBinary(messages: MessageParam[]): void {
  const bad = (b: ContentBlockParam | { type: string }): boolean => {
    if (b.type === 'image' || b.type === 'container_upload') return true;
    if (b.type === 'document') return (b as { source?: { type?: string } }).source?.type !== 'text';
    if (b.type === 'tool_result') {
      const c = (b as { content?: unknown }).content;
      return Array.isArray(c) && c.some((x) => bad(x as { type: string }));
    }
    return false;
  };
  for (const m of messages) {
    if (typeof m.content === 'string') continue;
    if ((m.content as { type: string }[]).some((b) => bad(b))) {
      throw new AiError('invalid_input', tr('Bilder und Dateien werden nie an die KI gesendet.', 'Images and files are never sent to the AI.'));
    }
  }
}

/* ── Anfrage ──────────────────────────────────────────────────────────── */
const ephemeral = { type: 'ephemeral' as const };
/** Marke am letzten Systemblock: Werkzeuge stehen davor und werden mit gecacht (Reihenfolge tools → system → messages). */
export function markSystem(system: TextBlockParam[]): TextBlockParam[] {
  if (!getSetting('ai.promptCaching') || !system.length) return system;
  return system.map((b, i) => (i === system.length - 1 ? { ...b, cache_control: ephemeral } : b));
}

/** Schema in die Form der API: nicht unterstützte Grenzen wandern in die Beschreibung (SDK-Hilfe), geprüft wird lokal. */
export const apiSchema = (schema: ObjectSchema): Record<string, unknown> => transformJSONSchema(schema as unknown as Record<string, unknown>);

type Body = Omit<MessageCreateParamsNonStreaming, 'max_tokens' | 'stream'>;
function requestBody(o: RunOptions, model: ModelView): Body {
  const caching = !!getSetting('ai.promptCaching');
  const effort = effortFor(o.mode, model);
  const output: OutputConfig = {
    ...(effort ? { effort } : {}),
    ...(o.outputSchema ? { format: { type: 'json_schema' as const, schema: apiSchema(o.outputSchema) } } : {}),
  };
  const tools = [...(o.tools ?? []), ...(o.webSearch ? [o.webSearch] : [])];
  return {
    model: model.id,
    system: markSystem(o.system),
    messages: o.messages,
    ...(tools.length ? { tools } : {}),
    ...(o.toolChoice ? { tool_choice: o.toolChoice as ToolChoice } : {}),
    ...(Object.keys(output).length ? { output_config: output } : {}),
    ...(caching && o.cacheConversation ? { cache_control: ephemeral } : {}),
  };
}

/** Größe einer Anfrage in Zeichen (für die lokale Token-Schätzung): alles, was als Eingabe zählt, auch das Ausgabeschema */
export function requestChars(p: { system: TextBlockParam[]; messages: MessageParam[]; tools?: readonly unknown[]; outputSchema?: ObjectSchema }): number {
  return JSON.stringify(p.system).length + JSON.stringify(p.messages).length + (p.tools ? JSON.stringify(p.tools).length : 0)
    + (p.outputSchema ? JSON.stringify(p.outputSchema).length : 0);
}

/**
 * Obergrenze der Websuche eines Aufrufs für die Budgetsperre: noch mögliche Suchen zum Preis je Suche und eine Rücklage an
 * Eingabe-Tokens für ihre Ergebnisse und das erneute Lesen der Anfrage in der serverseitigen Schleife (`webReserve`, abhängig
 * von der Eingabe `baseInputTokens` des Aufrufs); `rereadTokens` ist der Teil, der nur erneut gelesen wird (mit Prompt Caching
 * zum Cache-Lesepreis). Ohne Websuche nichts.
 */
export function webSearchExtra(tool: WebSearchTool20260318 | null | undefined, left: number | undefined, baseInputTokens: number): BudgetExtra & { searches: number } {
  if (!tool) return { searches: 0 };
  const max = Math.max(0, tool.max_uses ?? 0);
  const searches = Math.max(0, Math.min(max, Math.floor(left ?? max)));
  const reserve = webReserve(searches, baseInputTokens);
  return { searches, usd: webSearchUsd(searches), inputTokens: reserve.tokens, rereadTokens: reserve.reread };
}

/**
 * Verfolgt, was von einem Strom angekommen ist (für `partialUsage` nach Abbruch oder Fehler): Annahme durch den Anbieter,
 * `message_delta` mit dem Endwert der Ausgabe, die empfangene Ausgabe in Zeichen und die angekommenen Suchergebnisse
 * (Zahl der gelungenen Suchen und Ankunftszeit je Ergebnis als Abrufzeit).
 */
function trackProgress(stream: MessageStream, onWebSearch?: RunOptions['onWebSearch']): Omit<StreamProgress, 'reported'> & { webSearches: number; webResultAt: Map<string, number> } {
  const p = { connected: false, final: false, outputChars: 0, webSearches: 0, webResultAt: new Map<string, number>() };
  stream.on('connect', () => { p.connected = true; });
  stream.on('contentBlock', (b: ContentBlock) => {
    if (b.type !== 'server_tool_use' || b.name !== WEB_SEARCH_TOOL_NAME) return;
    const q = (b.input as { query?: unknown } | null)?.query;
    onWebSearch?.({ phase: 'query', id: b.id, query: typeof q === 'string' ? scrub(cleanMeta(q, 400)) : null });
  });
  stream.on('streamEvent', (e: MessageStreamEvent) => {
    switch (e.type) {
      case 'content_block_start':
        if (e.content_block.type === 'tool_use') p.outputChars += e.content_block.name.length;
        else if (e.content_block.type === 'server_tool_use') p.outputChars += e.content_block.name.length;
        else if (e.content_block.type === 'web_search_tool_result') {
          const c = e.content_block.content;
          p.webResultAt.set(e.content_block.tool_use_id, Date.now());
          if (Array.isArray(c)) p.webSearches++;
          onWebSearch?.({ phase: 'result', id: e.content_block.tool_use_id, results: Array.isArray(c) ? c.length : 0, errorCode: Array.isArray(c) ? null : String(c?.error_code ?? 'unavailable') });
        }
        break;
      case 'content_block_delta':
        if (e.delta.type === 'text_delta') p.outputChars += e.delta.text.length;
        else if (e.delta.type === 'thinking_delta') p.outputChars += e.delta.thinking.length;
        else if (e.delta.type === 'input_json_delta') p.outputChars += e.delta.partial_json.length;
        break;
      case 'message_delta':
        p.final = true;
        break;
      default:
    }
  });
  return p;
}

/** Das SDK konnte eine Werkzeugeingabe nicht lesen (kein API-Fehler): einmal neu stellen (Referenz „Eager input streaming“). */
const isUnparseable = (e: unknown) => e instanceof AnthropicError && !(e instanceof APIError);

/**
 * Sendet eine Anfrage und liefert die vollständige Antwort. Wirft `AiError` mit genauer Fehlerart.
 * Vor dem Netzaufruf: Zugang (Einstellung, Offline-Modus, Schlüssel), Bildsperre, Modell, Budget. `stop_reason` prüft der Aufrufer.
 */
export async function runMessage(o: RunOptions): Promise<RunResult> {
  if (o.signal?.aborted) throw toAiError(new DOMException('Aborted', 'AbortError'));
  await assertAccess({ background: o.background });
  assertNoBinary(o.messages);
  const paused = rateLimitPausedUntil();
  if (paused) {
    throw new AiError('rate_limited', tr(`Anthropic begrenzt die Anfragen. Nächster Versuch frühestens in ${Math.ceil((paused - Date.now()) / 1000)} s.`, `Anthropic is limiting requests. Next attempt in ${Math.ceil((paused - Date.now()) / 1000)} s at the earliest.`), { status: 429, retryAt: paused });
  }
  const model = await resolveModel(o.mode, o.signal);
  const body = requestBody(o, model);
  const wanted = Math.max(1, Math.min(o.maxTokens ?? modeDef(o.mode).maxOutputTokens, model.maxOutputTokens ?? Infinity));
  const inputTokens = o.inputTokens ?? estimateTokens(requestChars({ system: o.system, messages: o.messages, tools: body.tools, outputSchema: o.outputSchema }));
  const maxRetries = Math.max(0, Math.min(MAX_RETRIES, getCustom('ai.maxRetries', MAX_RETRIES)));
  // Websuche: höchstens mögliche Suchen und Rücklage für ihre Ergebnisse zählen zur Obergrenze (nicht bei `tool_choice: none`).
  // Das erneute Lesen kommt nur mit der automatischen Cache-Marke für den Verlauf aus dem Cache; ohne sie gilt der volle Preis.
  const { searches: _s, ...web } = o.toolChoice?.type === 'none' ? { searches: 0 } : webSearchExtra(o.webSearch, o.webSearchesLeft, inputTokens);
  const extra: BudgetExtra = o.cacheConversation ? web : { ...web, rereadTokens: 0 };

  let attempts = 0;
  let unparseable = 0;
  for (;;) {
    attempts++;
    // Vor jedem Versuch neu prüfen: Ein anderer Aufruf kann das Budget inzwischen verbraucht haben
    const affordable = await assertBudget(model.id, inputTokens, wanted, Date.now(), extra);
    const stream = getClient().messages.stream({ ...body, max_tokens: affordable.maxOutputTokens }, { signal: o.signal });
    const progress = trackProgress(stream, o.onWebSearch);
    if (o.onText) stream.on('text', o.onText);
    if (o.onCitation) stream.on('citation', (c) => o.onCitation!(c));
    try {
      const message = await stream.finalMessage();
      const reported = fromApiUsage(message.usage);
      // Suchen, deren Ergebnis ankam, auch dann verbuchen, wenn `server_tool_use` in `usage` fehlen sollte
      const searches = Math.max(reported.webSearches ?? 0, progress.webSearches);
      const usage = await recordUsage({ model: model.id, purpose: o.purpose, conversationId: o.conversationId, usage: searches ? { ...reported, webSearches: searches } : reported });
      bookSource(true);
      return { message, model, usage, attempts, maxTokens: affordable.maxOutputTokens, webResultAt: progress.webResultAt };
    } catch (raw) {
      const err = toAiError(o.signal?.aborted ? new DOMException('Aborted', 'AbortError') : raw);
      // Was bis zum Abbruch oder Fehler erzeugt wurde, berechnet der Anbieter: verbuchen, ohne Endwert lieber zu viel (geschätzt)
      const partial = partialUsage({ ...progress, reported: stream.currentMessage?.usage ?? null, inputTokens, maxOutputTokens: affordable.maxOutputTokens });
      if (partial) {
        await recordUsage({
          model: model.id, purpose: usagePurpose(o.purpose, err.kind === 'aborted' ? 'aborted' : 'failed', partial.estimated), conversationId: o.conversationId, usage: partial.usage,
        }).catch((e) => console.error('KI-Verbrauch nicht gespeichert', e instanceof Error ? e.message : e));
      }
      if (err.kind === 'aborted') throw err;
      if (err.kind === 'model_required') invalidateModels();
      if (isUnparseable(raw) && o.tools?.length && unparseable++ < 1) {
        o.onRetry?.({ attempt: attempts, waitMs: 0, kind: 'bad_response', message: tr('Werkzeugeingabe nicht lesbar, Anfrage wird neu gestellt.', 'Tool input unreadable, request is re-issued.') });
        continue;
      }
      const wait = err.retryAt != null ? Math.max(0, err.retryAt - Date.now()) : BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)];
      if (err.kind === 'rate_limited' && err.retryAt != null && wait > MAX_RETRY_WAIT_MS) pausedUntil = err.retryAt;
      if (!isRetryable(err) || attempts > maxRetries || wait > MAX_RETRY_WAIT_MS) {
        bookSource(false, `${err.kind}: ${err.message}`);
        throw err;
      }
      o.onRetry?.({ attempt: attempts, waitMs: wait, kind: err.kind, message: err.message });
      try { await sleeper(wait, o.signal); } catch (e) { throw toAiError(e); }
    } finally {
      releaseReservation(affordable.reservationId);
    }
  }
}

/**
 * Genaue Tokenzahl der Eingabe über den Zähl-Endpunkt (`client.messages.countTokens`, kostenlos). Achtung: Dafür geht der
 * Inhalt an Anthropic. Aufrufer dürfen das erst nach bestätigtem Datenumfang tun; die lokale Schätzung braucht kein Netz.
 * Gezählt wird genau die Anfrage, die gesendet würde (gleiches System, gleiche Werkzeuge, gleiches `output_config`).
 */
export async function countTokens(o: Pick<RunOptions, 'mode' | 'system' | 'messages' | 'tools' | 'webSearch' | 'toolChoice' | 'outputSchema' | 'cacheConversation' | 'signal'>): Promise<number> {
  await assertAccess();
  assertNoBinary(o.messages);
  const model = await resolveModel(o.mode, o.signal);
  const body = requestBody({ ...o, purpose: 'count' }, model);
  try {
    const params: MessageCountTokensParams = {
      model: body.model, messages: body.messages,
      ...(body.system ? { system: body.system } : {}), ...(body.tools ? { tools: body.tools } : {}),
      ...(body.tool_choice ? { tool_choice: body.tool_choice } : {}), ...(body.output_config ? { output_config: body.output_config } : {}),
      ...(body.cache_control ? { cache_control: body.cache_control } : {}),
    };
    const r = await getClient().messages.countTokens(params, { signal: o.signal });
    return r.input_tokens;
  } catch (e) {
    throw toAiError(e);
  }
}

/** Text einer Antwort (alle Textblöcke), von schlüsselförmigen Zeichenfolgen befreit */
export const textOf = (message: Message): string => scrub(message.content.map((b) => (b.type === 'text' ? b.text : '')).join(''));

/**
 * Strukturierte Ausgabe in einem eigenen Aufruf: Schema an die API (`output_config.format`), Antwort lokal streng gegen das
 * vollständige Schema geprüft (auch die Grenzen, die die API nicht kennt). Ablehnung, abgeschnittene Ausgabe und
 * Schemaverstöße werden zu eigenen Fehlerarten; ein ungeprüftes Ergebnis verlässt diese Funktion nie.
 */
export async function runStructured<T>(o: RunOptions & { outputSchema: ObjectSchema }): Promise<{ data: T; result: RunResult }> {
  const result = await runMessage(o);
  const m = result.message;
  if (m.stop_reason === 'refusal') throw refusalError(m.stop_details);
  if (m.stop_reason === 'max_tokens') {
    throw new AiError('truncated', tr('Die strukturierte Antwort wurde an der Ausgabegrenze abgeschnitten und wird nicht verwendet. Weniger Text auswählen oder Budget erhöhen.', 'The structured answer was cut off at the output limit and is not used. Select less text or raise the budget.'), { detail: { maxTokens: result.maxTokens } });
  }
  if (m.stop_reason === 'model_context_window_exceeded') throw new AiError('too_large', tr('Die Anfrage ist zu groß für das Modell. Kontext verkleinern.', 'The request is too large for the model. Reduce the context.'));
  const text = m.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AiError('bad_response', tr('Die strukturierte Antwort ist kein gültiges JSON.', 'The structured answer is not valid JSON.'));
  }
  const issues = check(o.outputSchema, data);
  if (issues.length) throw new AiError('bad_response', tr(`Die strukturierte Antwort passt nicht zum Schema: ${describeIssues(issues)}`, `The structured answer does not match the schema: ${describeIssues(issues)}`), { detail: { issues } });
  return { data: data as T, result };
}
