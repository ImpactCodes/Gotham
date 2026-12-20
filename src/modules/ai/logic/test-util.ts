/**
 * Testhilfen für GOTHAM AI (nur aus *.test.ts importiert). Nachgebildet wird die Dev-Brücke unter `fetch`:
 *  - `/rpc`: Kern im Arbeitsspeicher (Tabellen, Dokumentseiten, Abschnittssuche, Schlüsselstatus, Netzabrufe der API),
 *  - `/stream`: gestreamte Antworten der Messages API als Server-Sent Events in der Form der Referenz
 *    (`typescript/claude-api/streaming.md`, „Raw SSE Format“).
 * Die ganze Kette läuft echt: SDK → `aiFetch` → `rpc`/`coreFetch` → nachgebildete Brücke. Es gibt keinen Netzzugriff.
 */
import { vi } from 'vitest';
import type { NetRequest, Row, RpcCommand } from '@/core/contracts';
import { DEV_BRIDGE } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { fakeDb, matches, type FakeDb } from '@/modules/objects/logic/test-db';

/* ── SSE ──────────────────────────────────────────────────────────────── */
export type MockBlock =
  | { type: 'text'; text: string; citations?: Record<string, unknown>[] }
  | { type: 'tool_use'; id: string; name: string; input: unknown; raw?: string }
  | { type: 'thinking'; thinking: string; signature: string }
  /** Server-Werkzeug (Websuche): Aufruf mit gestreamter Eingabe, wie `content_block_start` + `input_json_delta` */
  | { type: 'server_tool_use'; id: string; name?: string; input: unknown }
  /** Ergebnis des Server-Werkzeugs, vollständig in `content_block_start` (Referenz `server-tools.md`, „Streaming server-tool events“) */
  | { type: 'web_search_tool_result'; tool_use_id: string; content: unknown };
export interface MockMessage {
  model?: string; blocks: MockBlock[]; stop_reason?: string; stop_details?: unknown;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; server_tool_use?: { web_search_requests: number } };
}

/** Suchergebnis in der Form der API (`web_search_result`) */
export const webResult = (url: string, title: string, extra: Record<string, unknown> = {}) => ({ type: 'web_search_result', url, title, encrypted_content: `enc:${url}`, page_age: 'December 18, 2026', ...extra });
/** Webzitat in der Form der API (`web_search_result_location`) */
export const webCitation = (url: string, title: string, cited: string) => ({ type: 'web_search_result_location', url, title, cited_text: cited, encrypted_index: `idx:${url}` });

export const sse = (events: Record<string, unknown>[]): string => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');

export function messageEvents(m: MockMessage): Record<string, unknown>[] {
  const u = { input_tokens: 1000, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...m.usage };
  const ev: Record<string, unknown>[] = [{
    type: 'message_start',
    message: {
      id: 'msg_test', type: 'message', role: 'assistant', model: m.model ?? 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, stop_details: null,
      usage: { input_tokens: u.input_tokens, output_tokens: 1, cache_read_input_tokens: u.cache_read_input_tokens, cache_creation_input_tokens: u.cache_creation_input_tokens },
    },
  }];
  m.blocks.forEach((b, index) => {
    if (b.type === 'text') {
      ev.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '', citations: null } });
      const half = Math.ceil(b.text.length / 2);
      for (const part of [b.text.slice(0, half), b.text.slice(half)]) if (part) ev.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: part } });
      for (const c of b.citations ?? []) ev.push({ type: 'content_block_delta', index, delta: { type: 'citations_delta', citation: c } });
    } else if (b.type === 'tool_use') {
      ev.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
      const json = b.raw ?? JSON.stringify(b.input);
      const half = Math.ceil(json.length / 2);
      for (const part of [json.slice(0, half), json.slice(half)]) if (part) ev.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: part } });
    } else if (b.type === 'server_tool_use') {
      ev.push({ type: 'content_block_start', index, content_block: { type: 'server_tool_use', id: b.id, name: b.name ?? 'web_search', input: {}, caller: { type: 'direct' } } });
      ev.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
    } else if (b.type === 'web_search_tool_result') {
      ev.push({ type: 'content_block_start', index, content_block: { type: 'web_search_tool_result', tool_use_id: b.tool_use_id, content: b.content, caller: { type: 'direct' } } });
    } else {
      ev.push({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
      ev.push({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: b.thinking } });
      ev.push({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: b.signature } });
    }
    ev.push({ type: 'content_block_stop', index });
  });
  const stop = m.stop_reason ?? (m.blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn');
  ev.push({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null, stop_details: m.stop_details ?? null }, usage: { output_tokens: u.output_tokens, ...(u.server_tool_use ? { server_tool_use: u.server_tool_use } : {}) } });
  ev.push({ type: 'message_stop' });
  return ev;
}

/** Antwort der Brücke auf `/stream` */
export type StreamReply =
  | { kind: 'sse'; body: string }
  /** Fehlerstatus des Anbieters (Kopf und JSON-Körper wie von der API) */
  | { kind: 'status'; status: number; body: unknown; headers?: Record<string, string> }
  /** Fehler des Kerns vor dem ersten Byte (Dev-Brücke: HTTP 502 mit `{ ok: false, error }`) */
  | { kind: 'bridge'; code: string; message: string }
  /** sendet `body` und bleibt dann offen, bis abgebrochen wird */
  | { kind: 'hang'; body: string };

export const reply = {
  message: (m: MockMessage): StreamReply => ({ kind: 'sse', body: sse(messageEvents(m)) }),
  text: (text: string, extra: Partial<MockMessage> = {}): StreamReply => reply.message({ blocks: [{ type: 'text', text }], ...extra }),
  json: (data: unknown, extra: Partial<MockMessage> = {}): StreamReply => reply.message({ blocks: [{ type: 'text', text: JSON.stringify(data) }], ...extra }),
  error: (status: number, type: string, opts: { message?: string; code?: string; headers?: Record<string, string> } = {}): StreamReply => ({
    kind: 'status', status, headers: opts.headers,
    body: { type: 'error', error: { type, message: opts.message ?? type, ...(opts.code ? { details: { error_code: opts.code } } : {}) }, request_id: 'req_test' },
  }),
};

/* ── Modelle ──────────────────────────────────────────────────────────── */
const sup = (supported: boolean) => ({ supported });
export function modelInfo(id: string, opts: { effort?: boolean; max_tokens?: number; webSearch?: boolean } = {}): Record<string, unknown> {
  const effort = opts.effort ?? true;
  return {
    id, type: 'model', display_name: id, created_at: '2026-10-01T00:00:00Z', lifecycle: 'active', line: id.split('-')[1] ?? null,
    max_input_tokens: 1_000_000, max_tokens: opts.max_tokens ?? 128_000, retires_at: null,
    capabilities: {
      citations: sup(true), structured_outputs: sup(true), image_input: sup(true), pdf_input: sup(true), batch: sup(true),
      effort: { supported: effort, low: sup(effort), medium: sup(effort), high: sup(effort), xhigh: sup(effort), max: sup(effort) },
      server_tools: { supported: true, code_execution: sup(true), web_search: sup(opts.webSearch ?? true) },
    },
  };
}
export const DEFAULT_MODEL_LIST = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'].map((id) => modelInfo(id));

/* ── Kern im Arbeitsspeicher ──────────────────────────────────────────── */
export interface TestDoc { id: string; title: string; version?: number; pages: string[] }
export interface CapturedStream { req: NetRequest; body: Record<string, any> }

export interface MockCore {
  db: FakeDb;
  /** Antworten für `/stream`, der Reihe nach */
  streams: StreamReply[];
  /** Antworten auf `GET /v1/models` und `POST /v1/messages/count_tokens` */
  models: Record<string, unknown>[];
  countTokens: number;
  /** alle Anfragen an `/stream` mit gelesenem Body */
  streamed: CapturedStream[];
  /** alle `net.fetch`-Anfragen */
  fetched: NetRequest[];
  /** alle RPC-Befehle in Reihenfolge */
  calls: { cmd: string; args: any }[];
  keyPresent: boolean;
  docs: TestDoc[];
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

/** Installiert die nachgebildete Brücke als globales `fetch` und setzt die Einstellungen auf Standard plus `settings`. */
export function mockCore(opts: { seed?: Record<string, Row[]>; docs?: TestDoc[]; settings?: Record<string, unknown>; keyPresent?: boolean } = {}): MockCore {
  const db = fakeDb(opts.seed ?? {});
  const core: MockCore = {
    db, streams: [], models: [...DEFAULT_MODEL_LIST], countTokens: 1234, streamed: [], fetched: [], calls: [],
    keyPresent: opts.keyPresent ?? true, docs: opts.docs ?? [],
  };
  for (const d of core.docs) db.rows('documents').push({ id: d.id, title: d.title, file_name: `${d.id}.txt`, mime: 'text/plain', current_version: d.version ?? 1, ai_summary: null, created_at: 1, updated_at: 1 });
  useSettings.setState({ values: { ...DEFAULTS, ...(opts.settings ?? {}) } as typeof DEFAULTS, loaded: true });

  const aiCache = () => db.rows('ai_cache');
  const handlers: Record<string, (a: any) => unknown> = {
    ...(db.handlers as Record<string, (a: any) => unknown>),
    'secrets.status': () => [{ name: 'anthropic', present: core.keyPresent, hint: null, hosts: ['api.anthropic.com'] }],
    'repo.get': (a) => {
      if (a.table === 'ai_cache') { const r = aiCache().find((x) => x.key === a.id); return r ? { ...r } : null; }
      return (db.handlers['repo.get'] as (x: any) => unknown)(a);
    },
    'repo.upsert': (a) => {
      if (a.table === 'ai_cache') {
        const rows = aiCache();
        const at = rows.findIndex((x) => x.key === a.row.key);
        const row = { ...(at >= 0 ? rows[at] : {}), ...a.row };
        if (at >= 0) rows[at] = row; else rows.push(row);
        return { ...row };
      }
      return (db.handlers['repo.upsert'] as (x: any) => unknown)(a);
    },
    'repo.delete': (a) => {
      if (a.table === 'ai_cache') { const rows = aiCache(); const at = rows.findIndex((x) => x.key === a.id); if (at >= 0) rows.splice(at, 1); return { deleted: at >= 0 ? 1 : 0 }; }
      return (db.handlers['repo.delete'] as (x: any) => unknown)(a);
    },
    'repo.count': (a) => db.rows(a.table).filter((r) => matches(r, a.where)).length,
    'docs.pages': (a) => {
      const d = core.docs.find((x) => x.id === a.documentId);
      if (!d || (a.version != null && a.version !== (d.version ?? 1))) return [];
      return d.pages.map((text, i) => ({ page: i + 1, text }));
    },
    'docs.search_chunks': (a) => {
      const terms = String(a.text).toLowerCase().split(/\W+/u).filter((t) => t.length > 2);
      const out: Row[] = [];
      for (const d of core.docs) {
        if (a.documentIds && !a.documentIds.includes(d.id)) continue;
        d.pages.forEach((text, i) => {
          const hits = terms.filter((t) => text.toLowerCase().includes(t)).length;
          if (hits) out.push({ id: `${d.id}:${i + 1}`, documentId: d.id, documentTitle: d.title, version: d.version ?? 1, page: i + 1, startChar: 0, endChar: text.length, text, score: hits });
        });
      }
      return out.sort((x, y) => y.score - x.score).slice(0, a.limit ?? 40);
    },
    'net.fetch': (req: NetRequest) => {
      core.fetched.push(req);
      const path = new URL(req.url).pathname;
      const ok = (body: unknown) => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), fromCache: false, stale: false, fetchedAt: Date.now(), durationMs: 1, finalUrl: req.url, redirected: false });
      if (path === '/v1/models') return ok({ data: core.models, has_more: false, first_id: null, last_id: null });
      if (path === '/v1/messages/count_tokens') return ok({ input_tokens: core.countTokens });
      throw Object.assign(new Error('unerwartet'), { code: 'invalid', message: `Test: kein Abruf für ${path}` });
    },
    'system.log': () => null,
    'settings.set': () => null,
    'settings.all': () => ({}),
  };

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === `${DEV_BRIDGE}/rpc`) {
      const { cmd, args } = JSON.parse(String(init?.body)) as { cmd: RpcCommand; args: any };
      core.calls.push({ cmd, args });
      const fn = handlers[cmd];
      if (!fn) return json({ ok: false, error: { code: 'internal', message: `Test: ${cmd} nicht nachgebildet` } });
      try {
        return json({ ok: true, result: await fn(args) });
      } catch (e) {
        const err = e as { code?: string; message?: string; detail?: unknown };
        return json({ ok: false, error: { code: err.code ?? 'internal', message: err.message ?? String(e), detail: err.detail } });
      }
    }
    if (url === `${DEV_BRIDGE}/stream`) {
      const req = JSON.parse(String(init?.body)) as NetRequest;
      core.streamed.push({ req, body: JSON.parse(req.body ?? '{}') });
      const next = core.streams.shift();
      if (!next) return json({ ok: false, error: { code: 'internal', message: 'Test: keine Antwort vorbereitet' } }, 500);
      if (next.kind === 'bridge') return json({ ok: false, error: { code: next.code, message: next.message } }, 502);
      if (next.kind === 'status') return new Response(JSON.stringify(next.body), { status: next.status, headers: { 'content-type': 'application/json', ...next.headers } });
      const signal = init?.signal;
      const bytes = new TextEncoder().encode(next.body);
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes);
          if (next.kind === 'sse') { c.close(); return; }
          const stop = () => { try { c.error(new DOMException('Aborted', 'AbortError')); } catch { /* schon geschlossen */ } };
          if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    throw new TypeError(`Test: Abruf am Kern vorbei: ${url}`);
  });
  return core;
}

/** Bodies der gestreamten Anfragen */
export const bodies = (core: MockCore) => core.streamed.map((s) => s.body);
