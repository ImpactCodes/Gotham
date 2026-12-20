/**
 * AIS-Kodierung nach ITU-R M.1371 und M.585: Sonderwerte, Schiffstypen, Navigationsstatus, Maße, ETA, MMSI-Aufbau, IMO-Prüfziffer.
 *
 * Sonderwerte „nicht verfügbar": Kurs 360, Vorausrichtung 511, Fahrt 102,3 kn, Drehrate −128, Breite 91, Länge 181,
 * Tiefgang 0, Sekundenfeld 60. Sie werden zu `null`. Obergrenzen (Fahrt 102,2 kn, Tiefgang 25,5 m, Maße 511 m / 63 m)
 * heißen „so viel oder mehr" und werden als `…AtLeast` gekennzeichnet.
 */
import type { Bi } from '@/core/types';
import type { Dimensions, Eta, NavStatus, PositionMode, RateOfTurn, ShipType, StationKind, VesselCategory } from './types';

export const num = (v: unknown): number | null => {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Text ohne AIS-Füllzeichen „@" und überzählige Leerzeichen; leer wird null */
export function aisText(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/@+$/g, '').replace(/@/g, ' ').replace(/\s+/g, ' ').trim();
  return s || null;
}

/* ── Bewegung ─────────────────────────────────────────────────────────── */
/** Fahrt über Grund: 102,3 = nicht verfügbar, 102,2 = 102,2 kn oder mehr */
export function sog(v: unknown): { kt: number | null; atLeast: boolean } {
  const n = num(v);
  if (n == null || n < 0) return { kt: null, atLeast: false };
  const tenths = Math.round(n * 10);
  if (tenths >= 1023) return { kt: null, atLeast: false };
  if (tenths === 1022) return { kt: 102.2, atLeast: true };
  return { kt: tenths / 10, atLeast: false };
}

/** Kurs über Grund 0 … 359,9°; 360 = nicht verfügbar */
export function cog(v: unknown): number | null {
  const n = num(v);
  return n == null || n < 0 || n >= 360 ? null : n;
}

/** Rechtweisende Vorausrichtung 0 … 359°; 511 = nicht verfügbar */
export function heading(v: unknown): number | null {
  const n = num(v);
  return n == null || n < 0 || n > 359 ? null : n;
}

/**
 * Drehrate ROT_AIS = 4,733 · √(ROT in °/min). −128 nicht verfügbar, ±127 schneller als 5° je 30 s ohne Wendeanzeiger,
 * ±126 = 708°/min oder mehr.
 */
export function rateOfTurn(v: unknown): RateOfTurn | null {
  const n = num(v);
  if (n == null || n === -128 || n < -128 || n > 127) return null;
  if (n === 0) return { degPerMin: 0, direction: null, fast: false };
  const direction = n > 0 ? 'right' : 'left';
  if (Math.abs(n) === 127) return { degPerMin: null, direction, fast: true };
  const deg = Math.round((n / 4.733) ** 2 * 10) / 10;
  return { degPerMin: n > 0 ? deg : -deg, direction, fast: false };
}

/** Sekundenfeld der Positionsmeldung */
export function positionMode(v: unknown): PositionMode {
  const n = num(v);
  if (n == null || n === 60) return 'unknown';
  if (n >= 0 && n <= 59) return 'normal';
  return n === 61 ? 'manual' : n === 62 ? 'dead-reckoning' : n === 63 ? 'inoperative' : 'unknown';
}

/** Gültige Koordinaten; AIS meldet 91° Breite und 181° Länge für „nicht verfügbar" */
export const validPosition = (lat: number | null, lon: number | null): boolean =>
  lat != null && lon != null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);

/* ── Navigationsstatus ────────────────────────────────────────────────── */
const NAV: Record<number, [key: string, de: string, en: string]> = {
  0: ['underway', 'In Fahrt unter Maschine', 'Under way using engine'],
  1: ['anchored', 'Vor Anker', 'At anchor'],
  2: ['not-under-command', 'Manövrierunfähig', 'Not under command'],
  3: ['restricted', 'Manövrierbehindert', 'Restricted manoeuvrability'],
  4: ['constrained', 'Tiefgangbehindert', 'Constrained by her draught'],
  5: ['moored', 'Festgemacht', 'Moored'],
  6: ['aground', 'Auf Grund', 'Aground'],
  7: ['fishing', 'Beim Fischen', 'Engaged in fishing'],
  8: ['sailing', 'In Fahrt unter Segel', 'Under way sailing'],
  9: ['reserved-hsc', 'Reserviert (HSC)', 'Reserved (HSC)'],
  10: ['reserved-wig', 'Reserviert (WIG)', 'Reserved (WIG)'],
  11: ['towing-astern', 'Schleppt achteraus', 'Towing astern'],
  12: ['pushing', 'Schiebt oder schleppt längsseits', 'Pushing ahead or towing alongside'],
  13: ['reserved', 'Reserviert', 'Reserved'],
  14: ['emergency-beacon', 'Notsender aktiv (AIS-SART, MOB, EPIRB)', 'AIS-SART, MOB or EPIRB active'],
};
/** 15 heißt „nicht definiert" und wird zu null */
export function navStatus(v: unknown): NavStatus | null {
  const n = num(v);
  const e = n == null ? undefined : NAV[n];
  return e ? { code: n!, key: e[0], label: { de: e[1], en: e[2] } } : null;
}
export const NAV_STATUS_CODES = Object.keys(NAV).map(Number);

/** In Fahrt: mindestens 0,5 kn und weder vor Anker, festgemacht noch auf Grund */
export const MOVING_MIN_KT = 0.5;
export const isMoving = (sogKt: number | null, nav: NavStatus | null): boolean =>
  sogKt != null && sogKt >= MOVING_MIN_KT && !(nav && [1, 5, 6].includes(nav.code));

/* ── Schiffstyp ───────────────────────────────────────────────────────── */
const HAZARD = ['A', 'B', 'C', 'D'] as const;
const T = (de: string, en: string): Bi => ({ de, en });
const SINGLE: Record<number, [Bi, VesselCategory]> = {
  30: [T('Fischereifahrzeug', 'Fishing'), 'fishing'],
  31: [T('Schleppverband', 'Towing'), 'tug'],
  32: [T('Schleppverband über 200 m Länge oder 25 m Breite', 'Towing, length over 200 m or breadth over 25 m'), 'tug'],
  33: [T('Bagger- oder Unterwasserarbeiten', 'Dredging or underwater operations'), 'special'],
  34: [T('Taucherarbeiten', 'Diving operations'), 'special'],
  35: [T('Militärische Operationen', 'Military operations'), 'military'],
  36: [T('Segelfahrzeug', 'Sailing'), 'sailing'],
  37: [T('Sportboot', 'Pleasure craft'), 'pleasure'],
  50: [T('Lotsenfahrzeug', 'Pilot vessel'), 'special'],
  51: [T('Such- und Rettungsfahrzeug', 'Search and rescue vessel'), 'special'],
  52: [T('Schlepper', 'Tug'), 'tug'],
  53: [T('Hafenversorger', 'Port tender'), 'special'],
  54: [T('Ölbekämpfungsfahrzeug', 'Anti-pollution equipment'), 'special'],
  55: [T('Behördenfahrzeug (Strafverfolgung)', 'Law enforcement'), 'special'],
  58: [T('Krankentransport', 'Medical transport'), 'special'],
  59: [T('Nicht kriegführendes Schiff (RR Res. 18)', 'Noncombatant ship (RR Res. 18)'), 'special'],
};
const DECADE: Record<number, [Bi, VesselCategory]> = {
  2: [T('Bodeneffektfahrzeug (WIG)', 'Wing in ground'), 'wig'],
  4: [T('Hochgeschwindigkeitsfahrzeug (HSC)', 'High-speed craft'), 'hsc'],
  6: [T('Passagierschiff', 'Passenger ship'), 'passenger'],
  7: [T('Frachtschiff', 'Cargo ship'), 'cargo'],
  8: [T('Tanker', 'Tanker'), 'tanker'],
  9: [T('Sonstiges Schiff', 'Other type'), 'other'],
};

/** Schiffstyp und Kategorie aus dem gemeldeten Code (0 = nicht verfügbar, 1–19 und Lücken reserviert) */
export function shipType(v: unknown): ShipType {
  const n = num(v);
  if (n == null || n <= 0 || n > 99 || !Number.isInteger(n)) return { code: n != null && n > 0 ? n : null, label: T('Typ nicht angegeben', 'Type not available'), category: 'unknown', hazard: null };
  const single = SINGLE[n];
  if (single) return { code: n, label: single[0], category: single[1], hazard: null };
  const decade = DECADE[Math.floor(n / 10)];
  if (decade) {
    const d = n % 10;
    const hazard = d >= 1 && d <= 4 ? HAZARD[d - 1] : null;
    const extra: Bi = hazard ? T(`, Gefahrgut Kategorie ${hazard}`, `, hazardous category ${hazard}`)
      : d === 9 || d === 0 ? T('', '') : T(' (reservierter Untertyp)', ' (reserved subtype)');
    return { code: n, label: { de: decade[0].de + extra.de, en: decade[0].en + extra.en }, category: decade[1], hazard };
  }
  return { code: n, label: T(`Reservierter Typ ${n}`, `Reserved type ${n}`), category: 'other', hazard: null };
}

export const CATEGORY_LABEL: Record<VesselCategory, Bi> = {
  cargo: T('Frachtschiff (auch Container, Massengut, Ro-Ro)', 'Cargo ship (incl. container, bulk, ro-ro)'),
  tanker: T('Tanker', 'Tanker'),
  passenger: T('Passagierschiff (auch Fähre und Kreuzfahrt)', 'Passenger ship (incl. ferry and cruise)'),
  fishing: T('Fischereifahrzeug', 'Fishing vessel'),
  sailing: T('Segelfahrzeug', 'Sailing vessel'),
  pleasure: T('Sportboot', 'Pleasure craft'),
  tug: T('Schlepper und Schleppverband', 'Tug and towing'),
  hsc: T('Hochgeschwindigkeitsfahrzeug', 'High-speed craft'),
  special: T('Sonder- und Behördenfahrzeug', 'Special and authority vessel'),
  wig: T('Bodeneffektfahrzeug', 'Wing in ground'),
  other: T('Sonstiges Schiff', 'Other vessel'),
  unknown: T('Typ unbekannt', 'Type unknown'),
  military: T('Militärisch (ausgefiltert)', 'Military (filtered out)'),
};

/** Wünsche aus 07.4/15, die der AIS-Schiffstyp nicht hergibt: Statt zu raten, nennt die Oberfläche diesen Grund. */
export const INDISTINGUISHABLE: Record<'container' | 'cruise' | 'ferry', { within: VesselCategory; note: Bi }> = {
  container: {
    within: 'cargo',
    note: T(
      'Nicht unterscheidbar: AIS kennt nur den Typ „Frachtschiff" (70–79). Ob ein Schiff Container, Schüttgut oder Stückgut fährt, steht nicht in den AIS-Daten. Containerschiffe erscheinen in der Ebene „Frachtschiffe".',
      'Not distinguishable: AIS only knows the type "cargo ship" (70–79). Whether a ship carries containers, bulk or general cargo is not in the AIS data. Container ships appear in the layer "Cargo ships".',
    ),
  },
  cruise: {
    within: 'passenger',
    note: T(
      'Nicht unterscheidbar: AIS kennt nur den Typ „Passagierschiff" (60–69). Kreuzfahrtschiffe, Fähren und Ausflugsschiffe melden denselben Typ. Sie erscheinen in der Ebene „Passagierschiffe".',
      'Not distinguishable: AIS only knows the type "passenger ship" (60–69). Cruise ships, ferries and excursion boats report the same type. They appear in the layer "Passenger ships".',
    ),
  },
  ferry: {
    within: 'passenger',
    note: T(
      'Nicht unterscheidbar: AIS kennt nur den Typ „Passagierschiff" (60–69). Fähren, Kreuzfahrt- und Ausflugsschiffe melden denselben Typ. Sie erscheinen in der Ebene „Passagierschiffe".',
      'Not distinguishable: AIS only knows the type "passenger ship" (60–69). Ferries, cruise ships and excursion boats report the same type. They appear in the layer "Passenger ships".',
    ),
  },
};

/* ── Maße und Tiefgang ────────────────────────────────────────────────── */
/**
 * Länge = A + B, Breite = C + D. 0 heißt unbekannt; ohne bekannten Bezugspunkt meldet das Schiff A = C = 0 und die Maße in B und D.
 * A und B enden bei 511 m, C und D bei 63 m („oder mehr").
 */
export function dimensions(a: unknown, b: unknown, c: unknown, d: unknown): Dimensions {
  const m = (v: unknown, max: number) => { const n = num(v); return n == null || n < 0 || n > max ? null : n; };
  const [A, B, C, D] = [m(a, 511), m(b, 511), m(c, 63), m(d, 63)];
  const length = (A ?? 0) + (B ?? 0);
  const beam = (C ?? 0) + (D ?? 0);
  return {
    lengthM: length > 0 ? length : null, beamM: beam > 0 ? beam : null,
    lengthAtLeast: length > 0 && (A === 511 || B === 511), beamAtLeast: beam > 0 && (C === 63 || D === 63),
    toBowM: A || null, toSternM: B || null, toPortM: C || null, toStarboardM: D || null,
  };
}

/** Tiefgang in Dezimetern (Digitraffic liefert das Rohfeld): 0 nicht verfügbar, 255 = 25,5 m oder mehr */
export function draught(v: unknown): { m: number | null; atLeast: boolean } {
  const n = num(v);
  if (n == null || n <= 0 || n > 255) return { m: null, atLeast: false };
  return { m: Math.round(n) / 10, atLeast: n >= 255 };
}

/* ── ETA ──────────────────────────────────────────────────────────────── */
const HALF_YEAR = 183 * 86_400_000;

/**
 * Gemeldete Ankunftszeit aus dem AIS-Bitfeld: Monat (Bits 19–16), Tag (15–11), Stunde (10–6), Minute (5–0), UTC.
 * Monat 0 und Tag 0 heißen „nicht verfügbar", Stunde 24 und Minute 60 ebenso. Ein Jahr enthält AIS nicht: Es zählt das
 * Jahr, in dem die ETA höchstens ein halbes Jahr vom Meldezeitpunkt `ref` entfernt liegt.
 */
export function decodeEta(raw: unknown, ref: number): Eta | null {
  const n = num(raw);
  if (n == null || n <= 0 || !Number.isInteger(n) || n >= 1 << 20) return null;
  const month = (n >> 16) & 0xf, day = (n >> 11) & 0x1f, hour = (n >> 6) & 0x1f, minute = n & 0x3f;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const h = hour <= 23 ? hour : null;
  const min = h != null && minute <= 59 ? minute : null;
  const at = (year: number) => {
    const t = Date.UTC(year, month - 1, day, h ?? 0, min ?? 0);
    return new Date(t).getUTCDate() === day ? t : null; // 31. Februar gibt es nicht
  };
  const year = new Date(ref).getUTCFullYear();
  let t = at(year);
  if (t != null && t < ref - HALF_YEAR) t = at(year + 1);
  else if (t != null && t > ref + HALF_YEAR) t = at(year - 1);
  if (t == null) return null;
  return { at: t, month, day, hour: h, minute: min, precision: h == null ? 'day' : min == null ? 'hour' : 'minute', yearInferred: true, raw: n };
}

/* ── MMSI und IMO ─────────────────────────────────────────────────────── */
/** Art der Funkstelle aus dem Aufbau der MMSI (ITU-R M.585) */
export function stationKind(mmsi: string): StationKind {
  if (!/^\d{9}$/.test(mmsi)) return 'invalid';
  if (mmsi.startsWith('00')) return 'coast';
  if (mmsi.startsWith('0')) return 'group';
  if (mmsi.startsWith('111')) return 'sar-aircraft';
  if (mmsi.startsWith('970')) return 'sart';
  if (mmsi.startsWith('972')) return 'mob';
  if (mmsi.startsWith('974')) return 'epirb';
  if (mmsi.startsWith('98')) return 'aux-craft';
  if (mmsi.startsWith('99')) return 'aton';
  if (mmsi.startsWith('8')) return 'handheld';
  return /^[2-7]/.test(mmsi) ? 'ship' : 'invalid';
}

/** Schiffe und Beiboote/Tender eines Mutterschiffs zählen als Schiffe, alles andere nicht */
export const isVesselStation = (k: StationKind) => k === 'ship' || k === 'aux-craft';

/** MMSI als neunstelliger Text oder null */
export function mmsiOf(v: unknown): string | null {
  const n = num(v);
  if (n != null) return Number.isInteger(n) && n > 0 && n < 1e9 ? String(n).padStart(9, '0') : null;
  return typeof v === 'string' && /^\d{9}$/.test(v.trim()) ? v.trim() : null;
}

/** IMO-Nummer: sieben Ziffern, die letzte ist die Prüfziffer (gewichtete Summe 7…2 modulo 10) */
export function validImo(imo: string | null | undefined): boolean {
  if (!imo || !/^\d{7}$/.test(imo)) return false;
  const d = [...imo].map(Number);
  return d.slice(0, 6).reduce((s, x, i) => s + x * (7 - i), 0) % 10 === d[6];
}

export function imoOf(v: unknown): string | null {
  const n = num(v);
  return n != null && Number.isInteger(n) && n >= 1_000_000 && n <= 9_999_999 ? String(n) : null;
}
