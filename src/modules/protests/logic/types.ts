import type { Bi } from '@/core/types';
import type { FetchStatus, SourceRef } from '@/modules/conflict/logic/shared';
import type { ProtestFamily, ProtestKind } from './gdelt';

/** Ereignisstatus nach Anforderung 12 */
export type ProtestStatus = 'registered' | 'announced' | 'unconfirmed' | 'confirmed' | 'cancelled' | 'ended';

export const STATUS_LABEL: Record<ProtestStatus, Bi> = {
  registered: { de: 'Angemeldet', en: 'Registered' },
  announced: { de: 'Angekündigt', en: 'Announced' },
  unconfirmed: { de: 'Unbestätigter Medienhinweis', en: 'Unconfirmed media report' },
  confirmed: { de: 'Bestätigtes Ereignis', en: 'Confirmed event' },
  cancelled: { de: 'Abgesagt', en: 'Cancelled' },
  ended: { de: 'Beendet', en: 'Ended' },
};

/**
 * Herkunft eines Datensatzes. official: Versammlungsbehörde · authority: Pressemitteilung einer Behörde (Polizei) ·
 * media: Nachrichtenmeldung oder daraus kodiert (GDELT) · research: kuratierter Datensatz (ACLED)
 */
export type RecordOrigin = 'official' | 'authority' | 'media' | 'research';

export type PlacePrecision = 'city' | 'region' | 'country';

/** Ein Eintrag einer Quelle (eine Anzeige, eine GDELT-Zeile, eine Meldung) */
export interface ProtestRecord {
  /** `${sourceId}:${nativeId}` */
  id: string;
  sourceId: string;
  origin: RecordOrigin;
  kind: ProtestKind;
  family: ProtestFamily;
  /** Anliegen laut Kodierung (GDELT) */
  purpose: Bi | null;
  /** Thema laut Quelle (Anzeige, Schlagzeile); bei GDELT null */
  topic: string | null;
  /** beteiligte Gruppen laut Kodierung (z. B. „Beschäftigte, Gewerkschaften“), nie Personen */
  groups: Bi[];
  /** Kalendertag des Ereignisses (JJJJ-MM-TT, Ortszeit soweit bekannt) */
  day: string;
  /** Ereigniszeit: Beginn und Ende, soweit bekannt */
  start: number | null; end: number | null;
  /** Veröffentlichung der Meldung */
  publishedAt: number | null;
  /** Abruf */
  fetchedAt: number;
  country: string | null;
  /** Ort für die Gruppierung: Stadt, sonst Region, sonst nur Land */
  area: { key: string; label: string; precision: PlacePrecision };
  /** Region (Bundesland, Provinz), soweit bekannt */
  region: string | null;
  lat: number | null; lon: number | null;
  precision: PlacePrecision | null;
  /** Anschrift laut Anzeige (Berlin) */
  address: string | null;
  url: string | null;
  title: string | null;
  summary: string | null;
  /** Verlag oder Domain */
  publisher: string | null;
  agency: string | null;
  /** Hinweise aus dem Text */
  announcement: boolean;
  cancellation: boolean;
  /** Angaben des Anbieters (GDELT NumArticles/NumSources), nur als Schätzung */
  reportedArticles: number | null;
  reportedSources: number | null;
  /** Kennung des Ortes beim Anbieter (GDELT FeatureID), für die Zählung der Veranstaltungen */
  placeId: string | null;
}

/** Zugehöriger Artikel; gleiche Adresse zählt einmal */
export interface ArticleRef {
  url: string;
  title: string | null;
  publisher: string | null;
  publishedAt: number | null;
  sourceId: string;
}

export interface ProtestGroup {
  /** `protest:<Tag>|<Land>|<Ort>|<Art>[|<Thema>]`, stabil über Abrufe */
  id: string;
  key: string;
  family: ProtestFamily;
  kinds: ProtestKind[];
  status: ProtestStatus;
  /** nachvollziehbare Begründung des Status */
  statusReason: Bi;
  /** zeitlich: bevorstehend, läuft, vorbei (unabhängig von der Bestätigung) */
  phase: 'upcoming' | 'ongoing' | 'past';
  /** Kurzbeschreibung aus Thema oder Schlagzeile, sonst aus Art und Ort der Kodierung */
  title: string;
  topics: string[];
  purposes: Bi[];
  groups: Bi[];
  day: string;
  start: number | null; end: number | null;
  country: string | null;
  countryName: Bi | null;
  area: ProtestRecord['area'];
  region: string | null;
  /** Kartenpunkt; null bei nur landesgenauen Angaben (dann kein Ereignispunkt) */
  lat: number | null; lon: number | null;
  precision: PlacePrecision;
  addresses: string[];
  /** Anzahl der Einträge aller Quellen */
  entries: number;
  /** Anzahl tatsächlicher Veranstaltungen: amtlich gezählt oder aus Medien geschätzt */
  events: { count: number; exact: boolean; basis: Bi };
  /** zugehörige Artikel (verschiedene Adressen) */
  articles: ArticleRef[];
  articleCount: number;
  /** Artikelzahl laut GDELT (Schätzung des Anbieters, höchster Wert einer Zeile) */
  reportedArticles: number | null;
  /** unabhängige Herkünfte nach Abzug gleicher Verlage, Agenturen, Verbünde und wortgleicher Meldungen */
  origins: number;
  /** davon prüfbar (mit Titel oder amtlich); GDELT-Adressen ohne Titel sind nicht prüfbar */
  checkableOrigins: number;
  sources: SourceRef[];
  /** erste Meldung, letzte Aktualisierung (Veröffentlichung oder Abruf) */
  firstReportedAt: number | null;
  updatedAt: number;
  /** leer bei Gruppen aus dem lokalen Verlauf (`historic`) */
  records: ProtestRecord[];
  /** aus dem lokalen Verlauf gelesen, nicht neu abgerufen */
  historic?: boolean;
}

export interface ProtestRange { from: number; to: number }

export interface ProtestOverview {
  range: ProtestRange;
  groups: ProtestGroup[];
  totals: { groups: number; entries: number; articles: number; events: number; byStatus: Record<ProtestStatus, number>; notPlaced: number };
  /** Zustand je Quelle: getrennt „Abruf fehlgeschlagen“, „keine Treffer“, „gesperrt“, „Schlüssel fehlt“ */
  sources: FetchStatus[];
  generatedAt: number;
}
