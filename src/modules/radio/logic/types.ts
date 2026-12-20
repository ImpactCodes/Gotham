/** Weltradio (Paket RADIO): Typen der Logik. */
import type { BBox } from '@/core/types';

/** Rubrik aus den Schlagwörtern des Verzeichnisses (von Nutzern gepflegt, also unbestätigt) */
export type RadioCategory = 'news' | 'talk' | 'weather' | 'public-safety' | 'aviation-marine' | 'traffic-transit' | 'music' | 'other';

/** Ein abspielbarer Sender aus Radio Browser: mit Standort, https, MP3 oder AAC, bei der letzten Prüfung erreichbar. */
export interface RadioStation {
  uuid: string;                 // Sender-UUID des Verzeichnisses; der Kern spielt nur über sie
  name: string;
  lat: number; lon: number;     // vom Eintragenden gesetzt, nicht geprüft
  codec: string;                // wie im Verzeichnis: MP3, AAC, AAC+ …
  bitrate: number | null;       // kbit/s laut Verzeichnis
  homepage: string | null;      // Link zum Sender (Pflichtangabe neben „Radio Browser")
  country: string;
  countryCode: string;          // ISO-3166 alpha-2, leer wenn unbekannt
  state: string;
  tags: string[];
  languages: string[];
  clicks: number;               // Abrufe der letzten 24 Stunden laut Radio Browser (Beliebtheit)
  votes: number;
  lastCheckOkAt: number | null; // letzte erfolgreiche Prüfung durch das Verzeichnis (Epoch-ms)
  categories: RadioCategory[];  // mindestens eine, sonst 'other'
}

export interface RadioCatalog {
  stations: RadioStation[];
  fetchedAt: number;
  stale: boolean;               // mindestens ein Abruf kam aus abgelaufenem Zwischenspeicher
  /** Schlagwort-Abfragen, die fehlschlugen; die Liste ist dann unvollständig */
  failed: string[];
}

/** Was die Ebene zuletzt für den Kartenausschnitt geladen hat; Grundlage der Senderliste und des Tuners. */
export interface RadioView {
  stations: RadioStation[];     // höchstens VIEW_LIMIT, nach Beliebtheit
  /** Sender im Ausschnitt vor der Obergrenze */
  inView: number;
  bbox: BBox;
  zoom: number;
  /** world: weltweite Auswahl · region: Umkreisabfrage um die Kartenmitte plus weltweite Auswahl */
  scope: 'world' | 'region';
  fetchedAt: number;
  stale: boolean;
}

export interface RadioStats { stations: number; broken: number; clicksLastHour: number | null; software: string | null }
