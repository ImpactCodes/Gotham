/**
 * Flugverläufe. Gespeichert werden nur geänderte Positionen je Flugzeug (keine ganzen Antworten), und nur im führenden
 * Fenster. Gelesen wird höchstens `aviation.retentionHours` zurück.
 *
 * Speicherfristen der Anbieter (Bericht A): adsb.lol steht unter ODbL 1.0 und begrenzt die Speicherdauer nicht; die
 * private Nutzung ohne Weitergabe löst auch die Share-alike-Pflicht nicht aus. Für OpenSky nennt der Bericht keine
 * Frist. Es gilt deshalb die Einstellung; `PROVIDER_MAX_HOURS` nimmt künftige Grenzen eines Anbieters auf.
 * Gelöscht wird über `maintenance.prune` mit `aviationHours`.
 */
import { distanceKm } from '@/core/format';
import { isLeader } from '@/core/leader';
import { rpc } from '@/core/rpc';
import { getSetting } from '@/core/settings';
import type { Row } from '@/core/contracts';
import type { Aircraft, AviationProvider, TrackPoint } from './types';

export const PROVIDER_MAX_HOURS: Record<AviationProvider, number | null> = { adsblol: null, opensky: null };

/** Speicherdauer in Stunden: Einstellung, begrenzt durch die Frist des Anbieters */
export function retentionHours(provider: AviationProvider = 'adsblol'): number {
  const wanted = Math.max(0, Number(getSetting('aviation.retentionHours')) || 0);
  const cap = PROVIDER_MAX_HOURS[provider];
  return cap == null ? wanted : Math.min(wanted, cap);
}

/** Neue Zeile erst bei Bewegung, Steig- oder Kurswechsel oder spätestens nach 30 s */
export const RECORD_MIN_SEC = 30;
const RECORD_MIN_KM = 1;
const RECORD_MIN_ALT_FT = 300;
const RECORD_MIN_TURN_DEG = 15;

interface Last { at: number; lat: number; lon: number; alt: number | null; track: number | null; seenAt: number }
const lastRecorded = new Map<string, Last>();

export function shouldRecord(prev: Last | undefined, a: Aircraft): boolean {
  if (a.positionAt == null || a.lat == null || a.lon == null) return false;
  if (!prev) return true;
  if (a.positionAt <= prev.at) return false;
  if (a.positionAt - prev.at >= RECORD_MIN_SEC * 1000) return true;
  if (distanceKm(prev.lat, prev.lon, a.lat, a.lon) >= RECORD_MIN_KM) return true;
  if (prev.alt != null && a.altBaroFt != null && Math.abs(prev.alt - a.altBaroFt) >= RECORD_MIN_ALT_FT) return true;
  if ((prev.alt == null) !== (a.altBaroFt == null)) return true; // Start oder Landung
  if (prev.track != null && a.trackDeg != null) {
    const turn = Math.abs(((a.trackDeg - prev.track + 540) % 360) - 180);
    if (turn >= RECORD_MIN_TURN_DEG) return true;
  }
  return false;
}

export const trackRow = (a: Aircraft): Row => ({
  hex: a.hex, flight: a.callsign, reg: a.registration, type: a.typeCode, lat: a.lat, lon: a.lon,
  alt_ft: a.onGround ? null : a.altBaroFt ?? a.altGeomFt, gs_kt: a.gsKt, track: a.trackDeg, vr_fpm: a.baroRateFpm ?? a.geomRateFpm,
  squawk: a.squawk, seen_at: a.positionAt, source_id: a.sourceId,
});

/** Speichert geänderte Positionen. Wirft nie; ein Fehler lässt nur eine Lücke im Verlauf. */
export function recordPositions(list: Aircraft[], now = Date.now()): number {
  if (!isLeader() || !list.length || retentionHours(list[0].sourceId) <= 0) return 0;
  const rows: Row[] = [];
  for (const a of list) {
    if (a.estimated) continue;
    const prev = lastRecorded.get(a.hex);
    if (!shouldRecord(prev, a)) continue;
    lastRecorded.set(a.hex, { at: a.positionAt!, lat: a.lat!, lon: a.lon!, alt: a.onGround ? null : a.altBaroFt, track: a.trackDeg, seenAt: now });
    rows.push(trackRow(a));
  }
  for (const [hex, l] of lastRecorded) if (now - l.seenAt > 15 * 60_000) lastRecorded.delete(hex);
  if (rows.length) rpc('traffic.record_aviation', { rows }).catch((e) => console.error('Flugverlauf nicht gespeichert', e));
  return rows.length;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Gespeicherter Verlauf eines Flugzeugs, älteste Position zuerst */
export async function loadTrack(hex: string, opts: { hours?: number; now?: number } = {}): Promise<TrackPoint[]> {
  const hours = opts.hours ?? retentionHours();
  if (hours <= 0) return [];
  const from = (opts.now ?? Date.now()) - hours * 3_600_000;
  const rows = await rpc('traffic.aviation_track', { hex: hex.toLowerCase(), from });
  return rows.flatMap((r): TrackPoint[] => {
    const at = num(r.seen_at), lat = num(r.lat), lon = num(r.lon);
    if (at == null || lat == null || lon == null) return [];
    return [{ at, lat, lon, altFt: num(r.alt_ft), gsKt: num(r.gs_kt), trackDeg: num(r.track), vrFpm: num(r.vr_fpm), squawk: text(r.squawk), callsign: text(r.flight) }];
  }).sort((a, b) => a.at - b.at);
}

export interface ProfilePoint {
  at: number;
  /** zurückgelegte Strecke seit dem ersten Punkt (NM) */
  distanceNm: number;
  altFt: number | null;
  altM: number | null;
  gsKt: number | null;
  gsKmh: number | null;
  vrFpm: number | null;
}

/** Höhenprofil und Geschwindigkeitsverlauf aus einem Flugverlauf. Lücken (am Boden, ohne Angabe) bleiben null. */
export function flightProfile(points: TrackPoint[]): ProfilePoint[] {
  let dist = 0;
  return points.map((p, i) => {
    if (i) dist += distanceKm(points[i - 1].lat, points[i - 1].lon, p.lat, p.lon) / 1.852;
    return {
      at: p.at, distanceNm: dist, altFt: p.altFt, altM: p.altFt == null ? null : p.altFt * 0.3048,
      gsKt: p.gsKt, gsKmh: p.gsKt == null ? null : p.gsKt * 1.852, vrFpm: p.vrFpm,
    };
  });
}

/** Für Tests */
export const clearTrackMemory = () => lastRecorded.clear();
