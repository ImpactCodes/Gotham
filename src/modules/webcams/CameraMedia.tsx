/**
 * Bildfläche einer Kamera: Standbild, HLS-Video, offizieller YouTube-Player (ohne eigene Bedienelemente, mit GOTHAM-Leiste
 * darunter, siehe `YoutubeControls.tsx`), eingebetteter Player oder Verweis nach außen.
 * Lädt nur, was sichtbar ist. Standbilder erneuern sich im Intervall der Quelle, Livevideo läuft nur mit Freigabe (`live`).
 * Auflagen des Anbieters (`camera.display`): `noCrop` zeigt das Bild immer ganz, `clickTo` macht das Bild zum Link auf die Kameraseite.
 */
import './webcams.css';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { create } from 'zustand';
import { Ban, CircleAlert, ExternalLink, Hourglass, ImageDown, ImageOff, LoaderCircle, Pause, Play, RefreshCw, ShieldCheck, Unplug, WifiOff } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { Button, cx, Icon, useVisible, type IconType } from '@/ui';
import { useEvent } from '@/ui/lib';
import type { FrameElement } from '@/modules/cv/logic';
import { embedConsentKey, embedHost, embedProviderName, MediaNote, useEmbedConsent, useFullscreen, useHlsPlayer, useLinger, useOnline, usePageHidden, YoutubeFrame, type YtInfo } from '@/modules/tv/media';
import type { YoutubeFrameHandle } from '@/modules/tv/media/YoutubeFrame';
import { sourceName } from './CamStatus';
import { checkCamera, reportPlayback, youtubeEmbedUrl, type CameraView } from './logic';
import { KIND } from './regions';
import { useCamSound, YtBar, ytStatus, type YtGate } from './YoutubeControls';

export type MediaPhase = 'idle' | 'loading' | 'ok' | 'stale' | 'error' | 'paused' | 'consent' | 'small' | 'limit' | 'external' | 'expired' | 'offline' | 'unknown';
export interface MediaInfo {
  phase: MediaPhase;
  /** Größe des Quellbilds in Pixeln, soweit auslesbar */
  width?: number;
  height?: number;
  /** Wann das gezeigte Bild in der App ankam */
  loadedAt?: number;
  /** Erklärung zum Zustand */
  detail?: string;
  /** Titel laut eingebettetem Player */
  title?: string;
}

export interface CameraMediaProps {
  camera: CameraView;
  /** tile: Kachel im Raster (nur Standbilder und Platzhalter) · cell: Platz der Kamerawand · window: Detailfenster */
  size: 'tile' | 'cell' | 'window';
  /** Livevideo darf laufen (Budget der Wand). Die Sichtbarkeit prüft die Komponente selbst. */
  live?: boolean;
  fit?: 'contain' | 'cover';
  /** Bildadresse einer anderen Blickrichtung desselben Standorts */
  url?: string;
  /** Liegt über dem Bild in der Bildfläche (`data-cam-view`), etwa die Erkennungsrahmen */
  overlay?: ReactNode;
  /**
   * Leiste unter dem Bild, außerhalb der Bildfläche (Objekterkennung: Zustand, Grundlage, Zähler). Die Live-Erkennung erfasst nur
   * die Bildfläche; was hier steht, analysiert sie nicht mit. Bleibt auch im Vollbild sichtbar.
   */
  strip?: ReactNode;
  /** Meldet das Bildelement für Analyse und Bild-in-Bild; null bei Playern ohne Zugriff aufs Bild */
  onFrame?: (el: FrameElement | null) => void;
  onInfo?: (info: MediaInfo) => void;
  /** Container für das Vollbild */
  surfaceRef?: Ref<HTMLDivElement>;
  className?: string;
  children?: ReactNode;
}

const MIN_PLAYER = 200; // YouTube verlangt für eingebettete Player mindestens 200 × 200 Pixel

/** Zustimmung für den Player dieser Kamera: Schlüssel je Anbieter (`windy`, `blickfix`, `youtube` …) und Anzeigename */
function playerProvider(camera: Pick<CameraView, 'sourceId' | 'embed'>): { key: string; name: string } {
  const key = embedConsentKey(camera.sourceId, camera.embed);
  return { key, name: embedProviderName(key, sourceName(camera.sourceId)) };
}

/* ── Limit gleichzeitiger Livebilder ──────────────────────────────────── */
/* Alle sichtbaren Kacheln und Plätze dieses Fensters melden sich hier an; es laufen die ersten `cams.maxConcurrent`. */
const useBudget = create<{ order: string[] }>(() => ({ order: [] }));
function useLiveBudget(wanted: boolean): boolean {
  const key = useId();
  const max = useSetting('cams.maxConcurrent');
  const at = useBudget((s) => s.order.indexOf(key));
  // Vor dem Zeichnen anmelden, sonst blitzt für ein Bild der Hinweis „Limit erreicht" auf
  useLayoutEffect(() => {
    if (!wanted) return;
    useBudget.setState((s) => ({ order: [...s.order, key] }));
    return () => useBudget.setState((s) => ({ order: s.order.filter((k) => k !== key) }));
  }, [key, wanted]);
  return wanted && at >= 0 && at < max;
}
/** Laufende und wartende Livebilder dieses Fensters, für die Anzeige in der Kamerawand */
export function useLiveCount(): { running: number; waiting: number } {
  const max = useSetting('cams.maxConcurrent');
  const n = useBudget((s) => s.order.length);
  return { running: Math.min(n, max), waiting: Math.max(0, n - max) };
}

interface PartProps {
  camera: CameraView;
  size: CameraMediaProps['size'];
  /** sichtbar und Fenster nicht verdeckt */
  on: boolean;
  live: boolean;
  big: boolean;
  online: boolean;
  onFrame: (el: FrameElement | null) => void;
  report: (info: MediaInfo) => void;
  /** Die Bildfläche selbst, für das Vollbild aus der eigenen Leiste */
  surface: RefObject<HTMLDivElement | null>;
  /** Überlagerung (Erkennungsrahmen); bei YouTube liegt sie in der Bildfläche des Players, nicht über der Leiste */
  overlay?: ReactNode;
}

/** Hinweis in einer Kachel: nur das Symbol, der Name steht darunter. Sonst der volle Hinweis. */
function Note({ size, icon, label, tone, detail, actions, spin }: {
  size: PartProps['size']; icon: IconType; label: string; tone?: 'neutral' | 'warn' | 'critical' | 'info'; detail?: ReactNode; actions?: ReactNode; spin?: boolean;
}) {
  if (size === 'tile') return <div className={cx('cam-ph', tone && `is-${tone}`)} role="img" aria-label={label}><Icon icon={icon} size="lg" className={spin ? 'ui-spin' : undefined} /></div>;
  return <MediaNote icon={icon} label={label} tone={tone} detail={detail} actions={actions} spin={spin} />;
}

/**
 * Kachel eines Players ohne Vorschaubild (BlickFix, YouTube, Windy-Player, HLS): Anbieter, Art und was zum Abspielen nötig ist.
 * Lädt nichts vom Anbieter; abgespielt wird erst im Fenster oder in der Kamerawand.
 */
function PlayerTile({ camera, provider, consent = true }: { camera: CameraView; provider: string; consent?: boolean }) {
  const t = useT();
  const kind = t.bi(KIND[camera.kind === 'timelapse' ? 'timelapse' : 'live']);
  const next = consent ? t('zum Abspielen öffnen', 'open to play') : t('Start nach Zustimmung', 'starts after consent');
  return (
    <div className={cx('cam-ph is-player', !consent && 'is-consent')} role="img" aria-label={`${provider}: ${kind}, ${next}`} data-cam-ph={consent ? 'player' : 'consent'}>
      <Icon icon={consent ? Play : ShieldCheck} size="lg" />
      <span className="cam-ph-src">{provider}</span>
      <span className="cam-ph-what">{kind} – {next}</span>
    </div>
  );
}

/* ── Standbild ────────────────────────────────────────────────────────── */
const stamped = (url: string, round: number) => {
  try {
    const u = new URL(url);
    u.searchParams.set('_', `${Math.floor(Date.now() / 1000)}-${round}`);
    return u.href;
  } catch { return url; }
};

function Still({ camera, url, size, on, onFrame, report }: PartProps & { url: string }) {
  const t = useT();
  const auto = useSetting('cams.autoRefresh');
  const fallbackSec = useSetting('cams.refreshSec');
  const [seen, setSeen] = useState(false);
  const [round, setRound] = useState(0);
  const [cors, setCors] = useState(camera.analysisAllowed);
  const [good, setGood] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const loadedAt = useRef<number | undefined>(undefined);
  const expired = !!camera.urlExpiresAt && camera.urlExpiresAt < Date.now();
  const periodMs = Math.max(15, camera.refreshSec || fallbackSec) * 1000;

  useEffect(() => { if (on) setSeen(true); }, [on]);
  useEffect(() => { setRound(0); setGood(null); setFailed(null); setCors(camera.analysisAllowed); loadedAt.current = undefined; }, [url, camera.analysisAllowed]);
  // Erneuern im Intervall der Quelle, nur solange das Bild sichtbar ist
  useEffect(() => {
    if (!on || !auto || !seen || expired) return;
    const timer = setInterval(() => setRound((n) => n + 1), periodMs);
    return () => clearInterval(timer);
  }, [on, auto, seen, expired, periodMs]);

  // Signierte Adressen (urlExpiresAt) vertragen keinen Zusatz
  const wanted = useMemo(() => (round === 0 || camera.urlExpiresAt ? url : stamped(url, round)), [url, round, camera.urlExpiresAt]);
  const src = failed === wanted ? good : wanted;
  const phase: MediaPhase = !seen ? 'idle' : expired && !good ? 'expired' : failed === wanted ? (good ? 'stale' : 'error') : good === wanted ? 'ok' : good ? 'ok' : 'loading';
  useEffect(() => { if (phase !== 'ok' && phase !== 'stale') report({ phase, loadedAt: loadedAt.current }); }, [phase, report]);

  const retry = () => { setFailed(null); setRound((n) => n + 1); };
  if (expired && !good) {
    return (
      <Note
        size={size} icon={Hourglass} tone="warn" label={t('Adresse abgelaufen', 'Address expired')}
        detail={camera.sourceId === 'windy'
          ? t('Windy vergibt Bildadressen nur für zehn Minuten. Die App holt beim Öffnen und in der Kamerawand selbst eine neue.', 'Windy issues image addresses for ten minutes only. The app fetches a new one when the camera is opened and in the camera wall.')
          : t('Die Bildadresse des Anbieters gilt nur wenige Minuten. Sie wird mit dem nächsten Abruf der Kameraliste erneuert.', "The provider's image address is valid for a few minutes only. It is renewed with the next camera list request.")}
      />
    );
  }
  return (
    <>
      {seen && src && (
        <img
          key={cors ? 'cors' : 'plain'} ref={onFrame} src={src} alt={camera.name} draggable={false} decoding="async" referrerPolicy="no-referrer"
          crossOrigin={cors ? 'anonymous' : undefined} data-cam-img={camera.id}
          onLoad={(e) => {
            const img = e.currentTarget;
            if (src === wanted) { setGood(wanted); setFailed(null); loadedAt.current = Date.now(); }
            report({ phase: src === wanted ? 'ok' : 'stale', width: img.naturalWidth, height: img.naturalHeight, loadedAt: loadedAt.current });
          }}
          onError={() => {
            // Liefert der Anbieter keine CORS-Freigabe, zeigt die App das Bild trotzdem; analysieren lässt es sich dann nicht.
            if (cors) setCors(false); else setFailed(wanted);
          }}
        />
      )}
      {phase === 'loading' && <Note size={size} icon={LoaderCircle} spin label={t('Bild wird geladen', 'Loading image')} />}
      {phase === 'error' && (
        <Note
          size={size} icon={ImageOff} tone="warn" label={t('Bild nicht geladen', 'Image not loaded')}
          detail={t('Der Anbieter liefert gerade kein Bild oder ist nicht erreichbar.', 'The provider is not serving an image or cannot be reached.')}
          actions={<Button size="sm" icon={RefreshCw} onClick={retry}>{t('Erneut laden', 'Reload')}</Button>}
        />
      )}
      {phase === 'stale' && size !== 'tile' && <MediaNote place="corner" icon={CircleAlert} tone="warn" label={t('Aktualisierung fehlgeschlagen, älteres Bild', 'Refresh failed, older image')} />}
    </>
  );
}

/* ── HLS-Video ────────────────────────────────────────────────────────── */
function HlsCam({ camera, size, on, live, online, onFrame, report }: PartProps) {
  const t = useT();
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const active = on && live && online && size !== 'tile';
  const hls = useHlsPlayer(video, camera.url ?? null, { active, muted: true, volume: 0, quality: size === 'window' ? 'auto' : 480 });
  const status = hls.state?.status;
  const playing = status === 'playing';
  const setEl = useEvent((el: HTMLVideoElement | null) => { setVideo(el); onFrame(el); });

  // Der Player ist der beste Beleg: Läuft das Bild, gilt die Kamera als erreichbar, auch wenn eine Prüfung über den Kern scheitert.
  const checked = camera.check?.state;
  useEffect(() => { if (playing && checked !== 'ok') reportPlayback(camera.id, 'playing'); }, [playing, checked, camera.id]);
  useEffect(() => {
    if (!video) return;
    const tell = () => report({ phase: playing ? 'ok' : status === 'reconnecting' || status === 'error' ? 'error' : active ? 'loading' : 'paused', width: video.videoWidth || undefined, height: video.videoHeight || undefined, loadedAt: playing ? Date.now() : undefined, detail: hls.state?.error?.detail });
    tell();
    video.addEventListener('resize', tell);
    return () => video.removeEventListener('resize', tell);
  }, [video, playing, status, active, report, hls.state?.error?.detail]);

  if (size === 'tile') return <PlayerTile camera={camera} provider={camera.operator || sourceName(camera.sourceId)} />;
  const refused = hls.state?.error?.kind === 'refused';
  return (
    <>
      <video ref={setEl} playsInline muted crossOrigin={camera.analysisAllowed ? 'anonymous' : undefined} aria-label={camera.name} data-cam-video={camera.id} />
      {!online ? <MediaNote icon={WifiOff} tone="warn" label={t('Offline', 'Offline')} detail={t('Keine Netzverbindung.', 'No network connection.')} />
        : !live ? <LimitNote />
        : status === 'reconnecting' ? (
          <MediaNote
            icon={refused ? Ban : Unplug} tone={refused ? 'critical' : 'warn'} label={refused ? t('Abgelehnt', 'Refused') : t('Getrennt', 'Disconnected')}
            detail={<>{refused ? t('Der Server lehnt die Wiedergabe ab', 'The server refuses playback') : t('Keine Verbindung zum Stream', 'No connection to the stream')} <span className="ui-mono cam-raw">{hls.state?.error?.detail}</span>. {t(`Versuch ${hls.state?.attempt ?? 1}, die App verbindet sich selbst neu.`, `Attempt ${hls.state?.attempt ?? 1}, the app reconnects by itself.`)}</>}
            actions={<Button size="sm" icon={RefreshCw} onClick={hls.retry}>{t('Jetzt verbinden', 'Connect now')}</Button>}
          />
        )
        : status === 'error' ? <MediaNote icon={CircleAlert} tone="critical" label={t('Nicht abspielbar', 'Not playable')} detail={t('Dieses Videoformat lässt sich hier nicht abspielen.', 'This video format cannot be played here.')} />
        : status === 'paused' && active ? <MediaNote icon={Pause} label={t('Angehalten', 'Paused')} actions={<Button size="sm" icon={Play} onClick={hls.retry}>{t('Abspielen', 'Play')}</Button>} />
        : !playing && active ? <MediaNote place="corner" icon={LoaderCircle} spin tone="info" label={status === 'buffering' ? t('Puffert', 'Buffering') : t('Verbinde …', 'Connecting …')} />
        : null}
    </>
  );
}

function LimitNote() {
  const t = useT();
  const max = useSetting('cams.maxConcurrent');
  return <MediaNote icon={Pause} label={t('Angehalten: Limit erreicht', 'Paused: limit reached')} detail={t(`Es ${max === 1 ? 'läuft höchstens 1 Livebild' : `laufen höchstens ${max} Livebilder`} gleichzeitig. Das Limit steht im Menü der Kamerawand.`, `At most ${max} live ${max === 1 ? 'picture runs' : 'pictures run'} at once. The limit is in the camera wall menu.`)} />;
}

/* ── Eingebettete Player ──────────────────────────────────────────────── */
/**
 * Zustimmung zu genau diesem Anbieter (`privacy.embedConsent[key]`): nennt Anbieter und Host des Players und was beim Laden
 * geschieht. Die Zustimmung gilt für alle Kameras dieses Anbieters, nicht für andere.
 */
function ConsentNote({ size, provider, host, onGrant, onOpen }: { size: PartProps['size']; provider: string; host: string; onGrant: () => void; onOpen: () => void }) {
  const t = useT();
  const from = host ? `${provider} (${host})` : provider;
  return (
    <Note
      size={size} icon={ShieldCheck} tone="info" label={t(`Zustimmung für ${provider} nötig`, `Consent for ${provider} required`)}
      detail={t(
        `Das Bild kommt aus dem eingebetteten Player von ${from}. Beim Abspielen verbindet sich die App direkt mit dem Anbieter: IP-Adresse und Browserdaten gehen an ihn, und sein Player kann Cookies setzen und die Nutzung auswerten. Die Zustimmung gilt für alle Kameras von ${provider} und lässt sich unter Einstellungen › Privatsphäre widerrufen.`,
        `The picture comes from the embedded player of ${from}. During playback the app connects directly to the provider: your IP address and browser data go to it, and its player may set cookies and analyse usage. The consent applies to all ${provider} cameras and can be withdrawn under Settings › Privacy.`,
      )}
      actions={<><Button size="sm" variant="primary" icon={Play} onClick={onGrant}>{t(`${provider} zustimmen und abspielen`, `Agree to ${provider} and play`)}</Button><Button size="sm" icon={ExternalLink} onClick={onOpen}>{t('Beim Betreiber öffnen', 'Open at operator')}</Button></>}
    />
  );
}

/**
 * YouTube-Kamera im GOTHAM-Rahmen: oben die Bildfläche (`cam-yt-stage`) mit dem Player ohne eigene Bedienelemente, darunter die
 * eigene Leiste (`YtBar`). Der Player nimmt keine Eingaben an (`inert`, `pointer-events: none`); nichts liegt über dem Video.
 */
function YoutubeCam({ camera, size, on, live, big, online, report, surface, overlay, strip }: PartProps & { strip?: ReactNode }) {
  const t = useT();
  const provider = playerProvider(camera);
  const [consent, setConsent] = useEmbedConsent(provider.key);
  const [yt, setYt] = useState<YtInfo>({ phase: 'loading' });
  const [held, setHeld] = useState(false); // vom Nutzer angehalten
  const [round, setRound] = useState(0); // „Neu laden“ baut den Player neu auf
  const player = useRef<YoutubeFrameHandle>(null);
  const sound = useCamSound();
  const fs = useFullscreen(surface);
  // Rückfall: Ist das Video weg (YouTube-Fehler 100 oder Prüfung „offline“), zeigt der Player die laufende Übertragung des Kanals.
  // `embed/live_stream?channel=…` überlebt einen Neustart der Übertragung; ob es dieselbe Ansicht ist, sagt der Titel des Players.
  const channelId = camera.youtubeChannel;
  const [viaChannel, setViaChannel] = useState(() => !!channelId && camera.check?.state === 'offline');
  useEffect(() => { if (channelId && camera.check?.state === 'offline') setViaChannel(true); }, [channelId, camera.check?.state]);
  const can = size !== 'tile' && !!camera.youtubeId && consent && big && live && online;
  const mounted = useLinger(can && on, 1500);
  const phase: MediaPhase = !camera.youtubeId ? 'error' : !consent ? 'consent' : !online ? 'offline' : size === 'tile' || !big ? 'small' : !live ? 'limit'
    : yt.phase === 'playing' || yt.phase === 'buffering' ? 'ok' : yt.phase === 'error' ? 'error' : yt.phase === 'silent' ? 'unknown' : yt.phase === 'loading' ? 'loading' : 'paused';
  const code = yt.errorCode;

  // Der Player ist der beste Beleg für den Zustand; eine spätere Prüfung über den Kern soll ihn nicht überschreiben.
  const checked = camera.check?.state;
  useEffect(() => {
    if (yt.phase === 'playing') { if (checked !== 'ok') reportPlayback(camera.id, 'playing'); }
    else if (yt.phase === 'error' && code === 100 && channelId && !viaChannel) { setViaChannel(true); setYt({ phase: 'loading' }); }
    else if (yt.phase === 'error' && code === 100) { if (checked !== 'offline') reportPlayback(camera.id, 'gone'); }
    else if (yt.phase === 'error' && (code === 101 || code === 150)) { if (checked !== 'external') reportPlayback(camera.id, 'embed-denied'); }
  }, [yt.phase, code, camera.id, checked, channelId, viaChannel]);
  useEffect(() => {
    report({
      phase, title: yt.title, loadedAt: yt.phase === 'playing' ? Date.now() : undefined,
      detail: yt.phase === 'error' ? t(`YouTube-Player meldet Fehler ${code ?? 0}${viaChannel ? ' (auch für die Kanalübertragung)' : ''}`, `YouTube player reports error ${code ?? 0}${viaChannel ? ' (also for the channel stream)' : ''}`)
        : yt.phase === 'silent' ? t('Der YouTube-Player meldet sich nicht; maßgeblich ist das Bild im Rahmen.', 'The YouTube player does not respond; the picture in the frame is authoritative.')
        : viaChannel ? t('Video nicht mehr verfügbar; gezeigt wird die laufende Übertragung des Kanals. Ob es dieselbe Ansicht ist, zeigt der Titel des Players.', 'Video no longer available; showing the channel’s current stream. The player title shows whether it is the same view.')
        : undefined,
    });
  }, [phase, yt.title, yt.phase, code, report, t.locale, viaChannel]);
  useEffect(() => { if (!mounted) setYt({ phase: 'loading' }); }, [mounted]);

  const openPage = () => void openExternal(camera.pageUrl);
  if (!camera.youtubeId) return <Note size={size} icon={CircleAlert} tone="warn" label={t('Video-Kennung fehlt', 'Video ID missing')} />;
  if (size === 'tile') return <PlayerTile camera={camera} provider="YouTube" consent={consent} />;

  const channel = viaChannel && channelId ? channelId : undefined;
  const gate: YtGate | null = !consent ? 'consent' : !online ? 'offline' : !big ? 'small' : !live ? 'limit' : !mounted ? 'idle' : null;
  const answering = !gate && (yt.phase === 'ready' || yt.phase === 'playing' || yt.phase === 'paused' || yt.phase === 'buffering' || yt.phase === 'ended');
  const playing = !gate && (yt.phase === 'playing' || yt.phase === 'buffering');
  const play = () => {
    if (playing) setHeld(true); // Props senden pauseVideo
    else if (held) setHeld(false); // Props senden playVideo
    else player.current?.command('playVideo'); // Player hielt selbst an oder startete nicht
  };
  const reload = () => { setYt({ phase: 'loading' }); setRound((n) => n + 1); };
  const openUrl = channel ? `https://www.youtube.com/channel/${encodeURIComponent(channel)}/live` : `https://www.youtube.com/watch?v=${encodeURIComponent(camera.youtubeId)}`;

  return (
    <>
      {/* data-cam-view: reine Bildfläche ohne Leiste, etwa für die Erfassung der Fensterpixel durch die Objekterkennung */}
      <div className="cam-stage cam-yt-stage" data-cam-yt={gate ?? yt.phase} data-cam-view={camera.id}>
        {gate === 'consent' ? <ConsentNote size={size} provider={provider.name} host={embedHost(youtubeEmbedUrl({ videoId: camera.youtubeId }))} onGrant={() => setConsent(true)} onOpen={openPage} />
          : gate === 'offline' ? <MediaNote icon={WifiOff} tone="warn" label={t('Offline', 'Offline')} detail={t('Keine Netzverbindung.', 'No network connection.')} />
          : gate === 'small' ? <MediaNote icon={Play} label={t('Fläche zu klein', 'Area too small')} detail={t('Der YouTube-Player braucht mindestens 200 × 200 Pixel.', 'The YouTube player needs at least 200 × 200 pixels.')} />
          : gate === 'limit' ? <LimitNote />
          : mounted && (
            // Der Player selbst ist nicht bedienbar: keine Einblendungen beim Überfahren, kein Fokus im fremden Rahmen
            <div className="cam-yt-video" inert>
              <YoutubeFrame
                ref={player} key={`${channel ? 'channel' : 'video'}-${round}`}
                src={channel ? youtubeEmbedUrl({ channelId: channel }, { muted: true, chromeless: true }) : youtubeEmbedUrl({ videoId: camera.youtubeId }, { muted: true, chromeless: true })}
                title={channel ? t(`${camera.name}: laufende Übertragung des Kanals im YouTube-Player`, `${camera.name}: channel's current stream in the YouTube player`) : t(`${camera.name} im YouTube-Player`, `${camera.name} in the YouTube player`)}
                muted={sound.muted} volume={sound.volume} paused={held || !on} onInfo={setYt}
              />
            </div>
          )}
        {overlay}
      </div>
      <YtBar
        camera={camera} status={ytStatus(t, gate, yt, camera.kind === 'live', !!channel)} ready={answering} playing={playing} onPlay={play}
        sound={sound} onReload={gate ? undefined : reload} fs={fs} openUrl={openUrl} viaChannel={!!channel && !gate && yt.phase !== 'loading' && yt.phase !== 'silent'}
      />
      {strip}
    </>
  );
}

function FrameCam({ camera, size, on, live, big, online, report }: PartProps) {
  const t = useT();
  const provider = playerProvider(camera);
  const [consent, setConsent] = useEmbedConsent(provider.key);
  const expired = !!camera.urlExpiresAt && camera.urlExpiresAt < Date.now();
  const can = size !== 'tile' && !!camera.url && consent && big && live && online && !expired;
  const mounted = useLinger(can && on, 1500);
  const phase: MediaPhase = !camera.url ? 'error' : expired ? 'expired' : !consent ? 'consent' : !online ? 'offline' : size === 'tile' || !big ? 'small' : !live ? 'limit' : 'unknown';
  useEffect(() => { report({ phase, detail: phase === 'unknown' ? t('Den Zustand zeigt der eingebettete Player selbst.', 'The embedded player shows its own state.') : undefined }); }, [phase, report, t.locale]);

  if (size === 'tile') return <PlayerTile camera={camera} provider={provider.name} consent={consent} />;
  if (!camera.url) return <MediaNote icon={CircleAlert} tone="warn" label={t('Adresse fehlt', 'Address missing')} />;
  if (expired) return <MediaNote icon={Hourglass} tone="warn" label={t('Adresse abgelaufen', 'Address expired')} detail={t('Die Adresse des Players gilt nur wenige Minuten und wird mit dem nächsten Abruf der Kameraliste erneuert.', 'The player address is valid for a few minutes only and is renewed with the next camera list request.')} />;
  if (!consent) return <ConsentNote size={size} provider={provider.name} host={embedHost(camera.url)} onGrant={() => setConsent(true)} onOpen={() => void openExternal(camera.pageUrl)} />;
  if (!online) return <MediaNote icon={WifiOff} tone="warn" label={t('Offline', 'Offline')} />;
  if (!big) return <MediaNote icon={Play} label={t('Fläche zu klein', 'Area too small')} />;
  if (!live) return <LimitNote />;
  if (!mounted) return null;
  return <iframe className="md-frame" src={camera.url} title={camera.name} referrerPolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-popups" allow="autoplay; fullscreen" />;
}

/* ── Rahmen ───────────────────────────────────────────────────────────── */
export function CameraMedia({ camera, size, live = true, fit = 'contain', url, overlay, strip, onFrame, onInfo, surfaceRef, className, children }: CameraMediaProps) {
  const t = useT();
  const [box, visible] = useVisible<HTMLDivElement>();
  const pageHidden = usePageHidden();
  const online = useOnline();
  const [big, setBig] = useState(true);
  const [phase, setPhase] = useState<MediaPhase>('idle');
  const report = useEvent((info: MediaInfo) => { setPhase(info.phase); onInfo?.(info); });
  const frame = useEvent((el: FrameElement | null) => onFrame?.(el));
  const on = visible && !pageHidden;
  const display = camera.display;
  const external = camera.kind === 'external' || camera.embed === 'none';
  // YouTube im Rahmen: Bildfläche und eigene Leiste untereinander (`YoutubeCam`)
  const yt = !external && camera.embed === 'youtube' && size !== 'tile' && !!camera.youtubeId;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // Es zählt die Bildfläche ohne die Leisten darunter (YouTube, Objekterkennung)
    const area = el.querySelector<HTMLElement>(':scope > .cam-stage') ?? el;
    const read = () => setBig(area.clientWidth >= MIN_PLAYER && area.clientHeight >= MIN_PLAYER);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(area);
    return () => ro.disconnect();
  }, [box, yt]);

  const setRef = useEvent((el: HTMLDivElement | null) => {
    box.current = el;
    if (typeof surfaceRef === 'function') surfaceRef(el);
    else if (surfaceRef) surfaceRef.current = el;
  });

  // Das Detailfenster hat der Nutzer ausdrücklich geöffnet; es läuft außerhalb des Limits.
  const player = size !== 'tile' && (camera.embed === 'hls' || camera.embed === 'youtube' || camera.embed === 'iframe');
  // Zustimmung je Anbieter: YouTube, Windy, BlickFix … entscheiden getrennt
  const [consentOk] = useEmbedConsent(playerProvider(camera).key);
  // Nur was wirklich abspielen könnte, zählt gegen das Limit: nicht ohne Zustimmung und nicht in zu kleinen Flächen
  const playable = camera.embed === 'hls' || (big && consentOk && (camera.embed === 'youtube' ? !!camera.youtubeId : !!camera.url));
  const granted = useLiveBudget(player && playable && size === 'cell' && live && on && online);
  const part: PartProps = { camera, size, on, live: live && (size !== 'cell' || !player || !playable || granted || !on), big, online, onFrame: frame, report, surface: box, overlay: yt ? overlay : undefined };
  const hasStrip = strip != null && strip !== false;
  const stillUrl = url ?? (camera.embed === 'image' ? camera.url : undefined);
  // Kameras ohne abspielbares Bild melden keinen Rahmen und ihren festen Zustand
  useEffect(() => {
    if (external) { frame(null); report({ phase: 'external' }); }
    else if (camera.embed === 'youtube' || camera.embed === 'iframe') frame(null);
  }, [external, camera.embed, frame, report]);

  // Windy: Der Länderkatalog kennt nur den Ort; Bild und Player (zehn Minuten gültig) holt die Prüfung. Das Fenster prüft beim Öffnen
  // selbst, die Kamerawand hier – höchstens einmal je Minute und Kamera, nur sichtbar. Kacheln laden nichts nach (Abrufe je Kamera).
  const windy = camera.sourceId === 'windy';
  const [, setTick] = useState(0);
  const expired = !!camera.urlExpiresAt && camera.urlExpiresAt < Date.now();
  const lastFetch = useRef(0);
  useEffect(() => {
    if (!windy || size === 'tile' || !on || !online || (camera.url && !expired)) return;
    if (Date.now() - lastFetch.current < 60_000) return;
    lastFetch.current = Date.now();
    void checkCamera(camera.id, { fresh: !!camera.url });
  }, [windy, size, on, online, camera.url, expired, camera.id]);
  // Zum Ablauf der Adresse einmal neu zeichnen, damit Hinweis oder Nachladen greifen
  useEffect(() => {
    if (!windy || !camera.urlExpiresAt || expired) return;
    const timer = setTimeout(() => setTick((n) => n + 1), Math.min(camera.urlExpiresAt - Date.now() + 500, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [windy, camera.urlExpiresAt, expired]);

  // Auflage des Anbieters: Das Bild selbst öffnet die Kameraseite. Gilt nur, solange wirklich ein Bild zu sehen ist.
  const imageShown = !external && camera.embed === 'image' && !!stillUrl && (phase === 'ok' || phase === 'stale');
  const linkTo = imageShown ? display?.clickTo : undefined;
  const host = linkTo ? hostOf(linkTo) : '';

  const content = external ? (
    <Note
      size={size} icon={ExternalLink} label={t('Nur beim Betreiber', 'Operator only')}
      detail={camera.check?.reason ? t.bi(camera.check.reason) : t('Diese Kamera lässt sich nicht einbetten. Das Bild gibt es nur auf der Seite des Betreibers.', "This camera cannot be embedded. The picture is only available on the operator's site.")}
      actions={<Button size="sm" variant="primary" icon={ExternalLink} onClick={() => void openExternal(camera.pageUrl)}>{t('Beim Betreiber öffnen', 'Open at operator')}</Button>}
    />
  ) : camera.embed === 'image' && stillUrl ? <Still {...part} url={stillUrl} />
    : camera.embed === 'hls' ? <HlsCam {...part} />
    : camera.embed === 'youtube' ? <YoutubeCam {...part} />
    : camera.embed === 'iframe' ? <FrameCam {...part} />
    : windy && camera.embed === 'image' && !camera.check ? (
      <Note
        size={size} icon={size === 'tile' ? ImageDown : LoaderCircle} spin={size !== 'tile'} tone={size === 'tile' ? 'neutral' : 'info'}
        label={size === 'tile' ? t('Bild beim Öffnen: Windy vergibt Bildadressen erst je Kamera', 'Image on opening: Windy issues image addresses per camera') : t('Bild wird bei Windy abgefragt', 'Requesting image from Windy')}
      />
    )
    : windy && camera.embed === 'image' ? (
      <Note
        size={size} icon={ImageOff} tone="warn" label={t('Kein Bild von Windy', 'No image from Windy')}
        detail={camera.check?.reason ? t.bi(camera.check.reason) : undefined}
        actions={<Button size="sm" icon={ExternalLink} onClick={() => void openExternal(camera.pageUrl)}>{t('Bei Windy öffnen', 'Open at Windy')}</Button>}
      />
    )
    : <Note size={size} icon={CircleAlert} tone="warn" label={t('Keine Bildadresse', 'No image address')} />;

  // Aufbau: Bildfläche (`data-cam-view`: Bild, Player, Hinweise, Rahmen der Erkennung), darunter Leisten (YouTube, Objekterkennung).
  // Nur die Bildfläche erfasst die Live-Erkennung; was darunter steht, analysiert sie nicht mit.
  return (
    <div
      ref={setRef} className={cx('md-surface cam-media', linkTo && 'is-linked', yt && 'is-yt', hasStrip && 'has-strip', className)}
      data-cam-media={camera.id} data-cam-fit={display?.noCrop ? 'contain' : fit}
    >
      {yt ? <YoutubeCam {...part} strip={strip} /> : (
        <>
          <div className={cx('md-surface cam-stage', fit === 'cover' && !display?.noCrop && 'is-cover')} data-cam-view={camera.id}>
            {content}
            {linkTo && (
              <div
                role="link" tabIndex={-1} className="cam-media-link" data-cam="image-link" data-href={linkTo}
                aria-label={t(`Kameraseite bei ${host} öffnen`, `Open camera page at ${host}`)} title={t(`Kameraseite bei ${host} öffnen`, `Open camera page at ${host}`)}
                onClick={(e) => { e.stopPropagation(); void openExternal(linkTo); }}
              />
            )}
            {overlay}
          </div>
          {strip}
        </>
      )}
      {children}
    </div>
  );
}

const hostOf = (url: string) => { try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; } };
