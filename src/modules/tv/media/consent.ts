/**
 * Zustimmung zu eingebetteten Playern je Anbieter (`privacy.embedConsent`). Jeder Anbieter hat seinen eigenen Schlüssel; eine
 * Zustimmung gilt nur für ihn. Die Schlüssel sind fest: `youtube` (Live-TV und YouTube-Kameras), `windy` (Windy-Player),
 * `blickfix` (BlickFix-Livekameras). Weitere eingebettete Player nutzen ihre Quellenkennung als Schlüssel.
 */
import type { Bi } from '@/core/types';
import { YOUTUBE_CONSENT } from '../logic';

export interface EmbedProvider {
  /** Anzeigename in der Zustimmungsfläche und in den Einstellungen */
  name: string;
  /** Wofür die Zustimmung gilt (Einstellungen › Privatsphäre) */
  purpose: Bi;
  /** In den Einstellungen immer aufführen, auch solange nichts entschieden ist */
  listed: boolean;
}

export const EMBED_PROVIDERS: Readonly<Record<string, EmbedProvider>> = {
  [YOUTUBE_CONSENT]: {
    name: 'YouTube (Google)', listed: true,
    purpose: { de: 'Offizielle Player von Sendern und Kameras', en: 'Official players of channels and cameras' },
  },
  windy: {
    name: 'Windy', listed: true,
    purpose: { de: 'Player der Windy-Webcams (Livebild, Tageszeitraffer)', en: 'Windy webcam players (live picture, day timelapse)' },
  },
  blickfix: {
    name: 'BlickFix', listed: true,
    purpose: { de: 'Livevideo-Player der BlickFix-Webcams', en: 'Live video player of the BlickFix webcams' },
  },
  skylinewebcams: {
    name: 'SkylineWebcams', listed: false,
    purpose: { de: 'Live-Player von SkylineWebcams, wo der Anbieter einen Live-Einbettungscode anbietet', en: 'SkylineWebcams live player where the provider offers a live embed code' },
  },
};

/** Schlüssel der Zustimmung für einen eingebetteten Player: YouTube teilt sich den Schlüssel mit Live-TV, sonst die Quelle. */
export const embedConsentKey = (sourceId: string, embed?: string): string => (embed === 'youtube' ? YOUTUBE_CONSENT : sourceId);

/** Anzeigename eines Anbieters; ohne Eintrag der übergebene Ersatz (etwa der Name laut Quellenregister) oder der Schlüssel. */
export const embedProviderName = (key: string, fallback?: string): string => EMBED_PROVIDERS[key]?.name ?? (fallback || key);

/** Host einer Player-Adresse für die Anzeige („tech.blickfix.eu“); leer, wenn die Adresse nicht lesbar ist. */
export function embedHost(url: string | undefined): string {
  if (!url) return '';
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return ''; }
}
