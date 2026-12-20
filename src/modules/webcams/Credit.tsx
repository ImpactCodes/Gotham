/**
 * Pflichtangaben der Anbieter am Kamerabild (`camera.display`): Quelle als sichtbarer Link und die Klickfläche auf dem Bild,
 * die die Kameraseite des Anbieters öffnet. foto-webcam.eu verlangt beides; Windy verlangt die Zeile „Webcams provided by
 * windy.com — add a webcam“ und je Bild einen Link auf die Seite der Kamera bei Windy.
 *
 * Dazu der Knopf „Live bei … ansehen“ für Anbieter, die in der App nur ein Standbild einbetten lassen, deren Livevideo es aber
 * auf der eigenen Seite gibt (SkylineWebcams: offizieller Einbett-Code ist ein Standbild, Livevideo mit Ton nur dort).
 */
import { ExternalLink, Radio } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { useT } from '@/core/i18n';
import type { Bi } from '@/core/types';
import { cx, Icon, Tooltip } from '@/ui';
import { WINDY_ADD_URL, WINDY_COURTESY, type Camera, type CameraDisplay } from './logic';

const WINDY_HOME = 'https://www.windy.com/';

/* ── Livevideo beim Anbieter ──────────────────────────────────────────── */
/** Anbieter mit Livevideo nur auf der eigenen Seite: Name für den Knopf */
const LIVE_AT: Readonly<Record<string, { name: string; label: Bi; short: Bi }>> = {
  skylinewebcams: {
    name: 'SkylineWebcams',
    label: { de: 'Live bei SkylineWebcams ansehen', en: 'Watch live on SkylineWebcams' },
    short: { de: 'Live', en: 'Live' },
  },
};

type LiveSource = Pick<Camera, 'sourceId' | 'kind' | 'embed' | 'display' | 'pageUrl' | 'operator'>;

/** Livevideo dieser Kamera gibt es nur beim Anbieter: Beschriftung und Kameraseite, sonst null. */
export function liveElsewhere(c: LiveSource): { name: string; label: Bi; short: Bi; url: string } | null {
  const at = LIVE_AT[c.sourceId];
  // Läuft das Livevideo schon in der App (offizieller Live-Code des Anbieters), braucht es den Knopf nicht
  if (!at || c.kind === 'live' || c.kind === 'external' || c.embed !== 'image') return null;
  const url = c.display?.creditUrl || c.display?.clickTo || c.pageUrl;
  return url ? { ...at, url } : null;
}

/**
 * Quellenzeile einer Kamera mit Live-Knopf: Der Pflichtlink steht im Knopf, die Zeile nennt den Anbieter wie bei den anderen
 * Quellen (Link auf die Kameraseite). Ohne Live-Knopf die übliche Pflichtangabe.
 */
export function sourceDisplay(c: LiveSource): CameraDisplay | undefined {
  const live = liveElsewhere(c);
  if (!live) return c.display;
  return { ...c.display, credit: c.operator || live.name, creditUrl: live.url };
}

/** Gut sichtbarer Knopf „Live bei … ansehen“; öffnet die Kameraseite im Browser. `compact`: nur „Live ↗“ (Kachel, Platz), voller Text im Tooltip. */
export function LiveLink({ camera, compact, className }: { camera: LiveSource; compact?: boolean; className?: string }) {
  const t = useT();
  const live = liveElsewhere(camera);
  if (!live) return null;
  const full = t.bi(live.label);
  const tip = t(`${full}: öffnet die Kameraseite im Browser. In GOTHAM zeigt ${live.name} nur ein Standbild (alle 2 Minuten neu).`, `${full}: opens the camera page in the browser. In GOTHAM ${live.name} only shows a still image (renewed every 2 minutes).`);
  return (
    <Tooltip content={tip}>
      <button
        type="button" className={cx('cam-live-link', compact && 'is-compact', className)} aria-label={full} data-cam="live-link" data-href={live.url}
        onClick={(e) => { e.stopPropagation(); void openExternal(live.url); }} onPointerDown={(e) => e.stopPropagation()}
      >
        {!compact && <Icon icon={Radio} size="sm" />}
        <span>{compact ? t.bi(live.short) : full}</span>
        <Icon icon={ExternalLink} size="sm" />
      </button>
    </Tooltip>
  );
}

interface Part { text: string; url?: string; license?: boolean }

/** Creative-Commons-Kennung im Wortlaut („CC BY-SA 4.0“). Die Lizenz verlangt neben dem Namen einen Verweis auf ihren Text. */
const CC = /\bCC (BY(?:-NC)?(?:-SA|-ND)?) (\d\.\d)\b/;
const ccUrl = (variant: string, version: string) => `https://creativecommons.org/licenses/${variant.toLowerCase()}/${version}/`;
/** „Quelle:“ am Anfang des Wortlauts; die Zeile beschriftet sich selbst mit „Quelle“ */
const LEAD = /^(Quelle|Source)\s*:\s*/i;

/**
 * Bestandteile der Pflichtangabe. `short`: nur der Name der Quelle (Kachel), sonst der volle Wortlaut. Nennt der Wortlaut eine
 * CC-Lizenz, wird sie ein eigener Link auf den Lizenztext; der Name verweist weiter auf die Seite des Anbieters.
 * `labelled`: Die Zeile trägt schon die Beschriftung „Quelle“, ein „Quelle:“ im Wortlaut entfällt dann (auch in der Kachel).
 */
export function creditParts(display: CameraDisplay | undefined, short = false, labelled = false): Part[] {
  if (!display?.credit) return [];
  if (display.credit === WINDY_COURTESY) {
    return short
      ? [{ text: 'windy.com', url: WINDY_HOME }]
      : [{ text: 'Webcams provided by ' }, { text: 'windy.com', url: WINDY_HOME }, { text: ' — ' }, { text: 'add a webcam', url: display.creditUrl || WINDY_ADD_URL }];
  }
  const url = display.creditUrl || display.clickTo;
  const lead = LEAD.exec(display.credit)?.[0] ?? '';
  const text = display.credit.slice(lead.length);
  const head: Part[] = lead && !labelled && !short ? [{ text: lead }] : [];
  const cc = CC.exec(text);
  if (!cc) return [...head, { text, url }];
  const before = text.slice(0, cc.index);
  const name = before.replace(/[\s,;·–—-]+$/, '');
  const after = text.slice(cc.index + cc[0].length);
  return [
    ...head,
    ...(name ? [{ text: name, url }] : []),
    ...(before.length > name.length ? [{ text: before.slice(name.length) }] : []),
    { text: cc[0], url: ccUrl(cc[1], cc[2]), license: true },
    ...(after ? [{ text: after }] : []),
  ];
}

/** Hat die Kamera eine Pflichtangabe oder einen Pflichtlink am Bild? */
export const hasCredit = (display: CameraDisplay | undefined) => !!display?.credit || !!display?.clickTo;

type CreditSource = Pick<Camera, 'display' | 'embed' | 'operator' | 'pageUrl' | 'youtubeChannel'>;
/**
 * Quellenzeile einer Kamera: die Pflichtangabe des Anbieters, bei YouTube „YouTube · Kanal“ als Link auf den Kanal
 * (Kanal laut Katalog, `operator`; ohne Kanalkennung auf die Seite des Videos). Ohne beides nichts.
 */
export function cameraCredit(c: CreditSource): CameraDisplay | undefined {
  if (hasCredit(c.display)) return c.display;
  if (c.embed !== 'youtube') return undefined;
  const channel = c.operator.trim();
  return {
    credit: channel ? `YouTube · ${channel}` : 'YouTube',
    creditUrl: c.youtubeChannel ? `https://www.youtube.com/channel/${encodeURIComponent(c.youtubeChannel)}` : c.pageUrl || undefined,
  };
}

/** Quelle als Link. Klicks gehen nur über `openExternal`; das Ereignis erreicht die Kachel nicht (sie öffnete sonst das Fenster). */
export function Credit({ display, short, label = true, className }: { display: CameraDisplay | undefined; short?: boolean; label?: boolean; className?: string }) {
  const t = useT();
  const parts = creditParts(display, short, label);
  if (!parts.length) return null;
  return (
    <span className={cx('cam-credit', className)} data-cam="credit">
      {label && <span className="cam-credit-k">{t('Quelle', 'Source')}</span>}
      <span className={cx('cam-credit-v', parts.some((p) => p.license) && 'has-license')}>
        {parts.map((p, i) => (p.url ? (
          <button
            key={i} type="button" className={cx('ui-link cam-credit-link', p.license && 'is-license')} data-cam={p.license ? 'credit-license' : undefined}
            title={p.license ? t(`Lizenztext ${p.text} im Browser öffnen`, `Open the ${p.text} licence text in the browser`) : t(`${p.text} im Browser öffnen`, `Open ${p.text} in the browser`)}
            onClick={(e) => { e.stopPropagation(); void openExternal(p.url!); }}
          >{p.text}</button>
        ) : <span key={i} className="cam-credit-sep">{p.text}</span>))}
      </span>
    </span>
  );
}

/** Windy verlangt die Pflichtzeile überall, wo Windy-Kameras gezeigt werden; Listen setzen sie einmal darunter. */
export function WindyCourtesy({ className }: { className?: string }) {
  return <Credit display={{ credit: WINDY_COURTESY, creditUrl: WINDY_ADD_URL }} label={false} className={cx('cam-courtesy', className)} />;
}
