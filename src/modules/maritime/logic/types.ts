/**
 * Datenmodell des Schiffsradars (Anforderung 15). Einheiten stehen im Feldnamen: Kt (Knoten), Deg (Grad, rechtweisend),
 * M (Meter), Sec (Sekunden); Zeitpunkte (`…At`) sind Epoch-Millisekunden (UTC).
 *
 * AIS-Sonderwerte („nicht verfügbar") werden beim Lesen zu `null`, nie zu 0. Werte an der Obergrenze des AIS-Felds
 * (102,2 kn, 25,5 m Tiefgang, 511 m Länge, 63 m Breite) tragen `…AtLeast: true`: Das Schiff meldet „so viel oder mehr".
 */
import type { BBox, Bi } from '@/core/types';

/** Anbieter nativer Positionen. Nur Digitraffic ist frei und geprüft (Bericht A); alle anderen stehen mit Grund im Quellenmanager. */
export type MaritimeProvider = 'digitraffic';

/** native Symbole auf der Karte oder die offiziell eingebettete Karte von VesselFinder */
export type MaritimeMode = 'native' | 'embed';

/**
 * Kategorie aus dem AIS-Schiffstyp (ITU-R M.1371). Container- und Frachtschiffe teilen sich die Codes 70–79, Fähren,
 * Kreuzfahrt- und andere Passagierschiffe die Codes 60–69: Feiner trennt AIS nicht (`INDISTINGUISHABLE`).
 */
export type VesselCategory =
  | 'cargo' | 'tanker' | 'passenger' | 'fishing' | 'sailing' | 'pleasure' | 'tug' | 'hsc' | 'special' | 'wig' | 'other' | 'unknown' | 'military';

/** Art der Funkstelle nach dem Aufbau der MMSI (ITU-R M.585) */
export type StationKind =
  | 'ship' | 'aux-craft' | 'group' | 'coast' | 'sar-aircraft' | 'aton' | 'sart' | 'mob' | 'epirb' | 'handheld' | 'invalid';

export interface ShipType {
  /** gemeldeter Code 0–99; null ohne Angabe */
  code: number | null;
  label: Bi;
  category: VesselCategory;
  /** Gefahrgutkategorie A–D (zweite Ziffer 1–4 bei WIG, HSC, Passagier, Fracht, Tanker, Sonstige) */
  hazard: 'A' | 'B' | 'C' | 'D' | null;
}

export interface NavStatus { code: number; key: string; label: Bi }

/** Flaggenstaat, abgeleitet aus den Maritime Identification Digits (MID) der MMSI. Kein Registereintrag. */
export interface Flag {
  mid: string;
  /** ISO 3166-1 alpha-2; null, wenn die MID mehreren Gebieten zugeteilt ist */
  iso2: string | null;
  name: Bi;
  /** immer true: aus der MMSI abgeleitet, nicht vom Anbieter geliefert */
  derived: true;
}

export interface RateOfTurn {
  /** Grad je Minute, positiv nach Steuerbord; null bei „schneller als 5° je 30 s" ohne Wendeanzeiger */
  degPerMin: number | null;
  direction: 'left' | 'right' | null;
  /** ±127: dreht schneller als 5° je 30 s, kein Wendeanzeiger */
  fast: boolean;
}

/** Wie die Position entstand: Sekundenfeld der AIS-Meldung (60 nicht verfügbar, 61 manuell, 62 Koppelort, 63 ausgefallen) */
export type PositionMode = 'normal' | 'manual' | 'dead-reckoning' | 'inoperative' | 'unknown';

export interface Eta {
  /** Zeitpunkt (UTC). Das Jahr meldet AIS nicht: gewählt ist das Jahr, das dem Meldezeitpunkt am nächsten liegt. */
  at: number;
  month: number; day: number; hour: number | null; minute: number | null;
  /** minute: vollständig · hour: Minute fehlt · day: nur Datum gemeldet */
  precision: 'minute' | 'hour' | 'day';
  yearInferred: true;
  /** Rohwert des Anbieters (Bitfeld Monat, Tag, Stunde, Minute) */
  raw: number;
}

export interface Dimensions {
  lengthM: number | null; beamM: number | null;
  lengthAtLeast: boolean; beamAtLeast: boolean;
  /** Abstände der GNSS-Antenne zu Bug (A), Heck (B), Backbord (C), Steuerbord (D) in Metern; null = unbekannt */
  toBowM: number | null; toSternM: number | null; toPortM: number | null; toStarboardM: number | null;
}

/** Statische und reisebezogene AIS-Daten (Meldung 5 bzw. 24) */
export interface VesselStatic {
  mmsi: string;
  name: string | null;
  callSign: string | null;
  /** IMO-Nummer, siebenstellig; null ohne Angabe */
  imo: string | null;
  /** Prüfziffer der IMO-Nummer stimmt */
  imoValid: boolean | null;
  shipType: ShipType;
  /** gemeldeter Zielhafen, wie eingegeben (Freitext der Besatzung) */
  destination: string | null;
  draughtM: number | null;
  draughtAtLeast: boolean;
  eta: Eta | null;
  dimensions: Dimensions;
  /** Art des Ortungsgeräts (1 GPS, 2 GLONASS …); null ohne Angabe */
  positionFixType: number | null;
  /** letzte Änderung der Stammdaten beim Anbieter */
  updatedAt: number | null;
}

/** Dynamische AIS-Daten (Meldungen 1–3, 18, 19) */
export interface VesselPosition {
  mmsi: string;
  lat: number | null;
  lon: number | null;
  sogKt: number | null;
  sogAtLeast: boolean;
  /** Kurs über Grund */
  cogDeg: number | null;
  /** rechtweisende Vorausrichtung (Bug) */
  headingDeg: number | null;
  rot: RateOfTurn | null;
  navStatus: NavStatus | null;
  /** true: Genauigkeit besser als 10 m */
  positionAccurate: boolean | null;
  raim: boolean | null;
  positionMode: PositionMode;
  /** Zeitpunkt der Positionsmeldung (Empfang beim Anbieter) */
  positionAt: number | null;
}

export interface LocationSnapshot {
  positions: VesselPosition[];
  /** Stand der Daten beim Anbieter (`dataUpdatedTime`) */
  reportedAt: number | null;
  fetchedAt: number;
}

/** Ein Schiff im Lagebild: Position samt Stammdaten (sofern empfangen) */
export interface Vessel extends VesselPosition {
  /** `${sourceId}:${mmsi}`, zugleich `GeoItem.id` */
  id: string;
  sourceId: 'digitraffic-ais';
  provider: MaritimeProvider;
  station: StationKind;
  name: string | null;
  callSign: string | null;
  imo: string | null;
  shipType: ShipType;
  category: VesselCategory;
  destination: string | null;
  eta: Eta | null;
  draughtM: number | null;
  draughtAtLeast: boolean;
  lengthM: number | null;
  beamM: number | null;
  lengthAtLeast: boolean;
  beamAtLeast: boolean;
  /** aus der MMSI abgeleitet; Digitraffic liefert keinen Flaggenstaat */
  flag: Flag | null;
  /** false: keine Stammdaten zu dieser MMSI empfangen (Name, Typ, Maße fehlen) */
  hasStatic: boolean;
  staticAt: number | null;
  /** Fahrt (≥ 0,5 kn und weder vor Anker, festgemacht noch auf Grund) */
  moving: boolean;
  /** Position älter als die Frist für ihren Zustand: gekennzeichnet, noch angezeigt */
  outdated: boolean;
  /** Alter der Position beim Sichten der Antwort */
  ageSec: number | null;
  fetchedAt: number;
  reportedAt: number | null;
}

export interface FeedCounts {
  /** Positionen in der Antwort */
  received: number;
  /** im Lagebild */
  shown: number;
  /** AIS-Typ 35 (militärische Operationen), nicht übernommen */
  military: number;
  /** Funkstellen, die keine Schiffe sind (Seezeichen, Notsender, Küstenfunk, SAR-Flugzeuge) */
  nonVessel: number;
  noPosition: number;
  /** zu alt, nicht übernommen */
  dropped: number;
  /** übernommen, aber als veraltet gekennzeichnet */
  outdated: number;
  /** ohne Stammdaten (Typ unbekannt, Militärfilter nicht anwendbar) */
  noStatic: number;
}

/** Hafen aus der Hafendatenbank von IMF PortWatch */
export interface Port {
  /** `imf-portwatch:${portid}` */
  id: string;
  portId: string;
  name: string;
  fullName: string | null;
  country: string | null;
  iso2: string | null;
  iso3: string | null;
  continent: string | null;
  lat: number;
  lon: number;
  /** UN/LOCODE ohne Leerzeichen, z. B. DEHAM */
  locode: string | null;
  /** Zähler der Schiffsanläufe laut PortWatch-Hafendatenbank (Bezugszeitraum dort beschrieben) */
  vesselCount: { total: number | null; container: number | null; dryBulk: number | null; generalCargo: number | null; roro: number | null; tanker: number | null };
  industries: string[];
  /** Anteil am Seehandel des Landes in Prozent (PortWatch `share_country_maritime_*`) */
  shareImportPct: number | null;
  shareExportPct: number | null;
  fetchedAt: number;
}

/** UN/LOCODE-Ort aus dem Hafenverzeichnis von Digitraffic (Stand 2022) */
export interface PortLocation { locode: string; name: string; country: string | null; lat: number | null; lon: number | null }

/** Seegang an einem festen Punkt (Modellwert) */
export interface SeaState {
  areaId: string;
  name: Bi;
  /** angefragter Punkt */
  lat: number; lon: number;
  /** Gitterpunkt des Modells */
  gridLat: number | null; gridLon: number | null;
  waveHeightM: number | null;
  /** mittlere Wellenrichtung in Grad */
  waveDirectionDeg: number | null;
  /** Gültigkeitszeitpunkt des Modellwerts */
  validAt: number | null;
  intervalSec: number | null;
  fetchedAt: number;
}

/** Gebiet mit nativen AIS-Daten */
export interface CoverageArea { id: string; provider: MaritimeProvider; bbox: BBox; name: Bi; basis: Bi }

export interface Coverage {
  provider: MaritimeProvider;
  /** full: Ausschnitt ganz im Gebiet · partial: teilweise · none: keine nativen Daten */
  native: 'full' | 'partial' | 'none';
  /** Anteil der Fläche des Ausschnitts im Gebiet, 0 … 1 */
  share: number;
  area: CoverageArea;
  /** native: Symbole sinnvoll · embed: Karte des Anbieters verwenden (seit SEA2 im eigenen Fenster, `openVesselFinder`) */
  recommended: MaritimeMode;
  /** passende priorisierte Region für die Einbettung, sonst null (dann Kartenmitte) */
  embedRegion: EmbedRegion | null;
  /** Hinweis für die Oberfläche; null bei voller Abdeckung */
  note: Bi | null;
}

/** Priorisierte Region aus Anforderung 15 */
export interface EmbedRegion { id: EmbedRegionId; de: string; en: string; lat: number; lon: number; zoom: number; bbox: BBox }
export type EmbedRegionId =
  | 'flensburg-fjord' | 'kiel-fjord' | 'kiel-canal' | 'hamburg-port' | 'luebeck-bay' | 'rostock' | 'bremerhaven'
  | 'german-baltic' | 'german-north-sea' | 'danish-waters';

export interface TrackPoint { at: number; lat: number; lon: number; sogKt: number | null; cogDeg: number | null; headingDeg: number | null; navStatus: number | null; name: string | null }
