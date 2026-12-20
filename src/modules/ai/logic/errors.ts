/**
 * Fehlerarten von GOTHAM AI. Jede Art hat eine eigene, verständliche Meldung; die Oberfläche unterscheidet sie über `kind`.
 * Die Zuordnung der HTTP-Fehler folgt den Fehlerklassen des installierten SDK (`@anthropic-ai/sdk/core/error`):
 * 401 AuthenticationError, 403 PermissionDeniedError, 429 RateLimitError, 529 OverloadedError, 413 ContentTooLargeError,
 * 5xx InternalServerError, Verbindungsfehler APIConnectionError (mit `cause`), Abbruch APIUserAbortError.
 */
import { APIConnectionError, APIConnectionTimeoutError, APIError, APIUserAbortError } from '@anthropic-ai/sdk';
import { tr } from '@/core/i18n';
import { CoreError } from '@/core/rpc';
import type { FailKind } from '@/core/source';

export type AiFailKind =
  | 'disabled'          // GOTHAM AI in den Einstellungen aus, Quelle abgeschaltet oder Hintergrundanalyse nicht aktiviert
  | 'offline_mode'      // Offline-Modus: es wird nichts gesendet
  | 'missing_key'       // kein Schlüssel hinterlegt
  | 'auth'              // 401: Schlüssel ungültig oder widerrufen
  | 'forbidden'         // 403: Schlüssel ohne Berechtigung (Modell, Arbeitsbereich)
  | 'billing'           // 402 bzw. billing_error: Guthaben oder Abrechnung
  | 'spend_limit'       // 429 mit error_code enforced_spend_limit_reached: Monatsgrenze des Kontos, keine Drosselung
  | 'rate_limited'      // 429
  | 'overloaded'        // 529 oder overloaded_error
  | 'server'            // sonstige 5xx
  | 'network'           // keine Verbindung
  | 'timeout'
  | 'aborted'           // vom Nutzer abgebrochen
  | 'budget'            // Tages- oder Monatsbudget erschöpft: vor dem Senden gesperrt
  | 'model_required'    // zugewiesenes Modell nicht (mehr) verfügbar: Auswahl nötig
  | 'consent_required'  // Datenumfang nicht bestätigt
  | 'too_large'         // 413 oder Kontextfenster überschritten
  | 'bad_request'       // 400 und andere Ablehnungen der Anfrage
  | 'refused'           // Modell hat die Antwort verweigert (stop_reason refusal)
  | 'truncated'         // Ausgabe an max_tokens abgeschnitten (strukturierte Ausgabe oder Werkzeugeingabe unvollständig)
  | 'bad_response'      // Antwort nicht verwertbar (z. B. strukturierte Ausgabe passt nicht zum Schema)
  | 'rounds'            // Grenze der Werkzeugrunden erreicht
  | 'invalid_input';    // Eingabe der Oberfläche unzulässig

export interface AiErrorExtra {
  status?: number;
  /** frühester sinnvoller nächster Versuch (Epoch-ms) */
  retryAt?: number;
  requestId?: string | null;
  /** Zusatzangaben für die Oberfläche, z. B. Schätzung bei `consent_required` oder Modus bei `model_required` */
  detail?: unknown;
  cause?: unknown;
}

export class AiError extends Error {
  readonly kind: AiFailKind;
  readonly status?: number;
  readonly retryAt?: number;
  readonly requestId?: string | null;
  readonly detail?: unknown;
  constructor(kind: AiFailKind, message: string, extra: AiErrorExtra = {}) {
    super(scrub(message), { cause: extra.cause });
    this.name = 'AiError';
    this.kind = kind;
    this.status = extra.status;
    this.retryAt = extra.retryAt;
    this.requestId = extra.requestId;
    this.detail = extra.detail;
  }
}

/** Darstellbare Form für Zustand und gespeicherte Nachrichten (ohne `cause`, ohne Rohantwort). */
export interface AiErrorView { kind: AiFailKind; message: string; status?: number; retryAt?: number; detail?: unknown }
export const errorView = (e: AiError): AiErrorView => ({ kind: e.kind, message: e.message, status: e.status, retryAt: e.retryAt, detail: e.detail });

/* ── Schlüssel nie anzeigen ───────────────────────────────────────────── */
/**
 * Der Schlüssel erreicht das Frontend nie (nur der Platzhalter). Diese Schwärzung ist eine zweite Sicherung für Texte, die
 * von außen kommen (Fehlermeldungen, Modellausgaben): Sie entfernt Zeichenfolgen in der Form eines Anthropic-Schlüssels
 * (`sk-ant-…`, dieselbe Form schwärzt der Rust-Kern in `logs.rs`) und Bearer-Angaben.
 */
const KEY_SHAPES = [/sk-ant-[A-Za-z0-9_-]{6,}/g, /\bBearer\s+(?!\{\{secret:)[A-Za-z0-9._~+/=-]{12,}/g];
export const REDACTED = '[Schlüssel entfernt]';
export function scrub(text: string): string {
  let out = text;
  for (const re of KEY_SHAPES) out = out.replace(re, REDACTED);
  return out;
}
export const looksLikeKey = (text: string): boolean => KEY_SHAPES.some((re) => { re.lastIndex = 0; return re.test(text); });

/* ── Meldungen ────────────────────────────────────────────────────────── */
export const aiFailLabel = (kind: AiFailKind): string => ({
  disabled: tr('GOTHAM AI ist nicht aktiv', 'GOTHAM AI is not active'),
  offline_mode: tr('Offline-Modus', 'Offline mode'),
  missing_key: tr('Schlüssel fehlt', 'Key missing'),
  auth: tr('Schlüssel abgelehnt', 'Key rejected'),
  forbidden: tr('Keine Berechtigung', 'No permission'),
  billing: tr('Guthaben oder Abrechnung', 'Credit or billing'),
  spend_limit: tr('Ausgabengrenze des Kontos erreicht', 'Account spend limit reached'),
  rate_limited: tr('Abruflimit erreicht', 'Rate limited'),
  overloaded: tr('Dienst überlastet', 'Service overloaded'),
  server: tr('Fehler beim Anbieter', 'Provider error'),
  network: tr('Keine Verbindung', 'No connection'),
  timeout: tr('Zeitüberschreitung', 'Timed out'),
  aborted: tr('Abgebrochen', 'Cancelled'),
  budget: tr('Budget erschöpft', 'Budget used up'),
  model_required: tr('Modell auswählen', 'Choose a model'),
  consent_required: tr('Datenumfang bestätigen', 'Confirm data scope'),
  too_large: tr('Anfrage zu groß', 'Request too large'),
  bad_request: tr('Anfrage abgelehnt', 'Request rejected'),
  refused: tr('Antwort verweigert', 'Response refused'),
  truncated: tr('Antwort abgeschnitten', 'Response cut off'),
  bad_response: tr('Antwort nicht verwertbar', 'Unusable response'),
  rounds: tr('Zu viele Werkzeugrunden', 'Too many tool rounds'),
  invalid_input: tr('Ungültige Eingabe', 'Invalid input'),
})[kind];

const text: Record<Exclude<AiFailKind, 'budget' | 'model_required' | 'consent_required' | 'rounds' | 'invalid_input' | 'bad_response' | 'truncated'>, () => string> = {
  spend_limit: () => tr('Das Konto bei Anthropic hat seine monatliche Ausgabengrenze erreicht. Bis zur Freigabe durch Anthropic werden Anfragen abgelehnt; eine Wiederholung hilft nicht.', 'The Anthropic account has reached its monthly spend limit. Requests are refused until Anthropic restores access; retrying does not help.'),
  disabled: () => tr('GOTHAM AI ist in den Einstellungen deaktiviert.', 'GOTHAM AI is disabled in settings.'),
  offline_mode: () => tr('Offline-Modus: Es wird nichts an Claude gesendet. Lokale Suche und Dokumente funktionieren weiter.', 'Offline mode: nothing is sent to Claude. Local search and documents keep working.'),
  missing_key: () => tr('Es ist kein Anthropic-API-Schlüssel hinterlegt. Eintragen unter Einstellungen, GOTHAM AI.', 'No Anthropic API key is stored. Enter it under Settings, GOTHAM AI.'),
  auth: () => tr('Anthropic hat den Schlüssel abgelehnt (HTTP 401). Schlüssel in den Einstellungen prüfen oder neu eintragen.', 'Anthropic rejected the key (HTTP 401). Check or re-enter the key in settings.'),
  forbidden: () => tr('Der Schlüssel hat für diese Anfrage keine Berechtigung (HTTP 403), etwa für dieses Modell.', 'The key has no permission for this request (HTTP 403), for example for this model.'),
  billing: () => tr('Anthropic meldet ein Problem mit Guthaben oder Abrechnung. Stand im Konto bei Anthropic prüfen.', 'Anthropic reports a credit or billing problem. Check the account at Anthropic.'),
  rate_limited: () => tr('Anthropic begrenzt die Anfragen (HTTP 429).', 'Anthropic is limiting requests (HTTP 429).'),
  overloaded: () => tr('Der Dienst von Anthropic ist überlastet. Später erneut versuchen.', 'The Anthropic service is overloaded. Try again later.'),
  server: () => tr('Anthropic meldet einen internen Fehler.', 'Anthropic reports an internal error.'),
  network: () => tr('Keine Verbindung zu Anthropic.', 'No connection to Anthropic.'),
  timeout: () => tr('Anthropic hat nicht rechtzeitig geantwortet.', 'Anthropic did not answer in time.'),
  aborted: () => tr('Die Anfrage wurde abgebrochen.', 'The request was cancelled.'),
  too_large: () => tr('Die Anfrage ist zu groß für das Modell. Kontext verkleinern.', 'The request is too large for the model. Reduce the context.'),
  bad_request: () => tr('Anthropic hat die Anfrage abgelehnt.', 'Anthropic rejected the request.'),
  refused: () => tr('Das Modell hat die Antwort verweigert.', 'The model refused to answer.'),
};

/** `retry-after-ms` und `retry-after` (Sekunden oder Datum), wie sie das SDK in `client.mjs` auswertet. */
export function retryAtFrom(headers: Headers | Record<string, string> | null | undefined, now = Date.now()): number | undefined {
  if (!headers) return undefined;
  const get = (name: string) => (headers instanceof Headers ? headers.get(name) : headers[name] ?? headers[name.toLowerCase()]) ?? null;
  const ms = Number(get('retry-after-ms'));
  if (get('retry-after-ms') != null && Number.isFinite(ms) && ms >= 0) return now + ms;
  const raw = get('retry-after');
  if (!raw) return undefined;
  if (/^\s*\d+(\.\d+)?\s*$/.test(raw)) return now + Number(raw) * 1000;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : at;
}

const waitText = (retryAt: number | undefined, now: number) => {
  if (!retryAt || retryAt <= now) return '';
  const sec = Math.ceil((retryAt - now) / 1000);
  return tr(` Nächster Versuch frühestens in ${sec} s.`, ` Next attempt in ${sec} s at the earliest.`);
};

/** Fehlerkörper der API `{ type: 'error', error: { type, message, details: { error_code } } }`; alles Fehlende bleibt null. */
export function parseErrorBody(body: unknown): { type: string | null; message: string | null; code: string | null } {
  let data: unknown = body;
  if (typeof body === 'string') {
    try { data = JSON.parse(body); } catch { return { type: null, message: null, code: null }; }
  }
  const err = (data as { error?: { type?: unknown; message?: unknown; details?: { error_code?: unknown } } } | null)?.error;
  return {
    type: typeof err?.type === 'string' ? err.type : null,
    message: typeof err?.message === 'string' ? err.message : null,
    code: typeof err?.details?.error_code === 'string' ? err.details.error_code : null,
  };
}

/** Ablehnung durch das Modell (`stop_reason: 'refusal'`) mit Kategorie und Erklärung aus `stop_details`, soweit vorhanden. */
export function refusalError(details: { category?: string | null; explanation?: string | null } | null | undefined): AiError {
  const why = details?.explanation ? ` ${scrub(details.explanation).slice(0, 300)}` : '';
  return new AiError('refused', text.refused() + why, { detail: { category: details?.category ?? null } });
}

function fromCore(e: CoreError): AiError {
  const detail = (e.detail ?? {}) as { status?: number; headers?: Record<string, string> };
  const make = (kind: keyof typeof text, extra: AiErrorExtra = {}) => new AiError(kind, text[kind](), { cause: e, ...extra });
  switch (e.code) {
    case 'missing_secret': return make('missing_key');
    case 'network': return make('network');
    case 'timeout': return make('timeout');
    case 'cancelled': return make('aborted');
    case 'forbidden_host': return new AiError('disabled', tr('Die Adresse von Anthropic ist im Kern nicht freigegeben.', 'The Anthropic address is not allowed in the core.'), { cause: e });
    case 'rate_limited': {
      const body = parseErrorBody((detail as { body?: string }).body);
      if (body.code === 'enforced_spend_limit_reached') return new AiError('spend_limit', text.spend_limit(), { cause: e, status: 429, detail: { errorCode: body.code } });
      const retryAt = retryAtFrom(detail.headers);
      return new AiError('rate_limited', text.rate_limited() + waitText(retryAt, Date.now()), { cause: e, status: 429, retryAt });
    }
    case 'http_status': {
      // Fehlerantwort des Anbieters, die der Kern statt einer Antwort meldet: Körper lesen wie das SDK
      const body = parseErrorBody((detail as { body?: string }).body);
      return fromStatus(detail.status, body.type, body.message, detail.headers, e, null, body.code);
    }
    default: return new AiError('network', tr(`Der Kern meldet: ${e.message}`, `The core reports: ${e.message}`), { cause: e });
  }
}

/**
 * Ordnet Status, `error.type` und `error.details.error_code` zu. Laut Referenz (`shared/error-codes.md`) wird nie die
 * Meldung ausgewertet; sie erscheint nur als Hinweis. Ein 429 mit `enforced_spend_limit_reached` ist die Ausgabengrenze des
 * Kontos, keine Drosselung, und wird nicht wiederholt.
 */
function fromStatus(status: number | undefined, type: string | null, apiMessage: string | null | undefined, headers: Headers | Record<string, string> | undefined, cause: unknown, requestId?: string | null, errorCode?: string | null): AiError {
  const now = Date.now();
  const extra: AiErrorExtra = { status, cause, requestId, ...(errorCode ? { detail: { errorCode } } : {}) };
  const hint = apiMessage ? ` ${tr('Meldung des Anbieters', 'Provider message')}: ${scrub(apiMessage).slice(0, 300)}` : '';
  if (errorCode === 'enforced_spend_limit_reached') return new AiError('spend_limit', text.spend_limit(), extra);
  if (status === 401 || type === 'authentication_error') return new AiError('auth', text.auth(), extra);
  if (status === 403 || type === 'permission_error') return new AiError('forbidden', text.forbidden() + hint, extra);
  if (status === 402 || type === 'billing_error') return new AiError('billing', text.billing() + hint, extra);
  if (status === 429 || type === 'rate_limit_error') {
    const retryAt = retryAtFrom(headers, now);
    return new AiError('rate_limited', text.rate_limited() + waitText(retryAt, now), { ...extra, retryAt });
  }
  if (status === 529 || status === 503 || type === 'overloaded_error') return new AiError('overloaded', text.overloaded(), { ...extra, retryAt: retryAtFrom(headers, now) });
  if (status === 408 || status === 504 || type === 'timeout_error') return new AiError('timeout', text.timeout(), extra);
  if (status === 413) return new AiError('too_large', text.too_large() + hint, extra);
  if (status === 404 || type === 'not_found_error') {
    return new AiError('model_required', tr('Anthropic kennt das angefragte Modell oder den Endpunkt nicht (HTTP 404). Bitte ein verfügbares Modell auswählen.', 'Anthropic does not know the requested model or endpoint (HTTP 404). Please choose an available model.') + hint, extra);
  }
  if ((status != null && status >= 500) || type === 'api_error') return new AiError('server', text.server() + (status ? ` (HTTP ${status})` : ''), { ...extra, retryAt: retryAtFrom(headers, now) });
  return new AiError('bad_request', text.bad_request() + (status ? ` (HTTP ${status})` : '') + hint, extra);
}

/** DOMException ist nicht überall eine Unterklasse von Error, deshalb zählt der Name. */
const isAbortLike = (e: unknown) => e instanceof APIUserAbortError || (e as { name?: string } | null)?.name === 'AbortError';

/** Übersetzt jeden Fehler (SDK, Kern, Abbruch) in eine Fehlerart mit Meldung. */
export function toAiError(e: unknown): AiError {
  if (e instanceof AiError) return e;
  if (isAbortLike(e)) return new AiError('aborted', text.aborted(), { cause: e });
  if (e instanceof CoreError) return fromCore(e);
  if (e instanceof APIConnectionTimeoutError) return new AiError('timeout', text.timeout(), { cause: e });
  if (e instanceof APIConnectionError) {
    const cause = (e as { cause?: unknown }).cause;
    if (cause instanceof CoreError) return fromCore(cause);
    if (cause instanceof AiError) return cause;
    if (isAbortLike(cause)) return new AiError('aborted', text.aborted(), { cause: e });
    return new AiError('network', text.network(), { cause: e });
  }
  if (e instanceof APIError) return fromStatus(e.status, e.type, e.apiMessage, e.headers, e, e.requestID, e.errorCode);
  return new AiError('bad_response', tr(`Unerwarteter Fehler: ${e instanceof Error ? e.message : String(e)}`, `Unexpected error: ${e instanceof Error ? e.message : String(e)}`), { cause: e });
}

/** Lohnt eine automatische Wiederholung? Nur vorübergehende Störungen, nie Schlüssel-, Budget- oder Eingabefehler. */
export const isRetryable = (e: AiError): boolean => e.kind === 'rate_limited' || e.kind === 'overloaded' || e.kind === 'server' || e.kind === 'network' || e.kind === 'timeout';

/** Fehlerart der Quellenverwaltung (`SourceError.kind`) zu einer KI-Fehlerart */
export const toFailKind = (kind: AiFailKind): FailKind => {
  switch (kind) {
    case 'missing_key': return 'missing_secret';
    case 'rate_limited': return 'rate_limited';
    case 'network': return 'offline';
    case 'timeout': return 'timeout';
    case 'budget': case 'spend_limit': return 'quota';
    case 'disabled': case 'offline_mode': return 'disabled';
    case 'bad_response': return 'bad_payload';
    default: return 'http';
  }
};

export const aiText = text;
