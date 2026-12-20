/**
 * Verbindungstests: einzeln und als Sammelprüfung mit begrenzter Parallelität. Ein Test ruft den echten Verbindungstest
 * der Quelle auf (`SourceDef.test`), der wenig Daten lädt und meldet, was ankam. Nicht nutzbare Quellen und Quellen ohne
 * Schlüssel werden nie abgefragt; sie erscheinen als übersprungen mit Grund.
 */
import { tr } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { failLabel, loadSources, testSource, useSources, type FailKind } from '@/core/source';
import type { SourceDef } from '@/core/types';

export interface CheckResult {
  id: string; name: string;
  /** ok: Daten kamen an · empty: erreichbar, keine Treffer · failed: Abruf schlug fehl · skipped: nicht geprüft (Grund in `message`) */
  state: 'ok' | 'empty' | 'failed' | 'skipped';
  kind: FailKind | null; kindLabel: string | null;
  message: string;
  count: number | null;
  durationMs: number;
  at: number;
}

const result = (def: Pick<SourceDef, 'id' | 'name'>, state: CheckResult['state'], message: string, p: Partial<CheckResult> = {}): CheckResult => ({
  id: def.id, name: def.name, state, message, kind: p.kind ?? null, kindLabel: p.kind ? failLabel(p.kind) : null, count: p.count ?? null,
  durationMs: p.durationMs ?? 0, at: p.at ?? Date.now(),
});

/** Zeitlimit eines einzelnen Tests, über dem Zeitlimit der Abrufe selbst: fängt Tests ab, die nie enden */
export const CHECK_TIMEOUT_MS = 150_000;

/** Prüft eine Quelle. Wirft nie. Funktioniert auch für ausgeschaltete Quellen (der Test aktiviert sie nicht). */
export async function checkSource(id: string, opts: { timeoutMs?: number } = {}): Promise<CheckResult> {
  const def = registry.sources.get(id);
  if (!def) return result({ id, name: id }, 'skipped', tr('Die Quelle ist nicht registriert.', 'The source is not registered.'), { kind: 'disabled' });
  if (def.access === 'unavailable') {
    return result(def, 'skipped', def.accessNote ? tr(def.accessNote.de, def.accessNote.en) : tr('Diese Quelle ist nicht nutzbar.', 'This source is not usable.'), { kind: 'disabled' });
  }
  try {
    if (!useSources.getState().byId[id]) await loadSources();
  } catch (e) {
    return result(def, 'failed', tr(`Quellenstatus nicht lesbar: ${e instanceof Error ? e.message : String(e)}`, `Source state unreadable: ${e instanceof Error ? e.message : String(e)}`));
  }
  const missing = useSources.getState().byId[id]?.missingSecrets ?? [];
  if (missing.length) {
    return result(def, 'skipped', tr(`Schlüssel fehlt (${missing.join(', ')}). Ohne ihn wird nicht abgefragt.`, `Key missing (${missing.join(', ')}). No request is made without it.`), { kind: 'missing_secret' });
  }
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ ok: false; kind: FailKind; message: string }>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, kind: 'timeout', message: tr('Der Test hat nicht rechtzeitig geendet.', 'The test did not finish in time.') }), opts.timeoutMs ?? CHECK_TIMEOUT_MS);
  });
  const r: { ok: boolean; message: string; count?: number; kind?: FailKind } = await Promise.race([testSource(id), timeout]);
  clearTimeout(timer);
  const durationMs = Date.now() - started;
  if (!r.ok) return result(def, 'failed', r.message, { kind: r.kind ?? 'http', durationMs, at: started });
  return result(def, r.count === 0 ? 'empty' : 'ok', r.message, { count: r.count ?? null, durationMs, at: started });
}

export interface CheckAllOptions {
  /** nur diese Quellen; Standard: alle registrierten */
  ids?: string[];
  /** gleichzeitig laufende Tests, 1 bis 8 (Standard 4) */
  concurrency?: number;
  /**
   * enabled (Standard): nur aktive Quellen · free: zusätzlich ausgeschaltete freie Quellen ·
   * all: auch ausgeschaltete Quellen mit Schlüssel, sofern er hinterlegt ist
   */
  scope?: 'enabled' | 'free' | 'all';
  onProgress?: (done: number, total: number, last: CheckResult) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}
export interface CheckAllResult {
  results: CheckResult[];
  summary: { total: number; ok: number; empty: number; failed: number; skipped: number };
  tookMs: number;
  /** abgebrochen: Quellen ohne Ergebnis fehlen in `results` */
  aborted: boolean;
}

/**
 * Sammelprüfung. Höchstens `concurrency` Tests laufen gleichzeitig; den Abstand je Host hält der Kern ein.
 * Ausgeschaltete Quellen mit Schlüssel oder Kosten werden nur mit `scope: 'all'` geprüft.
 */
export async function checkAll(opts: CheckAllOptions = {}): Promise<CheckAllResult> {
  const started = Date.now();
  const concurrency = Math.min(8, Math.max(1, Math.floor(opts.concurrency ?? 4)));
  const scope = opts.scope ?? 'enabled';
  const wanted = (opts.ids ?? [...registry.sources.keys()]).filter((id, i, all) => all.indexOf(id) === i);
  try {
    await loadSources();
  } catch (e) {
    // Ohne Quellenstatus ist nicht bekannt, was aktiv ist: nichts prüfen und das sagen, statt alles als ausgeschaltet zu melden
    const message = tr(`Quellenstatus nicht lesbar: ${e instanceof Error ? e.message : String(e)}`, `Source state unreadable: ${e instanceof Error ? e.message : String(e)}`);
    const failed = wanted.map((id) => result(registry.sources.get(id) ?? { id, name: id }, 'failed', message));
    return { results: failed, tookMs: Date.now() - started, aborted: false, summary: { total: wanted.length, ok: 0, empty: 0, failed: failed.length, skipped: 0 } };
  }
  const states = useSources.getState().byId;
  const results = new Map<string, CheckResult>();
  const queue: string[] = [];
  for (const id of wanted) {
    const def = registry.sources.get(id);
    const enabled = !!states[id]?.enabled;
    // nicht nutzbare und unbekannte Quellen laufen durch checkSource, das sie ohne Abruf mit Grund beantwortet
    const outOfScope = def && def.access !== 'unavailable' && !enabled && (scope === 'enabled' || (scope === 'free' && def.access !== 'free'));
    if (outOfScope) results.set(id, result(def, 'skipped', tr('Die Quelle ist ausgeschaltet.', 'The source is switched off.'), { kind: 'disabled' }));
    else queue.push(id);
  }
  const total = wanted.length;
  let done = results.size;
  let next = 0;
  let aborted = false;
  const worker = async () => {
    while (next < queue.length) {
      if (opts.signal?.aborted) { aborted = true; return; }
      const id = queue[next++];
      const r = await checkSource(id, { timeoutMs: opts.timeoutMs });
      results.set(id, r);
      done++;
      try { opts.onProgress?.(done, total, r); } catch (e) { console.error('Fortschrittsanzeige der Sammelprüfung', e); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  const ordered = wanted.flatMap((id) => (results.has(id) ? [results.get(id)!] : []));
  const count = (state: CheckResult['state']) => ordered.filter((r) => r.state === state).length;
  return {
    results: ordered, tookMs: Date.now() - started, aborted,
    summary: { total, ok: count('ok'), empty: count('empty'), failed: count('failed'), skipped: count('skipped') },
  };
}
