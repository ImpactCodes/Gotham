/** Gemeinsame Hilfen für Player in TV und Webcams: Netz, Sichtbarkeit, Vollbild, Bild-in-Bild, HLS. */
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { tr } from '@/core/i18n';
import { getSetting, setSetting, useSetting } from '@/core/settings';
import { toastError } from '@/core/store';
import { createPlayer, YOUTUBE_CONSENT, type PlayerState, type Quality, type TvPlayer } from '../logic';

/* ── Netz und Fenster ─────────────────────────────────────────────────── */
const onNet = (fn: () => void) => {
  window.addEventListener('online', fn);
  window.addEventListener('offline', fn);
  return () => { window.removeEventListener('online', fn); window.removeEventListener('offline', fn); };
};
/** false nur, wenn das Betriebssystem keine Verbindung meldet. true heißt nicht, dass ein Anbieter erreichbar ist. */
export const useOnline = () => useSyncExternalStore(onNet, () => navigator.onLine, () => true);

const onVisibility = (fn: () => void) => {
  document.addEventListener('visibilitychange', fn);
  return () => document.removeEventListener('visibilitychange', fn);
};
/** Fenster minimiert oder vollständig verdeckt, sofern `performance.pauseHidden` das Pausieren verlangt. */
export function usePageHidden(): boolean {
  const hidden = useSyncExternalStore(onVisibility, () => document.hidden, () => false);
  return useSetting('performance.pauseHidden') && hidden;
}

/* ── Vollbild auf einem Container (nicht auf dem Video, sonst fehlen Überlagerungen) ── */
export interface Fullscreen { active: boolean; supported: boolean; toggle(): void }
export function useFullscreen(ref: RefObject<HTMLElement | null>): Fullscreen {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const sync = () => setActive(!!ref.current && document.fullscreenElement === ref.current);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, [ref]);
  return {
    active,
    supported: typeof document !== 'undefined' && document.fullscreenEnabled !== false,
    toggle() {
      const el = ref.current;
      if (!el) return;
      const done = document.fullscreenElement === el ? document.exitFullscreen() : el.requestFullscreen();
      done.catch((e: unknown) => toastError(tr('Vollbild nicht möglich', 'Fullscreen not possible'), e));
    },
  };
}

/** true, solange der Zeiger über dem Element ruht. Blendet im Vollbild Leiste und Zeiger aus. */
export function useIdle(ref: RefObject<HTMLElement | null>, on: boolean, afterMs = 2600): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!on || !el) { setIdle(false); return; }
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => setIdle(true), afterMs);
    };
    wake();
    el.addEventListener('pointermove', wake);
    el.addEventListener('keydown', wake);
    return () => { clearTimeout(timer); el.removeEventListener('pointermove', wake); el.removeEventListener('keydown', wake); };
  }, [ref, on, afterMs]);
  return idle;
}

/* ── Bild-in-Bild ─────────────────────────────────────────────────────── */
export interface Pip { supported: boolean; active: boolean; toggle(): void }
export function usePip(video: HTMLVideoElement | null): Pip {
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!video) { setActive(false); return; }
    const enter = () => setActive(true);
    const leave = () => setActive(false);
    video.addEventListener('enterpictureinpicture', enter);
    video.addEventListener('leavepictureinpicture', leave);
    setActive(document.pictureInPictureElement === video);
    return () => {
      video.removeEventListener('enterpictureinpicture', enter);
      video.removeEventListener('leavepictureinpicture', leave);
      // Das Bild-in-Bild-Fenster gehört zu diesem Element und darf es nicht überleben
      if (document.pictureInPictureElement === video) void document.exitPictureInPicture().catch(() => undefined);
    };
  }, [video]);
  return {
    active,
    supported: !!video && typeof document !== 'undefined' && !!document.pictureInPictureEnabled,
    toggle() {
      if (!video) return;
      const done = document.pictureInPictureElement === video ? document.exitPictureInPicture() : video.requestPictureInPicture();
      done.catch((e: unknown) => toastError(tr('Bild-in-Bild nicht möglich', 'Picture-in-picture not possible'), e));
    },
  };
}

/* ── HLS über createPlayer ────────────────────────────────────────────── */
export interface HlsOptions {
  /** false hält Wiedergabe und Laden an (unsichtbar, vom Nutzer angehalten, kein Netz) */
  active: boolean;
  muted: boolean;
  volume: number;
  quality: Quality;
}
export interface HlsHandle { state: PlayerState | null; retry(): void }

/** Ein Player je Videoelement und Adresse. Baut beim Wechsel der Adresse neu auf und gibt beim Abbau alles frei. */
export function useHlsPlayer(video: HTMLVideoElement | null, url: string | null, o: HlsOptions): HlsHandle {
  const [state, setState] = useState<PlayerState | null>(null);
  const player = useRef<TvPlayer | null>(null);
  const opts = useRef(o);
  opts.current = o;

  useEffect(() => {
    if (!video || !url) { setState(null); return; }
    const { active, muted, volume, quality } = opts.current;
    const p = createPlayer(video, { hlsUrl: url }, { muted, volume, quality, autoplay: active });
    player.current = p;
    setState(p.getState());
    const off = p.subscribe(setState);
    return () => { off(); p.destroy(); player.current = null; };
  }, [video, url]);

  useEffect(() => { if (o.active) player.current?.play(); else player.current?.pause(); }, [o.active, video, url]);
  useEffect(() => { player.current?.setMuted(o.muted); }, [o.muted, video, url]);
  useEffect(() => { player.current?.setVolume(o.volume); }, [o.volume, video, url]);
  useEffect(() => { player.current?.setQuality(o.quality); }, [o.quality, video, url]);

  return { state, retry: () => player.current?.retry() };
}

/* ── Zustimmung zu eingebetteten Drittanbietern ───────────────────────── */
/** Zustimmung je Anbieter aus `privacy.embedConsent`; gilt bis zum Widerruf. */
export function useEmbedConsent(key: string = YOUTUBE_CONSENT): [granted: boolean, set: (on: boolean) => void] {
  const granted = useSetting('privacy.embedConsent')[key] === true;
  return [granted, (on) => setEmbedConsent(key, on)];
}
export const setEmbedConsent = (key: string, on: boolean) =>
  setSetting('privacy.embedConsent', { ...getSetting('privacy.embedConsent'), [key]: on });

/** Zählt herunter bis `until`; 0, wenn der Zeitpunkt erreicht ist oder fehlt. */
export function useSecondsUntil(until: number | null | undefined): number {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!until) { setLeft(0); return; }
    const read = () => setLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000)));
    read();
    const timer = setInterval(read, 500);
    return () => clearInterval(timer);
  }, [until]);
  return left;
}

/** Bleibt nach dem Verschwinden noch kurz wahr, damit ein Umbau des Layouts einen eingebetteten Player nicht neu lädt. */
export function useLinger(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(on);
  useEffect(() => {
    if (on) { setHeld(true); return; }
    const timer = setTimeout(() => setHeld(false), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on || held;
}
