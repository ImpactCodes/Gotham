/**
 * Positionsschätzung zwischen zwei Abrufen (Koppelnavigation aus Kurs und Geschwindigkeit über Grund).
 *
 * Die Karte rechnet die Bewegung selbst weiter (`props.extrapolate`, `src/modules/map/logic/motion.ts`); diese Funktionen
 * liefern dieselbe Schätzung für Listen, Inspektor und Tests. Fristen:
 * - ab `ESTIMATE_AFTER_SEC` nach der letzten Meldung gilt eine fortgeschriebene Position als geschätzt (wie die Karte),
 * - länger als `MAX_EXTRAPOLATE_SEC` wird nicht weitergerechnet,
 * - Positionen älter als `MAX_POSITION_AGE_SEC` kommen nicht ins Radar,
 * - ein Ziel, das in der neuen Antwort fehlt, bleibt höchstens `RETAIN_SEC` nach seiner letzten Meldung als geschätzt stehen.
 */
import { destination } from './geo';
import type { Aircraft } from './types';
import { ktToMs } from './units';

export const ESTIMATE_AFTER_SEC = 20;
export const MAX_EXTRAPOLATE_SEC = 90;
export const MAX_POSITION_AGE_SEC = 60;
export const RETAIN_SEC = 45;

export interface EstimatedPosition {
  lat: number;
  lon: number;
  /** true: fortgeschrieben oder aus einer früheren Antwort übernommen, keine gemeldete Position */
  estimated: boolean;
  /** Sekunden seit der letzten Positionsmeldung */
  ageSec: number;
  /** Zeitpunkt, für den die Position gilt */
  at: number;
}

/** Kann die Position weitergerechnet werden? Nicht am Boden und nur mit Kurs und Geschwindigkeit. */
export const canExtrapolate = (a: Pick<Aircraft, 'onGround' | 'gsKt' | 'trackDeg' | 'lat' | 'lon' | 'positionAt'>) =>
  !a.onGround && a.lat != null && a.lon != null && a.positionAt != null && a.gsKt != null && a.gsKt > 0 && a.trackDeg != null;

/** Geschätzte Position zum Zeitpunkt `at`; null ohne bekannte Position */
export function estimatePosition(a: Aircraft, at: number, interpolate = true): EstimatedPosition | null {
  if (a.lat == null || a.lon == null) return null;
  const ageSec = a.positionAt == null ? Infinity : Math.max(0, (at - a.positionAt) / 1000);
  if (!interpolate || !canExtrapolate(a)) {
    return { lat: a.lat, lon: a.lon, estimated: a.estimated, ageSec, at: a.positionAt ?? at };
  }
  const dt = Math.min(ageSec, MAX_EXTRAPOLATE_SEC);
  const p = destination(a.lat, a.lon, ktToMs(a.gsKt!) * dt, a.trackDeg!);
  return { ...p, estimated: a.estimated || ageSec > ESTIMATE_AFTER_SEC, ageSec, at: a.positionAt! + dt * 1000 };
}

/** Ist ein Ziel so alt, dass es nicht mehr angezeigt werden soll? */
export const isOutdated = (a: Pick<Aircraft, 'positionAt'>, at: number, maxSec = MAX_POSITION_AGE_SEC + MAX_EXTRAPOLATE_SEC) =>
  a.positionAt == null || at - a.positionAt > maxSec * 1000;
