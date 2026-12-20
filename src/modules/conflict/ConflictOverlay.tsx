/**
 * Hinweis auf der Karte des Konfliktmonitors: Welche Darstellung gerade zu sehen ist (Konfliktzonen aus Wikidata,
 * UCDP-Ereignisse je Provinz zusammengefasst) und wie alt die Forschungsdaten sind. Nur sichtbar, wenn eine der
 * beiden Ebenen eingeschaltet ist.
 */
import './conflict.css';
import { Hourglass } from 'lucide-react';
import { fmtDate, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { useLayer } from '@/core/layer-runtime';
import { useSetting } from '@/core/settings';
import { Icon, MapPanel } from '@/ui';
import { useConflictList } from './state';

export default function ConflictOverlay() {
  const t = useT();
  const active = useSetting('map.activeLayers');
  const regions = useLayer('conflict-regions');
  const zones = useLayer('conflict-zones');
  const ucdp = useConflictList((s) => s.list?.ucdp ?? null);
  const regionsOn = active.includes('conflict-regions');
  const zonesOn = active.includes('conflict-zones');
  if (!regionsOn && !zonesOn) return null;
  return (
    <div className="cf-hud">
      <MapPanel className="cf-hud-note" label={t('Hinweis zur Darstellung', 'Note on the display')}>
        <Icon icon={Hourglass} size="sm" />
        <span data-cf="map-note">
          {regionsOn && (
            <>
              <b>{t('Konfliktregionen', 'Conflict regions')}</b>{' '}
              <span className="is-research">{t('UCDP-Forschungsdaten, je Provinz zusammengefasst', 'UCDP research data, aggregated per province')}{ucdp?.coversTo ? `, ${t('bis', 'to')} ${fmtDate(ucdp.coversTo)}` : ''} ({t('zeitversetzt', 'delayed')})</span>
              {regions.status === 'ok' && ` · ${fmtNum(regions.visible)}/${fmtNum(regions.total)}`}
            </>
          )}
          {regionsOn && zonesOn && ' · '}
          {zonesOn && <><b>{t('Konfliktzonen', 'Conflict zones')}</b> Wikidata{zones.status === 'ok' && ` · ${fmtNum(zones.visible)}/${fmtNum(zones.total)}`}</>}
        </span>
      </MapPanel>
    </div>
  );
}
