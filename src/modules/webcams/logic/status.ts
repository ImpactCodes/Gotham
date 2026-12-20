import type { Bi } from '@/core/types';
import type { Camera, CameraCheck, CameraStatus } from './types';

/** Farben nach Anforderung 08.2; `external` und `unknown` sind dort nicht vorgesehen und bleiben neutral. */
export const STATUS: Record<CameraStatus, Bi & { color: string }> = {
  live: { de: 'Livevideo', en: 'Live video', color: '#40f58b' },
  still: { de: 'Aktuelles Standbild', en: 'Current still image', color: '#479dff' },
  timelapse: { de: 'Zeitraffer', en: 'Time-lapse', color: '#3cc4d4' },
  delayed: { de: 'Verzögert', en: 'Delayed', color: '#f2a93b' },
  offline: { de: 'Offline', en: 'Offline', color: '#69747e' },
  external: { de: 'Nur extern', en: 'External only', color: '#e8edf1' },
  unknown: { de: 'Nicht geprüft', en: 'Not verified', color: '#b9c3cb' },
};

/** Ab diesem Alter gilt ein Standbild als verzögert: drei ausgefallene Aktualisierungen, mindestens 30 Minuten */
export const maxImageAge = (refreshSec: number) => Math.max(30 * 60_000, refreshSec * 3000);

export const imageTime = (c: Camera, check?: CameraCheck): number | undefined => {
  const times = [c.imageAt, check?.imageAt].filter((t): t is number => t != null);
  return times.length ? Math.max(...times) : undefined;
};

export function statusOf(c: Camera, check?: CameraCheck, now = Date.now()): CameraStatus {
  if (c.kind === 'external' || check?.state === 'external') return 'external';
  if (c.providerOffline || check?.state === 'offline') return 'offline';
  if (c.kind === 'still') {
    const at = imageTime(c, check);
    if (at == null) return 'unknown';
    return now - at > maxImageAge(c.refreshSec) ? 'delayed' : 'still';
  }
  return check?.state === 'ok' ? c.kind : 'unknown';
}

const ZONES: Record<string, string> = {
  DE: 'Europe/Berlin', AT: 'Europe/Vienna', CH: 'Europe/Zurich', NL: 'Europe/Amsterdam', IT: 'Europe/Rome', FR: 'Europe/Paris',
  GB: 'Europe/London', FI: 'Europe/Helsinki', DK: 'Europe/Copenhagen', SE: 'Europe/Stockholm', NO: 'Europe/Oslo', PL: 'Europe/Warsaw',
  TR: 'Europe/Istanbul', AE: 'Asia/Dubai', JP: 'Asia/Tokyo', KR: 'Asia/Seoul', SG: 'Asia/Singapore',
};
/** Zeitzone für die Ortszeit; undefined, wo sie sich aus Land und Länge nicht sicher ergibt */
export function timeZoneOf(c: Pick<Camera, 'timeZone' | 'country' | 'lat' | 'lon'>): string | undefined {
  if (c.timeZone) return c.timeZone;
  if (c.country === 'US') return c.lon < -117 && c.lon > -125 ? 'America/Los_Angeles' : c.lon > -80 && c.lon < -66 ? 'America/New_York' : undefined;
  if (c.country === 'AU') return c.lon > 141 && c.lat < -29 ? 'Australia/Sydney' : undefined;
  return c.country ? ZONES[c.country] : undefined;
}
