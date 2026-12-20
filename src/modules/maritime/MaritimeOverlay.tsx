/**
 * Über der Karte der Ansicht MARITIME:
 * - Betriebsart „Einbettung" (nur als ausdrückliche Wahl): Die offizielle VesselFinder-Karte liegt über der eigenen Karte
 *   (isoliert im Sandbox-Rahmen), darüber eine Zeile, die sagt, was das ist und wie man zur eigenen Karte zurückkommt.
 * - sonst: Hinweise, warum gerade keine Schiffe erscheinen. „Keine Abdeckung", „Abruf fehlgeschlagen" und „keine Treffer" sind
 *   verschiedene Zustände mit verschiedenen Texten. Ohne Abdeckung führt der Knopf zu den Live-Schiffen bei VesselFinder im
 *   eigenen Fenster (SEA2).
 */
import './maritime.css';
import { Anchor, CircleAlert, CircleGauge, MapPinned, Ship } from 'lucide-react';
import { useT } from '@/core/i18n';
import { failLabel } from '@/core/source';
import { Button, cx, Icon, MapPanel } from '@/ui';
import { EmbedBar, EmbedFrame } from './EmbedFrame';
import { LiveButton, LiveTerms, useLiveLink } from './LiveShips';
import { useVessels } from './logic';
import { goToNative, LIVE_IN_WINDOW } from './state';

export default function MaritimeOverlay() {
  const t = useT();
  const view = useVessels({ inView: true });
  const link = useLiveLink(view);

  if (view.mode === 'embed' && view.embed) {
    return (
      <div className="sea-embed-layer" data-sea="embed-layer">
        <EmbedBar config={view.embed} />
        <EmbedFrame config={view.embed} />
      </div>
    );
  }

  const note = view.note ? t.bi(view.note) : '';
  let banner: { tone: 'warn' | 'critical' | 'info'; icon: typeof Ship; title: string; text: string; actions?: React.ReactNode; terms?: boolean } | null = null;
  if (view.status === 'no-coverage') {
    const region = link.region;
    banner = {
      tone: 'warn', icon: Anchor, title: t('Keine Abdeckung', 'No coverage'),
      text: t('Für diesen Ausschnitt gibt es keine nativen AIS-Daten. Das heißt nicht, dass hier keine Schiffe fahren: Auf der GOTHAM-Karte sind nur finnische Gewässer live (Digitraffic). Live-Schiffe vor Deutschland erscheinen nur im VesselFinder-Fenster.',
        'There is no native AIS data for this view. This does not mean that no ships sail here: on the GOTHAM map only Finnish waters are live (Digitraffic). Live ships off Germany appear only in the VesselFinder window.')
        + (LIVE_IN_WINDOW ? '' : ` ${t('Im Browser öffnet die Karte im Standardbrowser des Systems.', 'In the browser the map opens in the system’s default browser.')}`),
      actions: (
        <>
          <LiveButton link={link} size="sm" label={region ? t(`Live-Schiffe bei VesselFinder: ${region.de}`, `Live ships at VesselFinder: ${region.en}`) : undefined} />
          <Button size="sm" icon={MapPinned} onClick={goToNative}>{t('Zu den finnischen Gewässern', 'Go to Finnish waters')}</Button>
        </>
      ),
      terms: true,
    };
  } else if (view.status === 'error') banner = { tone: 'critical', icon: CircleAlert, title: t('Abruf fehlgeschlagen', 'Request failed'), text: `${view.error ? `${failLabel(view.error.kind)}: ` : ''}${note}` };
  else if (view.status === 'blocked') banner = { tone: 'critical', icon: CircleAlert, title: view.error ? failLabel(view.error.kind) : t('Quelle gesperrt', 'Source blocked'), text: note };
  else if (view.status === 'rate-limited') banner = { tone: 'warn', icon: CircleGauge, title: t('Pause des Anbieters', 'Provider pause'), text: note };
  else if (view.status === 'empty') banner = { tone: 'info', icon: Ship, title: t('Keine Treffer', 'No results'), text: note };
  else if (view.status === 'ok' && view.coverage.native === 'partial' && note) {
    banner = {
      tone: 'info', icon: Anchor, title: t('Abdeckung nur teilweise', 'Partial coverage'), text: note,
      actions: <LiveButton link={link} size="sm" variant="default" />,
    };
  }

  if (!banner) return null;
  return (
    <div className="sea-hud">
      <MapPanel className={cx('sea-hud-banner', `is-${banner.tone}`)} label={banner.title}>
        <Icon icon={banner.icon} />
        <div className="sea-hud-text" role="status" data-sea="map-banner" data-status={view.status}>
          <strong>{banner.title}</strong>
          <span>{banner.text}</span>
          {banner.actions && <div className="sea-hud-actions">{banner.actions}</div>}
          {banner.terms && <LiveTerms className="is-hud" />}
        </div>
      </MapPanel>
    </div>
  );
}
