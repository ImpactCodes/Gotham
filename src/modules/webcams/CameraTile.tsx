/**
 * Kachel einer Kamera im Raster: oben das Bild (oder ein Platzhalter), darunter Name, Art und Quelle. Nichts liegt über dem Bild,
 * weil Anbieter wie foto-webcam.eu das unbeschnittene, unverdeckte Bild verlangen. Klick auf die Beschriftung öffnet das
 * Detailfenster; bei Kameras mit Auflage (`display.clickTo`) öffnet ein Klick auf das Bild die Kameraseite des Anbieters.
 * Gibt es das Livevideo nur beim Anbieter (SkylineWebcams), steht unter dem Bild ein gut sichtbarer Knopf „Live ansehen“.
 */
import { memo } from 'react';
import { Maximize2, Star } from 'lucide-react';
import { useT } from '@/core/i18n';
import { cx, Icon, menuTrigger, Tooltip } from '@/ui';
import { CameraMedia } from './CameraMedia';
import { statusInfo, StatusDot } from './CamStatus';
import { cameraCredit, Credit, hasCredit, liveElsewhere, LiveLink, sourceDisplay } from './Credit';
import type { CameraView } from './logic';
import { cameraMenu } from './menu';
import { cityName, KIND } from './regions';
import { beginCameraDrag, openCamera } from './state';
import { AudioMark, audioOf } from './YoutubeControls';

export interface CameraTileProps {
  camera: CameraView;
  favorite: boolean;
  /** Große Kachel: Livevideo läuft in der Kachel, sobald sie sichtbar und groß genug ist */
  live?: boolean;
}

export const CameraTile = memo(function CameraTile({ camera, favorite, live }: CameraTileProps) {
  const t = useT();
  const info = statusInfo(t, camera);
  const status = info.label;
  const city = cityName(camera.city);
  const place = [city, camera.country].filter(Boolean).join(' · ');
  const liveAt = !!liveElsewhere(camera);
  const credited = hasCredit(camera.display) && !liveAt;
  // YouTube: Art „Live“ und Quelle „YouTube · Kanal“ als Link
  const ytCredit = !credited && camera.embed === 'youtube' ? cameraCredit(camera) : undefined;
  const audio = audioOf(camera);
  const sound = audio === 'yes' ? t(', mit Ton', ', with sound') : audio === 'maybe' ? t(', Ton möglich', ', sound possible') : audio === 'no' ? t(', ohne Ton', ', no sound') : '';
  const open = () => openCamera(camera.id);
  return (
    <div
      className={cx('cam-tile', live && 'is-live', credited && 'is-credited')} role="button" tabIndex={0} data-cam={camera.id} data-cam-status={camera.status}
      aria-label={t(`${camera.name}, ${place || 'Ort unbekannt'}, ${status}${sound}. Eingabetaste öffnet die Kamera.`, `${camera.name}, ${place || 'location unknown'}, ${status}${sound}. Enter opens the camera.`)}
      onClick={(e) => { if (!(e.target as HTMLElement).closest('button,iframe,[role=link]')) open(); }}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); } }}
      onPointerDown={(e) => beginCameraDrag(e, camera.id, camera.name)}
      {...menuTrigger(() => cameraMenu(camera, favorite))}
    >
      <CameraMedia camera={camera} size={live ? 'cell' : 'tile'} fit={live ? 'contain' : 'cover'} live />
      <div className="cam-tile-cap">
        <Tooltip content={`${status}: ${info.tip}`}><StatusDot info={info} /></Tooltip>
        <span className="cam-tile-name ui-truncate">{camera.name}</span>
        {city && !camera.name.toLowerCase().includes(city.toLowerCase()) && <span className="cam-tile-city ui-truncate">{city}</span>}
        <AudioMark camera={camera} />
        {favorite && <span className="cam-tile-fav" role="img" aria-label={t('Favorit', 'Favourite')}><Icon icon={Star} size="sm" /></span>}
        {live && (
          <Tooltip content={t('Kamera öffnen', 'Open camera')}>
            <button type="button" className="cam-tile-open" aria-label={t(`${camera.name} öffnen`, `Open ${camera.name}`)} onClick={open}><Icon icon={Maximize2} size="sm" /></button>
          </Tooltip>
        )}
      </div>
      <div className="cam-tile-src">
        {liveAt ? (
          <>
            <span className={cx('cam-kind is-inline', `is-${camera.kind}`)}>{t.bi(KIND[camera.kind].short)}</span>
            <Credit display={sourceDisplay(camera)} label={false} className="cam-tile-op" />
            <LiveLink camera={camera} compact />
          </>
        ) : credited ? <Credit display={camera.display} short label={false} /> : (
          <>
            <span className={cx('cam-kind is-inline', `is-${camera.kind}`)}>{t.bi(KIND[camera.kind].short)}</span>
            {ytCredit ? <Credit display={ytCredit} label={false} className="cam-tile-op" />
              : <span className="cam-tile-op ui-truncate">{camera.operator || t('Betreiber unbekannt', 'Operator unknown')}</span>}
          </>
        )}
      </div>
    </div>
  );
});
