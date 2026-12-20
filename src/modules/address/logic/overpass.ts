/**
 * Overpass-Abfragen über die Ausweichkette öffentlicher Instanzen (`sources/poi.source.ts`, Zustand in `chain.ts`).
 *
 * Jeder Ausfall bekommt eine eigene Art (Zeitüberschreitung, 429, 504, überlastet, Fehlerseite mit HTTP 200 …), die Instanz
 * zieht sich danach mit wachsendem Abstand zurück und die nächste springt ein. „Keine Treffer" gibt es nur nach einer gültigen
 * Antwort. Abfragen sind schlank: kleine Angaben für Laufzeit und Speicher (danach teilen die Server Plätze zu), nur Merkmale
 * und Mittelpunkt (`out tags center`), mit Obergrenze. Eine Ausgabe nur ausgewählter Merkmale (`convert`) ist gemessen nicht
 * kleiner (19.12.2026, 202 Objekte: 667 statt 598 Byte je Objekt), weil fehlende Merkmale als leere Texte mitkommen.
 */
import { tr } from '@/core/i18n';
import { CoreError } from '@/core/rpc';
import { isAbort, SourceError, toSourceError } from '@/core/source';
import type { BBox, Bi } from '@/core/types';
import { fetchOverpass, type OverpassInstance } from '@/sources/poi.source';
import { categoryDef } from './categories';
import { chainOrder, detach, healthOf, noteFailure, noteSuccess, withOverpassSlot } from './chain';
import { deadline } from './deadline';
import { sleep } from './gate';
import { PoiError, type OsmElement } from './parse';
import type { OverpassAttempt, PoiCategory, PoiFailure } from './types';

export type OverpassArea = { around: { lat: number; lon: number; radiusM: number } } | { bbox: BBox };

const fixed = (v: number) => (Math.round(v * 1e6) / 1e6).toString();

/** Laufzeitgrenze, die der Server sieht (s); kleiner als die Wartezeit der App je Instanz */
export const OVERPASS_SERVER_TIMEOUT_SEC = 20;
/** Speichergrenze, die der Server sieht: 64 MiB statt 512 MiB, damit ausgelastete Server die Abfrage eher annehmen */
export const OVERPASS_MAXSIZE = 64 * 1024 * 1024;
/** Höchstzahl der Objekte je Antwort */
export const OVERPASS_LIMIT = 2000;

export interface OverpassQueryOptions { timeoutSec?: number; limit?: number }

/** Overpass-Auswahlen der Kategorien, ohne überflüssige (Pizzerien, wenn Restaurants und Imbisse ohnehin gewählt sind) */
export function overpassSelectors(cats: readonly PoiCategory[]): string[] {
  const set = new Set(cats);
  return [...new Set(cats.filter((c) => !categoryDef(c).coveredBy?.every((x) => set.has(x))).flatMap((c) => categoryDef(c).osm))];
}

/** Eine Abfrage für alle Kategorien: jede Auswahl einmal, Ergebnis mit Mittelpunkt und Merkmalen, höchstens `limit` Objekte. */
export function buildOverpassQuery(cats: readonly PoiCategory[], area: OverpassArea, o: OverpassQueryOptions = {}): string {
  const filter = 'around' in area
    ? `(around:${Math.round(area.around.radiusM)},${fixed(area.around.lat)},${fixed(area.around.lon)})`
    : `(${fixed(area.bbox[1])},${fixed(area.bbox[0])},${fixed(area.bbox[3])},${fixed(area.bbox[2])})`;
  const selectors = overpassSelectors(cats);
  if (!selectors.length) throw new Error('Keine Overpass-Kategorie gewählt');
  const limit = Math.max(1, Math.round(o.limit ?? OVERPASS_LIMIT));
  return `[out:json][timeout:${o.timeoutSec ?? OVERPASS_SERVER_TIMEOUT_SEC}][maxsize:${OVERPASS_MAXSIZE}];\n(\n${selectors.map((s) => `  ${s}${filter};`).join('\n')}\n);\nout tags center ${limit};`;
}

/* ── Ausfälle ─────────────────────────────────────────────────────────── */
export const FAILURE_TEXT: Record<PoiFailure, Bi> = {
  timeout: { de: 'Zeitüberschreitung: Der Server hat nicht rechtzeitig geantwortet.', en: 'Timed out: the server did not answer in time.' },
  server_timeout: { de: 'Der Server hat die Abfrage wegen Zeitüberschreitung abgebrochen (ausgelastet).', en: 'The server aborted the query after its time limit (busy).' },
  gateway_timeout: { de: 'HTTP 504: Der Server ist überlastet und hat nicht rechtzeitig geantwortet.', en: 'HTTP 504: the server is overloaded and did not answer in time.' },
  overloaded: { de: 'Der Server ist ausgelastet (HTTP 502/503 oder Speichergrenze).', en: 'The server is at capacity (HTTP 502/503 or memory limit).' },
  server_error: { de: 'Der Server meldet einen Laufzeitfehler.', en: 'The server reports a runtime error.' },
  rate_limited: { de: 'HTTP 429: Der Anbieter begrenzt die Abrufe. Später erneut versuchen.', en: 'HTTP 429: the provider is limiting requests. Try again later.' },
  quota: { de: 'Tageskontingent dieser Quelle ist verbraucht.', en: 'Daily quota of this source is used up.' },
  rejected: { de: 'Der Server lehnt die Anfrage ab (HTTP 403/406).', en: 'The server refuses the request (HTTP 403/406).' },
  unavailable: { de: 'Fehlerseite statt Daten (HTTP 200): Die Datenbank des Servers ist nicht verfügbar.', en: 'Error page instead of data (HTTP 200): the server database is unavailable.' },
  blocked: { de: 'Der Anbieter zeigt eine Prüf- oder Sperrseite statt Daten.', en: 'The provider returned a verification or block page instead of data.' },
  offline: { de: 'Keine Verbindung zum Server.', en: 'No connection to the server.' },
  disabled: { de: 'Die Quelle ist im Quellenmanager abgeschaltet.', en: 'The source is disabled in the source manager.' },
  missing_secret: { de: 'Kein Schlüssel hinterlegt.', en: 'No key stored.' },
  unauthorized: { de: 'HTTP 401: Der Schlüssel wurde abgelehnt.', en: 'HTTP 401: the key was rejected.' },
  bad_request: { de: 'HTTP 400: Der Anbieter hat die Anfrage abgelehnt (z. B. unbekannte Kategorie).', en: 'HTTP 400: the provider rejected the request (e.g. unknown category).' },
  bad_payload: { de: 'Antwort nicht verwertbar.', en: 'Unusable response.' },
  http: { de: 'Abruf fehlgeschlagen.', en: 'Request failed.' },
};

/** Kurzform je Ausfallart für Listen der Ausweichkette */
export const FAILURE_SHORT: Record<PoiFailure, Bi> = {
  timeout: { de: 'Zeitüberschreitung', en: 'timed out' },
  server_timeout: { de: 'Abfrage vom Server abgebrochen', en: 'query aborted by server' },
  gateway_timeout: { de: 'HTTP 504', en: 'HTTP 504' },
  overloaded: { de: 'ausgelastet', en: 'at capacity' },
  server_error: { de: 'Laufzeitfehler', en: 'runtime error' },
  rate_limited: { de: 'HTTP 429', en: 'HTTP 429' },
  quota: { de: 'Tageskontingent verbraucht', en: 'daily quota used up' },
  rejected: { de: 'abgelehnt', en: 'refused' },
  unavailable: { de: 'Fehlerseite statt Daten', en: 'error page instead of data' },
  blocked: { de: 'Sperrseite', en: 'block page' },
  offline: { de: 'keine Verbindung', en: 'no connection' },
  disabled: { de: 'abgeschaltet', en: 'disabled' },
  missing_secret: { de: 'Schlüssel fehlt', en: 'key missing' },
  unauthorized: { de: 'HTTP 401', en: 'HTTP 401' },
  bad_request: { de: 'HTTP 400', en: 'HTTP 400' },
  bad_payload: { de: 'Antwort unbrauchbar', en: 'unusable response' },
  http: { de: 'HTTP-Fehler', en: 'HTTP error' },
};

/** Ausfallart aus einem Fehler des Abrufs */
export function failureOf(e: SourceError): PoiFailure {
  if (e instanceof PoiError) return e.failure;
  switch (e.kind) {
    case 'timeout': return 'timeout';
    case 'rate_limited': return 'rate_limited';
    case 'quota': return 'quota';
    case 'blocked': return 'blocked';
    case 'offline': return 'offline';
    case 'disabled': return 'disabled';
    case 'missing_secret': return 'missing_secret';
    case 'bad_payload': {
      const cause = e.cause instanceof CoreError ? e.cause : null;
      const detail = (cause?.detail ?? {}) as { reason?: string };
      // Fehlerseiten der Overpass-Instanzen („open64: No such file … osm3s_osm_base") kommen mit HTTP 200
      return detail.reason === 'html' || /HTML/i.test(e.message) ? 'unavailable' : 'bad_payload';
    }
    default:
      if (e.status === 504) return 'gateway_timeout';
      if (e.status === 502 || e.status === 503) return 'overloaded';
      if (e.status === 401) return 'unauthorized';
      if (e.status === 400) return 'bad_request';
      if (e.status === 403 || e.status === 406) return 'rejected';
      if (e.status === 429) return 'rate_limited';
      return 'http';
  }
}

/** Lohnt eine weitere Runde? Nur bei Überlast und Zeitüberschreitung, nie bei 429, Sperre oder fehlendem Zugang. */
export const RETRYABLE: ReadonlySet<PoiFailure> = new Set(['timeout', 'server_timeout', 'gateway_timeout', 'overloaded']);
export const MAX_OVERPASS_RETRIES = 2;
/** Wartezeit je Instanz: langsame Instanzen brauchten für kleine Abfragen bis 15 s */
export const OVERPASS_INSTANCE_TIMEOUT_MS = 25_000;
/** Gesamtzeit der Kette; danach entscheidet der Aufrufer (Photon, Fehler) */
export const OVERPASS_CHAIN_BUDGET_MS = 60_000;
const MIN_ATTEMPT_MS = 5_000;

export interface OverpassRun {
  elements: OsmElement[];
  fetchedAt: number;
  stale: boolean;
  /** Abrufe in diesem Lauf, über alle Instanzen */
  attempts: number;
  /** Instanz, die geantwortet hat */
  instance: { id: string; host: string; sourceId: string; operator: string };
  /** Datenstand laut Server (`timestamp_osm_base`) */
  osmBase: number | null;
  tried: OverpassAttempt[];
}

export interface RunOverpassOptions {
  signal?: AbortSignal;
  /** weitere Runden nur für Instanzen mit Überlast oder Zeitüberschreitung (Standard 0, höchstens 2) */
  retries?: number;
  retryDelayMs?: number;
  cacheTtlSec?: number;
  /** Gebiet der Abfrage; regionale Instanzen nur, wenn es ganz in ihrer Abdeckung liegt */
  area?: BBox;
  /** Gesamtzeit der Kette (Standard 60 s) */
  budgetMs?: number;
  /** Antwort, die erst nach einem Abbruch des Aufrufers eintrifft; z. B. für den Zwischenspeicher */
  onLate?: (run: OverpassRun) => void;
}

const hm = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const aborted = () => new DOMException('Aborted', 'AbortError');
const info = (i: OverpassInstance) => ({ id: i.id, host: i.host, sourceId: i.sourceId, operator: i.operator });

type Outcome = { ok: true; run: Omit<OverpassRun, 'attempts' | 'tried'> } | { ok: false; abort: true } | { ok: false; abort?: false; err: SourceError; failure: PoiFailure; until: number };

/**
 * Ein Abruf bei einer Instanz, mit Platz in der Schlange. Rückzug, Startpunkt und eine späte Antwort (Aufrufer hat
 * abgebrochen) werden verbucht, bevor der Platz frei wird: Die nächste Abfrage sieht sie schon im Zwischenspeicher.
 */
function attempt(
  inst: OverpassInstance, query: string,
  o: { timeoutMs: number; cacheTtlSec?: number; signal?: AbortSignal; onLate?: (r: Omit<OverpassRun, 'attempts' | 'tried'>) => void },
  /** `sent`: Die Abfrage hat ihren Platz bekommen und ging an den Kern (sonst wartete sie noch auf eine andere) */
  progress: { sent: boolean } = { sent: false },
): Promise<Outcome> {
  const settled: Promise<Outcome> = withOverpassSlot(async (): Promise<Outcome> => {
    progress.sent = true;
    try {
      const r = await fetchOverpass(query, { instance: inst, cacheTtlSec: o.cacheTtlSec, timeoutMs: o.timeoutMs, staleIfError: false });
      noteSuccess(inst.id);
      const at = r.data.osmBase ? Date.parse(r.data.osmBase) : Number.NaN;
      const run = { elements: r.data.elements, fetchedAt: r.fetchedAt, stale: r.stale, instance: info(inst), osmBase: Number.isFinite(at) ? at : null };
      if (o.signal?.aborted) o.onLate?.(run);
      return { ok: true, run };
    } catch (e) {
      const err = toSourceError(e, inst.sourceId);
      const failure = failureOf(err);
      return { ok: false, err, failure, until: noteFailure(inst.id, failure, { status: err.status, retryAt: err.retryAt }) };
    }
  }, o.signal).catch((e): Outcome => {
    if (isAbort(e)) return { ok: false, abort: true };
    throw e;
  });
  return detach(settled, o.signal);
}

/** Ein Versuch in Worten, z. B. „maps.mail.ru: Zeitüberschreitung" */
export function attemptText(a: OverpassAttempt): Bi {
  if (a.reason) return { de: `${a.host}: ${a.reason.de}`, en: `${a.host}: ${a.reason.en}` };
  if (a.status === 'ok') return { de: `${a.host}: geantwortet`, en: `${a.host}: answered` };
  const f = a.failure ? FAILURE_SHORT[a.failure] : { de: 'ausgefallen', en: 'failed' };
  const http = a.status_http && !/HTTP/.test(f.de) ? ` (HTTP ${a.status_http})` : '';
  return { de: `${a.host}: ${f.de}${http}`, en: `${a.host}: ${f.en}${http}` };
}

/** Zusammenfassung der Kette für Fehlermeldungen */
export function chainText(tried: OverpassAttempt[]): Bi {
  const parts = tried.filter((a) => a.status !== 'ok').map(attemptText);
  return { de: parts.map((p) => p.de).join('; '), en: parts.map((p) => p.en).join('; ') };
}

function skipped(inst: OverpassInstance, reason: Bi, extra: Partial<OverpassAttempt> = {}): OverpassAttempt {
  return { instance: inst.id, host: inst.host, sourceId: inst.sourceId, status: 'skipped', reason, ...extra };
}

/** Fehler, wenn keine Instanz geantwortet hat: Art des ersten echten Ausfalls, nächster möglicher Versuch, alle Instanzen im Text */
function chainError(tried: OverpassAttempt[], attempts: number): PoiError {
  const primary = tried.find((a) => a.status === 'error') ?? tried.find((a) => a.failure);
  const failure: PoiFailure = primary?.failure ?? 'disabled';
  const waits = tried.map((a) => a.until ?? 0).filter((t) => t > Date.now());
  const retryAt = waits.length ? Math.min(...waits) : undefined;
  const kind = failure === 'rate_limited' ? 'rate_limited' : failure === 'quota' ? 'quota' : failure === 'blocked' ? 'blocked'
    : failure === 'offline' ? 'offline' : failure === 'disabled' ? 'disabled' : failure === 'timeout' || failure === 'server_timeout' ? 'timeout'
    : failure === 'bad_payload' || failure === 'unavailable' ? 'bad_payload' : 'http';
  const summary = chainText(tried);
  const message = tr(`Keine Overpass-Instanz hat geantwortet (${summary.de}).`, `No Overpass instance answered (${summary.en}).`);
  return new PoiError(failure, new SourceError(kind, primary?.sourceId ?? 'overpass', message, { status: primary?.status_http, retryAt }), attempts, tried);
}

const BUDGET_USED: Bi = { de: 'Zeitrahmen der Kette aufgebraucht', en: 'chain time budget used up' };
const WAITED: Bi = {
  de: 'nicht gefragt: Zeitrahmen der Kette aufgebraucht, während eine andere Overpass-Abfrage lief',
  en: 'not asked: chain time budget used up while another Overpass query was running',
};
const NO_ANSWER_IN_TIME: Bi = {
  de: 'keine Antwort im Zeitrahmen der Kette; die Abfrage läuft im Hintergrund zu Ende, eine späte Antwort landet im Zwischenspeicher',
  en: 'no answer within the chain time budget; the query finishes in the background, a late answer goes to the cache',
};

/**
 * Führt eine Abfrage über die Ausweichkette aus: Start bei der zuletzt erfolgreichen Instanz, pausierte und abgeschaltete
 * überspringen, höchstens eine Abfrage zugleich, je Instanz höchstens 25 s, insgesamt höchstens 60 s (`budgetMs`). Der Zeitrahmen
 * gilt einschließlich der Wartezeit auf eine andere laufende Overpass-Abfrage; ist er aufgebraucht, endet die Kette mit
 * „Zeitüberschreitung“, auch wenn der Kern noch nicht geantwortet hat. Ein abgelaufener Zwischenspeicher einer Instanz verdeckt
 * die nächste nicht (`staleIfError: false`). Wirft `PoiError` mit Ausfallart, Zahl der Abrufe und allen Instanzen (`tried`),
 * oder `AbortError` (nur bei Abbruch des Aufrufers).
 */
export async function runOverpass(query: string, o: RunOverpassOptions = {}): Promise<OverpassRun> {
  const retries = Math.max(0, Math.min(MAX_OVERPASS_RETRIES, Math.round(o.retries ?? 0)));
  const delay = Math.max(0, o.retryDelayMs ?? 4000);
  const limit = deadline(Date.now() + Math.max(0, o.budgetMs ?? OVERPASS_CHAIN_BUDGET_MS), o.signal);
  const tried: OverpassAttempt[] = [];
  let attempts = 0;
  const onLate = o.onLate && ((r: Omit<OverpassRun, 'attempts' | 'tried'>) => o.onLate!({ ...r, attempts, tried }));
  const budgetSkip = (inst: OverpassInstance, reason: Bi = BUDGET_USED) => skipped(inst, reason, { failure: 'timeout' });

  try {
    const order = chainOrder(o.area);
    let round: OverpassInstance[] = [];
    rounds: for (let n = 0; n <= retries; n++) {
      if (n > 0) {
        // Weitere Runde nur für Instanzen, die überlastet waren oder nicht rechtzeitig antworteten
        round = order.map((s) => s.inst).filter((i) => tried.some((a) => a.instance === i.id && a.status === 'error' && a.failure && RETRYABLE.has(a.failure)));
        if (!round.length || limit.left() < MIN_ATTEMPT_MS + delay * n) break;
        try {
          await sleep(delay * n, limit.signal);
        } catch (e) {
          if (limit.expired()) break;
          throw e;
        }
      }
      const steps = n === 0 ? order : round.map((inst) => ({ inst, skip: null }));
      for (let s = 0; s < steps.length; s++) {
        const { inst, skip } = steps[s];
        if (o.signal?.aborted) throw aborted();
        if (skip === 'coverage') { tried.push(skipped(inst, { de: 'Gebiet außerhalb der Abdeckung dieser Instanz', en: 'area outside this instance\'s coverage' })); continue; }
        if (skip === 'disabled') { tried.push(skipped(inst, { de: 'im Quellenmanager abgeschaltet', en: 'disabled in the source manager' })); continue; }
        const h = healthOf(inst.id);
        if (n === 0 && h.until > Date.now()) {
          const after = h.failure ? FAILURE_SHORT[h.failure] : { de: 'Ausfall', en: 'failure' };
          tried.push(skipped(inst, { de: `pausiert bis ${hm(h.until)} Uhr nach ${after.de}`, en: `paused until ${hm(h.until)} after ${after.en}` }, { failure: h.failure ?? undefined, until: h.until, status_http: h.status ?? undefined }));
          continue;
        }
        const left = limit.left();
        if (left < MIN_ATTEMPT_MS) { tried.push(budgetSkip(inst)); continue; }
        attempts++;
        const started = Date.now();
        const progress = { sent: false };
        let r: Outcome;
        try {
          r = await attempt(inst, query, { timeoutMs: Math.min(OVERPASS_INSTANCE_TIMEOUT_MS, left), cacheTtlSec: o.cacheTtlSec, signal: limit.signal, onLate }, progress);
        } catch (e) {
          if (!limit.expired()) throw e;
          r = { ok: false, abort: true };
        }
        if (r.ok) {
          tried.push({ instance: inst.id, host: inst.host, sourceId: inst.sourceId, status: 'ok', durationMs: Date.now() - started });
          return { ...r.run, attempts, tried };
        }
        if ('abort' in r && r.abort) {
          if (!limit.expired()) throw aborted();
          // Zeitrahmen vorbei: Kein Ausfall der Instanz (kein Rückzug); die übrigen werden nicht mehr gefragt
          if (!progress.sent) attempts--;
          tried.push(progress.sent
            ? { instance: inst.id, host: inst.host, sourceId: inst.sourceId, status: 'error', failure: 'timeout', reason: NO_ANSWER_IN_TIME, durationMs: Date.now() - started }
            : budgetSkip(inst, WAITED));
          for (const rest of steps.slice(s + 1)) tried.push(budgetSkip(rest.inst));
          break rounds;
        }
        const f = r as Extract<Outcome, { err: SourceError }>;
        tried.push({ instance: inst.id, host: inst.host, sourceId: inst.sourceId, status: 'error', failure: f.failure, status_http: f.err.status, until: f.until, durationMs: Date.now() - started });
      }
    }
  } finally {
    limit.done();
  }
  throw chainError(tried, attempts);
}

/** Text für einen Ausfall, mit Zeitpunkt des nächsten Versuchs bei 429 und Rückzug */
export function failureText(failure: PoiFailure, retryAt?: number): Bi {
  const base = FAILURE_TEXT[failure];
  if (!retryAt || retryAt <= Date.now()) return base;
  return { de: `${base.de} Nächster Versuch ab ${hm(retryAt)} Uhr.`, en: `${base.en} Next attempt from ${hm(retryAt)}.` };
}

/** Für den Fall, dass ein beliebiger Fehler als Ausfall gemeldet werden soll */
export function asPoiError(e: unknown, sourceId: string): PoiError {
  if (e instanceof PoiError) return e;
  const err = toSourceError(e, sourceId);
  return new PoiError(failureOf(err), err);
}

export const describeFailure = (failure: PoiFailure) => tr(FAILURE_TEXT[failure].de, FAILURE_TEXT[failure].en);
