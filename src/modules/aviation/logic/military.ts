/**
 * Militärluftfahrt (AIR2): alle Flugzeuge, die adsb.lol in seiner Datenbank als militärisch kennzeichnet (`dbFlags` Bit 1).
 * Gezeigt wird nur, was die Flugzeuge selbst über ADS-B oder Mode S senden; viele Militärflugzeuge senden nicht.
 *
 * Zwei Wege, ein Bestand:
 * - weltweit: `/v2/mil` in einem eigenen, sparsamen Intervall (`militaryIntervalSec`, Standard 300 s). Er zählt auf dasselbe
 *   Tageskontingent wie die Bereichsabrufe und wird nur aus der Ladefunktion der aktiven Ebene bei sichtbarer Karte abgerufen.
 * - im Ausschnitt: die militärischen Ziele aus dem Bereichsabruf der zivilen Ebenen (`useFeed().military`), ohne eigenen Abruf.
 * Dasselbe Flugzeug aus beiden Wegen wird über die Kennung (HEX) zusammengeführt; es gilt die jüngere Position.
 *
 * Hier stehen auch `getAircraft` und `useAircraftByHex` für den Aircraft Inspector: Sie finden zivile und militärische Ziele.
 */
import { create } from 'zustand';
import { isAbort, toSourceError, type SourceError } from '@/core/source';
import { fetchAdsbLolMilitary } from '@/sources/aviation.source';
import { militaryIntervalSec } from './budget';
import { insideArea, join, newestByHex, usable, useFeed } from './feed';
import { RETAIN_SEC } from './interpolate';
import { recordPositions } from './track';
import type { Aircraft, AircraftSnapshot, AviationProvider, QueryArea } from './types';

/** Was beim Filtern der Antwort von `/v2/mil` weggefallen ist */
export interface MilitaryCounts {
  /** Ziele in der Antwort */
  received: number;
  /** davon in der Ebene */
  shown: number;
  /** ohne `dbFlags` Bit 1 (sollte `/v2/mil` nie liefern; zur Kontrolle gezählt und nicht gezeigt) */
  unflagged: number;
  noPosition: number;
  outdated: number;
  /** Bodenstationen und -fahrzeuge (Kategorie C1 bis C7, Muster TWR) */
  surface: number;
  /** am Boden (gezeigt nur mit `aviation.showGround`) */
  ground: number;
  /** unbemannt (B6 oder Drohnenmuster), mit Drohnen-Silhouette */
  uav: number;
}

const EMPTY: MilitaryCounts = { received: 0, shown: 0, unflagged: 0, noPosition: 0, outdated: 0, surface: 0, ground: 0, uav: 0 };

export interface MilitaryState {
  /** Ziele des letzten weltweiten Abrufs mit Position */
  aircraft: Aircraft[];
  fetchedAt: number | null;
  reportedAt: number | null;
  stale: boolean;
  error: SourceError | null;
  errorAt: number | null;
  loading: boolean;
  counts: MilitaryCounts;
}

const INITIAL: MilitaryState = { aircraft: [], fetchedAt: null, reportedAt: null, stale: false, error: null, errorAt: null, loading: false, counts: EMPTY };
export const useMilitary = create<MilitaryState>(() => INITIAL);

/** Für Tests */
export const resetMilitary = () => useMilitary.setState(INITIAL, true);

/** Nur gekennzeichnete Ziele mit brauchbarer Position; je Kennung die jüngste Meldung */
export function screenMilitary(snapshot: AircraftSnapshot): { aircraft: Aircraft[]; counts: MilitaryCounts } {
  const counts: MilitaryCounts = { ...EMPTY, received: snapshot.aircraft.length };
  const kept: Aircraft[] = [];
  for (const a of snapshot.aircraft) {
    if (!a.military) { counts.unflagged++; continue; }
    if (usable(a, counts)) kept.push(a);
  }
  const aircraft = [...newestByHex(kept).values()];
  counts.shown = aircraft.length;
  counts.ground = aircraft.filter((a) => a.onGround).length;
  counts.uav = aircraft.filter((a) => a.uav).length;
  return { aircraft, counts };
}

/**
 * Führt den weltweiten Abruf und die militärischen Ziele des Bereichsabrufs zusammen.
 * - Ist der Bereichsabruf älter als der weltweite, gilt der weltweite allein (er ist der neuere Stand).
 * - Sonst gilt je Kennung die jüngere Position. Fehlt ein Ziel des weltweiten Abrufs im neueren Bereichsabruf von adsb.lol,
 *   obwohl es in dessen Bereich lag, wird es dort nicht mehr empfangen: Es bleibt höchstens `RETAIN_SEC` nach seiner
 *   letzten Meldung stehen (wie bei den zivilen Ebenen). OpenSky kennzeichnet nichts; sein Fehlen sagt nichts aus.
 */
export function mergeMilitary(p: {
  global: Aircraft[]; globalAt: number | null;
  regional: Aircraft[]; regionalAt: number | null; regionalReportedAt?: number | null; regionalArea: QueryArea | null; regionalProvider: AviationProvider;
}): Aircraft[] {
  const regionalNewer = p.regionalAt != null && p.regionalProvider === 'adsblol' && (p.globalAt == null || p.regionalAt >= p.globalAt);
  if (!regionalNewer) return p.global;
  const reported = p.regionalReportedAt ?? p.regionalAt!;
  const present = new Set(p.regional.map((a) => a.hex));
  const kept = p.global.filter((a) => present.has(a.hex) || !p.regionalArea || a.lat == null || a.lon == null
    || !insideArea(p.regionalArea, a.lat, a.lon) || reported - (a.positionAt ?? 0) <= RETAIN_SEC * 1000);
  return [...newestByHex(p.regional, newestByHex(kept)).values()];
}

/** Aktueller Bestand der Ebene aus beiden Wegen */
export function militaryAircraft(): Aircraft[] {
  const g = useMilitary.getState();
  const f = useFeed.getState();
  return mergeMilitary({
    global: g.aircraft, globalAt: g.fetchedAt,
    regional: f.military, regionalAt: f.fetchedAt, regionalReportedAt: f.reportedAt, regionalArea: f.area, regionalProvider: f.provider,
  });
}

async function fetchMilitary(signal: AbortSignal): Promise<Aircraft[]> {
  useMilitary.setState({ loading: true });
  try {
    // Der Kern hält die Antwort knapp ein Intervall: Weitere Fenster bekommen sie ohne neuen Abruf
    const res = await fetchAdsbLolMilitary({ signal, cacheTtlSec: Math.max(1, Math.floor(militaryIntervalSec() * 0.8)) });
    const { aircraft, counts } = screenMilitary(res.data);
    useMilitary.setState({ aircraft, fetchedAt: res.fetchedAt, reportedAt: res.data.reportedAt, stale: res.stale, error: null, errorAt: null, counts });
    if (!res.stale) recordPositions(aircraft);
    return aircraft;
  } catch (e) {
    if (!isAbort(e)) useMilitary.setState({ error: toSourceError(e, 'adsblol'), errorAt: Date.now() });
    throw e;
  } finally {
    useMilitary.setState({ loading: false });
  }
}

/** Ohne Verbindung kostet ein Versuch kein Kontingent: dann schon nach einer Minute erneut */
const OFFLINE_RETRY_MS = 60_000;

/**
 * Bestand für die Ebene „Militärluftfahrt". Ruft `/v2/mil` nur ab, wenn der letzte weltweite Stand älter als 0,9 Intervalle
 * ist. Nach einem Fehlschlag wird erst nach einem vollen Intervall erneut abgerufen, weil der Anbieter auch fehlgeschlagene
 * Abrufe zählt (ohne Verbindung nach einer Minute); bis dahin meldet die Ebene den Fehler, die letzten Daten bleiben sichtbar.
 */
export async function loadMilitary(ctx: { signal?: AbortSignal } = {}, now = Date.now()): Promise<Aircraft[]> {
  const s = useMilitary.getState();
  const intervalMs = militaryIntervalSec() * 1000;
  const backoffMs = s.error?.kind === 'offline' ? OFFLINE_RETRY_MS : intervalMs;
  if (s.error && s.errorAt != null && now - s.errorAt < backoffMs) throw s.error;
  const fresh = s.fetchedAt != null && !s.stale && !s.error && now - s.fetchedAt < intervalMs * 0.9;
  if (!fresh) await join('military:adsblol', fetchMilitary, ctx.signal);
  return militaryAircraft();
}

/* ── Nachschlagen für den Inspector ───────────────────────────────────── */
const byHex = (list: readonly Aircraft[], hex: string) => list.find((a) => a.hex === hex) ?? null;
const newer = (a: Aircraft | null, b: Aircraft | null) => (!a ? b : !b ? a : (b.positionAt ?? 0) > (a.positionAt ?? 0) ? b : a);

/** Ein Flugzeug aus dem Bestand (für den Inspektor): zivil, sonst militärisch mit der jüngsten Position */
export function getAircraft(hex: string): Aircraft | null {
  const key = hex.toLowerCase();
  const f = useFeed.getState();
  return byHex(f.aircraft, key) ?? newer(byHex(f.military, key), byHex(useMilitary.getState().aircraft, key));
}

/** Wie `getAircraft`, als Hook; folgt neuen Abrufen beider Wege */
export function useAircraftByHex(hex: string | null | undefined): Aircraft | null {
  const key = hex?.toLowerCase() ?? null;
  const civil = useFeed((s) => (key ? byHex(s.aircraft, key) : null));
  const regional = useFeed((s) => (key ? byHex(s.military, key) : null));
  const global = useMilitary((s) => (key ? byHex(s.aircraft, key) : null));
  return civil ?? newer(regional, global);
}
