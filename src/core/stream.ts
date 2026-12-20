import { Channel, invoke } from '@tauri-apps/api/core';
import type { NetRequest } from './contracts';
import { CoreError, DEV_BRIDGE, IN_TAURI } from './rpc';

type Msg =
  | { type: 'head'; status: number; headers: Record<string, string> }
  | { type: 'chunk'; dataBase64: string }
  | { type: 'end' }
  | { type: 'error'; error: { code: string; message: string } };

const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * `fetch`-kompatible Funktion, die über den Rust-Kern streamt. Secrets bleiben in Rust:
 * Header-Werte wie "{{secret:anthropic}}" werden erst dort ersetzt.
 */
export const coreFetch: typeof fetch = async (input, init) => {
  const request = input instanceof Request ? input : null;
  const url = request ? request.url : String(input);
  const method = (init?.method ?? request?.method ?? 'GET') as 'GET' | 'POST';
  const headers: Record<string, string> = {};
  new Headers(init?.headers ?? request?.headers).forEach((v, k) => { headers[k] = v; });

  let body: string | undefined;
  if (init?.body != null) body = typeof init.body === 'string' ? init.body : await new Response(init.body as BodyInit).text();
  else if (request && method !== 'GET') body = await request.text();

  const req: NetRequest = { url, method, headers, body, timeoutMs: 600_000, retries: 0 };
  const signal = init?.signal ?? request?.signal;
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  if (!IN_TAURI) {
    return fetch(`${DEV_BRIDGE}/stream`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req), signal,
    });
  }

  const id = crypto.randomUUID();
  return new Promise<Response>((resolve, reject) => {
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    let done = false;
    let started = false;
    const stream = new ReadableStream<Uint8Array>({
      start(c) { ctrl = c; },
      cancel() { done = true; void invoke('http_stream_cancel', { id }); },
    });
    const fail = (e: unknown) => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', onAbort);
      if (started) ctrl.error(e); else reject(e);
    };
    const onAbort = () => {
      void invoke('http_stream_cancel', { id });
      fail(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const channel = new Channel<Msg>();
    channel.onmessage = (m) => {
      if (done) return;
      if (m.type === 'head') {
        started = true;
        resolve(new Response([204, 304].includes(m.status) ? null : stream, { status: m.status, headers: m.headers }));
      } else if (m.type === 'chunk') {
        ctrl.enqueue(fromBase64(m.dataBase64));
      } else if (m.type === 'end') {
        done = true;
        signal?.removeEventListener('abort', onAbort);
        ctrl.close();
      } else {
        fail(new CoreError(m.error));
      }
    };
    invoke('http_stream', { id, req, channel }).catch(fail);
  });
};
