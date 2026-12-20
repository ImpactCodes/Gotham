/**
 * Suche nach Flugnummer, Rufzeichen, Fluggesellschaft, Kennzeichen, HEX-Code oder Muster und Filter nach Flugzeugtyp.
 * Groß- und Kleinschreibung, Leerzeichen und Bindestriche spielen keine Rolle („LH 400" findet DLH400, „d-aibd" D-AIBD).
 */
import { inBBox } from '@/core/layer-runtime';
import type { BBox } from '@/core/types';
import { airlineByIcao, callsignsForFlightNumber, searchAirlines } from './airlines';
import type { Aircraft, AircraftClass, AircraftGroup } from './types';

export interface AircraftQuery {
  /** Freitext: Flugnummer (LH400), Rufzeichen (DLH400), Betreiber (Lufthansa, DLH), Kennzeichen, HEX, Muster (A320) */
  text?: string;
  /** Silhouetten (`cargo` für Frachtbetreiber) */
  kinds?: AircraftClass[];
  groups?: AircraftGroup[];
  /**
   * Typfilter: Klassen (`narrow`, `helicopter` …) oder ICAO-Musterkennungen; eine Kennung wirkt auch als Anfang („B73"
   * findet B737, B738, B739). Leere Liste = alle. Entspricht `aviation.typeFilter`.
   */
  types?: string[];
  /** Betreiber (ICAO-Kennung) */
  airline?: string;
  /** am Boden befindliche Flugzeuge einbeziehen; Standard `aviation.showGround` */
  includeGround?: boolean;
  /** nur im Kartenausschnitt */
  inView?: boolean;
  sort?: 'callsign' | 'altitude' | 'speed' | 'age';
  limit?: number;
}

const norm = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[\s-]/g, '');
const CLASSES: readonly string[] = ['prop', 'turboprop', 'narrow', 'wide', 'cargo', 'helicopter', 'glider', 'military', 'drone', 'unknown'];

/** Passt ein Flugzeug zum Typfilter? */
export function matchesType(a: Aircraft, types: readonly string[] | undefined): boolean {
  if (!types?.length) return true;
  return types.some((t) => {
    const v = t.trim();
    if (CLASSES.includes(v.toLowerCase())) return a.kind === v.toLowerCase() || a.airframe === v.toLowerCase();
    const code = norm(v);
    return !!code && !!a.typeCode && a.typeCode.startsWith(code);
  });
}

/** Passt ein Flugzeug zum Suchtext? */
export function matchesText(a: Aircraft, text: string | undefined): boolean {
  const q = norm(text);
  if (!q) return true;
  const callsign = norm(a.callsign);
  if (callsign.includes(q) || norm(a.registration).includes(q) || a.hex.toUpperCase() === q || (a.typeCode && a.typeCode === q)) return true;
  if (a.airline && a.airline === q) return true;
  if (callsignsForFlightNumber(text ?? '').some((c) => callsign === c)) return true;
  if (q.length >= 3 && a.airline) {
    const name = airlineByIcao(a.airline)?.name;
    if (name && norm(name).includes(q)) return true;
  }
  return false;
}

export function filterAircraft(list: Aircraft[], q: AircraftQuery, bbox?: BBox): Aircraft[] {
  const airlines = q.text && q.text.trim().length >= 3 ? new Set(searchAirlines(q.text).map((a) => a.icao)) : null;
  let out = list.filter((a) => {
    if (q.includeGround === false && a.onGround) return false;
    if (q.kinds?.length && !q.kinds.includes(a.kind)) return false;
    if (q.groups?.length && !q.groups.includes(a.group)) return false;
    if (q.airline && a.airline !== q.airline.toUpperCase()) return false;
    if (!matchesType(a, q.types)) return false;
    if (bbox && (a.lat == null || a.lon == null || !inBBox(bbox, a.lon, a.lat))) return false;
    return matchesText(a, q.text) || (!!airlines && !!a.airline && airlines.has(a.airline));
  });
  if (q.sort) {
    const key: Record<NonNullable<AircraftQuery['sort']>, (a: Aircraft) => number | string> = {
      callsign: (a) => a.callsign ?? a.registration ?? a.hex,
      altitude: (a) => -(a.onGround ? -1 : a.altBaroFt ?? a.altGeomFt ?? -1),
      speed: (a) => -(a.gsKt ?? -1),
      age: (a) => -(a.positionAt ?? 0),
    };
    const k = key[q.sort];
    out = [...out].sort((x, y) => { const a = k(x), b = k(y); return a < b ? -1 : a > b ? 1 : 0; });
  }
  return q.limit ? out.slice(0, q.limit) : out;
}
