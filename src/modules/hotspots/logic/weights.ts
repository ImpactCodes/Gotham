/**
 * Gewichte und Schwellen der Hotspot-Berechnung (Anforderung 25). Alle Werte sind gesetzt, nicht gemessen: Es gibt noch
 * keine gekennzeichneten Lagen, an denen sie sich eichen ließen. Die Begründung steht je Wert; Änderungen bitte mit
 * Begründung und Test (hotspots.test.ts).
 *
 * Zwei getrennte Werte, nie vermischt:
 * - **Medienaufmerksamkeit** (0–100) nur aus gespeicherten Nachrichten,
 * - **Gefahrenlage** (0–100) nur aus amtlichen Warnungen (DWD, NINA, GDACS, USGS, NOAA) und, falls übergeben, den
 *   Länder-Signalen des Konfliktmonitors (UCDP, Reisewarnstufe, Luftraum-Bulletins).
 */

/** Anteile der Faktoren an der Medienaufmerksamkeit; Summe 1. */
export const ATTENTION_WEIGHTS = {
  /**
   * Unabhängige Quellen: wichtigster Faktor, weil er Übernahmen herausrechnet (Befunde N1/N11). Eine Region, über die viele
   * Redaktionen eigenständig berichten, erhält Aufmerksamkeit; fünf Kopien derselben Agenturmeldung sind eine Quelle.
   */
  sources: 0.35,
  /**
   * Veränderung gegenüber dem eigenen historischen Aufkommen der Region: macht „ungewöhnlich hoch“ erst messbar. Fast so
   * schwer wie die Quellen, damit Regionen mit stets hohem Aufkommen (USA, Berlin) nicht dauerhaft vorne stehen.
   */
  change: 0.30,
  /** Aktualität: eine Lage von vor zwei Tagen ist weniger aktuell als eine von vor zwei Stunden. */
  recency: 0.15,
  /** Geografische Genauigkeit: Ortsangaben auf Stadtebene sind belastbarer als bloße Länderangaben. */
  precision: 0.10,
  /** Thematische Übereinstimmung: Anteil der Meldungen zum gewählten Thema bzw. zum vorherrschenden Thema der Region. */
  topic: 0.10,
} as const;

/** Unabhängige Quellen → Wert 0–1: 1 − e^(−(n−1)/3). Eine Quelle ergibt 0, zwei ≈ 0,28, vier ≈ 0,63, sieben ≈ 0,86. */
export const SOURCES_SCALE = 3;
/** Verhältnis zur Baseline → Wert 0–1: log2(Verhältnis)/2, also gleich viel wie sonst = 0, doppelt = 0,5, vierfach und mehr = 1. */
export const CHANGE_FULL_RATIO = 4;
/** Ab diesem Verhältnis gilt das Aufkommen als ungewöhnlich hoch (doppelt so viel wie im Mittel der Baseline). */
export const UNUSUAL_RATIO = 2;
/**
 * Mindestens so viele Tage eigene Historie vor dem Zeitraum, sonst „Baseline noch nicht belastbar“. Sieben Tage, weil das
 * Nachrichtenaufkommen einen Wochenrhythmus hat (Wochenende deutlich weniger); kürzere Historie verzerrt das Mittel.
 */
export const MIN_BASELINE_DAYS = 7;
/**
 * Gedachte Meldungen in der Baseline jeder Region, damit eine Region ohne frühere Meldung kein unendliches Verhältnis
 * bekommt. Eine Meldung im ganzen Baseline-Zeitraum ist die kleinste ehrliche Annahme („bisher so gut wie nichts“).
 */
export const BASELINE_PSEUDO_STORIES = 1;
/** Weniger Baseline-Meldungen als das: Verhältnis wird angegeben, aber als unsicher gekennzeichnet. */
export const SPARSE_BASELINE_STORIES = 3;
/** Halbwertszeit der Aktualität: ein Viertel des Zeitraums, mindestens 1 h, höchstens 24 h. */
export const RECENCY_HALF_LIFE = { share: 0.25, minMs: 3_600_000, maxMs: 86_400_000 } as const;
/** Gewicht einer Meldung mit bloßer Landesangabe gegenüber einem Ort auf Stadtebene (1). Halb, weil „irgendwo im Land“ nur halb so viel über den Ort sagt. */
export const COUNTRY_PRECISION_WEIGHT = 0.5;
/** Ab so vielen Meldungsgruppen ist die Themenkonzentration aussagekräftig; darunter wird sie anteilig gekürzt. */
export const TOPIC_MIN_STORIES = 3;

/** Eine Region wird nur mit mindestens so vielen Meldungsgruppen aus mindestens so vielen unabhängigen Quellen hervorgehoben. */
export const MIN_STORIES = 2;
export const MIN_SOURCES = 2;

/** Stufen der Medienaufmerksamkeit (Wert 0–1) */
export const ATTENTION_LEVELS = [
  { min: 0.7, level: 'very_high' }, { min: 0.5, level: 'high' }, { min: 0.3, level: 'elevated' }, { min: 0, level: 'low' },
] as const;

/** Rasterweite der Gebiete mit Ortsangabe in Grad (rund 55 × 35 km in Deutschland, etwa ein Landkreis): trennt Kiel, Lübeck und Hamburg, fasst Vororte zusammen. */
export const CELL_DEG = 0.5;

/**
 * Gefahrenlage aus amtlicher Stufe: Die Behörde hat die Lage eingestuft (DWD/NINA/GDACS-Schwere, bei Erdbeben die Stärke
 * laut Adapter); die App bewertet nicht selbst. Wert je höchster Stufe, dazu wenig für weitere gleichzeitige Warnungen.
 */
export const HAZARD_SEVERITY_SCORE: Record<number, number> = { 0: 0, 1: 0.15, 2: 0.4, 3: 0.7, 4: 1 };
export const HAZARD_COUNT_BONUS = 0.05;
export const HAZARD_COUNT_BONUS_MAX = 0.15;

/** Ebenen und Quellen mit amtlichen Warnungen aus `events` (Anforderung 25: „bestätigte öffentliche Warnmeldungen“) */
export const OFFICIAL_WARNING_LAYERS = ['dwd-warnings', 'flood-warnings-de', 'civil-warnings', 'earthquakes', 'floods', 'disasters', 'tsunami-warnings', 'tropical-cyclones'];
export const OFFICIAL_WARNING_SOURCES = ['dwd-warnings', 'nina', 'usgs', 'gdacs', 'noaa-tsunami', 'nhc'];
/** Warnungen, die vor dem Zeitraum begonnen haben und noch gelten, werden so weit zurück gesucht */
export const HAZARD_LOOKBACK_MS = 7 * 86_400_000;

/** Längster Zeitraum einer Berechnung; „Alle“ wird darauf gekürzt (ein Hotspot ist eine aktuelle Lage). */
export const MAX_RANGE_DAYS = 30;
/** Höchstens so viele gespeicherte Meldungen je Berechnung */
export const MAX_ARTICLES = 50_000;
