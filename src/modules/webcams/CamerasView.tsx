/** Ansicht `cameras` (LIVE CAMERAS): links alle Kameras als filterbare Tabelle, rechts die Kamerawand. */
import './webcams.css';
import { useMemo, useRef, useState } from 'react';
import { Cctv, KeyRound, Plus, RefreshCw, Star } from 'lucide-react';
import { fmtAgo, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { setCustom, useCustom, useSetting } from '@/core/settings';
import { failLabel, useSource } from '@/core/source';
import { useUi } from '@/core/store';
import { Button, cx, DataTable, Icon, Popover, Select, Split, Tooltip, useNow, type DataColumn, type TableLayout } from '@/ui';
import { ChipStrip } from '@/modules/tv/media';
import { CamDialogs } from './CamDialogs';
import { CameraWall } from './CameraWall';
import { reachableWithoutTime, statusInfo, StatusDot } from './CamStatus';
import { useCameraFilter, useCamFilter } from './filters';
import { WindyCourtesy } from './Credit';
import { analysisPermission, loadGroup, OPEN_PROVIDERS, useCameras, useCatalog, type CameraGroup, type CameraView, type ProviderState } from './logic';
import { cameraMenu } from './menu';
import { cityName, isRegion, KIND, STATUS_COLOR } from './regions';
import { GROUP_NAME, providerName } from './SourceNotice';
import { beginCameraDrag, openCamera, toggleCameraFavorite, useCameraFavorites, useCamUi } from './state';

export default function CamerasView() {
  const sizes = useUi((s) => s.panels.sizes);
  const own = sizes['cams/list'] !== undefined && sizes['cams/wall'] !== undefined ? { list: sizes['cams/list'], wall: sizes['cams/wall'] } : undefined;
  return (
    <div className="cams-view">
      <Split
        direction="row" sizes={own}
        items={[{ id: 'list', min: 340, share: 40, node: <CameraBrowser /> }, { id: 'wall', min: 380, share: 60, node: <CameraWall variant="view" /> }]}
        onSizes={(next) => useUi.getState().setPanels({ sizes: { ...useUi.getState().panels.sizes, 'cams/list': next.list, 'cams/wall': next.wall } })}
      />
      <CamDialogs />
    </div>
  );
}

const NO_LAYOUT: Partial<TableLayout> = {};

function CameraBrowser() {
  const t = useT();
  const now = useNow(60_000);
  const { cameras, errors, sources, loading } = useCameras();
  const favorites = useCameraFavorites();
  const { region, city, setRegion, setCity } = useCamFilter(cameras, favorites);
  const { shown, regions, cities } = useCameraFilter(cameras, favorites, region, city);
  const layout = useCustom<Partial<TableLayout>>('cams.table', NO_LAYOUT);
  const grants = useSetting('cv.analysisGrants'); // Spalte „Analyse“ folgt der eigenen Erlaubnis sofort

  const columns = useMemo((): DataColumn<CameraView>[] => [
    {
      id: 'fav', header: t('Fav.', 'Fav.'), type: 'enum', width: 46, align: 'center', hideable: false, searchable: false,
      value: (c) => (favorites.has(c.id) ? t('Favorit', 'Favourite') : t('kein Favorit', 'no favourite')),
      cell: (c) => {
        const on = favorites.has(c.id);
        return (
          <button type="button" className={cx('cam-star', on && 'is-on')} aria-pressed={on} aria-label={on ? t(`${c.name} aus Favoriten entfernen`, `Remove ${c.name} from favourites`) : t(`${c.name} als Favorit merken`, `Add ${c.name} to favourites`)} onClick={(e) => { e.stopPropagation(); toggleCameraFavorite(c.id, !on); }}>
            <Icon icon={Star} size="sm" />
          </button>
        );
      },
    },
    {
      // Erreichbare Standbilder ohne Aufnahmezeit (SkylineWebcams, hamburg-webcam.com) heißen hier wie in Kachel und Fenster
      id: 'status', header: t('Status', 'Status'), type: 'enum', width: 150, value: (c) => statusInfo(t, c, now).label,
      cell: (c) => {
        const info = statusInfo(t, c, now);
        return <Tooltip content={info.tip}><span className="cam-status"><StatusDot info={info} />{info.label}</span></Tooltip>;
      },
    },
    { id: 'city', header: t('Stadt', 'City'), value: (c) => cityName(c.city), width: 100 },
    { id: 'country', header: t('Land', 'Country'), type: 'enum', value: (c) => c.country ?? '', width: 62, mono: true, hidden: true },
    { id: 'kind', header: t('Art', 'Type'), type: 'enum', value: (c) => c.kind, format: (v) => t.bi(KIND[v as CameraView['kind']] ?? KIND.external), width: 90 },
    { id: 'operator', header: t('Betreiber', 'Operator'), value: (c) => c.operator, width: 170, hidden: true },
    {
      id: 'imageAt', header: t('Aufnahme', 'Captured'), type: 'time', value: (c) => c.shownImageAt ?? null, width: 104, mono: true, hidden: true,
      cell: (c) => (c.shownImageAt ? <Tooltip content={fmtDateTime(c.shownImageAt)}><span>{fmtAgo(c.shownImageAt, now)}</span></Tooltip> : <span className="ui-faint">–</span>),
    },
    {
      // Grundlage der Objekterkennung: Lizenz, eigene Erlaubnis (Einstellungen) oder gesperrt
      id: 'analysis', header: t('Analyse', 'Analysis'), type: 'enum', width: 130, hidden: true,
      value: (c) => {
        const p = analysisPermission(c);
        return p.basis === 'none' ? t('gesperrt', 'locked') : !p.allowed ? t('kein Bild', 'no picture') : p.basis === 'license' ? t('Lizenz', 'licence') : t('eigene Erlaubnis', 'own permission');
      },
    },
    { id: 'source', header: t('Quelle', 'Source'), type: 'enum', value: (c) => registry.sources.get(c.sourceId)?.name ?? c.sourceId, width: 150, hidden: true },
    { id: 'license', header: t('Lizenz', 'Licence'), value: (c) => c.license, width: 200, hidden: true },
    // Der Name steht zuletzt und nimmt den Rest: So bleiben die Spalten davor auch in schmalen Flächen bündig.
    { id: 'name', header: t('Kamera', 'Camera'), value: (c) => c.name, minWidth: 170, hideable: false },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t.locale, favorites, now, grants]);

  const onRowDrag = (e: React.PointerEvent) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row;
    const c = id && shown.find((x) => x.id === id);
    if (c && c.kind !== 'external') beginCameraDrag(e, c.id, c.name);
  };

  return (
    <div className="cam-browser">
      <div className="cam-browser-head">
        <Icon icon={Cctv} />
        <h1>{t('Live-Kameras', 'Live cameras')}</h1>
        <ChipStrip className="cam-strip" label={t('Region', 'Region')} tone="critical" value={region} onChange={(id) => { if (isRegion(id)) setRegion(id); }} items={regions.map((r) => (r.id === 'fav' ? { ...r, icon: Star } : r))} />
      </div>
      <div className="cam-browser-table" onPointerDown={onRowDrag}>
        <DataTable
          data={shown} columns={columns} getId={(c) => c.id} label={t('Kameras', 'Cameras')}
          loading={loading && !cameras.length} emptyText={region === 'fav' ? t('Noch keine Favoriten', 'No favourites yet') : t('Keine Kamera in dieser Auswahl', 'No camera in this selection')}
          onOpen={(c) => openCamera(c.id)} rowMenu={(c) => cameraMenu(c, favorites.has(c.id))} rowTone={(c) => STATUS_COLOR[reachableWithoutTime(c) ? 'still' : c.status]}
          layout={layout} onLayout={(l) => setCustom('cams.table', l)}
          toolbar={(
            <>
              <Select className="cam-city" size="sm" label={t('Stadt', 'City')} value={city} options={cities} onChange={setCity} />
              <Button size="sm" icon={Plus} onClick={() => useCamUi.setState({ own: {} })} data-cam="own-add">{t('Eigene Kamera', 'Own camera')}</Button>
            </>
          )}
          footer={<SourceLine errors={errors} sources={sources} />}
        />
      </div>
    </div>
  );
}

/** Woher die Liste stammt: je Quelle Anzahl und Zustand. Fehlt der Windy-Schlüssel, steht das hier. */
function SourceLine({ errors, sources }: { errors: ReturnType<typeof useCameras>['errors']; sources: ProviderState[] }) {
  const t = useT();
  const groups = useCatalog((s) => s.groups);
  const busy = useCatalog((s) => s.loading);
  const windy = useSource('windy');
  const windyMissing = !windy || windy.missingSecrets.length > 0;
  const order: CameraGroup[] = ['base', 'finland', 'london', 'windy'];
  const lists = windyMissing ? sources.filter((s) => s.group !== 'windyDe') : sources;
  return (
    <div className="cam-sources" data-cam="sources">
      <span className="ui-caps ui-faint">{t('Quellen', 'Sources')}</span>
      {order.map((g) => {
        const err = errors[g];
        const name = g === 'base' ? t('Geprüfte Liste und eigene', 'Verified list and own') : t.bi(GROUP_NAME[g]);
        if (g === 'windy' && windyMissing) {
          return <span key={g} className="cam-source">{name}: <button type="button" className="ui-link" onClick={() => useCamUi.setState({ windyKey: true })}><Icon icon={KeyRound} size="sm" />{t('Schlüssel fehlt, einrichten', 'key missing, set up')}</button></span>;
        }
        return (
          <span key={g} className={cx('cam-source', err && 'is-error')}>
            {name} <b>{fmtNum(groups[g].length)}</b>
            {busy[g] ? <span className="ui-faint"> · {t('lädt', 'loading')}</span>
              : err ? <Tooltip content={err.message}><span tabIndex={0}> · {failLabel(err.kind)}{g === 'finland' || g === 'london' ? t(', Grundauswahl', ', base selection') : ''}</span></Tooltip>
              : g === 'windy' ? <span className="ui-faint"> · {t('im Kartenausschnitt', 'in map view')}</span> : null}
          </span>
        );
      })}
      <ProviderLists sources={lists} />
      {!windyMissing && (groups.windy.length > 0 || groups.windyDe.length > 0) && <WindyCourtesy />}
    </div>
  );
}

/** Weitere Kameralisten (foto-webcam.eu, offene Behördenlisten, beliebteste Windy-Kameras): Summe in der Zeile, Einzelheiten im Popover. */
function ProviderLists({ sources }: { sources: ProviderState[] }) {
  const t = useT();
  const now = useNow(30_000);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const total = sources.reduce((n, s) => n + s.count, 0);
  const failed = sources.filter((s) => s.error).length;
  const loading = sources.filter((s) => s.loading).length;
  const eager = new Set(OPEN_PROVIDERS.filter((p) => p.eager).map((p) => p.group as string));
  const reload = (s: ProviderState) => { void loadGroup(s.group).catch(() => undefined); };
  return (
    <span className={cx('cam-source', failed > 0 && 'is-error')} data-cam="provider-lists">
      <button ref={button} type="button" className="ui-link" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {t(`Weitere Listen (${sources.length})`, `More lists (${sources.length})`)}
      </button>{' '}
      <b>{fmtNum(total)}</b>
      {loading > 0 ? <span className="ui-faint"> · {t(`${loading} lädt`, `${loading} loading`)}</span>
        : failed > 0 ? <span> · {t(`${failed} nicht abrufbar`, `${failed} not available`)}</span> : null}
      {open && (
        <Popover anchor={() => button.current} onClose={() => setOpen(false)} placement="top-start" label={t('Weitere Kameralisten', 'More camera lists')} className="cam-lists-pop">
          <table className="cam-lists">
            <thead>
              <tr><th scope="col">{t('Liste', 'List')}</th><th scope="col" className="is-num">{t('Kameras', 'Cameras')}</th><th scope="col">{t('Stand', 'State')}</th><th scope="col"><span className="ui-sr">{t('Aktion', 'Action')}</span></th></tr>
            </thead>
            <tbody>
              {sources.map((s) => {
                const state = s.loading ? t('lädt …', 'loading …')
                  : s.error ? `${failLabel(s.error.kind)}${s.loadedAt ? t(', letzter Stand', ', last state') : t(', Grundauswahl', ', base selection')}`
                  : s.loadedAt ? t(`abgerufen ${fmtAgo(s.loadedAt, now)}`, `fetched ${fmtAgo(s.loadedAt, now)}`)
                  : eager.has(s.group) || s.group === 'windyDe' ? t('noch nicht geladen', 'not loaded yet')
                  : t('Grundauswahl; ganze Liste ab Zoom 4 auf der Karte', 'base selection; full list from zoom 4 on the map');
                return (
                  <tr key={s.group} className={cx(s.error && 'is-error')} data-list={s.group}>
                    <td>{providerName(s)}</td>
                    <td className="is-num ui-mono">{fmtNum(s.count)}</td>
                    <td>{s.error ? <Tooltip content={s.error.message}><span tabIndex={0}>{state}</span></Tooltip> : state}</td>
                    <td>
                      <Button size="sm" variant="ghost" icon={RefreshCw} loading={s.loading} onClick={() => reload(s)}>
                        {s.loadedAt ? t('Neu laden', 'Reload') : t('Laden', 'Load')}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="cam-lists-note">
            {t('Große Behördenlisten lädt die App erst, wenn die Karte sie ab Zoom 4 berührt; bis dahin gilt ihre geprüfte Grundauswahl. „Laden“ holt eine Liste sofort.',
              'Large authority lists are loaded once the map touches them at zoom 4 or more; until then their verified base selection applies. “Load” fetches a list right away.')}
          </p>
        </Popover>
      )}
    </span>
  );
}
