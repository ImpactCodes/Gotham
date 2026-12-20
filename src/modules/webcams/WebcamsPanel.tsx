/**
 * Panel `webcams` im Dashboard: Regionen-Reiter, Stadtfilter und Kachelraster. Region und Stadt folgen `cams.region`
 * (`filters.ts`); im Operations-Fenster gelten sie nur dort, das Layout CITY kann so die gewählte Stadt vorgeben.
 */
import './webcams.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Grid2x2, Grid3x3, LayoutGrid, LoaderCircle, Star } from 'lucide-react';
import { useT } from '@/core/i18n';
import { setCustom, useCustom } from '@/core/settings';
import { useCombo } from '@/core/shortcuts';
import { openView } from '@/core/store';
import { HeaderSlot, usePanelFrame } from '@/shell/slots';
import { Button, cx, EmptyState, Icon, IconButton, LoadingState, Segmented, Select, Tooltip } from '@/ui';
import { ChipStrip } from '@/modules/tv/media';
import { CamDialogs } from './CamDialogs';
import { CameraTile } from './CameraTile';
import { WindyCourtesy } from './Credit';
import { ALL_CITIES, useCameraFilter, useCamFilter } from './filters';
import { useCameras } from './logic';
import { isRegion } from './regions';
import { SourceNotice } from './SourceNotice';
import { useCameraFavorites } from './state';

const CHUNK = 48;
type Mode = 'grid' | 'live';

export default function WebcamsPanel() {
  const t = useT();
  const { cameras, errors, sources, loading } = useCameras();
  const favorites = useCameraFavorites();
  const { region, city, setRegion, setCity, showAll } = useCamFilter(cameras, favorites);
  const mode = useCustom<Mode>('cams.panelMode', 'grid');
  const { shown, regions, cities } = useCameraFilter(cameras, favorites, region, city);
  const [limit, setLimit] = useState(CHUNK);
  const scroller = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLDivElement>(null);
  const wallKeys = useCombo('view.cameras');

  usePanelFrame({ count: shown.length });
  // Windy verlangt die Pflichtzeile, sobald eine Windy-Kamera zu sehen ist
  const windyShown = useMemo(() => shown.some((c) => c.sourceId === 'windy'), [shown]);

  useEffect(() => { setLimit(CHUNK); scroller.current?.scrollTo({ top: 0 }); }, [region, city, mode]);
  // Weitere Kacheln erst, wenn das Ende des Rasters in Sicht kommt
  useEffect(() => {
    const el = more.current;
    if (!el || limit >= shown.length) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) setLimit((n) => n + CHUNK); }, { root: scroller.current, rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [limit, shown.length]);

  return (
    <div className="cam-panel" data-cam-region={region} data-cam-city={city === ALL_CITIES ? undefined : city}>
      <HeaderSlot place="meta">{loading && <Tooltip content={t('Kameralisten werden geladen', 'Loading camera lists')}><span className="cam-meta" role="status" aria-label={t('Kameralisten werden geladen', 'Loading camera lists')}><Icon icon={LoaderCircle} size="sm" className="ui-spin" /></span></Tooltip>}</HeaderSlot>
      <HeaderSlot>
        <Select className="cam-city" size="sm" label={t('Stadt', 'City')} value={city} options={cities} onChange={setCity} />
        <Segmented
          size="sm" iconOnly label={t('Darstellung', 'Display')} value={mode} onChange={(m) => setCustom('cams.panelMode', m)}
          options={[
            { value: 'grid', label: t('Übersicht: viele kleine Kacheln', 'Overview: many small tiles'), icon: Grid3x3 },
            { value: 'live', label: t('Groß: Livebilder laufen in der Kachel', 'Large: live pictures play in the tile'), icon: Grid2x2 },
          ]}
        />
        <IconButton icon={LayoutGrid} label={t('Kamerawand öffnen', 'Open camera wall')} shortcut={wallKeys} onClick={() => openView('cameras')} />
      </HeaderSlot>

      <ChipStrip
        className="cam-strip" label={t('Region', 'Region')} tone="critical" value={region} onChange={(id) => { if (isRegion(id)) setRegion(id); }}
        items={regions.map((r) => (r.id === 'fav' ? { ...r, icon: Star } : r))}
      />
      <SourceNotice errors={errors} sources={sources} />
      <div ref={scroller} className="cam-scroll">
        {shown.length === 0 ? (
          loading ? (
            <LoadingState compact title={city === ALL_CITIES ? t('Kameralisten werden geladen', 'Loading camera lists') : t(`Kameras für ${city} werden geladen`, `Loading cameras for ${city}`)} />
          ) : region === 'fav' && city === ALL_CITIES ? (
            <EmptyState compact icon={Star} title={t('Noch keine Favoriten', 'No favourites yet')} detail={t('Der Stern im Kamerafenster oder im Kontextmenü merkt eine Kamera vor.', 'The star in the camera window or context menu bookmarks a camera.')} />
          ) : (
            <EmptyState
              compact
              title={city === ALL_CITIES ? t('Keine Kamera in dieser Auswahl', 'No camera in this selection') : t(`Keine Kamera in ${city}`, `No camera in ${city}`)}
              detail={city === ALL_CITIES ? undefined : t('Für diese Stadt ist in der gewählten Region gerade keine Kamera geladen.', 'No camera is currently loaded for this city in the selected region.')}
              actions={city === ALL_CITIES
                ? <Button size="sm" onClick={showAll}>{t('Alle Regionen zeigen', 'Show all regions')}</Button>
                : <Button size="sm" onClick={() => setCity(ALL_CITIES)}>{t('Alle Städte zeigen', 'Show all cities')}</Button>}
            />
          )
        ) : (
          <div className={cx('cam-grid', `is-${mode}`)} role="list" aria-label={t('Kameras', 'Cameras')}>
            {shown.slice(0, limit).map((c) => <div role="listitem" key={c.id}><CameraTile camera={c} favorite={favorites.has(c.id)} live={mode === 'live'} /></div>)}
          </div>
        )}
        {limit < shown.length && <div ref={more} className="cam-more">{t(`${shown.length - limit} weitere`, `${shown.length - limit} more`)}</div>}
      </div>
      {windyShown && <div className="cam-panel-foot"><WindyCourtesy /></div>}
      <CamDialogs />
    </div>
  );
}
