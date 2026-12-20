/** HLS-Player mit Wiederverbindung. YouTube-Sender laufen im offiziellen iframe und brauchen ihn nicht. */
import type HlsType from 'hls.js';
import type { ErrorData } from 'hls.js';

export type PlayerStatus = 'loading' | 'playing' | 'paused' | 'buffering' | 'reconnecting' | 'error' | 'destroyed';
/** refused: Server lehnt ab (z. B. Region) · unsupported: Wiedergabe hier nicht möglich */
export type PlayerErrorKind = 'network' | 'refused' | 'media' | 'stalled' | 'unsupported';
/** Bildhöhe in Pixeln; gilt senderübergreifend als Obergrenze */
export type Quality = 'auto' | number;

export interface PlayerState {
  status: PlayerStatus;
  /** auswählbare Bildhöhen, absteigend; leer bei nur einer Qualität */
  qualities: number[];
  quality: Quality;
  currentHeight: number | null;
  attempt: number;              // Wiederverbindungen in Folge
  retryAt: number | null;       // Zeitpunkt des nächsten Versuchs
  error: { kind: PlayerErrorKind; detail: string } | null;
  muted: boolean;
  volume: number;
}
export interface TvPlayer {
  getState(): PlayerState;
  subscribe(fn: (s: PlayerState) => void): () => void;
  play(): void;
  /** Hält auch das Laden an. Für unsichtbare Player aufrufen. */
  pause(): void;
  setMuted(on: boolean): void;
  setVolume(v: number): void;
  setQuality(q: Quality): void;
  retry(): void;
  destroy(): void;
}
export interface PlayerOptions { muted?: boolean; volume?: number; quality?: Quality; autoplay?: boolean }

const STALL_MS = 15_000;
const STABLE_MS = 30_000;
const MAX_WAIT_MS = 60_000;

/** 2, 4, 8 … höchstens 60 Sekunden, mit Streuung; abgelehnte Streams gleich mit größtem Abstand */
export function reconnectDelay(attempt: number, refused = false, random = Math.random()): number {
  const base = refused ? MAX_WAIT_MS : Math.min(MAX_WAIT_MS, 2000 * 2 ** Math.min(attempt - 1, 10));
  return Math.round(base * (0.85 + random * 0.3));
}

/** Gespeicherte Einstellung `tv.quality` lesen */
export function parseQuality(v: string | number): Quality {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 'auto';
}

/** Index der besten Stufe bis zur gewünschten Höhe, sonst die kleinste; -1 = automatisch */
export function pickLevel(levels: { height: number; bitrate: number }[], q: Quality): number {
  if (q === 'auto' || !levels.length) return -1;
  const ranked = levels.map((l, i) => ({ ...l, i })).sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);
  return (ranked.find((l) => l.height <= q) ?? ranked[ranked.length - 1]).i;
}

const clamp = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5);

/** Startet sofort und standardmäßig stumm. Der Aufrufer muss `destroy()` aufrufen. */
export function createPlayer(video: HTMLVideoElement, channel: { hlsUrl: string }, opts: PlayerOptions = {}): TvPlayer {
  let state: PlayerState = {
    status: 'loading', qualities: [], quality: opts.quality ?? 'auto', currentHeight: null,
    attempt: 0, retryAt: null, error: null, muted: opts.muted ?? true, volume: clamp(opts.volume ?? 0.5),
  };
  const listeners = new Set<(s: PlayerState) => void>();
  let hls: HlsType | null = null;
  let wanted = opts.autoplay !== false;
  let dead = false;
  let run = 0;                  // entwertet Rückmeldungen älterer Verbindungen
  let mediaRecovered = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  let stableTimer: ReturnType<typeof setTimeout> | undefined;

  const patch = (p: Partial<PlayerState>) => {
    if (dead) return;
    state = { ...state, ...p };
    listeners.forEach((fn) => fn(state));
  };
  const clearTimers = () => { clearTimeout(retryTimer); clearTimeout(stallTimer); clearTimeout(stableTimer); };
  function release() {
    clearTimers();
    run += 1;
    hls?.destroy();
    hls = null;
    if (video.hasAttribute('src')) { video.removeAttribute('src'); video.load(); }
  }

  function reconnect(kind: PlayerErrorKind, detail: string) {
    if (dead || !wanted) return;
    release();
    const attempt = state.attempt + 1;
    const wait = reconnectDelay(attempt, kind === 'refused');
    patch({ status: 'reconnecting', attempt, retryAt: Date.now() + wait, error: { kind, detail } });
    retryTimer = setTimeout(() => void connect(), wait);
  }

  function startPlayback() {
    if (!wanted) return;
    video.play()?.catch((e: unknown) => {
      if (dead || !(e instanceof Error) || e.name !== 'NotAllowedError') return;
      // Ohne Nutzeraktion ist nur stumme Wiedergabe erlaubt
      if (!video.muted) { setMuted(true); startPlayback(); } else { wanted = false; patch({ status: 'paused' }); }
    });
  }

  function onHlsError(H: typeof HlsType, data: ErrorData) {
    if (!data.fatal) return;
    const code = data.response?.code;
    if (data.type === H.ErrorTypes.MEDIA_ERROR && !mediaRecovered) {
      mediaRecovered = true;
      hls?.recoverMediaError();
      return;
    }
    const kind = code && [401, 403, 404, 410, 451].includes(code) ? 'refused' : data.type === H.ErrorTypes.MEDIA_ERROR ? 'media' : 'network';
    reconnect(kind, code ? `${data.details} (HTTP ${code})` : data.details);
  }

  async function connect() {
    release();
    const mine = run;
    patch({ status: state.attempt ? 'reconnecting' : 'loading', retryAt: null });
    watchStall();
    try {
      const { default: H } = await import('hls.js');
      if (dead || mine !== run) return;
      if (!H.isSupported()) {
        if (!video.canPlayType('application/vnd.apple.mpegurl')) {
          clearTimers();
          patch({ status: 'error', error: { kind: 'unsupported', detail: 'HLS' } });
          return;
        }
        video.src = channel.hlsUrl;
        startPlayback();
        return;
      }
      mediaRecovered = false;
      const h = new H({ capLevelToPlayerSize: true, backBufferLength: 30, maxBufferLength: 20 });
      hls = h;
      h.on(H.Events.MANIFEST_PARSED, () => {
        const heights = [...new Set(h.levels.map((l) => l.height).filter((n) => n > 0))].sort((a, b) => b - a);
        patch({ qualities: heights.length > 1 ? heights : [] });
        applyQuality();
        startPlayback();
      });
      h.on(H.Events.LEVEL_SWITCHED, (_e, d) => patch({ currentHeight: h.levels[d.level]?.height || null }));
      h.on(H.Events.ERROR, (_e, d) => { if (mine === run) onHlsError(H, d); });
      h.loadSource(channel.hlsUrl);
      h.attachMedia(video);
    } catch (e) {
      if (!dead && mine === run) reconnect('network', e instanceof Error ? e.message : String(e));
    }
  }

  function applyQuality() {
    if (!hls?.levels.length) return;
    const level = pickLevel(hls.levels, state.quality);
    hls.autoLevelCapping = -1;
    // Feste Wahl gilt unabhängig von der Playergröße
    hls.config.capLevelToPlayerSize = level < 0;
    hls.capLevelToPlayerSize = level < 0;
    hls.nextLevel = level;
  }

  function watchStall() {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => { if (wanted) reconnect('stalled', 'timeout'); }, STALL_MS);
  }
  const onPlaying = () => {
    clearTimeout(stallTimer);
    patch({ status: 'playing', error: null, retryAt: null });
    clearTimeout(stableTimer);
    // Erst nach stabiler Wiedergabe zählt der nächste Abbruch wieder als erster
    stableTimer = setTimeout(() => patch({ attempt: 0 }), STABLE_MS);
  };
  const onWaiting = () => {
    if (!wanted || state.status !== 'playing') return;
    clearTimeout(stableTimer);
    patch({ status: 'buffering' });
    watchStall();
  };
  const onTime = () => { if (state.status === 'buffering' && !video.paused) onPlaying(); };
  const onPause = () => { if (state.status === 'playing') patch({ status: 'paused' }); };
  const onVolume = () => {
    if (state.muted !== video.muted || state.volume !== video.volume) patch({ muted: video.muted, volume: video.volume });
  };
  const onOnline = () => { if (wanted && state.status === 'reconnecting') retry(); };
  const onVideoError = () => {
    // Mit hls.js meldet dessen eigenes Ereignis den Fehler
    if (!hls && video.hasAttribute('src')) reconnect('media', video.error?.message || 'media');
  };
  const onEnded = () => { if (wanted) reconnect('stalled', 'ended'); };

  function setMuted(on: boolean) { video.muted = on; patch({ muted: on }); }
  function retry() {
    if (dead) return;
    wanted = true;
    patch({ error: null });
    void connect();
  }

  const events: [string, () => void][] = [
    ['playing', onPlaying], ['waiting', onWaiting], ['timeupdate', onTime], ['pause', onPause],
    ['volumechange', onVolume], ['error', onVideoError], ['ended', onEnded],
  ];
  events.forEach(([name, fn]) => video.addEventListener(name, fn));
  window.addEventListener('online', onOnline);

  video.muted = state.muted;
  video.volume = state.volume;
  if (wanted) void connect(); else state = { ...state, status: 'paused' };

  return {
    getState: () => state,
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    play() {
      if (dead || (wanted && state.status !== 'paused')) return;
      wanted = true;
      // Neu verbinden führt zuverlässig an den Live-Rand zurück
      void connect();
    },
    pause() {
      if (dead) return;
      wanted = false;
      release();
      video.pause();
      patch({ status: 'paused', retryAt: null, attempt: 0, error: null });
    },
    setMuted,
    setVolume(v) { video.volume = clamp(v); patch({ volume: video.volume }); },
    setQuality(q) { patch({ quality: q }); applyQuality(); },
    retry,
    destroy() {
      if (dead) return;
      release();
      patch({ status: 'destroyed', retryAt: null });
      dead = true;
      listeners.clear();
      events.forEach(([name, fn]) => video.removeEventListener(name, fn));
      window.removeEventListener('online', onOnline);
    },
  };
}
