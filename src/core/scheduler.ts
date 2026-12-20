/** Wiederkehrende Aufgaben: Wiederholung, Pause bei unsichtbarem Fenster, wachsende Abstände nach Fehlern. */
import { getSetting } from './settings';
import { isAbort, SourceError, sourceInterval, useSources, type FailKind } from './source';

export interface JobDef {
  id: string;
  /** Aufgabe ruht, solange diese Quelle deaktiviert ist oder ihr Schlüssel fehlt, und beachtet deren Intervallvorgaben. */
  sourceId?: string;
  /** Wird laufend neu gelesen, Einstellungen wirken also sofort. <= 0: nur einmal ausführen. */
  intervalSec: () => number;
  when?: () => boolean;
  /** true: läuft auch bei minimiertem Fenster weiter (Feeds, Watchlists) */
  background?: boolean;
  run: (signal: AbortSignal) => Promise<unknown> | unknown;
}

interface Job {
  def: JobDef;
  controller: AbortController | null;
  lastStart: number | null;
  failures: number;
  retryAt: number;
  lastKind: FailKind | null;
}

const MAX_BACKOFF_SEC = 1800;
const jobs = new Map<string, Job>();
let ticker: ReturnType<typeof setInterval> | null = null;

/** Abstand bis zum nächsten Versuch nach dem n-ten Fehler in Folge */
export function backoffSec(failures: number, intervalSec: number): number {
  const base = Math.min(30, intervalSec > 0 ? intervalSec : 30);
  return Math.min(MAX_BACKOFF_SEC, base * 2 ** Math.min(failures, 12));
}

function intervalOf(def: JobDef): number {
  const wanted = def.intervalSec();
  const sec = def.sourceId ? sourceInterval(def.sourceId, wanted) : wanted;
  return getSetting('performance.reducedRefresh') ? sec * 2 : sec;
}

const hidden = () => typeof document !== 'undefined' && document.hidden && getSetting('performance.pauseHidden');

function isDue(job: Job, now: number): boolean {
  const { def } = job;
  if (job.controller || (!def.background && hidden())) return false;
  if (def.sourceId) {
    const source = useSources.getState().byId[def.sourceId];
    if (source && (!source.enabled || source.missingSecrets.length)) return false;
  }
  if (def.when && !def.when()) return false;
  if (job.failures) return now >= job.retryAt;
  if (job.lastStart == null) return true;
  const sec = intervalOf(def);
  return sec > 0 && now >= job.lastStart + sec * 1000;
}

async function execute(job: Job): Promise<void> {
  const controller = new AbortController();
  job.controller = controller;
  job.lastStart = Date.now();
  try {
    await job.def.run(controller.signal);
    if (job.controller !== controller) return;
    job.failures = 0;
    job.lastKind = null;
  } catch (e) {
    if (job.controller !== controller || controller.signal.aborted) return;
    job.failures += 1;
    job.lastKind = e instanceof SourceError ? e.kind : null;
    let wait = backoffSec(job.failures, intervalOf(job.def)) * 1000;
    // Sperren und fehlende Zugänge lösen sich nicht durch schnelles Wiederholen
    if (job.lastKind && ['blocked', 'disabled', 'missing_secret'].includes(job.lastKind)) wait = MAX_BACKOFF_SEC * 1000;
    job.retryAt = Math.max(Date.now() + wait, (e instanceof SourceError && e.retryAt) || 0);
    if (!(e instanceof SourceError) && !isAbort(e)) console.error(`Aufgabe ${job.def.id} fehlgeschlagen`, e);
  } finally {
    if (job.controller === controller) job.controller = null;
  }
}

function tick() {
  const now = Date.now();
  for (const job of jobs.values()) {
    let due = false;
    try { due = isDue(job, now); } catch (e) { console.error(`Aufgabe ${job.def.id}: Bedingung fehlgeschlagen`, e); }
    if (due) void execute(job);
  }
}

/** Meldet eine Aufgabe an; der erste Lauf folgt sofort. Gleiche Kennung ersetzt die alte. Rückgabe meldet ab und bricht ab. */
export function registerJob(def: JobDef): () => void {
  jobs.get(def.id)?.controller?.abort();
  const job: Job = { def, controller: null, lastStart: null, failures: 0, retryAt: 0, lastKind: null };
  jobs.set(def.id, job);
  ticker ??= setInterval(tick, 1000);
  queueMicrotask(() => { if (jobs.get(def.id) === job) tick(); });
  return () => {
    job.controller?.abort();
    job.controller = null;
    if (jobs.get(def.id) === job) jobs.delete(def.id);
    if (!jobs.size && ticker) { clearInterval(ticker); ticker = null; }
  };
}

/**
 * Wiederholungszeitpunkt einer Aufgabe nach Fehlern, sonst null. Ist er schon erreicht, wiederholt der Planer im nächsten Takt.
 * Für Auslöser, die keine ausdrückliche Aktion des Nutzers sind (Kartenbewegung): Sie dürfen die Wartezeit nicht umgehen und
 * auch nicht neben der Wiederholung des Planers einen zweiten Abruf starten.
 */
export function waitingUntil(id: string): number | null {
  const job = jobs.get(id);
  return job && job.failures ? job.retryAt : null;
}

/** Beginn des gerade laufenden Durchgangs einer Aufgabe, sonst null. Für Auslöser, die keinen zweiten Durchgang neben dem laufenden starten sollen. */
export function runningSince(id: string): number | null {
  const job = jobs.get(id);
  return job?.controller ? job.lastStart : null;
}

/** Sofort ausführen, unabhängig von Intervall und Wartezeit. Ein laufender Durchgang wird abgebrochen. */
export async function runJob(id: string): Promise<void> {
  const job = jobs.get(id);
  if (!job) return;
  job.controller?.abort();
  await execute(job);
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    for (const job of jobs.values()) if (job.lastKind === 'offline' || job.lastKind === 'timeout') job.retryAt = 0;
    tick();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
}
// Freigegebene Quelle oder neuer Schlüssel: wartende Aufgaben nicht bis zum nächsten Versuch aufhalten
useSources.subscribe((s, prev) => {
  for (const job of jobs.values()) {
    const id = job.def.sourceId;
    if (!id || !job.failures) continue;
    const [now, before] = [s.byId[id], prev.byId[id]];
    if (now && before && (now.enabled !== before.enabled || now.missingSecrets.length !== before.missingSecrets.length)) job.retryAt = 0;
  }
});
