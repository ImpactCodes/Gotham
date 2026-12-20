/**
 * GOTHAM-Steuerleiste für YouTube-Kameras. Der Player läuft ohne eigene Bedienelemente (`youtubeEmbedUrl(…, { chromeless })`)
 * und nimmt weder Zeiger noch Tastatur an; Ton, Pause, Neuladen und Vollbild gehen über diese Leiste und die offizielle
 * Player-API (postMessage, siehe `YoutubeFrame`). Die Leiste liegt unter dem Bild, nie darauf: Logo, Wasserzeichen und
 * Einblendungen des Players bleiben unverdeckt und unbeschnitten.
 *
 * Dazu das Tonzeichen für Beschriftungen: gesichert (`hasAudio` laut Katalog) und vermutet (YouTube: „Ton möglich“) sehen
 * verschieden aus.
 */
import { useEffect, useId } from 'react';
import { create } from 'zustand';
import { ExternalLink, Fullscreen as FullscreenIcon, LoaderCircle, Minimize, Pause, Play, RefreshCw, TriangleAlert, Volume2, VolumeX } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { useT } from '@/core/i18n';
import { cx, Icon, IconButton, Slider, Tooltip, type Tone } from '@/ui';
import type { Fullscreen, YtInfo } from '@/modules/tv/media';
import { cameraCredit, Credit } from './Credit';
import type { Camera, CameraView } from './logic';

type T = ReturnType<typeof useT>;

/* ── Ton: höchstens eine Kamera je Fenster hat Ton ─────────────────────── */
const useSound = create<{ owner: string | null; volume: number }>(() => ({ owner: null, volume: 0.5 }));

export interface CamSound { muted: boolean; volume: number; setMuted(muted: boolean): void; setVolume(volume: number): void }

/** Ton eines Kameraplatzes. Schaltet ein Platz den Ton ein, werden alle anderen stumm; die Lautstärke gilt für alle. */
export function useCamSound(): CamSound {
  const key = useId();
  const audible = useSound((s) => s.owner === key);
  const volume = useSound((s) => s.volume);
  useEffect(() => () => { if (useSound.getState().owner === key) useSound.setState({ owner: null }); }, [key]);
  return {
    muted: !audible,
    volume,
    setMuted: (muted) => useSound.setState((s) => ({ owner: muted ? (s.owner === key ? null : s.owner) : key })),
    setVolume: (v) => useSound.setState((s) => ({ volume: v, owner: v > 0 ? key : s.owner === key ? null : s.owner })),
  };
}

/* ── Zustand für die Leiste ───────────────────────────────────────────── */
/** Warum kein Player läuft: Zustimmung fehlt, kein Netz, Fläche zu klein, Limit der Wand, nicht sichtbar */
export type YtGate = 'consent' | 'offline' | 'small' | 'limit' | 'idle';
export interface YtStatus { label: string; tone: Tone; spin?: boolean; pulse?: boolean; detail?: string }

export function ytStatus(t: T, gate: YtGate | null, yt: YtInfo, liveKind: boolean, viaChannel: boolean): YtStatus {
  switch (gate) {
    case 'consent': return { label: t('Zustimmung nötig', 'Consent needed'), tone: 'info', detail: t('YouTube lädt erst nach Zustimmung.', 'YouTube loads only after consent.') };
    case 'offline': return { label: t('Offline', 'Offline'), tone: 'warn', detail: t('Keine Netzverbindung.', 'No network connection.') };
    case 'small': return { label: t('Zu klein', 'Too small'), tone: 'neutral', detail: t('Der YouTube-Player braucht mindestens 200 × 200 Pixel.', 'The YouTube player needs at least 200 × 200 pixels.') };
    case 'limit': return { label: t('Limit erreicht', 'Limit reached'), tone: 'neutral', detail: t('Es laufen schon so viele Livebilder, wie das Limit der Kamerawand erlaubt.', 'As many live pictures are running as the camera wall limit allows.') };
    case 'idle': return { label: t('Angehalten', 'Paused'), tone: 'neutral' };
    default: break;
  }
  const also = viaChannel ? t(' (auch für die Kanalübertragung)', ' (also for the channel stream)') : '';
  switch (yt.phase) {
    case 'loading': return { label: t('Verbinde', 'Connecting'), tone: 'info', spin: true };
    case 'silent': return { label: t('Keine Rückmeldung', 'No response'), tone: 'warn', detail: t('Der YouTube-Player meldet sich nicht; maßgeblich ist das Bild. „Neu laden“ startet ihn neu.', 'The YouTube player does not respond; the picture is authoritative. “Reload” restarts it.') };
    case 'ready': return { label: t('Bereit', 'Ready'), tone: 'neutral', detail: t('Der Player wartet. „Abspielen“ startet ihn.', 'The player is waiting. “Play” starts it.') };
    case 'playing': return liveKind ? { label: 'Live', tone: 'live', pulse: true } : { label: t('Läuft', 'Playing'), tone: 'live' };
    case 'buffering': return { label: t('Puffert', 'Buffering'), tone: 'info', spin: true };
    case 'paused': return { label: t('Angehalten', 'Paused'), tone: 'neutral' };
    case 'ended': return { label: t('Beendet', 'Ended'), tone: 'warn', detail: t('YouTube meldet die Übertragung als beendet.', 'YouTube reports the stream as ended.') };
    case 'error': {
      const code = yt.errorCode ?? 0;
      if (code === 100) return { label: t('Offline', 'Offline'), tone: 'critical', detail: t(`YouTube meldet Fehler 100: Video nicht gefunden oder privat${also}.`, `YouTube reports error 100: video not found or private${also}.`) };
      // 101/150 heißt laut YouTube „Einbettung untersagt“; der Player meldet 150 aber auch für nicht (mehr) vorhandene Videos
      if (code === 101 || code === 150) return { label: t('Nicht abspielbar', 'Not playable'), tone: 'critical', detail: t(`YouTube meldet Fehler ${code}${also}: Einbettung untersagt oder Video nicht (mehr) verfügbar. „Auf YouTube öffnen“ zeigt, was zutrifft.`, `YouTube reports error ${code}${also}: embedding refused or video no longer available. “Open on YouTube” shows which applies.`) };
      return { label: t(`Fehler ${code}`, `Error ${code}`), tone: 'critical', detail: t(`YouTube-Player meldet Fehler ${code}${also}.`, `YouTube player reports error ${code}${also}.`) };
    }
    default: return { label: t('Unbekannt', 'Unknown'), tone: 'neutral' };
  }
}

/* ── Leiste unter dem Bild ────────────────────────────────────────────── */
export interface YtBarProps {
  camera: CameraView;
  status: YtStatus;
  /** Player eingebunden und ansprechbar: Pause, Ton und Neuladen sind bedienbar */
  ready: boolean;
  /** Bild läuft gerade (spielt oder puffert) */
  playing: boolean;
  onPlay: () => void;
  sound: CamSound;
  onReload?: () => void;
  fs: Fullscreen;
  /** Was gerade läuft, bei YouTube */
  openUrl: string;
  /** Statt des Videos läuft die Übertragung des Kanals */
  viaChannel?: boolean;
}

export function YtBar({ camera, status, ready, playing, onPlay, sound, onReload, fs, openUrl, viaChannel }: YtBarProps) {
  const t = useT();
  const credit = cameraCredit(camera);
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const muteLabel = sound.muted ? t('Ton einschalten', 'Unmute') : t('Stumm schalten', 'Mute');
  return (
    // Klicks und Ziehen in der Leiste gehören nicht der Kachel (sie öffnete sonst das Fenster oder begänne zu ziehen)
    <div
      className="cam-yt-bar" role="group" aria-label={t(`Wiedergabe ${camera.name}`, `Playback ${camera.name}`)} data-cam="yt-bar" data-yt-state={status.tone}
      onClick={stop} onPointerDown={stop} onDoubleClick={stop}
    >
      <span className="cam-yt-name">{camera.name}</span>
      <YtState status={status} />
      <IconButton size="sm" icon={playing ? Pause : Play} label={playing ? t('Anhalten', 'Pause') : t('Abspielen', 'Play')} disabled={!ready} onClick={onPlay} data-cam="yt-play" />
      <IconButton size="sm" icon={sound.muted ? VolumeX : Volume2} label={muteLabel} active={!sound.muted} disabled={!ready} onClick={() => sound.setMuted(!sound.muted)} data-cam="yt-mute" />
      <div className="cam-yt-vol">
        <Slider hideLabel label={t('Lautstärke', 'Volume')} min={0} max={1} step={0.05} value={sound.muted ? 0 : sound.volume} onChange={sound.setVolume} format={(v) => `${Math.round(v * 100)} %`} disabled={!ready} />
      </div>
      <IconButton size="sm" icon={RefreshCw} label={t('Player neu laden', 'Reload player')} disabled={!onReload} onClick={onReload} data-cam="yt-reload" />
      <IconButton size="sm" icon={fs.active ? Minimize : FullscreenIcon} label={fs.active ? t('Vollbild verlassen', 'Leave fullscreen') : t('Vollbild', 'Fullscreen')} disabled={!fs.supported} onClick={fs.toggle} data-cam="yt-fullscreen" />
      <span className="cam-yt-gap" />
      {viaChannel && (
        <Tooltip content={t('Das Video ist nicht mehr verfügbar; gezeigt wird die laufende Übertragung des Kanals. Ob es dieselbe Ansicht ist, zeigt der Titel des Players.', 'The video is no longer available; showing the channel’s current stream. The player title shows whether it is the same view.')}>
          <span className="cam-yt-flag" tabIndex={0} data-cam="yt-channel"><Icon icon={TriangleAlert} size="sm" />{t('Kanal', 'Channel')}</span>
        </Tooltip>
      )}
      {credit && <Credit display={credit} className="cam-yt-src" />}
      <Tooltip content={t('Auf YouTube öffnen', 'Open on YouTube')}>
        <button type="button" className="ui-link cam-yt-open" aria-label={t('Auf YouTube öffnen', 'Open on YouTube')} onClick={() => void openExternal(openUrl)} data-cam="yt-open">
          <Icon icon={ExternalLink} size="sm" /><span className="cam-yt-open-t">YouTube</span>
        </button>
      </Tooltip>
    </div>
  );
}

function YtState({ status }: { status: YtStatus }) {
  const body = (
    <span className={cx('cam-yt-state', `is-${status.tone}`)} tabIndex={status.detail ? 0 : undefined} data-cam="yt-state">
      {status.spin ? <Icon icon={LoaderCircle} size="sm" className="ui-spin" /> : <i className={cx('ui-dot', status.pulse && 'is-live')} />}
      <span className="cam-yt-state-t">{status.label}</span>
    </span>
  );
  return status.detail ? <Tooltip content={status.detail}>{body}</Tooltip> : body;
}

/* ── Tonzeichen ───────────────────────────────────────────────────────── */
/**
 * yes: Ton laut Beleg (`hasAudio: true`) · no: kein Ton laut Beleg (`hasAudio: false`, auch Standbilder) · maybe: YouTube-Übertragung
 * ohne Angabe, Ton möglich, nicht geprüft · null: keine Angabe und kein Hinweis auf Ton
 */
export type AudioState = 'yes' | 'no' | 'maybe';
export function audioOf(camera: Pick<Camera, 'hasAudio' | 'embed'>): AudioState | null {
  if (camera.hasAudio === true) return 'yes';
  if (camera.hasAudio === false) return 'no';
  return camera.embed === 'youtube' ? 'maybe' : null;
}

/**
 * Tonzeichen in Beschriftungen. `text`: mit Wort („Mit Ton“, „Ton möglich“), sonst nur das Symbol. Ohne Ton (`no`) erscheint kein
 * Zeichen; das Kamerafenster nennt es in seinen Angaben.
 */
export function AudioMark({ camera, text, className }: { camera: Pick<Camera, 'hasAudio' | 'embed'>; text?: boolean; className?: string }) {
  const t = useT();
  const state = audioOf(camera);
  if (!state || state === 'no') return null;
  const label = state === 'yes' ? t('Mit Ton', 'With sound') : t('Ton möglich', 'Sound possible');
  const tip = state === 'yes'
    ? t('Die Kamera überträgt Ton (laut Quelle).', 'The camera transmits sound (per source).')
    : t('Ton möglich: YouTube-Übertragungen können Ton haben. Ob diese Kamera Ton hat, ist nicht geprüft.', 'Sound possible: YouTube streams may carry sound. Whether this camera does is not verified.');
  return (
    <Tooltip content={tip}>
      <span
        className={cx('cam-audio', `is-${state}`, text && 'has-text', className)} data-cam="audio" data-cam-audio={state}
        role={text ? undefined : 'img'} aria-label={text ? undefined : label} tabIndex={text ? 0 : undefined}
      >
        <Icon icon={Volume2} size="sm" />
        {text ? <span>{label}</span> : state === 'maybe' && <span className="cam-audio-q" aria-hidden>?</span>}
      </span>
    </Tooltip>
  );
}
