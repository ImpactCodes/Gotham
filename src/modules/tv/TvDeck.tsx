/** Live-TV: Senderreiter, Bildfläche mit ehrlichem Zustand, Bedienung. Dient als Panel `live-tv` und als Ansicht `tv`. */
import './tv.css';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Ban, CircleAlert, ExternalLink, Eye, EyeOff, Fullscreen, Gauge, LoaderCircle, Minimize, MonitorPlay, MonitorUp, Pause, PictureInPicture2, Play,
  RefreshCw, ShieldCheck, SkipBack, SkipForward, Star, Tv, Unplug, Volume2, VolumeX, WifiOff,
} from 'lucide-react';
import { openExternal } from '@/core/actions';
import { useT } from '@/core/i18n';
import { setSetting, useSetting } from '@/core/settings';
import { openMenu, toast, useUi, type MenuItem } from '@/core/store';
import { dockArea, detachArea, useDetached } from '@/shell/layout';
import { HeaderSlot, usePanelFrame } from '@/shell/slots';
import { Badge, Button, cx, Divider, EmptyState, Icon, IconButton, MenuButton, Section, Slider, Spacer, Split, StatusDot, Tooltip, useVisible, type IconType, type Tone } from '@/ui';
import { channelById, channelEmbedUrl, CHANNELS, parseQuality, type PlayerErrorKind, type TvChannel } from './logic';
import {
  ChipStrip, MediaNote, useEmbedConsent, useFullscreen, useHlsPlayer, useIdle, useLinger, useOnline, usePageHidden, usePip, useSecondsUntil, YoutubeFrame, type YtInfo,
} from './media';
import { selectChannel, setChannelHidden, shortName, stepChannel, toggleFavorite, toggleMute, togglePause, useChannels, useTvSession } from './state';

const PANEL_TARGET = 'panel:live-tv';

const youtubePage = (c: TvChannel): string | null => {
  if (!('youtube' in c) || !c.youtube) return null;
  return c.youtube.videoId ? `https://www.youtube.com/watch?v=${c.youtube.videoId}` : `https://www.youtube.com/channel/${c.youtube.channelId}/live`;
};

interface Action { id: string; label: string; icon?: IconType; primary?: boolean; run: () => void }
interface Status {
  key: string;
  /** Kurz, für Kopfzeile und Bildfläche */
  label: string;
  tone: Tone;
  icon: IconType;
  detail?: ReactNode;
  /** Stand der Wiederverbindung; bleibt auch sichtbar, wenn die Begründung gekürzt wird */
  progress?: string;
  /** Bild läuft tatsächlich */
  live: boolean;
  /** Übergangszustand: kleines Etikett statt deckendem Hinweis */
  transient?: boolean;
  /** Hinweis deckt die Bildfläche */
  cover: boolean;
  actions: Action[];
}

export function TvDeck({ variant }: { variant: 'panel' | 'view' }) {
  const t = useT();
  const { channels, current, favorites, hidden } = useChannels();
  const muted = useTvSession((s) => s.muted);
  const paused = useTvSession((s) => s.paused);
  const viaYoutube = useTvSession((s) => !!s.viaYoutube[current.id]);
  const volume = useSetting('tv.volume');
  const quality = parseQuality(useSetting('tv.quality'));
  const [consent, setConsent] = useEmbedConsent();
  const online = useOnline();
  const pageHidden = usePageHidden();
  const [root, visible] = useVisible<HTMLDivElement>();
  const stage = useRef<HTMLDivElement>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const fs = useFullscreen(stage);
  const idle = useIdle(stage, fs.active);
  const pip = usePip(video);
  const away = useDetached((s) => variant === 'view' && s.targets.includes(PANEL_TARGET));

  const embedUrl = channelEmbedUrl(current, { muted: true });
  const mode: 'hls' | 'youtube' | 'external' = current.playback === 'external' ? 'external'
    : current.playback === 'hls' && !(viaYoutube && embedUrl) ? 'hls' : 'youtube';
  // Unsichtbar heißt: ausgeblendet, neben einem maximierten Bereich oder Fenster verdeckt. Bild-in-Bild und hörbarer Ton laufen im verdeckten Fenster weiter.
  const inView = !away && ((visible && !(pageHidden && muted)) || pip.active);
  const active = inView && !paused && online;
  const hls = useHlsPlayer(video, mode === 'hls' && current.playback === 'hls' ? current.hlsUrl : null, { active, muted, volume, quality });
  const frameOn = useLinger(mode === 'youtube' && consent && inView && online, 1500);
  const [yt, setYt] = useState<YtInfo>({ phase: 'loading' });
  useEffect(() => { setYt({ phase: 'loading' }); }, [current.id, frameOn]);

  // Der Browser erlaubt Ton erst nach einer Nutzeraktion; schaltet der Player selbst stumm, zeigt die Oberfläche das.
  const playerMuted = hls.state?.muted;
  useEffect(() => {
    if (playerMuted !== undefined && playerMuted !== useTvSession.getState().muted) useTvSession.setState({ muted: playerMuted });
  }, [playerMuted]);

  const retryIn = useSecondsUntil(hls.state?.status === 'reconnecting' ? hls.state.retryAt : null);
  const openPage = () => void openExternal(current.pageUrl);
  const pageAction: Action = { id: 'page', label: t('Beim Sender öffnen', 'Open at broadcaster'), icon: ExternalLink, run: openPage };
  const altAction: Action | null = current.playback === 'hls' && embedUrl
    ? viaYoutube
      ? { id: 'alt', label: t('Zum Stream des Senders', "Back to broadcaster's stream"), icon: Tv, run: () => useTvSession.setState((s) => ({ viaYoutube: { ...s.viaYoutube, [current.id]: false } })) }
      : { id: 'alt', label: t('Über YouTube ansehen', 'Watch via YouTube'), icon: MonitorPlay, run: () => useTvSession.setState((s) => ({ viaYoutube: { ...s.viaYoutube, [current.id]: true } })) }
    : null;

  const status = ((): Status => {
    const errorText: Record<PlayerErrorKind, string> = {
      network: t('Netzwerkfehler', 'Network error'), refused: t('Der Server lehnt die Wiedergabe ab', 'The server refuses playback'),
      media: t('Fehler im Videostrom', 'Error in the video stream'), stalled: t('Es kommen keine Daten mehr an', 'No more data received'),
      unsupported: t('Dieses Format lässt sich hier nicht abspielen', 'This format cannot be played here'),
    };
    const base = { live: false, cover: true, actions: [] as Action[] };
    if (mode === 'external') {
      return { ...base, key: 'external', label: t('Nur beim Sender', 'Broadcaster only'), tone: 'neutral', icon: ExternalLink, detail: current.note ? t.bi(current.note) : undefined, actions: [{ ...pageAction, primary: true }] };
    }
    if (!online) {
      return { ...base, key: 'offline', label: t('Offline', 'Offline'), tone: 'warn', icon: WifiOff, detail: t('Keine Netzverbindung. Die Wiedergabe beginnt wieder, sobald das Netz zurück ist.', 'No network connection. Playback resumes when the network is back.') };
    }
    if (mode === 'youtube' && !consent) {
      return {
        ...base, key: 'consent', label: t('Zustimmung nötig', 'Consent required'), tone: 'info', icon: ShieldCheck,
        detail: t('Läuft im offiziellen YouTube-Player. Beim Abspielen verbindet sich die App direkt mit YouTube (Google); dabei wird Ihre IP-Adresse übertragen.', 'Runs in the official YouTube player. During playback the app connects directly to YouTube (Google); your IP address is transmitted.'),
        actions: [{ id: 'consent', label: t('Zustimmen und abspielen', 'Agree and play'), icon: Play, primary: true, run: () => setConsent(true) }, pageAction],
      };
    }
    if (paused) {
      return { ...base, key: 'paused', label: t('Angehalten', 'Paused'), tone: 'neutral', icon: Pause, cover: mode === 'hls', actions: [{ id: 'resume', label: t('Fortsetzen', 'Resume'), icon: Play, primary: true, run: togglePause }] };
    }
    if (!inView) return { ...base, key: 'hidden', label: t('Angehalten', 'Paused'), tone: 'neutral', icon: Pause, detail: t('Nicht sichtbar, deshalb angehalten.', 'Not visible, therefore paused.') };

    if (mode === 'youtube') {
      const page = youtubePage(current);
      const ytAction: Action[] = page ? [{ id: 'yt', label: t('Auf YouTube öffnen', 'Open on YouTube'), icon: ExternalLink, run: () => void openExternal(page) }] : [];
      const tail = [...ytAction, ...(altAction ? [altAction] : []), pageAction];
      switch (yt.phase) {
        case 'playing': return { ...base, key: 'playing', label: t('Live', 'Live'), tone: 'live', icon: Play, live: true, cover: false };
        case 'buffering': return { ...base, key: 'buffering', label: t('Puffert', 'Buffering'), tone: 'info', icon: LoaderCircle, cover: false };
        case 'paused': return { ...base, key: 'yt-paused', label: t('Angehalten', 'Paused'), tone: 'neutral', icon: Pause, cover: false };
        case 'ended': return { ...base, key: 'ended', label: t('Beendet', 'Ended'), tone: 'warn', icon: CircleAlert, cover: false, detail: t('Die Übertragung ist laut Player beendet.', 'The player reports that the stream has ended.'), actions: tail };
        case 'ready': return { ...base, key: 'ready', label: t('Bereit', 'Ready'), tone: 'neutral', icon: MonitorPlay, cover: false, detail: t('Der Player ist geladen. Startet er nicht von selbst, bitte im Bild auf Wiedergabe klicken.', 'The player has loaded. If it does not start by itself, click play in the picture.') };
        case 'silent': return {
          ...base, key: 'silent', label: t('Keine Rückmeldung', 'No response'), tone: 'warn', icon: CircleAlert, cover: false, transient: true,
          detail: t('Der YouTube-Player meldet sich nicht. YouTube ist nicht erreichbar oder die Rückmeldung wird blockiert; maßgeblich ist das Bild im Rahmen.', 'The YouTube player does not respond. YouTube is unreachable or its feedback is blocked; the picture in the frame is authoritative.'),
          actions: tail,
        };
        case 'error': {
          const code = yt.errorCode ?? 0;
          const why = code === 100 ? t('YouTube findet die Übertragung nicht (Fehler 100).', 'YouTube cannot find the stream (error 100).')
            : code === 101 || code === 150 ? t(`Der Sender erlaubt keine Einbettung dieser Übertragung (Fehler ${code}).`, `The broadcaster does not allow embedding this stream (error ${code}).`)
            : code === 153 ? t('YouTube verlangt eine Herkunftsangabe, die fehlt (Fehler 153).', 'YouTube requires a referrer that is missing (error 153).')
            : t(`Der YouTube-Player meldet Fehler ${code}.`, `The YouTube player reports error ${code}.`);
          return { ...base, key: 'yt-error', label: code === 101 || code === 150 ? t('Einbettung untersagt', 'Embedding denied') : t('Nicht abspielbar', 'Not playable'), tone: 'critical', icon: Ban, detail: why, actions: tail };
        }
        default: return { ...base, key: 'loading', label: t('Lädt Player', 'Loading player'), tone: 'info', icon: LoaderCircle, cover: false, transient: true };
      }
    }

    const s = hls.state;
    const res = s?.currentHeight ? ` · ${s.currentHeight}p` : '';
    switch (s?.status) {
      case 'playing': return { ...base, key: 'playing', label: `${t('Live', 'Live')}${res}`, tone: 'live', icon: Play, live: true, cover: false };
      case 'buffering': return { ...base, key: 'buffering', label: t('Puffert', 'Buffering'), tone: 'info', icon: LoaderCircle, cover: false, transient: true };
      case 'reconnecting': {
        const refused = s.error?.kind === 'refused';
        const again: Action = { id: 'retry', label: t('Jetzt verbinden', 'Connect now'), icon: RefreshCw, primary: true, run: hls.retry };
        return {
          ...base, key: refused ? 'refused' : 'reconnecting', label: refused ? t('Abgelehnt', 'Refused') : t('Getrennt', 'Disconnected'),
          tone: refused ? 'critical' : 'warn', icon: refused ? Ban : Unplug,
          detail: (
            <>
              {s.error ? errorText[s.error.kind] : t('Verbindung unterbrochen', 'Connection interrupted')}
              {s.error?.detail && <> <span className="ui-mono tv-raw">{s.error.detail}</span></>}
              {refused && <>{'. '}{t('Möglich ist eine regionale Sperre', 'A regional restriction is possible')}</>}
              .
            </>
          ),
          progress: s.retryAt
            ? t(`Versuch ${s.attempt} · nächster in ${retryIn} s`, `Attempt ${s.attempt} · next in ${retryIn} s`)
            : t(`Versuch ${s.attempt} läuft`, `Attempt ${s.attempt} running`),
          actions: [again, ...(altAction ? [altAction] : []), pageAction],
        };
      }
      case 'error': return { ...base, key: 'error', label: t('Nicht abspielbar', 'Not playable'), tone: 'critical', icon: CircleAlert, detail: s.error ? errorText[s.error.kind] : undefined, actions: [...(altAction ? [altAction] : []), pageAction] };
      case 'paused': return { ...base, key: 'paused', label: t('Angehalten', 'Paused'), tone: 'neutral', icon: Pause, actions: [{ id: 'resume', label: t('Fortsetzen', 'Resume'), icon: Play, primary: true, run: hls.retry }] };
      default: return { ...base, key: 'loading', label: t('Verbinde', 'Connecting'), tone: 'info', icon: LoaderCircle, cover: false, transient: true };
    }
  })();

  usePanelFrame({ count: channels.length, live: status.live });

  /* ── Bedienung ── */
  const isFav = favorites.includes(current.id);
  // Wer die Lautstärke aufdreht, will Ton hören: Der Regler hebt die Stummschaltung auf, statt stumm lauter zu werden.
  const setVolume = (v: number) => {
    setSetting('tv.volume', Math.round(v * 100) / 100);
    if (v > 0 && useTvSession.getState().muted) useTvSession.setState({ muted: false });
  };
  const hide = (id: string) => {
    if (!setChannelHidden(id, true)) toast('info', t('Der letzte sichtbare Sender lässt sich nicht ausblenden.', 'The last visible channel cannot be hidden.'));
  };
  const stripMenu = (id: string, e: React.MouseEvent) => {
    const c = channelById(id);
    if (!c) return;
    const items: MenuItem[] = [
      { label: favorites.includes(id) ? t('Aus Favoriten entfernen', 'Remove from favourites') : t('Als Favorit vorn einreihen', 'Add to favourites'), icon: Star, run: () => toggleFavorite(id) },
      { label: t('Seite des Senders öffnen', "Open broadcaster's site"), icon: ExternalLink, run: () => void openExternal(c.pageUrl) },
      { separator: true },
      { label: t('Sender ausblenden', 'Hide channel'), icon: EyeOff, run: () => hide(id) },
    ];
    if (hidden.length) items.push({ label: t(`Ausgeblendete Sender einblenden (${hidden.length})`, `Show hidden channels (${hidden.length})`), icon: Eye, run: () => setSetting('tv.hiddenChannels', []) });
    openMenu(e, items);
  };
  const qualityItems = (): MenuItem[] => {
    if (mode !== 'hls') return [{ label: t('Die Qualität regelt hier der YouTube-Player (Zahnrad im Bild).', 'Quality is controlled by the YouTube player here (gear in the picture).'), disabled: true }];
    const list = hls.state?.qualities ?? [];
    const now = hls.state?.currentHeight;
    const items: MenuItem[] = [{ label: `${t('Automatisch', 'Automatic')}${quality === 'auto' && now ? ` (${now}p)` : ''}`, checked: quality === 'auto', run: () => setSetting('tv.quality', 'auto') }];
    for (const h of list) items.push({ label: `${h}p`, checked: quality === h, run: () => setSetting('tv.quality', String(h)) });
    if (quality !== 'auto' && !list.includes(quality)) items.push({ label: t(`Höchstens ${quality}p (gespeichert)`, `At most ${quality}p (saved)`), checked: true, disabled: true });
    if (!list.length) items.push({ separator: true }, { label: hls.state?.status === 'playing' ? t('Der Sender bietet nur eine Stufe.', 'The broadcaster offers one level only.') : t('Stufen erscheinen, sobald der Stream läuft.', 'Levels appear once the stream is running.'), disabled: true });
    return items;
  };
  const pipReason = mode !== 'hls' ? t('Bild-in-Bild: im YouTube-Player über dessen Kontextmenü', 'Picture-in-picture: via the context menu of the YouTube player')
    : !pip.supported ? t('Bild-in-Bild wird hier nicht unterstützt', 'Picture-in-picture is not supported here')
    : !hls.state || hls.state.status !== 'playing' ? t('Bild-in-Bild: erst wenn der Sender läuft', 'Picture-in-picture: once the channel is playing') : null;
  const canPause = mode !== 'external';

  const onStageKey = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.altKey || e.metaKey) return;
    const k = e.key.toLowerCase();
    if (k === ' ' || k === 'k') { if (canPause) togglePause(); }
    else if (k === 'm') toggleMute();
    else if (k === 'f') fs.toggle();
    else if (k === 'arrowright') stepChannel(1);
    else if (k === 'arrowleft') stepChannel(-1);
    else if (k === 'arrowup') setVolume(Math.min(1, volume + 0.05));
    else if (k === 'arrowdown') setVolume(Math.max(0, volume - 0.05));
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const muteLabel = muted ? t('Ton einschalten', 'Unmute') : t('Stumm schalten', 'Mute');
  const controls = (
    <>
      <IconButton icon={paused ? Play : Pause} label={paused ? t('Fortsetzen', 'Resume') : t('Anhalten', 'Pause')} disabled={!canPause} onClick={togglePause} />
      <IconButton icon={muted ? VolumeX : Volume2} label={muteLabel} active={!muted} disabled={mode === 'external'} onClick={toggleMute} data-tv="mute" />
      {variant === 'view' && (
        <div className="tv-volume"><Slider hideLabel label={t('Lautstärke', 'Volume')} min={0} max={1} step={0.05} value={volume} onChange={setVolume} format={(v) => `${Math.round(v * 100)} %`} disabled={mode === 'external'} /></div>
      )}
      <MenuButton iconOnly icon={Gauge} label={t('Qualität', 'Quality')} items={qualityItems} placement="bottom-end" disabled={mode === 'external'} />
      <IconButton icon={PictureInPicture2} label={pipReason ?? (pip.active ? t('Bild-in-Bild beenden', 'Leave picture-in-picture') : t('Bild-in-Bild', 'Picture-in-picture'))} active={pip.active} disabled={!!pipReason} onClick={pip.toggle} />
      <IconButton icon={Fullscreen} label={t('Vollbild', 'Fullscreen')} disabled={!fs.supported} onClick={fs.toggle} data-tv="fullscreen" />
      <IconButton icon={Star} className={cx(isFav && 'tv-fav-on')} label={isFav ? t('Aus Favoriten entfernen', 'Remove from favourites') : t('Sender als Favorit', 'Favourite channel')} active={isFav} onClick={() => toggleFavorite(current.id)} data-tv="favorite" />
    </>
  );

  const stripItems = channels.map((c) => ({
    id: c.id, label: shortName(c), favorite: favorites.includes(c.id), external: c.playback === 'external',
    title: c.playback === 'external' ? t(`${c.name}: nur auf der Seite des Senders`, `${c.name}: on the broadcaster's site only`) : c.name,
  }));

  const info = (
    <TvInfo
      channel={current} status={status} title={mode === 'youtube' ? yt.title : undefined}
      source={mode === 'hls' ? t('Stream des Senders (HLS)', "Broadcaster's stream (HLS)") : mode === 'youtube' ? t('Offizieller YouTube-Player', 'Official YouTube player') : t('Kein Stream für andere Anwendungen', 'No stream for other applications')}
      volume={volume} onVolume={setVolume} canVolume={mode !== 'external'} onOpenPage={openPage}
      extra={altAction && viaYoutube ? altAction : null}
    />
  );

  const surface = away ? (
    <div className="tv-stage tv-away">
      <EmptyState
        icon={MonitorUp} title={t('Der Player läuft in einem eigenen Fenster', 'The player runs in its own window')}
        detail={t('Hier ist er solange angehalten.', 'It is paused here meanwhile.')}
        actions={<Button onClick={() => dockArea(PANEL_TARGET)}>{t('Fenster schließen und hier fortsetzen', 'Close window and continue here')}</Button>}
      />
    </div>
  ) : (
    <div
      ref={stage} className={cx('md-surface tv-stage', idle && 'is-idle')} tabIndex={0} data-tv-state={status.key} data-tv-mode={mode}
      aria-label={t(`Bildfläche ${current.name}. Leertaste hält an, M schaltet stumm, F Vollbild, Pfeiltasten wechseln Sender und Lautstärke.`, `Picture ${current.name}. Space pauses, M mutes, F fullscreen, arrow keys change channel and volume.`)}
      onKeyDown={onStageKey} onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest('button,input,iframe')) fs.toggle(); }}
    >
      {mode === 'hls' && <video ref={setVideo} playsInline aria-label={current.name} />}
      {mode === 'youtube' && frameOn && embedUrl && (
        <YoutubeFrame src={embedUrl} title={t(`${current.name} im YouTube-Player`, `${current.name} in the YouTube player`)} muted={muted} volume={volume} paused={paused || !inView} onInfo={setYt} />
      )}
      {status.cover ? (
        <MediaNote
          icon={status.icon} label={status.label} tone={status.tone}
          detail={status.detail || status.progress ? <>{status.detail}{status.progress && <span className="tv-progress">{status.progress}</span>}</> : undefined}
          actions={status.actions.map((a) => <Button key={a.id} size="sm" variant={a.primary ? 'primary' : 'default'} icon={a.icon} onClick={a.run}>{a.label}</Button>)}
        />
      ) : status.transient && (
        <MediaNote place="corner" icon={status.icon} tone={status.tone} spin={status.icon === LoaderCircle} label={status.key === 'loading' ? t(`Verbinde mit ${current.name} …`, `Connecting to ${current.name} …`) : status.label} />
      )}
      <div className="md-fsbar">
        <span className="md-fsbar-title">{current.name}</span>
        <StatusDot tone={status.tone} label={status.label} pulse={status.live} />
        <Spacer />
        <IconButton icon={SkipBack} label={t('Vorheriger Sender', 'Previous channel')} onClick={() => stepChannel(-1)} />
        <IconButton icon={SkipForward} label={t('Nächster Sender', 'Next channel')} onClick={() => stepChannel(1)} />
        <IconButton icon={paused ? Play : Pause} label={paused ? t('Fortsetzen', 'Resume') : t('Anhalten', 'Pause')} disabled={!canPause} onClick={togglePause} />
        <IconButton icon={muted ? VolumeX : Volume2} label={muteLabel} active={!muted} onClick={toggleMute} />
        <Slider hideLabel label={t('Lautstärke', 'Volume')} min={0} max={1} step={0.05} value={volume} onChange={setVolume} format={(v) => `${Math.round(v * 100)} %`} />
        <IconButton icon={Minimize} label={t('Vollbild verlassen', 'Leave fullscreen')} onClick={fs.toggle} />
      </div>
    </div>
  );

  const strip = (
    <ChipStrip className="tv-strip" tone="critical" label={t('Sender', 'Channels')} items={stripItems} value={current.id} onChange={selectChannel} onItemMenu={stripMenu} />
  );

  if (variant === 'panel') {
    return (
      <div ref={root} className="tv-deck is-panel" data-tv-channel={current.id}>
        <HeaderSlot place="meta"><span className={cx('tv-meta', `is-${status.tone}`)} data-tv="status">{status.label}</span></HeaderSlot>
        <HeaderSlot>{controls}</HeaderSlot>
        {strip}
        <div className="tv-main">
          <div className="tv-layout">
            {surface}
            {info}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={root} className="tv-deck is-view" data-tv-channel={current.id}>
      <div className="tv-bar" role="toolbar" aria-label={t('Live-TV', 'Live TV')}>
        <Icon icon={Tv} />
        <h1>{t('Live-TV', 'Live TV')}</h1>
        <span className="tv-bar-channel ui-truncate">{current.name}</span>
        <StatusDot tone={status.tone} label={status.label} pulse={status.live} />
        <Spacer />
        <IconButton icon={SkipBack} label={t('Vorheriger Sender', 'Previous channel')} onClick={() => stepChannel(-1)} />
        <IconButton icon={SkipForward} label={t('Nächster Sender', 'Next channel')} onClick={() => stepChannel(1)} />
        <Divider />
        {controls}
        <Divider />
        <IconButton icon={MonitorUp} label={t('Player in eigenes Fenster lösen (zweiter Monitor)', 'Detach player to its own window (second monitor)')} disabled={away} onClick={() => void detachArea(PANEL_TARGET, t('Live-TV', 'Live TV'), stage.current)} />
      </div>
      {strip}
      <ViewSplit
        main={<div className="tv-main"><div className="tv-layout">{surface}</div></div>}
        side={(
          <aside className="tv-side">
            {info}
            <ChannelList current={current.id} favorites={favorites} hidden={hidden} onHide={hide} />
          </aside>
        )}
      />
    </div>
  );
}

/** Bildfläche links, Senderliste rechts; die Aufteilung steht in der Sitzung. */
function ViewSplit({ main, side }: { main: ReactNode; side: ReactNode }) {
  const sizes = useUi((s) => s.panels.sizes);
  const own = sizes['tv/stage'] !== undefined && sizes['tv/list'] !== undefined ? { stage: sizes['tv/stage'], list: sizes['tv/list'] } : undefined;
  return (
    <div className="tv-split">
      <Split
        direction="row" sizes={own}
        items={[{ id: 'stage', min: 420, share: 74, node: main }, { id: 'list', min: 250, share: 26, node: side }]}
        onSizes={(next) => useUi.getState().setPanels({ sizes: { ...useUi.getState().panels.sizes, 'tv/stage': next.stage, 'tv/list': next.list } })}
      />
    </div>
  );
}

/* ── Angaben zum Sender ───────────────────────────────────────────────── */
function TvInfo({ channel, status, title, source, volume, onVolume, canVolume, onOpenPage, extra }: {
  channel: TvChannel; status: Status; title?: string; source: string; volume: number; onVolume: (v: number) => void; canVolume: boolean;
  onOpenPage: () => void; extra: Action | null;
}) {
  const t = useT();
  const actions = extra && !status.actions.some((a) => a.id === extra.id) ? [...status.actions, extra] : status.actions;
  return (
    <div className="tv-info" data-tv="info">
      <div className="tv-info-head">
        <strong className="ui-truncate">{channel.name}</strong>
        <span className="tv-info-pub ui-truncate">{channel.publisher}</span>
      </div>
      <div className="tv-info-state">
        <StatusDot tone={status.tone} label={status.label} pulse={status.live} />
        {status.progress && <span className="tv-progress">{status.progress}</span>}
      </div>
      {status.detail && <p className="tv-info-detail">{status.detail}</p>}
      {title && (
        <div className="tv-info-title">
          <span className="ui-caps ui-faint">{t('Titel laut YouTube', 'Title per YouTube')}</span>
          <Tooltip content={title}><span className="ui-truncate ui-selectable" tabIndex={0}>{title}</span></Tooltip>
        </div>
      )}
      {actions.length > 0 && (
        <div className="tv-info-actions">
          {actions.map((a) => <Button key={a.id} size="sm" variant={a.primary ? 'primary' : 'default'} icon={a.icon} onClick={a.run}>{a.label}</Button>)}
        </div>
      )}
      <div className="tv-info-volume">
        <Slider label={t('Lautstärke', 'Volume')} min={0} max={1} step={0.05} value={volume} onChange={onVolume} format={(v) => `${Math.round(v * 100)} %`} disabled={!canVolume} />
      </div>
      <div className="tv-info-source">
        <span className="ui-caps ui-faint">{t('Quelle', 'Source')}</span>
        <span className="ui-truncate">{source}</span>
        <button type="button" className="ui-link" onClick={onOpenPage}>{t('Seite des Senders', "Broadcaster's site")}<Icon icon={ExternalLink} size="sm" /></button>
      </div>
      {channel.note && status.key !== 'external' && <p className="tv-info-note">{t.bi(channel.note)}</p>}
    </div>
  );
}

/* ── Senderliste der Ansicht ──────────────────────────────────────────── */
function ChannelList({ current, favorites, hidden, onHide }: { current: string; favorites: readonly string[]; hidden: readonly string[]; onHide: (id: string) => void }) {
  const t = useT();
  const shown = CHANNELS.filter((c) => !hidden.includes(c.id));
  const groups: { id: string; title: string; list: TvChannel[] }[] = [
    { id: 'fav', title: t('Favoriten', 'Favourites'), list: shown.filter((c) => favorites.includes(c.id)) },
    { id: 'de', title: t('Deutsch', 'German'), list: shown.filter((c) => c.group === 'de' && !favorites.includes(c.id)) },
    { id: 'int', title: t('International', 'International'), list: shown.filter((c) => c.group === 'int' && !favorites.includes(c.id)) },
  ].filter((g) => g.list.length);
  const gone = CHANNELS.filter((c) => hidden.includes(c.id));

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('.tv-row-main')];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    rows[Math.min(rows.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  };
  const kind = (c: TvChannel) => c.playback === 'hls' ? <Badge tone="accent" title={t('Stream des Senders, läuft in der App', "Broadcaster's stream, plays in the app")}>Stream</Badge>
    : c.playback === 'youtube' ? <Badge tone="info" title={t('Offizieller YouTube-Player, läuft in der App', 'Official YouTube player, plays in the app')}>YouTube</Badge>
    : <Badge icon={ExternalLink} title={t.bi(c.note)}>{t('Extern', 'External')}</Badge>;

  return (
    <div className="tv-list" onKeyDown={onKeyDown}>
      {groups.map((g) => (
        <Section key={g.id} title={g.title} count={g.list.length}>
          {g.list.map((c) => {
            const fav = favorites.includes(c.id);
            return (
              <div key={c.id} className={cx('tv-row', c.id === current && 'is-on')}>
                <button type="button" className="tv-row-main" aria-current={c.id === current || undefined} onClick={() => selectChannel(c.id)}>
                  <span className="tv-row-name ui-truncate">{c.name}</span>
                  <span className="tv-row-pub ui-truncate">{c.publisher}</span>
                </button>
                {kind(c)}
                <IconButton size="sm" icon={Star} className={cx(fav && 'tv-fav-on')} active={fav} label={fav ? t(`${c.name} aus Favoriten entfernen`, `Remove ${c.name} from favourites`) : t(`${c.name} als Favorit`, `Favourite ${c.name}`)} onClick={() => toggleFavorite(c.id)} />
                <IconButton size="sm" icon={EyeOff} label={t(`${c.name} ausblenden`, `Hide ${c.name}`)} onClick={() => onHide(c.id)} />
              </div>
            );
          })}
        </Section>
      ))}
      {gone.length > 0 && (
        <Section title={t('Ausgeblendet', 'Hidden')} count={gone.length} defaultOpen={false}>
          {gone.map((c) => (
            <div key={c.id} className="tv-row is-gone">
              <span className="tv-row-main"><span className="tv-row-name ui-truncate">{c.name}</span><span className="tv-row-pub ui-truncate">{c.publisher}</span></span>
              <Button size="sm" icon={Eye} onClick={() => setChannelHidden(c.id, false)}>{t('Einblenden', 'Show')}</Button>
            </div>
          ))}
        </Section>
      )}
    </div>
  );
}
