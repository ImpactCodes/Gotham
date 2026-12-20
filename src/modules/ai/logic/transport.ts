/**
 * Transport unter dem offiziellen SDK. Das SDK bekommt eine eigene `fetch`-Funktion und spricht nie selbst mit dem Netz:
 *  - gestreamte Nachrichten (`POST /v1/messages` mit `"stream": true`) laufen über `coreFetch` aus `src/core/stream.ts`,
 *  - alles andere (Modellliste, Tokenzählung) über `rpc('net.fetch')`, damit Verbindungstests wie bei jeder anderen Quelle
 *    im Quellenprotokoll stehen und Tests ohne Netz auskommen.
 * Der Schlüssel steht nur als Platzhalter `{{secret:anthropic}}` im Kopf `Authorization`; der Rust-Kern setzt ihn für
 * `api.anthropic.com` ein. Das SDK (Version 1.22) sendet `apiKey` als `Authorization: Bearer <key>` (`client.mjs`, `apiKeyAuth`).
 *
 * Wichtig: Der Kern ersetzt den Platzhalter auch im Body. Stünde er in einem Dokument oder einer Eingabe, ginge der echte
 * Schlüssel als Text an das Modell und könnte in der Antwort zurückkommen. `defuseBody` verhindert das verlustfrei.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { NetRequest } from '@/core/contracts';
import { tr } from '@/core/i18n';
import { CoreError, rpc } from '@/core/rpc';
import { getSetting } from '@/core/settings';
import { coreFetch } from '@/core/stream';
import { AiError, aiText } from './errors';

export const AI_SOURCE = 'anthropic';
export const AI_SECRET = 'anthropic';
export const SECRET_PLACEHOLDER = `{{secret:${AI_SECRET}}}`;
export const API_ORIGIN = 'https://api.anthropic.com';

/**
 * Macht Platzhalter im JSON-Body unwirksam, ohne den Text zu ändern: Die erste Klammer wird als JSON-Escape `\u007b`
 * geschrieben. Die API liest denselben Text, der Kern findet kein `{{secret:` mehr. Zwei öffnende Klammern stehen in
 * `JSON.stringify`-Ausgaben nur innerhalb von Zeichenketten, deshalb ist die Ersetzung überall zulässig.
 */
export const defuseBody = (body: string): string => body.replace(/\{(?=\{\s*secret\s*:)/gi, '\\u007b');

const hasPlaceholder = (s: string) => /\{\{\s*secret\s*:|%7B%7B\s*secret/i.test(s);

/** Kopfzeilen des SDK übernehmen; ein Platzhalter ist nur in `Authorization` zulässig. */
function cleanHeaders(source: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  new Headers(source).forEach((value, key) => {
    const name = key.toLowerCase();
    if (name === 'authorization') { if (value === `Bearer ${SECRET_PLACEHOLDER}`) out[name] = value; return; }
    if (name === 'x-api-key' || name === 'cookie') return;
    if (hasPlaceholder(value)) return;
    out[name] = value;
  });
  return out;
}

/** Fehlerantwort der Dev-Brücke (`/stream` vor dem ersten Byte): `{ ok: false, error: { code, message } }` mit HTTP 502/500 */
async function bridgeError(res: Response): Promise<CoreError | null> {
  if (res.status !== 502 && res.status !== 500) return null;
  if (!/json/i.test(res.headers.get('content-type') ?? '')) return null;
  try {
    const data = await res.clone().json();
    if (data && data.ok === false && data.error && typeof data.error.code === 'string') return new CoreError(data.error);
  } catch { /* kein JSON: gewöhnliche Fehlerantwort des Anbieters */ }
  return null;
}

const abortError = () => new DOMException('Aborted', 'AbortError');

/** Ist der Body eine gestreamte Nachrichtenanfrage? Ausgewertet wird das JSON selbst, nicht ein Textmuster im Inhalt. */
function isStreamBody(body: string): boolean {
  try {
    const parsed = JSON.parse(body) as { stream?: unknown } | null;
    return !!parsed && typeof parsed === 'object' && parsed.stream === true;
  } catch {
    return false;
  }
}

/** `fetch` für das SDK. Wirft `CoreError` bei Fehlern vor einer Antwort; das SDK reicht ihn als `cause` weiter. */
export const aiFetch: typeof fetch = async (input, init) => {
  // Zweite Sperre unter allen Aufrufern: Mit „KI aus“ oder im Offline-Modus verlässt keine Anfrage die Anwendung,
  // auch nicht die Modellliste oder eine Tokenzählung.
  if (!getSetting('ai.enabled')) throw new AiError('disabled', aiText.disabled());
  if (getSetting('ai.offline')) throw new AiError('offline_mode', aiText.offline_mode());
  const request = input instanceof Request ? input : null;
  const raw = request ? request.url : String(input);
  let url: URL;
  try { url = new URL(raw); } catch { throw new AiError('bad_request', tr('Ungültige Adresse für die Claude-API.', 'Invalid address for the Claude API.')); }
  // Kein freier Netzabruf: nur die Claude-API, kein Platzhalter in Adresse oder Pfad
  if (url.origin !== API_ORIGIN || hasPlaceholder(raw)) {
    throw new AiError('bad_request', tr('GOTHAM AI ruft ausschließlich api.anthropic.com auf.', 'GOTHAM AI only calls api.anthropic.com.'));
  }
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') throw new AiError('bad_request', tr(`Methode ${method} ist nicht vorgesehen.`, `Method ${method} is not supported.`));
  const headers = cleanHeaders(init?.headers ?? request?.headers);
  let body: string | undefined;
  if (init?.body != null) body = typeof init.body === 'string' ? init.body : await new Response(init.body as BodyInit).text();
  else if (request && method !== 'GET') body = await request.text();
  if (body != null) body = defuseBody(body);
  const signal = init?.signal ?? request?.signal ?? undefined;
  if (signal?.aborted) throw abortError();

  const streaming = method === 'POST' && url.pathname === '/v1/messages' && body != null && isStreamBody(body);
  if (streaming) {
    const res = await coreFetch(url.href, { method, headers, body, signal });
    const failed = await bridgeError(res);
    if (failed) throw failed;
    return res;
  }

  const req: NetRequest = {
    url: url.href, method, headers, body, responseType: 'text', retries: 0, cacheTtlSec: 0, staleIfError: false,
    timeoutMs: 60_000, sourceId: AI_SOURCE,
  };
  const pending = rpc('net.fetch', req);
  let res;
  try {
    res = await (signal
      ? Promise.race([pending, new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(abortError()), { once: true }))])
      : pending);
  } catch (e) {
    // Der Anbieter hat mit einem Fehlerstatus geantwortet: als Antwort an das SDK geben, damit dessen Fehlerklassen greifen
    if (e instanceof CoreError && (e.code === 'http_status' || e.code === 'rate_limited')) {
      const d = (e.detail ?? {}) as { status?: number; body?: string; headers?: Record<string, string> };
      if (typeof d.status === 'number' && d.status >= 400 && d.status <= 599) {
        return new Response(d.body ?? '', { status: d.status, headers: responseHeaders(d.headers) });
      }
    }
    throw e;
  }
  const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? null);
  return new Response([204, 304].includes(res.status) ? null : text, { status: res.status, headers: responseHeaders(res.headers) });
};

function responseHeaders(source: Record<string, string> | undefined): Headers {
  const out = new Headers();
  for (const [k, v] of Object.entries(source ?? {})) {
    // Länge und Kodierung gelten für die Rohantwort, nicht für den hier neu gebauten Text
    if (['content-length', 'content-encoding', 'transfer-encoding'].includes(k.toLowerCase())) continue;
    try { out.set(k, v); } catch { /* ungültiger Kopf: auslassen */ }
  }
  if (!out.has('content-type')) out.set('content-type', 'application/json');
  return out;
}

let client: Anthropic | null = null;
/**
 * SDK-Client. Eigene Wiederholungen sind abgeschaltet (`maxRetries: 0`), weil `client.ts` Wartezeiten sichtbar und begrenzt
 * selbst steuert. `apiKey` ist der Platzhalter; damit liest das SDK weder `ANTHROPIC_API_KEY` noch andere Anmeldungen des
 * Rechners (siehe `ClientOptions.apiKey` in `client.d.ts`: eine im Code übergebene Anmeldung ist die einzige).
 *
 * Warum `dangerouslyAllowBrowser` hier vertretbar ist: Die Option schützt davor, einen echten Schlüssel in Browsercode zu
 * legen. Hier steht im Frontend nur der Platzhalter; der Schlüssel liegt im Windows Credential Manager und wird erst im
 * Rust-Kern für `api.anthropic.com` eingesetzt (`secrets.json`, `net.rs`). `aiFetch` lässt nur diese Adresse zu und
 * entschärft Platzhalter im Body. Ohne die Option verweigert das SDK den Start im WebView.
 */
export function getClient(): Anthropic {
  client ??= new Anthropic({
    apiKey: SECRET_PLACEHOLDER, authToken: null, baseURL: API_ORIGIN, fetch: aiFetch, maxRetries: 0,
    dangerouslyAllowBrowser: true, openTelemetry: false, logLevel: 'off',
  });
  return client;
}
/** Nur für Tests */
export function resetClient(): void { client = null; }
