/**
 * Antworten der Autobahn-API (verkehr.autobahn.de, Bericht C 4.1) lesen. Koordinaten kommen je nach Dienst als Zahl oder
 * als Text; `point` ist „lat,lon". Werfen heißt „Antwort unbrauchbar", eine leere Liste heißt „keine Meldungen".
 */
import { parseDate } from '@/core/parse/date';
import type { GeoItem, Severity } from '@/core/types';
import type { TrafficEvent, TrafficKind } from './types';

const num = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const yes = (v: unknown) => v === true || v === 'true';
const validLat = (v: number | null): v is number => v != null && Math.abs(v) <= 90 && v !== 0;
const validLon = (v: number | null): v is number => v != null && Math.abs(v) <= 180 && v !== 0;

/** Liste der Autobahnen `{ roads: ["A1", …] }` */
export function parseAutobahnRoads(body: any): string[] {
  if (!body || typeof body !== 'object' || !Array.isArray(body.roads)) throw new Error('Autobahn-API: roads fehlt');
  return [...new Set(body.roads.map(text).filter((r: string | null): r is string => !!r && r.length <= 12))] as string[];
}

const ZONE = 'Europe/Berlin';
/** „17.12.26 um 22:00 Uhr" usw. als Berliner Ortszeit */
const local = (s: string) => parseDate(s, { zone: ZONE });

/** Beginn und Ende aus den Beschreibungszeilen der Autobahn GmbH */
export function timesFromDescription(lines: string[]): { startsAt: number | null; endsAt: number | null } {
  let startsAt: number | null = null;
  let endsAt: number | null = null;
  for (const line of lines) {
    const begin = /^Beginn:\s*(.+?)\s*$/i.exec(line);
    if (begin && startsAt == null) startsAt = local(begin[1]);
    const end = /^Ende:\s*(.+?)\s*$/i.exec(line);
    if (end && endsAt == null) endsAt = local(end[1]);
    // „17.12.26 von 22:00 bis 23:45 Uhr"
    const span = /^(\d{1,2}\.\d{1,2}\.\d{2,4})\s+von\s+(\d{1,2}:\d{2})\s+bis\s+(\d{1,2}:\d{2})\s*Uhr/i.exec(line);
    if (span) {
      startsAt ??= local(`${span[1]} ${span[2]}`);
      if (endsAt == null) {
        let e = local(`${span[1]} ${span[3]}`);
        if (e != null && startsAt != null && e < startsAt) e += 86_400_000; // über Mitternacht
        endsAt = e;
      }
    }
  }
  return { startsAt, endsAt };
}

function lineString(g: any): GeoJSON.LineString | null {
  if (g?.type !== 'LineString' || !Array.isArray(g.coordinates)) return null;
  const coords = g.coordinates
    .map((c: unknown) => (Array.isArray(c) ? [num(c[0]), num(c[1])] : [null, null]))
    .filter(([lon, lat]: (number | null)[]) => validLon(lon) && validLat(lat)) as [number, number][];
  return coords.length >= 2 ? { type: 'LineString', coordinates: coords } : null;
}

/** Meldungen eines Dienstes (`{ warning: [...] }`, `{ closure: [...] }`, `{ roadworks: [...] }`) */
export function parseAutobahnList(body: any, kind: TrafficKind, road: string, fetchedAt: number): TrafficEvent[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Autobahn-API: Objekt erwartet');
  const list = body[kind];
  if (!Array.isArray(list)) throw new Error(`Autobahn-API: ${kind} fehlt`);
  const out: TrafficEvent[] = [];
  for (const r of list) {
    const id = text(r?.identifier);
    if (!id) continue;
    let lat = num(r.coordinate?.lat), lon = num(r.coordinate?.long ?? r.coordinate?.lon);
    if (!validLat(lat) || !validLon(lon)) {
      const [a, b] = String(r.point ?? '').split(',').map(num);
      lat = a ?? null; lon = b ?? null;
    }
    if (!validLat(lat) || !validLon(lon)) continue;
    const title = text(r.title) ?? road;
    const description = Array.isArray(r.description) ? r.description.map((l: unknown) => (typeof l === 'string' ? l.trim() : '')) : [];
    const fromText = timesFromDescription(description);
    const impact = r.impact && typeof r.impact === 'object'
      ? { lower: text(r.impact.lower), upper: text(r.impact.upper), symbols: Array.isArray(r.impact.symbols) ? r.impact.symbols.filter((s: unknown) => typeof s === 'string') : [] }
      : null;
    out.push({
      id, kind, road: /^\s*(A\s?\d+[a-z]?)\s*\|/i.exec(title)?.[1].replace(/\s/g, '') ?? road, title,
      direction: text(r.subtitle)?.replace(/\s*->\s*/g, ' → ') ?? null,
      lat, lon, geometry: lineString(r.geometry),
      description: description.filter((l: string, i: number, all: string[]) => l || (i > 0 && all[i - 1])),
      blocked: yes(r.isBlocked), future: yes(r.future),
      startsAt: parseDate(text(r.startTimestamp)) ?? fromText.startsAt, endsAt: fromText.endsAt,
      delayMin: num(r.delayTimeValue), speedKmh: num(r.averageSpeed), trafficType: text(r.abnormalTrafficType),
      impact, origin: text(r.source), fetchedAt,
    });
  }
  return out;
}

/** Schwere: gesperrte Strecke 4, Sperrung 3, Stau ab 30 min 3, ab 10 min 2, Baustelle 1; Angekündigtes eine Stufe niedriger. */
export function trafficSeverity(e: TrafficEvent): Severity {
  let s: number;
  if (e.blocked) s = e.kind === 'roadworks' ? 2 : 4;
  else if (e.kind === 'closure') s = 3;
  else if (e.kind === 'roadworks') s = 1;
  else s = (e.delayMin ?? 0) >= 30 ? 3 : (e.delayMin ?? 0) >= 10 ? 2 : 1;
  if (e.future) s -= 1;
  return Math.max(1, Math.min(4, s)) as Severity;
}

const KIND_LABEL: Record<TrafficKind, string> = { warning: 'Verkehrsmeldung', closure: 'Sperrung', roadworks: 'Baustelle' };

/** Meldung als Kartenobjekt; Kennung `autobahn:<identifier>` (gleiche Baustelle in Sperrung und Baustelle = ein Objekt) */
export function trafficItem(e: TrafficEvent, layerId: string): GeoItem {
  const lines = e.description.filter(Boolean);
  return {
    id: `autobahn:${e.id}`, layerId, lat: e.lat, lon: e.lon, ...(e.geometry ? { geometry: e.geometry } : {}),
    title: e.title, summary: [e.direction, ...lines.slice(0, 8)].filter(Boolean).join('\n') || undefined,
    severity: trafficSeverity(e), status: e.future ? 'future' : e.blocked ? 'blocked' : 'active', category: e.kind,
    eventTime: e.startsAt ?? undefined, fetchedAt: e.fetchedAt, country: 'DE', region: e.road,
    sourceId: 'autobahn', sourceName: 'Autobahn GmbH des Bundes',
    ...(e.delayMin != null ? { value: e.delayMin, unit: 'min' } : {}),
    props: {
      icon: e.kind === 'roadworks' ? 'road' : 'warning', kind: e.kind, kindLabel: KIND_LABEL[e.kind], road: e.road, direction: e.direction,
      blocked: e.blocked, future: e.future, startsAt: e.startsAt, endsAt: e.endsAt, delayMin: e.delayMin, speedKmh: e.speedKmh,
      trafficType: e.trafficType, impact: e.impact, origin: e.origin, description: e.description, identifier: e.id,
    },
  };
}
