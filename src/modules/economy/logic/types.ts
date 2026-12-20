/** Typen des Wirtschaftsmoduls (Anforderung 27) und der Infrastruktur-Ebenen (07.6). */
import type { FailKind } from '@/core/source';
import type { Bi } from '@/core/types';

/** Chart-Zeiträume. Angeboten wird nur, was die Frequenz einer Reihe hergibt (`rangesFor`). */
export type Range = '1D' | '1W' | '1M' | '3M' | '1Y' | '5Y' | 'MAX';

/** Frequenz einer Reihe; `business-daily` = nur Handels- bzw. Geschäftstage, Wochenenden fehlen planmäßig */
export type Frequency = 'quarterhour' | 'hour' | 'business-daily' | 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'annual';

export type SeriesGroup =
  | 'indices' | 'fx' | 'precious-metals' | 'oil-gas' | 'power' | 'industrial-metals' | 'steel' | 'inflation' | 'trade' | 'macro';

/** ok = frei abrufbar · key = nur mit eigenem Schlüssel · unavailable = keine nutzbare Quelle (Grund in `reason`) */
export type Availability = 'ok' | 'key' | 'unavailable';

/**
 * Was davon tatsächlich geprüft ist: `sample` = Antwort liegt als Probe vor, `report` = im Bericht D live abgerufen,
 * `doc` = nur aus der Dokumentation des Anbieters (Endpunktmuster geprüft, diese Reihe nicht).
 */
export type Verification = 'sample' | 'report' | 'doc';

/** Ein Messwert. Fehlende Werte gibt es nicht als Punkt; sie stehen in `missing`. Es wird nie interpoliert. */
export interface Point {
  /** Beginn des Zeitraums, UTC-Millisekunden */
  t: number;
  v: number;
  /** Zeitraum in der Schreibweise der Frequenz: 2026-12-16, 2026-11, 2026-Q3, 2025, 2026-12-17T13:15Z */
  period: string;
  /** Prognose des Anbieters (IWF-WEO), kein Ist-Wert */
  projection?: boolean;
}

export interface SeriesDef {
  id: string;
  name: Bi;
  group: SeriesGroup;
  /** Einheit, sprachneutral (USD, %, EUR/MWh) */
  unit: string;
  /** Einheit in Worten, wo sie von der Sprache abhängt (Punkte, Schiffe/Tag) */
  unitLabel?: Bi;
  frequency: Frequency;
  decimals: number;
  /** Werte sind Raten in Prozent: Veränderungen in Prozentpunkten, keine Prozentänderung */
  rate?: boolean;
  /** Nennverzögerung laut Anbieter und Prüfung, z. B. „Tagesschluss, 1 Handelstag verzögert" */
  delay: Bi;
  /** Rhythmus der Aktualisierung beim Anbieter */
  updates: Bi;
  availability: Availability;
  /** Grund bei `unavailable`, Einrichtungsschritt bei `key` */
  reason?: Bi;
  /** Quellen in der Reihenfolge, in der sie versucht werden (erste = Hauptquelle) */
  sources: string[];
  license: string;
  attribution: string;
  verification: Verification;
  /** Hinweis zur Reihe (Definition, Grenzen der Quelle) */
  note?: Bi;
  /** Zusätzliche Zeitraum-Grenze, z. B. FRED liefert den S&P 500 nur 10 Jahre zurück */
  historyNote?: Bi;
}

export interface SourceCredit { id: string; name: string; license: string; attribution: string; homepage: string }

export interface DelayInfo {
  /** Nennverzögerung aus dem Katalog */
  nominal: Bi;
  /** Aktualisierungsrhythmus des Anbieters */
  updates: Bi;
  /** letzter Ist-Wert (ohne Prognosen, nicht in der Zukunft) */
  latestPeriod: string | null;
  latestAt: number | null;
  /** Abstand vom Ende des letzten Zeitraums bis jetzt in Minuten; null ohne Wert */
  ageMinutes: number | null;
  /** tatsächlicher Stand in Worten: „Letzter Wert 16.12.2026 · vor 2 Tagen" */
  status: Bi;
  /** Aktualisierung laut Anbieter (Eurostat `updated`, Pink Sheet „Updated on", FRED-API `last_updated`) */
  providerUpdatedAt: number | null;
  /** Abrufzeit der Daten; bei Daten aus dem Zwischenspeicher die ursprüngliche */
  fetchedAt: number | null;
  /** Abruf fehlgeschlagen, Daten stammen aus dem abgelaufenen Zwischenspeicher */
  stale: boolean;
  staleReason?: { kind: FailKind; message: string };
}

export interface Change {
  /** Differenz in der Einheit der Reihe (bei Raten: Prozentpunkte) */
  abs: number;
  /** Veränderung in Prozent; null bei Raten oder Vergleichswert 0 */
  pct: number | null;
  unit: 'percent' | 'points';
  from: Point;
  to: Point;
  basis: 'previous' | 'range';
  /** Vergleichsperiode in Worten: „gegenüber dem Vormonat (Oktober 2026)" */
  label: Bi;
  /** Vergleichswert ist nicht der unmittelbar vorhergehende Zeitraum (fehlende Werte dazwischen) */
  gap: boolean;
}

export interface SeriesResult {
  id: string;
  /** ok = Werte im Zeitraum · empty = Abruf erfolgreich, keine Werte im Zeitraum · unavailable = keine Quelle (kein Abruf) */
  status: 'ok' | 'empty' | 'unavailable';
  range: Range;
  /** Werte im Zeitraum, aufsteigend */
  points: Point[];
  /** tatsächliche Auflösung der Werte (bei langen Zeiträumen ggf. gröber als die Frequenz der Reihe) */
  resolution: Frequency;
  unit: string;
  /** letzter Ist-Wert (höchstens jetzt, keine Prognose) */
  latest: Point | null;
  /** letzter Ist-Wert gegenüber dem vorherigen Wert, mit Vergleichsperiode */
  change: Change | null;
  /** erster gegenüber letztem Ist-Wert im Zeitraum */
  rangeChange: Change | null;
  /** Zeiträume ohne Wert im Zeitraum (z. B. Feiertage in FRED, „." in der CSV); nicht interpoliert */
  missing: string[];
  delay: DelayInfo;
  source: SourceCredit | null;
  /** Nach Entscheidung 1 des Nutzers gibt es keine inoffiziellen Quellen; bleibt false */
  unofficial: boolean;
  /** Grund bei `unavailable` */
  reason?: Bi;
  /** Quellen, die vorher scheiterten oder übersprungen wurden (Ersatzquelle sprang ein) */
  fallbackFrom: { sourceId: string; kind: FailKind | 'skipped'; message: string }[];
}

/** Ergebnis eines Anbieters vor dem Zuschnitt auf den Zeitraum */
export interface Fetched {
  points: Point[];
  missing: string[];
  resolution: Frequency;
  fetchedAt: number;
  stale: boolean;
  staleReason?: { kind: FailKind; status?: number; message: string };
  providerUpdatedAt?: number | null;
  /** Quelle, die tatsächlich geliefert hat, wenn sie vom Anbieter der Reihe abweicht (FRED mit Schlüssel: `fred-api`) */
  sourceId?: string;
}

/* ── Infrastruktur ────────────────────────────────────────────────────── */

/** Internetstörung je Land (IODA) */
export interface OutageEvent {
  /** ISO-3166 alpha-2 */
  country: string;
  name: string;
  start: number;
  end: number;
  datasource: string;
  method: string | null;
  score: number | null;
}

/** Ausfallmeldung von Cloudflare Radar */
export interface RadarOutage {
  id: string;
  countries: string[];
  start: number;
  end: number | null;
  description: string | null;
  cause: string | null;
  type: string | null;
  url: string | null;
  asns: number[];
}

/** Handelsengpass (PortWatch-Chokepoint) */
export interface Chokepoint { portId: string; name: string; lat: number; lon: number; vesselCountTotal: number | null }

/** Tageswerte der Durchfahrten an einem Chokepoint */
export interface ChokepointDay {
  date: string; portId: string; name: string;
  nTotal: number | null; nTanker: number | null; nContainer: number | null; nDryBulk: number | null; nGeneralCargo: number | null;
  nRoro: number | null; nCargo: number | null; capacity: number | null;
}

/** Kraftwerkskapazität je Land (WRI Global Power Plant Database), nur aggregiert */
export interface PowerCountry {
  iso3: string; name: string; plants: number; capacityMw: number;
  byFuel: Record<string, number>;
  /** jüngstes Jahr der Kapazitätsangaben im Datensatz */
  dataYear: number | null;
}

/** Momentaufnahme der Stromversorgung (Energy-Charts) */
export interface PowerSnapshot {
  country: string;
  at: number;
  loadMw: number | null;
  residualLoadMw: number | null;
  renewableSharePct: number | null;
  /** Saldo grenzüberschreitender Handel in MW (Vorzeichen wie bei Energy-Charts: Verbrauch negativ, also negativ = Nettoexport) */
  crossBorderMw: number | null;
  /** Ökostrom-Ampel von Energy-Charts: 0 rot, 1 gelb, 2 grün; kein Maß für Versorgungssicherheit */
  signal: number | null;
  signalSharePct: number | null;
  signalAt: number | null;
  /** Ampelwert beruht auf Ersatz- oder Prognosewerten */
  substitute: boolean;
  generationMw: Record<string, number>;
}

/** Handelspartner eines Landes (UN Comtrade, Vorschau) */
export interface TradePartner { code: number; iso3: string | null; name: string | null; valueUsd: number }
