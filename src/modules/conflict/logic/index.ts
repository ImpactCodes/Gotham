/**
 * Öffentliche Logik des Konfliktmonitors (Anforderung 13, Abnahmekriterium 14). Komponenten importieren nur von hier.
 *
 *   const list = await listConflicts();            // { conflicts, sources, ucdp: { versions, coversFrom, coversTo }, generatedAt }
 *   const file = await conflictFile(list.conflicts[0].id);
 *
 * Konfliktakte (`ConflictFile`): `name`, `countries`, `parties`, `background`, `political`, `events.research` (UCDP,
 * zeitversetzt) und `events.media` (aktuelle Meldungen) getrennt, `events.researchStats`, `humanitarian`, `negotiations`,
 * `reactions`, `sources` (Zustand je Quelle), `updated` (Abruf, Datenstand und Verzug je Quelle).
 * Jeder Abschnitt ist `{ facts, empty }`: `facts` tragen `source` (Name, Lizenz), `kind` (`KIND_LABEL`: aktuelle
 * Medienmeldung, Forschungsdatensatz, amtlich, Nachschlagewerk), `asOf` (Datenstand), `fetchedAt` (Abruf), `url`, `note`.
 * Ist `facts` leer, nennt `empty` den Grund. Es gibt keinen erzeugten Fließtext.
 *
 * Für GOTHAM AI („strukturierter Lagebericht mit unterschiedlichen Quellenperspektiven“): `conflictBrief(file)` liefert
 * die Angaben nach Art der Quelle getrennt, mit Herkunft; den Bericht selbst schreibt das KI-Paket.
 *
 * Für das Hotspot-Paket (L-ANA): `conflictSignals()` liefert je Land die Zahl der UCDP-Ereignisse, Reisewarnstufe und
 * aktive Luftraumwarnungen mit Quelle; eine eigene Hotspot-Ebene legt dieses Paket nicht an.
 */
export { listConflicts, conflictFile, resetConflictCache } from './conflicts';
export type {
  ConflictFile, ConflictFileOptions, ConflictList, ConflictSummary, Fact, HumanitarianFact, MediaItem, Party, Reaction, ResearchEvent, ResearchStats, Section, UcdpAggregate,
} from './conflicts';
export { conflictBrief } from './brief';
export { conflictSignals, type CountrySignal } from './signals';
// Monatswerte über alle Konflikte, nur zusammengefasst (Wunsch 4 aus U12)
export { aggregateMonths, conflictMonths, CONFLICT_MONTHS_MAX, type ConflictMonth, type ConflictMonthRegion, type ConflictMonths } from './months';
export { VIOLENCE_LABEL, type UcdpEvent, type Violence, type WikidataConflict } from './parse';
export { KIND_LABEL, type DataKind, type FetchState, type FetchStatus, type SourceRef } from './shared';
export { LEVEL_LABEL, RISK_LABEL, type TravelAdvisory, type TravelLevel, type TravelRisk } from '@/sources/travel.source';
export type { Czib } from '@/sources/airspace.source';
export type { SanctionRegime } from '@/sources/sanctions.source';
