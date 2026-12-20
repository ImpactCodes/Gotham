/**
 * Hilfen für Live-Tests: ein durchreichender Spion unter `fetch`, der jede Anfrage an die Dev-Brücke mitschreibt, ohne sie
 * zu verändern. Mitgeschrieben wird nur die Form der Anfrage (Modell, `max_tokens`, `output_config`, Werkzeuge, Cache-Marken),
 * Status, Zeiten und die SSE-Ereignisse der Antwort. Kopfzeilen werden nur als Namen erfasst; für `authorization` steht nur,
 * ob dort der Platzhalter `{{secret:anthropic}}` stand. Der Schlüssel selbst kommt im Frontend nie vor (der Kern setzt ihn ein).
 */
import type { NetRequest } from '@/core/contracts';
import { DEV_BRIDGE } from '@/core/rpc';

export const PLACEHOLDER_AUTH = 'Bearer {{secret:anthropic}}';
/**
 * Muster, die auf einen Anthropic-Schlüssel hindeuten (Präfix der Schlüssel). Aus Teilen zusammengesetzt, damit eine
 * Textsuche nach dem Präfix über das Projekt nicht diese Datei findet.
 */
export const KEY_PREFIX = ['sk', 'ant', ''].join('-');
export const KEY_PATTERNS = [new RegExp(KEY_PREFIX, 'i')];

export interface RequestSummary {
  model: string | null; max_tokens: number | null; stream: boolean;
  output_config: unknown; tool_choice: unknown; cache_control: unknown;
  tools: number; strictTools: number; eagerTools: number;
  /** Server-Werkzeuge (Einträge mit `type`, z. B. Websuche) in der gesendeten Form */
  serverTools: unknown[];
  systemBlocks: number; systemCacheMarked: boolean;
  messages: number; documentBlocks: number; citationDocuments: number;
  bodyChars: number;
  authPlaceholder: boolean; headerNames: string[];
}

export interface StreamLog {
  step: string;
  url: string;
  request: RequestSummary;
  status: number | null;
  /** Millisekunden ab Start der Anfrage */
  headMs: number | null; firstTextMs: number | null; endMs: number | null;
  model: string | null; stopReason: string | null;
  usageStart: Record<string, unknown> | null; usageEnd: Record<string, unknown> | null;
  blockTypes: string[]; citationTypes: string[]; toolUses: string[];
  errorBody: string | null; sseErrors: string[];
  bridgeError: string | null;
}

export interface NetLog {
  step: string; path: string; method: string;
  request: Partial<RequestSummary> | null;
  ok: boolean; status: number | null; errorCode: string | null; errorBody: string | null;
  /** count_tokens: Ergebnis; models: Zahl der Modelle */
  inputTokens: number | null; models: number | null;
  ms: number;
}

const truncate = (s: string, n = 1500) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function summarize(body: Record<string, any>, headers: Record<string, string> | undefined, bodyChars: number): RequestSummary {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const system = Array.isArray(body.system) ? body.system : [];
  const messages = Array.isArray(body.messages) ? body.messages : [];
  let documentBlocks = 0, citationDocuments = 0;
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) if (b?.type === 'document') { documentBlocks++; if (b.citations?.enabled) citationDocuments++; }
  }
  const h = Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    model: body.model ?? null, max_tokens: body.max_tokens ?? null, stream: body.stream === true,
    output_config: body.output_config
      ? { ...body.output_config, ...(body.output_config.format ? { format: { type: body.output_config.format.type, schemaKeys: Object.keys(body.output_config.format.schema?.properties ?? {}) } } : {}) }
      : null,
    tool_choice: body.tool_choice ?? null, cache_control: body.cache_control ?? null,
    tools: tools.length, strictTools: tools.filter((t: any) => t.strict === true).length, eagerTools: tools.filter((t: any) => t.eager_input_streaming === true).length,
    serverTools: tools.filter((t: any) => typeof t.type === 'string'),
    systemBlocks: system.length, systemCacheMarked: system.some((b: any) => !!b?.cache_control),
    messages: messages.length, documentBlocks, citationDocuments, bodyChars,
    authPlaceholder: h.authorization === PLACEHOLDER_AUTH,
    headerNames: Object.keys(h).sort(),
  };
}

export interface Spy {
  streams: StreamLog[];
  net: NetLog[];
  setStep(step: string): void;
  restore(): void;
  /** Anfragen an Anthropic (gestreamt oder über net.fetch) seit Beginn */
  anthropicRequests(): number;
}

/**
 * Installiert den Spion als globales `fetch`. Alles wird unverändert an das echte `fetch` weitergereicht.
 * `maxStreams`: harte Obergrenze für gestreamte Anfragen an das Modell in diesem Lauf; darüber antwortet der Spion selbst mit
 * einem Fehler der Brücke (HTTP 502), ohne etwas weiterzuleiten. Nichts davon erreicht Anthropic.
 */
export function installSpy(opts: { maxStreams?: number } = {}): Spy {
  const real = globalThis.fetch;
  let step = 'setup';
  const streams: StreamLog[] = [];
  const net: NetLog[] = [];
  let refused = 0;

  const spyFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === `${DEV_BRIDGE}/stream` && opts.maxStreams != null && streams.length >= opts.maxStreams) {
      refused++;
      return new Response(JSON.stringify({ ok: false, error: { code: 'invalid', message: `Live-Test: Grenze von ${opts.maxStreams} Anfragen erreicht (${refused} abgewiesen)` } }), { status: 502, headers: { 'content-type': 'application/json' } });
    }
    if (url === `${DEV_BRIDGE}/stream`) {
      const raw = String(init?.body ?? '{}');
      const req = JSON.parse(raw) as NetRequest;
      const apiBody = req.body ? JSON.parse(req.body) : {};
      const log: StreamLog = {
        step, url: req.url, request: summarize(apiBody, req.headers as Record<string, string>, req.body?.length ?? 0),
        status: null, headMs: null, firstTextMs: null, endMs: null, model: null, stopReason: null, usageStart: null, usageEnd: null,
        blockTypes: [], citationTypes: [], toolUses: [], errorBody: null, sseErrors: [], bridgeError: null,
      };
      streams.push(log);
      const t0 = performance.now();
      const ms = () => Math.round(performance.now() - t0);
      const res = await real(input, init);
      log.status = res.status;
      log.headMs = ms();
      if (res.status >= 400 || !res.body) {
        const text = await res.clone().text().catch(() => '');
        if (res.status === 502 || res.status === 500) log.bridgeError = truncate(text);
        else log.errorBody = truncate(text);
        return res;
      }
      const dec = new TextDecoder();
      let buf = '';
      const handle = (chunk: string) => {
        const dataLine = chunk.split('\n').find((l) => l.startsWith('data:'));
        if (!dataLine) return;
        let ev: any;
        try { ev = JSON.parse(dataLine.slice(5).trim()); } catch { return; }
        switch (ev.type) {
          case 'message_start':
            log.model = ev.message?.model ?? null;
            log.usageStart = ev.message?.usage ?? null;
            break;
          case 'content_block_start':
            log.blockTypes.push(ev.content_block?.type);
            if (ev.content_block?.type === 'tool_use') log.toolUses.push(ev.content_block.name);
            break;
          case 'content_block_delta':
            if (ev.delta?.type === 'text_delta' && log.firstTextMs == null) log.firstTextMs = ms();
            if (ev.delta?.type === 'citations_delta') log.citationTypes.push(ev.delta.citation?.type);
            break;
          case 'message_delta':
            log.stopReason = ev.delta?.stop_reason ?? null;
            log.usageEnd = ev.usage ?? null;
            break;
          case 'error':
            log.sseErrors.push(truncate(JSON.stringify(ev.error ?? ev), 600));
            break;
          default:
        }
      };
      const tap = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, ctrl) {
          ctrl.enqueue(chunk);
          buf += dec.decode(chunk, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 2); }
        },
        flush() { if (buf.trim()) handle(buf); log.endMs = ms(); },
      });
      return new Response(res.body.pipeThrough(tap), { status: res.status, statusText: res.statusText, headers: res.headers });
    }

    if (url === `${DEV_BRIDGE}/rpc`) {
      const { cmd, args } = JSON.parse(String(init?.body ?? '{}')) as { cmd: string; args: any };
      if (cmd !== 'net.fetch') return real(input, init);
      const req = args as NetRequest;
      const t0 = performance.now();
      let apiBody: Record<string, any> | null = null;
      try { apiBody = req.body ? JSON.parse(req.body) : null; } catch { apiBody = null; }
      const log: NetLog = {
        step, path: new URL(req.url).pathname, method: req.method ?? 'GET',
        request: apiBody ? summarize(apiBody, req.headers as Record<string, string>, req.body?.length ?? 0) : { authPlaceholder: (req.headers as Record<string, string> | undefined)?.authorization === PLACEHOLDER_AUTH },
        ok: false, status: null, errorCode: null, errorBody: null, inputTokens: null, models: null, ms: 0,
      };
      net.push(log);
      const res = await real(input, init);
      const data = await res.clone().json().catch(() => null) as any;
      log.ms = Math.round(performance.now() - t0);
      if (data?.ok) {
        log.ok = true;
        log.status = data.result?.status ?? null;
        try {
          const body = typeof data.result?.body === 'string' ? JSON.parse(data.result.body) : data.result?.body;
          if (typeof body?.input_tokens === 'number') log.inputTokens = body.input_tokens;
          if (Array.isArray(body?.data)) log.models = body.data.length;
        } catch { /* kein JSON */ }
      } else if (data?.error) {
        log.errorCode = data.error.code ?? null;
        log.status = data.error.detail?.status ?? null;
        log.errorBody = data.error.detail?.body ? truncate(String(data.error.detail.body)) : truncate(String(data.error.message ?? ''));
      }
      return res;
    }
    return real(input, init);
  };

  globalThis.fetch = spyFetch;
  return {
    streams, net,
    setStep(s) { step = s; },
    restore() { globalThis.fetch = real; },
    anthropicRequests: () => streams.length + net.filter((n) => n.path.startsWith('/v1/')).length,
  };
}

/** Direkter Zugang zum Kern an der Logik vorbei (für Bestandsaufnahme und Aufräumen) */
export async function core<T = any>(cmd: string, args: unknown): Promise<T> {
  const res = await fetch(`${DEV_BRIDGE}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cmd, args }) });
  const data = await res.json() as { ok: boolean; result?: T; error?: { code: string; message: string } };
  if (!data.ok) throw new Error(`${cmd}: ${data.error?.code} ${data.error?.message}`);
  return data.result as T;
}

/** Enthält der Text etwas, das wie der Schlüssel aussieht? Liefert nur die Zahl der Treffer, nie den Treffer selbst. */
export const keyHits = (text: string): number => KEY_PATTERNS.reduce((n, re) => n + (text.match(new RegExp(re.source, `${re.flags.replace('g', '')}g`))?.length ?? 0), 0);
