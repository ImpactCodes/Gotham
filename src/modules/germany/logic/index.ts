/**
 * Öffentliche Logik der Deutschland-Ansicht (Anforderung 07.7). Komponenten importieren nur von hier.
 *
 *   const s = useGermanySummary();      // je 07.7-Thema Ebene, Zustand, Zähler, Abrufzeit; Verkehrskennzahlen; Bahn-Hinweis
 *   setLayer('de-traffic', true);       // aus @/core/layer-runtime; Objekte über useLayer('de-traffic').items
 *   const news = await loadRailNews();  // Bahnstörungen aus Nachrichten, auch ohne Ort
 *
 * Ebenen dieses Pakets (`src/layers/germany-public.layers.ts`): de-traffic, de-roadworks, de-rail, de-facilities, de-business.
 */
export type { AutobahnStatus, RailAvailability, RoadFailure, TrafficEvent, TrafficKind, TrafficStats } from './types';
export { GERMANY_EXTRA_LAYERS, GERMANY_TOPICS, germanySummary, useGermanySummary, type GermanySummary, type GermanyTopic, type TopicSummary } from './summary';
export { loadTrafficEvents, trafficStats, useAutobahnStatus, type TrafficLoad } from './traffic';
export { isRailDisruption, loadRailNews, RAIL_AVAILABILITY, RAIL_MAX_AGE_MS } from './rail';
export { trafficItem, trafficSeverity } from './parse';
// DWD-Warnliste mit Vorabinformationen, ohne Flächen (Wunsch 3 aus U12)
export { loadDwdWarnList, type DwdWarnList } from './warnings';
export { loadDwdWarnapp, type DwdAppWarning } from '@/sources/weather.source';
