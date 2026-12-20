/**
 * Seitenleiste der Ansicht AIR TRAFFIC: Zustand und Quelle des Radars, Aktualisierungsmodus mit Tagesbudget, Suche,
 * Filter nach Klasse und die Liste der Flugzeuge im Kartenausschnitt. Abgerufen wird nur über die Kartenebenen;
 * diese Komponente schaltet sie beim Öffnen ein und beim Verlassen wieder aus, wenn sie sie selbst eingeschaltet hat.
 */
import './aviation.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, Bot, CircleGauge, Crosshair, ExternalLink, FilterX, FolderPlus, LocateFixed, Plane, PlaneLanding, Power, RefreshCw, ScanSearch, ShieldCheck, ZoomIn } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtCoord, fmtNum, fmtUtc } from '@/core/format';
import { useT } from '@/core/i18n';
import { refreshLayer } from '@/core/layer-runtime';
import { useSetting } from '@/core/settings';
import { onAction } from '@/core/shortcuts';
import { failLabel } from '@/core/source';
import { toastError, type MenuItem } from '@/core/store';
import {
  Button, cx, DataTable, EmptyState, ErrorState, BlockedState, Icon, IconButton, LoadingState, SearchField, Switch, Tabs, Tooltip, useNow,
  type DataColumn,
} from '@/ui';
import { ModePicker } from './Budget';
import { durationText, utcClock } from './inspector';
import {
  altitudeText, CLASS_LABEL, MAX_RADIUS_NM, distanceText, flightLevelText, headingText, isEmergency, matchesType, PROVIDER_NAME, setShowGround, setTypeFilter,
  speedText, SPECIAL_SQUAWKS, TRAFFIC_LAYERS, useAircraft, useBudget, verticalRateText, airlineByIcao, type Aircraft, type AircraftClass, type AircraftView,
} from './logic';
import { StatsBody } from './StatsPanel';
import {
  aiAvailable, aircraftToCase, askAboutAircraft, displayName, enterRadarView, openAircraft, selectAircraft, setFollow, setRadar, tooLargeText, trafficActive, useAirUi,
  zoomIntoRange, zoomToAircraft, type AirTab,
} from './state';

/** Klassen des zivilen Bestands; militärische Flugzeuge stehen in der eigenen Ebene, zivile Drohnen hier */
const CLASSES: AircraftClass[] = ['narrow', 'wide', 'cargo', 'turboprop', 'prop', 'helicopter', 'glider', 'drone', 'unknown'];
/** Gehört der Bestand zum aktuellen Ausschnitt? Bei „aus", „zu groß" und unsichtbarer Karte liegt nur noch der Stand eines früheren Abrufs vor. */
const hasCurrentData = (s: AircraftView['status']) => s !== 'off' && s !== 'too-large' && s !== 'hidden' && s !== 'loading';
const idOf = (a: Aircraft) => a.id;

/** Alter der letzten Positionsmeldung, tickt selbst (die Tabelle bleibt dabei unverändert) */
function Age({ at }: { at: number | null }) {
  const now = useNow(1000);
  if (at == null) return <span className="ui-faint">–</span>;
  const s = Math.max(0, Math.round((now - at) / 1000));
  return <span className={cx(s > 20 && 'av-old')}>{s < 100 ? `${s} s` : `${Math.round(s / 60)} min`}</span>;
}

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

const retry = (active: readonly string[]) => {
  const id = TRAFFIC_LAYERS.find((l) => active.includes(l)) ?? 'aviation-live';
  refreshLayer(id).catch((e) => toastError('adsb.lol', e));
};

export function aircraftMenu(a: Aircraft, following: boolean, t: ReturnType<typeof useT>): MenuItem[] {
  const out: MenuItem[] = [
    { label: t('Inspektor öffnen', 'Open inspector'), icon: ScanSearch, run: () => openAircraft(a) },
    { label: t('Auf der Karte zeigen', 'Show on the map'), icon: Crosshair, run: () => { selectAircraft(a); zoomToAircraft(a); } },
    { label: following ? t('Nicht mehr folgen', 'Stop following') : t('Auf der Karte folgen', 'Follow on the map'), icon: LocateFixed, checked: following, run: () => setFollow(following ? null : a.hex) },
    { separator: true },
    { label: t('In Akte ablegen', 'Add to case'), icon: FolderPlus, run: () => aircraftToCase(a) },
  ];
  if (aiAvailable()) out.push({ label: t('GOTHAM AI fragen', 'Ask GOTHAM AI'), icon: Bot, run: () => askAboutAircraft(a) });
  if (a.sourceId === 'adsblol' && /^[0-9a-f]{6}$/.test(a.hex)) out.push({ label: t('Bei adsb.lol öffnen', 'Open at adsb.lol'), icon: ExternalLink, run: () => void openExternal(`https://adsb.lol/?icao=${a.hex}`) });
  return out;
}

/* ── Zustand ohne Liste ───────────────────────────────────────────────── */
function StateNotice({ view, filtered, onClear }: { view: AircraftView; filtered: boolean; onClear: () => void }) {
  const t = useT();
  const active = useSetting('map.activeLayers');
  const budget = useBudget();
  const note = view.note ? t.bi(view.note) : undefined;
  switch (view.status) {
    case 'off':
      return <EmptyState icon={Power} title={t('Flugradar ist aus', 'Flight radar is off')} detail={t('Keine Flugzeug-Ebene ist aktiv. Es wird nichts abgerufen, das Tagesbudget bleibt unberührt.', 'No aircraft layer is active. Nothing is requested, the daily budget is untouched.')} actions={<Button variant="primary" icon={Power} onClick={() => setRadar(true)}>{t('Radar einschalten', 'Switch radar on')}</Button>} />;
    case 'hidden':
      return <EmptyState icon={Plane} title={t('Karte nicht sichtbar', 'Map not visible')} detail={note} />;
    case 'too-large':
      return (
        <div data-av="too-large" className="av-fill">
          <EmptyState
            icon={ZoomIn} title={t('Ausschnitt zu groß', 'View too large')}
            detail={tooLargeText(budget.provider)}
            actions={<Button variant="primary" icon={ZoomIn} onClick={() => zoomIntoRange(budget.provider)}>{t('Hineinzoomen', 'Zoom in')}</Button>}
          />
        </div>
      );
    case 'quota':
      return (
        <div data-av="quota" className="av-fill">
          <ErrorState icon={CircleGauge} title={t('Tageskontingent verbraucht', 'Daily quota used up')} detail={<>{note}<br />{t('Positionen werden bis zum Zurücksetzen nicht mehr aktualisiert.', 'Positions are no longer updated until the reset.')}</>} />
        </div>
      );
    case 'rate-limited':
      return <ErrorState icon={CircleGauge} title={t('Anbieter verlangt eine Pause', 'Provider asks for a pause')} detail={budget.pausedUntil ? t(`Nächster Abruf frühestens ${fmtUtc(budget.pausedUntil)} UTC.`, `Next request at ${fmtUtc(budget.pausedUntil)} UTC at the earliest.`) : note} />;
    case 'blocked':
      return <BlockedState title={view.error ? failLabel(view.error.kind) : undefined} detail={note} />;
    case 'error':
      return <div data-av="error" className="av-fill"><ErrorState title={t('Abruf fehlgeschlagen', 'Request failed')} detail={<>{view.error ? `${failLabel(view.error.kind)}: ` : ''}{note}</>} onRetry={() => retry(active)} /></div>;
    case 'loading':
      return <LoadingState title={t('Erster Abruf läuft', 'First request running')} detail={PROVIDER_NAME[view.provider]} />;
    case 'empty':
      return <div data-av="empty" className="av-fill"><EmptyState icon={Plane} title={t('Keine Flugzeuge', 'No aircraft')} detail={note} /></div>;
    default:
      return filtered
        ? <EmptyState icon={FilterX} title={t('Kein Flugzeug passt zu Suche und Filter', 'No aircraft matches search and filter')} actions={<Button icon={FilterX} onClick={onClear}>{t('Filter zurücksetzen', 'Reset filters')}</Button>} />
        : <EmptyState icon={Plane} title={t('Im Ausschnitt kein Flugzeug', 'No aircraft in this view')} detail={t(`Im abgerufenen Umkreis sind ${fmtNum(view.total)} Ziele, keines davon im sichtbaren Ausschnitt.`, `${fmtNum(view.total)} targets are in the requested radius, none of them inside the visible view.`)} />;
  }
}

/* ── Liste ────────────────────────────────────────────────────────────── */
function AircraftList() {
  const t = useT();
  const units = useSetting('map.units');
  const typeFilter = useSetting('aviation.typeFilter');
  const showGround = useSetting('aviation.showGround');
  const text = useAirUi((s) => s.text);
  const follow = useAirUi((s) => s.follow);
  const focusAt = useAirUi((s) => s.focusAt);
  const input = useRef<HTMLInputElement>(null);
  const [wrap, width] = useWidth<HTMLDivElement>();
  const base = useAircraft({ inView: true });
  const view = useAircraft({ inView: true, text, types: typeFilter, sort: 'callsign' });
  const list = view.aircraft;

  useEffect(() => { if (focusAt && Date.now() - focusAt < 4000) input.current?.focus(); }, [focusAt]);
  // Strg+F gehört in dieser Ansicht der Flugzeugsuche
  useEffect(() => onAction('search.open', () => { input.current?.focus(); input.current?.select(); return true; }), []);

  // Zähler nur, solange der Bestand zum Ausschnitt gehört (nicht bei „aus", „zu groß" oder unsichtbarer Karte)
  const current = hasCurrentData(base.status);
  const counts = useMemo(() => Object.fromEntries(CLASSES.map((k) => [k, current ? base.aircraft.filter((a) => matchesType(a, [k])).length : 0])) as Record<AircraftClass, number>, [base.aircraft, current]);
  const classOn = (k: AircraftClass) => typeFilter.some((x) => x.toLowerCase() === k);
  const toggleClass = (k: AircraftClass) => setTypeFilter(classOn(k) ? typeFilter.filter((x) => x.toLowerCase() !== k) : [...typeFilter, k]);
  const clear = () => { useAirUi.setState({ text: '' }); setTypeFilter([]); };
  const filtered = !!text.trim() || typeFilter.length > 0;

  const wide = width >= 640;
  const columns = useMemo((): DataColumn<Aircraft>[] => [
    {
      id: 'callsign', filterable: false, header: t('Rufz.', 'Callsign'), value: (a) => displayName(a), width: 80, mono: true, hideable: false,
      cell: (a) => (
        <button type="button" className={cx('av-call', isEmergency(a) && 'is-emergency')} data-hex={a.hex} onClick={(e) => { e.stopPropagation(); openAircraft(a); }} title={t('Inspektor öffnen', 'Open inspector')}>
          {displayName(a)}
        </button>
      ),
    },
    { id: 'type', filterable: false, header: t('Typ', 'Type'), value: (a) => a.typeCode ?? '', width: 46, mono: true, cell: (a) => (a.typeCode ? <span title={t.bi(CLASS_LABEL[a.kind])}>{a.typeCode}</span> : <span className="ui-faint">–</span>) },
    ...(wide ? [{ id: 'reg', filterable: false, header: t('Kennz.', 'Reg.'), value: (a: Aircraft) => a.registration ?? '', width: 76, mono: true } satisfies DataColumn<Aircraft>] : []),
    {
      id: 'alt', filterable: false, header: t('Höhe', 'Alt.'), type: 'number', value: (a) => (a.onGround ? -1 : a.altBaroFt ?? a.altGeomFt), width: 76, mono: true,
      cell: (a) => (a.onGround ? <span className="av-ground">{t('BODEN', 'GROUND')}</span>
        : <span title={a.flightLevel != null ? flightLevelText(a.flightLevel) : a.altBaroFt == null && a.altGeomFt != null ? t('GNSS-Höhe (keine Druckhöhe gemeldet)', 'GNSS altitude (no pressure altitude reported)') : undefined}>{altitudeText(a.altBaroFt ?? a.altGeomFt, units)}</span>),
    },
    { id: 'gs', filterable: false, header: 'GS', type: 'number', value: (a) => a.gsKt, width: 70, mono: true, cell: (a) => speedText(a.gsKt, units) },
    { id: 'track', filterable: false, header: t('Kurs', 'Trk'), type: 'number', value: (a) => a.trackDeg, width: 46, mono: true, cell: (a) => headingText(a.trackDeg) },
    {
      id: 'vs', filterable: false, header: 'V/S', type: 'number', value: (a) => a.baroRateFpm ?? a.geomRateFpm, width: 78, mono: true,
      cell: (a) => { const v = a.baroRateFpm ?? a.geomRateFpm; return <span className={cx(v != null && v >= 300 && 'av-up', v != null && v <= -300 && 'av-down')}>{verticalRateText(v, units)}</span>; },
    },
    {
      id: 'squawk', filterable: false, header: 'SQK', value: (a) => a.squawk ?? '', width: 44, mono: true,
      cell: (a) => (a.squawk ? <span className={cx(a.squawk in SPECIAL_SQUAWKS && 'av-emg')} title={a.squawk in SPECIAL_SQUAWKS ? t.bi(SPECIAL_SQUAWKS[a.squawk]) : undefined}>{a.squawk}</span> : <span className="ui-faint">–</span>),
    },
    ...(wide ? [{
      id: 'airline', filterable: false, header: t('Betreiber', 'Operator'), value: (a: Aircraft) => (a.airline ? airlineByIcao(a.airline)?.name ?? a.airline : ''), width: 130,
      cell: (a: Aircraft) => (a.airline ? <span className="ui-truncate">{airlineByIcao(a.airline)?.name ?? a.airline}</span> : <span className="ui-faint">–</span>),
    } satisfies DataColumn<Aircraft>] : []),
    { id: 'age', filterable: false, header: t('Pos.', 'Pos.'), type: 'number', value: (a) => (a.positionAt == null ? null : -a.positionAt), width: 56, align: 'end', mono: true, cell: (a) => <Age at={a.positionAt} /> },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t.locale, units, wide]);

  const showList = (view.status === 'ok' || ((view.status === 'error' || view.status === 'quota' || view.status === 'rate-limited') && base.aircraft.length > 0)) && list.length > 0;
  const banner = showList && view.status !== 'ok' && view.note ? t.bi(view.note) : null;

  return (
    <div className="av-list" ref={wrap}>
      <div className="av-filter">
        <SearchField
          value={text} onChange={(v) => useAirUi.setState({ text: v })} inputRef={input} className="av-search" shortcut="Ctrl+F"
          label={t('Flugzeuge suchen', 'Search aircraft')} placeholder={t('Flugnummer, Rufzeichen, Fluggesellschaft, Kennzeichen, HEX', 'Flight number, call sign, airline, registration, HEX')}
          trailing={filtered && view.status === 'ok' ? <span className="av-hits">{fmtNum(list.length)}/{fmtNum(base.aircraft.length)}</span> : undefined}
        />
        <Tooltip content={t('Flugzeuge am Boden auf Karte und in der Liste zeigen', 'Show aircraft on the ground on the map and in the list')}>
          <button type="button" className={cx('av-chip', showGround && 'is-on')} aria-pressed={showGround} onClick={() => setShowGround(!showGround)} data-av="ground">
            <Icon icon={PlaneLanding} size="sm" />{t('Boden', 'Ground')}{current && base.counts.ground > 0 && <b>{fmtNum(base.counts.ground)}</b>}
          </button>
        </Tooltip>
      </div>
      <div className="av-classes" role="group" aria-label={t('Filter nach Flugzeugklasse (gilt für Karte und Liste)', 'Filter by aircraft class (applies to map and list)')}>
        {CLASSES.map((k) => (
          <button key={k} type="button" className={cx('av-chip', classOn(k) && 'is-on', !counts[k] && !classOn(k) && 'is-zero')} aria-pressed={classOn(k)} onClick={() => toggleClass(k)} data-class={k}>
            {t.bi(CLASS_LABEL[k])}<b>{fmtNum(counts[k])}</b>
          </button>
        ))}
        {typeFilter.length > 0 && <IconButton size="sm" icon={FilterX} label={t('Klassenfilter aufheben', 'Clear class filter')} onClick={() => setTypeFilter([])} />}
      </div>
      {banner && <div className="av-banner" role="status" data-av="banner"><Icon icon={CircleGauge} size="sm" /><span>{banner} {view.fetchedAt ? t(`Gezeigt wird der Stand von ${utcClock(view.fetchedAt)}.`, `Showing the state of ${utcClock(view.fetchedAt)}.`) : ''}</span></div>}
      <div className="av-table" data-av="table">
        {showList ? (
          <DataTable
            data={list} columns={columns} getId={idOf} label={t('Flugzeuge im Kartenausschnitt', 'Aircraft in the map view')} hideToolbar
            onActive={selectAircraft} onOpen={openAircraft} rowMenu={(a) => aircraftMenu(a, follow === a.hex, t)}
            rowTone={(a) => (isEmergency(a) ? 'var(--critical)' : follow === a.hex ? 'var(--accent)' : null)} rowUnconfirmed={(a) => a.estimated}
            emptyText={t('Keine Flugzeuge', 'No aircraft')}
          />
        ) : <StateNotice view={view.status === 'ok' && !base.aircraft.length ? base : view} filtered={filtered && base.aircraft.length > 0} onClear={clear} />}
      </div>
    </div>
  );
}

/* ── Seitenleiste ─────────────────────────────────────────────────────── */
export default function AviationSide() {
  const t = useT();
  const now = useNow(1000);
  const active = useSetting('map.activeLayers');
  const units = useSetting('map.units');
  const tab = useAirUi((s) => s.tab);
  const view = useAircraft({ inView: true });
  const on = trafficActive(active);
  const en = t.locale !== 'de-DE';

  // Radar läuft, solange die Ansicht offen ist
  useEffect(() => enterRadarView(), []);

  const live = view.status === 'ok' && !view.stale;
  const tone = live ? 'is-live' : view.status === 'error' || view.status === 'quota' || view.status === 'blocked' ? 'is-critical' : view.status === 'too-large' || view.status === 'rate-limited' || view.stale ? 'is-warn' : '';
  const stateWord: Record<AircraftView['status'], string> = {
    off: t('AUS', 'OFF'), hidden: t('PAUSE', 'PAUSED'), 'too-large': t('AUSSCHNITT ZU GROSS', 'VIEW TOO LARGE'), loading: t('LÄDT', 'LOADING'), ok: view.stale ? t('VERALTET', 'STALE') : 'LIVE',
    empty: t('KEINE ZIELE', 'NO TARGETS'), error: t('FEHLER', 'ERROR'), quota: t('KONTINGENT LEER', 'QUOTA EMPTY'), 'rate-limited': t('PAUSE', 'PAUSED'), blocked: t('GESPERRT', 'BLOCKED'),
  };
  const military = view.counts.military;
  const current = hasCurrentData(view.status);

  return (
    <div className="av-side" data-av="side" data-status={view.status}>
      <header className="ui-panel-head av-head">
        <Icon icon={Plane} />
        <h2>{t('Flugradar', 'Flight radar')}</h2>
        <span className={cx('av-state', tone)} data-av="state"><i className="ui-dot" />{stateWord[view.status]}</span>
        <span className="ui-spacer" />
        <IconButton
          size="sm" icon={RefreshCw} loading={view.loading} disabled={!on || view.status === 'too-large' || view.status === 'quota' || view.status === 'hidden'}
          label={t('Jetzt abrufen (verbraucht einen Abruf des Tagesbudgets)', 'Request now (uses one request of the daily budget)')} onClick={() => retry(active)}
        />
        <Switch checked={on} onChange={setRadar} label={t('Radar', 'Radar')} />
      </header>
      <div className="av-status" data-av="status">
        <span><i>{t('Quelle', 'Source')}</i>{PROVIDER_NAME[view.provider]}</span>
        <span data-av="fetched"><i>{t('Abruf', 'Fetched')}</i>{view.fetchedAt ? <>{utcClock(view.fetchedAt)} <em>· {t('vor', '')} {durationText(Math.max(0, (now - view.fetchedAt) / 1000), en)}{en ? ' ago' : ''}</em></> : '–'}</span>
        <Tooltip content={t(`Ein Abruf deckt einen Kreis von höchstens ${distanceText(MAX_RADIUS_NM, units)} Radius. Flugzeuge außerhalb dieses Kreises kennt die App nicht.`, `One request covers a circle of at most ${distanceText(MAX_RADIUS_NM, units)} radius. The app knows nothing about aircraft outside this circle.`)}>
          <span data-av="coverage" tabIndex={0} className={cx(view.status === 'too-large' && 'is-none')}>
            <i>{t('Abdeckung', 'Coverage')}</i>
            {view.status === 'too-large' ? t('keine (Ausschnitt zu groß)', 'none (view too large)')
              : current && view.area ? <>{distanceText(view.area.radiusNm, units)} <em>{t('um', 'around')} {fmtCoord(view.area.lat, view.area.lon, 2)}</em></> : '–'}
          </span>
        </Tooltip>
        <span data-av="counts"><i>{t('Ziele', 'Targets')}</i>{current ? <><b>{fmtNum(view.aircraft.length)}</b> {t('im Ausschnitt', 'in view')} · {fmtNum(view.total)} {t('im Umkreis', 'in the radius')}</> : '–'}</span>
      </div>
      <ModePicker />
      <Tabs
        variant="line" label={t('Inhalt der Seitenleiste', 'Side panel content')} value={tab} onChange={(id) => useAirUi.setState({ tab: id as AirTab })}
        items={[{ id: 'list', label: t('Flugzeuge', 'Aircraft'), icon: Plane, count: current ? view.aircraft.length : undefined }, { id: 'stats', label: t('Statistik', 'Statistics'), icon: BarChart3 }]}
      />
      <div className="av-body">
        {tab === 'list' ? <AircraftList /> : <StatsBody />}
      </div>
      <footer className="av-foot" data-av="civil">
        <Icon icon={ShieldCheck} size="sm" />
        <span>
          {t('Liste: ziviler Verkehr.', 'List: civil traffic.')}{' '}
          {view.fetchedAt == null ? t('Vom Anbieter als militärisch gekennzeichnete Ziele stehen in der Ebene Militärluftfahrt.', 'Targets flagged as military by the provider are in the Military aviation layer.')
            : military === 1 ? t('1 als militärisch gekennzeichnetes Ziel der letzten Antwort: in der Ebene Militärluftfahrt.', '1 target flagged as military in the last response: in the Military aviation layer.')
            : military > 0 ? t(`${fmtNum(military)} als militärisch gekennzeichnete Ziele der letzten Antwort: in der Ebene Militärluftfahrt.`, `${fmtNum(military)} targets flagged as military in the last response: in the Military aviation layer.`)
            : t('Die letzte Antwort enthielt kein als militärisch gekennzeichnetes Ziel.', 'The last response contained no target flagged as military.')}
          {view.counts.noPosition + view.counts.outdated + view.counts.surface > 0 && ` ${t(`Außerdem entfernt: ${fmtNum(view.counts.noPosition)} ohne Position, ${fmtNum(view.counts.outdated)} veraltet, ${fmtNum(view.counts.surface)} Bodenfahrzeuge.`, `Also removed: ${fmtNum(view.counts.noPosition)} without position, ${fmtNum(view.counts.outdated)} outdated, ${fmtNum(view.counts.surface)} ground vehicles.`)}`}
        </span>
      </footer>
    </div>
  );
}
