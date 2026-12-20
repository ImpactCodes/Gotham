/**
 * Hinweise direkt auf der Karte der Ansicht AIR TRAFFIC: warum gerade keine Flugzeuge erscheinen (Ausschnitt zu groß,
 * Kontingent leer, Abruf fehlgeschlagen, keine Ziele) und welchem Flugzeug die Karte folgt.
 */
import './aviation.css';
import { CircleAlert, CircleGauge, LocateFixed, Plane, X, ZoomIn } from 'lucide-react';
import { useT } from '@/core/i18n';
import { useMap } from '@/core/store';
import { Button, cx, Icon, IconButton, MapPanel } from '@/ui';
import { utcClock } from './inspector';
import { useSetting } from '@/core/settings';
import { useAircraft, useAircraftByHex, useBudget } from './logic';
import { displayName, setFollow, tooLargeText, useAirUi, zoomIntoRange } from './state';

export default function AviationOverlay() {
  const t = useT();
  // Einheit und Ausschnitt lösen das Neuzeichnen aus; den Text bildet `tooLargeText` aus denselben Werten
  useSetting('map.units');
  useMap((s) => s.bbox);
  const view = useAircraft({ inView: true });
  const budget = useBudget();
  const followHex = useAirUi((s) => s.follow);
  const followed = useAircraftByHex(followHex);
  const note = view.note ? t.bi(view.note) : '';

  let banner: { tone: 'warn' | 'critical' | 'info'; icon: typeof Plane; title: string; text: string; action?: { label: string; run: () => void } } | null = null;
  if (view.status === 'too-large') {
    banner = { tone: 'warn', icon: ZoomIn, title: t('Ausschnitt zu groß', 'View too large'), text: tooLargeText(budget.provider), action: { label: t('Hineinzoomen', 'Zoom in'), run: () => zoomIntoRange(budget.provider) } };
  } else if (view.status === 'quota') banner = { tone: 'critical', icon: CircleGauge, title: t('Tageskontingent verbraucht', 'Daily quota used up'), text: note };
  else if (view.status === 'error') banner = { tone: 'critical', icon: CircleAlert, title: t('Abruf fehlgeschlagen', 'Request failed'), text: `${note}${view.fetchedAt ? ` ${t(`Letzter Stand: ${utcClock(view.fetchedAt)}.`, `Last state: ${utcClock(view.fetchedAt)}.`)}` : ''}` };
  else if (view.status === 'blocked') banner = { tone: 'critical', icon: CircleAlert, title: t('Quelle gesperrt', 'Source blocked'), text: note };
  else if (view.status === 'rate-limited') banner = { tone: 'warn', icon: CircleGauge, title: t('Pause des Anbieters', 'Provider pause'), text: note };
  else if (view.status === 'empty') banner = { tone: 'info', icon: Plane, title: t('Keine Flugzeuge', 'No aircraft'), text: note };

  if (!banner && !followHex) return null;
  return (
    <div className="av-hud">
      {banner && (
        <MapPanel className={cx('av-hud-banner', `is-${banner.tone}`)} label={banner.title}>
          <Icon icon={banner.icon} />
          <div className="av-hud-text" role="status" data-av="map-banner" data-status={view.status}>
            <strong>{banner.title}</strong>
            <span>{banner.text}</span>
          </div>
          {banner.action && <Button size="sm" variant="primary" icon={ZoomIn} onClick={banner.action.run}>{banner.action.label}</Button>}
        </MapPanel>
      )}
      {followHex && (
        <MapPanel className="av-hud-follow" label={t('Folgen', 'Following')}>
          <Icon icon={LocateFixed} size="sm" />
          <span data-av="map-follow">{t('Karte folgt', 'Map follows')} <b>{followed ? displayName(followed) : followHex.toUpperCase()}</b>{!followed && ` · ${t('nicht im Empfang', 'not received')}`}</span>
          <IconButton size="sm" icon={X} label={t('Folgen beenden', 'Stop following')} onClick={() => setFollow(null)} />
        </MapPanel>
      )}
    </div>
  );
}
