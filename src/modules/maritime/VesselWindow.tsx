/**
 * Fenster `vessel` (Vessel Inspector, Anforderung 15): schwarz, kompakt, zweispaltiges Raster mit grünen Monospace-Werten,
 * wie der Aircraft Inspector. Die Felder und ihre Reihenfolge kommen aus `inspectorFields` der Logik; fehlende Werte erscheinen
 * als „–". Abgeleitetes (Flaggenstaat aus der MMSI, gedeuteter Zielhafen) und Geschätztes (fortgeschriebene oder veraltete
 * Position) sind gekennzeichnet. Nur native Daten: Aus der eingebetteten Karte liest die App nichts.
 */
import './maritime.css';
import { useEffect, useMemo } from 'react';
import { Copy, Crosshair, FolderPlus, MoreHorizontal, RefreshCw, Route, TrendingUp } from 'lucide-react';
import { fmtCoord, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { openMenu, toast, useSelection } from '@/core/store';
import type { GeoItem } from '@/core/types';
import { Badge, Button, Chart, cx, EmptyState, IconButton, LoadingState, tokenColor, useNow, useThemeVersion, type ChartOption } from '@/ui';
import { Block, durationText, hideTrack, Notes, showTrack, TelemetryCells, trackLine, useMapTrack, utcClock, type Cell } from '../aviation/inspector';
import {
  CATEGORY_LABEL, distanceText, ESTIMATE_AFTER_SEC, estimatePosition, inspectorFields, ktToKmh, useVesselDetail,
  type InspectorField, type Vessel,
} from './logic';
import { displayName, mmsiOf, vesselGeoItem, vesselToCase, zoomToVessel } from './state';

/** Lücke im gespeicherten Verlauf, ab der die Linie unterbrochen wird */
const GAP_MS = 60 * 60_000;
const WIDE: ReadonlySet<InspectorField['key']> = new Set(['name', 'type', 'flag', 'destination', 'eta', 'lastPosition', 'source']);
const TEXT: ReadonlySet<InspectorField['key']> = new Set(['name', 'type', 'navStatus', 'destination', 'source', 'positionAccuracy', 'fixType']);

function SpeedChart({ points, units }: { points: { at: number; sogKt: number | null }[]; units: 'metric' | 'nautical' | 'imperial' }) {
  const t = useT();
  const theme = useThemeVersion();
  const metric = units === 'metric';
  const unit = metric ? 'km/h' : 'kn';
  const data = useMemo(() => {
    const out: [number, number | null][] = [];
    points.forEach((p, i) => {
      if (i && p.at - points[i - 1].at > GAP_MS) out.push([p.at - 1, null]);
      out.push([p.at, p.sogKt == null ? null : Math.round((metric ? ktToKmh(p.sogKt) : p.sogKt) * 10) / 10]);
    });
    return out;
  }, [points, metric]);
  const color = useMemo(() => tokenColor('--telemetry'), [theme]);
  const option = useMemo((): ChartOption => ({
    grid: { left: 4, right: 8, top: 8, bottom: 2, containLabel: true },
    xAxis: { type: 'time', axisLabel: { hideOverlap: true, formatter: (v: number) => new Date(v).toISOString().slice(11, 16) }, splitNumber: 4 },
    yAxis: { type: 'value', min: 0, splitNumber: 2, axisLabel: { formatter: (v: number) => fmtNum(v) } },
    tooltip: { trigger: 'axis', valueFormatter: (v: unknown) => (typeof v === 'number' ? `${fmtNum(v, 1)} ${unit}` : '–') },
    series: [{ type: 'line', data, connectNulls: false, showSymbol: data.length < 3, symbolSize: 4, lineStyle: { width: 1.5, color }, itemStyle: { color }, areaStyle: { color, opacity: 0.12 } }],
  }), [data, unit, color]);
  return (
    <div className="sea-profile" data-sea="profile">
      <p className="sea-profile-cap">{t('Fahrt über Grund', 'Speed over ground')} <span>{unit} · UTC</span></p>
      <Chart option={option} height={84} label={t('Fahrt über Grund über die Zeit', 'Speed over ground over time')} />
    </div>
  );
}

function Inspector({ mmsi, snapshot }: { mmsi: string; snapshot?: GeoItem }) {
  const t = useT();
  const now = useNow(1000);
  const units = useSetting('map.units');
  const { detail, loading, refresh } = useVesselDetail(mmsi);
  const live: Vessel | null = detail?.live ?? null;
  const owner = `sea:${mmsi}`;
  const trackOn = useMapTrack((s) => s.owner === owner);
  const en = t.locale !== 'de-DE';

  const name = live ? displayName(live) : detail?.static?.name ?? (typeof snapshot?.title === 'string' ? snapshot.title : `MMSI ${mmsi}`);
  const track = detail?.track ?? [];

  // Auf der Karte als gewählt kennzeichnen
  useEffect(() => {
    if (!live) return;
    if (!useSelection.getState().items.some((i) => i.id === live.id)) useSelection.getState().select({ kind: 'vessel', id: live.id, label: displayName(live), item: vesselGeoItem(live) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.id]);
  useEffect(() => () => {
    const sel = useSelection.getState();
    if (sel.items.some((i) => (i.item?.props as { mmsi?: string } | undefined)?.mmsi === mmsi)) sel.select(null);
    hideTrack(owner);
  }, [mmsi, owner]);

  // Verlaufslinie auf der Karte: gespeicherte Punkte, dazu die aktuelle Meldung
  const points = useMemo(() => {
    const stored = track.map((p) => ({ at: p.at, lat: p.lat, lon: p.lon, sogKt: p.sogKt }));
    const last = stored.length ? stored[stored.length - 1].at : 0;
    if (live && !live.outdated && live.positionAt != null && live.positionAt > last && live.lat != null && live.lon != null) stored.push({ at: live.positionAt, lat: live.lat, lon: live.lon, sogKt: live.sogKt });
    return stored;
  }, [track, live]);
  useEffect(() => {
    if (!trackOn) return;
    const line = trackLine(points);
    if (!line) return;
    showTrack(owner, {
      id: `track:${mmsi}`, layerId: 'maritime-track', lat: points[0].lat, lon: points[0].lon, geometry: line,
      title: t(`Verlauf ${name}`, `Track ${name}`), summary: t(`${points.length} Punkte seit ${utcClock(points[0].at)}`, `${points.length} points since ${utcClock(points[0].at)}`),
      eventTime: points[0].at, fetchedAt: Date.now(), sourceId: 'digitraffic-ais', sourceName: t('Gespeicherter Schiffsverlauf (eigene Aufzeichnung)', 'Stored vessel track (own recording)'),
      props: { mmsi, points: points.length },
    }, t(`Verlauf ${name}`, `Track ${name}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackOn, points, mmsi, owner, name]);
  const toggleTrack = () => {
    if (trackOn) return hideTrack(owner);
    if (points.length < 2) return void toast('info', t('Noch kein Verlauf: Gespeichert wird erst, seit das Schiff im eigenen Lagebild ist.', 'No track yet: positions are stored only since the vessel entered the own picture.'));
    useMapTrack.setState({ owner });
  };

  if (!detail && loading) return <LoadingState compact title={t('Schiffsdaten werden geladen', 'Loading vessel data')} />;
  if (!detail) return <EmptyState compact title={t('Keine Daten zu dieser MMSI', 'No data for this MMSI')} detail={`MMSI ${mmsi}`} />;

  const position = live ? estimatePosition(live, now) : null;
  const ageSec = live?.positionAt != null ? Math.max(0, (now - live.positionAt) / 1000) : null;
  const fields = inspectorFields(detail, units, now);
  const cells: Cell[] = fields.map((f) => ({
    key: f.key, label: t.bi(f.label), value: f.value, wide: WIDE.has(f.key),
    tone: f.value == null ? undefined : f.derived ? 'derived' : f.key === 'lastPosition' && live?.outdated ? 'warn' : TEXT.has(f.key) ? 'plain' : undefined,
    tag: f.key === 'lastPosition' && live?.outdated ? t('veraltet', 'outdated') : undefined,
    hint: f.note ? t.bi(f.note) : null,
  }));
  // Position nach „Letzte Positionsmeldung"
  const at = cells.findIndex((c) => c.key === 'lastPosition');
  cells.splice(at + 1, 0, {
    key: 'position', label: t('Position', 'Position'), wide: true, value: position ? fmtCoord(position.lat, position.lon, 4) : null,
    tone: position?.estimated ? 'estimated' : undefined,
    sub: position?.estimated && live?.lat != null && live.lon != null ? `${t('gemeldet', 'reported')} ${fmtCoord(live.lat, live.lon, 4)}` : null,
    hint: position?.estimated ? t('Aus Kurs und Fahrt fortgeschrieben oder veraltet, keine gemeldete Position.', 'Extrapolated from course and speed or outdated, not a reported position.') : null,
  });

  const stateMark = !live ? { cls: '', text: t('NICHT IM EMPFANG', 'NOT RECEIVED') }
    : live.outdated ? { cls: 'is-old', text: t('VERALTET', 'OUTDATED') }
      : ageSec != null && ageSec > ESTIMATE_AFTER_SEC ? { cls: 'is-old', text: `${t('VOR', '')} ${durationText(ageSec, en)}${en ? ' AGO' : ''}`.trim() }
        : { cls: 'is-live', text: `LIVE · ${durationText(ageSec, en)}` };
  const retention = detail.retentionHours;

  return (
    <div className="tin sea-insp" data-sea="inspector" data-mmsi={mmsi}>
      <div className="tin-ident">
        <div className="tin-ident-main">
          <strong className="ui-selectable">{name}</strong>
          <span>MMSI {mmsi}</span>
          <span className="ui-spacer" />
          <span className={cx('tin-live', stateMark.cls)} data-sea="live-state" title={t('Alter der letzten Positionsmeldung', 'Age of the last position report')}><i className="ui-dot" />{stateMark.text}</span>
        </div>
        <div className="tin-ident-sub">
          {live ? [t.bi(CATEGORY_LABEL[live.category]), live.moving ? t('in Fahrt', 'under way') : live.navStatus ? t.bi(live.navStatus.label) : null].filter(Boolean).join(' · ')
            : t('Keine Live-Daten: gezeigt werden gespeicherte Angaben.', 'No live data: stored information is shown.')}
        </div>
        {(position?.estimated || live?.outdated || (live && !live.hasStatic) || detail.staticStatus === 'error') && (
          <div className="tin-ident-marks">
            {live?.outdated ? <Badge tone="warn" title={t('Die letzte Meldung ist älter als die Frist für diesen Zustand; das Schiff kann längst woanders sein.', 'The last report is older than the limit for this state; the vessel may be elsewhere by now.')}>{t('Position veraltet', 'Position outdated')}</Badge>
              : position?.estimated && <Badge tone="warn" title={t('Die gezeigte Position ist fortgeschrieben, nicht gemeldet.', 'The shown position is extrapolated, not reported.')}>{t('Position geschätzt', 'Position estimated')}</Badge>}
            {live && !live.hasStatic && <Badge tone="info" title={t('Zu dieser MMSI liegen keine Stammdaten vor: Name, Typ und Maße fehlen.', 'No master data for this MMSI: name, type and dimensions are missing.')}>{t('ohne Stammdaten', 'no master data')}</Badge>}
            {detail.staticStatus === 'error' && <Badge tone="critical" title={detail.staticError?.message}>{t('Stammdaten: Abruf fehlgeschlagen', 'Master data: request failed')}</Badge>}
          </div>
        )}
      </div>

      <TelemetryCells cells={cells} label={t('Schiffsdaten', 'Vessel data')} />

      <Block
        title={t('Verlauf', 'Track')} icon={TrendingUp}
        meta={points.length ? t(`${fmtNum(points.length)} Punkte · ${distanceText(detail.trackDistanceNm, units) ?? '–'} · Speicher ${retention} h`, `${fmtNum(points.length)} points · ${distanceText(detail.trackDistanceNm, units) ?? '–'} · kept ${retention} h`) : t(`Speicher ${retention} h`, `kept ${retention} h`)}
        actions={<Button size="sm" variant="ghost" icon={Route} active={trackOn} onClick={toggleTrack} data-sea="track-toggle" tooltip={trackOn ? t('Verlauf von der Karte nehmen', 'Remove track from the map') : t('Gespeicherten Verlauf als Linie auf der Karte zeigen', 'Show the stored track as a line on the map')}>{t('Karte', 'Map')}</Button>}
      >
        {detail.trackError ? <p className="tin-pad tin-text" role="alert">{t('Verlauf nicht gelesen:', 'Track not read:')} {detail.trackError.message}</p>
          : points.length >= 2 ? <SpeedChart points={points} units={units} />
            : <p className="tin-pad tin-text" data-sea="no-track">{t('Noch kein Verlauf. Die App speichert Positionen erst, seit das Schiff im eigenen Lagebild ist, und nur bei Änderungen (100 m, 10° Kurs, neuer Status oder alle 5 Minuten).', 'No track yet. The app stores positions only since the vessel entered its own picture, and only on changes (100 m, 10° course, new status or every 5 minutes).')}{points.length === 1 ? ` (${t('1 Punkt', '1 point')})` : ''}</p>}
      </Block>

      <Notes notes={detail.notes} />
      {detail.destinationError && <p className="tin-pad tin-text" role="alert">{t('Zielhafen nicht gedeutet (Hafenverzeichnis):', 'Destination not resolved (port directory):')} {detail.destinationError.message}</p>}

      <footer className="tin-foot">
        <Button size="sm" icon={Crosshair} disabled={!live} onClick={() => live && zoomToVessel(live)} tooltip={t('Karte auf dieses Schiff zentrieren', 'Centre the map on this vessel')}>{t('Zeigen', 'Show')}</Button>
        <Button size="sm" icon={FolderPlus} disabled={!live} onClick={() => live && vesselToCase(live)} tooltip={t('Im aktiven Fall ablegen', 'Add to the active case')}>{t('Akte', 'Case')}</Button>
        <span className="ui-spacer" />
        <IconButton
          size="sm" icon={MoreHorizontal} label={t('Weitere Aktionen', 'More actions')} aria-haspopup="menu"
          onClick={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            openMenu({ clientX: b.left, clientY: b.bottom + 2 }, [
              { label: t('Stammdaten und Verlauf neu laden', 'Reload master data and track'), icon: RefreshCw, run: refresh },
              { label: t('MMSI kopieren', 'Copy MMSI'), icon: Copy, run: () => void navigator.clipboard.writeText(mmsi).then(() => toast('ok', t('MMSI kopiert', 'MMSI copied')), () => toast('warn', t('Kopieren nicht möglich.', 'Could not copy.'))) },
            ]);
          }}
        />
      </footer>
    </div>
  );
}

export default function VesselWindow({ props }: { windowId: string; props: unknown }) {
  const t = useT();
  const mmsi = mmsiOf(props);
  if (!mmsi) return <EmptyState compact title={t('Kein Schiff angegeben', 'No vessel given')} detail={t('Dieses Fenster wurde ohne MMSI geöffnet.', 'This window was opened without an MMSI.')} />;
  return <Inspector key={mmsi} mmsi={mmsi} snapshot={(props as { item?: GeoItem } | null)?.item} />;
}
