/**
 * Offizieller YouTube-Player im iframe. Geladen wird er erst nach Zustimmung; das prüft der Aufrufer.
 * Zustand und Fehler meldet der Player über postMessage (`enablejsapi=1`), ohne dass fremder Code in der App läuft.
 */
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { useEvent } from '@/ui/lib';
import { YOUTUBE_IFRAME } from '../logic';

/** silent: iframe geladen, der Player antwortet aber nicht (YouTube nicht erreichbar oder Rückmeldung blockiert) */
export type YtPhase = 'loading' | 'silent' | 'ready' | 'playing' | 'paused' | 'buffering' | 'ended' | 'error';
export interface YtInfo {
  phase: YtPhase;
  /** Titel der Übertragung laut Player */
  title?: string;
  /** 2, 5: Wiedergabe · 100: nicht gefunden · 101, 150: Einbettung untersagt · 153: Referrer fehlt */
  errorCode?: number;
}

const PHASES: Record<number, YtPhase> = { [-1]: 'ready', 0: 'ended', 1: 'playing', 2: 'paused', 3: 'buffering', 5: 'ready' };
const SILENT_AFTER_MS = 8000;

export interface YoutubeFrameProps {
  /** Adresse aus `youtubeEmbedUrl` bzw. `channelEmbedUrl` (startet stumm) */
  src: string;
  title: string;
  muted: boolean;
  /** 0 bis 1 */
  volume: number;
  paused?: boolean;
  onInfo?: (info: YtInfo) => void;
  /** Optional: einzelne Befehle an den Player, wenn die Props nicht reichen (Webcams: Abspielen nach selbst angehaltenem Player) */
  ref?: Ref<YoutubeFrameHandle>;
}
/** Befehl der offiziellen Player-API, z. B. `playVideo`; wirkt erst, wenn der Player antwortet */
export interface YoutubeFrameHandle { command(func: 'playVideo' | 'pauseVideo' | 'mute' | 'unMute' | 'setVolume', args?: unknown[]): void }

export function YoutubeFrame({ src, title, muted, volume, paused, onInfo, ref }: YoutubeFrameProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [info, setInfo] = useState<YtInfo>({ phase: 'loading' });
  const heard = useRef(false);
  const wanted = useRef({ muted, volume, paused });
  wanted.current = { muted, volume, paused };

  const { url, origin } = useMemo(() => {
    const u = new URL(src);
    u.searchParams.set('enablejsapi', '1');
    // Ohne passende Herkunft verwirft der Player die Nachrichten; nur für http(s) bekannt
    if (/^https?:$/.test(location.protocol)) u.searchParams.set('origin', location.origin);
    return { url: u.href, origin: u.origin };
  }, [src]);

  const post = useEvent((message: Record<string, unknown>) => {
    frame.current?.contentWindow?.postMessage(JSON.stringify({ ...message, id: 1, channel: 'widget' }), origin);
  });
  const command = useEvent((func: string, args: unknown[] = []) => post({ event: 'command', func, args }));
  const applyWanted = useEvent(() => {
    const w = wanted.current;
    command(w.muted ? 'mute' : 'unMute');
    command('setVolume', [Math.round(w.volume * 100)]);
    if (w.paused) command('pauseVideo');
  });
  const report = useEvent((next: YtInfo) => onInfo?.(next));
  useImperativeHandle(ref, () => ({ command: (func, args) => { if (heard.current) command(func, args); } }), [command]);

  useEffect(() => {
    heard.current = false;
    setInfo({ phase: 'loading' });
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.origin !== origin) return;
      let data: { event?: string; info?: unknown };
      try { data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch { return; }
      if (!data || typeof data !== 'object') return;
      const first = !heard.current;
      heard.current = true;
      setInfo((old) => {
        const next: YtInfo = old.phase === 'loading' || old.phase === 'silent' ? { ...old, phase: 'ready' } : { ...old };
        if (data.event === 'onError') { next.phase = 'error'; next.errorCode = Number(data.info) || 0; }
        if (data.event === 'onStateChange' && typeof data.info === 'number') next.phase = PHASES[data.info] ?? next.phase;
        if ((data.event === 'infoDelivery' || data.event === 'initialDelivery') && data.info && typeof data.info === 'object') {
          const i = data.info as { playerState?: unknown; videoData?: { title?: unknown } };
          if (typeof i.playerState === 'number' && next.phase !== 'error') next.phase = PHASES[i.playerState] ?? next.phase;
          const name = i.videoData?.title;
          if (typeof name === 'string' && name.trim()) next.title = name.trim().slice(0, 200);
        }
        return next.phase === old.phase && next.title === old.title && next.errorCode === old.errorCode ? old : next;
      });
      if (first || data.event === 'onReady') applyWanted();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [origin, url, applyWanted]);

  useEffect(() => { report(info); }, [info, report]);
  useEffect(() => { if (heard.current) command(muted ? 'mute' : 'unMute'); }, [muted, command]);
  useEffect(() => { if (heard.current) command('setVolume', [Math.round(volume * 100)]); }, [volume, command]);
  useEffect(() => { if (heard.current) command(paused ? 'pauseVideo' : 'playVideo'); }, [paused, command]);

  // Der Player antwortet erst, nachdem er „listening" empfangen hat; bis dahin wiederholt anklopfen.
  const timers = useRef<{ knock?: ReturnType<typeof setInterval>; silent?: ReturnType<typeof setTimeout> }>({});
  const stopTimers = () => { clearInterval(timers.current.knock); clearTimeout(timers.current.silent); };
  useEffect(() => stopTimers, [url]);
  const onLoad = () => {
    stopTimers();
    const knock = () => { if (heard.current) clearInterval(timers.current.knock); else post({ event: 'listening' }); };
    knock();
    timers.current.knock = setInterval(knock, 500);
    timers.current.silent = setTimeout(() => {
      clearInterval(timers.current.knock);
      if (!heard.current) setInfo((old) => (old.phase === 'loading' ? { phase: 'silent' } : old));
    }, SILENT_AFTER_MS);
  };

  return <iframe ref={frame} key={url} className="md-frame" src={url} title={title} {...YOUTUBE_IFRAME} onLoad={onLoad} />;
}
