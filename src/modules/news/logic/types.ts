import type { Bi } from '@/core/types';

export type NewsScope = 'DE' | 'WORLD';

export interface NewsFeed {
  id: string; name: string; publisher: string;
  /** Kurzform des Verlags für enge Zeilen („tagesschau“, „shz“); in FEEDS und eigenen Feeds immer gesetzt */
  short?: string;
  /**
   * Senderverbund, dessen Mitglieder Beiträge austauschen (z. B. „ARD“). Meldungen desselben Verbunds zählen als eine Herkunft.
   * Nur gesetzt, wo die Zugehörigkeit eindeutig ist.
   */
  group?: string;
  source: string;              // Kennung in sources/news.source.ts
  url: string;
  scope: NewsScope; category: string; lang: string;
  region?: string;             // Bundesland, bei Mehrländeranstalten mit „/" getrennt
  homepage: string; terms: string;
  general?: boolean;           // Sammelfeed: Ein Fachfeed darf die Kategorie genauer setzen
  notices?: boolean;           // automatische Einzelmeldungen mit gleichlautenden Titeln: nie gruppieren
  maxItems?: number;           // höchstens so viele der neuesten Einträge übernehmen
  zone?: string;               // Zeitzone, wenn der Feed Zeiten ohne Zone liefert
  custom?: boolean;
}

/** Zeile aus `news_articles` */
export interface ArticleRow {
  id: string; feed_id: string; publisher: string; title: string; summary: string | null; url: string;
  /** Fehlt das Datum, steht hier der Abrufzeitpunkt; siehe `isDateUnknown`. */
  published_at: number; fetched_at: number;
  scope: string; category: string; lang: string | null; region: string | null; country: string | null;
  lat: number | null; lon: number | null; place: string | null;
  priority: number;            // 0 normal, 1 wichtig, 2 Eilmeldung
  cluster_id: string | null;
  agency: string | null;       // erkannte Agenturen, mit Komma getrennt
  ai_summary?: string | null;
}

/** Land (ISO alpha-2) und Bundesland; null = unbekannt */
export interface NewsArea { country: string | null; region: string | null }

export interface NewsArticle extends ArticleRow {
  dateUnknown: boolean;
  /** Eilmeldung, die noch aktuell ist */
  breaking: boolean;
  feed?: NewsFeed;
  /**
   * Herkunft des Feeds (Sitz und Berichtsgebiet der Redaktion), nicht der Ort des Geschehens. Bei Regionalfeeds tragen auch
   * die gespeicherten Felder `country`/`region` diese Herkunft; `region` kann mehrere Länder mit „/“ nennen.
   */
  feedOrigin: NewsArea;
  /**
   * Ort des Geschehens, soweit aus dem Titel bekannt. Bei Regionalfeeds ohne Kartenort unbekannt (null), weil `country`/`region`
   * dort vom Feed stammen; bei Kartenort das Land des Feeds (der Ort liegt immer darin, siehe place.ts).
   */
  scene: NewsArea;
}

export interface NewsCluster {
  id: string;
  lead: NewsArticle;
  articles: NewsArticle[];
  /**
   * Voneinander unabhängige Herkünfte der ganzen Gruppe, auch mit Meldungen außerhalb des Filters. Gleiche Agentur, gleicher
   * Verlag, gleicher Senderverbund, gleiche Erstquelle (Polizei) oder gleicher Text zählen einmal. Keine Bestätigung.
   */
  independent: number;
  /** Redaktionen der Meldungen in `articles` (also nach Filter) */
  publishers: string[];
  agencies: string[];
  /** Alle Redaktionen der Gruppe, auch mit Meldungen außerhalb des Filters (Bereich, Kategorie); sonst gleich `publishers` */
  allPublishers: string[];
  /** Zahl aller Meldungen der Gruppe, auch außerhalb des Filters; mindestens `articles.length` */
  size: number;
}

export interface CategoryDef extends Bi { id: string }
