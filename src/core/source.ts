/** Einziger Weg für Adapter zu ihren Datenquellen: prüft Freigabe, Schlüssel und Kontingent, erkennt Sperr- und Fehlerseiten. */
import { create } from 'zustand';
import { bus } from './bus';
import type { NetRequest, NetResponse, Row } from './contracts';
import { tr } from './i18n';
import { getQuota, noteRequest, pausedUntil, pauseSource, retryAfterMs, seedQuota } from './quota';
import { registry } from './registry-store';
import { CoreError, rpc } from './rpc';
import type { SourceDef } from './types';

/* ── Fehler ───────────────────────────────────────────────────────────── */
export type FailKind = 'offline' | 'timeout' | 'http' | 'blocked' | 'bad_payload' | 'missing_secret' | 'rate_limited' | 'quota' | 'disabled';

export class SourceError extends Error {
  readonly kind: FailKind;
  readonly sourceId: string;
  readonly status?: number;
  /** frühester sinnvoller nächster Versuch */
  readonly retryAt?: number;
  constructor(kind: FailKind, sourceId: string, message: string, extra: { status?: number; retryAt?: number; cause?: unknown } = {}) {
    super(message, { cause: extra.cause });
    this.name = 'SourceError';
    this.kind = kind;
    this.sourceId = sourceId;
    this.status = extra.status;
    this.retryAt = extra.retryAt;
  }
}

/** DOMException ist nicht überall eine Unterklasse von Error, deshalb zählt der Name. */
export const isAbort = (e: unknown) => (e as { name?: string } | null)?.name === 'AbortError';

/** Kurzbezeichnung der Fehlerart für die Oberfläche */
export const failLabel = (kind: FailKind): string => ({
  offline: tr('Keine Verbindung', 'No connection'),
  timeout: tr('Zeitüberschreitung', 'Timed out'),
  http: tr('Abruf fehlgeschlagen', 'Request failed'),
  blocked: tr('Vom Anbieter gesperrt', 'Blocked by provider'),
  bad_payload: tr('Unerwartete Antwort', 'Unexpected response'),
  missing_secret: tr('Schlüssel fehlt', 'Key missing'),
  rate_limited: tr('Abruflimit erreicht', 'Rate limited'),
  quota: tr('Tageskontingent verbraucht', 'Daily quota used up'),
  disabled: tr('Quelle nicht aktiv', 'Source not active'),
})[kind];

/* ── Zustand der Quellen ──────────────────────────────────────────────── */
/**
 * Wer den Schalter einer Quelle zuletzt gesetzt hat, wie der Kern es in `sources.enabled_by` (Schema 4) speichert:
 * `user` = Wahl des Nutzers, sie bleibt auch gegen einen geänderten Standard; `system`/`ai` = die App (folgt dem Standard);
 * null = niemand hat gewählt, es gilt der Standard; `legacy` = unbekannt (älterer Kern ohne die Spalte).
 */
export type SourceChoice = 'user' | 'system' | 'ai' | 'legacy' | null;

export interface SourceState {
  enabled: boolean;
  /** Wer den Schalter gesetzt hat; nur `user` ist eine Wahl, die `resetSourceChoice` aufheben kann */
  enabledBy: SourceChoice;
  intervalSec: number | null;   // Vorgabe des Nutzers, sonst null
  timeoutMs: number | null;
  config: Record<string, any>;
  missingSecrets: string[];
  lastOkAt: number | null; lastErrAt: number | null;
  lastError: string | null; lastKind: FailKind | null;
  lastStale: boolean;           // zuletzt nur abgelaufener Cache verfügbar
  importedCount: number;
}
export const useSources = create<{ byId: Record<string, SourceState> }>(() => ({ byId: {} }));
/** undefined, solange die Quellen noch nicht geladen sind */
export const useSource = (id: string) => useSources((s) => s.byId[id]) as SourceState | undefined;

const defaultEnabled = (def: SourceDef) => def.access !== 'unavailable' && (def.defaultEnabled ?? def.access === 'free');

/**
 * Frühere Standards: Eine Altzeile (vor Schema 4, `enabled_by = 'legacy'`) mit genau diesem Wert stammt vom früheren Standard
 * der Quelle, nicht vom Nutzer. Ermittelt aus allen Ständen der Quellen seit dem 17.12.2026 (Git): Nur diese zwei haben ihren
 * Standard je gewechselt. Nach Schema 4 vermerkt der Kern selbst, wer schaltet; die Liste wächst deshalb nicht weiter.
 */
export const FORMER_DEFAULTS: Readonly<Record<string, readonly boolean[]>> = {
  'tv-zdf': [false],      // bis 18.12.2026 nur auf der Seite des Senders („nicht verfügbar“), seither eigener Stream
  'foto-webcam': [false], // bis 19.12.2026 „nicht nutzbar“ (nur extern), seit CAM2 freie Quelle
};

/**
 * Änderung, damit eine Quelle ihrem aktuellen Standard folgt; null = nichts zu tun. Eine Wahl des Nutzers (`enabled_by = 'user'`)
 * bleibt immer. Altzeilen werden einmal eingeordnet: gleich dem Standard → niemand hat gewählt; gleich einem früheren Standard →
 * aktueller Standard; jede andere Abweichung → Wahl des Nutzers (sie war nie ein Standard).
 */
export function defaultChange(def: SourceDef, row: Row): Row | null {
  if (!('enabled_by' in row) || row.enabled_by === 'user') return null; // älterer Kern ohne Spalte: nichts umschalten
  const want = defaultEnabled(def);
  const on = !!row.enabled;
  if (row.enabled_by === 'legacy') {
    if (on === want) return { enabled_by: null };
    return FORMER_DEFAULTS[def.id]?.includes(on) ? { enabled: want ? 1 : 0 } : { enabled_by: 'user' };
  }
  return on === want ? null : { enabled: want ? 1 : 0 };
}

const patchState = (id: string, p: Partial<SourceState>) =>
  useSources.setState((s) => (s.byId[id] ? { byId: { ...s.byId, [id]: { ...s.byId[id], ...p } } } : s));

const CHOICES: ReadonlySet<string> = new Set(['user', 'system', 'ai', 'legacy']);
/** `enabled_by` einer Zeile; fehlt die Spalte (älterer Kern), ist unbekannt, wer geschaltet hat */
function choiceOf(row: Row): SourceChoice {
  if (!('enabled_by' in row)) return 'legacy';
  const by = row.enabled_by;
  if (by == null) return null;
  return CHOICES.has(by) ? by : 'system'; // anderer Schreiber als der Nutzer: die App
}
/** Was der Kern nach einem Schreibvorgang der App (`actor: 'system'`) in der Zeile hält: `enabled` ohne `enabled_by` vermerkt den Schreiber. */
const asWrittenBySystem = (row: Row, change: Row, tracked: boolean): Row =>
  ({ ...row, ...(tracked && 'enabled' in change && !('enabled_by' in change) ? { enabled_by: 'system' } : {}), ...change });

/** Ein Schreibvorgang dieses Lesevorgangs löst `data:changed` aus; das eigene Fenster muss deshalb nicht erneut lesen. */
let announcing = false;

async function readSources() {
  const [rows, secrets] = await Promise.all([
    rpc('repo.list', { table: 'sources', limit: 5000 }),
    rpc('secrets.status', {}),
  ]);
  const rowById = new Map(rows.map((r) => [r.id as string, r]));
  const present = new Set(secrets.filter((s) => s.present).map((s) => s.name));
  // Führt der Kern `enabled_by`? (leere Datenbank: der Kern ist so alt wie die App)
  const tracked = rows.length === 0 || rows.some((r) => 'enabled_by' in r);

  // Zeilen vor dem ersten Abruf anlegen: Der Kern würde sie sonst beim Verbuchen mit enabled = 1 erzeugen
  // und damit auch kostenpflichtige Quellen ungefragt aktivieren.
  const missing = [...registry.sources.values()].filter((d) => !rowById.has(d.id));
  if (missing.length) {
    const created = missing.map((d) => ({ id: d.id, enabled: defaultEnabled(d) ? 1 : 0 }));
    await rpc('repo.upsert_many', { table: 'sources', actor: 'system', rows: created });
    for (const row of created) rowById.set(row.id, asWrittenBySystem({}, row, tracked));
  }
  // Bestehende Zeilen, die niemand gewählt hat, folgen dem aktuellen Standard (er kann sich mit einem Update ändern).
  // Als Entscheidung der App (`actor: 'system'`), damit der Kern sie nie als Wahl des Nutzers vermerkt.
  const changes: Row[] = [];
  for (const def of registry.sources.values()) {
    const row = rowById.get(def.id);
    const change = row && defaultChange(def, row);
    if (!change) continue;
    changes.push({ id: def.id, ...change });
    rowById.set(def.id, asWrittenBySystem(row, change, tracked));
  }
  if (changes.length) {
    await rpc('repo.upsert_many', { table: 'sources', actor: 'system', rows: changes });
    // andere Fenster lesen neu; dieses hat den Stand schon
    announcing = true;
    try { bus.emit('data:changed', { table: 'sources' }); } finally { announcing = false; }
  }

  const previous = useSources.getState().byId;
  const byId: Record<string, SourceState> = {};
  for (const def of registry.sources.values()) {
    const row: Row = rowById.get(def.id) ?? { enabled: defaultEnabled(def) };
    if (row.requests_today) seedQuota(def.id, row.requests_today, row.requests_day ?? null);
    const failedLast = (row.last_err_at ?? 0) > (row.last_ok_at ?? 0);
    byId[def.id] = {
      enabled: def.access !== 'unavailable' && !!row.enabled,
      enabledBy: choiceOf(row),
      intervalSec: row.interval_sec ?? null,
      timeoutMs: row.timeout_ms ?? null,
      config: row.config_json ?? {},
      missingSecrets: (def.secrets ?? []).filter((name) => !present.has(name)),
      lastOkAt: row.last_ok_at ?? null,
      lastErrAt: row.last_err_at ?? null,
      lastError: failedLast ? (row.last_error ?? null) : null,
      lastKind: failedLast ? (previous[def.id]?.lastKind ?? null) : null,
      lastStale: previous[def.id]?.lastStale ?? false,
      importedCount: row.imported_count ?? 0,
    };
  }
  useSources.setState({ byId });
}

let loading: Promise<void> | null = null;
let queued: Promise<void> | null = null;
/**
 * Liest Freigaben, Intervalle und Schlüsselstatus. Läuft beim Start und nach jeder Änderung an Quellen oder Schlüsseln.
 * Kommt der Aufruf, während schon gelesen wird, liest es danach noch einmal: Der laufende Lesevorgang kann den Stand vor
 * einer gerade geschriebenen Änderung haben und würde sie sonst im Zustand überschreiben.
 */
export function loadSources(): Promise<void> {
  if (!loading) {
    loading = readSources().finally(() => { loading = null; });
    return loading;
  }
  queued ??= loading.catch(() => {}).then(() => { queued = null; return loadSources(); });
  return queued;
}
bus.on('data:changed', ({ table }) => {
  if (announcing) return;
  if (table === 'sources' || table === 'secrets' || table === '*') loadSources().catch((e) => console.error('Quellenstatus nicht geladen', e));
});

/** Schreibt eine Vorgabe des Nutzers; bei `enabled` vermerkt der Kern sie als seine Wahl (`enabled_by = 'user'`), die bleibt. */
async function saveSource(id: string, row: Row, state: Partial<SourceState>) {
  await rpc('repo.upsert', { table: 'sources', row: { id, ...row }, actor: 'user' });
  patchState(id, state);
  bus.emit('data:changed', { table: 'sources', id });
}
export const setSourceEnabled = (id: string, on: boolean) => saveSource(id, { enabled: on ? 1 : 0 }, { enabled: on, enabledBy: 'user' });
/**
 * Hebt die Wahl des Nutzers auf: Der Schalter steht danach auf dem aktuellen Standard der Quelle und folgt ihm auch künftig
 * (`enabled_by = null`). Wirft, wenn die Quelle nicht registriert ist oder der Kern nicht schreiben kann; der Zustand bleibt dann.
 */
export async function resetSourceChoice(id: string): Promise<void> {
  const def = registry.sources.get(id);
  if (!def) throw new Error(tr(`Quelle „${id}" ist nicht registriert.`, `Source "${id}" is not registered.`));
  const on = defaultEnabled(def);
  // `enabled_by` ausdrücklich leer: sonst vermerkt der Kern den Schreiber als Wahl
  await saveSource(id, { enabled: on ? 1 : 0, enabled_by: null }, { enabled: on, enabledBy: null });
}
/** null setzt auf den Standard der Quelle zurück */
export const setSourceInterval = (id: string, sec: number | null) => saveSource(id, { interval_sec: sec }, { intervalSec: sec });
export const setSourceTimeout = (id: string, ms: number | null) => saveSource(id, { timeout_ms: ms }, { timeoutMs: ms });
export const setSourceConfig = (id: string, config: Record<string, any>) => saveSource(id, { config_json: config }, { config });

export async function setSecret(name: string, value: string) {
  await rpc('secrets.set', { name, value });
  bus.emit('data:changed', { table: 'secrets', id: name });
}
export async function deleteSecret(name: string) {
  await rpc('secrets.delete', { name });
  bus.emit('data:changed', { table: 'secrets', id: name });
}

/** Wirksames Abrufintervall: Nutzervorgabe vor Standard, nie unter dem Mindestabstand der Quelle. */
export function sourceInterval(id: string, fallbackSec: number): number {
  const wanted = useSources.getState().byId[id]?.intervalSec ?? fallbackSec;
  return wanted <= 0 ? wanted : Math.max(wanted, registry.sources.get(id)?.minIntervalSec ?? 0);
}

/** Verbucht neu gespeicherte Datensätze einer Quelle. */
export async function addImported(id: string, count: number) {
  const state = useSources.getState().byId[id];
  if (!state || count <= 0) return;
  const importedCount = state.importedCount + count;
  patchState(id, { importedCount });
  await rpc('repo.upsert', { table: 'sources', row: { id, imported_count: importedCount }, actor: 'system' });
}

/* ── Prüfung der Antworten ────────────────────────────────────────────── */
export type Expect = 'json' | 'xml' | 'csv' | 'text' | 'bytes';

const HTML = /^(?:\s|﻿|<\?xml[^>]*\?>|<!--[\s\S]*?-->)*<(?:!doctype\s+html|html|head|body)\b/i;
/**
 * Skripte und Bausteine, die nur auf Prüf- und Sperrseiten vorkommen. Der Pfad `challenge-platform` von Cloudflare allein
 * gehört nicht dazu: Von dort lädt auch die JavaScript-Erkennung gewöhnlicher Seiten, nur die Prüfung selbst
 * (`orchestrate`, `chl_…`) zählt.
 */
const CHALLENGE = /cf-chl|cf_chl_opt|challenge-platform\/[^"'\s<>]*(?:orchestrate|chl[_-])|enodia|bunny[-_ ]?shield|_incapsula_resource|px-captcha|geo\.captcha-delivery|within\.website\/x\/cmd\/anubis|checking your browser|verify(?:ing)? (?:that )?you are (?:a )?human|verify(?:ing)? your browser|enable javascript and cookies to continue/i;
/**
 * Formulierungen von Sperrseiten. Sie kommen auch in Artikeln vor und zählen deshalb nur in Titel oder Überschrift und nur
 * als ganze Wörter: „Roboter-Fabrik", „DDoS-Angriff auf Behörden" oder eine Person namens Myra sind Meldungen (Befund N5).
 * Geprüft wird je Überschrift, ohne Markup.
 */
const BLOCK_TITLE = /\b(?:just a moment|one moment, please|attention required|access (?:denied|forbidden)|zugriff verweigert|403 forbidden|(?:re|h)?captcha|(?:are you|not) a robot|robot (?:check|or human)|bot (?:check|protection|verification)|security check|sicherheits(?:ü|ue)berpr(?:ü|ue)fung|are you (?:a )?human|ddos[- ](?:protection|guard|schutz)|request (?:blocked|unsuccessful)|myra ?(?:security|cloud))\b|^forbidden\.?$/i;
/**
 * Dieselben Muster stehen in `crates/gotham-core/src/net.rs` (`CHALLENGE_RE`, `BLOCK_TITLE_RE`). `source.test.ts` vergleicht
 * beide Zeichen für Zeichen und prüft beide Seiten mit denselben Fällen (`crates/gotham-core/tests/fixtures/pages.json`).
 */
export const PAGE_PATTERNS = { challenge: CHALLENGE.source, blockTitle: BLOCK_TITLE.source };

/** Erkennt HTML, wo keines erwartet wird, und unterscheidet Sperrseiten von sonstigen Fehlerseiten. */
export function inspectPage(text: string, headers: Record<string, string> = {}): 'blocked' | 'html' | null {
  if (/challenge/i.test(headers['cf-mitigated'] ?? '')) return 'blocked';
  const head = text.slice(0, 60_000);
  if (!HTML.test(head)) return null;
  if (CHALLENGE.test(head)) return 'blocked';
  const headlines = [...head.matchAll(/<(title|h1)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => m[2].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  return headlines.some((h) => BLOCK_TITLE.test(h)) ? 'blocked' : 'html';
}

const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const blockedError = (id: string, status?: number) =>
  new SourceError('blocked', id, tr('Der Anbieter zeigt eine Prüf- oder Sperrseite statt Daten.', 'The provider returned a verification or block page instead of data.'), { status });
const badPayload = (id: string, reason: string, cause?: unknown) =>
  new SourceError('bad_payload', id, tr(`Antwort nicht verwertbar: ${reason}`, `Unusable response: ${reason}`), { cause });

/** Prüft das Format und liefert den Inhalt für `validate`. */
function decode(id: string, expect: Expect, res: NetResponse): unknown {
  const body = expect === 'bytes' ? fromBase64(String(res.body ?? '')) : res.body;
  if (body == null || (expect !== 'text' && (body as { length?: number }).length === 0 && !Array.isArray(body))) {
    throw badPayload(id, tr('leer', 'empty'));
  }
  const text = typeof body === 'string' ? body
    : body instanceof Uint8Array ? (body[0] === 0x3c || body[0] === 0xef || body[0] <= 0x20 ? new TextDecoder().decode(body.subarray(0, 60_000)) : '')
    : '';
  const page = inspectPage(text, res.headers);
  if (page === 'blocked') throw blockedError(id, res.status);
  if (page === 'html' && expect !== 'text') throw badPayload(id, tr('HTML-Seite statt Daten', 'HTML page instead of data'));
  const start = text.slice(0, 200).replace(/^[\s﻿]+/, '')[0];
  if (expect === 'xml' && start !== '<') throw badPayload(id, tr('kein XML', 'not XML'));
  if (expect === 'csv' && (start === '<' || start === '{' || start === undefined)) throw badPayload(id, tr('kein CSV', 'not CSV'));
  return body;
}

/** Übersetzt Fehler des Kerns in die Fehlerarten der Oberfläche. */
export function toSourceError(e: unknown, sourceId: string): SourceError {
  if (e instanceof SourceError) return e;
  if (!(e instanceof CoreError)) return badPayload(sourceId, e instanceof Error ? e.message : String(e), e);
  const detail = (e.detail ?? {}) as { status?: number; body?: string; headers?: Record<string, string>; excerpt?: string; reason?: string };
  const status = detail.status;
  const make = (kind: FailKind, message: string, retryAt?: number) => new SourceError(kind, sourceId, message, { status, retryAt, cause: e });
  switch (e.code) {
    case 'timeout': return make('timeout', tr('Der Anbieter hat nicht rechtzeitig geantwortet.', 'The provider did not answer in time.'));
    case 'network': return make('offline', tr(`Keine Verbindung: ${e.message}`, `No connection: ${e.message}`));
    case 'missing_secret': return make('missing_secret', tr('Der Zugangsschlüssel ist nicht hinterlegt.', 'The access key is not set.'));
    case 'forbidden_host': return make('disabled', tr(`Adresse nicht freigegeben: ${e.message}`, `Address not allowed: ${e.message}`));
    case 'budget': return make('quota', e.message);
    // Der Kern hat eine Prüf- oder Sperrseite erkannt (auch bei HTTP 200) und nichts davon gespeichert.
    case 'blocked': return blockedError(sourceId, status);
    case 'rate_limited':
      return make('rate_limited', tr('Der Anbieter begrenzt die Abrufe.', 'The provider is limiting requests.'), retryAfterMs(detail.headers ?? {}) ?? Date.now() + 60_000);
    case 'http_status': {
      const page = inspectPage(detail.body ?? '', detail.headers);
      if (page === 'blocked' || status === 451 || (status === 403 && page === 'html')) return blockedError(sourceId, status);
      if (status === 401 || status === 403) return make('http', tr(`Zugriff abgelehnt (HTTP ${status}). Schlüssel und Berechtigung prüfen.`, `Access denied (HTTP ${status}). Check key and permissions.`));
      return make('http', tr(`Der Anbieter meldet HTTP ${status}.`, `The provider answered HTTP ${status}.`));
    }
    case 'invalid':
      // Antwort mit Erfolgsstatus, aber ohne verwertbaren Inhalt: der Kern nennt den Grund in `reason`.
      if (detail.reason === 'empty') return badPayload(sourceId, tr('leer', 'empty'), e);
      if (detail.excerpt != null) {
        if (inspectPage(detail.excerpt, detail.headers) === 'blocked') return blockedError(sourceId, status);
        // Mindestprüfung des Kerns je erwartetem Format (Befund N4): die Antwort wurde nicht gespeichert
        const why: Record<string, string> = {
          html: tr('HTML-Seite statt Daten', 'HTML page instead of data'), xml: tr('kein XML', 'not XML'), csv: tr('kein CSV', 'not CSV'),
          image: tr('kein Bild', 'not an image'), json: tr('kein gültiges JSON', 'not valid JSON'),
        };
        return badPayload(sourceId, why[detail.reason ?? 'json'] ?? tr('unerwartetes Format', 'unexpected format'), e);
      }
      return make('http', e.message);
    default: return make('http', e.message);
  }
}

/* ── Abruf ────────────────────────────────────────────────────────────── */
export interface SourceRequest<T> extends NetRequest {
  expect: Expect;
  /**
   * Prüft die Struktur und wandelt um. Werfen heißt „unbrauchbare Antwort", eine leere Liste heißt „keine Treffer".
   * `meta.redirected` zeigt, dass eine andere Adresse geantwortet hat (`finalUrl`), etwa eine Anmelde- oder Startseite.
   */
  validate: (body: any, meta: { status: number; headers: Record<string, string>; fetchedAt: number; finalUrl: string; redirected: boolean }) => T;
  /** immer `ctx.signal` der Ebene weitergeben: bricht überholte Abrufe ab und ordnet Abrufzeit und Frische zu */
  signal?: AbortSignal;
}
export interface SourceResult<T> {
  data: T;
  fetchedAt: number;                 // Abrufzeit der Daten, bei Cache-Treffern die ursprüngliche
  stale: boolean;                    // Abruf schlug fehl, Daten stammen aus abgelaufenem Cache
  /** Warum der Abruf fehlschlug, wenn `stale` gesetzt ist: dieselbe Fehlerart, die ohne gespeicherte Daten geworfen würde. */
  staleReason?: { kind: FailKind; status?: number; message: string };
  headers: Record<string, string>;
  finalUrl: string;                  // Adresse, die nach Weiterleitungen geantwortet hat
  redirected: boolean;
}

/**
 * Gelungene Abrufe, die mit einem Signal liefen, und in `failed` die Quellen, von denen mindestens ein Abruf scheiterte.
 * Ein Adapter darf Fehler einzelner Abrufe abfangen; ob seine Liste vollständig ist, steht nur hier.
 */
export type FetchTrace = { sourceId: string; fetchedAt: number; stale: boolean }[] & { failed: Set<string> };
const traces = new WeakMap<AbortSignal, FetchTrace>();
/** Sammelt alle Abrufe, die mit diesem Signal laufen. Für die Ebenen-Laufzeit. */
export function traceFetches(signal: AbortSignal): FetchTrace {
  const trace: FetchTrace = Object.assign([], { failed: new Set<string>() });
  traces.set(signal, trace);
  return trace;
}

/** Mindestdauer je Signal, für die eine gespeicherte Antwort des Kerns als frisch gilt (`shareFetches`) */
const reuse = new WeakMap<AbortSignal, number>();
/**
 * Abrufe mit diesem Signal nehmen eine gespeicherte Antwort des Kerns, solange sie jünger als `maxAgeSec` ist, und speichern
 * ihre eigene so lange. Der Speicher des Kerns (`http_cache`) ist für alle Fenster derselbe: Laden zwei Fenster dieselbe Ebene
 * mit derselben Adresse, ruft nur eines beim Anbieter ab. Gilt nur, wo der Adapter Zwischenspeichern erlaubt (`cacheTtlSec` > 0);
 * eine kürzere Angabe des Adapters wird verlängert, eine längere bleibt. Für die Ebenen-Laufzeit.
 */
export function shareFetches(signal: AbortSignal, maxAgeSec: number): void {
  if (Number.isFinite(maxAgeSec) && maxAgeSec >= 1) reuse.set(signal, Math.floor(maxAgeSec));
}

/** Laufende Verbindungstests je Quelle. Ein Zähler, kein Set: Zwei gleichzeitige Tests derselben Quelle dürfen sich die Freigabe nicht wegnehmen. */
const testing = new Map<string, number>();
const inFlight = new Map<string, Promise<NetResponse>>();

function send(req: NetRequest): Promise<NetResponse> {
  // Gleichzeitige gleiche Anfragen mehrerer Ebenen teilen sich einen Abruf
  const key = JSON.stringify([req.sourceId, req.url, req.method, req.headers, req.body, req.responseType, req.cacheTtlSec, req.expect]);
  let p = inFlight.get(key);
  if (!p) {
    const id = req.sourceId!;
    p = rpc('net.fetch', req).then((res) => {
      if (!res.fromCache) noteRequest(id, res.headers);
      else if (res.stale) noteRequest(id); // der fehlgeschlagene Versuch zählt, die Header sind alt
      return res;
    }, (e) => {
      // Der Anbieter hat geantwortet oder die Anfrage zumindest erhalten
      if (e instanceof CoreError && ['http_status', 'rate_limited', 'timeout', 'invalid', 'blocked'].includes(e.code)) {
        noteRequest(id, (e.detail as { headers?: Record<string, string> } | undefined)?.headers);
      }
      throw e;
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, p);
  }
  return p;
}

const aborted = () => new DOMException('Aborted', 'AbortError');
function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise((resolve, reject) => {
    const stop = () => reject(aborted());
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

async function checkAccess(id: string): Promise<SourceDef> {
  const def = registry.sources.get(id);
  if (!def) throw new SourceError('disabled', id, tr(`Quelle „${id}" ist nicht registriert.`, `Source "${id}" is not registered.`));
  if (!useSources.getState().byId[id]) await loadSources();
  const state = useSources.getState().byId[id];
  if (def.access === 'unavailable') {
    throw new SourceError('disabled', id, def.accessNote ? tr(def.accessNote.de, def.accessNote.en) : tr('Diese Quelle ist nicht verfügbar.', 'This source is not available.'));
  }
  if (!state?.enabled && !testing.get(id)) throw new SourceError('disabled', id, tr(`${def.name} ist deaktiviert.`, `${def.name} is disabled.`));
  if (state?.missingSecrets.length) {
    throw new SourceError('missing_secret', id, tr(`${def.name} benötigt einen Schlüssel (${state.missingSecrets.join(', ')}).`, `${def.name} needs a key (${state.missingSecrets.join(', ')}).`));
  }
  const quota = getQuota(id);
  if (quota.remaining === 0) {
    throw new SourceError('quota', id, tr(`Tageskontingent von ${def.name} ist verbraucht.`, `Daily quota of ${def.name} is used up.`), { retryAt: quota.resetsAt ?? undefined });
  }
  const paused = pausedUntil(id);
  if (paused) throw new SourceError('rate_limited', id, tr('Der Anbieter begrenzt die Abrufe.', 'The provider is limiting requests.'), { retryAt: paused });
  return def;
}

/** Schreibt Fehler ins Protokoll, die der Kern nicht sieht, weil der Anbieter HTTP 200 gemeldet hat. */
function logPayloadError(id: string, e: SourceError) {
  const at = Date.now();
  const message = `${e.kind}: ${e.message}`;
  Promise.all([
    rpc('repo.upsert', { table: 'sources', row: { id, last_err_at: at, last_error: message }, actor: 'system' }),
    rpc('repo.upsert', { table: 'source_log', row: { source_id: id, at, level: 'error', status: e.status ?? null, message }, actor: 'system' }),
  ]).catch((err) => console.error('Quellenprotokoll nicht geschrieben', err));
}

/**
 * Ruft eine registrierte Quelle ab. Wirft `SourceError` mit genauer Fehlerart oder einen `AbortError`.
 * `stale: true` heißt: Der Abruf schlug fehl, die Daten stammen aus einem abgelaufenen Cache.
 */
export async function fetchSource<T>(sourceId: string, req: SourceRequest<T>): Promise<SourceResult<T>> {
  const { expect, validate, signal, ...net } = req;
  if (signal?.aborted) throw aborted();
  try {
    const def = await abortable(checkAccess(sourceId), signal);
    if (signal?.aborted) throw aborted();
    const base = net.cacheTtlSec ?? Math.max(1, def.minIntervalSec ?? Math.min(30, def.intervalSec / 2));
    const floor = signal ? reuse.get(signal) : undefined;
    const ttl = base > 0 && floor ? Math.max(base, floor) : base;
    const full: NetRequest = {
      ...net,
      sourceId,
      // Der Kern prüft selbst: Sperr- und Fehlerseiten mit HTTP 200 werden nicht gespeichert und als Fehler verbucht,
      // der letzte brauchbare Stand bleibt als `stale` verfügbar.
      expect,
      responseType: expect === 'json' ? 'json' : expect === 'bytes' ? 'base64' : 'text',
      timeoutMs: useSources.getState().byId[sourceId]?.timeoutMs ?? net.timeoutMs ?? def.timeoutMs,
      cacheTtlSec: ttl,
    };

    const read = (r: NetResponse): T => {
      const body = decode(sourceId, expect, r);
      try {
        return validate(body, { status: r.status, headers: r.headers, fetchedAt: r.fetchedAt, finalUrl: r.finalUrl, redirected: r.redirected });
      } catch (e) {
        throw e instanceof SourceError ? e : badPayload(sourceId, e instanceof Error ? e.message : String(e), e);
      }
    };

    let res = await abortable(send(full), signal);
    let data: T;
    try {
      data = read(res);
    } catch (e) {
      // Was der Kern nicht selbst als unbrauchbar erkennt (falsche Struktur, Seite bei `expect: 'text'`), speichert er.
      // Ein solcher Eintrag darf neue Abrufe nicht bis zum Ablauf blockieren.
      if (!res.fromCache || res.stale) throw e;
      res = await abortable(send({ ...full, cacheTtlSec: 0 }), signal);
      data = read(res);
    }

    // Der Kern liefert Gespeichertes nur innerhalb der verlangten Dauer als frisch. Die zweite Bedingung ist das Netz darunter.
    const stale = res.stale || (res.fromCache && Date.now() - res.fetchedAt > ttl * 1000);
    if (signal) traces.get(signal)?.push({ sourceId, fetchedAt: res.fetchedAt, stale });
    // Der Grund des fehlgeschlagenen Abrufs bleibt sichtbar, auch wenn alte Daten einspringen
    const failure = res.staleReason
      ? toSourceError(new CoreError({ code: res.staleReason.code, message: res.staleReason.message, detail: { status: res.staleReason.status } }), sourceId)
      : null;
    const staleReason = failure ? { kind: failure.kind, status: failure.status, message: failure.message } : undefined;
    patchState(sourceId, !stale ? { lastStale: false, lastOkAt: res.fetchedAt, lastError: null, lastKind: null }
      : failure ? { lastStale: true, lastErrAt: Date.now(), lastError: failure.message, lastKind: failure.kind }
      : { lastStale: true });
    return { data, fetchedAt: res.fetchedAt, stale, staleReason, headers: res.headers, finalUrl: res.finalUrl, redirected: res.redirected };
  } catch (e) {
    if (isAbort(e)) throw e;
    if (signal) traces.get(signal)?.failed.add(sourceId);
    let err = toSourceError(e, sourceId);
    const quota = getQuota(sourceId);
    if (err.kind === 'rate_limited' && quota.remaining === 0) err = new SourceError('quota', sourceId, err.message, { status: err.status, retryAt: quota.resetsAt ?? err.retryAt, cause: e });
    if (err.kind === 'rate_limited' && err.retryAt && !pausedUntil(sourceId)) pauseSource(sourceId, err.retryAt);
    if (err.kind !== 'disabled' && err.kind !== 'missing_secret') patchState(sourceId, { lastErrAt: Date.now(), lastError: err.message, lastKind: err.kind });
    if (!(e instanceof CoreError) && (err.kind === 'blocked' || err.kind === 'bad_payload')) logPayloadError(sourceId, err);
    throw err;
  }
}

/** Verbindungstest einer Quelle; funktioniert auch vor dem Aktivieren. Wirft nie. */
export async function testSource(id: string): Promise<{ ok: boolean; message: string; count?: number; kind?: FailKind }> {
  const def = registry.sources.get(id);
  if (!def) return { ok: false, kind: 'disabled', message: tr('Quelle ist nicht registriert.', 'Source is not registered.') };
  testing.set(id, (testing.get(id) ?? 0) + 1);
  try {
    return await def.test();
  } catch (e) {
    const err = toSourceError(e, id);
    return { ok: false, kind: err.kind, message: err.message };
  } finally {
    const left = (testing.get(id) ?? 1) - 1;
    if (left > 0) testing.set(id, left);
    else testing.delete(id);
  }
}
