/**
 * Reiter „Medien“: deutsche Fernsehsender und öffentliche Webcams im Gebiet. Der Player ist der unveränderte Live-TV-Player
 * des TV-Moduls; die Senderknöpfe hier wählen nur einen deutschen Sender aus. Kamerakacheln kommen aus dem Webcam-Modul.
 */
import '@/modules/webcams/webcams.css';
import { useMemo } from 'react';
import { Camera, ExternalLink, LayoutGrid } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { openView } from '@/core/store';
import { Button, cx, EmptyState, Icon, LoadingState, Tooltip } from '@/ui';
import { CHANNELS } from '@/modules/tv/logic';
import { selectChannel } from '@/modules/tv/state';
import TvPanel from '@/modules/tv/TvPanel';
import { CameraTile } from '@/modules/webcams/CameraTile';
import { WindyCourtesy } from '@/modules/webcams/Credit';
import { useCameras } from '@/modules/webcams/logic';
import { cityName, PRIORITY_DE } from '@/modules/webcams/regions';
import { useCameraFavorites } from '@/modules/webcams/state';
import type { Region } from './regions';

const GERMAN = CHANNELS.filter((c) => c.group === 'de');
const MAX_CAMS = 60;

function Channels() {
  const t = useT();
  const current = useSetting('tv.channel');
  return (
    <section className="de-block" data-de="tv">
      <header className="de-block-head"><h4>{t('Deutsche Sender', 'German channels')}</h4><span className="de-count">{t('Live-TV', 'Live TV')}</span></header>
      <div className="de-channels" role="group" aria-label={t('Deutsche Sender', 'German channels')}>
        {GERMAN.map((c) => (
          <Tooltip key={c.id} content={c.playback === 'external' ? t(`${c.name}: nur auf der Seite des Senders`, `${c.name}: on the broadcaster's site only`) : `${c.name} · ${c.publisher}`}>
            <button type="button" className={cx('de-channel', c.playback === 'external' && 'is-external')} aria-pressed={current === c.id} onClick={() => selectChannel(c.id)}>
              {c.name}{c.playback === 'external' && <Icon icon={ExternalLink} size="sm" />}
            </button>
          </Tooltip>
        ))}
      </div>
      <div className="de-tv"><TvPanel /></div>
      <p className="de-note">{t('Gleicher Player wie Live-TV (startet stumm); der gewählte Sender gilt auch dort. Alle Sender stehen im Live-TV.', 'Same player as Live TV (starts muted); the selected channel applies there too. All channels are in Live TV.')}</p>
    </section>
  );
}

function Cams({ region }: { region: Region }) {
  const t = useT();
  const filter = useMemo(() => (region.id === 'de' ? { country: 'DE' } : { country: 'DE', bbox: region.bbox }), [region]);
  const { cameras, loading } = useCameras(filter);
  const favorites = useCameraFavorites();
  const sorted = useMemo(() => {
    const prio = (c: { city?: string }) => { const i = PRIORITY_DE.indexOf(cityName(c.city)); return i < 0 ? PRIORITY_DE.length : i; };
    return [...cameras].sort((a, b) => Number(favorites.has(b.id)) - Number(favorites.has(a.id)) || prio(a) - prio(b) || a.name.localeCompare(b.name, 'de'));
  }, [cameras, favorites]);
  return (
    <section className="de-block" data-de="cams">
      <header className="de-block-head">
        <h4>{t('Öffentliche Webcams', 'Public webcams')}</h4>
        <span className="de-count"><b>{fmtNum(cameras.length)}</b> {t(`in ${t.bi(region.short)}`, `in ${t.bi(region.short)}`)}</span>
        <span className="ui-spacer" />
        <Button size="sm" variant="ghost" icon={LayoutGrid} onClick={() => openView('cameras')}>{t('Kamerawand', 'Camera wall')}</Button>
      </header>
      {loading && !cameras.length ? <LoadingState compact title={t('Kameralisten werden geladen', 'Loading camera lists')} />
        : !cameras.length ? <EmptyState compact icon={Camera} title={t('Keine Kamera im Gebiet', 'No camera in this area')} detail={t(`Die geprüfte Liste enthält keine öffentliche Kamera in ${t.bi(region)}.`, `The checked list contains no public camera in ${t.bi(region)}.`)} />
        : (
          <>
            <div className="cam-grid is-grid de-cams" role="list" aria-label={t('Kameras', 'Cameras')}>
              {sorted.slice(0, MAX_CAMS).map((c) => <div role="listitem" key={c.id}><CameraTile camera={c} favorite={favorites.has(c.id)} /></div>)}
            </div>
            {sorted.length > MAX_CAMS && <p className="de-note">{t(`${fmtNum(sorted.length - MAX_CAMS)} weitere in der Kamerawand.`, `${fmtNum(sorted.length - MAX_CAMS)} more in the camera wall.`)}</p>}
            {sorted.slice(0, MAX_CAMS).some((c) => c.sourceId === 'windy') && <p className="de-note"><WindyCourtesy /></p>}
          </>
        )}
    </section>
  );
}

export function MediaTab({ region }: { region: Region }) {
  return (
    <div className="de-scroll" data-de="media">
      <Channels />
      <Cams region={region} />
    </div>
  );
}
