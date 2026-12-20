/**
 * Öffentliche Logik des Schiffsradars (Anforderung 15). Komponenten importieren nur von hier.
 *
 *   const view = useVessels({ inView: true });          // Schiffe, Zustand, Abdeckung, Betriebsart, Einbettung
 *   if (view.mode === 'embed') view.embed!.pageUrl;      // Sandbox-Frame mit der offiziellen VesselFinder-Karte
 *   const { detail } = useVesselDetail(mmsi);            // Vessel Inspector; Felder: inspectorFields(detail, units)
 *   const list = await ports(bbox);                      // Häfen im Ausschnitt (IMF PortWatch)
 *   embedUrl('kiel-fjord');                              // eine der zehn priorisierten Regionen
 *   await openVesselFinder('kiel-fjord');                // Live-Schiffe bei VesselFinder im eigenen Fenster (SEA2, Standard)
 *
 * Native Schiffe werden nur für aktive Ebenen bei sichtbarer Karte und mit Abdeckung abgerufen:
 * `setLayer('maritime-live', true)` aus `@/core/layer-runtime`. „Keine Abdeckung" (`no-coverage`), „Abruf fehlgeschlagen"
 * (`error`) und „keine Treffer" (`empty`) sind getrennte Zustände.
 */
export type {
  Coverage, CoverageArea, Dimensions, EmbedRegion, EmbedRegionId, Eta, FeedCounts, Flag, MaritimeMode, MaritimeProvider, NavStatus, Port,
  PortLocation, PositionMode, RateOfTurn, SeaState, ShipType, StationKind, TrackPoint, Vessel, VesselCategory, VesselPosition, VesselStatic,
} from './types';

export {
  ATTRIBUTION, feedStatus, filterVessels, getVessel, loadVessels, maritimeIntervalSec, matchesText, statusNote, useFeed, useVesselByMmsi, useVessels,
  vesselStats, type FeedStatus, type VesselQuery, type VesselStats, type VesselView,
} from './feed';
export { inspectorFields, useVesselDetail, vesselDetail, type InspectorField, type LookupStatus, type SourceCredit, type VesselDetail } from './detail';
export { ports, portIndex, portsIn, resolveDestination, searchPorts, usePorts, type PortIndex, type PortsView, type ResolvedDestination } from './ports';
export { EMBED_SOURCE, embedConfig, embedUrl, VESSELFINDER, type EmbedConfig, type EmbedOptions, type EmbedTarget, type VesselFinderVars } from './embed';
export { COVERAGE_AREAS, coverageFor, DIGITRAFFIC_AREA, EMBED_REGIONS, embedRegionFor, regionById } from './coverage';
export {
  autoEmbed, categoryFilter, configuredProvider, currentProvider, embedConsent, embedRegionSetting, interpolationOn, modeChoice, resolveMode,
  setAutoEmbed, setCategories, setEmbedConsent, setEmbedRegion, setInterpolate, setMode, VESSEL_LAYERS, type ModeChoice,
} from './settings';
// SEA2: Live-Schiffe bei VesselFinder im eigenen Fenster
export {
  bboxTarget, openVesselFinder, readMapPage, vesselFinderEnabled, vesselFinderLink, vesselFinderUrl, VESSELFINDER_WINDOW,
  type VesselFinderLink, type VesselFinderOptions,
} from './vesselfinder';
// SEA2: EMODnet Human Activities (Legenden und Datenstand für die Oberfläche); entfällt mit emodnet*.ts
export {
  DENSITY_LEGEND, densityNote, EMODNET_ATTRIBUTION, PLATFORM_STATUS, PRODUCTION_LABEL, useDensityInfo, usePortTrafficInfo, WINDFARM_STATUS, WRECK_CATEGORY,
  WRECK_LIMIT, WRECK_STATUS,
} from './emodnet';
export { CATEGORY_LABEL, INDISTINGUISHABLE, NAV_STATUS_CODES, navStatus, shipType, stationKind, validImo } from './ais';
export { FLAG_NOTE, flagFromMmsi, midOf } from './mid';
export {
  DROP_MOVING_SEC, DROP_STATIONARY_SEC, ESTIMATE_AFTER_SEC, estimatePosition, MAX_EXTRAPOLATE_SEC, STALE_MOVING_SEC, STALE_STATIONARY_SEC,
  type EstimatedPosition,
} from './interpolate';
export { loadTrack, retentionHours, trackDistanceNm } from './track';
export { SEA_POINTS, seaStates } from './weather';
export { CATEGORY_COLOR, SOURCE_NAME } from './items';
export { courseText, distanceText, ktToKmh, ktToMs, metersText, rotText, speedText, type UnitSystem } from './units';
