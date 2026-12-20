/**
 * Datenmodell des Flugradars. Einheiten stehen im Feldnamen: Ft (Fuß), Kt (Knoten), Fpm (Fuß je Minute), Deg (Grad),
 * Nm (nautische Meilen), Sec (Sekunden); Zeitpunkte (`…At`) sind Epoch-Millisekunden (UTC).
 */
import type { Bi } from '@/core/types';

/** Anbieter der Live-Positionen. adsb.lol ist der Standard, OpenSky braucht einen Zugang. */
export type AviationProvider = 'adsblol' | 'opensky';

/**
 * Silhouette auf der Karte (Anforderung 14). `military`: Kampfjet für militärisch gekennzeichnete Flächenflugzeuge,
 * `drone`: unbemannte Luftfahrzeuge (AIR2).
 */
export type AircraftClass = 'prop' | 'turboprop' | 'narrow' | 'wide' | 'cargo' | 'helicopter' | 'glider' | 'military' | 'drone' | 'unknown';

/**
 * Zuordnung zu den Ebenen aus 07.3 und AIR2. `military`: Ebene „Militärluftfahrt" (auch militärische Drohnen),
 * `drone`: zivile Drohnen, Ebene „Drohnen (UAV)". `other`: Ballone ohne Muster und Ähnliches, nur in „Live-Flugverkehr".
 */
export type AircraftGroup = 'passenger' | 'cargo' | 'helicopter' | 'ga' | 'military' | 'drone' | 'other';

export interface Aircraft {
  /** `${sourceId}:${hex}`, zugleich `GeoItem.id` */
  id: string;
  /** ICAO-24-Bit-Adresse, klein geschrieben. Beginnt sie mit „~", ist es keine ICAO-Adresse (TIS-B, Mode-S ohne Kennung). */
  hex: string;
  sourceId: AviationProvider;
  /** Rufzeichen (`flight` ohne Füllzeichen) */
  callsign: string | null;
  registration: string | null;
  /** ICAO-Musterkennung, z. B. A320 */
  typeCode: string | null;
  /** ADS-B-Emitterkategorie A0 bis C7 */
  category: string | null;
  lat: number | null;
  lon: number | null;
  /** Barometrische Höhe (Druckhöhe bezogen auf 1013,25 hPa). null am Boden oder ohne Angabe. */
  altBaroFt: number | null;
  /** Geometrische Höhe über dem WGS84-Ellipsoid (GNSS) */
  altGeomFt: number | null;
  /** `alt_baro: "ground"` bei adsb.lol, `on_ground` bei OpenSky */
  onGround: boolean;
  /** Flight Level aus der Druckhöhe (Hunderter Fuß, gerundet). null am Boden, ohne Druckhöhe oder bei negativer Höhe. */
  flightLevel: number | null;
  gsKt: number | null;
  iasKt: number | null;
  tasKt: number | null;
  mach: number | null;
  /** Kurs über Grund, rechtweisend */
  trackDeg: number | null;
  /** Steuerkurs, rechtweisend */
  headingDeg: number | null;
  baroRateFpm: number | null;
  geomRateFpm: number | null;
  /** Transpondercode, vierstellig oktal als Text */
  squawk: string | null;
  /** Notfallart laut Anbieter (`none`, `general`, `lifeguard`, `minfuel`, `nordo`, `unlawful`, `downed`) */
  emergency: string | null;
  navQnhHpa: number | null;
  /** am Autopiloten gewählte Höhe */
  navAltitudeFt: number | null;
  windDirDeg: number | null;
  windKt: number | null;
  oatC: number | null;
  /** adsb.lol: adsb_icao, mlat, tisb_icao …; OpenSky: adsb, asterix, mlat, flarm */
  positionSource: string | null;
  /** nur OpenSky: Land der Registrierung laut ICAO-Adressblock */
  originCountry: string | null;
  /** Sekunden seit der letzten Positionsmeldung, bezogen auf `reportedAt` */
  seenPosSec: number | null;
  /** Sekunden seit der letzten Nachricht überhaupt */
  seenSec: number | null;
  /** Zeitpunkt der letzten Positionsmeldung */
  positionAt: number | null;
  /** Zeitstempel der Anbieterantwort */
  reportedAt: number;
  /** Abrufzeit */
  fetchedAt: number;
  rssi: number | null;
  messages: number | null;
  /** Bitfeld des Anbieters: 1 militärisch, 2 interessant, 4 PIA, 8 LADD. Fehlt es, ist es 0. */
  dbFlags: number;
  /** `dbFlags` Bit 1: in der Datenbank des Anbieters als militärisch gekennzeichnet (nicht vom Flugzeug gesendet) */
  military: boolean;
  /** unbemannt: Emitterkategorie B6 oder Muster nach ICAO Doc 8643 (`UAV_TYPES`) */
  uav: boolean;
  interesting: boolean;
  /** Privacy ICAO Address: vorübergehende Ersatzadresse, Stammdaten dazu sind bedeutungslos */
  pia: boolean;
  /** Limiting Aircraft Data Displayed (Halterwunsch nach eingeschränkter Anzeige, FAA) */
  ladd: boolean;
  /** ICAO-Betreiberkennung aus dem Rufzeichen (DLH aus DLH400) */
  airline: string | null;
  /** Silhouette auf der Karte; Frachtbetreiber bekommen `cargo` */
  kind: AircraftClass;
  /** Bauform aus Muster und Kategorie, ohne Betreiber (nie `cargo`) */
  airframe: AircraftClass;
  group: AircraftGroup;
  /** Ziel fehlte in der letzten Antwort; gezeigt wird die letzte bekannte Position, gekennzeichnet als geschätzt */
  estimated: boolean;
  /** Datensatz des Anbieters, unverändert (für den Abgleich der Telemetrie mit der Rohantwort) */
  raw: unknown;
}

/** Eine Antwort des Anbieters, noch ungefiltert */
export interface AircraftSnapshot {
  provider: AviationProvider;
  reportedAt: number;
  fetchedAt: number;
  aircraft: Aircraft[];
  /** Zahl der Ziele laut Anbieter, falls er sie nennt */
  total: number | null;
  message: string | null;
}

/** Was beim Filtern einer Antwort weggefallen ist */
export interface FeedCounts {
  /** Ziele in der Antwort */
  received: number;
  /** davon im Radar */
  shown: number;
  /**
   * vom Anbieter als militärisch gekennzeichnet: nicht in den zivilen Ebenen, sondern in der Ebene „Militärluftfahrt"
   * (Entscheidung des Nutzers vom 19.12., ersetzt den früheren Militärfilter)
   */
  military: number;
  /** ohne Position */
  noPosition: number;
  /** Position älter als `MAX_POSITION_AGE_SEC` */
  outdated: number;
  /** Bodenfahrzeuge und Hindernisse (Kategorie C) */
  surface: number;
  /** am Boden (bleiben im Radar, Ebenen zeigen sie nur mit `aviation.showGround`) */
  ground: number;
  /** aus der vorigen Antwort übernommen, Position geschätzt */
  retained: number;
}

/** Abfragebereich eines Abrufs */
export interface QueryArea {
  provider: AviationProvider;
  /** Mittelpunkt des Abrufs (adsb.lol) bzw. Mitte des Rechtecks (OpenSky) */
  lat: number;
  lon: number;
  /** abgefragter Radius in NM (adsb.lol); bei OpenSky der Radius des umschließenden Kreises */
  radiusNm: number;
  /** Radius, den der Ausschnitt mindestens braucht */
  neededNm: number;
  /** OpenSky: Rechteck [West, Süd, Ost, Nord] */
  bbox: [number, number, number, number] | null;
  /** Fläche des Rechtecks in Quadratgrad (OpenSky) */
  areaDeg2: number | null;
  /** Kosten eines Abrufs in Einheiten des Tageskontingents (adsb.lol: 1, OpenSky: Credits nach Fläche) */
  cost: number;
  /** Ausschnitt größer als ein Abruf abdeckt: Es wird nichts abgerufen */
  tooLarge: boolean;
  /** Grund, wenn `tooLarge` */
  note: Bi | null;
}

/** Punkt eines gespeicherten Flugverlaufs */
export interface TrackPoint {
  at: number;
  lat: number;
  lon: number;
  /** null am Boden oder ohne Höhenangabe */
  altFt: number | null;
  gsKt: number | null;
  trackDeg: number | null;
  vrFpm: number | null;
  squawk: string | null;
  callsign: string | null;
}

/** Flughafen oder Flugplatz aus OurAirports */
export interface Airport {
  ident: string;
  type: 'large_airport' | 'medium_airport' | 'small_airport' | 'heliport' | 'seaplane_base';
  name: string;
  lat: number;
  lon: number;
  elevationFt: number | null;
  country: string | null;
  region: string | null;
  municipality: string | null;
  scheduledService: boolean;
  icao: string | null;
  iata: string | null;
  gps: string | null;
  local: string | null;
  homeLink: string | null;
  wikipedia: string | null;
}

/** Betreiber eines Militärflugplatzes laut Wikidata (P137) */
export interface AirbaseOperator { qid: string; de: string | null; en: string | null }

/** Ein Eintrag der Wikidata-Abfrage „Militärflugplatz" (Klasse Q695850 und Unterklassen) mit ICAO-Kennung und Lage */
export interface WikidataAirbase {
  qid: string;
  /** ICAO-Kennungen (P239), groß geschrieben */
  icao: string[];
  /** Koordinaten (P625); manche Einträge haben mehrere */
  coords: { lat: number; lon: number }[];
  /** ISO-3166-Alpha-2 des Staates (P17/P297) */
  country: string | null;
  labelDe: string | null;
  labelEn: string | null;
  operators: AirbaseOperator[];
  /** Aufgelöst (P576), geschlossen (P3999) oder Nutzungszustand (P5817) außer „in Benutzung", „aktiv", „öffentlich zugänglich" */
  closed: boolean;
}

/**
 * Militärflugplatz (AIR2): nur, wenn Wikidata den Platz als Militärflugplatz führt (nicht geschlossen), OurAirports unter
 * derselben ICAO-Kennung einen nicht geschlossenen Platz höchstens 10 km entfernt kennt und dessen heutiger Name militärisch
 * ist (oder in Deutschland die Kennung mit ET beginnt, der Vorsilbe militärischer Flugplätze). Lage aus OurAirports.
 */
export interface MilitaryAirfield {
  /** OurAirports-Kennung, zugleich Teil der Objektkennung `ourairports:<ident>` */
  ident: string;
  icao: string;
  iata: string | null;
  /** Name in OurAirports */
  name: string;
  /** Namen in Wikidata */
  nameDe: string | null;
  nameEn: string | null;
  lat: number;
  lon: number;
  country: string | null;
  municipality: string | null;
  type: Airport['type'];
  elevationFt: number | null;
  operators: AirbaseOperator[];
  /** Wikidata-Einträge zu diesem Platz (mehrere, wenn Wikidata ihn doppelt führt) */
  wikidata: string[];
  /** Abstand zwischen der Lage in Wikidata und in OurAirports */
  offsetKm: number;
  /** Beleg in OurAirports: militärische ICAO-Vorsilbe (Deutschland) oder militärischer Name */
  evidence: 'et-prefix' | 'name';
}

export interface CloudLayer { cover: string; baseFt: number | null }

/** Sichtweite: aviationweather.gov liefert Landmeilen, „6+" heißt mehr als 6 SM */
export interface Visibility { sm: number; plus: boolean; m: number }

export interface Metar {
  station: string;
  name: string | null;
  lat: number | null;
  lon: number | null;
  elevationM: number | null;
  observedAt: number | null;
  receivedAt: number | null;
  tempC: number | null;
  dewpointC: number | null;
  /** null bei umlaufendem Wind (VRB) oder ohne Angabe */
  windDirDeg: number | null;
  windVariable: boolean;
  windKt: number | null;
  gustKt: number | null;
  visibility: Visibility | null;
  qnhHpa: number | null;
  weather: string | null;
  clouds: CloudLayer[];
  /** VFR, MVFR, IFR, LIFR */
  flightCategory: string | null;
  raw: string;
}

export interface TafPeriod {
  from: number | null;
  to: number | null;
  becoming: number | null;
  change: string | null;
  probability: number | null;
  windDirDeg: number | null;
  windVariable: boolean;
  windKt: number | null;
  gustKt: number | null;
  visibility: Visibility | null;
  weather: string | null;
  clouds: CloudLayer[];
}

export interface Taf {
  station: string;
  name: string | null;
  issuedAt: number | null;
  validFrom: number | null;
  validTo: number | null;
  periods: TafPeriod[];
  raw: string;
}

/** Meldung der FAA zum Betrieb eines US-Flughafens */
export interface FaaEntry {
  kind: 'ground-delay' | 'ground-stop' | 'delay' | 'closure' | 'other';
  /** Überschrift der FAA, z. B. „Ground Delay Programs" */
  typeName: string;
  /** FAA-Kennung, meist der IATA-Code (FLL) */
  arpt: string;
  reason: string | null;
  /** Verspätung in Minuten, soweit angegeben */
  avgMin: number | null;
  minMin: number | null;
  maxMin: number | null;
  trend: string | null;
  /** Arrival / Departure */
  direction: string | null;
  start: number | null;
  end: number | null;
  /** alle Textfelder der Meldung, wie geliefert */
  fields: Record<string, string>;
}

export interface FaaStatus { updatedAt: number | null; entries: FaaEntry[] }

export interface AirportRef {
  icao: string | null;
  iata: string | null;
  name: string | null;
  municipality: string | null;
  country: string | null;
  lat: number | null;
  lon: number | null;
}

export interface AircraftMaster {
  hex: string;
  registration: string | null;
  typeCode: string | null;
  /** Modellbezeichnung, z. B. „A319 112" */
  model: string | null;
  manufacturer: string | null;
  owner: string | null;
  operatorCode: string | null;
  country: string | null;
  photoUrl: string | null;
  photoThumbUrl: string | null;
  sourceId: 'adsbdb' | 'hexdb';
}

export interface FlightRoute {
  callsign: string;
  callsignIata: string | null;
  airline: { name: string | null; icao: string | null; iata: string | null; country: string | null; callsign: string | null } | null;
  origin: AirportRef | null;
  destination: AirportRef | null;
  sourceId: 'adsbdb' | 'hexdb';
  /** Stand der Routendaten, soweit genannt (hexdb) */
  updatedAt: number | null;
}
