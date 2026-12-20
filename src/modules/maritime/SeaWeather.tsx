/**
 * Seewetter: Seegang (signifikante Wellenhöhe, mittlere Wellenrichtung) an den 18 festen Punkten der Logik, ein Abruf je Stunde
 * (Open-Meteo Marine). Das sind Modellwerte, keine Messungen, und so sind sie gekennzeichnet. Punkte, für die das Modell
 * nichts liefert (an Land), werden gezählt und nicht geschätzt.
 */
import { useCallback, useEffect, useState } from 'react';
import { Crosshair, RefreshCw, Waves } from 'lucide-react';
import { bus } from '@/core/bus';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { failLabel, isAbort, toSourceError, type SourceError } from '@/core/source';
import { useMap } from '@/core/store';
import { cx, EmptyState, ErrorState, IconButton, LoadingState } from '@/ui';
import { utcStamp } from '../aviation/inspector';
import { SEA_POINTS, seaStates, type SeaState } from './logic';

const SOURCE_ID = 'open-meteo-marine';
const DIRS_DE = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
const DIRS_EN = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compass = (deg: number, en: boolean) => (en ? DIRS_EN : DIRS_DE)[Math.round(((deg % 360) + 360) % 360 / 45) % 8];

interface Loaded { states: SeaState[]; missing: number; fetchedAt: number; stale: boolean }

export function SeaWeather() {
  const t = useT();
  const en = t.locale !== 'de-DE';
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<SourceError | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    seaStates(controller.signal).then(
      (r) => { setData({ states: r.states, missing: r.missing, fetchedAt: r.result.fetchedAt, stale: r.result.stale }); setError(null); setLoading(false); },
      (e) => { if (isAbort(e)) return; setError(toSourceError(e, SOURCE_ID)); setLoading(false); },
    );
    return () => controller.abort();
  }, [tick]);

  const src = registry.sources.get(SOURCE_ID);
  const order = new Map(SEA_POINTS.map((p, i) => [p.id, i]));
  const rows = data ? [...data.states].sort((a, b) => (order.get(a.areaId) ?? 99) - (order.get(b.areaId) ?? 99)) : [];
  const max = Math.max(1, ...rows.map((r) => r.waveHeightM ?? 0));
  const validAt = rows.find((r) => r.validAt != null)?.validAt ?? null;

  let body: React.ReactNode;
  if (!data && loading) body = <LoadingState title={t('Seegang wird geladen', 'Loading sea state')} detail="Open-Meteo Marine" />;
  else if (!data && error) body = <div data-sea="weather-error" className="sea-fill"><ErrorState title={t('Abruf fehlgeschlagen', 'Request failed')} detail={`${failLabel(error.kind)}: ${error.message}`} onRetry={refresh} /></div>;
  else if (!rows.length) body = <EmptyState icon={Waves} title={t('Kein Modellwert', 'No model value')} detail={t(`Das Modell liefert für keinen der ${SEA_POINTS.length} Punkte einen Wert.`, `The model returns no value for any of the ${SEA_POINTS.length} points.`)} />;
  else {
    body = (
      <table className="sea-wx" aria-label={t('Seegang an festen Punkten', 'Sea state at fixed points')}>
        <thead>
          <tr><th scope="col">{t('Seegebiet', 'Sea area')}</th><th scope="col" className="is-num">{t('Welle', 'Wave')}</th><th scope="col" aria-hidden /><th scope="col">{t('aus', 'from')}</th><th scope="col" /></tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.areaId} data-area={s.areaId}>
              <th scope="row" title={`${s.lat.toFixed(2)}° N, ${s.lon.toFixed(2)}° ${t('O', 'E')}${s.gridLat != null && s.gridLon != null ? ` · ${t('Gitterpunkt', 'grid point')} ${s.gridLat.toFixed(2)}° N, ${s.gridLon.toFixed(2)}°` : ''}`}>{t.bi(s.name)}</th>
              <td className={cx('is-num', (s.waveHeightM ?? 0) >= 2.5 && 'is-high')}>{s.waveHeightM == null ? '–' : `${fmtNum(s.waveHeightM, 1)} m`}</td>
              <td className="sea-wx-bar" aria-hidden><i style={{ width: `${((s.waveHeightM ?? 0) / max) * 100}%` }} /></td>
              <td>{s.waveDirectionDeg == null ? '–' : <>{compass(s.waveDirectionDeg, en)} <small>{Math.round(s.waveDirectionDeg)}°</small></>}</td>
              <td className="sea-wx-go"><IconButton size="sm" icon={Crosshair} label={t(`${t.bi(s.name)} auf der Karte zeigen`, `Show ${t.bi(s.name)} on the map`)} onClick={() => bus.emit('map:flyTo', { lon: s.lon, lat: s.lat, zoom: Math.max(8, useMap.getState().zoom) })} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return (
    <div className="sea-weather" data-sea="weather" data-status={!data && loading ? 'loading' : !data && error ? 'error' : rows.length ? 'ok' : 'empty'}>
      <div className="sea-wx-head">
        <span className="sea-model">{t('MODELLWERTE', 'MODEL VALUES')}</span>
        <span>{t('Signifikante Wellenhöhe und mittlere Wellenrichtung, keine Messung', 'Significant wave height and mean wave direction, not a measurement')}</span>
        <span className="ui-spacer" />
        <IconButton size="sm" icon={RefreshCw} loading={loading} label={t('Seegang neu abrufen', 'Reload sea state')} onClick={refresh} />
      </div>
      <div className="sea-wx-body">{body}</div>
      {data && error && <p className="sea-src is-warn" role="alert">{t('Neuer Abruf fehlgeschlagen', 'New request failed')} ({failLabel(error.kind)}). {t('Gezeigt wird der letzte Stand.', 'The last state is shown.')}</p>}
      <p className="sea-src" data-sea="weather-source">
        {src?.name ?? 'Open-Meteo Marine'}{src?.license ? ` (${src.license})` : ''}
        {validAt ? ` · ${t('gültig für', 'valid for')} ${utcStamp(validAt)}` : ''}
        {data ? ` · ${t('Abruf', 'fetched')} ${utcStamp(data.fetchedAt)}` : ''}{data?.stale ? ` · ${t('veraltet', 'stale')}` : ''}
        {data && data.missing > 0 ? ` · ${t(`${data.missing} von ${SEA_POINTS.length} Punkten ohne Modellwert (im Modell an Land)`, `${data.missing} of ${SEA_POINTS.length} points without a model value (on land in the model)`)}` : ''}
      </p>
    </div>
  );
}
