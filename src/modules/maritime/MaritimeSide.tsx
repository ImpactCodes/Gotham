/**
 * Seitenleiste der Ansicht MARITIME: Betriebsart (automatisch, eingebettete VesselFinder-Karte nur als ausdrückliche Wahl,
 * native Symbole), ehrliche Abdeckung des Kartenausschnitts, Live-Schiffe bei VesselFinder im eigenen Fenster (SEA2) für den
 * Ausschnitt und je Revier, dazu Schiffe im Ausschnitt (nur mit nativen Daten), Häfen, Seewetter und die EMODnet-Ebenen mit
 * Legenden. Abgerufen wird nur über die Kartenebenen; diese Komponente schaltet „Live-Schiffsverkehr" beim Öffnen ein und beim
 * Verlassen wieder aus, wenn sie die Ebene selbst eingeschaltet hat.
 */
import './maritime.css';
import { useEffect, useMemo, useRef } from 'react';
import {
  Anchor, AppWindow, Crosshair, ExternalLink, FilterX, FolderPlus, Layers, MapPinned, Power, RefreshCw, ScanSearch, ShieldCheck, Ship, SlidersHorizontal, Waves,
} from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { refreshLayer } from '@/core/layer-runtime';
import { useSetting } from '@/core/settings';
import { onAction } from '@/core/shortcuts';
import { failLabel } from '@/core/source';
import { openMenu, toastError, type MenuItem } from '@/core/store';
import {
  BlockedState, Button, cx, DataTable, EmptyState, ErrorState, Icon, IconButton, LoadingState, SearchField, Segmented, Switch, Tabs, Tooltip, useNow,
  type DataColumn,
} from '@/ui';
import { durationText, utcClock } from '../aviation/inspector';
import {
  CATEGORY_COLOR, CATEGORY_LABEL, courseText, INDISTINGUISHABLE, setCategories, setEmbedConsent, setEmbedRegion, SOURCE_NAME, useVessels, VESSEL_LAYERS, VESSELFINDER,
  VESSELFINDER_WINDOW, vesselFinderEnabled, type EmbedRegion, type ModeChoice, type Vessel, type VesselCategory, type VesselView,
} from './logic';
import { DISABLED_NOTE, LiveButton, LiveShips, useLiveLink } from './LiveShips';
import { PortsBody } from './PortsPanel';
import { SeaLayers } from './SeaLayers';
import { SeaWeather } from './SeaWeather';
import {
  CATEGORY_SHORT, chooseMode, displayName, EMBED_REGIONS, enterRadarView, goToNative, goToRegion, LIVE_IN_WINDOW, MODE_LABEL, NATIVE_HOME, openLive, openVessel,
  selectVessel, setRadar, useSeaUi, vesselLayersActive, vesselToCase, zoomToVessel, type SeaTab,
} from './state';

/** Kategorien, die AIS unterscheidet (Anforderung 15 nennt außerdem Container, Fähren, Kreuzfahrt: siehe Hinweis unter den Filtern) */
const CATEGORIES: VesselCategory[] = ['cargo', 'tanker', 'passenger', 'fishing', 'sailing', 'pleasure', 'tug', 'hsc', 'special', 'other', 'unknown'];
/** Ebenen aus EMODnet (SEA2), Reiter „Ebenen“ */
const EMODNET_IDS = ['maritime-density-annual', 'maritime-port-traffic', 'maritime-windfarms', 'maritime-oil-gas', 'maritime-wrecks'];
const idOf = (v: Vessel) => v.id;

function Age({ at, outdated }: { at: number | null; outdated: boolean }) {
  const now = useNow(5000);
  if (at == null) return <span className="ui-faint">–</span>;
  const s = Math.max(0, Math.round((now - at) / 1000));
  return <span className={cx(outdated && 'sea-old')}>{s < 100 ? `${s} s` : s < 6000 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`}</span>;
}

const retry = (active: readonly string[]) => {
  const id = VESSEL_LAYERS.find((l) => active.includes(l)) ?? 'maritime-live';
  refreshLayer(id).catch((e) => toastError('Digitraffic', e));
};

export function vesselMenu(v: Vessel, t: ReturnType<typeof useT>): MenuItem[] {
  return [
    { label: t('Inspektor öffnen', 'Open inspector'), icon: ScanSearch, run: () => openVessel(v) },
    { label: t('Auf der Karte zeigen', 'Show on the map'), icon: Crosshair, run: () => { selectVessel(v); zoomToVessel(v); } },
    { separator: true },
    { label: t('In Akte ablegen', 'Add to case'), icon: FolderPlus, run: () => vesselToCase(v) },
  ];
}

/* ── Zustand ohne Liste ───────────────────────────────────────────────── */
function StateNotice({ view, filtered, onClear }: { view: VesselView; filtered: boolean; onClear: () => void }) {
  const t = useT();
  const active = useSetting('map.activeLayers');
  const link = useLiveLink(view);
  const note = view.note ? t.bi(view.note) : undefined;
  switch (view.status) {
    case 'off':
      return <EmptyState icon={Power} title={t('Native Schiffssymbole sind aus', 'Native vessel symbols are off')} detail={t('Keine Schiffs-Ebene ist aktiv. Es wird nichts abgerufen.', 'No vessel layer is active. Nothing is requested.')} actions={<Button variant="primary" icon={Power} onClick={() => setRadar(true)}>{t('Einschalten', 'Switch on')}</Button>} />;
    case 'hidden':
      return <EmptyState icon={Ship} title={t('Karte nicht sichtbar', 'Map not visible')} detail={note} />;
    case 'no-coverage':
      return (
        <div data-sea="no-coverage" className="sea-fill">
          <BlockedState
            icon={Anchor} title={t('Keine Abdeckung für diesen Ausschnitt', 'No coverage for this view')}
            detail={<>{note}<br />{t('Es wurde nichts abgerufen. Eine leere Liste hieße hier nicht „keine Schiffe“. Aus dem VesselFinder-Fenster liest GOTHAM nichts.', 'Nothing was requested. An empty list would not mean “no ships” here. GOTHAM reads nothing from the VesselFinder window.')}</>}
            actions={<><LiveButton link={link} /><Button icon={MapPinned} onClick={goToNative}>{t.bi(NATIVE_HOME)}</Button></>}
          />
        </div>
      );
    case 'rate-limited':
      return <ErrorState title={t('Anbieter verlangt eine Pause', 'Provider asks for a pause')} detail={note} />;
    case 'blocked':
      return <BlockedState title={view.error ? failLabel(view.error.kind) : undefined} detail={note} />;
    case 'error':
      return <div data-sea="error" className="sea-fill"><ErrorState title={t('Abruf fehlgeschlagen', 'Request failed')} detail={<>{view.error ? `${failLabel(view.error.kind)}: ` : ''}{note}</>} onRetry={() => retry(active)} /></div>;
    case 'loading':
      return <LoadingState title={t('Erster Abruf läuft', 'First request running')} detail={t('Digitraffic (Fintraffic): Positionen und Schiffsstammdaten', 'Digitraffic (Fintraffic): positions and vessel master data')} />;
    case 'empty':
      return <div data-sea="empty" className="sea-fill"><EmptyState icon={Ship} title={t('Keine Treffer', 'No results')} detail={note} /></div>;
    default:
      return filtered
        ? <EmptyState icon={FilterX} title={t('Kein Schiff passt zu Suche und Filter', 'No vessel matches search and filter')} actions={<Button icon={FilterX} onClick={onClear}>{t('Filter zurücksetzen', 'Reset filters')}</Button>} />
        : <EmptyState icon={Ship} title={t('Im Ausschnitt kein Schiff', 'No vessel in this view')} />;
  }
}

/* ── Einbettung: Es gibt keine Liste, und das wird gesagt ─────────────── */
function EmbedInfo({ view }: { view: VesselView }) {
  const t = useT();
  const e = view.embed!;
  return (
    <div className="sea-embedinfo" data-sea="embed-info">
      <header><Icon icon={Ship} /><strong>{t('Eingebettete Karte von VesselFinder', 'Embedded map by VesselFinder')}</strong></header>
      <p>
        {t('Ausdrücklich gewählt: Links läuft die offizielle Karte des Anbieters in einem isolierten Rahmen. GOTHAM liest daraus keine Schiffe: Liste, Suche, Filter, Inspector und Verläufe gibt es nur mit nativen Daten (finnische Gewässer). Schiffe wählst du direkt in der Karte des Anbieters an.',
          'Chosen explicitly: on the left the provider’s official map runs in an isolated frame. GOTHAM reads no vessels from it: list, search, filters, inspector and tracks exist only with native data (Finnish waters). Pick vessels directly in the provider’s map.')}
      </p>
      <p>
        {t('Standard ist das eigene Fenster: Dort läuft die volle Karte von VesselFinder ohne Rahmen. Zurück mit der Betriebsart „Automatisch“.',
          'The default is the separate window: it runs the full VesselFinder map without a frame. Go back with the mode “Automatic”.')}
      </p>
      <dl className="sea-kv">
        <div><dt>{t('Revier', 'Area')}</dt><dd>{t.bi(e.title)}</dd></div>
        <div><dt>{t('Mittelpunkt', 'Centre')}</dt><dd>{e.center.lat.toFixed(2)}° N · {e.center.lon.toFixed(2)}° {t('O', 'E')} · Zoom {e.center.zoom}</dd></div>
        <div><dt>{t('Zustimmung', 'Consent')}</dt><dd className={cx(!e.consent && 'is-warn')}>{e.consent ? t('erteilt', 'given') : t('fehlt: Die Karte lädt nicht', 'missing: the map does not load')}</dd></div>
        <div><dt>{t('Quelle', 'Source')}</dt><dd className={cx(!e.enabled && 'is-warn')}>{e.enabled ? t('VesselFinder, offizielle Einbettung (kostenlos, werbefinanziert)', 'VesselFinder, official embed (free, ad-supported)') : t('im Quellenmanager abgeschaltet', 'switched off in the source manager')}</dd></div>
      </dl>
      {e.consent && <p className="sea-embedinfo-terms">{t.bi(e.terms)}</p>}
      <div className="sea-embedinfo-actions">
        {e.consent
          ? <Button size="sm" onClick={() => setEmbedConsent(false)} data-sea="consent-revoke">{t('Zustimmung widerrufen', 'Withdraw consent')}</Button>
          : <Button size="sm" variant="primary" onClick={() => setEmbedConsent(true)}>{t('Zustimmen und Karte laden', 'Agree and load the map')}</Button>}
        <Button size="sm" icon={AppWindow} disabled={!vesselFinderEnabled()} tooltip={vesselFinderEnabled() ? undefined : t.bi(DISABLED_NOTE)} onClick={() => void openLive(e.region?.id ?? e.center, t.bi(e.title))}>
          {LIVE_IN_WINDOW ? t('Im eigenen Fenster öffnen', 'Open in separate window') : t('Im Standardbrowser öffnen', 'Open in default browser')}
        </Button>
        <Button size="sm" icon={SlidersHorizontal} onClick={() => chooseMode('auto')}>{t('Zurück zu „Automatisch“', 'Back to “Automatic”')}</Button>
        <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => void openExternal(VESSELFINDER.docsUrl)}>{t('Seite des Anbieters', 'Provider site')}</Button>
      </div>
    </div>
  );
}

/* ── Liste der Schiffe (nur native Daten) ─────────────────────────────── */
function VesselList() {
  const t = useT();
  const units = useSetting('map.units');
  const cats = useSetting('maritime.categories') as VesselCategory[];
  const text = useSeaUi((s) => s.text);
  const focusAt = useSeaUi((s) => s.focusAt);
  const input = useRef<HTMLInputElement>(null);
  const base = useVessels({ inView: true });
  const view = useVessels({ inView: true, text, categories: cats });
  const list = view.vessels;

  useEffect(() => { if (focusAt && Date.now() - focusAt < 4000) input.current?.focus(); }, [focusAt]);
  // Strg+F gehört in dieser Ansicht der Schiffssuche
  useEffect(() => onAction('search.open', () => { input.current?.focus(); input.current?.select(); return true; }), []);

  const current = base.status === 'ok' || base.status === 'empty' || ((base.status === 'error' || base.status === 'rate-limited') && base.vessels.length > 0);
  const counts = useMemo(() => Object.fromEntries(CATEGORIES.map((k) => [k, current ? base.vessels.filter((v) => v.category === k).length : 0])) as Record<VesselCategory, number>, [base.vessels, current]);
  const catOn = (k: VesselCategory) => cats.includes(k);
  const toggle = (k: VesselCategory) => setCategories(catOn(k) ? cats.filter((x) => x !== k) : [...cats, k]);
  const clear = () => { useSeaUi.setState({ text: '' }); setCategories([]); };
  const filtered = !!text.trim() || cats.length > 0;

  const columns = useMemo((): DataColumn<Vessel>[] => [
    {
      id: 'name', filterable: false, header: t('Schiff', 'Vessel'), value: (v) => displayName(v), width: 112, hideable: false,
      cell: (v) => (
        <button type="button" className={cx('sea-name', !v.name && 'is-anon')} data-mmsi={v.mmsi} onClick={(e) => { e.stopPropagation(); openVessel(v); }} title={t('Inspektor öffnen', 'Open inspector')}>
          <i style={{ background: CATEGORY_COLOR[v.category] }} aria-hidden />{displayName(v)}
        </button>
      ),
    },
    { id: 'cat', filterable: false, header: t('Art', 'Kind'), value: (v) => t.bi(CATEGORY_SHORT[v.category]), width: 78, cell: (v) => <span className="ui-truncate" title={v.shipType.code != null ? `${t.bi(v.shipType.label)} (AIS ${v.shipType.code})` : t('kein Schiffstyp gemeldet', 'no ship type reported')}>{t.bi(CATEGORY_SHORT[v.category])}</span> },
    { id: 'flag', filterable: false, header: t('Fl.', 'Fl.'), value: (v) => v.flag?.iso2 ?? '', width: 34, mono: true, cell: (v) => (v.flag ? <span className="sea-derived" title={`${t.bi(v.flag.name)} · ${t('aus der MMSI abgeleitet', 'derived from the MMSI')}`}>{v.flag.iso2 ?? v.flag.mid}</span> : <span className="ui-faint">–</span>) },
    { id: 'sog', filterable: false, header: t('Fahrt', 'SOG'), type: 'number', value: (v) => v.sogKt, width: 68, mono: true, cell: (v) => (v.sogKt == null ? <span className="ui-faint">–</span> : `${v.sogAtLeast ? '≥ ' : ''}${fmtNum(v.sogKt, 1)} kn`) },
    { id: 'cog', filterable: false, header: t('Kurs', 'COG'), type: 'number', value: (v) => v.cogDeg, width: 44, mono: true, cell: (v) => courseText(v.cogDeg) ?? <span className="ui-faint">–</span> },
    { id: 'status', filterable: false, header: t('Status', 'Status'), value: (v) => (v.navStatus ? t.bi(v.navStatus.label) : ''), width: 92, cell: (v) => (v.navStatus ? <span className="ui-truncate" title={t.bi(v.navStatus.label)}>{t.bi(v.navStatus.label)}</span> : <span className="ui-faint">–</span>) },
    { id: 'age', filterable: false, header: t('Pos.', 'Pos.'), type: 'number', value: (v) => (v.positionAt == null ? null : -v.positionAt), width: 56, align: 'end', mono: true, cell: (v) => <Age at={v.positionAt} outdated={v.outdated} /> },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t.locale, units]);

  if (base.mode === 'embed') return <EmbedInfo view={base} />;

  const showList = current && list.length > 0;
  const banner = showList && base.status !== 'ok' && base.note ? t.bi(base.note) : null;
  // Ohne Bestand für diesen Ausschnitt (aus, keine Abdeckung, Karte unsichtbar) gibt es nichts zu suchen oder zu filtern
  if (!current && base.status !== 'loading' && base.status !== 'error' && base.status !== 'blocked' && base.status !== 'rate-limited') {
    return <div className="sea-list"><div className="sea-table" data-sea="table"><StateNotice view={base} filtered={false} onClear={clear} /></div></div>;
  }
  return (
    <div className="sea-list">
      <div className="sea-filter">
        <SearchField
          value={text} onChange={(v) => useSeaUi.setState({ text: v })} inputRef={input} className="sea-search" shortcut="Ctrl+F"
          label={t('Schiffe suchen', 'Search vessels')} placeholder={t('Name, MMSI, IMO, Rufzeichen, Zielhafen', 'Name, MMSI, IMO, call sign, destination')}
          trailing={filtered && current ? <span className="sea-hits">{fmtNum(list.length)}/{fmtNum(base.vessels.length)}</span> : undefined}
        />
      </div>
      <div className="sea-cats" role="group" aria-label={t('Filter nach Schiffsart (gilt für Karte und Liste)', 'Filter by vessel kind (applies to map and list)')}>
        {CATEGORIES.map((k) => (
          <button key={k} type="button" className={cx('sea-chip', catOn(k) && 'is-on', !counts[k] && !catOn(k) && 'is-zero')} aria-pressed={catOn(k)} onClick={() => toggle(k)} data-cat={k} title={t.bi(CATEGORY_LABEL[k])}>
            <i style={{ background: CATEGORY_COLOR[k] }} aria-hidden />{t.bi(CATEGORY_SHORT[k])}<b>{fmtNum(counts[k])}</b>
          </button>
        ))}
        {cats.length > 0 && <IconButton size="sm" icon={FilterX} label={t('Artfilter aufheben', 'Clear kind filter')} onClick={() => setCategories([])} />}
        <Tooltip content={[INDISTINGUISHABLE.container, INDISTINGUISHABLE.ferry, INDISTINGUISHABLE.cruise].map((x) => t.bi(x.note)).join(' ')}>
          <span className="sea-cats-note" tabIndex={0}>{t('Container, Fähren, Kreuzfahrt: von AIS nicht getrennt', 'Container, ferries, cruise: not separated by AIS')}</span>
        </Tooltip>
      </div>
      {banner && <div className="sea-banner" role="status"><Icon icon={Anchor} size="sm" /><span>{banner}</span></div>}
      <div className="sea-table" data-sea="table">
        {showList ? (
          <DataTable
            data={list} columns={columns} getId={idOf} label={t('Schiffe im Kartenausschnitt', 'Vessels in the map view')} hideToolbar
            onActive={selectVessel} onOpen={openVessel} rowMenu={(v) => vesselMenu(v, t)} rowUnconfirmed={(v) => v.outdated}
            emptyText={t('Keine Schiffe', 'No vessels')}
          />
        ) : <StateNotice view={base} filtered={filtered && base.vessels.length > 0} onClear={clear} />}
      </div>
    </div>
  );
}

/* ── Seitenleiste ─────────────────────────────────────────────────────── */
export default function MaritimeSide() {
  const t = useT();
  const now = useNow(1000);
  const active = useSetting('map.activeLayers');
  const regionSetting = useSetting('maritime.embedRegion');
  const tab = useSeaUi((s) => s.tab);
  const view = useVessels({ inView: true });
  const on = vesselLayersActive(active);
  const en = t.locale !== 'de-DE';
  const embed = view.mode === 'embed';

  // Native Ebene läuft, solange die Ansicht offen ist
  useEffect(() => enterRadarView(), []);

  const state: { word: string; tone: string } = embed
    ? { word: t('EINBETTUNG', 'EMBED'), tone: 'is-info' }
    : ({
      off: { word: t('AUS', 'OFF'), tone: '' }, hidden: { word: t('PAUSE', 'PAUSED'), tone: '' }, 'no-coverage': { word: t('KEINE ABDECKUNG', 'NO COVERAGE'), tone: 'is-warn' },
      loading: { word: t('LÄDT', 'LOADING'), tone: '' }, ok: view.stale ? { word: t('VERALTET', 'STALE'), tone: 'is-warn' } : { word: 'LIVE', tone: 'is-live' },
      empty: { word: t('KEINE TREFFER', 'NO RESULTS'), tone: '' }, error: { word: t('FEHLER', 'ERROR'), tone: 'is-critical' },
      'rate-limited': { word: t('PAUSE', 'PAUSED'), tone: 'is-warn' }, blocked: { word: t('GESPERRT', 'BLOCKED'), tone: 'is-critical' },
    } satisfies Record<VesselView['status'], { word: string; tone: string }>)[view.status];

  const cov = view.coverage;
  const covText = cov.native === 'full' ? t('vollständig', 'full') : cov.native === 'partial' ? t(`teilweise (${Math.round(cov.share * 100)} % des Ausschnitts)`, `partial (${Math.round(cov.share * 100)} % of the view)`) : t('keine', 'none');
  const hasNative = !embed && (view.status === 'ok' || view.status === 'empty');
  // Revier, das zum Kartenausschnitt passt (oder das die Einbettung zeigt)
  const activeRegion = embed ? view.embed?.region?.id ?? null : cov.embedRegion?.id ?? null;
  const vfOn = vesselFinderEnabled();
  const regionMenu = (r: EmbedRegion) => (e: React.MouseEvent) => openMenu(e, [
    { label: t('Karte auf dieses Revier setzen', 'Move the map to this area'), icon: MapPinned, run: () => goToRegion(r.id) },
    { label: `${t.bi(VESSELFINDER_WINDOW.action)} – ${t.bi(r)}`, icon: AppWindow, disabled: !vfOn, run: () => void openLive(r.id, t.bi(r)) },
  ]);

  return (
    <div className="sea-side" data-sea="side" data-status={view.status} data-mode={view.mode} data-choice={view.choice}>
      <header className="ui-panel-head sea-head">
        <Icon icon={Ship} />
        <h2>{t('Schiffsradar', 'Vessel radar')}</h2>
        <span className={cx('sea-state', state.tone)} data-sea="state"><i className="ui-dot" />{state.word}</span>
        <span className="ui-spacer" />
        {!embed && (
          <>
            <IconButton size="sm" icon={RefreshCw} loading={view.loading} disabled={!on || view.status === 'no-coverage' || view.status === 'hidden'} label={t('Jetzt abrufen', 'Request now')} onClick={() => retry(active)} />
            <Switch checked={on} onChange={setRadar} label={t('Nativ', 'Native')} />
          </>
        )}
      </header>

      <div className="sea-mode" data-sea="mode">
        <div className="sea-mode-row">
          <span className="ui-caps">{t('Betriebsart', 'Mode')}</span>
          <Segmented
            size="sm" label={t('Betriebsart des Schiffsradars', 'Vessel radar mode')} value={view.choice} onChange={(v) => chooseMode(v as ModeChoice)}
            options={(['auto', 'embed', 'native'] as ModeChoice[]).map((m) => ({
              value: m, label: t.bi(MODE_LABEL[m]),
              title: m === 'auto' ? t('Native Symbole; ohne Abdeckung: Live-Karte von VesselFinder im eigenen Fenster', 'Native symbols; without coverage: live map by VesselFinder in a separate window')
                : m === 'embed' ? t('Ausdrückliche Wahl: offizielle Karte von VesselFinder eingebettet im isolierten Rahmen', 'Explicit choice: official VesselFinder map embedded in an isolated frame')
                  : t('Immer die eigene Karte; Daten gibt es nur für finnische Gewässer', 'Always the own map; data exists for Finnish waters only'),
            }))}
          />
        </div>
        <div className="sea-status" data-sea="status">
          <span data-sea="effective">
            <i>{t('Wirksam', 'Effective')}</i>{embed ? t('eingebettete VesselFinder-Karte', 'embedded VesselFinder map') : t('native Symbole', 'native symbols')}
            {!embed && cov.native !== 'full' && <em> · {t('Live-Schiffe hier: VesselFinder-Fenster', 'live ships here: VesselFinder window')}</em>}
          </span>
          <Tooltip content={`${t.bi(cov.area.name)}. ${t.bi(cov.area.basis)}`}>
            <span data-sea="coverage" tabIndex={0} className={cx(cov.native === 'none' && 'is-none', cov.native === 'partial' && 'is-part')}><i>{t('Native Abdeckung', 'Native coverage')}</i>{covText}</span>
          </Tooltip>
          {!embed && <span><i>{t('Quelle', 'Source')}</i>{SOURCE_NAME['digitraffic-ais'] ?? 'Digitraffic'}</span>}
          {!embed && view.status !== 'no-coverage' && <span data-sea="fetched"><i>{t('Abruf', 'Fetched')}</i>{view.fetchedAt ? <>{utcClock(view.fetchedAt)} <em>· {t('vor', '')} {durationText(Math.max(0, (now - view.fetchedAt) / 1000), en)}{en ? ' ago' : ''}</em></> : '–'}</span>}
          {!embed && <span data-sea="counts"><i>{t('Schiffe', 'Vessels')}</i>{hasNative ? <><b>{fmtNum(view.inViewTotal)}</b> {t('im Ausschnitt', 'in view')} · {fmtNum(view.total)} {t('gesamt', 'total')}</> : '–'}</span>}
        </div>
      </div>

      {!embed && <LiveShips view={view} />}

      <div className="sea-regions" data-sea="regions">
        <span className="ui-caps">{t('Reviere', 'Areas')}</span>
        <div className="sea-region-list" role="group" aria-label={t('Priorisierte Reviere: Karte dorthin setzen oder Live-Schiffe bei VesselFinder öffnen', 'Priority areas: move the map there or open live ships at VesselFinder')}>
          {EMBED_REGIONS.map((r) => (
            <span key={r.id} className={cx('sea-rchip', activeRegion === r.id && 'is-on')} data-region={r.id} onContextMenu={regionMenu(r)}>
              <Tooltip content={t('Karte auf dieses Revier setzen', 'Move the map to this area')}>
                <button type="button" className="sea-rchip-go" aria-pressed={activeRegion === r.id} onClick={() => goToRegion(r.id)}>{t.bi(r)}</button>
              </Tooltip>
              <Tooltip content={vfOn ? `${t.bi(VESSELFINDER_WINDOW.action)} – ${t.bi(r)}${LIVE_IN_WINDOW ? '' : t(' (im Standardbrowser)', ' (in the default browser)')}` : t.bi(DISABLED_NOTE)}>
                <button
                  type="button" className="sea-rchip-vf" aria-disabled={!vfOn || undefined} data-sea="vf-region"
                  aria-label={`${t.bi(VESSELFINDER_WINDOW.action)} – ${t.bi(r)}`} onClick={() => { if (vfOn) void openLive(r.id, t.bi(r)); }}
                >
                  <Icon icon={AppWindow} size="sm" />
                </button>
              </Tooltip>
            </span>
          ))}
          <button type="button" className={cx('sea-chip is-native', !embed && view.coverage.native !== 'none' && 'is-on')} data-region="native" onClick={goToNative} title={t('Einziges Gebiet mit nativen AIS-Daten (Digitraffic, CC BY 4.0)', 'The only area with native AIS data (Digitraffic, CC BY 4.0)')}>
            <Icon icon={MapPinned} size="sm" />{t.bi(NATIVE_HOME)}
          </button>
          {embed && regionSetting && (
            <button type="button" className="sea-chip is-link" onClick={() => setEmbedRegion(null)} title={t('Die Einbettung folgt wieder dem Kartenausschnitt', 'The embed follows the map view again')}>{t('Revier lösen', 'Release area')}</button>
          )}
        </div>
      </div>

      <Tabs
        variant="line" label={t('Inhalt der Seitenleiste', 'Side panel content')} value={tab} onChange={(id) => useSeaUi.setState({ tab: id as SeaTab })}
        items={[
          { id: 'vessels', label: t('Schiffe', 'Vessels'), icon: Ship, count: hasNative ? view.inViewTotal : undefined },
          { id: 'ports', label: t('Häfen', 'Ports'), icon: Anchor },
          { id: 'weather', label: t('Seewetter', 'Sea state'), icon: Waves },
          { id: 'layers', label: t('Ebenen', 'Layers'), icon: Layers, count: EMODNET_IDS.filter((id) => active.includes(id)).length || undefined },
        ]}
      />
      <div className="sea-body">
        {tab === 'vessels' ? <VesselList /> : tab === 'ports' ? <PortsBody /> : tab === 'layers' ? <SeaLayers /> : <SeaWeather />}
      </div>

      <footer className="sea-foot" data-sea="civil">
        <Icon icon={ShieldCheck} size="sm" />
        <span>
          {t('Nur ziviler Schiffsverkehr.', 'Civil shipping only.')}{' '}
          {embed ? t('Die eingebettete Karte ist ein Angebot von VesselFinder; GOTHAM filtert und speichert daraus nichts.', 'The embedded map is a VesselFinder service; GOTHAM filters and stores nothing from it.')
            : view.fetchedAt == null || view.status === 'no-coverage' || view.status === 'off' ? t('Schiffe mit AIS-Typ 35 (militärische Operationen) werden ausgefiltert.', 'Vessels with AIS type 35 (military operations) are filtered out.')
              : t(`Letzte Antwort: ${fmtNum(view.counts.received)} Positionen, davon ${fmtNum(view.counts.military)} mit AIS-Typ 35 (militärisch) ausgefiltert, ${fmtNum(view.counts.nonVessel)} keine Schiffe (Seezeichen, Funkstellen), ${fmtNum(view.counts.dropped)} zu alt. ${fmtNum(view.counts.noStatic)} ohne Stammdaten: Typ unbekannt, dort kann der Filter nicht greifen.`,
                `Last response: ${fmtNum(view.counts.received)} positions; ${fmtNum(view.counts.military)} with AIS type 35 (military) filtered out, ${fmtNum(view.counts.nonVessel)} not vessels (aids to navigation, stations), ${fmtNum(view.counts.dropped)} too old. ${fmtNum(view.counts.noStatic)} without master data: type unknown, the filter cannot apply there.`)}
          {!embed && hasNative && view.staticStale && ` ${t('Die Schiffsstammdaten sind veraltet (letzter Abruf fehlgeschlagen).', 'The vessel master data is stale (last request failed).')}`}
          {!embed && ` ${view.attribution}.`}
        </span>
      </footer>
    </div>
  );
}
