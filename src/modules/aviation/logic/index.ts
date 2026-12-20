/**
 * Öffentliche Logik des Flugradars (Anforderung 14). Komponenten importieren nur von hier.
 *
 *   const view = useAircraft({ text: 'LH400', types: ['narrow'], inView: true });   // Liste, Status, Zähler
 *   const { detail } = useAircraftDetail(hex);                                      // Aircraft Inspector
 *   const { info } = useAirport('EDDH');                                            // Flughafen, METAR, TAF, FAA
 *   const b = useBudget(); setMode('live');                                         // Modus, Kontingent, Betriebsdauer
 *   const stats = aviationStats(view.aircraft, view.counts);                        // Statistik-Panel
 *
 * Abgerufen wird nur für aktive Ebenen bei sichtbarer Karte: `setLayer('aviation-live', true)` aus `@/core/layer-runtime`.
 *
 * AIR2: Ebenen „Militärluftfahrt" (`aviation-military`, weltweit, eigenes Intervall), „Drohnen (UAV)" (`aviation-drones`) und
 * „Militärflugplätze" (`military-airfields`). `getAircraft`/`useAircraftByHex` finden auch militärische Flugzeuge;
 * `AircraftDetail.classification` trägt die Kennzeichnung „militärisch (laut Datenbank-Flag)" und „unbemannt" mit Grundlage.
 */
export type {
  Aircraft, AircraftClass, AircraftGroup, AircraftMaster, AircraftSnapshot, AirbaseOperator, Airport, AirportRef, AviationProvider, CloudLayer, FaaEntry,
  FaaStatus, FeedCounts, FlightRoute, Metar, MilitaryAirfield, QueryArea, Taf, TafPeriod, TrackPoint, Visibility, WikidataAirbase,
} from './types';

export { quotaExhausted, statusNote, TRAFFIC_LAYERS, useAircraft, useFeed, type AircraftView, type FeedStatus } from './feed';
export { getAircraft, militaryAircraft, useAircraftByHex, useMilitary, type MilitaryCounts, type MilitaryState } from './military';
export {
  aircraftDetail, aircraftMaster, flightRoute, MILITARY_LABEL, routeFits, useAircraftDetail, type AircraftDetail, type LookupStatus, type SourceCredit,
} from './detail';
export { airport, airportIndex, findAirport, isMajorAirport, searchAirports, useAirport, type AirportInfo, type AirportIndex } from './airports';
export {
  AIRBASE_MATCH_KM, combineAirbases, knownMilitaryAirfield, militaryAirfields, militaryEvidence, type AirbaseMatch, type AirbaseSkipped, type MilitaryAirfieldIndex,
} from './airbases';
export {
  aviationIntervalSec, budget, currentMode, currentProvider, MAX_INTERVAL_SEC, MILITARY_INTERVAL_DEFAULT, MILITARY_INTERVAL_MIN, MILITARY_LAYER, MIN_INTERVAL_SEC,
  militaryActive, militaryIntervalSec, MODES, modeIntervalSec, runtimeSec, setMilitaryInterval, setMode, setProvider, useBudget,
  type AviationMode, type BudgetInfo, type ModeBudget, type ModeDef,
} from './budget';
export { adsbArea, areaFor, MAX_RADIUS_NM, openskyArea } from './area';
export { aviationStats, isEmergency, type AviationStats, type Band } from './stats';
export { filterAircraft, matchesText, matchesType, type AircraftQuery } from './search';
export { airlineByIcao, callsignsForFlightNumber, searchAirlines, type Airline } from './airlines';
export { CATEGORY_LABEL, CLASS_LABEL, GROUP_LABEL, ICON_OF, isUav, UAV_TYPES, uavBasis } from './classify';
export { ESTIMATE_AFTER_SEC, estimatePosition, MAX_EXTRAPOLATE_SEC, MAX_POSITION_AGE_SEC, RETAIN_SEC, type EstimatedPosition } from './interpolate';
export { flightProfile, loadTrack, retentionHours, type ProfilePoint } from './track';
export {
  altitudeText, distanceText, flightLevel, flightLevelText, headingText, SPECIAL_SQUAWKS, speedText, verticalRateText, type UnitSystem,
} from './units';
export { aircraftDedupeKey, aircraftLayerId, PROVIDER_NAME } from './items';
export { AIRCRAFT_LAYERS, setShowGround, setInterpolate, setTypeFilter } from './settings';
