/**
 * Schiffsverläufe über `traffic.record_maritime` und `traffic.maritime_track` (Vertrag, Tabelle `maritime_records`).
 * Gespeichert werden nur geänderte Positionen je Schiff, nur im führenden Fenster und nur, solange die Speicherdauer > 0 ist.
 *
 * Speicherfristen: Digitraffic steht unter CC BY 4.0 und begrenzt die Speicherdauer nicht (Bericht A); es gilt deshalb die
 * Einstellung `maritime.retentionHours`. `PROVIDER_MAX_HOURS` nimmt Grenzen künftiger Anbieter auf. Aus der eingebetteten
 * VesselFinder-Karte wird nichts gelesen und nichts gespeichert. Gelöscht wird über `maintenance.prune` mit `maritimeHours`.
 */
import type { Row } from '@/core/contracts';
import { distanceKm } from '@/core/format';
import { isLeader } from '@/core/leader';
import { rpc } from '@/core/rpc';
import { retentionSetting } from './settings';
import type { MaritimeProvider, TrackPoint, Vessel } from './types';

export const PROVIDER_MAX_HOURS: Record<MaritimeProvider, number | null> = { digitraffic: null };

/** Speicherdauer in Stunden: Einstellung, begrenzt durch die Frist des Anbieters */
export function retentionHours(provider: MaritimeProvider = 'digitraffic'): number {
  const wanted = retentionSetting();
  const cap = PROVIDER_MAX_HOURS[provider];
  return cap == null ? wanted : Math.min(wanted, cap);
}

/** Neue Zeile bei Bewegung ab 100 m, Kursänderung ab 10°, neuem Navigationsstatus oder spätestens nach 5 min */
export const RECORD_MIN_SEC = 300;
const RECORD_MIN_KM = 0.1;
const RECORD_MIN_TURN_DEG = 10;

interface Last { at: number; lat: number; lon: number; cog: number | null; nav: number | null; seenAt: number }
const lastRecorded = new Map<string, Last>();

export function shouldRecord(prev: Last | undefined, v: Vessel): boolean {
  if (v.positionAt == null || v.lat == null || v.lon == null) return false;
  if (!prev) return true;
  if (v.positionAt <= prev.at) return false;
  if (v.positionAt - prev.at >= RECORD_MIN_SEC * 1000) return true;
  if (distanceKm(prev.lat, prev.lon, v.lat, v.lon) >= RECORD_MIN_KM) return true;
  if ((v.navStatus?.code ?? null) !== prev.nav) return true;
  if (prev.cog != null && v.cogDeg != null && Math.abs(((v.cogDeg - prev.cog + 540) % 360) - 180) >= RECORD_MIN_TURN_DEG) return true;
  return false;
}

export const trackRow = (v: Vessel): Row => ({
  mmsi: v.mmsi, name: v.name, lat: v.lat, lon: v.lon, sog_kt: v.sogKt, cog: v.cogDeg, heading: v.headingDeg,
  nav_status: v.navStatus?.code ?? null, seen_at: v.positionAt, source_id: v.sourceId,
});

/** Speichert geänderte Positionen. Wirft nie; ein Fehler lässt nur eine Lücke im Verlauf. */
export function recordPositions(list: Vessel[], now = Date.now()): number {
  if (!isLeader() || !list.length || retentionHours(list[0].provider) <= 0) return 0;
  const rows: Row[] = [];
  for (const v of list) {
    if (v.outdated) continue;
    const prev = lastRecorded.get(v.mmsi);
    if (!shouldRecord(prev, v)) continue;
    lastRecorded.set(v.mmsi, { at: v.positionAt!, lat: v.lat!, lon: v.lon!, cog: v.cogDeg, nav: v.navStatus?.code ?? null, seenAt: now });
    rows.push(trackRow(v));
  }
  for (const [mmsi, l] of lastRecorded) if (now - l.seenAt > 3 * 3_600_000) lastRecorded.delete(mmsi);
  if (rows.length) rpc('traffic.record_maritime', { rows }).catch((e) => console.error('Schiffsverlauf nicht gespeichert', e));
  return rows.length;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Gespeicherter Verlauf eines Schiffs innerhalb der Speicherdauer, älteste Position zuerst */
export async function loadTrack(mmsi: string, opts: { hours?: number; now?: number } = {}): Promise<TrackPoint[]> {
  const hours = opts.hours ?? retentionHours();
  if (hours <= 0 || !/^\d{9}$/.test(mmsi)) return [];
  const from = (opts.now ?? Date.now()) - hours * 3_600_000;
  const rows = await rpc('traffic.maritime_track', { mmsi, from });
  return rows.flatMap((r): TrackPoint[] => {
    const at = num(r.seen_at), lat = num(r.lat), lon = num(r.lon);
    if (at == null || lat == null || lon == null) return [];
    return [{ at, lat, lon, sogKt: num(r.sog_kt), cogDeg: num(r.cog), headingDeg: num(r.heading), navStatus: num(r.nav_status), name: text(r.name) }];
  }).sort((a, b) => a.at - b.at);
}

/** Zurückgelegte Strecke eines Verlaufs in NM */
export function trackDistanceNm(points: TrackPoint[]): number {
  let km = 0;
  for (let i = 1; i < points.length; i++) km += distanceKm(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
  return km / 1.852;
}

/** Für Tests */
export const clearTrackMemory = () => lastRecorded.clear();
