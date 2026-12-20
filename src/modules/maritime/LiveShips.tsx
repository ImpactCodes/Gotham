/**
 * Live-Schiffe bei VesselFinder (SEA2): Knopf für den aktuellen Kartenausschnitt bzw. das passende Revier, darunter die
 * Bedingungen in einer Zeile (der Klick ist die Zustimmung) und der ehrliche Hinweis, wo Live-Schiffe überhaupt erscheinen.
 * Die Karte öffnet in einem eigenen Fenster ohne App-Rechte; im Browser (Entwicklung) im Standardbrowser des Systems.
 */
import { useState } from 'react';
import { AppWindow, ChevronDown, ChevronUp, Info } from 'lucide-react';
import { useT } from '@/core/i18n';
import { useMap } from '@/core/store';
import { Button, cx, Icon, IconButton, Tooltip } from '@/ui';
import { bboxTarget, vesselFinderLink, VESSELFINDER_WINDOW, type VesselFinderLink, type VesselView } from './logic';
import { LIVE_IN_WINDOW, openLive } from './state';

/** Ziel und Ortsangabe eines Links: Revier, sonst Mittelpunkt mit Zoom */
export function liveTarget(link: VesselFinderLink, t: ReturnType<typeof useT>) {
  const c = link.center;
  const fmt = (v: number) => v.toLocaleString(t.locale, { maximumFractionDigits: 2 });
  const place = link.region ? t.bi(link.region) : t(`${fmt(c.lat)}° N, ${fmt(c.lon)}° O`, `${fmt(c.lat)}° N, ${fmt(c.lon)}° E`);
  return { target: link.region ?? c, place };
}

/** Der Link für die Ansicht: wo native Daten fehlen aus der Logik, sonst der aktuelle Ausschnitt */
export function useLiveLink(view: VesselView): VesselFinderLink {
  const bbox = useMap((s) => s.bbox);
  return view.liveWindow ?? vesselFinderLink(bboxTarget(bbox));
}

export const DISABLED_NOTE = { de: 'Die Quelle „VesselFinder (eigenes Fenster)“ ist im Quellenmanager abgeschaltet.', en: 'The source “VesselFinder (own window)” is switched off in the source manager.' };

/** Knopf „Live-Schiffe bei VesselFinder öffnen“ */
export function LiveButton({ link, size = 'md', variant = 'primary', label }: { link: VesselFinderLink; size?: 'sm' | 'md'; variant?: 'primary' | 'default'; label?: string }) {
  const t = useT();
  const { target, place } = liveTarget(link, t);
  return (
    <Button
      size={size} variant={variant} icon={AppWindow} disabled={!link.enabled} data-sea="vf-open"
      tooltip={!link.enabled ? t.bi(DISABLED_NOTE) : LIVE_IN_WINDOW ? t(`Eigenes Fenster: ${place}`, `Separate window: ${place}`) : t(`Im Browser: öffnet im Standardbrowser des Systems (${place})`, `In the browser: opens in the system’s default browser (${place})`)}
      onClick={() => void openLive(target, place)}
    >
      {label ?? t.bi(VESSELFINDER_WINDOW.action)}
    </Button>
  );
}

/** Bedingungen in einer Zeile, aufklappbar */
export function LiveTerms({ className }: { className?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className={cx('sea-terms', open && 'is-open', className)} data-sea="vf-terms">
      <Icon icon={Info} size="sm" />
      <span className="sea-terms-text">{t.bi(VESSELFINDER_WINDOW.terms)}</span>
      <IconButton size="sm" icon={open ? ChevronUp : ChevronDown} label={open ? t('Bedingungen einklappen', 'Collapse terms') : t('Bedingungen ganz lesen', 'Read the full terms')} onClick={() => setOpen(!open)} />
    </div>
  );
}

/** Abschnitt in der Seitenleiste */
export function LiveShips({ view }: { view: VesselView }) {
  const t = useT();
  const link = useLiveLink(view);
  const { place } = liveTarget(link, t);
  const finnish = view.coverage.native !== 'none';
  return (
    <section className="sea-live" data-sea="live" aria-label={t('Live-Schiffe bei VesselFinder', 'Live ships at VesselFinder')}>
      <div className="sea-live-row">
        <LiveButton link={link} size="sm" />
        <span className="sea-live-where" data-sea="vf-where">
          <i>{link.region ? t('Revier', 'Area') : t('Ausschnitt', 'View')}</i>{place} · Zoom {link.center.zoom}
        </span>
        {!LIVE_IN_WINDOW && (
          <Tooltip content={t('Das eigene Fenster gibt es nur in der Desktop-App; hier öffnet der Kern den Standardbrowser des Systems.', 'The separate window exists in the desktop app only; here the core opens the system’s default browser.')}>
            <span className="sea-live-dev" tabIndex={0} data-sea="vf-browser">{t('Browser: öffnet im Standardbrowser', 'Browser: opens in default browser')}</span>
          </Tooltip>
        )}
      </div>
      <p className="sea-live-note" data-sea="vf-honest">
        {finnish
          ? t('Auf der GOTHAM-Karte sind nur finnische Gewässer live (Digitraffic); alle anderen, auch vor Deutschland, zeigt nur das VesselFinder-Fenster.',
            'On the GOTHAM map only Finnish waters are live (Digitraffic); all others, including off Germany, are shown only in the VesselFinder window.')
          : t('Live-Schiffe vor Deutschland gibt es nur im VesselFinder-Fenster; auf der GOTHAM-Karte sind nur finnische Gewässer live.',
            'Live ships off Germany exist only in the VesselFinder window; on the GOTHAM map only Finnish waters are live.')}
      </p>
      <LiveTerms />
    </section>
  );
}
