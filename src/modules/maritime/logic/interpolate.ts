/**
 * Positionsschätzung zwischen Abrufen (Koppelnavigation aus Kurs und Fahrt über Grund) und Fristen für veraltete Positionen.
 *
 * Die Karte rechnet selbst weiter (`props.extrapolate`, `src/modules/map/logic/motion.ts`, höchstens 90 s, ab 20 s als
 * geschätzt gekennzeichnet); diese Funktionen liefern dieselbe Schätzung für Listen, Inspektor und Tests.
 *
 * Fristen (AIS Klasse A meldet in Fahrt alle 2–10 s, vor Anker oder festgemacht alle 3 min; Klasse B in Fahrt alle 30 s,
 * sonst alle 3 min; ITU-R M.1371):
 * - in Fahrt gilt eine Position nach `STALE_MOVING_SEC` (10 min) als veraltet und fällt nach `DROP_MOVING_SEC` (30 min) weg;
 * - vor Anker, festgemacht oder ohne Fahrt nach `STALE_STATIONARY_SEC` (30 min) bzw. `DROP_STATIONARY_SEC` (2 h).
 * Veraltete Positionen bleiben sichtbar, sind aber gekennzeichnet; weggefallene zählt `counts.dropped`.
 */
import { ktToMs } from './units';
import type { Vessel } from './types';

export const ESTIMATE_AFTER_SEC = 20;
export const MAX_EXTRAPOLATE_SEC = 90;
export const STALE_MOVING_SEC = 600;
export const DROP_MOVING_SEC = 1800;
export const STALE_STATIONARY_SEC = 1800;
export const DROP_STATIONARY_SEC = 7200;

const R_M = 6_371_000;
const RAD = Math.PI / 180;

/** Zielpunkt nach `meters` in Richtung `bearingDeg` (Großkreis) */
export function destination(lat: number, lon: number, meters: number, bearingDeg: number): { lat: number; lon: number } {
  const d = meters / R_M, b = bearingDeg * RAD, φ1 = lat * RAD, λ1 = lon * RAD;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(d) + Math.cos(φ1) * Math.sin(d) * Math.cos(b));
  const λ2 = λ1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(φ1), Math.cos(d) - Math.sin(φ1) * Math.sin(φ2));
  return { lat: φ2 / RAD, lon: ((((λ2 / RAD) + 180) % 360) + 360) % 360 - 180 };
}

/** Fristen für den Zustand des Schiffs */
export const staleAfterSec = (moving: boolean) => (moving ? STALE_MOVING_SEC : STALE_STATIONARY_SEC);
export const dropAfterSec = (moving: boolean) => (moving ? DROP_MOVING_SEC : DROP_STATIONARY_SEC);

/** Fortschreiben nur in Fahrt, mit Kurs über Grund und einer verlässlichen Position */
export const canExtrapolate = (v: Pick<Vessel, 'moving' | 'cogDeg' | 'sogKt' | 'positionAt' | 'lat' | 'lon' | 'positionMode'>) =>
  v.moving && v.cogDeg != null && v.sogKt != null && v.sogKt > 0 && v.positionAt != null && v.lat != null && v.lon != null && v.positionMode !== 'inoperative';

export interface EstimatedPosition {
  lat: number;
  lon: number;
  /** true: fortgeschrieben, Koppelort des Senders oder Position veraltet */
  estimated: boolean;
  /** Sekunden seit der Positionsmeldung */
  ageSec: number;
  /** Zeitpunkt, für den die Position gilt */
  at: number;
}

/** Geschätzte Position zum Zeitpunkt `at`; null ohne Position */
export function estimatePosition(v: Vessel, at: number, interpolate = true): EstimatedPosition | null {
  if (v.lat == null || v.lon == null) return null;
  const ageSec = v.positionAt == null ? Infinity : Math.max(0, (at - v.positionAt) / 1000);
  const flagged = v.outdated || v.positionMode === 'dead-reckoning' || v.positionMode === 'inoperative' || ageSec > staleAfterSec(v.moving);
  if (!interpolate || !canExtrapolate(v)) return { lat: v.lat, lon: v.lon, estimated: flagged, ageSec, at: v.positionAt ?? at };
  const dt = Math.min(ageSec, MAX_EXTRAPOLATE_SEC);
  const p = destination(v.lat, v.lon, ktToMs(v.sogKt!) * dt, v.cogDeg!);
  return { ...p, estimated: flagged || ageSec > ESTIMATE_AFTER_SEC, ageSec, at: v.positionAt! + dt * 1000 };
}
