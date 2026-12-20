/**
 * Flughäfen und Flugplätze (OurAirports), Flughafeninformationen mit METAR, TAF und – nur in den USA – FAA-Betriebslage.
 * Die Liste wird einmal je Sitzung gelesen (der Kern hält die Datei eine Woche) und bleibt im Speicher.
 */
import { useCallback, useEffect, useState } from 'react';
import { inBBox } from '@/core/layer-runtime';
import { isAbort, toSourceError, type SourceError } from '@/core/source';
import type { BBox, Bi } from '@/core/types';
import { fetchFaaStatus, fetchMetars, fetchOurAirports, fetchTafs } from '@/sources/aviation.source';
import type { Airport, FaaEntry, Metar, Taf } from './types';

export interface AirportIndex {
  all: Airport[];
  byIdent: Map<string, Airport>;
  byIcao: Map<string, Airport>;
  byIata: Map<string, Airport[]>;
  /** FAA-Kennung (local_code) der US-Plätze */
  byFaa: Map<string, Airport>;
  fetchedAt: number;
  stale: boolean;
}

const MAJOR = new Set<Airport['type']>(['large_airport', 'medium_airport']);
/** Flughäfen (07.3): große und mittlere Plätze. Flugplätze: kleine Plätze, Hubschrauber- und Wasserlandeplätze. */
export const isMajorAirport = (a: Airport) => MAJOR.has(a.type);

export function buildIndex(all: Airport[], fetchedAt = Date.now(), stale = false): AirportIndex {
  const byIdent = new Map<string, Airport>();
  const byIcao = new Map<string, Airport>();
  const byIata = new Map<string, Airport[]>();
  const byFaa = new Map<string, Airport>();
  const rank = (a: Airport) => ['large_airport', 'medium_airport', 'small_airport', 'seaplane_base', 'heliport'].indexOf(a.type);
  for (const a of all) {
    byIdent.set(a.ident.toUpperCase(), a);
    for (const code of [a.icao, a.gps]) {
      const c = code?.toUpperCase();
      if (c && /^[A-Z0-9]{4}$/.test(c) && (!byIcao.has(c) || rank(a) < rank(byIcao.get(c)!))) byIcao.set(c, a);
    }
    if (a.iata) {
      const c = a.iata.toUpperCase();
      byIata.set(c, [...(byIata.get(c) ?? []), a].sort((x, y) => rank(x) - rank(y)));
    }
    if (a.country === 'US' && a.local) {
      const c = a.local.toUpperCase();
      if (!byFaa.has(c) || rank(a) < rank(byFaa.get(c)!)) byFaa.set(c, a);
    }
  }
  return { all, byIdent, byIcao, byIata, byFaa, fetchedAt, stale };
}

let loading: Promise<AirportIndex> | null = null;
let loadedAt = 0;
const RELOAD_MS = 24 * 3_600_000;

/** Lädt die Liste einmal; mehrere Aufrufer teilen sich den Abruf. Ein Fehler wird nicht gemerkt, der nächste Aufruf versucht es neu. */
export function airportIndex(signal?: AbortSignal): Promise<AirportIndex> {
  if (!loading || Date.now() - loadedAt > RELOAD_MS) {
    loadedAt = Date.now();
    const p = fetchOurAirports().then((r) => buildIndex(r.data, r.fetchedAt, r.stale));
    loading = p;
    p.catch(() => { if (loading === p) loading = null; });
  }
  const p = loading;
  if (!signal) return p;
  return new Promise((resolve, reject) => {
    const stop = () => reject(new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** Für Tests: Liste direkt setzen */
export function setAirportIndex(index: AirportIndex | null): void {
  loading = index ? Promise.resolve(index) : null;
  loadedAt = index ? Date.now() : 0;
}

/** ICAO (EDDH), IATA (HAM) oder OurAirports-Kennung */
export function findAirport(index: AirportIndex, code: string): Airport | null {
  const c = code.trim().toUpperCase();
  if (!c) return null;
  return index.byIcao.get(c) ?? index.byIdent.get(c) ?? index.byIata.get(c)?.[0] ?? null;
}

/** US-Flughafen zur FAA-Kennung (meist gleich dem IATA-Code; HNL → PHNL) */
export function faaAirport(index: AirportIndex, arpt: string): Airport | null {
  const c = arpt.trim().toUpperCase();
  return index.byIata.get(c)?.find((a) => a.country === 'US') ?? index.byFaa.get(c) ?? index.byIcao.get(`K${c}`) ?? null;
}

export function airportsIn(index: AirportIndex, bbox: BBox, pick: (a: Airport) => boolean): Airport[] {
  return index.all.filter((a) => pick(a) && inBBox(bbox, a.lon, a.lat));
}

/** Suche nach Kennung, Name oder Ort; große Plätze zuerst */
export async function searchAirports(text: string, limit = 20, signal?: AbortSignal): Promise<Airport[]> {
  const q = text.trim().toLowerCase();
  if (q.length < 2) return [];
  const index = await airportIndex(signal);
  const exact = findAirport(index, q);
  const rank = (a: Airport) => ['large_airport', 'medium_airport', 'small_airport', 'seaplane_base', 'heliport'].indexOf(a.type);
  const hits = index.all.filter((a) => a !== exact && (a.name.toLowerCase().includes(q) || a.municipality?.toLowerCase().includes(q) || a.iata?.toLowerCase() === q || a.ident.toLowerCase() === q));
  hits.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return [...(exact ? [exact] : []), ...hits].slice(0, limit);
}

/* ── Flughafeninformationen ───────────────────────────────────────────── */
export interface AirportInfo {
  code: string;
  airport: Airport | null;
  /** Flughafenliste nicht geladen (Abruf fehlgeschlagen); `airport: null` ohne Fehler heißt „unbekannt" */
  airportError: SourceError | null;
  /** null ohne Fehler: keine aktuelle Meldung der Station */
  metar: Metar | null;
  metarError: SourceError | null;
  taf: Taf | null;
  tafError: SourceError | null;
  /** FAA-Meldungen zu diesem Platz; nur in den USA verfügbar */
  delays: FaaEntry[];
  delaysError: SourceError | null;
  delaysAvailable: boolean;
  notes: Bi[];
}

const settle = async <T>(p: Promise<T>, sourceId: string): Promise<{ value: T | null; error: SourceError | null }> => {
  try { return { value: await p, error: null }; } catch (e) {
    if (isAbort(e)) throw e;
    return { value: null, error: toSourceError(e, sourceId) };
  }
};

/** Station für METAR/TAF: ICAO-Kennung oder GPS-Code mit vier Zeichen */
const stationOf = (a: Airport | null, code: string) => {
  const c = [a?.icao, a?.gps, a?.ident, code].map((x) => x?.toUpperCase()).find((x) => !!x && /^[A-Z][A-Z0-9]{3}$/.test(x));
  return c ?? null;
};

/** Stammdaten, METAR, TAF und FAA-Lage eines Flughafens. Teilfehler stehen je Teil, der Rest bleibt nutzbar. */
export async function airport(code: string, opts: { signal?: AbortSignal } = {}): Promise<AirportInfo> {
  const { signal } = opts;
  const idx = await settle(airportIndex(signal), 'ourairports');
  const found = idx.value ? findAirport(idx.value, code) : null;
  const station = stationOf(found, code);
  const us = found?.country === 'US';
  const [metar, taf, faa] = await Promise.all([
    station ? settle(fetchMetars([station], signal).then((r) => r.data.find((m) => m.station === station) ?? r.data[0] ?? null), 'aviationweather') : null,
    station ? settle(fetchTafs([station], signal).then((r) => r.data.find((t) => t.station === station) ?? r.data[0] ?? null), 'aviationweather') : null,
    us ? settle(fetchFaaStatus(signal), 'faa-nas') : null,
  ]);
  const faaCodes = new Set([found?.iata, found?.local].filter((c): c is string => !!c).map((c) => c.toUpperCase()));
  const notes: Bi[] = [];
  if (!us) notes.push({ de: 'Verspätungsdaten gibt es frei nur für Flughäfen in den USA (FAA).', en: 'Free delay data only exists for US airports (FAA).' });
  if (!station) notes.push({ de: 'Keine ICAO-Kennung: METAR und TAF nicht abrufbar.', en: 'No ICAO code: METAR and TAF cannot be requested.' });
  return {
    code: code.trim().toUpperCase(),
    airport: found, airportError: idx.error,
    metar: metar?.value ?? null, metarError: metar?.error ?? null,
    taf: taf?.value ?? null, tafError: taf?.error ?? null,
    delays: faa?.value ? faa.value.data.entries.filter((e) => faaCodes.has(e.arpt)) : [], delaysError: faa?.error ?? null, delaysAvailable: us,
    notes,
  };
}

/** `airport(code)` als Hook; lädt bei Änderung von `code` neu, `refresh()` erzwingt das */
export function useAirport(code: string | null | undefined): { info: AirportInfo | null; loading: boolean; refresh: () => void } {
  const [state, setState] = useState<{ info: AirportInfo | null; loading: boolean }>({ info: null, loading: false });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!code) { setState({ info: null, loading: false }); return; }
    const controller = new AbortController();
    setState((s) => ({ info: s.info?.code === code.toUpperCase() ? s.info : null, loading: true }));
    airport(code, { signal: controller.signal }).then(
      (info) => setState({ info, loading: false }),
      (e) => { if (!isAbort(e)) { console.error('Flughafeninformationen nicht geladen', e); setState({ info: null, loading: false }); } },
    );
    return () => controller.abort();
  }, [code, tick]);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, refresh };
}
