/** Typen der Hotspot-Berechnung (Anforderung 25). */
import type { BBox, Bi } from '@/core/types';

export interface HotspotRange { from: number; to: number }

export type AttentionLevel = 'very_high' | 'high' | 'elevated' | 'low';
export type HazardLevel = 'none' | 'minor' | 'moderate' | 'severe' | 'extreme';
export type BaselineStatus = 'ok' | 'short' | 'none';

export const ATTENTION_LABEL: Record<AttentionLevel, Bi> = {
  very_high: { de: 'sehr hoch', en: 'very high' }, high: { de: 'hoch', en: 'high' }, elevated: { de: 'erhöht', en: 'elevated' }, low: { de: 'gering', en: 'low' },
};
export const HAZARD_LABEL: Record<HazardLevel, Bi> = {
  none: { de: 'keine amtliche Warnung', en: 'no official warning' }, minor: { de: 'gering', en: 'minor' }, moderate: { de: 'mäßig', en: 'moderate' },
  severe: { de: 'schwer', en: 'severe' }, extreme: { de: 'extrem', en: 'extreme' },
};

/** Ein Faktor mit Rohwert, normiertem Wert, Gewicht und Beitrag, dazu eine Begründung in Worten */
export interface Factor {
  id: 'sources' | 'change' | 'recency' | 'precision' | 'topic';
  label: Bi;
  /** Rohwert (Anzahl, Verhältnis, Anteil); null = nicht bewertbar */
  raw: number | null;
  /** 0–1; null = nicht bewertbar (zählt mit 0) */
  value: number | null;
  weight: number;
  /** Beitrag zum Wert in Punkten (0–100) */
  contribution: number;
  note: string;
}

export interface HazardItem {
  kind: 'warning' | 'signal';
  id: string;
  title: string;
  source: string;
  severity: number;
  at: number | null;
  url: string | null;
  /** Art der Angabe: amtliche Warnung oder Forschungsdaten (UCDP, zeitversetzt) */
  basis: 'official' | 'research';
}

export interface StoryRef {
  clusterId: string;
  title: string;
  url: string;
  publisher: string;
  publishedAt: number | null;
  /** Abrufzeit der Leitmeldung */
  fetchedAt: number;
  articles: number;
  independent: number;
  precision: 'city' | 'country';
  place: string | null;
  category: string;
  lat: number | null;
  lon: number | null;
}

export interface BaselineInfo {
  status: BaselineStatus;
  /** Grundlage der Zählung: Länder über die gespeicherte Länderangabe (`news.volume`), Gebiete über Meldungen mit Ort */
  basis: 'country' | 'placed';
  days: number;
  baselineStories: number | null;
  expectedPerDay: number | null;
  observedPerDay: number;
  ratio: number | null;
  /** zu wenige Meldungen in der Baseline: Verhältnis unsicher */
  sparse: boolean;
}

export interface Hotspot {
  /** `country:DE` oder `area:54.0:10.0` (Südwestecke des Rasterfelds) */
  id: string;
  kind: 'country' | 'area';
  label: string;
  country: string | null;
  /** Beschriftungspunkt; bei Ländern der Mittelpunkt der Ländertabelle */
  lat: number;
  lon: number;
  bbox: BBox | null;
  attention: { score: number; level: AttentionLevel; unusual: boolean | null; factors: Factor[]; complete: boolean };
  hazard: { score: number; level: HazardLevel; items: HazardItem[] };
  counts: { articles: number; stories: number; independentSources: number; preciseStories: number; countryOnlyStories: number; weightedStories: number };
  publishers: string[];
  baseline: BaselineInfo;
  topic: { dominant: string | null; share: number; matched: number | null };
  /** beitragende Meldungen, neueste zuerst (höchstens 25) */
  stories: StoryRef[];
  /** Begründung in Sätzen (deutsch), für Oberfläche und GOTHAM AI */
  explanation: string[];
}

export interface HotspotOptions {
  now?: number;
  /** Standard: Einstellung `hotspots.baselineDays` */
  baselineDays?: number;
  /** Thema: Nachrichtenkategorien (`CATEGORIES`) oder Stichwörter (Schreibweise wie bei Watchlists) */
  topics?: string[];
  /** Länder-Signale des Konfliktmonitors (`conflictSignals()`), optional; ohne sie nur amtliche Warnungen aus `events` */
  signals?: { country: string; ucdp: { events: number; deaths: number; coversTo: number | null } | null; travelLevel: number | null; airspaceBulletins: string[] }[];
  /** höchstens so viele Hotspots (Standard 60) */
  limit?: number;
}

export interface HotspotResult {
  range: HotspotRange;
  /** true: Zeitraum auf `MAX_RANGE_DAYS` gekürzt */
  rangeClamped: boolean;
  generatedAt: number;
  baseline: { status: BaselineStatus; storedSince: number | null; days: number; from: number; note: string };
  hotspots: Hotspot[];
  totals: {
    articles: number; considered: number; notices: number; unlocated: number; countryOnly: number; precise: number; stories: number;
    warnings: number; regions: number;
  };
  /** Lesemenge am Limit: ältere Meldungen des Zeitraums fehlen */
  truncated: boolean;
  weights: Record<Factor['id'], number>;
}
