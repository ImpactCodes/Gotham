import type { Bi } from '@/core/types';

/** live: Livevideo · still: aktualisiertes Standbild · timelapse: Zeitraffer · external: nur auf der Seite des Betreibers */
export type CameraKind = 'live' | 'still' | 'timelapse' | 'external';
export type CameraEmbed = 'image' | 'hls' | 'youtube' | 'iframe' | 'none';
/** `unknown` heißt ungeprüft oder nicht prüfbar und ist ausdrücklich nicht `offline`. */
export type CameraStatus = 'live' | 'still' | 'timelapse' | 'delayed' | 'offline' | 'external' | 'unknown';

export interface CameraPreset { id: string; url: string; imageAt?: number; label?: string }

/**
 * Darstellungsauflagen des Betreibers. Beispiel foto-webcam.eu: Ein Klick auf das Bild muss die Kameraseite öffnen,
 * das 16:9-Bild darf weder gestreckt noch beschnitten werden, die Quelle steht als Link daneben.
 */
export interface CameraDisplay {
  /** Bild nur vollständig zeigen (`contain`), nie beschneiden oder strecken */
  noCrop?: boolean;
  /** Seitenverhältnis des Bildes, wenn der Betreiber es vorgibt (Breite / Höhe) */
  aspect?: number;
  /** Ein Klick auf das Bild öffnet diese Adresse */
  clickTo?: string;
  /** Pflichtangabe am Bild, als Link auf `creditUrl` */
  credit?: string;
  creditUrl?: string;
}

/** Dieselbe Kamera aus einer weiteren Quelle; ausgeblendet, weil eine bessere Variante gezeigt wird */
export interface CameraAlternative {
  id: string; name: string; sourceId: string; operator: string; kind: CameraKind; pageUrl: string;
  /** Grund der Zusammenführung, z. B. „gleiche Bildadresse“ oder „38 m entfernt, gleicher Name“ */
  reason: Bi;
}

export interface Camera {
  id: string; name: string;
  city?: string; country?: string;
  lat: number; lon: number;
  operator: string;
  kind: CameraKind;
  embed: CameraEmbed;
  url?: string;                // Bild, HLS-Liste oder einbettbarer Player
  stillUrl?: string;           // Standbild zu einem Video
  clipUrl?: string;            // kurzer Mitschnitt, kein Livebild
  youtubeId?: string;
  pageUrl: string;
  refreshSec: number;          // 0 = fortlaufend
  license: string;
  /** Objekterkennung nur bei offener Lizenz */
  analysisAllowed: boolean;
  sourceId: string;
  timeZone?: string;
  presets?: CameraPreset[];    // weitere Blickrichtungen am selben Standort
  imageAt?: number;            // Aufnahmezeit laut Anbieter
  providerOffline?: boolean;   // Anbieter meldet die Kamera als nicht verfügbar
  fetchedAt?: number;
  urlExpiresAt?: number;       // signierte Bildadressen laufen ab
  /** Blickrichtung in Grad (0 = Norden), wenn der Anbieter sie nennt */
  direction?: number;
  /** Bildgröße laut Anbieter in Pixeln */
  width?: number; height?: number;
  /** YouTube-Kanal des Betreibers: `embed/live_stream?channel=…` überlebt einen Neustart der Übertragung */
  youtubeChannel?: string;
  /** Originaladresse beim Betreiber, wie ein Verzeichnis (Windy) sie nennt; nur zum Erkennen von Dubletten, nie zum Laden */
  providerUrl?: string;
  /** Zeitraffer-Player des Anbieters (Windy: Tagesverlauf), zusätzlich zum Standbild */
  timelapseUrl?: string;
  display?: CameraDisplay;
  /** Weitere Quellen derselben Kamera (siehe dedupe.ts) */
  alternatives?: CameraAlternative[];
  /**
   * Ton laut Beleg: `true` der Betreiber nennt Ton (oder Musik), `false` er schließt ihn aus oder es ist ein Standbild. Fehlt das
   * Feld, ist es ungeprüft (YouTube liefert für jeden Livestream eine Audiospur, auch eine stumme).
   */
  hasAudio?: boolean;
  /** Warum diese Variante nur als „weitere Quelle“ dient, falls sie als Dublette ausgeblendet wird (ergänzt den Grund in `alternatives`) */
  alternativeNote?: Bi;
}

export interface CameraCheck {
  /** ok: erreichbar · offline: Anbieter kennt Bild oder Video nicht (mehr) · external: Einbettung untersagt · unknown: nicht prüfbar */
  state: 'ok' | 'offline' | 'external' | 'unknown';
  at: number;
  imageAt?: number;
  reason?: Bi;
}
