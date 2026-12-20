/**
 * `series(id, range)`: Werte einer Katalogreihe im Zeitraum, mit Quelle, tatsächlicher Verzögerung und Veränderungen.
 *
 * - „nicht verfügbar" (Katalog) liefert `status: 'unavailable'` mit Grund und ruft nichts ab.
 * - „Abruf fehlgeschlagen" wirft `SourceError` (auch `missing_secret` für Reihen, die einen Schlüssel brauchen).
 * - „keine Treffer" ist `status: 'empty'`: Abruf erfolgreich, kein Wert im Zeitraum.
 * Fällt die Hauptquelle aus, springt die nächste ein; `fallbackFrom` nennt die gescheiterten Quellen.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { tr } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { isAbort, SourceError, toSourceError, type FailKind } from '@/core/source';
import type { Bi } from '@/core/types';
import { seriesDef, SERIES } from './catalog';
import { periodEnd, periodLabel, MINUTE } from './period';
import { PROVIDERS, sourceUsable, windowFor, WINDOWS, windowStart, type Provider, type Window } from './providers';
import { currentPoint, filterRange, missingInRange, previousChange, rangeChange, rangesForFrequency } from './ranges';
import type { DelayInfo, Fetched, Frequency, Range, SeriesDef, SeriesResult, SourceCredit } from './types';

/** Gültigkeit der Zwischenspeicher je Frequenz: nie häufiger abrufen, als der Anbieter neue Werte liefert */
export const TTL_SEC: Record<Frequency, number> = {
  quarterhour: 900, hour: 1800, 'business-daily': 3 * 3600, daily: 6 * 3600, weekly: 12 * 3600, monthly: 24 * 3600, quarterly: 24 * 3600, annual: 7 * 24 * 3600,
};

/** Zeiträume, die Frequenz und Anbieter der Reihe hergeben; leer bei nicht verfügbaren Reihen */
export function rangesFor(id: string): Range[] {
  const def = seriesDef(id);
  if (!def || def.availability === 'unavailable') return [];
  const providers = PROVIDERS[id] ?? [];
  return rangesForFrequency(def.frequency).filter((r) => providers.some((p) => !p.ranges || p.ranges.includes(r)));
}

/** Verfügbarkeit jetzt: Katalog plus Zustand der Quellen (abgeschaltet, Schlüssel hinterlegt) */
export function availabilityNow(id: string): { status: 'ok' | 'key' | 'disabled' | 'unavailable'; reason?: Bi } {
  const def = seriesDef(id);
  if (!def) return { status: 'unavailable', reason: { de: 'Unbekannte Reihe.', en: 'Unknown series.' } };
  if (def.availability === 'unavailable') return { status: 'unavailable', reason: def.reason };
  if ((PROVIDERS[id] ?? []).some((p) => sourceUsable(p.sourceId))) return { status: 'ok' };
  if (def.availability === 'key') return { status: 'key', reason: def.reason };
  return { status: 'disabled', reason: { de: 'Alle Quellen dieser Reihe sind abgeschaltet.', en: 'All sources of this series are switched off.' } };
}

export const credit = (sourceId: string): SourceCredit | null => {
  const s = registry.sources.get(sourceId);
  return s ? { id: s.id, name: s.name, license: s.license, attribution: s.attribution, homepage: s.homepage } : null;
};

/* ── Zwischenspeicher im Speicher ─────────────────────────────────────── */
interface Entry { at: number; data: Fetched }
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<Fetched>>();

/** Für Tests */
export function clearSeriesCache() {
  cache.clear();
  inflight.clear();
}

function cached(id: string, p: Provider, range: Range, ttlMs: number, now: number): Fetched | null {
  const tokens = p.windowed ? WINDOWS.slice(WINDOWS.indexOf(windowFor(range))) : [range];
  for (const token of tokens) {
    const e = cache.get(`${id}|${p.sourceId}|${token}`);
    if (e && !e.data.stale && now - e.at < ttlMs) return e.data;
  }
  return null;
}

/** Wartet auf einen gemeinsamen Abruf; bricht nur das eigene Warten ab, nicht den Abruf */
function waitFor<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

async function load(id: string, p: Provider, range: Range, def: SeriesDef, now: number, opts: SeriesOptions): Promise<Fetched> {
  const ttlSec = TTL_SEC[def.frequency];
  if (!opts.fresh) {
    // Alter des Zwischenspeichers immer an der echten Uhr messen; `now` legt nur Zeitfenster und Zuschnitt fest
    const hit = cached(id, p, range, ttlSec * 1000, Date.now());
    if (hit) return hit;
  }
  const window: Window = windowFor(range);
  const token = p.windowed ? window : range;
  const key = `${id}|${p.sourceId}|${token}`;
  let job = inflight.get(key);
  if (!job) {
    job = p.fetch({ range, window, from: windowStart(window, now), now, ttlSec: opts.fresh ? 0 : ttlSec, fresh: !!opts.fresh })
      .then((data) => { cache.set(key, { at: Date.now(), data }); return data; })
      .finally(() => inflight.delete(key));
    inflight.set(key, job);
  }
  return waitFor(job, opts.signal);
}

/* ── Verzögerung ──────────────────────────────────────────────────────── */
function ageText(minutes: number): Bi {
  if (minutes < 1) return { de: 'laufender Zeitraum', en: 'current period' };
  if (minutes < 120) return { de: `vor ${minutes} min`, en: `${minutes} min ago` };
  const h = Math.round(minutes / 60);
  if (h < 48) return { de: `vor ${h} h`, en: `${h} h ago` };
  const d = Math.round(minutes / 1440);
  return { de: `vor ${d} Tagen`, en: `${d} days ago` };
}

export function delayInfo(def: SeriesDef, data: Fetched | null, now = Date.now()): DelayInfo {
  const latest = data ? currentPoint(data.points, now) : null;
  const res = data?.resolution ?? def.frequency;
  const ageMinutes = latest ? Math.max(0, Math.round((now - periodEnd(latest.t, res)) / MINUTE)) : null;
  const label = latest ? periodLabel(latest, res) : null;
  const age = ageMinutes != null ? ageText(ageMinutes) : null;
  const staleReason = data?.staleReason ? { kind: data.staleReason.kind as FailKind, message: data.staleReason.message } : undefined;
  return {
    nominal: def.delay, updates: def.updates, latestPeriod: latest?.period ?? null, latestAt: latest?.t ?? null, ageMinutes,
    status: label && age
      ? { de: `Letzter Wert: ${label} (Ende des Zeitraums ${age.de})`, en: `Latest value: ${label} (end of period ${age.en})` }
      : data ? { de: 'Kein Ist-Wert vorhanden', en: 'No actual value available' } : { de: 'Noch nicht abgerufen', en: 'Not requested yet' },
    providerUpdatedAt: data?.providerUpdatedAt ?? null, fetchedAt: data?.fetchedAt ?? null, stale: data?.stale ?? false, staleReason,
  };
}

/* ── Abruf ────────────────────────────────────────────────────────────── */
export interface SeriesOptions { signal?: AbortSignal; fresh?: boolean; now?: number }

function unavailable(def: SeriesDef, range: Range): SeriesResult {
  return {
    id: def.id, status: 'unavailable', range, points: [], resolution: def.frequency, unit: def.unitLabel ? tr(def.unitLabel.de, def.unitLabel.en) : def.unit,
    latest: null, change: null, rangeChange: null, missing: [], delay: delayInfo(def, null), source: null, unofficial: false,
    reason: def.reason, fallbackFrom: [],
  };
}

/** Werte einer Reihe im Zeitraum. Wirft `RangeError` bei unbekannter Reihe oder unpassendem Zeitraum, `SourceError` bei Abruffehlern. */
export async function series(id: string, range: Range, opts: SeriesOptions = {}): Promise<SeriesResult> {
  const def = seriesDef(id);
  if (!def) throw new RangeError(`Unbekannte Reihe: ${id}`);
  if (def.availability === 'unavailable') return unavailable(def, range);
  const allowed = rangesFor(id);
  if (!allowed.includes(range)) throw new RangeError(`Zeitraum ${range} passt nicht zur Reihe ${id} (möglich: ${allowed.join(', ')})`);

  const now = opts.now ?? Date.now();
  const candidates = (PROVIDERS[id] ?? []).filter((p) => !p.ranges || p.ranges.includes(range));
  if (!candidates.length) throw new RangeError(`Keine Quelle für ${id} im Zeitraum ${range}`);
  const fallbackFrom: SeriesResult['fallbackFrom'] = [];
  let firstError: SourceError | null = null;

  for (const [n, p] of candidates.entries()) {
    // Abgeschaltete Quellen und fehlende Schlüssel überspringen, solange noch eine andere Quelle folgt
    const later = candidates.slice(n + 1).some((q) => sourceUsable(q.sourceId));
    if (!sourceUsable(p.sourceId) && (later || firstError)) {
      fallbackFrom.push({ sourceId: p.sourceId, kind: 'skipped', message: tr('abgeschaltet oder ohne Schlüssel', 'switched off or without key') });
      continue;
    }
    let data: Fetched;
    try {
      data = await load(id, p, range, def, now, opts);
    } catch (e) {
      if (isAbort(e)) throw e;
      const err = toSourceError(e, p.sourceId);
      firstError ??= err;
      fallbackFrom.push({ sourceId: p.sourceId, kind: err.kind, message: err.message });
      continue;
    }
    const points = filterRange(data.points, range, now);
    return {
      id, status: points.length ? 'ok' : 'empty', range, points, resolution: data.resolution,
      unit: def.unitLabel ? tr(def.unitLabel.de, def.unitLabel.en) : def.unit,
      latest: currentPoint(data.points, now),
      change: previousChange(data.points, data.resolution, { rate: def.rate, missing: data.missing, now }),
      rangeChange: rangeChange(points, data.resolution, { rate: def.rate, now }),
      missing: missingInRange(data.missing, points),
      delay: delayInfo(def, data, now), source: credit(data.sourceId ?? p.sourceId), unofficial: false, fallbackFrom,
    };
  }
  throw firstError ?? new SourceError('disabled', candidates[0].sourceId, tr('Keine Quelle dieser Reihe ist nutzbar.', 'No source of this series is usable.'));
}

/* ── Hook für die Oberfläche ──────────────────────────────────────────── */
export type SeriesViewStatus = 'idle' | 'loading' | 'ok' | 'empty' | 'unavailable' | 'missing_secret' | 'error';
export interface SeriesView {
  status: SeriesViewStatus;
  result: SeriesResult | null;
  /** Abruf fehlgeschlagen; bei `missing_secret` fehlt der Schlüssel (Einrichtungsdialog) */
  error: SourceError | null;
  refresh: () => void;
}

/** Lädt eine Reihe und lädt im Rhythmus ihrer Frequenz nach, solange die Komponente sichtbar ist */
export function useSeries(id: string | null, range: Range): SeriesView {
  const [state, setState] = useState<Omit<SeriesView, 'refresh'>>({ status: id ? 'loading' : 'idle', result: null, error: null });
  const [version, setVersion] = useState(0);
  // „Neu laden" umgeht den Zwischenspeicher nur für den ausgelösten Lauf
  const fresh = useRef(false);
  const refresh = useCallback(() => { fresh.current = true; setVersion((v) => v + 1); }, []);

  useEffect(() => {
    if (!id) { setState({ status: 'idle', result: null, error: null }); return; }
    const controller = new AbortController();
    const same = (r: SeriesResult | null) => r?.id === id && r.range === range;
    setState((s) => ({ status: same(s.result) ? s.status : 'loading', result: same(s.result) ? s.result : null, error: null }));
    const wantFresh = fresh.current;
    fresh.current = false;
    series(id, range, { signal: controller.signal, fresh: wantFresh }).then(
      (result) => setState({ status: result.status, result, error: null }),
      (e) => {
        if (isAbort(e)) return;
        const error = e instanceof SourceError ? e : toSourceError(e, seriesDef(id)?.sources[0] ?? id);
        setState((s) => ({ status: error.kind === 'missing_secret' ? 'missing_secret' : 'error', result: same(s.result) ? s.result : null, error }));
      },
    );
    return () => controller.abort();
  }, [id, range, version]);

  useEffect(() => {
    const def = id ? seriesDef(id) : null;
    if (!def || def.availability === 'unavailable') return;
    const timer = setInterval(() => setVersion((v) => v + 1), TTL_SEC[def.frequency] * 1000);
    return () => clearInterval(timer);
  }, [id]);

  return { ...state, refresh };
}

/** Katalog mit den möglichen Zeiträumen je Reihe */
export const catalog = () => SERIES.map((def) => ({ def, ranges: rangesFor(def.id), availability: availabilityNow(def.id) }));
