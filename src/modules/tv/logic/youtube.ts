/** Offizieller YouTube-Player. Wird auch vom Modul „Webcams" genutzt. */
export interface YoutubeRef { videoId?: string; channelId?: string }

/**
 * Attribute für jedes YouTube-iframe. Ohne Referer meldet der Player „Fehler 153", deshalb nie `no-referrer` setzen.
 */
export const YOUTUBE_IFRAME = {
  referrerPolicy: 'strict-origin-when-cross-origin',
  allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen',
  allowFullScreen: true,
} as const;

/** Schlüssel für die Zustimmung in `privacy.embedConsent` */
export const YOUTUBE_CONSENT = 'youtube';

export const isVideoId = (id: string) => /^[\w-]{11}$/.test(id);

export interface YoutubeEmbedOptions {
  muted?: boolean;
  autoplay?: boolean;
  /**
   * Player ohne eigene Bedienelemente, nur über offizielle Parameter (Webcams): keine Steuerleiste, keine Tastatur, kein
   * Vollbildknopf, keine Anmerkungen. Gesteuert wird über die Player-API per postMessage. Logo und Kennzeichnung bleiben.
   * Ohne diese Option entsteht die Adresse unverändert (Live-TV).
   */
  chromeless?: boolean;
}

export function youtubeEmbedUrl(ref: YoutubeRef, opts: YoutubeEmbedOptions = {}): string {
  const params = new URLSearchParams({
    autoplay: opts.autoplay === false ? '0' : '1',
    mute: opts.muted === false ? '0' : '1',
    playsinline: '1',
    rel: '0',
  });
  if (opts.chromeless) {
    params.set('controls', '0');
    params.set('disablekb', '1');
    params.set('fs', '0');
    params.set('iv_load_policy', '3');
    params.set('enablejsapi', '1');
  }
  if (ref.videoId) return `https://www.youtube.com/embed/${encodeURIComponent(ref.videoId)}?${params}`;
  if (!ref.channelId) throw new Error('YouTube: weder Video noch Kanal angegeben');
  params.set('channel', ref.channelId);
  return `https://www.youtube.com/embed/live_stream?${params}`;
}

export const youtubeOembedUrl = (videoId: string) =>
  `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`;
