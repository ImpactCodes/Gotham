/**
 * Weltradio: Wiedergabe. Der Kern holt den Ton (radio.rs), hier fließt er über `radio.read` in eine MediaSource; das
 * `<audio>`-Element bekommt deren `blob:`-Adresse, die `media-src` schon erlaubt. Die CSP bleibt für Senderhosts zu.
 *
 * Hörbar wird nichts von selbst: Nur `play(station)` startet, und die Oberfläche ruft es aus einem Klick auf. Ein Sender zur Zeit
 * (auch über Fenster hinweg, das regelt der Kern). Pause trennt die Verbindung; Fortsetzen verbindet neu und ist live.
 */
import { CoreError } from '@/core/rpc';
import { tr } from '@/core/i18n';
import type { RadioCore, RadioEnded } from './core';
import type { RadioStation } from './types';

export type RadioStatus = 'idle' | 'connecting' | 'buffering' | 'playing' | 'paused' | 'reconnecting' | 'error';
/**
 * unreachable: Sender antwortet nicht · refused: Sender lehnt ab (HTTP) · blocked: vom Sender oder seinem Netz gesperrt (403, 451,
 * Sperrseite) · forbidden: aus Sicherheitsgründen gesperrt (http, private Adresse, Zugangsdaten) · unsupported: Format hier nicht
 * abspielbar · not_audio: liefert keinen Ton · broken: laut Verzeichnis gestört · unknown_station: nicht mehr im Verzeichnis ·
 * directory: Verzeichnis nicht erreichbar · offline: keine Internetverbindung · core: Kern nicht erreichbar · ended: Sender hat
 * aufgehört zu senden · time_limit: Höchstdauer erreicht · replaced: anderes Fenster spielt einen Sender · autoplay: Klick nötig ·
 * media: Ton nicht dekodierbar
 */
export type RadioErrorKind =
  | 'unreachable' | 'refused' | 'blocked' | 'forbidden' | 'unsupported' | 'not_audio' | 'broken' | 'unknown_station' | 'directory'
  | 'offline' | 'core' | 'ended' | 'time_limit' | 'replaced' | 'autoplay' | 'media';
export interface RadioError { kind: RadioErrorKind; message: string; status?: number; detail?: string }

export interface RadioPlayerState {
  status: RadioStatus;
  station: RadioStation | null;
  error: RadioError | null;
  /** „Jetzt läuft" laut Sender (ICY), unbestätigt */
  title: string | null;
  /** Host, der den Ton liefert (nach Weiterleitungen), und Name laut Sender */
  streamHost: string | null;
  icyName: string | null;
  format: 'mp3' | 'aac' | null;
  volume: number;
  muted: boolean;
  /** Beginn der laufenden Verbindung */
  startedAt: number | null;
  receivedBytes: number;
  /** Wiederverbindungen in Folge und Zeitpunkt der nächsten */
  attempt: number;
  retryAt: number | null;
}

export interface RadioPlayer {
  getState(): RadioPlayerState;
  subscribe(fn: (s: RadioPlayerState) => void): () => void;
  /** Spielt den Sender (oder den zuletzt gewählten). Aus einem Klick aufrufen. */
  play(station?: RadioStation): Promise<void>;
  /** Trennt die Verbindung, der Sender bleibt gewählt */
  pause(): void;
  /** Wie pause, Zustand „idle" */
  stop(): void;
  toggle(): void;
  retry(): void;
  setVolume(v: number): void;
  setMuted(on: boolean): void;
  destroy(): void;
}

export interface PlayerDeps {
  audio: HTMLAudioElement;
  core: RadioCore;
  MediaSource?: typeof MediaSource;
  createObjectURL?: (ms: MediaSource) => string;
  revokeObjectURL?: (url: string) => void;
  online?: () => boolean;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  now?: () => number;
}

/* ── Fehlerarten ──────────────────────────────────────────────────────── */
const MESSAGES: Record<RadioErrorKind, () => string> = {
  unreachable: () => tr('Sender antwortet nicht.', 'Station is not responding.'),
  refused: () => tr('Der Sender lehnt die Verbindung ab.', 'The station refuses the connection.'),
  blocked: () => tr('Vom Sender gesperrt, oft nur im Sendegebiet hörbar.', 'Blocked by the station, often only available in its area.'),
  forbidden: () => tr('Aus Sicherheitsgründen gesperrt: Die Adresse des Senders ist nicht zulässig.', 'Blocked for security: the station address is not allowed.'),
  unsupported: () => tr('Dieses Format lässt sich hier nicht abspielen.', 'This format cannot be played here.'),
  not_audio: () => tr('Der Sender liefert keinen Ton, sondern eine Seite oder Fehlermeldung.', 'The station sends a page or error message instead of sound.'),
  broken: () => tr('Laut Verzeichnis zurzeit gestört.', 'Marked as broken by the directory.'),
  unknown_station: () => tr('Der Sender steht nicht mehr im Verzeichnis.', 'The station is no longer in the directory.'),
  directory: () => tr('Senderverzeichnis nicht erreichbar.', 'Station directory not reachable.'),
  offline: () => tr('Keine Internetverbindung.', 'No internet connection.'),
  core: () => tr('Der Kern der App antwortet nicht.', 'The app core is not responding.'),
  ended: () => tr('Der Sender hat die Übertragung beendet.', 'The station ended the transmission.'),
  time_limit: () => tr('Nach 6 Stunden automatisch beendet. Zum Weiterhören erneut starten.', 'Stopped automatically after 6 hours. Start again to keep listening.'),
  replaced: () => tr('Ein anderes Fenster spielt jetzt einen Sender.', 'Another window is now playing a station.'),
  autoplay: () => tr('Zum Abspielen auf Wiedergabe klicken.', 'Click play to start.'),
  media: () => tr('Der Ton ließ sich nicht dekodieren.', 'The sound could not be decoded.'),
};

export const radioError = (kind: RadioErrorKind, extra: { status?: number; detail?: string } = {}): RadioError => ({ kind, message: MESSAGES[kind](), ...extra });

/** Ordnet Fehler des Kerns (`radio.open`, `radio.read`) und gemeldete Enden einer Fehlerart zu. */
export function classifyRadio(e: unknown): RadioError {
  if (!(e instanceof CoreError) && !(e && typeof e === 'object' && 'code' in e)) {
    return radioError('core', { detail: e instanceof Error ? e.message : String(e) });
  }
  const { code, message, detail } = e as RadioEnded;
  const d = detail ?? {};
  const fromDirectory = d.stage === 'directory';
  const status = typeof d.status === 'number' ? d.status : undefined;
  const make = (kind: RadioErrorKind) => radioError(kind, { status, detail: message });
  switch (code) {
    case 'cancelled': return make(d.reason === 'replaced' ? 'replaced' : 'ended');
    case 'time_limit': return make('time_limit');
    case 'ended': return make('ended');
    case 'not_found': return make(d.reason === 'unknown_station' ? 'unknown_station' : 'ended');
    case 'unsupported': return make(d.reason === 'broken' ? 'broken' : 'unsupported');
    case 'forbidden_host': return make(fromDirectory && d.reason !== 'private' && d.reason !== 'credentials' ? 'directory' : 'forbidden');
    case 'blocked': return make(fromDirectory ? 'directory' : 'blocked');
    case 'http_status': return make(fromDirectory ? 'directory' : status === 401 || status === 403 || status === 451 ? 'blocked' : 'refused');
    case 'rate_limited': return make(fromDirectory ? 'directory' : 'refused');
    case 'timeout': return make(fromDirectory ? 'directory' : d.reason === 'stalled' ? 'ended' : 'unreachable');
    case 'network':
      // ohne Stufe kam der Fehler nicht aus radio.rs: Brücke oder IPC sind weg
      return make(fromDirectory ? 'directory' : d.stage === 'stream' ? (d.reason === 'transfer' ? 'ended' : 'unreachable') : 'core');
    case 'invalid': return make(d.reason === 'not_audio' ? 'not_audio' : fromDirectory ? 'directory' : 'unsupported');
    default: return make(fromDirectory ? 'directory' : 'unreachable');
  }
}

/* ── Wiedergabe ───────────────────────────────────────────────────────── */
/** Wartet der Kern so lange auf mindestens so viel Ton, sind es etwa eine Sekunde bei 128 kbit/s und ein Aufruf je Sekunde */
const READ = { minBytes: 16 * 1024, maxBytes: 512 * 1024, waitMs: 1500 } as const;
const RECONNECTS = 3;
const STABLE_MS = 30_000;
/** Mehr Vorlauf als das heißt: hinter dem Sender zurückgefallen, zurück an den Live-Rand */
const MAX_AHEAD_SEC = 30;
const KEEP_BEHIND_SEC = 30;
const STORE_KEY = 'gotham.radio.audio';

const clamp01 = (v: number, fallback: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);
const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const reconnectDelay = (attempt: number) => 2000 * 2 ** Math.max(0, attempt - 1);

/** Wiedergabe ist möglich, wenn es MediaSource gibt und es MP3 oder AAC annimmt */
export function radioSupported(MS: typeof MediaSource | undefined = globalThis.MediaSource): boolean {
  return !!MS && typeof MS.isTypeSupported === 'function' && (MS.isTypeSupported('audio/mpeg') || MS.isTypeSupported('audio/aac'));
}

interface Pipe {
  run: number;
  ms: MediaSource;
  url: string;
  sb: SourceBuffer | null;
  session: string | null;
}

export function createRadioPlayer(deps: PlayerDeps): RadioPlayer {
  const { audio, core } = deps;
  const MS = deps.MediaSource ?? globalThis.MediaSource;
  const makeUrl = deps.createObjectURL ?? ((ms: MediaSource) => URL.createObjectURL(ms));
  const dropUrl = deps.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));
  const online = deps.online ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const storage = deps.storage === undefined ? (typeof localStorage === 'undefined' ? null : localStorage) : deps.storage;
  const now = deps.now ?? Date.now;

  const saved = (() => {
    try { return JSON.parse(storage?.getItem(STORE_KEY) ?? 'null') as { volume?: number; muted?: boolean } | null; } catch { return null; }
  })();
  let state: RadioPlayerState = {
    status: 'idle', station: null, error: null, title: null, streamHost: null, icyName: null, format: null,
    volume: clamp01(saved?.volume ?? 0.8, 0.8), muted: saved?.muted === true, startedAt: null, receivedBytes: 0, attempt: 0, retryAt: null,
  };
  const listeners = new Set<(s: RadioPlayerState) => void>();
  let run = 0;
  let pipe: Pipe | null = null;
  let dead = false;
  let wanted = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stableTimer: ReturnType<typeof setTimeout> | undefined;

  const patch = (p: Partial<RadioPlayerState>) => {
    if (dead) return;
    state = { ...state, ...p };
    listeners.forEach((fn) => fn(state));
  };
  const remember = () => {
    try { storage?.setItem(STORE_KEY, JSON.stringify({ volume: state.volume, muted: state.muted })); } catch { /* Speicher voll oder gesperrt: nur nicht gemerkt */ }
  };

  /** Beendet Verbindung und MediaSource der laufenden Wiedergabe */
  function teardown() {
    clearTimeout(retryTimer);
    clearTimeout(stableTimer);
    run += 1;
    const p = pipe;
    pipe = null;
    if (!p) return;
    if (p.session) void core.close(p.session).catch(() => {});
    try { audio.pause(); } catch { /* schon angehalten */ }
    if (audio.hasAttribute('src')) { audio.removeAttribute('src'); try { audio.load(); } catch { /* ohne Quelle */ } }
    dropUrl(p.url);
  }

  function fail(mine: number, error: RadioError) {
    if (mine !== run) return;
    wanted = false;
    teardown();
    patch({ status: error.kind === 'replaced' ? 'idle' : 'error', error, retryAt: null });
  }

  /** Ein laufender Strom brach ab: wenige Male neu verbinden, dann aufgeben */
  function dropped(mine: number, error: RadioError) {
    if (mine !== run) return;
    const retryable = (error.kind === 'ended' || error.kind === 'unreachable' || error.kind === 'core') && wanted && state.station && state.attempt < RECONNECTS;
    if (!retryable) return fail(mine, error);
    teardown();
    const attempt = state.attempt + 1;
    const wait = reconnectDelay(attempt);
    const station = state.station!;
    patch({ status: 'reconnecting', error, attempt, retryAt: now() + wait });
    retryTimer = setTimeout(() => void start(station, true), wait);
  }

  const sourceOpen = (ms: MediaSource) =>
    ms.readyState === 'open' ? Promise.resolve() : new Promise<void>((resolve) => ms.addEventListener('sourceopen', () => resolve(), { once: true }));

  function waitUpdate(sb: SourceBuffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = () => { off(); resolve(); };
      const bad = () => { off(); reject(new Error('SourceBuffer')); };
      const off = () => { sb.removeEventListener('updateend', done); sb.removeEventListener('error', bad); };
      sb.addEventListener('updateend', done);
      sb.addEventListener('error', bad);
    });
  }

  async function append(sb: SourceBuffer, data: Uint8Array) {
    const go = () => { const w = waitUpdate(sb); sb.appendBuffer(data as BufferSource); return w; };
    try {
      await go();
    } catch (e) {
      // Speicher des Puffers voll: Gehörtes entfernen und einmal neu versuchen
      if ((e as { name?: string })?.name !== 'QuotaExceededError' || !audio.buffered.length) throw e;
      const end = Math.max(audio.buffered.start(0), audio.currentTime - 5);
      if (end > audio.buffered.start(0)) { const w = waitUpdate(sb); sb.remove(audio.buffered.start(0), end); await w; }
      await go();
    }
  }

  /** Gehörtes entfernen, nach Stillstand zurück an den Live-Rand */
  async function tidy(sb: SourceBuffer) {
    if (sb.updating || !audio.buffered.length) return;
    const start = audio.buffered.start(0);
    const end = audio.buffered.end(audio.buffered.length - 1);
    if (end - audio.currentTime > MAX_AHEAD_SEC) audio.currentTime = Math.max(start, end - 3);
    else if (audio.currentTime < start) audio.currentTime = start;
    if (audio.currentTime - start > 2 * KEEP_BEHIND_SEC) {
      const w = waitUpdate(sb);
      sb.remove(start, audio.currentTime - KEEP_BEHIND_SEC);
      await w;
    }
  }

  async function pump(mine: number, session: string, sb: SourceBuffer) {
    let received = 0;
    while (mine === run) {
      let chunk;
      try {
        chunk = await core.read(session, READ);
      } catch (e) {
        return dropped(mine, classifyRadio(e));
      }
      if (mine !== run) return;
      if (chunk.title !== state.title) patch({ title: chunk.title });
      if (chunk.bytes > 0) {
        received += chunk.bytes;
        try {
          await append(sb, fromBase64(chunk.dataBase64));
          if (mine !== run) return;
          await tidy(sb);
        } catch (e) {
          if (mine !== run) return;
          return fail(mine, radioError('media', { detail: e instanceof Error ? e.message : String(e) }));
        }
        patch({ receivedBytes: received });
      }
      if (chunk.ended) return dropped(mine, classifyRadio(chunk.ended));
    }
  }

  async function start(station: RadioStation, keepAttempt: boolean) {
    if (dead) return;
    teardown();
    const mine = run;
    wanted = true;
    const same = state.station?.uuid === station.uuid;
    patch({
      status: keepAttempt ? 'reconnecting' : 'connecting', station, error: null, retryAt: null, streamHost: null, icyName: null, format: null,
      startedAt: null, receivedBytes: 0, attempt: keepAttempt && same ? state.attempt : 0, ...(same ? {} : { title: null }),
    });
    if (!MS || !radioSupported(MS)) return fail(mine, radioError('unsupported', { detail: 'MediaSource' }));
    if (!online()) return fail(mine, radioError('offline'));
    // Element und Wiedergabe noch innerhalb des Klicks anmelden; Ton kommt erst mit den Daten
    const ms = new MS();
    const url = makeUrl(ms);
    pipe = { run: mine, ms, url, sb: null, session: null };
    audio.src = url;
    audio.volume = state.volume;
    audio.muted = state.muted;
    audio.play()?.catch((e: unknown) => {
      if (mine !== run || (e as { name?: string })?.name !== 'NotAllowedError') return;
      // ohne Nutzeraktion: Verbindung wieder trennen, statt unhörbar zu laden
      fail(mine, radioError('autoplay'));
    });
    let info;
    try {
      info = await core.open(station.uuid);
    } catch (e) {
      return fail(mine, classifyRadio(e));
    }
    if (mine !== run || !pipe) {
      void core.close(info.session).catch(() => {});
      return;
    }
    pipe.session = info.session;
    patch({ streamHost: info.streamHost, icyName: info.icyName, format: info.format, startedAt: now() });
    if (!MS.isTypeSupported(info.mime)) return fail(mine, radioError('unsupported', { detail: info.mime }));
    await sourceOpen(ms);
    if (mine !== run) return;
    let sb: SourceBuffer;
    try {
      sb = ms.addSourceBuffer(info.mime);
      try { sb.mode = 'sequence'; } catch { /* Standard des Formats */ }
    } catch (e) {
      return fail(mine, radioError('unsupported', { detail: e instanceof Error ? e.message : info.mime }));
    }
    pipe.sb = sb;
    if (state.status === 'connecting') patch({ status: 'buffering' });
    void pump(mine, info.session, sb);
  }

  /* Zustand aus dem Element */
  const onPlaying = () => {
    if (!pipe) return;
    patch({ status: 'playing', error: null, retryAt: null });
    clearTimeout(stableTimer);
    // erst nach stabiler Wiedergabe zählt der nächste Abbruch wieder als erster
    stableTimer = setTimeout(() => patch({ attempt: 0 }), STABLE_MS);
  };
  const onWaiting = () => { if (pipe && state.status === 'playing') patch({ status: 'buffering' }); };
  const onPause = () => {
    // Medientasten oder Systemsteuerung: Verbindung trennen, statt im Hintergrund weiterzuladen
    if (pipe && wanted && state.status === 'playing') pause();
  };
  const onError = () => {
    if (!pipe || !audio.error) return;
    fail(run, radioError('media', { detail: audio.error.message || `MediaError ${audio.error.code}` }));
  };
  const onVolume = () => {
    if (audio.volume !== state.volume || audio.muted !== state.muted) { patch({ volume: audio.volume, muted: audio.muted }); remember(); }
  };
  const onOnline = () => { if (state.status === 'error' && state.error?.kind === 'offline' && state.station) void start(state.station, false); };
  const onHide = () => teardown();
  const events: [string, () => void][] = [['playing', onPlaying], ['waiting', onWaiting], ['pause', onPause], ['error', onError], ['volumechange', onVolume]];
  events.forEach(([n, fn]) => audio.addEventListener(n, fn));
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline);
    window.addEventListener('pagehide', onHide);
  }

  function pause() {
    if (dead) return;
    wanted = false;
    teardown();
    if (state.station) patch({ status: 'paused', retryAt: null, attempt: 0, error: null });
  }

  return {
    getState: () => state,
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    play(station) {
      const s = station ?? state.station;
      return s ? start(s, false) : Promise.resolve();
    },
    pause,
    stop() {
      if (dead) return;
      wanted = false;
      teardown();
      patch({ status: 'idle', retryAt: null, attempt: 0, error: null, title: null, streamHost: null, icyName: null, format: null, startedAt: null });
    },
    toggle() {
      if (['connecting', 'buffering', 'playing', 'reconnecting'].includes(state.status)) pause();
      else if (state.station) void start(state.station, false);
    },
    retry() { if (state.station) void start(state.station, false); },
    setVolume(v) {
      const volume = clamp01(v, state.volume);
      audio.volume = volume;
      patch({ volume });
      remember();
    },
    setMuted(on) {
      audio.muted = on;
      patch({ muted: on });
      remember();
    },
    destroy() {
      if (dead) return;
      wanted = false;
      teardown();
      patch({ status: 'idle' });
      dead = true;
      listeners.clear();
      events.forEach(([n, fn]) => audio.removeEventListener(n, fn));
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('pagehide', onHide);
      }
    },
  };
}
