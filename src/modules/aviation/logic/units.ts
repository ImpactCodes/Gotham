/**
 * Einheiten der Luftfahrt und ihre Umrechnung. Gespeichert wird in den Einheiten des Anbieters (Fuß, Knoten, Fuß je Minute);
 * angezeigt wird nach `map.units`: metric (m, km/h, m/s), nautical (ft, kt, ft/min) oder imperial (ft, mph, ft/min).
 */
import { fmtNum } from '@/core/format';

export const FT_M = 0.3048;
export const KT_MS = 1852 / 3600;
export const KT_KMH = 1.852;
export const KT_MPH = 1.852 / 1.609344;
export const NM_KM = 1.852;
export const FPM_MS = FT_M / 60;
export const SM_M = 1609.344;

export type UnitSystem = 'metric' | 'nautical' | 'imperial';

export const ftToM = (ft: number) => ft * FT_M;
export const mToFt = (m: number) => m / FT_M;
export const ktToMs = (kt: number) => kt * KT_MS;
export const msToKt = (ms: number) => ms / KT_MS;
export const ktToKmh = (kt: number) => kt * KT_KMH;
export const fpmToMs = (fpm: number) => fpm * FPM_MS;
export const msToFpm = (ms: number) => ms / FPM_MS;
export const nmToKm = (nm: number) => nm * NM_KM;
export const kmToNm = (km: number) => km / NM_KM;

/**
 * Flight Level aus der Druckhöhe (barometrische Höhe bezogen auf 1013,25 hPa) in Hunderten Fuß, gerundet.
 * Nur aus `alt_baro`, nie aus der geometrischen Höhe; negative Druckhöhen ergeben keinen Flight Level.
 */
export function flightLevel(altBaroFt: number | null | undefined): number | null {
  if (altBaroFt == null || !Number.isFinite(altBaroFt) || altBaroFt < 0) return null;
  return Math.round(altBaroFt / 100);
}
/** „FL370", „FL045" */
export const flightLevelText = (fl: number | null): string => (fl == null ? '–' : `FL${String(fl).padStart(3, '0')}`);

/** Höhe mit Einheit; `null` → „–" */
export function altitudeText(ft: number | null | undefined, units: UnitSystem): string {
  if (ft == null || !Number.isFinite(ft)) return '–';
  return units === 'metric' ? `${fmtNum(ftToM(ft))} m` : `${fmtNum(ft)} ft`;
}
export function speedText(kt: number | null | undefined, units: UnitSystem): string {
  if (kt == null || !Number.isFinite(kt)) return '–';
  if (units === 'metric') return `${fmtNum(ktToKmh(kt))} km/h`;
  if (units === 'imperial') return `${fmtNum(kt * KT_MPH)} mph`;
  return `${fmtNum(kt)} kt`;
}
/** Vertikalgeschwindigkeit mit Vorzeichen */
export function verticalRateText(fpm: number | null | undefined, units: UnitSystem): string {
  if (fpm == null || !Number.isFinite(fpm)) return '–';
  const sign = (v: number) => (v > 0 ? '+' : v < 0 ? '−' : '±');
  if (units === 'metric') {
    const ms = fpmToMs(fpm);
    return `${sign(Math.round(ms * 10))}${fmtNum(Math.abs(ms), 1)} m/s`;
  }
  return `${sign(Math.round(fpm))}${fmtNum(Math.abs(fpm))} ft/min`;
}
export function distanceText(nm: number | null | undefined, units: UnitSystem): string {
  if (nm == null || !Number.isFinite(nm)) return '–';
  if (units === 'metric') return `${fmtNum(nmToKm(nm), nm < 5 ? 1 : 0)} km`;
  if (units === 'imperial') return `${fmtNum((nm * 1852) / SM_M, nm < 5 ? 1 : 0)} mi`;
  return `${fmtNum(nm, nm < 5 ? 1 : 0)} NM`;
}
/** Kurs dreistellig: „045°" */
export const headingText = (deg: number | null | undefined): string =>
  deg == null || !Number.isFinite(deg) ? '–' : `${String(Math.round(((deg % 360) + 360) % 360) % 360).padStart(3, '0')}°`;

/** Transpondercodes mit fester Bedeutung (ICAO Annex 10) */
export const SPECIAL_SQUAWKS: Record<string, { de: string; en: string }> = {
  '7500': { de: 'Entführung', en: 'Hijack' },
  '7600': { de: 'Funkausfall', en: 'Radio failure' },
  '7700': { de: 'Notfall', en: 'Emergency' },
};
