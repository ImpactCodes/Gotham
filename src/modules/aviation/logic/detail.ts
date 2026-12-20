/**
 * Alles für den Aircraft Inspector (Anforderung 14): Live-Telemetrie aus dem Bestand, Stammdaten (adsbdb, ersatzweise
 * hexdb), Route zum Rufzeichen, gespeicherter Verlauf mit Höhen- und Geschwindigkeitsprofil, Quellen und Lizenzen.
 * „Keine Treffer" (`status: 'none'`) und „Abruf fehlgeschlagen" (`status: 'error'`) bleiben getrennt.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { registry } from '@/core/registry-store';
import { isAbort, toSourceError, type SourceError } from '@/core/source';
import type { Bi } from '@/core/types';
import { fetchAdsbdbAircraft, fetchAdsbdbRoute, fetchHexdbAircraft, fetchHexdbRoute } from '@/sources/aviation.source';
import { airlineByIcao, learnAirline, type Airline } from './airlines';
import { uavBasis } from './classify';
import { airportIndex, findAirport } from './airports';
import { getAircraft, useAircraftByHex } from './military';
import { distanceNm } from './geo';
import { estimatePosition, type EstimatedPosition } from './interpolate';
import { flightProfile, loadTrack, retentionHours, type ProfilePoint } from './track';
import type { Aircraft, AircraftMaster, AirportRef, FlightRoute, TrackPoint } from './types';

export type LookupStatus = 'ok' | 'none' | 'error' | 'skipped';

export interface SourceCredit { id: string; name: string; license: string; attribution: string }

export interface AircraftDetail {
  hex: string;
  /** Live-Datensatz aus dem Bestand; null, wenn das Flugzeug gerade nicht empfangen wird */
  live: Aircraft | null;
  /** Position jetzt, fortgeschrieben aus Kurs und Geschwindigkeit; `estimated` kennzeichnet Schätzungen */
  position: EstimatedPosition | null;
  master: AircraftMaster | null;
  masterStatus: LookupStatus;
  masterError: SourceError | null;
  route: FlightRoute | null;
  routeStatus: LookupStatus;
  routeError: SourceError | null;
  /** false: Die aktuelle Position liegt weit abseits der Strecke, die Route ist vermutlich veraltet */
  routePlausible: boolean | null;
  airline: Airline | null;
  track: TrackPoint[];
  trackError: Error | null;
  profile: ProfilePoint[];
  /** erste gespeicherte Position im Speicherzeitraum (keine Abflugzeit) */
  firstSeenAt: number | null;
  retentionHours: number;
  /** Flugplanzeiten: keine freie Quelle */
  schedule: { departureAt: null; arrivalAt: null; note: Bi };
  /**
   * Kennzeichnungen (AIR2) mit ihrer Grundlage. `military`: Bit 1 in `dbFlags` aus der Datenbank des Anbieters, nicht vom
   * Flugzeug gesendet. `uav`: Emitterkategorie B6 oder Drohnenmuster nach ICAO Doc 8643. null ohne Live-Datensatz.
   */
  classification: { military: boolean; militaryLabel: Bi | null; uav: boolean; uavLabel: Bi | null } | null;
  notes: Bi[];
  sources: SourceCredit[];
}

/** Anzeige der militärischen Kennzeichnung im Inspector */
export const MILITARY_LABEL: Bi = { de: 'militärisch (laut Datenbank-Flag)', en: 'military (per database flag)' };
const MILITARY_NOTE: Bi = {
  de: 'Militärisch laut Datenbank-Flag des Anbieters (adsb.lol, dbFlags Bit 1). Das Flugzeug sendet diese Kennzeichnung nicht selbst.',
  en: 'Military per the provider\'s database flag (adsb.lol, dbFlags bit 1). The aircraft does not transmit this flag itself.',
};

const MASTER_TTL = 24 * 3_600_000;
const ROUTE_TTL = 3_600_000;
const masters = new Map<string, { at: number; value: AircraftMaster | null }>();
const routes = new Map<string, { at: number; value: FlightRoute | null }>();
const MAX_CACHE = 500;

function remember<T>(map: Map<string, { at: number; value: T }>, key: string, value: T) {
  map.delete(key);
  map.set(key, { at: Date.now(), value });
  if (map.size > MAX_CACHE) map.delete(map.keys().next().value!);
}

interface Lookup<T> { value: T | null; status: LookupStatus; error: SourceError | null }

/** Fragt die Quellen nacheinander; der erste Treffer zählt. Fehler nur, wenn keine Quelle einen Treffer hatte und eine scheiterte. */
async function firstHit<T>(steps: [sourceId: string, run: () => Promise<T | null>][]): Promise<Lookup<T>> {
  let error: SourceError | null = null;
  for (const [sourceId, run] of steps) {
    try {
      const value = await run();
      if (value) return { value, status: 'ok', error: null };
    } catch (e) {
      if (isAbort(e)) throw e;
      error ??= toSourceError(e, sourceId);
    }
  }
  return { value: null, status: error ? 'error' : 'none', error };
}

/** Stammdaten zum HEX-Code; PIA-Adressen und Adressen ohne ICAO-Kennung werden nicht nachgeschlagen */
export async function aircraftMaster(hex: string, opts: { pia?: boolean; signal?: AbortSignal } = {}): Promise<Lookup<AircraftMaster>> {
  const key = hex.toLowerCase();
  if (opts.pia || !/^[0-9a-f]{6}$/.test(key)) return { value: null, status: 'skipped', error: null };
  const hit = masters.get(key);
  if (hit && Date.now() - hit.at < MASTER_TTL) return { value: hit.value, status: hit.value ? 'ok' : 'none', error: null };
  const r = await firstHit<AircraftMaster>([['adsbdb', () => fetchAdsbdbAircraft(key, opts.signal)], ['hexdb', () => fetchHexdbAircraft(key, opts.signal)]]);
  if (r.status !== 'error') remember(masters, key, r.value);
  return r;
}

/** Route zum Rufzeichen; nur für Rufzeichen von Betreibern (DLH400), nicht für Kennzeichen */
export async function flightRoute(callsign: string | null | undefined, opts: { signal?: AbortSignal } = {}): Promise<Lookup<FlightRoute>> {
  const cs = (callsign ?? '').trim().toUpperCase();
  if (!/^[A-Z]{3}\d[0-9A-Z]{0,4}$/.test(cs)) return { value: null, status: 'skipped', error: null };
  const hit = routes.get(cs);
  if (hit && Date.now() - hit.at < ROUTE_TTL) return { value: hit.value, status: hit.value ? 'ok' : 'none', error: null };
  const r = await firstHit<FlightRoute>([['adsbdb', () => fetchAdsbdbRoute(cs, opts.signal)], ['hexdb', () => fetchHexdbRoute(cs, opts.signal)]]);
  if (r.value?.airline) learnAirline(r.value.airline.icao, r.value.airline.name, r.value.airline.iata);
  if (r.status !== 'error') remember(routes, cs, r.value);
  return r;
}

/** hexdb nennt nur ICAO-Kennungen: Namen und Lage aus der Flughafenliste ergänzen, falls sie geladen werden kann */
async function completeRoute(route: FlightRoute, signal?: AbortSignal): Promise<FlightRoute> {
  if ((route.origin?.lat != null || !route.origin) && (route.destination?.lat != null || !route.destination)) return route;
  try {
    const index = await airportIndex(signal);
    const fill = (r: AirportRef | null): AirportRef | null => {
      if (!r?.icao || r.lat != null) return r;
      const a = findAirport(index, r.icao);
      return a ? { icao: r.icao, iata: a.iata, name: a.name, municipality: a.municipality, country: a.country, lat: a.lat, lon: a.lon } : r;
    };
    return { ...route, origin: fill(route.origin), destination: fill(route.destination) };
  } catch (e) {
    if (isAbort(e)) throw e;
    return route;
  }
}

/** Liegt die Position grob zwischen Start und Ziel? (Umweg höchstens 30 % plus 150 NM) */
export function routeFits(route: FlightRoute | null, lat: number | null, lon: number | null): boolean | null {
  const o = route?.origin, d = route?.destination;
  if (lat == null || lon == null || o?.lat == null || o.lon == null || d?.lat == null || d.lon == null) return null;
  const direct = distanceNm(o.lat, o.lon, d.lat, d.lon);
  const via = distanceNm(o.lat, o.lon, lat, lon) + distanceNm(lat, lon, d.lat, d.lon);
  return via <= direct * 1.3 + 150;
}

const credit = (id: string): SourceCredit | null => {
  const d = registry.sources.get(id);
  return d ? { id, name: d.name, license: d.license, attribution: d.attribution } : null;
};

/** Daten für den Aircraft Inspector. Wirft nur bei Abbruch; Teilfehler stehen in den jeweiligen Feldern. */
export async function aircraftDetail(hex: string, opts: { signal?: AbortSignal; now?: number; interpolate?: boolean } = {}): Promise<AircraftDetail> {
  const key = hex.trim().toLowerCase();
  const now = opts.now ?? Date.now();
  const live = getAircraft(key);
  const callsign = live?.callsign ?? null;
  const [master, routeLookup, trackResult] = await Promise.all([
    aircraftMaster(key, { pia: live?.pia, signal: opts.signal }),
    flightRoute(callsign, { signal: opts.signal }),
    loadTrack(key, { now }).then((track) => ({ track, error: null as Error | null }), (e: unknown) => {
      if (isAbort(e)) throw e;
      return { track: [] as TrackPoint[], error: e instanceof Error ? e : new Error(String(e)) };
    }),
  ]);
  // Nicht im Empfang: Rufzeichen aus dem gespeicherten Verlauf
  const lastCallsign = [...trackResult.track].reverse().find((p) => p.callsign)?.callsign ?? null;
  const resolved = !callsign && lastCallsign ? await flightRoute(lastCallsign, { signal: opts.signal }) : routeLookup;
  const route = resolved.value ? await completeRoute(resolved.value, opts.signal) : null;
  const position = live ? estimatePosition(live, now, opts.interpolate ?? true) : null;
  const notes: Bi[] = [];
  const uavLabel = live ? uavBasis(live) : null;
  if (live?.military) notes.push(MILITARY_NOTE);
  if (uavLabel) notes.push(uavLabel);
  if (live?.pia) notes.push({ de: 'Vorübergehende Ersatzadresse (PIA): keine Stammdaten.', en: 'Temporary privacy address (PIA): no aircraft data.' });
  if (live?.ladd) notes.push({ de: 'Der Halter hat eine eingeschränkte Anzeige beantragt (LADD).', en: 'The owner requested limited display (LADD).' });
  if (route) notes.push({ de: `Route laut ${route.sourceId}: Planungsdaten, können veraltet sein.`, en: `Route from ${route.sourceId}: planning data, may be outdated.` });
  if (!live) notes.push({ de: 'Derzeit nicht im Empfang; gezeigt werden gespeicherte Daten.', en: 'Not currently received; stored data is shown.' });
  const sourceIds: string[] = [live?.sourceId, master.value?.sourceId, route?.sourceId].filter((s): s is NonNullable<typeof s> => !!s);
  return {
    hex: key, live, position,
    master: master.value, masterStatus: master.status, masterError: master.error,
    route, routeStatus: resolved.status, routeError: resolved.error,
    routePlausible: routeFits(route, position?.lat ?? null, position?.lon ?? null),
    airline: airlineByIcao(live?.airline ?? route?.airline?.icao ?? master.value?.operatorCode),
    track: trackResult.track, trackError: trackResult.error, profile: flightProfile(trackResult.track),
    firstSeenAt: trackResult.track[0]?.at ?? null, retentionHours: retentionHours(live?.sourceId),
    schedule: {
      departureAt: null, arrivalAt: null,
      note: { de: 'Abflug- und Ankunftszeiten: Keine freie Quelle für Flugplandaten angebunden.', en: 'Departure and arrival times: no free source for schedule data is connected.' },
    },
    classification: live ? { military: live.military, militaryLabel: live.military ? MILITARY_LABEL : null, uav: live.uav, uavLabel } : null,
    notes,
    sources: [...new Set(sourceIds)].map(credit).filter((c): c is SourceCredit => !!c),
  };
}

/**
 * Inspektor-Daten als Hook. Stammdaten, Route und Verlauf werden beim Öffnen geladen; die Live-Telemetrie folgt jedem
 * neuen Abruf (`detail.live`), ohne erneut nachzuschlagen.
 */
export function useAircraftDetail(hex: string | null | undefined): { detail: AircraftDetail | null; loading: boolean; refresh: () => void } {
  const [state, setState] = useState<{ detail: AircraftDetail | null; loading: boolean }>({ detail: null, loading: false });
  const [tick, setTick] = useState(0);
  const live = useAircraftByHex(hex);
  useEffect(() => {
    if (!hex) { setState({ detail: null, loading: false }); return; }
    const controller = new AbortController();
    setState((s) => ({ detail: s.detail?.hex === hex.toLowerCase() ? s.detail : null, loading: true }));
    aircraftDetail(hex, { signal: controller.signal }).then(
      (detail) => setState({ detail, loading: false }),
      (e) => { if (!isAbort(e)) { console.error('Flugzeugdaten nicht geladen', e); setState({ detail: null, loading: false }); } },
    );
    return () => controller.abort();
  }, [hex, tick]);
  // Neue Telemetrie ohne erneutes Nachschlagen; dasselbe Objekt, solange sich nichts ändert
  const detail = useMemo(
    () => (state.detail && live && state.detail.live !== live
      ? { ...state.detail, live, position: estimatePosition(live, Date.now()), routePlausible: routeFits(state.detail.route, live.lat, live.lon) }
      : state.detail),
    [state.detail, live],
  );
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  return { detail, loading: state.loading, refresh };
}

/** Für Tests */
export const clearDetailCache = () => { masters.clear(); routes.clear(); };
