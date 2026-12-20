/**
 * Zentraler Lagebestand des Flugradars. Alle Flugzeug-Ebenen teilen sich einen Abruf je Intervall und Bereich:
 * - Abgerufen wird nur aus der Ladefunktion einer aktiven Ebene; deren Laufzeit lädt nur bei sichtbarer Karte (`trafficGate`).
 * - Deckt der letzte Abruf den Ausschnitt noch ab und ist jünger als das Intervall, wird er wiederverwendet.
 * - Gleichzeitige Ladevorgänge warten auf denselben Abruf; er bricht erst ab, wenn alle Wartenden abbrechen.
 * - Bodenfahrzeuge, Bodenstationen und zu alte Positionen kommen nicht in den Bestand.
 * - Militärisch gekennzeichnete Flugzeuge stehen getrennt in `military` (nie in den zivilen Ebenen); die Ebene
 *   „Militärluftfahrt" führt sie mit dem weltweiten Militärabruf zusammen (`military.ts`).
 */
import { useMemo } from 'react';
import { create } from 'zustand';
import { tr } from '@/core/i18n';
import { getQuota, useQuota } from '@/core/quota';
import { useSetting } from '@/core/settings';
import { isAbort, SourceError, toSourceError, type SourceResult } from '@/core/source';
import { useMap } from '@/core/store';
import type { BBox, Bi } from '@/core/types';
import { fetchAdsbLol, fetchOpenSky } from '@/sources/aviation.source';
import { areaCovers, areaFor, areaKey } from './area';
import { distanceNm } from './geo';
import { aviationIntervalSec, currentProvider } from './budget';
import { isSurface } from './classify';
import { MAX_POSITION_AGE_SEC, RETAIN_SEC } from './interpolate';
import { filterAircraft, type AircraftQuery } from './search';
import { recordPositions } from './track';
import type { Aircraft, AircraftSnapshot, AviationProvider, FeedCounts, QueryArea } from './types';

/** Ebenen, deren Ladefunktion Flugzeuge im Kartenausschnitt abruft (Militärluftfahrt hat einen eigenen, weltweiten Abruf) */
export const TRAFFIC_LAYERS = ['aviation-live', 'aviation-passenger', 'aviation-cargo', 'aviation-helicopters', 'aviation-ga', 'aviation-drones', 'aviation-density'] as const;

const EMPTY_COUNTS: FeedCounts = { received: 0, shown: 0, military: 0, noPosition: 0, outdated: 0, surface: 0, ground: 0, retained: 0 };

export interface FeedState {
  provider: AviationProvider;
  /** zivile Ziele mit Position, auch am Boden und fortgeschriebene */
  aircraft: Aircraft[];
  /** militärisch gekennzeichnete Ziele derselben Antwort mit Position (ohne Fortschreibung fehlender Ziele) */
  military: Aircraft[];
  area: QueryArea | null;
  fetchedAt: number | null;
  reportedAt: number | null;
  stale: boolean;
  error: SourceError | null;
  errorAt: number | null;
  loading: boolean;
  /** zuletzt angeforderter Bereich war zu groß; nichts abgerufen */
  tooLarge: QueryArea | null;
  counts: FeedCounts;
}

const INITIAL: FeedState = {
  provider: 'adsblol', aircraft: [], military: [], area: null, fetchedAt: null, reportedAt: null, stale: false, error: null, errorAt: null,
  loading: false, tooLarge: null, counts: EMPTY_COUNTS,
};
export const useFeed = create<FeedState>(() => INITIAL);

/** Für Tests */
export const resetFeed = () => useFeed.setState(INITIAL, true);

/* ── Filter einer Antwort ─────────────────────────────────────────────── */
/** Brauchbares Ziel: kein Bodenfahrzeug und keine Bodenstation, mit Position, höchstens 60 s alt. Zählt, was wegfällt. */
export function usable(a: Aircraft, counts: Pick<FeedCounts, 'surface' | 'noPosition' | 'outdated'>): boolean {
  if (isSurface(a.category, a.typeCode)) { counts.surface++; return false; }
  if (a.lat == null || a.lon == null) { counts.noPosition++; return false; }
  if ((a.seenPosSec ?? 0) > MAX_POSITION_AGE_SEC) { counts.outdated++; return false; }
  return true;
}

/** Je Kennung die jüngste Position */
export function newestByHex(list: Iterable<Aircraft>, into = new Map<string, Aircraft>()): Map<string, Aircraft> {
  for (const a of list) {
    const twin = into.get(a.hex);
    if (!twin || (a.positionAt ?? 0) > (twin.positionAt ?? 0)) into.set(a.hex, a);
  }
  return into;
}

/**
 * Trennt militärisch gekennzeichnete Flugzeuge (`dbFlags` Bit 1) in `military` ab und entfernt Bodenfahrzeuge und
 * -stationen, Ziele ohne Position und Positionen älter als 60 s. Ziele der vorigen Antwort, die jetzt fehlen, bleiben
 * höchstens `RETAIN_SEC` nach ihrer letzten Meldung als geschätzt stehen, sofern sie im neuen Abfragebereich liegen.
 */
export function screen(snapshot: AircraftSnapshot, previous: Aircraft[] = [], area?: QueryArea | null): { aircraft: Aircraft[]; military: Aircraft[]; counts: FeedCounts } {
  const counts: FeedCounts = { ...EMPTY_COUNTS, received: snapshot.aircraft.length };
  const civil: Aircraft[] = [];
  const mil: Aircraft[] = [];
  const seen = new Set<string>();
  for (const a of snapshot.aircraft) {
    seen.add(a.hex);
    if (a.military) { counts.military++; if (usable(a, { surface: 0, noPosition: 0, outdated: 0 })) mil.push(a); continue; }
    if (usable(a, counts)) civil.push(a);
  }
  const byHex = newestByHex(civil);
  for (const old of previous) {
    if (seen.has(old.hex) || old.sourceId !== snapshot.provider || old.positionAt == null || old.lat == null || old.lon == null) continue;
    if (snapshot.reportedAt - old.positionAt > RETAIN_SEC * 1000) continue;
    if (area && !insideArea(area, old.lat, old.lon)) continue;
    byHex.set(old.hex, { ...old, estimated: true, fetchedAt: snapshot.fetchedAt });
    counts.retained++;
  }
  const aircraft = [...byHex.values()];
  counts.ground = aircraft.filter((a) => a.onGround).length;
  counts.shown = aircraft.length;
  return { aircraft, military: [...newestByHex(mil).values()], counts };
}

/** Liegt der Punkt im Abfragebereich (Kreis bei adsb.lol, Rechteck bei OpenSky)? */
export function insideArea(area: QueryArea, lat: number, lon: number): boolean {
  if (area.provider === 'opensky' && area.bbox) {
    const [w, s, e, n] = area.bbox;
    return lat >= s && lat <= n && lon >= w && lon <= e;
  }
  return distanceNm(area.lat, area.lon, lat, lon) <= area.radiusNm;
}

/* ── Abruf ────────────────────────────────────────────────────────────── */
const aborted = () => new DOMException('Aborted', 'AbortError');

interface Pending { promise: Promise<Aircraft[]>; controller: AbortController; waiters: number }
const pending = new Map<string, Pending>();

/**
 * Wartet auf einen gemeinsamen Abruf. Der Abruf bricht erst ab, wenn alle Wartenden abgebrochen haben.
 * Auch für den Militärabruf (`military.ts`); die Schlüssel tragen dort ein eigenes Präfix.
 */
export function join(key: string, start: (signal: AbortSignal) => Promise<Aircraft[]>, signal?: AbortSignal): Promise<Aircraft[]> {
  let entry = pending.get(key);
  if (!entry) {
    const controller = new AbortController();
    const created: Pending = { controller, waiters: 0, promise: Promise.resolve([]) };
    created.promise = start(controller.signal).finally(() => { if (pending.get(key) === created) pending.delete(key); });
    pending.set(key, (entry = created));
  }
  const e = entry;
  e.waiters++;
  return new Promise<Aircraft[]>((resolve, reject) => {
    let done = false;
    const leave = () => {
      if (done) return false;
      done = true;
      e.waiters--;
      signal?.removeEventListener('abort', onAbort);
      return true;
    };
    const onAbort = () => {
      if (!leave()) return;
      if (e.waiters <= 0) e.controller.abort();
      reject(aborted());
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    e.promise.then((v) => { if (leave()) resolve(v); }, (err) => { if (leave()) reject(err); });
  });
}

function ingest(res: SourceResult<AircraftSnapshot>, area: QueryArea): Aircraft[] {
  const prev = useFeed.getState();
  const { aircraft, military, counts } = screen(res.data, prev.provider === area.provider ? prev.aircraft : [], area);
  useFeed.setState({
    provider: area.provider, aircraft, military, area, fetchedAt: res.fetchedAt, reportedAt: res.data.reportedAt, stale: res.stale,
    error: null, errorAt: null, tooLarge: null, counts,
  });
  if (!res.stale) recordPositions([...aircraft.filter((a) => !a.estimated), ...military]);
  return aircraft;
}

async function fetchArea(area: QueryArea, signal: AbortSignal): Promise<Aircraft[]> {
  useFeed.setState({ loading: true });
  try {
    // Der Kern hält die Antwort knapp ein Intervall: Weitere Fenster und Ebenen bekommen sie ohne neuen Abruf
    const cacheTtlSec = Math.max(1, Math.floor(aviationIntervalSec() * 0.8));
    const res = area.provider === 'opensky' ? await fetchOpenSky(area, { signal, cacheTtlSec }) : await fetchAdsbLol(area, { signal, cacheTtlSec });
    return ingest(res, area);
  } catch (e) {
    if (!isAbort(e)) useFeed.setState({ error: toSourceError(e, area.provider), errorAt: Date.now() });
    throw e;
  } finally {
    useFeed.setState({ loading: false });
  }
}

export function tooLargeError(area: QueryArea): SourceError {
  return new SourceError('http', area.provider, area.note ? tr(area.note.de, area.note.en) : tr('Ausschnitt zu groß.', 'View too large.'));
}

/**
 * Flugzeuge für den Ausschnitt. Ruft nur ab, wenn kein passender, frischer Stand vorliegt. Ein zu großer Ausschnitt
 * wird nie abgefragt (Fehler mit Begründung); das Kontingent prüft `fetchSource` (Fehlerart `quota`).
 */
export async function loadTraffic(ctx: { bbox: BBox; signal?: AbortSignal }, now = Date.now()): Promise<Aircraft[]> {
  const provider = currentProvider();
  const area = areaFor(provider, ctx.bbox);
  if (area.tooLarge) {
    useFeed.setState({ tooLarge: area });
    throw tooLargeError(area);
  }
  const s = useFeed.getState();
  if (s.tooLarge) useFeed.setState({ tooLarge: null });
  const fresh = s.provider === provider && s.area && s.fetchedAt != null && !s.stale && !s.error
    && now - s.fetchedAt < aviationIntervalSec() * 900 && areaCovers(s.area, ctx.bbox);
  if (fresh) return s.aircraft;
  return join(areaKey(area), (signal) => fetchArea(area, signal), ctx.signal);
}

/* ── Zustand für die Oberfläche ───────────────────────────────────────── */
/**
 * off: keine Flugzeug-Ebene aktiv · hidden: Karte nicht sichtbar, es wird nichts abgerufen · too-large: Ausschnitt zu groß ·
 * loading · ok · empty: Abruf erfolgreich, keine Flugzeuge · error: Abruf fehlgeschlagen · quota: Tageskontingent verbraucht ·
 * rate-limited: kurze Pause des Anbieters · blocked: Quelle aus, Schlüssel fehlt oder Sperrseite
 */
export type FeedStatus = 'off' | 'hidden' | 'too-large' | 'loading' | 'ok' | 'empty' | 'error' | 'quota' | 'rate-limited' | 'blocked';

export function feedStatus(p: { active: boolean; mapReady: boolean; tooLarge: boolean; exhausted: boolean; state: Pick<FeedState, 'error' | 'fetchedAt' | 'aircraft'> }, now = Date.now()): FeedStatus {
  if (!p.active) return 'off';
  if (!p.mapReady) return 'hidden';
  if (p.tooLarge) return 'too-large';
  const e = p.state.error;
  if (p.exhausted || e?.kind === 'quota') return 'quota';
  if (e?.kind === 'rate_limited') return e.retryAt && e.retryAt - now > 15 * 60_000 ? 'quota' : 'rate-limited';
  if (e && ['blocked', 'disabled', 'missing_secret'].includes(e.kind)) return 'blocked';
  if (e) return 'error';
  if (p.state.fetchedAt == null) return 'loading';
  return p.state.aircraft.length ? 'ok' : 'empty';
}

export function statusNote(status: FeedStatus, p: { area?: QueryArea | null; error?: SourceError | null; resetsAt?: number | null }): Bi | null {
  const at = (t: number | null | undefined) => (t ? new Date(t).toISOString().slice(11, 16) : null);
  switch (status) {
    case 'off': return { de: 'Keine Flugzeug-Ebene aktiv.', en: 'No aircraft layer active.' };
    case 'hidden': return { de: 'Karte nicht sichtbar: Es wird nichts abgerufen, das Tageskontingent bleibt erhalten.', en: 'Map not visible: nothing is requested, the daily quota is kept.' };
    case 'too-large': return p.area?.note ?? { de: 'Ausschnitt zu groß.', en: 'View too large.' };
    case 'quota': {
      const t = at(p.resetsAt ?? p.error?.retryAt);
      return {
        de: `Tageskontingent verbraucht. Keine weiteren Abrufe${t ? ` bis ${t} UTC` : ''}.`,
        en: `Daily quota used up. No further requests${t ? ` until ${t} UTC` : ''}.`,
      };
    }
    case 'rate-limited': return { de: 'Der Anbieter verlangt eine kurze Pause.', en: 'The provider asks for a short pause.' };
    case 'empty': return { de: 'Abruf erfolgreich, keine Flugzeuge im Bereich.', en: 'Request succeeded, no aircraft in the area.' };
    case 'error': case 'blocked': return p.error ? { de: p.error.message, en: p.error.message } : null;
    default: return null;
  }
}

export interface AircraftView {
  status: FeedStatus;
  note: Bi | null;
  /** nach `query` gefiltert */
  aircraft: Aircraft[];
  /** alle Ziele im Bestand */
  total: number;
  provider: AviationProvider;
  area: QueryArea | null;
  fetchedAt: number | null;
  reportedAt: number | null;
  stale: boolean;
  loading: boolean;
  error: SourceError | null;
  counts: FeedCounts;
}

/**
 * Flugzeuge für Listen, Suche und Statistik. Löst selbst keinen Abruf aus: Abgerufen wird nur für aktive Ebenen
 * (`setLayer('aviation-live', true)` aus `@/core/layer-runtime`).
 */
export function useAircraft(query: AircraftQuery = {}): AircraftView {
  const feed = useFeed();
  const active = useSetting('map.activeLayers');
  const showGround = useSetting('aviation.showGround');
  const ready = useMap((s) => s.ready);
  const bbox = useMap((s) => s.bbox);
  const provider = useSetting('aviation.provider') === 'opensky' ? 'opensky' : 'adsblol';
  const quota = useQuota(provider);
  const key = JSON.stringify(query);
  const viewBox = query.inView ? bbox : null;
  const aircraft = useMemo(
    () => filterAircraft(feed.aircraft, { ...query, includeGround: query.includeGround ?? showGround }, viewBox ?? undefined),
    // `key` steht für den Inhalt von `query`, das bei jedem Rendern neu sein darf
    [feed.aircraft, key, viewBox, showGround],
  );
  const isActive = active.some((id) => (TRAFFIC_LAYERS as readonly string[]).includes(id));
  // maßgeblich ist der aktuelle Ausschnitt, wie beim Sperrgrund der Ebenen
  const current = useMemo(() => areaFor(provider, bbox), [provider, bbox]);
  const status = feedStatus({ active: isActive, mapReady: ready, tooLarge: current.tooLarge, exhausted: quota.remaining === 0, state: feed });
  return {
    status, note: statusNote(status, { area: current, error: feed.error, resetsAt: quota.resetsAt }),
    aircraft, total: feed.aircraft.length, provider: feed.provider, area: feed.area, fetchedAt: feed.fetchedAt, reportedAt: feed.reportedAt,
    stale: feed.stale, loading: feed.loading, error: feed.error, counts: feed.counts,
  };
}

/** Ist das Kontingent der aktuellen Quelle aufgebraucht? */
export const quotaExhausted = () => getQuota(currentProvider()).remaining === 0;
