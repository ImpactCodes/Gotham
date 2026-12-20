/**
 * Weltradio: Bausteine für Senderfenster und Panel. Zustand und Fehler kommen fertig aus der Logik; hier wird nur
 * entschieden, wie sie aussehen. Fremde Angaben (Sendername, Titel laut Sender, Schlagwörter) stehen immer als Text da.
 */
import type { ReactNode } from 'react';
import {
  AppWindow, Ban, CircleAlert, CircleHelp, ExternalLink, FileX, LoaderCircle, MousePointerClick, Pause, Play, Radio, RefreshCw, ServerCrash,
  ServerOff, ShieldAlert, SkipForward, Timer, Unplug, Volume2, VolumeX, WifiOff,
} from 'lucide-react';
import { openExternal } from '@/core/actions';
import { useT } from '@/core/i18n';
import { Button, cx, Icon, IconButton, ProvenanceMark, Slider, StatusDot, Tooltip, useNow, type IconType, type Tone } from '@/ui';
import { CATEGORY_COLOR, CATEGORY_LABEL, type RadioCategory, type RadioError, type RadioErrorKind, type RadioPlayerState } from './logic';
import { DIRECTORY_URL, setVolume, toggleMute } from './state';

type T = ReturnType<typeof useT>;

/* ── Zustand ──────────────────────────────────────────────────────────── */
export interface Look {
  key: string;
  /** kurz, für Kopfzeile und Statuspunkt */
  label: string;
  tone: Tone;
  icon: IconType;
  /** Verbindung steht und Ton kommt */
  live?: boolean;
  /** Übergang (verbinden, puffern) */
  busy?: boolean;
}

interface ErrorLook { heading: string; tone: Tone; icon: IconType }

/** Überschrift, Ton und Symbol je Fehlerart. Getrennt nach Ursache: Verzeichnis, Sender, Sperre, Format, Laufzeit. */
export function errorLook(kind: RadioErrorKind, t: T, status?: number): ErrorLook {
  const http = status ? ` (HTTP ${status})` : '';
  const map: Record<RadioErrorKind, ErrorLook> = {
    directory: { heading: t('Senderverzeichnis nicht erreichbar', 'Station directory not reachable'), tone: 'warn', icon: ServerOff },
    core: { heading: t('Kern der App antwortet nicht', 'App core not responding'), tone: 'warn', icon: ServerCrash },
    offline: { heading: t('Keine Internetverbindung', 'No internet connection'), tone: 'warn', icon: WifiOff },
    unreachable: { heading: t('Sender antwortet nicht', 'Station not responding'), tone: 'warn', icon: Unplug },
    refused: { heading: t(`Sender lehnt ab${http}`, `Station refuses${http}`), tone: 'warn', icon: CircleAlert },
    ended: { heading: t('Übertragung beendet', 'Transmission ended'), tone: 'warn', icon: Unplug },
    blocked: { heading: t(`Gesperrt${http}`, `Blocked${http}`), tone: 'critical', icon: Ban },
    forbidden: { heading: t('Gesperrt (Sicherheitsregel der App)', 'Blocked (app security rule)'), tone: 'critical', icon: ShieldAlert },
    unsupported: { heading: t('Format nicht abspielbar', 'Format not playable'), tone: 'critical', icon: FileX },
    not_audio: { heading: t('Kein Ton, sondern eine Seite', 'No sound, but a page'), tone: 'critical', icon: FileX },
    media: { heading: t('Ton nicht dekodierbar', 'Sound not decodable'), tone: 'critical', icon: FileX },
    broken: { heading: t('Laut Verzeichnis gestört', 'Broken according to the directory'), tone: 'critical', icon: CircleAlert },
    unknown_station: { heading: t('Nicht mehr im Verzeichnis', 'No longer in the directory'), tone: 'critical', icon: CircleHelp },
    time_limit: { heading: t('Laufzeitgrenze erreicht', 'Runtime limit reached'), tone: 'info', icon: Timer },
    replaced: { heading: t('Anderes Fenster spielt', 'Another window is playing'), tone: 'neutral', icon: AppWindow },
    autoplay: { heading: t('Klick nötig', 'Click required'), tone: 'info', icon: MousePointerClick },
  };
  return map[kind];
}

/**
 * Zustand der Wiedergabe für einen Sender. Ist `uuid` nicht der gewählte Sender der Wiedergabe, gilt er als bereit.
 */
export function lookOf(s: RadioPlayerState, t: T, uuid?: string): Look {
  if (uuid && s.station?.uuid !== uuid) return { key: 'ready', label: t('Bereit', 'Ready'), tone: 'neutral', icon: Radio };
  if (s.error && (s.status === 'error' || s.error.kind === 'replaced')) {
    const e = errorLook(s.error.kind, t, s.error.status);
    return { key: `error-${s.error.kind}`, label: e.heading, tone: e.tone, icon: e.icon };
  }
  switch (s.status) {
    case 'connecting': return { key: 'connecting', label: t('Verbinde', 'Connecting'), tone: 'info', icon: LoaderCircle, busy: true };
    case 'buffering': return { key: 'buffering', label: t('Puffert', 'Buffering'), tone: 'info', icon: LoaderCircle, busy: true };
    case 'playing': return { key: 'playing', label: t('Live', 'Live'), tone: 'live', icon: Play, live: true };
    case 'reconnecting': return { key: 'reconnecting', label: t('Getrennt', 'Disconnected'), tone: 'warn', icon: Unplug, busy: true };
    case 'paused': return { key: 'paused', label: t('Angehalten', 'Paused'), tone: 'neutral', icon: Pause };
    default: return s.station
      ? { key: 'stopped', label: t('Gestoppt', 'Stopped'), tone: 'neutral', icon: Radio }
      : { key: 'none', label: t('Bereit', 'Ready'), tone: 'neutral', icon: Radio };
  }
}

/** Sekunden bis zum nächsten Versuch, im Sekundentakt */
export function useRetryIn(retryAt: number | null): number | null {
  const now = useNow(retryAt ? 500 : 60_000);
  return retryAt ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : null;
}

export function StatusLine({ look, state, className }: { look: Look; state: RadioPlayerState; className?: string }) {
  const t = useT();
  const retryIn = useRetryIn(look.key === 'reconnecting' ? state.retryAt : null);
  if (look.key === 'none') return null;
  return (
    <span className={cx('rd-status', `is-${look.tone}`, className)} data-rd="status" data-state={look.key}>
      {look.busy
        ? <span className={cx('ui-status', `is-${look.tone}`)}><Icon icon={LoaderCircle} size="sm" className="ui-spin" />{look.label}</span>
        : <StatusDot tone={look.tone} label={look.label} pulse={look.live} />}
      {look.key === 'reconnecting' && (
        <span className="rd-status-more">
          {retryIn != null ? t(`Versuch ${state.attempt} von 3 · nächster in ${retryIn} s`, `Attempt ${state.attempt} of 3 · next in ${retryIn} s`) : t(`Versuch ${state.attempt} von 3 läuft`, `Attempt ${state.attempt} of 3 running`)}
        </span>
      )}
    </span>
  );
}

/* ── Fehler ───────────────────────────────────────────────────────────── */
/** Fehler mit Ursache, Text der Logik und technischem Grund; Wiederholen und Weiterschalten, wo es hilft */
export function ErrorNotice({ error, onRetry, onNext, compact }: { error: RadioError; onRetry?: () => void; onNext?: () => void; compact?: boolean }) {
  const t = useT();
  const look = errorLook(error.kind, t, error.status);
  // Erneut versuchen hilft nicht bei Sperren und Formaten; dort eher der nächste Sender
  const retryHelps = !['blocked', 'forbidden', 'unsupported', 'not_audio', 'broken', 'unknown_station', 'replaced'].includes(error.kind);
  const retryLabel = error.kind === 'time_limit' || error.kind === 'replaced' || error.kind === 'autoplay' ? t('Wieder abspielen', 'Play again') : t('Erneut versuchen', 'Retry');
  return (
    <div className={cx('rd-error', `is-${look.tone}`, compact && 'is-compact')} role={look.tone === 'critical' || look.tone === 'warn' ? 'alert' : 'status'} data-rd="error" data-kind={error.kind}>
      <Icon icon={look.icon} />
      <div className="rd-error-text">
        <strong>{look.heading}</strong>
        <span>{error.message}</span>
        {error.kind === 'directory' && <span className="ui-faint">{t('Radio Browser ist ein freies Verzeichnis mit wenigen Servern; meist hilft ein späterer Versuch.', 'Radio Browser is a free directory with few servers; trying later usually helps.')}</span>}
        {error.detail && !compact && <span className="rd-raw ui-mono ui-selectable">{error.detail}</span>}
      </div>
      {(onRetry || onNext) && (
        <div className="rd-error-actions">
          {onRetry && (retryHelps || error.kind === 'replaced' || error.kind === 'autoplay') && <Button size="sm" icon={error.kind === 'replaced' || error.kind === 'autoplay' || error.kind === 'time_limit' ? Play : RefreshCw} onClick={onRetry}>{retryLabel}</Button>}
          {onNext && error.kind !== 'replaced' && <Button size="sm" icon={SkipForward} onClick={onNext}>{t('Nächster Sender', 'Next station')}</Button>}
        </div>
      )}
    </div>
  );
}

/* ── Jetzt läuft ──────────────────────────────────────────────────────── */
/** Titel aus dem Datenstrom des Senders (ICY): unbestätigt, der Sender meldet ihn selbst */
export function NowPlaying({ title, className }: { title: string | null; className?: string }) {
  const t = useT();
  return (
    <div className={cx('rd-now', className)} data-rd="now">
      <span className="rd-now-cap">
        <span className="ui-caps">{t('Jetzt läuft', 'Now playing')}</span>
        <Tooltip content={t('Titelangabe aus dem Datenstrom, wie der Sender sie meldet. Nicht geprüft.', 'Title from the stream as reported by the station. Not verified.')}>
          <span className="rd-now-by" tabIndex={0}><ProvenanceMark kind="unconfirmed" hideLabel />{t('laut Sender', 'per station')}</span>
        </Tooltip>
      </span>
      {title
        ? <Tooltip content={title}><span className="rd-now-title ui-selectable" tabIndex={0}>{title}</span></Tooltip>
        : <span className="rd-now-title is-none">{t('Der Sender meldet keinen Titel.', 'The station reports no title.')}</span>}
    </div>
  );
}

/* ── Ton ──────────────────────────────────────────────────────────────── */
export function VolumeControl({ state, hideSlider, size = 'md' }: { state: RadioPlayerState; hideSlider?: boolean; size?: 'sm' | 'md' }) {
  const t = useT();
  return (
    <span className="rd-volume">
      <IconButton
        size={size} icon={state.muted ? VolumeX : Volume2} active={state.muted} data-rd="mute"
        label={state.muted ? t('Ton einschalten (M)', 'Unmute (M)') : t('Stumm schalten (M)', 'Mute (M)')} onClick={toggleMute}
      />
      {!hideSlider && (
        <Slider hideLabel label={t('Lautstärke', 'Volume')} min={0} max={1} step={0.05} value={state.volume} onChange={setVolume} format={(v) => (state.muted ? t('stumm', 'muted') : `${Math.round(v * 100)} %`)} />
      )}
    </span>
  );
}

/* ── Rubrik, Quelle ───────────────────────────────────────────────────── */
export function CategoryTag({ category, className }: { category: RadioCategory; className?: string }) {
  const t = useT();
  return <span className={cx('rd-cat', className)}><i style={{ background: CATEGORY_COLOR[category] }} aria-hidden />{t.bi(CATEGORY_LABEL[category])}</span>;
}

/** Pflichtangabe: Verzeichnis „Radio Browser“, Programm vom jeweiligen Sender */
export function DirectoryCredit({ children }: { children?: ReactNode }) {
  const t = useT();
  return (
    <span className="rd-credit" data-rd="credit">
      {t('Quelle', 'Source')}:{' '}
      <button type="button" className="ui-link" onClick={() => void openExternal(DIRECTORY_URL)}>Radio Browser<Icon icon={ExternalLink} size="sm" /></button>
      {' · '}{t('Programm: der jeweilige Sender', 'Programme: the respective station')}
      {children}
    </span>
  );
}
