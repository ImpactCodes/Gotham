/**
 * Einordnung eines Flugzeugs: Silhouette (`kind`), Ebene (`group`) und Kennzeichnungen des Anbieters.
 *
 * Grundlage sind nur Angaben aus der Antwort: ICAO-Musterkennung (`t`), ADS-B-Emitterkategorie (`category`),
 * Rufzeichen (`flight`) und das Bitfeld `dbFlags`. Unbekannte Muster fallen auf die Emitterkategorie zurück, sonst auf
 * die allgemeine Silhouette. Fracht erkennt die App am Betreiber (ICAO-Kennung im Rufzeichen), weil Frachtversionen
 * meist dieselbe Musterkennung tragen wie Passagierversionen.
 *
 * Militärisch ist ein Flugzeug nur mit gesetztem Bit 1 in `dbFlags` (Datenbank des Anbieters), unbemannt nur mit
 * Emitterkategorie B6 oder einer Musterkennung, die ICAO Doc 8643 einem unbemannten Muster zuordnet (`UAV_TYPES`).
 */
import type { AircraftClass, AircraftGroup } from './types';

/** Bitfeld `dbFlags` von adsb.lol/readsb (Bericht A) */
export const DB_FLAGS = { military: 1, interesting: 2, pia: 4, ladd: 8 } as const;

/** Militärisch nur, wenn der Anbieter es kennzeichnet. Kein Raten aus Rufzeichen oder Adressblöcken. */
export const isMilitary = (dbFlags: unknown): boolean => typeof dbFlags === 'number' && (dbFlags & DB_FLAGS.military) !== 0;

/**
 * Musterkennungen unbemannter Luftfahrzeuge laut ICAO Doc 8643 (Abfrage doc8643.icao.int am 19.12.2026): Q1 MQ-1/RQ-1
 * Predator, Gray Eagle · Q4 RQ-4 Global Hawk, EuroHawk, MQ-4 Triton · Q9 MQ-9 Reaper, Guardian · Q25 MQ-25 Stingray ·
 * Q28 MQ-28 Ghost Bat · Q58 XQ-58 Valkyrie · HRM9 Elbit Hermes 900 · HRON IAI Heron, Harfang · BTB2, BTB3 Bayraktar TB2, TB3 ·
 * AKNC Bayraktar Akıncı · KZLA Bayraktar Kızılelma · ANKA TAI Anka · FLCO Leonardo Falco. Nicht dabei ist Q5: das ist der
 * bemannte Nanchang Q-5.
 */
export const UAV_TYPES: ReadonlySet<string> = new Set(['Q1', 'Q4', 'Q9', 'Q25', 'Q28', 'Q58', 'HRM9', 'HRON', 'BTB2', 'BTB3', 'AKNC', 'KZLA', 'ANKA', 'FLCO']);

/** Unbemannt: Emitterkategorie B6 („Unmanned Aerial Vehicle", DO-260B) oder ein unbemanntes Muster nach ICAO Doc 8643 */
export const isUav = (p: { category: string | null | undefined; typeCode: string | null | undefined }): boolean =>
  (p.category ?? '').toUpperCase() === 'B6' || UAV_TYPES.has((p.typeCode ?? '').toUpperCase());

/** Worauf eine Kennzeichnung beruht, für den Inspector */
export function uavBasis(p: { category: string | null | undefined; typeCode: string | null | undefined }): { de: string; en: string } | null {
  const b6 = (p.category ?? '').toUpperCase() === 'B6';
  const code = (p.typeCode ?? '').toUpperCase();
  const type = UAV_TYPES.has(code);
  if (!b6 && !type) return null;
  const why = (cat: string, pattern: string) => [b6 ? cat : null, type ? pattern : null].filter(Boolean).join(', ');
  return {
    de: `Unbemannt (${why('Emitterkategorie B6', `Muster ${code} laut ICAO Doc 8643`)}).`,
    en: `Unmanned (${why('emitter category B6', `type ${code} per ICAO Doc 8643`)}).`,
  };
}

/* ── Muster (ICAO Doc 8643, Auszug häufiger Kennungen) ───────────────── */
const list = (s: string) => s.trim().split(/\s+/);
const TYPES: [AircraftClass, string[]][] = [
  ['wide', list(`A306 A30B A310 A332 A333 A337 A338 A339 A342 A343 A345 A346 A359 A35K A388 A3ST A124 A225 B741 B742 B743 B744 B748
    B74S BLCF B762 B763 B764 B772 B773 B778 B779 B77L B77W B788 B789 B78X DC10 MD11 L101 IL86 IL96 IL76`)],
  ['narrow', list(`A318 A319 A320 A321 A19N A20N A21N BCS1 BCS3 B712 B721 B722 B732 B733 B734 B735 B736 B737 B738 B739 B37M B38M B39M
    B3XM B752 B753 B461 B462 B463 RJ70 RJ85 RJ1H CRJ1 CRJ2 CRJ7 CRJ9 CRJX E135 E145 E170 E175 E75L E75S E190 E195 E290 E295 F70 F100
    SU95 MD81 MD82 MD83 MD87 MD88 MD90 DC93 T134 T154 T204 C919 AJ27 J328
    C25A C25B C25C C25M C500 C501 C510 C525 C550 C551 C55B C560 C56X C650 C680 C68A C700 C750 CL30 CL35 CL60 GL5T GL7T GLEX GLF2 GLF3
    GLF4 GLF5 GLF6 G150 G280 GALX ASTR WW24 E50P E55P E545 E550 FA10 FA20 FA50 FA6X FA7X FA8X F2TH F900 LJ31 LJ35 LJ40 LJ45 LJ55 LJ60
    LJ70 LJ75 H25B H25C HA4T HDJT PC24 PRM1 SF50 EA50 BE40`)],
  ['turboprop', list(`AT43 AT44 AT45 AT46 AT72 AT73 AT75 AT76 DH8A DH8B DH8C DH8D DHC6 DHC7 SF34 SB20 D328 F27 F50 JS31 JS32 JS41 B190 BE20
    BE30 B350 BE9L BE9T BE99 C208 C212 CN35 C295 PC12 PC6T PC7 PC9 TBM7 TBM8 TBM9 P180 L410 SW3 SW4 AN24 AN26 AN30 AN32 E110 E120 SH36
    M28 KODI P46T C441 C425 PAY1 PAY2 PAY3 PAY4 MU2 EPIC DH2T`)],
  ['prop', list(`C150 C152 C162 C170 C172 C175 C177 C180 C182 C185 C195 C205 C206 C207 C210 P210 T210 C303 C310 C320 C335 C337 C340 C402
    C404 C414 C421 P28A P28B P28R P28T P28U P32R P32T PA18 PA20 PA22 PA24 PA25 PA27 PA30 PA31 PA32 PA34 PA38 PA44 PA46 PA60 SR20 SR22
    S22T DA20 DA40 DA42 DA50 DA62 DV20 BE19 BE23 BE24 BE33 BE35 BE36 BE55 BE58 BE60 BE76 BE95 M20P M20T AA1 AA5 AC11 RV4 RV6 RV7 RV8
    RV9 RV10 RV12 RV14 TB9 TB10 TB20 TB21 DR40 R200 CRUZ G115 G120 Z42 Z43 Z242 AN2 J3 DHC1 DHC2 A210 C42 EV97 CTSW P68 BN2P`)],
  ['helicopter', list(`A109 A119 A139 A169 A189 AS32 AS50 AS55 AS65 B06 B06T B105 B212 B222 B230 B407 B412 B427 B429 B430 B505 BK17 EC20
    EC25 EC30 EC35 EC45 EC55 EC75 H160 EH10 MI2 MI8 R22 R44 R66 S61 S76 S92 H269 H500 G2CA EN28 EN48`)],
  ['glider', list('GLID')],
];
const TYPE_CLASS = new Map<string, AircraftClass>(TYPES.flatMap(([kind, codes]) => codes.map((c) => [c, kind] as const)));

/** Klasse aus der Emitterkategorie, wenn das Muster unbekannt ist (DO-260B) */
const CATEGORY_CLASS: Record<string, AircraftClass> = {
  A1: 'prop', A3: 'narrow', A4: 'narrow', A5: 'wide', A7: 'helicopter', B1: 'glider', B4: 'prop',
};

/** Frachtbetreiber nach ICAO-Kennung */
export const CARGO_OPERATORS = new Set(list(`FDX UPS GEC BOX CLX ICV DHK BCS DHX DAE ABW CKS GTI PAC CAO CKK NCA MPH TAY ABR SWN NPT AHK AJT
  ATN ABX SOO SQC AZG ADB VDA`));

/** Rufzeichen eines Linien- oder Charterbetreibers: drei Buchstaben ICAO-Kennung, dann eine Ziffer (DLH400, EZY98FB) */
const AIRLINE_CALLSIGN = /^([A-Z]{3})(\d[0-9A-Z]{0,4})$/;
export const airlineOf = (callsign: string | null | undefined): string | null => AIRLINE_CALLSIGN.exec(callsign ?? '')?.[1] ?? null;

/**
 * Bodenfahrzeuge, Hindernisse und Bodenstationen sind keine Luftfahrzeuge: Kategorie C1 bis C7 oder die Musterkennung
 * TWR, die die Datenbank des Anbieters Turm- und Prüfsendern gibt (gesehen bei Lübeck `TXLU03`, Kategorie C0).
 */
export const isSurface = (category: string | null | undefined, typeCode?: string | null) =>
  /^C[1-7]$/.test(category ?? '') || (typeCode ?? '').toUpperCase() === 'TWR';

/** Silhouette aus Muster und Kategorie, ohne Betreiber */
export function airframeOf(typeCode: string | null | undefined, category: string | null | undefined): AircraftClass {
  const cat = (category ?? '').toUpperCase();
  if (cat === 'A7') return 'helicopter';
  if (cat === 'B1') return 'glider';
  const byType = typeCode ? TYPE_CLASS.get(typeCode.toUpperCase()) : undefined;
  return byType ?? CATEGORY_CLASS[cat] ?? 'unknown';
}

/** `kind`: Silhouette (Fracht vor Bauform) · `airframe`: Bauform ohne Betreiber, für den Typfilter */
export interface Classified { kind: AircraftClass; airframe: AircraftClass; group: AircraftGroup; airline: string | null }

/**
 * Militärische Flugzeuge bilden eine eigene Gruppe (Kampfjet-Silhouette, Hubschrauber bleiben Hubschrauber), unbemannte
 * die Gruppe `drone`; militärische Drohnen gehören zur Gruppe `military` und tragen die Drohnen-Silhouette.
 */
export function classify(p: { typeCode: string | null; category: string | null; callsign: string | null; dbFlags?: number }): Classified {
  const airframe = airframeOf(p.typeCode, p.category);
  const airline = airlineOf(p.callsign);
  const cat = (p.category ?? '').toUpperCase();
  const out = (kind: AircraftClass, group: AircraftGroup): Classified => ({ kind, airframe, group, airline });
  const uav = isUav(p);
  if (isMilitary(p.dbFlags)) return out(uav ? 'drone' : airframe === 'helicopter' ? 'helicopter' : 'military', 'military');
  if (uav) return out('drone', 'drone');
  if (airframe === 'helicopter') return out('helicopter', 'helicopter');
  if (airline && CARGO_OPERATORS.has(airline) && airframe !== 'glider') return out('cargo', 'cargo');
  if (airframe === 'glider') return out('glider', 'ga');
  const commercial = airline && (airframe === 'narrow' || airframe === 'wide' || airframe === 'turboprop'
    || (airframe === 'unknown' && ['A2', 'A3', 'A4', 'A5'].includes(cat)));
  if (commercial) return out(airframe, 'passenger');
  // Ballone, Fallschirmspringer, Raumfahrzeuge und Fahrzeuge ohne Muster gehören zu keiner Fachebene
  if (airframe === 'unknown' && ['B2', 'B3', 'B7'].includes(cat) && !p.typeCode) return out('unknown', 'other');
  return out(airframe, 'ga');
}

/** Symbolname der Karten-Engine (`props.icon`, siehe `src/modules/map/logic/icons.ts`) */
export const ICON_OF: Record<AircraftClass, string> = {
  prop: 'plane-prop', turboprop: 'plane-turboprop', narrow: 'plane-narrow', wide: 'plane-wide', cargo: 'plane-cargo',
  helicopter: 'helicopter', glider: 'glider', military: 'jet', drone: 'drone', unknown: 'plane',
};

export const CLASS_LABEL: Record<AircraftClass, { de: string; en: string }> = {
  prop: { de: 'Propellerflugzeug', en: 'Piston aircraft' },
  turboprop: { de: 'Turboprop', en: 'Turboprop' },
  narrow: { de: 'Schmalrumpf', en: 'Narrow-body' },
  wide: { de: 'Großraum', en: 'Wide-body' },
  cargo: { de: 'Frachtflugzeug', en: 'Freighter' },
  helicopter: { de: 'Hubschrauber', en: 'Helicopter' },
  glider: { de: 'Segelflugzeug', en: 'Glider' },
  military: { de: 'Militärflugzeug', en: 'Military aircraft' },
  drone: { de: 'Drohne (UAV)', en: 'Drone (UAV)' },
  unknown: { de: 'Unbekannt', en: 'Unknown' },
};

export const GROUP_LABEL: Record<AircraftGroup, { de: string; en: string }> = {
  passenger: { de: 'Passagierflug', en: 'Passenger flight' },
  cargo: { de: 'Frachtflug', en: 'Cargo flight' },
  helicopter: { de: 'Zivilhubschrauber', en: 'Civil helicopter' },
  ga: { de: 'Allgemeine Luftfahrt', en: 'General aviation' },
  military: { de: 'Militärluftfahrt', en: 'Military aviation' },
  drone: { de: 'Drohne (UAV)', en: 'Drone (UAV)' },
  other: { de: 'Sonstiges', en: 'Other' },
};

/** Emitterkategorien nach DO-260B */
export const CATEGORY_LABEL: Record<string, { de: string; en: string }> = {
  A1: { de: 'leicht (< 7 t)', en: 'light (< 7 t)' },
  A2: { de: 'klein (7–34 t)', en: 'small (7–34 t)' },
  A3: { de: 'groß (34–136 t)', en: 'large (34–136 t)' },
  A4: { de: 'groß, starke Wirbelschleppe', en: 'large, high vortex' },
  A5: { de: 'schwer (> 136 t)', en: 'heavy (> 136 t)' },
  A6: { de: 'Hochleistung', en: 'high performance' },
  A7: { de: 'Drehflügler', en: 'rotorcraft' },
  B1: { de: 'Segelflugzeug', en: 'glider' },
  B2: { de: 'leichter als Luft', en: 'lighter than air' },
  B3: { de: 'Fallschirmspringer', en: 'parachutist' },
  B4: { de: 'Ultraleicht', en: 'ultralight' },
  B6: { de: 'unbemannt', en: 'unmanned' },
  B7: { de: 'Raumfahrzeug', en: 'space vehicle' },
};
