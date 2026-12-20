/**
 * Leiste der Objekterkennung unter dem Kamerabild: Zustand und Takt, woher das Bild kommt (live, Standbild, Vorschaubild),
 * worauf die Erkennung beruht (Lizenz oder eigene Erlaubnis), Zähler und Fehler. Sie liegt bewusst außerhalb der Bildfläche
 * (`[data-cam-view]`): Die Live-Erkennung auf Playern analysiert die eigenen Fensterpixel dieser Fläche, und was darüber
 * eingeblendet ist, würde mitanalysiert. Im Bild liegen nur die Rahmen, Beschriftungen und Spuren (`Overlay.tsx`).
 *
 * Dazu die Texte für Grundlage und Bildherkunft, die auch das Kamerafenster (`CvPanel`) zeigt.
 */
import './cv.css';
import type { ReactNode } from 'react';
import {
  CircleAlert, FileCheck2, Handshake, Image as ImageIcon, ImageDown, LoaderCircle, MonitorDown, Radio, RefreshCw, ScanEye, TriangleAlert,
} from 'lucide-react';
import { runCommand } from '@/core/actions';
import { fmtNum, fmtTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { toast } from '@/core/store';
import { cx, Icon, Tooltip, type IconType } from '@/ui';
import { BACKEND_NAME, CLASS_COLOR, fmtDuration, type Analysis } from './analysis';
import { canCaptureView, countByClass, CV_CLASSES, type AnalysisBasis, type CvError, type FrameElement, type FrameVia } from './logic';

type T = ReturnType<typeof useT>;

/** Geplante Bildherkunft vor dem ersten Ergebnis (aus der Freigabe der Kamera) */
export type PlannedFrame = 'element' | 'window' | 'live-thumbnail' | 'none';

export interface FrameText {
  /** kurz für die Leiste */
  short: string;
  /** ein Wort für schmale Leisten (Kamerawand, kleines Fenster) */
  tiny: string;
  /** ganzer Satz für das Kamerafenster */
  long: string;
  tip: string;
  icon: IconType;
  /** live: laufendes Bild · still: Standbild, je Bild einmal · late: Rahmen gehören zu einem älteren Bild als dem gezeigten */
  kind: 'live' | 'still' | 'late' | 'none';
}

/** Woher das analysierte Bild kommt. `via` (tatsächlich) hat Vorrang vor `planned`. `at`: Zeitpunkt des letzten Ergebnisses. */
export function frameText(t: T, via: FrameVia | undefined, planned: PlannedFrame | undefined, element: FrameElement | null, at?: number | null): FrameText {
  const video = element instanceof HTMLVideoElement;
  const way = via ?? (planned === 'element' ? 'element' : planned === 'window' ? 'window' : planned === 'live-thumbnail' ? 'live-thumbnail' : undefined);
  switch (way) {
    case 'element':
      return video
        ? { short: t('Live', 'Live'), tiny: t('Live', 'Live'), long: t('Live, aus dem Video der Kamera', 'Live, from the camera video'), tip: t('Analysiert wird das laufende Video direkt.', 'The running video is analysed directly.'), icon: Radio, kind: 'live' }
        : { short: t('Standbild', 'Still image'), tiny: t('Standbild', 'Still'), long: t('Standbild der Kamera, je Bild einmal', 'Camera still image, once per image'), tip: t('Analysiert wird das angezeigte Bild, jedes neue Bild einmal.', 'The displayed image is analysed, each new image once.'), icon: ImageIcon, kind: 'still' };
    case 'core':
      return {
        short: t('Standbild über GOTHAM', 'Still via GOTHAM'), tiny: t('Standbild', 'Still'), long: t('Standbild über GOTHAM, je Bild einmal', 'Still image via GOTHAM, once per image'),
        tip: t('Der Anbieter gibt die Bilddaten im Browser nicht frei (keine CORS-Freigabe). Dasselbe Bild kam über den GOTHAM-Kern, jedes neue Bild einmal.', 'The provider does not release the image data to the browser (no CORS). The same image came through the GOTHAM core, each new image once.'),
        icon: ImageDown, kind: 'still',
      };
    case 'window':
      return {
        short: t('Live', 'Live'), tiny: t('Live', 'Live'), long: t('Live, aus den Fensterpixeln des Players (Desktop-Programm)', 'Live, from the player’s window pixels (desktop program)'),
        tip: t('Das Desktop-Programm erfasst die eigenen, angezeigten Pixel des Players. Der Player läuft unverändert, auf den Videostrom greift die App nicht zu.', 'The desktop program captures the player’s own displayed pixels. The player runs unchanged; the app does not access the video stream.'),
        icon: Radio, kind: 'live',
      };
    case 'live-thumbnail': {
      const when = at ? fmtTime(at) : null;
      return {
        short: when ? t(`YouTube-Vorschaubild ${when}`, `YouTube thumbnail ${when}`) : t('YouTube-Vorschaubild', 'YouTube thumbnail'),
        tiny: when ? t(`Vorschau ${when}`, `Thumbnail ${when}`) : t('Vorschaubild', 'Thumbnail'),
        long: t('Offizielles YouTube-Live-Vorschaubild, nicht live', 'Official YouTube live thumbnail, not live'),
        tip: t(`Ohne Fenstererfassung (Browser) analysiert die App das offizielle Live-Vorschaubild von YouTube, höchstens jede Minute neu. Die Rahmen gehören zu diesem Bild${when ? ` (angekommen ${when})` : ''}, nicht zum laufenden Video.`, `Without window capture (browser) the app analyses YouTube’s official live thumbnail, renewed at most once a minute. The boxes belong to that picture${when ? ` (received ${when})` : ''}, not to the running video.`),
        icon: ImageDown, kind: 'late',
      };
    }
    case 'still': {
      const when = at ? fmtTime(at) : null;
      return {
        short: when ? t(`Standbild des Anbieters ${when}`, `Provider still ${when}`) : t('Standbild des Anbieters', 'Provider still'),
        tiny: when ? t(`Standbild ${when}`, `Still ${when}`) : t('Standbild', 'Still'),
        long: t('Standbild des Anbieters zum Player, nicht live', 'Provider still image for the player, not live'),
        tip: t('Die Rahmen gehören zum Standbild des Anbieters, nicht zum laufenden Player.', 'The boxes belong to the provider’s still image, not to the running player.'),
        icon: ImageDown, kind: 'late',
      };
    }
    default:
      return { short: t('Kein Bild', 'No picture'), tiny: t('Kein Bild', 'No picture'), long: t('Kein analysierbares Bild', 'No analysable picture'), tip: t('Für diese Kamera gibt es hier kein Bild, das sich analysieren lässt.', 'There is no analysable picture of this camera here.'), icon: CircleAlert, kind: 'none' };
  }
}

export interface BasisText { short: string; long: string; tip: string; icon: IconType }

/** Worauf die Erkennung beruht. `license`: Lizenztext der Quelle, `source`: Name des Anbieters. */
export function basisText(t: T, basis: AnalysisBasis, license?: string, source?: string): BasisText {
  if (basis === 'license') {
    return {
      short: t('Lizenz', 'Licence'), long: t('Lizenz erlaubt Analyse', 'Licence allows analysis'), icon: FileCheck2,
      tip: license ? t(`Die Lizenz der Quelle erlaubt die Bildanalyse: ${license}`, `The source licence allows image analysis: ${license}`) : t('Die Lizenz der Quelle erlaubt die Bildanalyse.', 'The source licence allows image analysis.'),
    };
  }
  if (basis === 'grant') {
    return {
      short: t('Eigene Erlaubnis', 'Own permission'), long: t('Eigene Erlaubnis (Einstellungen)', 'Own permission (settings)'), icon: Handshake,
      tip: t(
        `Die Lizenz${license ? ` (${license})` : ''} erlaubt die Analyse nicht allgemein. Laut dir liegt eine Erlaubnis ${source ? `von ${source}` : 'des Anbieters'} vor; eingetragen und widerrufbar unter Einstellungen › Live-Kameras › Quellen mit eigener Erlaubnis.`,
        `The licence${license ? ` (${license})` : ''} does not generally allow analysis. According to you, ${source ? `${source} has` : 'the provider has'} given permission; recorded and revocable under Settings › Live cameras › Sources with own permission.`),
    };
  }
  return { short: t('Nicht freigegeben', 'Not cleared'), long: t('Nicht zur Analyse freigegeben', 'Not cleared for analysis'), icon: CircleAlert, tip: t('Weder die Lizenz noch eine eigene Erlaubnis gestattet die Analyse.', 'Neither the licence nor an own permission allows analysis.') };
}

/** Öffnet die Einstellungen bei den Live-Kameras (Quellen mit eigener Erlaubnis). */
export function openGrantSettings(t: T): void {
  if (!runCommand('settings.cameras')) toast('info', t('Die Einstellungen sind in diesem Build nicht enthalten.', 'Settings are not part of this build.'));
}

/** Gibt es diesen Weg nur im Desktop-Programm (Fenstererfassung fehlt)? */
export const desktopOnly = (error: CvError | null): boolean =>
  !!error && !canCaptureView() && ((error.kind === 'no_frame' && error.detail === 'browser') || error.kind === 'cors' && /Desktop/i.test(error.message));

/* ── Leiste ───────────────────────────────────────────────────────────── */
export interface DetectionBarProps {
  analysis: Analysis;
  basis: AnalysisBasis;
  /** Bildherkunft laut Freigabe der Kamera, bis das erste Ergebnis den tatsächlichen Weg meldet */
  frame?: PlannedFrame;
  element: FrameElement | null;
  license?: string;
  source?: string;
}

/** Leiste unter dem Bild. Klicks gehören nicht der Kachel oder dem Platz darunter. */
export function DetectionBar({ analysis, basis, frame, element, license, source }: DetectionBarProps) {
  const t = useT();
  const showStats = useSetting('cv.showStats');
  const confidence = useSetting('cv.confidence');
  if (!analysis.on) return null;
  const { result, error } = analysis;
  const origin = frameText(t, result?.via, frame, element, analysis.resultAt);
  const why = basisText(t, basis, license, source);
  const onlyDesktop = desktopOnly(error);
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  const status: { icon: IconType; text: string; spin?: boolean } = analysis.loading ? { icon: LoaderCircle, spin: true, text: t('Modell lädt …', 'Loading model …') }
    : analysis.state === 'paused' ? { icon: ScanEye, text: t('Pausiert', 'Paused') }
    : !result ? { icon: LoaderCircle, spin: true, text: t('Wartet auf das Bild', 'Waiting for the picture') }
    // Standbilder: jedes Bild einmal, ein Takt sagt nichts; das Kennzeichen daneben nennt die Art
    : { icon: ScanEye, text: analysis.still || origin.kind !== 'live' ? '' : `${fmtNum(analysis.fps, 1)}/s` };
  const detail = result
    ? `${analysis.backend ? t.bi(BACKEND_NAME[analysis.backend]) : '–'} · ${result.resolution} px · ${fmtDuration(result.durationMs).value} ${fmtDuration(result.durationMs).unit}`
    : null;
  const counts = result ? countByClass(result.detections) : null;
  const total = result?.detections.length ?? 0;

  return (
    <div
      className={cx('cv-strip', error && 'is-error')} role="group" aria-label={t('Objekterkennung', 'Object detection')} data-cv="strip"
      data-cv-via={result?.via ?? frame ?? 'none'} data-cv-basis={basis} onClick={stop} onPointerDown={stop} onDoubleClick={stop}
    >
      {error ? (
        <ErrorPart error={error} desktop={onlyDesktop} onRetry={analysis.retry} />
      ) : (
        <span className="cv-strip-state" data-cv="hud" title={detail ?? undefined}>
          <Icon icon={status.icon} size="sm" className={status.spin ? 'ui-spin' : undefined} />
          {status.text && <span>{status.text}</span>}
          {detail && <span className="cv-strip-detail">{detail}</span>}
        </span>
      )}
      <Chip className={cx('cv-chip-frame', `is-${origin.kind}`)} icon={origin.icon} tip={origin.tip} data="frame">
        <span className="cv-chip-long">{origin.short}</span><span className="cv-chip-short">{origin.tiny}</span>
      </Chip>
      {basis === 'grant' ? (
        <Tooltip content={`${why.tip} ${t('Klick öffnet die Einstellungen.', 'Click opens the settings.')}`}>
          <button type="button" className="cv-chip is-grant" data-cv="basis" onClick={() => openGrantSettings(t)} aria-label={`${why.long}. ${t('Einstellungen öffnen', 'Open settings')}`}>
            <Icon icon={why.icon} size="sm" /><span className="cv-chip-long">{why.long}</span><span className="cv-chip-short">{why.short}</span>
          </button>
        </Tooltip>
      ) : (
        <Chip className={cx('cv-chip-basis', `is-${basis}`)} icon={why.icon} tip={why.tip} data="basis">
          <span className="cv-chip-long">{why.long}</span><span className="cv-chip-short">{why.short}</span>
        </Chip>
      )}
      {showStats && counts && !error && (
        <span className="cv-strip-stats" data-cv="stats" aria-label={t('Objekte in diesem Bild', 'Objects in this picture')}>
          {total === 0 ? (
            <span className="cv-strip-none" title={t(`Keine Objekte ab ${Math.round(confidence * 100)} % Konfidenz`, `No objects above ${Math.round(confidence * 100)} % confidence`)}>
              <span className="cv-strip-none-l">{t(`Keine Objekte ab ${Math.round(confidence * 100)} %`, `No objects above ${Math.round(confidence * 100)} %`)}</span>
              <span className="cv-strip-none-s">{t('0 Objekte', '0 objects')}</span>
            </span>
          ) : (
            <>
              <span className="cv-strip-total">{t('Objekte', 'Objects')} <b>{total}</b></span>
              {CV_CLASSES.filter((c) => counts[c.id] > 0).map((c) => (
                <span key={c.id} className="cv-strip-class" title={`${t.bi(c)}: ${counts[c.id]}`}><i style={{ background: CLASS_COLOR[c.id] }} /><span className="cv-strip-cname">{t.bi(c)}</span> <b>{counts[c.id]}</b></span>
              ))}
            </>
          )}
        </span>
      )}
    </div>
  );
}

function Chip({ icon, tip, className, data, children }: { icon: IconType; tip: string; className?: string; data: string; children: ReactNode }) {
  return (
    <Tooltip content={tip}>
      <span className={cx('cv-chip', className)} tabIndex={0} data-cv={data}><Icon icon={icon} size="sm" />{children}</span>
    </Tooltip>
  );
}

function ErrorPart({ error, desktop, onRetry }: { error: CvError; desktop: boolean; onRetry: () => void }) {
  const t = useT();
  return (
    <span className={cx('cv-strip-error', desktop && 'is-desktop')} data-cv="error">
      <Icon icon={desktop ? MonitorDown : error.kind === 'not_allowed' ? TriangleAlert : CircleAlert} size="sm" />
      {desktop && <b className="cv-strip-error-k">{t('Nur im Desktop-Programm', 'Desktop program only')}</b>}
      <Tooltip content={error.message}>
        <span className="cv-strip-error-t" role="alert" tabIndex={0}>{error.message}</span>
      </Tooltip>
      {!desktop && error.kind !== 'not_allowed' && (
        <button type="button" className="cv-strip-btn" onClick={onRetry}><Icon icon={RefreshCw} size="sm" />{t('Erneut', 'Retry')}</button>
      )}
    </span>
  );
}
