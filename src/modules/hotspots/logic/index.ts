/**
 * Öffentliche Logik der Global Event Hotspots (Anforderung 25) für U10 und GOTHAM AI. Komponenten importieren nur von hier.
 *
 *   const r = await computeHotspots({ from: Date.now() - 86_400_000, to: Date.now() });
 *   r.hotspots[0].attention   // { score 0–100, level, unusual (null = Baseline nicht belastbar), factors[], complete }
 *   r.hotspots[0].hazard      // { score 0–100, level, items[] } – getrennt, nur amtliche Warnungen
 *   r.hotspots[0].stories     // beitragende Meldungen, neueste zuerst
 *   r.hotspots[0].explanation // Begründung in Sätzen; hotspotBrief(h) als Faktenblatt für GOTHAM AI
 *   r.baseline                // { status: 'ok' | 'short' | 'none', note } – „Baseline noch nicht belastbar“ statt Scheinwert
 *
 * Optionen: `topics` (Nachrichtenkategorien oder Stichwörter), `signals` (Ergebnis von `conflictSignals()` aus dem
 * Konfliktmonitor; ohne sie wird nichts abgerufen), `baselineDays` (Standard `hotspots.baselineDays`), `limit`.
 * Gewichte und Schwellen mit Begründung: `weights.ts` (`ATTENTION_WEIGHTS` u. a.). Kartenebenen: `src/layers/hotspots.layers.ts`.
 */
export { computeHotspots, activeDuring, cellOf, cellKey, cellBox } from './compute';
export { independentSources } from './independence';
export { hotspotBrief, explainHotspot, type HotspotBrief } from './brief';
export {
  ATTENTION_LABEL, HAZARD_LABEL,
  type AttentionLevel, type BaselineInfo, type BaselineStatus, type Factor, type HazardItem, type HazardLevel, type Hotspot, type HotspotOptions,
  type HotspotRange, type HotspotResult, type StoryRef,
} from './types';
export * as HOTSPOT_WEIGHTS from './weights';
