/**
 * Zentraler Lagebestand des Schiffsradars. Alle Schiffs-Ebenen teilen sich einen Abruf je Intervall:
 * - Abgerufen wird nur aus der Ladefunktion einer aktiven Ebene; deren Laufzeit lädt nur bei sichtbarer Karte und wenn der
 *   Ausschnitt native Daten haben kann (`vesselGate`).
 * - Ist der letzte Abruf jünger als das Intervall, wird er wiederverwendet; gleichzeitige Ladevorgänge warten auf denselben Abruf.
 * - Positionen und Stammdaten kommen getrennt (Stammdaten alle 15 min) und werden über die MMSI verbunden.
 * - Als militärisch gekennzeichnete Schiffe (AIS-Typ 35), Funkstellen ohne Schiff und zu alte Positionen kommen nicht in den Bestand.
 *   Ohne jede Stammdatenliste ließe sich der Militärfilter nicht anwenden: Dann scheitert der Abruf, statt ungefiltert zu zeigen.
 */
import { useMemo } from 'react';
import { create } from 'zustand';
import { useCustom, useSetting } from '@/core/settings';
import { isAbort, sourceInterval, toSourceError, useSource, type SourceError, type SourceResult } from '@/core/source';
import { useMap } from '@/core/store';
import type { BBox, Bi } from '@/core/types';
import { AIS_MIN_INTERVAL_SEC, aisIntervalSec, fetchVesselLocations, fetchVesselStatics, STATIC_TTL_SEC } from '@/sources/maritime.source';
import { isMoving, isVesselStation, shipType, stationKind, validPosition } from './ais';
import { coverageFor, inBox } from './coverage';
import { EMBED_SOURCE, embedConfig, type EmbedConfig } from './embed';
import { dropAfterSec, staleAfterSec } from './interpolate';
import { flagFromMmsi } from './mid';
import { AUTO_EMBED_KEY, currentProvider, MODE_AUTO_KEY, modeChoice, resolveMode, VESSEL_LAYERS } from './settings';
import { bboxTarget, VESSELFINDER_WINDOW, vesselFinderLink, type VesselFinderLink } from './vesselfinder';
import { recordPositions } from './track';
import type { Coverage, FeedCounts, LocationSnapshot, MaritimeMode, MaritimeProvider, Vessel, VesselCategory, VesselPosition, VesselStatic } from './types';

const SOURCE = 'digitraffic-ais' as const;
const EMPTY_COUNTS: FeedCounts = { received: 0, shown: 0, military: 0, nonVessel: 0, noPosition: 0, dropped: 0, outdated: 0, noStatic: 0 };

export interface FeedState {
  provider: MaritimeProvider;
  vessels: Vessel[];
  fetchedAt: number | null;
  reportedAt: number | null;
  stale: boolean;
  /** Stand der Stammdaten; `staticStale`: Abruf scheiterte, ältere Liste im Einsatz (`staticError` nennt den Grund) */
  staticAt: number | null;
  staticStale: boolean;
  staticError: SourceError | null;
  error: SourceError | null;
  errorAt: number | null;
  loading: boolean;
  counts: FeedCounts;
}

const INITIAL: FeedState = {
  provider: 'digitraffic', vessels: [], fetchedAt: null, reportedAt: null, stale: false, staticAt: null, staticStale: false, staticError: null,
  error: null, errorAt: null, loading: false, counts: EMPTY_COUNTS,
};
export const useFeed = create<FeedState>(() => INITIAL);

/** Wirksames Abrufintervall: Einstellung, darüber eine Vorgabe im Quellenmanager, nie unter 30 s */
export const maritimeIntervalSec = (): number => Math.max(AIS_MIN_INTERVAL_SEC, sourceInterval(SOURCE, aisIntervalSec()));

/* ── Sichten einer Antwort ────────────────────────────────────────────── */
function toVessel(p: VesselPosition, s: VesselStatic | null, now: number, fetchedAt: number, reportedAt: number | null): Vessel {
  const moving = isMoving(p.sogKt, p.navStatus);
  const ageSec = p.positionAt == null ? null : Math.max(0, (now - p.positionAt) / 1000);
  const type = s?.shipType ?? shipType(null);
  return {
    ...p, id: `${SOURCE}:${p.mmsi}`, sourceId: SOURCE, provider: 'digitraffic', station: stationKind(p.mmsi),
    name: s?.name ?? null, callSign: s?.callSign ?? null, imo: s?.imo ?? null, shipType: type, category: type.category,
    destination: s?.destination ?? null, eta: s?.eta ?? null, draughtM: s?.draughtM ?? null, draughtAtLeast: s?.draughtAtLeast ?? false,
    lengthM: s?.dimensions.lengthM ?? null, beamM: s?.dimensions.beamM ?? null,
    lengthAtLeast: s?.dimensions.lengthAtLeast ?? false, beamAtLeast: s?.dimensions.beamAtLeast ?? false,
    flag: flagFromMmsi(p.mmsi), hasStatic: !!s, staticAt: s?.updatedAt ?? null,
    moving, outdated: ageSec != null && ageSec > staleAfterSec(moving), ageSec, fetchedAt, reportedAt,
  };
}

/**
 * Filtert eine Antwort: militärisch gekennzeichnete Schiffe (Typ 35), Funkstellen ohne Schiff (Seezeichen, Notsender,
 * Küstenfunk, SAR-Flugzeuge), ungültige Positionen und Positionen jenseits der Frist fallen weg; ältere als die Kennzeichnungsfrist
 * bleiben als `outdated`. Je MMSI zählt die jüngste Position.
 */
export function screen(snapshot: LocationSnapshot, statics: ReadonlyMap<string, VesselStatic>, now = Date.now()): { vessels: Vessel[]; counts: FeedCounts } {
  const counts: FeedCounts = { ...EMPTY_COUNTS, received: snapshot.positions.length };
  const byMmsi = new Map<string, Vessel>();
  for (const p of snapshot.positions) {
    if (!isVesselStation(stationKind(p.mmsi))) { counts.nonVessel++; continue; }
    const s = statics.get(p.mmsi) ?? null;
    if (s?.shipType.category === 'military') { counts.military++; continue; }
    if (!validPosition(p.lat, p.lon)) { counts.noPosition++; continue; }
    const age = p.positionAt == null ? Infinity : (now - p.positionAt) / 1000;
    if (age > dropAfterSec(isMoving(p.sogKt, p.navStatus))) { counts.dropped++; continue; }
    const twin = byMmsi.get(p.mmsi);
    if (twin && (twin.positionAt ?? 0) >= (p.positionAt ?? 0)) continue;
    byMmsi.set(p.mmsi, toVessel(p, s, now, snapshot.fetchedAt, snapshot.reportedAt));
  }
  const vessels = [...byMmsi.values()];
  counts.shown = vessels.length;
  counts.outdated = vessels.filter((v) => v.outdated).length;
  counts.noStatic = vessels.filter((v) => !v.hasStatic).length;
  return { vessels, counts };
}

/* ── Stammdaten ───────────────────────────────────────────────────────── */
interface StaticIndex { byMmsi: Map<string, VesselStatic>; fetchedAt: number; at: number }
let statics: StaticIndex | null = null;

export interface StaticLookup { byMmsi: ReadonlyMap<string, VesselStatic>; fetchedAt: number; stale: boolean; error: SourceError | null }

/** Stammdaten aller Schiffe, höchstens alle 15 min neu. Scheitert der Abruf, bleibt die ältere Liste (gekennzeichnet). */
export async function staticIndex(signal?: AbortSignal, now = Date.now()): Promise<StaticLookup> {
  if (statics && now - statics.at < STATIC_TTL_SEC * 1000) return { byMmsi: statics.byMmsi, fetchedAt: statics.fetchedAt, stale: false, error: null };
  try {
    const res = await fetchVesselStatics({ signal });
    statics = { byMmsi: new Map(res.data.map((s) => [s.mmsi, s])), fetchedAt: res.fetchedAt, at: now };
    return { byMmsi: statics.byMmsi, fetchedAt: res.fetchedAt, stale: res.stale, error: null };
  } catch (e) {
    if (isAbort(e) || !statics) throw e;
    return { byMmsi: statics.byMmsi, fetchedAt: statics.fetchedAt, stale: true, error: toSourceError(e, SOURCE) };
  }
}
/** Stammdaten eines Schiffs aus der zuletzt geladenen Liste, ohne Abruf */
export const cachedStatic = (mmsi: string): VesselStatic | null => statics?.byMmsi.get(mmsi) ?? null;

/* ── Abruf ────────────────────────────────────────────────────────────── */
const aborted = () => new DOMException('Aborted', 'AbortError');

interface Pending { promise: Promise<Vessel[]>; controller: AbortController; waiters: number }
const pending = new Map<string, Pending>();

/** Wartet auf einen gemeinsamen Abruf. Er bricht erst ab, wenn alle Wartenden abgebrochen haben. */
function join(key: string, start: (signal: AbortSignal) => Promise<Vessel[]>, signal?: AbortSignal): Promise<Vessel[]> {
  let entry = pending.get(key);
  if (!entry) {
    const controller = new AbortController();
    const created: Pending = { controller, waiters: 0, promise: Promise.resolve([]) };
    created.promise = start(controller.signal).finally(() => { if (pending.get(key) === created) pending.delete(key); });
    created.promise.catch(() => {}); // Fehler bekommen die Wartenden; ohne Wartende kein unbehandelter Fehler
    pending.set(key, (entry = created));
  }
  const e = entry;
  e.waiters++;
  return new Promise<Vessel[]>((resolve, reject) => {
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

function ingest(res: SourceResult<LocationSnapshot>, st: StaticLookup): Vessel[] {
  const { vessels, counts } = screen(res.data, st.byMmsi);
  useFeed.setState({
    provider: 'digitraffic', vessels, fetchedAt: res.fetchedAt, reportedAt: res.data.reportedAt, stale: res.stale,
    staticAt: st.fetchedAt, staticStale: st.stale, staticError: st.error, error: null, errorAt: null, counts,
  });
  if (!res.stale) recordPositions(vessels);
  return vessels;
}

async function fetchFeed(signal: AbortSignal): Promise<Vessel[]> {
  useFeed.setState({ loading: true });
  try {
    // Der Kern hält die Antwort knapp ein Intervall: weitere Fenster bekommen sie ohne neuen Abruf
    const cacheTtlSec = Math.max(1, Math.floor(maritimeIntervalSec() * 0.8));
    const [locations, st] = await Promise.all([fetchVesselLocations({ signal, cacheTtlSec }), staticIndex(signal)]);
    return ingest(locations, st);
  } catch (e) {
    if (!isAbort(e)) useFeed.setState({ error: toSourceError(e, SOURCE), errorAt: Date.now() });
    throw e;
  } finally {
    useFeed.setState({ loading: false });
  }
}

/** Schiffe des Anbieters. Ruft nur ab, wenn kein frischer Stand vorliegt; Kontingent und Sperren prüft `fetchSource`. */
export async function loadVessels(ctx: { signal?: AbortSignal } = {}, now = Date.now()): Promise<Vessel[]> {
  const s = useFeed.getState();
  const fresh = s.fetchedAt != null && !s.stale && !s.error && now - s.fetchedAt < maritimeIntervalSec() * 900;
  if (fresh) return s.vessels;
  return join(currentProvider(), (signal) => fetchFeed(signal), ctx.signal);
}

/* ── Filter, Suche, Statistik ─────────────────────────────────────────── */
export interface VesselQuery {
  /** Name, MMSI, IMO, Rufzeichen oder Zielhafen */
  text?: string;
  categories?: VesselCategory[];
  inView?: boolean;
  movingOnly?: boolean;
  /** veraltete Positionen weglassen */
  hideOutdated?: boolean;
}

export function matchesText(v: Vessel, text: string): boolean {
  const q = text.trim().toUpperCase();
  if (!q) return true;
  return [v.name, v.mmsi, v.imo, v.callSign, v.destination].some((f) => f != null && f.toUpperCase().includes(q));
}

export function filterVessels(list: Vessel[], q: VesselQuery = {}, bbox?: BBox): Vessel[] {
  const cats = q.categories?.length ? new Set(q.categories) : null;
  return list.filter((v) => (!cats || cats.has(v.category)) && (!q.movingOnly || v.moving) && (!q.hideOutdated || !v.outdated)
    && (!q.text || matchesText(v, q.text)) && (!bbox || (v.lat != null && v.lon != null && inBox(bbox, v.lat, v.lon))));
}

export interface VesselStats {
  total: number;
  moving: number;
  anchored: number;
  moored: number;
  outdated: number;
  byCategory: Partial<Record<VesselCategory, number>>;
  /** häufigste abgeleitete Flaggenstaaten (ISO-Code oder MID) */
  flags: { key: string; name: Bi; count: number }[];
  /** mittlere Fahrt der Schiffe in Fahrt */
  avgSpeedKt: number | null;
}

export function vesselStats(list: Vessel[]): VesselStats {
  const byCategory: Partial<Record<VesselCategory, number>> = {};
  const flags = new Map<string, { name: Bi; count: number }>();
  let speed = 0, moving = 0;
  for (const v of list) {
    byCategory[v.category] = (byCategory[v.category] ?? 0) + 1;
    if (v.moving && v.sogKt != null) { speed += v.sogKt; moving++; }
    if (v.flag) {
      const key = v.flag.iso2 ?? v.flag.mid;
      const f = flags.get(key);
      if (f) f.count++; else flags.set(key, { name: v.flag.name, count: 1 });
    }
  }
  return {
    total: list.length, moving: list.filter((v) => v.moving).length, anchored: list.filter((v) => v.navStatus?.code === 1).length,
    moored: list.filter((v) => v.navStatus?.code === 5).length, outdated: list.filter((v) => v.outdated).length, byCategory,
    flags: [...flags].map(([key, f]) => ({ key, ...f })).sort((a, b) => b.count - a.count).slice(0, 10),
    avgSpeedKt: moving ? Math.round((speed / moving) * 10) / 10 : null,
  };
}

/* ── Zustand für die Oberfläche ───────────────────────────────────────── */
/**
 * off: keine Schiffs-Ebene aktiv · hidden: Karte nicht sichtbar, es wird nichts abgerufen · no-coverage: keine nativen Daten im
 * Ausschnitt (→ Einbettung) · loading · ok · empty: Abruf erfolgreich, keine Schiffe · error: Abruf fehlgeschlagen ·
 * rate-limited: Pause des Anbieters · blocked: Quelle aus, gesperrt oder Schlüssel fehlt
 */
export type FeedStatus = 'off' | 'hidden' | 'no-coverage' | 'loading' | 'ok' | 'empty' | 'error' | 'rate-limited' | 'blocked';

export function feedStatus(p: { active: boolean; mapReady: boolean; coverage: Coverage; state: Pick<FeedState, 'error' | 'fetchedAt'>; count: number }): FeedStatus {
  if (!p.active) return 'off';
  if (!p.mapReady) return 'hidden';
  if (p.coverage.native === 'none') return 'no-coverage';
  const e = p.state.error;
  if (e?.kind === 'rate_limited' || e?.kind === 'quota') return 'rate-limited';
  if (e && ['blocked', 'disabled', 'missing_secret'].includes(e.kind)) return 'blocked';
  if (e) return 'error';
  if (p.state.fetchedAt == null) return 'loading';
  return p.count ? 'ok' : 'empty';
}

export function statusNote(status: FeedStatus, p: { coverage: Coverage; error?: SourceError | null; inView?: boolean }): Bi | null {
  switch (status) {
    case 'off': return { de: 'Keine Schiffs-Ebene aktiv.', en: 'No vessel layer active.' };
    case 'hidden': return { de: 'Karte nicht sichtbar: Es wird nichts abgerufen.', en: 'Map not visible: nothing is requested.' };
    case 'no-coverage': return p.coverage.note;
    case 'rate-limited': return { de: 'Der Anbieter verlangt eine Pause.', en: 'The provider asks for a pause.' };
    case 'empty': return p.inView
      ? { de: 'Abruf erfolgreich, im Ausschnitt meldet der Anbieter keine Schiffe.', en: 'Request succeeded, the provider reports no ships in this view.' }
      : { de: 'Abruf erfolgreich, der Anbieter meldet keine Schiffe.', en: 'Request succeeded, the provider reports no ships.' };
    case 'error': case 'blocked': return p.error ? { de: p.error.message, en: p.error.message } : null;
    case 'ok': return p.coverage.native === 'partial' ? p.coverage.note : null;
    default: return null;
  }
}

export interface VesselView {
  status: FeedStatus;
  note: Bi | null;
  /** wirksame Betriebsart für den Ausschnitt; `choice` ist die Wahl des Nutzers (auto folgt der Abdeckung) */
  mode: MaritimeMode;
  choice: 'auto' | MaritimeMode;
  coverage: Coverage;
  /** Parameter der Einbettung, wenn sie die wirksame Betriebsart ist */
  embed: EmbedConfig | null;
  /**
   * Karte von VesselFinder im eigenen Fenster für diesen Ausschnitt (vorgeschlagene Region, sonst Kartenmitte), wenn native
   * Daten ganz oder teilweise fehlen; sonst null. Öffnen mit `openVesselFinder(liveWindow.region ?? liveWindow.center)`.
   */
  liveWindow: VesselFinderLink | null;
  /** nach `query` gefiltert */
  vessels: Vessel[];
  /** alle Schiffe im Bestand */
  total: number;
  /** Schiffe im Ausschnitt, ohne Filter */
  inViewTotal: number;
  provider: MaritimeProvider;
  fetchedAt: number | null;
  reportedAt: number | null;
  stale: boolean;
  staticAt: number | null;
  staticStale: boolean;
  loading: boolean;
  error: SourceError | null;
  counts: FeedCounts;
  attribution: string;
}

export const ATTRIBUTION = 'Quelle: Fintraffic / digitraffic.fi, Lizenz CC BY 4.0';

/**
 * Schiffe, Abdeckung und Betriebsart für Radar, Listen und Statistik. Löst selbst keinen Abruf aus: Abgerufen wird nur für
 * aktive Ebenen (`setLayer('maritime-live', true)` aus `@/core/layer-runtime`).
 */
export function useVessels(query: VesselQuery = {}): VesselView {
  const feed = useFeed();
  const active = useSetting('map.activeLayers');
  const ready = useMap((s) => s.ready);
  const bbox = useMap((s) => s.bbox);
  // Betriebsart, Region und Zustimmung: Änderungen sollen neu rendern
  const modeSetting = useSetting('maritime.mode');
  const regionSetting = useSetting('maritime.embedRegion');
  const consent = useSetting('privacy.embedConsent');
  const auto = useCustom<boolean>(MODE_AUTO_KEY, true);
  const autoEmbedOn = useCustom<boolean>(AUTO_EMBED_KEY, false);
  const embedSource = useSource(EMBED_SOURCE)?.enabled;
  const windowSource = useSource(VESSELFINDER_WINDOW.sourceId)?.enabled;
  const key = JSON.stringify(query);
  // `key` steht für den Inhalt von `query`, das bei jedem Rendern neu sein darf
  const vessels = useMemo(() => filterVessels(feed.vessels, query, query.inView ? bbox : undefined), [feed.vessels, key, bbox]);
  const inViewTotal = useMemo(() => filterVessels(feed.vessels, {}, bbox).length, [feed.vessels, bbox]);
  const coverage = useMemo(() => coverageFor(bbox, currentProvider()), [bbox]);
  const choice = modeChoice();
  const mode = resolveMode(bbox);
  const embed = useMemo(() => (mode === 'embed' ? embedConfig() : null), [mode, bbox, modeSetting, regionSetting, consent, auto, autoEmbedOn, embedSource]);
  const liveWindow = useMemo(
    () => (coverage.native === 'full' ? null : vesselFinderLink(coverage.embedRegion ?? bboxTarget(bbox))),
    [coverage, bbox, windowSource],
  );
  const isActive = active.some((id) => (VESSEL_LAYERS as readonly string[]).includes(id));
  const status = feedStatus({ active: isActive, mapReady: ready, coverage, state: feed, count: query.inView ? inViewTotal : feed.vessels.length });
  return {
    status, note: statusNote(status, { coverage, error: feed.error, inView: query.inView }), mode, choice, coverage, embed, liveWindow,
    vessels, total: feed.vessels.length, inViewTotal, provider: feed.provider, fetchedAt: feed.fetchedAt, reportedAt: feed.reportedAt,
    stale: feed.stale, staticAt: feed.staticAt, staticStale: feed.staticStale, loading: feed.loading, error: feed.error, counts: feed.counts,
    attribution: ATTRIBUTION,
  };
}

/** Ein Schiff aus dem Bestand (für den Inspektor), folgt neuen Abrufen */
export const useVesselByMmsi = (mmsi: string | null | undefined): Vessel | null =>
  useFeed((s) => (mmsi ? s.vessels.find((v) => v.mmsi === mmsi) ?? null : null));
export const getVessel = (mmsi: string): Vessel | null => useFeed.getState().vessels.find((v) => v.mmsi === mmsi) ?? null;

/** Für Tests */
export function resetFeed() {
  useFeed.setState(INITIAL, true);
  statics = null;
  pending.clear();
}
