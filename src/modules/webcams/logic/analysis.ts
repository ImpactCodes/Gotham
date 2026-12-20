/**
 * Objekterkennung auf Kameras: Freigabe, Grundlage und Bildherkunft. Erlaubt ist sie bei offener Lizenz (`analysisAllowed`) oder
 * mit eigener Erlaubnis des Nutzers für den Anbieter (`cv.analysisGrants`, Quellen-IDs). Die Lizenzangaben (`license`) bleiben die
 * echten Bedingungen des Anbieters. Meldet die Bildherkunft der Kameras bei der Erkennung an (`provideFrameOrigins`).
 */
import { IN_TAURI } from '@/core/rpc';
import { getSetting } from '@/core/settings';
import { provideFrameOrigins, type FrameOrigin } from '@/modules/cv/logic/origin';
import { analysisBasis, type AnalysisBasis } from '@/modules/cv/logic/permission';
import { isCovered, playerIn } from '@/modules/cv/logic/region';
import { isVideoId } from '@/modules/tv/logic/youtube';
import { cameraById } from './catalog';
import type { Camera } from './types';

/**
 * Woraus die Erkennung ihr Bild nimmt. element: das angezeigte Standbild/Video (fehlt dem Anbieter die CORS-Freigabe, dasselbe
 * Standbild über den Kern) · window: live aus den eigenen Fensterpixeln des Players (nur Desktop-Programm) · live-thumbnail:
 * offizielles Live-Vorschaubild von YouTube (Rückfall ohne Fenstererfassung) · none: kein analysierbares Bild
 */
export type AnalysisFrame = 'element' | 'window' | 'live-thumbnail' | 'none';

export interface AnalysisPermission {
  /** Erkennung ist für diese Kamera möglich (Freigabe und Bild vorhanden); ob sie eingeschaltet ist, sagt `cv.enabled` */
  allowed: boolean;
  /** license: Lizenz des Anbieters · grant: eigene Erlaubnis des Nutzers · none: nicht freigegeben */
  basis: AnalysisBasis;
  frame: AnalysisFrame;
}

/** Offizielle Live-Vorschaubilder eines YouTube-Videos, das größte zuerst (YouTube erneuert sie während der Übertragung selbst). */
export const youtubeLiveThumbnails = (videoId: string) => [
  `https://i.ytimg.com/vi/${videoId}/maxresdefault_live.jpg`,
  `https://i.ytimg.com/vi/${videoId}/hqdefault_live.jpg`,
];
/** Takt, in dem das Live-Vorschaubild höchstens geholt wird */
export const LIVE_THUMBNAIL_SEC = 60;

function frameOf(c: Camera, windowCapture: boolean): AnalysisFrame {
  if (c.kind === 'external' || c.embed === 'none') return 'none';
  if (c.embed === 'image' || c.embed === 'hls') return 'element';
  if (c.embed === 'youtube') return !isVideoId(c.youtubeId ?? '') ? 'none' : windowCapture ? 'window' : 'live-thumbnail';
  // Windy-Player (Live, Zeitraffer): nur über die Fensterpixel; das Standbild zeigt die App als eigene Kamera (embed image)
  if (c.embed === 'iframe') return windowCapture ? 'window' : 'none';
  return 'none';
}

/**
 * Darf die Erkennung auf diese Kamera angewendet werden, auf welcher Grundlage und mit welchem Bild? `windowCapture` (Standard:
 * im Desktop-Programm) sagt, ob die eigenen Fensterpixel eines Players erfasst werden können.
 */
export function analysisPermission(c: Camera, opts: { windowCapture?: boolean } = {}): AnalysisPermission {
  const basis = analysisBasis(c);
  const frame = basis === 'none' ? 'none' : frameOf(c, opts.windowCapture ?? IN_TAURI);
  return { allowed: frame !== 'none', basis, frame };
}

/** Darf die Objekterkennung auf dieses Bild angewendet werden? Berücksichtigt den Hauptschalter `cv.enabled`. */
export const mayAnalyse = (c: Camera): boolean => getSetting('cv.enabled') && analysisPermission(c).allowed;

/**
 * Angezeigte Bildfläche der Kamera im eigenen Fenster: in der Fläche von CameraMedia (`data-cam-media`), mit laufendem Player
 * zuerst, die reine Bildfläche ohne Bedienleiste (`data-cam-view`, YouTube), sonst die ganze Fläche.
 */
function viewOf(id: string): Element | null {
  if (typeof document === 'undefined') return null;
  const all = [...document.querySelectorAll('[data-cam-media]')].filter((el) => el.getAttribute('data-cam-media') === id);
  const views = all.filter((el) => el.querySelector('iframe, video')).map((el) => el.querySelector('[data-cam-view]') ?? el);
  // Zeigen mehrere Flächen dieselbe Kamera (Fenster und Kamerawand), zählt die, die nicht verdeckt ist
  return views.find((v) => !isCovered(playerIn(v) ?? v, v)) ?? views[0] ?? all[0]?.querySelector('[data-cam-view]') ?? all[0] ?? null;
}

/** Bildherkunft einer Kamera für die Erkennung: Adressen, Takt und Rückfallbild. */
export function frameOriginOf(c: Camera): FrameOrigin {
  const urls = [c.embed === 'image' ? c.url : undefined, c.stillUrl, ...(c.presets ?? []).map((p) => p.url)]
    .filter((u): u is string => !!u);
  const player = c.embed === 'youtube' || c.embed === 'iframe';
  return {
    sourceId: c.sourceId,
    analysisAllowed: c.analysisAllowed,
    refreshSec: c.refreshSec,
    urls: [...new Set(urls)],
    urlExpiresAt: c.urlExpiresAt,
    remote: c.embed === 'youtube' && c.youtubeId && isVideoId(c.youtubeId)
      ? { kind: 'live-thumbnail', urls: youtubeLiveThumbnails(c.youtubeId), refreshSec: LIVE_THUMBNAIL_SEC }
      : undefined,
    view: player || c.embed === 'hls' ? () => viewOf(c.id) : undefined,
  };
}

provideFrameOrigins((id) => {
  const c = cameraById(id);
  return c ? frameOriginOf(c) : undefined;
});
