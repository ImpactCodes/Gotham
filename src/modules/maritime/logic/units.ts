/** Einheiten und Anzeigetexte des Schiffsradars. Fahrt in Knoten ist in der Schifffahrt üblich; km/h steht daneben. */
import { locale } from '@/core/i18n';

export type UnitSystem = 'metric' | 'nautical' | 'imperial';

export const KT_TO_MS = 0.514444;
export const KT_TO_KMH = 1.852;
export const NM_TO_KM = 1.852;
export const M_TO_FT = 3.28084;

export const ktToMs = (kt: number) => kt * KT_TO_MS;
export const ktToKmh = (kt: number) => kt * KT_TO_KMH;

const fmt = (n: number, digits = 1) => n.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** „12,3 kn (22,8 km/h)"; `atLeast` für den AIS-Höchstwert */
export function speedText(kt: number | null | undefined, units: UnitSystem = 'nautical', atLeast = false): string | null {
  if (kt == null) return null;
  const ge = atLeast ? '≥ ' : '';
  if (units === 'metric') return `${ge}${fmt(ktToKmh(kt))} km/h (${fmt(kt)} kn)`;
  if (units === 'imperial') return `${ge}${fmt(kt * 1.150779)} mph (${fmt(kt)} kn)`;
  return `${ge}${fmt(kt)} kn (${fmt(ktToKmh(kt))} km/h)`;
}

/** Kurs oder Richtung als „273°" */
export const courseText = (deg: number | null | undefined): string | null => (deg == null ? null : `${Math.round(deg) % 360}°`);

/** Länge, Breite, Tiefgang: Meter, bei imperial zusätzlich Fuß */
export function metersText(m: number | null | undefined, units: UnitSystem = 'metric', atLeast = false, digits = 0): string | null {
  if (m == null) return null;
  const ge = atLeast ? '≥ ' : '';
  return units === 'imperial' ? `${ge}${fmt(m * M_TO_FT, 0)} ft (${fmt(m, digits)} m)` : `${ge}${fmt(m, digits)} m`;
}

export function distanceText(nm: number | null | undefined, units: UnitSystem = 'nautical'): string | null {
  if (nm == null) return null;
  return units === 'nautical' ? `${fmt(nm)} NM` : units === 'imperial' ? `${fmt(nm * 1.150779)} mi` : `${fmt(nm * NM_TO_KM)} km`;
}

/** Drehrate als „+12,4°/min" oder „> 5°/30 s" */
export function rotText(rot: { degPerMin: number | null; direction: 'left' | 'right' | null; fast: boolean } | null | undefined): string | null {
  if (!rot) return null;
  if (rot.fast) return `${rot.direction === 'left' ? '−' : '+'}> 5°/30 s`;
  if (rot.degPerMin == null) return null;
  return `${rot.degPerMin > 0 ? '+' : rot.degPerMin < 0 ? '−' : ''}${fmt(Math.abs(rot.degPerMin))}°/min`;
}
