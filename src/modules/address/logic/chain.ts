/**
 * Zustand der Overpass-Ausweichkette: Reihenfolge der Instanzen, Rückzug mit wachsendem Abstand je Instanz, die zuletzt
 * erfolgreiche Instanz als Startpunkt und höchstens eine laufende Overpass-Abfrage zugleich (über alle Ebenen und die
 * Umgebungssuche dieses Fensters). Dazu der Abstand für Photon, dessen öffentliche Instanz nur gelegentliche Abrufe verträgt.
 *
 * Rückzug (Overpass-Hauptserver bei 502: „Retry your request using exponential backoff"): je Instanz und Ausfallart ab einer
 * Grundpause, die sich mit jedem weiteren Ausfall in Folge verdoppelt, bis zu einer Obergrenze. Eine Antwort setzt sie zurück.
 */
import { create } from 'zustand';
import { tr } from '@/core/i18n';
import { SourceError, useSources } from '@/core/source';
import type { BBox } from '@/core/types';
import { OVERPASS_INSTANCES, type OverpassInstance } from '@/sources/poi.source';
import { sleep } from './gate';
import type { PoiFailure } from './types';

const SEC = 1000;
const MIN = 60 * SEC;

/** Grundpause und Obergrenze des Rückzugs je Ausfallart; ohne Eintrag kein Rückzug (Zustand des Quellenmanagers gilt) */
const BACKOFF: Partial<Record<PoiFailure, { base: number; max: number }>> = {
  rate_limited: { base: MIN, max: 30 * MIN },
  overloaded: { base: 30 * SEC, max: 15 * MIN },
  gateway_timeout: { base: 30 * SEC, max: 15 * MIN },
  server_timeout: { base: 30 * SEC, max: 15 * MIN },
  timeout: { base: 30 * SEC, max: 15 * MIN },
  unavailable: { base: 2 * MIN, max: 60 * MIN },
  server_error: { base: 2 * MIN, max: 60 * MIN },
  offline: { base: 15 * SEC, max: 2 * MIN },
  blocked: { base: 30 * MIN, max: 6 * 60 * MIN },
  rejected: { base: 30 * MIN, max: 6 * 60 * MIN },
  unauthorized: { base: 30 * MIN, max: 6 * 60 * MIN },
  bad_request: { base: 10 * MIN, max: 60 * MIN },
  bad_payload: { base: MIN, max: 30 * MIN },
  http: { base: MIN, max: 30 * MIN },
};

/** Pause nach dem n-ten Ausfall in Folge (n ≥ 1); `retryAt` des Anbieters (429) hat Vorrang, wenn er später liegt */
export function backoffMs(failure: PoiFailure, n: number, now = Date.now(), retryAt?: number): number {
  const rule = BACKOFF[failure];
  if (!rule) return retryAt && retryAt > now ? retryAt - now : 0;
  const wait = Math.min(rule.max, rule.base * 2 ** Math.max(0, Math.min(16, n - 1)));
  return Math.max(wait, retryAt && retryAt > now ? retryAt - now : 0);
}

export interface InstanceHealth {
  /** Ausfälle in Folge */
  failures: number;
  /** pausiert bis */
  until: number;
  failure: PoiFailure | null;
  status: number | null;
  lastOkAt: number | null;
  lastErrAt: number | null;
}

interface ChainState {
  health: Record<string, InstanceHealth>;
  /** Instanz, die zuletzt geantwortet hat; dort beginnt die nächste Abfrage */
  lastGood: string | null;
}
/** Für Diagnose und Oberfläche: Rückzug je Instanz und die zuletzt erfolgreiche Instanz */
export const useOverpassChain = create<ChainState>(() => ({ health: {}, lastGood: null }));

const EMPTY: InstanceHealth = { failures: 0, until: 0, failure: null, status: null, lastOkAt: null, lastErrAt: null };
export const healthOf = (id: string): InstanceHealth => useOverpassChain.getState().health[id] ?? EMPTY;

const contains = (outer: BBox, inner: BBox) => inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];

export interface ChainStep { inst: OverpassInstance; skip: null | 'coverage' | 'disabled' }

/**
 * Instanzen in der Reihenfolge dieses Abrufs: die zuletzt erfolgreiche zuerst, dann die Liste. Regionale Instanzen nur, wenn
 * das Gebiet ganz in ihrer Abdeckung liegt; im Quellenmanager abgeschaltete werden übersprungen.
 */
export function chainOrder(area?: BBox): ChainStep[] {
  const { lastGood } = useOverpassChain.getState();
  const sources = useSources.getState().byId;
  const list = [...OVERPASS_INSTANCES];
  const first = lastGood ? list.findIndex((i) => i.id === lastGood) : -1;
  if (first > 0) list.unshift(...list.splice(first, 1));
  return list.map((inst) => ({
    inst,
    skip: inst.coverage && (!area || !contains(inst.coverage, area)) ? 'coverage' : sources[inst.sourceId]?.enabled === false ? 'disabled' : null,
  }));
}

export function noteSuccess(id: string, now = Date.now()) {
  useOverpassChain.setState((s) => ({ lastGood: id, health: { ...s.health, [id]: { ...EMPTY, lastOkAt: now } } }));
}

/** Verbucht einen Ausfall und setzt den Rückzug; liefert das Ende der Pause */
export function noteFailure(id: string, failure: PoiFailure, o: { status?: number; retryAt?: number } = {}, now = Date.now()): number {
  const prev = healthOf(id);
  // Abgeschaltet, Schlüssel, Kontingent: kein Ausfall des Servers
  if (failure === 'disabled' || failure === 'missing_secret') return 0;
  const failures = failure === 'quota' ? prev.failures : prev.failures + 1;
  const until = failure === 'quota' ? Math.max(now, o.retryAt ?? now + 60 * MIN) : now + backoffMs(failure, failures, now, o.retryAt);
  useOverpassChain.setState((s) => ({
    health: { ...s.health, [id]: { failures, until, failure, status: o.status ?? null, lastOkAt: prev.lastOkAt, lastErrAt: now } },
  }));
  return until;
}

/* ── Eine Abfrage zugleich ────────────────────────────────────────────── */
let tail: Promise<void> = Promise.resolve();
let running = 0;

/** Läuft gerade eine Overpass-Abfrage? */
export const overpassBusy = () => running > 0;

/**
 * Wartet abbrechbar, bis keine Overpass-Abfrage mehr läuft oder ansteht. Danach lohnt der Blick in den Zwischenspeicher:
 * Eine gerade beendete Abfrage (auch eine abgebrochene) kann den Ausschnitt schon abdecken.
 */
export const overpassIdle = (signal?: AbortSignal): Promise<void> => waitFor(tail, signal);

/**
 * Führt `fn` aus, sobald keine andere Overpass-Abfrage mehr läuft. Das Warten ist abbrechbar; der Platz in der Schlange
 * wird dann ohne Wirkung weitergereicht. Die Abfrage selbst läuft nach einem Abbruch zu Ende (der Kern bricht Anfragen
 * nicht ab), damit nie zwei zugleich beim Server liegen; `fn` entscheidet, was mit einer späten Antwort geschieht.
 */
export async function withOverpassSlot<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const before = tail;
  let release!: () => void;
  const mine = new Promise<void>((r) => { release = r; });
  tail = before.then(() => mine);
  try {
    await waitFor(before, signal);
  } catch (e) {
    void before.then(release);
    throw e;
  }
  running++;
  try {
    return await fn();
  } finally {
    running--;
    release();
  }
}

const aborted = () => new DOMException('Aborted', 'AbortError');
function waitFor(p: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(aborted());
  return new Promise((resolve, reject) => {
    const stop = () => reject(aborted());
    signal.addEventListener('abort', stop, { once: true });
    p.then(() => { signal.removeEventListener('abort', stop); resolve(); });
  });
}

/** Wartet abbrechbar auf ein Ergebnis, das auch ohne Abbruch weiterläuft */
export function detach<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(aborted());
  return new Promise((resolve, reject) => {
    const stop = () => reject(aborted());
    signal.addEventListener('abort', stop, { once: true });
    p.then((v) => { signal.removeEventListener('abort', stop); resolve(v); }, (e) => { signal.removeEventListener('abort', stop); reject(e); });
  });
}

/* ── Photon ───────────────────────────────────────────────────────────── */
/** Abstand zwischen zwei Photon-Abrufen der Umgebungssuche; länger als 6 s wartet niemand */
export const PHOTON_GAP_MS = 2000;
const PHOTON_MAX_WAIT_MS = 6000;
let photonNext = 0;

/** Reserviert den nächsten Platz für einen Photon-Abruf und wartet bis dahin, sonst `rate_limited`. */
export async function photonTurn(signal?: AbortSignal): Promise<void> {
  const now = Date.now();
  const at = Math.max(now, photonNext);
  if (at - now > PHOTON_MAX_WAIT_MS) {
    throw new SourceError('rate_limited', 'photon', tr(
      'Photon ist nur für gelegentliche Abrufe gedacht; zu viele Abrufe in kurzer Folge.',
      'Photon is meant for occasional requests only; too many requests in quick succession.',
    ), { retryAt: at });
  }
  photonNext = at + PHOTON_GAP_MS;
  await sleep(at - now, signal);
}

/** Nur für Tests: Rückzug, Startpunkt, Schlange und Photon-Abstand zurücksetzen */
export function resetChain() {
  useOverpassChain.setState({ health: {}, lastGood: null }, true);
  tail = Promise.resolve();
  running = 0;
  photonNext = 0;
}
