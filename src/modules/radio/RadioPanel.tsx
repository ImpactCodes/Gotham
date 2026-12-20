/**
 * Panel `radio` (Weltradio): oben die Wiedergabe mit Tuner über die Sender im Kartenausschnitt, darunter die Senderliste
 * mit Suche und Rubriken (zugleich Legende der Kartenfarben), unten Quelle und Stand. Die Sender lädt die Ebene „Weltradio“;
 * ist sie aus, sagt das Panel das, statt eine leere Liste zu zeigen.
 */
import './radio.css';
import { useMemo, useState } from 'react';
import {
  Crosshair, ExternalLink, FilterX, MoreHorizontal, PanelTopOpen, Play, Power, Radio, RadioTower, RefreshCw, SkipBack, SkipForward, Square, VolumeX,
} from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtKm, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { refreshLayer, setLayer, useLayer } from '@/core/layer-runtime';
import { failLabel } from '@/core/source';
import { toastError, type MenuItem } from '@/core/store';
import { HeaderSlot, usePanelFrame } from '@/shell/slots';
import {
  BlockedState, Button, cx, DataTable, EmptyState, ErrorState, Icon, IconButton, LoadingState, MenuButton, SearchField, Slider, SourceStamp, Tooltip,
  type DataColumn,
} from '@/ui';
import {
  CATEGORY_COLOR, CATEGORY_LABEL, CATEGORY_ORDER, distanceKm, formatText, placeText, RADIO_LAYER, radioSupported, tunerStations, useRadioPlayer,
  useRadioView, VIEW_LIMIT, type RadioCategory, type RadioStation, type RadioView,
} from './logic';
import { CategoryTag, DirectoryCredit, ErrorNotice, lookOf, NowPlaying, StatusLine, VolumeControl } from './parts';
import {
  DIRECTORY_URL, isActive, listen, openStation, setStartMuted, setVolume, showStation, step, stop, togglePlay, toggleMute, useStartMuted,
} from './state';

const idOf = (s: RadioStation) => s.uuid;

/** Mitte eines Ausschnitts, auch über die Datumsgrenze */
function centerOf([w, s, e, n]: RadioView['bbox']): { lat: number; lon: number } {
  const width = w <= e ? e - w : e + 360 - w;
  let lon = w + width / 2;
  if (lon > 180) lon -= 360;
  return { lat: (s + n) / 2, lon };
}

const matches = (s: RadioStation, q: string) =>
  !q || [s.name, s.state, s.country, s.countryCode, s.codec, ...s.tags, ...s.languages].some((x) => x.toLowerCase().includes(q));

const reload = () => refreshLayer(RADIO_LAYER).catch((e) => toastError('Radio Browser', e));

/* ── Wiedergabe oben ──────────────────────────────────────────────────── */
function Deck({ tuner, center }: { tuner: RadioStation[]; center: { lat: number; lon: number } | null }) {
  const t = useT();
  const player = useRadioPlayer();
  const station = player.station;
  const look = lookOf(player, t);
  const active = isActive(player.status);
  const supported = radioSupported();
  const at = station ? tuner.findIndex((s) => s.uuid === station.uuid) : -1;
  // Beim Ziehen zeigt der Tuner den Sender an, gespielt wird erst beim Loslassen
  const [drag, setDrag] = useState<number | null>(null);
  const shownAt = drag ?? Math.max(0, at);
  const preview = drag != null ? tuner[drag] : null;
  const showError = !!player.error && (player.status === 'error' || player.error.kind === 'replaced');

  const onKey = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.altKey || e.metaKey) return;
    const k = e.key.toLowerCase();
    if (k === ' ' || k === 'k') togglePlay();
    else if (k === 'm') toggleMute();
    else if (k === 'arrowright') step(1);
    else if (k === 'arrowleft') step(-1);
    else if (k === 'arrowup') setVolume(Math.min(1, player.volume + 0.05));
    else if (k === 'arrowdown') setVolume(Math.max(0, player.volume - 0.05));
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const noTuner = t('Keine Sender im Kartenausschnitt', 'No stations in the map view');
  const category: RadioCategory = station?.categories[0] ?? 'other';

  return (
    <section
      className="rd-deck" tabIndex={0} onKeyDown={onKey} data-rd="deck" data-state={look.key}
      aria-label={t('Wiedergabe Weltradio. Leertaste spielt oder stoppt, M schaltet stumm, Pfeile links und rechts wechseln den Sender, hoch und runter die Lautstärke.', 'World radio playback. Space plays or stops, M mutes, left and right arrows change station, up and down the volume.')}
    >
      <div className="rd-deck-head">
        <span className="rd-deck-icon" style={{ color: station ? CATEGORY_COLOR[category] : undefined }}><Icon icon={RadioTower} size="lg" /></span>
        <div className="rd-deck-text">
          {station ? (
            <>
              <button type="button" className="rd-deck-name ui-truncate" onClick={() => openStation(station)} title={t('Senderfenster öffnen', 'Open station window')} data-rd="current">{station.name}</button>
              <span className="rd-deck-sub ui-truncate">{[placeText(station), formatText(station)].filter(Boolean).join(' · ')}</span>
            </>
          ) : (
            <>
              <strong className="rd-deck-name is-none">{t('Kein Sender gewählt', 'No station selected')}</strong>
              <span className="rd-deck-sub ui-truncate">{tuner.length ? t('Abspielen wählt den Sender, der der Kartenmitte am nächsten liegt.', 'Play picks the station nearest to the map centre.') : t('Einen Sender auf der Karte oder in der Liste anklicken.', 'Click a station on the map or in the list.')}</span>
            </>
          )}
        </div>
        <StatusLine look={look} state={player} />
      </div>

      {showError && player.error && <ErrorNotice compact error={player.error} onRetry={() => station && listen(station)} onNext={tuner.length ? () => step(1) : undefined} />}
      {!showError && station && (active || player.title) && <NowPlaying title={player.title} />}

      {supported ? (
        <div className="rd-deck-controls">
          <IconButton icon={SkipBack} label={tuner.length ? t('Vorheriger Sender in der Nähe (Pfeil links)', 'Previous station nearby (left arrow)') : noTuner} disabled={!tuner.length} onClick={() => step(-1)} data-rd="prev" />
          {active
            ? <Button icon={Square} onClick={stop} data-rd="stop">{t('Stopp', 'Stop')}</Button>
            : <Button variant="primary" icon={Play} onClick={togglePlay} disabled={!station && !tuner.length} tooltip={!station && !tuner.length ? noTuner : undefined} data-rd="play">{t('Abspielen', 'Play')}</Button>}
          <IconButton icon={SkipForward} label={tuner.length ? t('Nächster Sender in der Nähe (Pfeil rechts)', 'Next station nearby (right arrow)') : noTuner} disabled={!tuner.length} onClick={() => step(1)} data-rd="next" />
          <VolumeControl state={player} />
          {tuner.length > 1 && (
            <div className="rd-tuner" data-rd="tuner">
              <span className="ui-caps">{t('Tuner', 'Tuner')}</span>
              <Slider
                hideLabel label={t('Tuner: Sender im Kartenausschnitt, nächste zur Kartenmitte zuerst', 'Tuner: stations in the map view, nearest to the map centre first')}
                min={0} max={tuner.length - 1} step={1} value={shownAt}
                onChange={(v) => setDrag(v)}
                onCommit={(v) => { setDrag(null); const s = tuner[v]; if (s && s.uuid !== station?.uuid) listen(s); }}
                format={(v) => `${fmtNum(v + 1)}/${fmtNum(tuner.length)}`}
              />
            </div>
          )}
        </div>
      ) : (
        <BlockedState compact title={t('Wiedergabe hier nicht möglich', 'Playback not possible here')} detail={t('Diesem Fenster fehlt MediaSource für MP3 und AAC.', 'This window lacks MediaSource for MP3 and AAC.')} />
      )}
      {preview && (
        <div className="rd-preview" role="status">
          {t('Tuner', 'Tuner')}: <b>{preview.name}</b>{center && <span className="ui-faint"> · {fmtKm(distanceKm(center, preview))} {t('von der Kartenmitte', 'from the map centre')}</span>}
        </div>
      )}
    </section>
  );
}

/* ── Senderliste ──────────────────────────────────────────────────────── */
function StationList({ view, tuner, center }: { view: RadioView; tuner: RadioStation[]; center: { lat: number; lon: number } }) {
  const t = useT();
  const currentUuid = useRadioPlayer((s) => (s.station ? s.station.uuid : null));
  const status = useRadioPlayer((s) => s.status);
  const [text, setText] = useState('');
  const [cats, setCats] = useState<RadioCategory[]>([]);
  const q = text.trim().toLowerCase();

  const counts = useMemo(() => {
    const c = Object.fromEntries(CATEGORY_ORDER.map((k) => [k, 0])) as Record<RadioCategory, number>;
    for (const s of view.stations) for (const k of s.categories) c[k] += 1;
    return c;
  }, [view.stations]);
  const list = useMemo(() => tuner.filter((s) => matches(s, q) && (!cats.length || s.categories.some((c) => cats.includes(c)))), [tuner, q, cats]);
  const toggleCat = (c: RadioCategory) => setCats((old) => (old.includes(c) ? old.filter((x) => x !== c) : [...old, c]));
  const clear = () => { setText(''); setCats([]); };
  const filtered = !!q || cats.length > 0;
  const playing = isActive(status);

  const columns = useMemo((): DataColumn<RadioStation>[] => [
    {
      id: 'name', header: t('Sender', 'Station'), value: (s) => s.name, grow: true, minWidth: 140, hideable: false, filterable: false,
      cell: (s) => {
        const on = s.uuid === currentUuid;
        return (
          <span className={cx('rd-row-name', on && 'is-on')}>
            <button type="button" className="rd-row-play" aria-label={on && playing ? t(`${s.name} läuft`, `${s.name} is playing`) : t(`${s.name} abspielen`, `Play ${s.name}`)} onClick={(e) => { e.stopPropagation(); listen(s); }} data-rd="row-play" data-uuid={s.uuid}>
              <Icon icon={on && playing ? RadioTower : Play} size="sm" />
            </button>
            <button type="button" className="rd-row-open ui-truncate" onClick={(e) => { e.stopPropagation(); openStation(s, view.fetchedAt); }} title={t('Senderfenster öffnen', 'Open station window')}>{s.name}</button>
          </span>
        );
      },
    },
    { id: 'place', header: t('Ort', 'Place'), value: (s) => placeText(s), width: 116, filterable: false, cell: (s) => <span className="ui-truncate" title={placeText(s)}>{placeText(s) || <span className="ui-faint">–</span>}</span> },
    { id: 'cat', header: t('Rubrik', 'Category'), value: (s) => s.categories[0] ?? 'other', width: 112, filterable: false, cell: (s) => <CategoryTag category={s.categories[0] ?? 'other'} className="ui-truncate" /> },
    {
      id: 'format', header: 'kbit/s', value: (s) => formatText(s), width: 76, mono: true, filterable: false,
      cell: (s) => <span title={formatText(s)}>{s.codec}{s.bitrate ? ` ${s.bitrate}` : ''}</span>,
    },
    { id: 'km', header: 'km', type: 'number', align: 'end', mono: true, width: 56, filterable: false, value: (s) => Math.round(distanceKm(center, s)), cell: (s) => fmtNum(Math.round(distanceKm(center, s))) },
    { id: 'clicks', header: t('24 h', '24 h'), type: 'number', align: 'end', mono: true, width: 56, filterable: false, value: (s) => s.clicks, cell: (s) => fmtNum(s.clicks) },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [t.locale, currentUuid, playing, center, view.fetchedAt]);

  const rowMenu = (s: RadioStation): MenuItem[] => [
    { label: t('Abspielen', 'Play'), icon: Play, run: () => listen(s) },
    { label: t('Senderfenster öffnen', 'Open station window'), icon: PanelTopOpen, run: () => openStation(s, view.fetchedAt) },
    { label: t('Auf der Karte zeigen', 'Show on the map'), icon: Crosshair, run: () => showStation(s) },
    ...(s.homepage ? [{ label: t('Seite des Senders', "Station's website"), icon: ExternalLink, run: () => void openExternal(s.homepage!) }] : []),
  ];

  return (
    <div className="rd-listwrap">
      <div className="rd-tools">
        <SearchField
          value={text} onChange={setText} className="rd-search" label={t('Sender suchen', 'Search stations')}
          placeholder={t('Name, Ort, Sprache, Schlagwort', 'Name, place, language, tag')}
          trailing={filtered ? <span className="rd-hits">{fmtNum(list.length)}/{fmtNum(tuner.length)}</span> : undefined}
        />
        <div className="rd-cats" role="group" aria-label={t('Rubriken: Legende der Kartenfarben und Filter', 'Categories: legend of the map colours and filter')} data-rd="legend">
          {CATEGORY_ORDER.map((c) => (
            <button
              key={c} type="button" className={cx('rd-chip', cats.includes(c) && 'is-on', !counts[c] && 'is-zero')} aria-pressed={cats.includes(c)} onClick={() => toggleCat(c)} data-cat={c}
              title={t(`${t.bi(CATEGORY_LABEL[c])}: aus Schlagwörtern abgeleitet`, `${t.bi(CATEGORY_LABEL[c])}: derived from tags`)}
            >
              <i style={{ background: CATEGORY_COLOR[c] }} aria-hidden />{t.bi(CATEGORY_LABEL[c])}<b>{fmtNum(counts[c])}</b>
            </button>
          ))}
          {cats.length > 0 && <IconButton size="sm" icon={FilterX} label={t('Rubrikfilter aufheben', 'Clear category filter')} onClick={() => setCats([])} />}
        </div>
      </div>
      <div className="rd-table" data-rd="table">
        {list.length ? (
          <DataTable
            data={list} columns={columns} getId={idOf} label={t('Sender im Kartenausschnitt', 'Stations in the map view')} hideToolbar
            onOpen={listen} rowMenu={rowMenu} rowTone={(s) => CATEGORY_COLOR[s.categories[0] ?? 'other']} emptyText={t('Keine Sender', 'No stations')}
          />
        ) : (
          <EmptyState compact icon={FilterX} title={t('Kein Sender passt zu Suche und Rubrik', 'No station matches search and category')} actions={<Button size="sm" icon={FilterX} onClick={clear}>{t('Filter zurücksetzen', 'Reset filters')}</Button>} />
        )}
      </div>
    </div>
  );
}

/* ── Panel ────────────────────────────────────────────────────────────── */
export default function RadioPanel() {
  const t = useT();
  const view = useRadioView((s) => s.view);
  const layer = useLayer(RADIO_LAYER);
  const player = useRadioPlayer();
  const startMuted = useStartMuted();
  const look = lookOf(player, t);
  const tuner = useMemo(() => tunerStations(view), [view]);
  const center = useMemo(() => (view ? centerOf(view.bbox) : null), [view]);
  const on = layer.status !== 'off';
  const station = player.station;
  // Der Titel nennt den Sender, damit er auch bei sehr wenig Höhe sichtbar bleibt
  usePanelFrame({
    count: on && view ? view.stations.length : undefined, live: !!look.live,
    title: station && player.status !== 'idle' ? `${t('Weltradio', 'World radio')} · ${station.name}` : undefined,
  });

  const menu = (): MenuItem[] => [
    { label: t('Beim Abspielen stumm starten', 'Start muted when playing'), icon: VolumeX, checked: startMuted, run: () => setStartMuted(!startMuted) },
    { separator: true },
    ...(station ? [
      { label: t('Senderfenster öffnen', 'Open station window'), icon: PanelTopOpen, run: () => openStation(station) },
      { label: t('Sender auf der Karte zeigen', 'Show station on the map'), icon: Crosshair, run: () => showStation(station) },
      ...(station.homepage ? [{ label: t('Seite des Senders', "Station's website"), icon: ExternalLink, run: () => void openExternal(station.homepage!) }] : []),
      { separator: true },
    ] : []),
    { label: t('Senderliste neu laden', 'Reload station list'), icon: RefreshCw, disabled: !on, run: reload },
    { label: on ? t('Ebene „Weltradio“ ausschalten', 'Switch off “World radio” layer') : t('Ebene „Weltradio“ einschalten', 'Switch on “World radio” layer'), icon: Power, run: () => setLayer(RADIO_LAYER, !on) },
    { label: t('Radio Browser (Verzeichnis)', 'Radio Browser (directory)'), icon: ExternalLink, run: () => void openExternal(DIRECTORY_URL) },
  ];

  const err = layer.error;
  let body: React.ReactNode;
  if (!on) {
    body = (
      <EmptyState
        icon={Power} title={t('Ebene „Weltradio“ ist aus', 'The “World radio” layer is off')}
        detail={t('Es werden keine Sender geladen. Eingeschaltet zeigt die Karte Sender aus dem Verzeichnis Radio Browser; diese Liste folgt dem Kartenausschnitt.', 'No stations are loaded. When on, the map shows stations from the Radio Browser directory; this list follows the map view.')}
        actions={<Button variant="primary" icon={Power} onClick={() => setLayer(RADIO_LAYER, true)} data-rd="layer-on">{t('Einschalten', 'Switch on')}</Button>}
      />
    );
  } else if (layer.status === 'error' && !view) {
    body = <ErrorState title={t('Senderverzeichnis nicht erreichbar', 'Station directory not reachable')} detail={err ? `${failLabel(err.kind)}: ${err.message}` : layer.note ? t.bi(layer.note) : undefined} onRetry={reload} />;
  } else if (layer.status === 'blocked') {
    body = <BlockedState title={err ? failLabel(err.kind) : t('Quelle gesperrt', 'Source blocked')} detail={layer.note ? t.bi(layer.note) : err?.message} />;
  } else if (!view) {
    body = <LoadingState title={t('Senderverzeichnis wird gelesen', 'Reading the station directory')} detail={t('Radio Browser: beliebteste Sender weltweit samt Nachrichten-, Wetter- und Verkehrssendern; ab Zoomstufe 4 dazu alle Sender im Umkreis der Kartenmitte.', 'Radio Browser: most popular stations worldwide including news, weather and traffic stations; from zoom level 4 also every station around the map centre.')} />;
  } else if (!view.stations.length) {
    body = <EmptyState icon={Radio} title={t('Keine Sender im Kartenausschnitt', 'No stations in the map view')} detail={t('Das Verzeichnis kennt hier keinen abspielbaren Sender mit Standort. Karte verschieben oder herauszoomen.', 'The directory knows no playable station with a location here. Move or zoom out the map.')} />;
  } else {
    body = <StationList view={view} tuner={tuner} center={center!} />;
  }

  return (
    <div className="rd-panel" data-rd="panel" data-layer={layer.status}>
      {look.key !== 'none' && <HeaderSlot place="meta"><span className={cx('rd-meta', `is-${look.tone}`)} data-rd="meta">{look.label}</span></HeaderSlot>}
      <HeaderSlot><MenuButton iconOnly icon={MoreHorizontal} label={t('Weltradio: weitere Aktionen', 'World radio: more actions')} items={menu} placement="bottom-end" /></HeaderSlot>
      <Deck tuner={tuner} center={center} />
      {on && view && layer.status === 'error' && (
        <div className="rd-banner is-warn" role="status">
          {t('Letzter Abruf fehlgeschlagen, die Liste stammt aus einem früheren Abruf.', 'Last request failed, the list is from an earlier request.')}
          {err && <span className="ui-faint"> {failLabel(err.kind)}</span>}
          <Button size="sm" icon={RefreshCw} onClick={reload}>{t('Erneut versuchen', 'Retry')}</Button>
        </div>
      )}
      <div className="rd-body">{body}</div>
      <footer className="rd-foot">
        <DirectoryCredit />
        {on && view && (
          <span className="rd-foot-view">
            <SourceStamp source={t('Senderliste', 'Station list')} fetchedAt={view.fetchedAt} stale={view.stale} />
            <Tooltip content={t(`Höchstens ${fmtNum(VIEW_LIMIT)} Sender je Ausschnitt, nach Beliebtheit (Abrufe der letzten 24 Stunden laut Radio Browser). ${view.scope === 'region' ? 'Ab Zoomstufe 4: weltweite Auswahl plus alle Sender im Umkreis der Kartenmitte.' : 'Weit herausgezoomt: weltweite Auswahl der beliebtesten Sender samt Nachrichten-, Wetter- und Verkehrssendern.'}`, `At most ${fmtNum(VIEW_LIMIT)} stations per view, by popularity (plays in the last 24 hours per Radio Browser). ${view.scope === 'region' ? 'From zoom level 4: worldwide selection plus every station around the map centre.' : 'Zoomed out: worldwide selection of the most popular stations including news, weather and traffic stations.'}`)}>
              <span className="rd-foot-count" tabIndex={0}>
                {view.inView > view.stations.length
                  ? t(`${fmtNum(view.stations.length)} von ${fmtNum(view.inView)} im Ausschnitt`, `${fmtNum(view.stations.length)} of ${fmtNum(view.inView)} in view`)
                  : t(`${fmtNum(view.stations.length)} im Ausschnitt`, `${fmtNum(view.stations.length)} in view`)}
                {' · '}{view.scope === 'region' ? t('Umkreis', 'nearby') : t('weltweit', 'worldwide')}
              </span>
            </Tooltip>
          </span>
        )}
        <span className="rd-foot-note">{t('Standorte und Schlagwörter: Nutzerangaben, nicht geprüft.', 'Locations and tags: user entries, not verified.')}</span>
      </footer>
    </div>
  );
}
