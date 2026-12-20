/**
 * Ansicht OPERATIONS im Hauptfenster: Layout wählen, Monitor wählen, starten oder das laufende Fenster umschalten und beenden;
 * Aufteilung, Ebenen, Ticker, Stadt und Kartenausschnitt je Layout anpassen und zurücksetzen.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Building2, Check, Crosshair, MonitorPlay, Play, Power, RotateCcw, SlidersHorizontal, Undo2 } from 'lucide-react';
import { fmtTime } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { IN_TAURI } from '@/core/rpc';
import { DEFAULTS, setCustom, setSetting, useCustom, useSetting } from '@/core/settings';
import { toast, toastError, useMap } from '@/core/store';
import type { LayerCategory } from '@/core/types';
import { Badge, Button, confirmDialog, cx, Field, Icon, MultiSelect, Segmented, type Option } from '@/ui';
import { categoryLabel } from '@/modules/news/logic';
import { CHANNELS } from '@/modules/tv/logic';
import { ALL_CITIES, parseCamFilter } from '@/modules/webcams/filters';
import { REGIONS } from '@/modules/webcams/regions';
import {
  hasMap, isCustomised, isOpsLayoutId, LAYOUT_LIST, LAYOUTS, listMonitors, postOps, resetLayout, setLayoutLayers, setLayoutView, startOps, stopOps,
  useLayoutState, useOpsLink, type OpsCity, type OpsLayoutDef, type OpsLayoutId,
} from './logic';
import { CityPicker, MonitorPicker, type MonitorState } from './parts';
import { OPS_WINDOW_ONLY, validZoom, withName, ZOOM_KEY, ZOOMS, zoomText } from './scope';
import { Schematic } from './Schematic';
import './ops.css';

const CATEGORY: Record<LayerCategory, [string, string]> = {
  geopolitics: ['Geopolitik', 'Geopolitics'], security: ['Sicherheitslage', 'Security'], aviation: ['Luftfahrt', 'Aviation'], maritime: ['Schifffahrt', 'Maritime'],
  nature: ['Natur und Umwelt', 'Nature and environment'], infrastructure: ['Wirtschaft und Infrastruktur', 'Economy and infrastructure'],
  germany: ['Deutschland', 'Germany'], own: ['Eigene Daten', 'Own data'],
};
const validCity = (c: unknown): c is OpsCity =>
  !!c && typeof c === 'object' && typeof (c as OpsCity).name === 'string' && Number.isFinite((c as OpsCity).lat) && Number.isFinite((c as OpsCity).lon);

function useMonitorState(): [MonitorState, () => void] {
  const [state, setState] = useState<MonitorState>(IN_TAURI ? { status: 'loading' } : { status: 'browser' });
  const load = useCallback(() => {
    if (!IN_TAURI) return;
    setState({ status: 'loading' });
    listMonitors().then(
      (list) => setState({ status: 'ok', list: list ?? [] }),
      (e: unknown) => setState({ status: 'error', message: e instanceof Error ? e.message : String(e) }),
    );
  }, []);
  useEffect(load, [load]);
  return [state, load];
}

export default function Launcher() {
  const t = useT();
  const stored = useSetting('ops.layout');
  const [selected, setSelected] = useState<OpsLayoutId>(isOpsLayoutId(stored) ? stored : 'germany');
  const monitor = useSetting('ops.monitor');
  const [monitors, reloadMonitors] = useMonitorState();
  const running = useOpsLink((s) => s.running);
  const starting = useOpsLink((s) => s.starting);
  const [busy, setBusy] = useState<OpsLayoutId | null>(null);

  // Beim Öffnen fragen, ob schon ein Operations-Fenster läuft (Antwort kommt beim Dienst `ops.watch` an)
  useEffect(() => { postOps({ t: 'who' }); }, []);
  // Ein Start ohne Antwort gilt nach 15 s als gescheitert
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!starting) return;
    const timer = setTimeout(() => setNow(Date.now()), 15_500 - (Date.now() - starting.at));
    return () => clearTimeout(timer);
  }, [starting]);
  const pending = starting && now - starting.at < 15_000 && Date.now() - starting.at < 15_000 ? starting : null;

  const start = async (id: OpsLayoutId) => {
    setSelected(id);
    if (running?.layout === id) return void toast('info', tr(`${LAYOUTS[id].label} läuft bereits.`, `${LAYOUTS[id].label} is already running.`));
    setBusy(id);
    try {
      const how = await startOps(id, { monitor });
      const label = LAYOUTS[id].label;
      if (how === 'switched') toast('ok', tr(`Operations Mode wechselt zu ${label}.`, `Operations mode switches to ${label}.`));
      else toast('info', IN_TAURI ? tr(`${label} startet im Vollbild.`, `${label} starts in fullscreen.`) : tr(`${label} öffnet sich in einem neuen Fenster. Vollbild dort mit F11 oder dem Knopf in der Leiste.`, `${label} opens in a new window. Fullscreen there via F11 or the button in the bar.`));
    } catch (e) {
      toastError(tr('Operations Mode nicht gestartet', 'Operations mode not started'), e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="ops-home">
      <div className="ops-col">
        <section className="ops-card" aria-labelledby="ops-h-title">
          <header className="ops-card-head"><Icon icon={MonitorPlay} /><h2 id="ops-h-title">Operations Mode</h2></header>
          <div className="ops-card-body">
            <p className="ops-lead">
              {t('Vollbild für einen zweiten Monitor mit neun Layouts. Wechsel über die Leiste, Alt+1 bis Alt+9 oder die Befehlspalette. ',
                'Fullscreen for a second monitor with nine layouts. Switch via the bar, Alt+1 to Alt+9 or the command palette. ')}
              <b>{t('Esc beendet ihn', 'Esc exits it')}</b>
              {OPS_WINDOW_ONLY
                ? t('. Ebenen, Ausschnitt und Vorgaben gelten nur dort.', '. Layers, map view and settings apply only there.')
                : t(' und stellt Ebenen, Kartenausschnitt und Panel-Vorgaben wie vorher her.', ' and restores layers, map view and panel settings as before.')}
            </p>
            <RunState running={running} pending={pending} />
          </div>
        </section>

        {/* Die Liste ist die Hauptaufgabe: Sie bekommt den Platz, Monitor und Größe stehen darunter */}
        <section className="ops-card is-fill" aria-labelledby="ops-h-layouts">
          <header className="ops-card-head"><Icon icon={SlidersHorizontal} /><h3 id="ops-h-layouts">{t('Layouts', 'Layouts')}</h3></header>
          <LayoutList selected={selected} onSelect={setSelected} onStart={(id) => void start(id)} running={running?.layout ?? pending?.layout ?? null} busy={busy} />
        </section>

        <section className="ops-card" aria-labelledby="ops-h-monitor">
          <header className="ops-card-head"><Icon icon={MonitorPlay} /><h3 id="ops-h-monitor">{t('Monitor und Anzeigegröße', 'Monitor and display size')}</h3></header>
          <div className="ops-card-body">
            <MonitorPicker state={monitors} value={monitor} onChange={(v) => setSetting('ops.monitor', v)} onRetry={reloadMonitors} />
            <ZoomPicker />
          </div>
        </section>
      </div>

      <Detail id={selected} onStart={() => void start(selected)} busy={busy === selected} running={running?.layout ?? pending?.layout ?? null} />
    </div>
  );
}

/** Anzeigegröße des Operations-Fensters; dieses Fenster bleibt bei seiner Skalierung. Ein laufendes Fenster übernimmt sie sofort. */
function ZoomPicker() {
  const t = useT();
  const zoom = validZoom(useCustom<number>(ZOOM_KEY, 1));
  return (
    <div className="ops-sec">
      <span className="ops-label" aria-hidden>{t('Anzeigegröße im Operations-Fenster', 'Display size in the operations window')}</span>
      <Segmented
        size="sm" label={t('Anzeigegröße im Operations-Fenster', 'Display size in the operations window')} value={String(zoom)}
        options={ZOOMS.map((z) => ({ value: String(z), label: zoomText(z) }))} onChange={(v) => setCustom(ZOOM_KEY, validZoom(Number(v)))}
      />
      <p className="ops-note">
        {t('Für Lesen aus Entfernung; gilt nur dort, auch Strg+Plus, Strg+Minus, Strg+0.', 'For reading from a distance; applies only there, also Ctrl+Plus, Ctrl+Minus, Ctrl+0.')}
      </p>
    </div>
  );
}

function RunState({ running, pending }: { running: ReturnType<typeof useOpsLink.getState>['running']; pending: ReturnType<typeof useOpsLink.getState>['starting'] }) {
  const t = useT();
  if (running) {
    const def = LAYOUTS[running.layout];
    const details = [
      t(`seit ${fmtTime(running.since)}`, `since ${fmtTime(running.since)}`),
      running.monitor != null ? t(`Monitor ${running.monitor + 1}`, `monitor ${running.monitor + 1}`) : null,
      running.booting ? t('startet', 'starting') : running.fullscreen ? t('Vollbild', 'fullscreen') : t('im Fenster, kein Vollbild', 'windowed, not fullscreen'),
    ].filter(Boolean).join(' · ');
    return (
      <div className="ops-run is-on" role="status">
        <i className="ui-dot is-live" aria-hidden />
        <div className="ops-run-text"><b>{t(`Läuft · ${def.label}`, `Running · ${def.label}`)}</b><span>{details}</span></div>
        <Button size="sm" icon={Power} onClick={stopOps} tooltip={OPS_WINDOW_ONLY ? t('Beendet den Operations Mode und schließt sein Fenster', 'Exits operations mode and closes its window') : t('Beendet den Operations Mode; der vorherige Stand kehrt zurück', 'Exits operations mode; the previous state returns')}>{t('Beenden', 'Exit')}</Button>
      </div>
    );
  }
  if (pending) {
    return (
      <div className="ops-run" role="status">
        <i className="ui-dot" aria-hidden />
        <div className="ops-run-text"><b>{t(`Startet · ${LAYOUTS[pending.layout].label}`, `Starting · ${LAYOUTS[pending.layout].label}`)}</b><span>{t('Das Fenster meldet sich gleich.', 'The window will report shortly.')}</span></div>
      </div>
    );
  }
  return (
    <div className="ops-run" role="status">
      <i className="ui-dot" aria-hidden />
      <div className="ops-run-text"><b>{t('Nicht gestartet', 'Not started')}</b><span>{t('Layout wählen und starten', 'Choose a layout and start')}</span></div>
    </div>
  );
}

function LayoutList({ selected, onSelect, onStart, running, busy }: { selected: OpsLayoutId; onSelect: (id: OpsLayoutId) => void; onStart: (id: OpsLayoutId) => void; running: OpsLayoutId | null; busy: OpsLayoutId | null }) {
  const t = useT();
  const all = useSetting('ops.customLayouts');
  const onKey = (e: React.KeyboardEvent) => {
    const i = LAYOUT_LIST.findIndex((l) => l.id === selected);
    const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? LAYOUT_LIST.length - 1 : null;
    if (to === null) {
      if (e.key === 'Enter') { e.preventDefault(); onStart(selected); }
      return;
    }
    e.preventDefault();
    const next = LAYOUT_LIST[(to + LAYOUT_LIST.length) % LAYOUT_LIST.length];
    onSelect(next.id);
    (e.currentTarget.querySelector(`[data-layout="${next.id}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div className="ops-card-body is-scroll" style={{ padding: 0, gap: 0 }}>
      <ul className="ops-list" role="listbox" aria-label={t('Layouts des Operations Mode', 'Operations mode layouts')} onKeyDown={onKey}>
        {LAYOUT_LIST.map((l) => {
          const custom = !!all && typeof all === 'object' && l.id in all;
          return (
            <li
              key={l.id} role="option" aria-selected={l.id === selected} tabIndex={l.id === selected ? 0 : -1} data-layout={l.id} className="ops-item"
              onClick={() => onSelect(l.id)} onDoubleClick={() => onStart(l.id)}
            >
              <span className="ops-item-key" title={`Alt+${l.key}`}>{l.key}</span>
              <Icon icon={l.icon} />
              <span className="ops-item-text">
                <span className="ops-item-name">
                  <span>{l.label}</span>
                  {running === l.id && <Badge tone="live" solid>{t('läuft', 'running')}</Badge>}
                  {custom && <Badge tone="info">{t('angepasst', 'customised')}</Badge>}
                </span>
                <span className="ops-item-sub">{t.bi(l.brief)}</span>
              </span>
              {running === l.id ? (
                <Button size="sm" icon={Check} disabled tooltip={t(`${l.label} läuft gerade im Operations-Fenster`, `${l.label} is running in the operations window`)}>
                  {t('Aktiv', 'Active')}
                </Button>
              ) : (
                <Button
                  size="sm" icon={Play} loading={busy === l.id} variant={l.id === selected ? 'primary' : 'default'}
                  onClick={(e) => { e.stopPropagation(); onStart(l.id); }}
                  tooltip={running ? t(`Laufendes Fenster auf ${l.label} umschalten`, `Switch the running window to ${l.label}`) : t(`${l.label} starten`, `Start ${l.label}`)}
                >
                  {running ? t('Wechseln', 'Switch') : t('Starten', 'Start')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Detail({ id, onStart, busy, running }: { id: OpsLayoutId; onStart: () => void; busy: boolean; running: OpsLayoutId | null }) {
  const t = useT();
  const def = LAYOUTS[id];
  const { arrangement, custom, layers } = useLayoutState(id);
  const rawCity = useSetting('ops.city');
  const city: OpsCity = validCity(rawCity) ? rawCity : DEFAULTS['ops.city'];
  const [cityOpen, setCityOpen] = useState(false);
  // Anderes Layout gewählt: Details beginnen wieder oben
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => { body.current?.scrollTo({ top: 0 }); }, [id]);
  const withMap = hasMap(arrangement);
  const prefs = prefLines(def, arrangement.columns.flatMap((c) => c.slots.map((s) => s.area)), city, t);
  const hasSide = id === 'city' || withMap || prefs.length > 0;
  const reset = async () => {
    if (!(await confirmDialog({
      title: tr(`${def.label} zurücksetzen?`, `Reset ${def.label}?`),
      text: tr('Aufteilung, Größen, Ticker, eigene Ebenen und gespeicherter Kartenausschnitt gehen auf den Standard zurück.', 'Arrangement, sizes, tickers, own layers and the saved map view return to the default.'),
      confirm: tr('Zurücksetzen', 'Reset'), danger: true,
    }))) return;
    resetLayout(id);
    toast('ok', tr(`${def.label} ist wieder im Standard.`, `${def.label} is back at its default.`));
  };

  return (
    <section className="ops-card is-fill" aria-labelledby="ops-h-detail">
      <header className="ops-card-head">
        <Icon icon={def.icon} />
        <h2 id="ops-h-detail">{withName(def.label, t.bi(def))}</h2>
        <span className="ui-spacer" />
        {running === id && <Badge tone="live" solid>{t('läuft', 'running')}</Badge>}
        <Button size="sm" icon={RotateCcw} disabled={!isCustomised(custom)} tooltip={isCustomised(custom) ? t('Auf den Standard zurücksetzen', 'Reset to default') : t('Dieses Layout ist im Standard', 'This layout is at its default')} onClick={() => void reset()}>
          {t('Zurücksetzen', 'Reset')}
        </Button>
        {running !== id && (
          <Button size="sm" variant="primary" icon={Play} loading={busy} onClick={onStart}>
            {running ? t(`Auf ${def.label} wechseln`, `Switch to ${def.label}`) : IN_TAURI ? t('Im Vollbild starten', 'Start in fullscreen') : t('In neuem Fenster starten', 'Start in new window')}
          </Button>
        )}
      </header>
      <div ref={body} className="ops-card-body is-scroll ops-detail">
        {/* Breit: links Beschreibung und Aufteilung, rechts Stadt, Ausschnitt, Ebenen, Vorgaben. Schmal: untereinander. */}
        <div className={cx('ops-detail-cols', hasSide && 'has-side')}>
          <div className="ops-detail-main">
            <div className="ops-sec">
              <p className="ops-lead">{t.bi(def.brief)}</p>
              <p className="ops-note">{t(`Ausschnitt: ${t.bi(def.place(city))} · Tastenkürzel im Operations Mode: Alt+${def.key}`, `Area: ${t.bi(def.place(city))} · shortcut in operations mode: Alt+${def.key}`)}</p>
            </div>
            <section className="ops-sec" aria-labelledby="ops-h-arrangement">
              <h4 className="ops-h4" id="ops-h-arrangement">{t('Aufteilung', 'Arrangement')}</h4>
              <Schematic layout={id} arrangement={arrangement} />
            </section>
          </div>

          <div className="ops-detail-side">
            {id === 'city' && (
              <section className="ops-sec" aria-labelledby="ops-h-city">
                <h4 className="ops-h4" id="ops-h-city">{t('Stadt', 'City')}</h4>
                <div className="ops-row">
                  <Icon icon={Building2} />
                  <span className="ops-lead"><b>{city.name}</b> · {city.lat.toFixed(4)}, {city.lon.toFixed(4)}</span>
                  <Button size="sm" onClick={() => setCityOpen(true)}>{t('Stadt wählen …', 'Choose city …')}</Button>
                </div>
                <p className="ops-note">{t('Die Umgebungssuche im Layout beginnt an der Stadtmitte; gesucht wird erst auf Klick.', 'The nearby search in the layout starts at the city centre; it searches only on click.')}</p>
                {cityOpen && <CityPicker value={city} onPick={(c) => setSetting('ops.city', c)} onClose={() => setCityOpen(false)} />}
              </section>
            )}
            {withMap && <MapSection id={id} def={def} city={city} saved={custom?.view ?? null} />}
            {withMap && <LayerSection id={id} layers={layers} own={!!custom?.layers} />}
            {prefs.length > 0 && <PrefSection lines={prefs} />}
            {hasSide && (
              <p className="ops-note ops-sec">
                {OPS_WINDOW_ONLY
                  ? t('Kartenebenen, Kartenausschnitt und diese Vorgaben gelten nur im Operations-Fenster. Dieses Fenster behält seine Ebenen, seinen Ausschnitt und seine Panel-Einstellungen, auch während der Operations Mode läuft.',
                    'Map layers, map view and these settings apply only in the operations window. This window keeps its layers, map view and panel settings, also while operations mode runs.')
                  : t('Kartenebenen, Kartenausschnitt und diese Vorgaben sind gemeinsame Einstellungen aller Fenster: Solange der Operations Mode läuft, gelten sie auch hier. Beim Beenden kehrt der Stand vor dem Start zurück, auch wenn das Fenster ohne Beenden geschlossen wurde.',
                    'Map layers, map view and these settings are shared by all windows: while operations mode runs, they apply here too. On exit the state before the start returns, even if the window was closed without exiting.')}
              </p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function MapSection({ id, def, city, saved }: { id: OpsLayoutId; def: OpsLayoutDef; city: OpsCity; saved: { lon: number; lat: number; zoom: number } | null }) {
  const t = useT();
  const ready = useMap((s) => s.ready);
  const standard = def.map?.(city);
  const take = () => {
    const { center, zoom } = useMap.getState();
    setLayoutView(id, { lon: Math.round(center[0] * 1e5) / 1e5, lat: Math.round(center[1] * 1e5) / 1e5, zoom: Math.round(zoom * 100) / 100 });
    toast('ok', tr(`Ausschnitt der Karte für ${def.label} übernommen.`, `Map view taken over for ${def.label}.`));
  };
  return (
    <section className="ops-sec" aria-labelledby="ops-h-view">
      <h4 className="ops-h4" id="ops-h-view">{t('Kartenausschnitt', 'Map view')}</h4>
      <div className="ops-row">
        <Icon icon={Crosshair} />
        <span className="ops-lead">
          {saved
            ? t(`Gespeichert: ${saved.lat.toFixed(4)}, ${saved.lon.toFixed(4)}, Zoom ${saved.zoom.toFixed(1)}`, `Saved: ${saved.lat.toFixed(4)}, ${saved.lon.toFixed(4)}, zoom ${saved.zoom.toFixed(1)}`)
            : standard
              ? t(`Standard: ${t.bi(def.place(city))}${standard.bbox ? ' (ganzes Gebiet im Bild)' : `, Zoom ${standard.zoom.toFixed(1)}`}`, `Default: ${t.bi(def.place(city))}${standard.bbox ? ' (whole area in view)' : `, zoom ${standard.zoom.toFixed(1)}`}`)
              : t('Kein Ausschnitt festgelegt; die Karte bleibt, wo sie ist.', 'No view set; the map stays where it is.')}
        </span>
      </div>
      <div className="ops-row">
        <Button size="sm" icon={Crosshair} disabled={!ready} tooltip={ready ? undefined : t('Die Karte ist in diesem Fenster gerade nicht geöffnet', 'The map is not open in this window right now')} onClick={take}>
          {t('Ausschnitt der Karte hier übernehmen', 'Take the view of the map here')}
        </Button>
        {saved && <Button size="sm" icon={Undo2} onClick={() => setLayoutView(id, null)}>{t('Standardausschnitt', 'Default view')}</Button>}
      </div>
      {!ready && (
        <p className="ops-note">
          {t('Zum Übernehmen hier die Karte öffnen (MAP), Ausschnitt einstellen und zurückkehren. Oder im laufenden Operations Mode: „Layout anpassen“ → „Kartenausschnitt speichern“.',
            'To take it over, open the map here (MAP), set the view and come back. Or in running operations mode: “Customise layout” → “Save map view”.')}
        </p>
      )}
    </section>
  );
}

function LayerSection({ id, layers, own }: { id: OpsLayoutId; layers: readonly string[] | null; own: boolean }) {
  const t = useT();
  const list = layers ?? [];
  const options = useMemo((): Option[] => [...registry.layers.values()]
    .filter((l) => l.category !== 'own')
    .map((l) => ({ value: l.id, label: t.bi(l), group: t(...CATEGORY[l.category]), color: l.color })), [t]);
  return (
    <section className="ops-sec" aria-labelledby="ops-h-layers">
      <h4 className="ops-h4" id="ops-h-layers">{t(`Kartenebenen (${list.length})`, `Map layers (${list.length})`)}</h4>
      {list.length ? (
        <ul className="ops-layers">
          {list.map((lid) => {
            const def = registry.layers.get(lid);
            return (
              <li key={lid} className={cx(!def && 'is-missing')}>
                <i className="ops-swatch" style={{ background: def?.color ?? 'var(--line-strong)' }} aria-hidden />
                <span>{def ? t.bi(def) : lid}</span>
                <small>{def ? t(...CATEGORY[def.category]) : t('nicht in diesem Build', 'not in this build')}</small>
              </li>
            );
          })}
        </ul>
      ) : <p className="ops-note">{t('Keine Ebenen: Die Karte zeigt nur die Grundkarte und eigene Daten.', 'No layers: the map shows only the base map and own data.')}</p>}
      <div className="ops-pick">
        <Field
          label={own ? t('Ebenen dieses Layouts (angepasst)', 'Layers of this layout (customised)') : t('Ebenen dieses Layouts ändern', 'Change the layers of this layout')}
          hint={t('Eigene Daten (Markierungen, Orte, Notizen) bleiben immer eingeschaltet, wenn sie es vorher waren.', 'Own data (markers, places, notes) always stays on if it was on before.')}
        >
          {(a11y) => (
            <div className="ops-row">
              <MultiSelect
                {...a11y} size="sm" label={t('Ebenen dieses Layouts', 'Layers of this layout')} options={options}
                value={list.filter((l) => registry.layers.has(l))} onChange={(next) => setLayoutLayers(id, next)} placeholder={t('Keine Ebene gewählt', 'No layer chosen')}
              />
              {own && <Button size="sm" icon={Undo2} onClick={() => setLayoutLayers(id, null)}>{t('Standardebenen', 'Default layers')}</Button>}
            </div>
          )}
        </Field>
      </div>
    </section>
  );
}

/** Region und Stadt der Webcams in Worten, z. B. „Deutschland · Berlin“ (Format von `cams.region`: `de` oder `de:Berlin`) */
function camFilterText(value: string, t: ReturnType<typeof useT>): string {
  const { region, city } = parseCamFilter(value);
  const r = REGIONS.find((x) => x.id === region);
  const name = r ? t.bi(r) : region;
  return city === ALL_CITIES ? name : `${name} · ${city}`;
}

/** Welche gemeinsamen Vorgaben das Layout beim Start setzt, in Worten; nur für Bereiche, die im Layout stehen */
function prefLines(def: OpsLayoutDef, areas: string[], city: OpsCity, t: ReturnType<typeof useT>): string[] {
  const prefs = def.prefs({ tvChannel: '', tvHidden: [], city });
  const lines: string[] = [];
  if (prefs['news.feedFilter'] && areas.includes('panel:news-feed')) {
    const f = prefs['news.feedFilter'];
    const scope = f.scope === 'DE' ? t('Deutschland', 'Germany') : f.scope === 'WORLD' ? t('Welt', 'World') : t('alle', 'all');
    const category = f.category !== 'all' ? categoryLabel(f.category) : null;
    lines.push(t(`Intelligence Feed: ${scope}${category ? `, Kategorie ${category}` : ''}`, `Intelligence feed: ${scope}${category ? `, category ${category}` : ''}`));
  }
  if (prefs['tv.channel'] && (areas.includes('panel:live-tv') || areas.includes('main:tv'))) {
    const group = CHANNELS.find((c) => c.id === prefs['tv.channel'])?.group;
    lines.push(group === 'de'
      ? t('Live-TV: ein deutscher Sender (der eingestellte bleibt, wenn er deutsch ist)', 'Live TV: a German channel (the current one stays if it is German)')
      : t('Live-TV: ein internationaler Sender (der eingestellte bleibt, wenn er international ist)', 'Live TV: an international channel (the current one stays if it is international)'));
  }
  const region = prefs['cams.region'];
  if (region && areas.includes('panel:webcams')) {
    lines.push(`Webcams: ${camFilterText(region, t)}`);
  }
  if (prefs['map.layerPanelOpen'] === false && areas.includes('map')) lines.push(t('Ebenenmenü der Karte zugeklappt (jederzeit zu öffnen)', 'Layer menu of the map collapsed (can be opened any time)'));
  return lines;
}

function PrefSection({ lines }: { lines: string[] }) {
  const t = useT();
  return (
    <section className="ops-sec" aria-labelledby="ops-h-prefs">
      <h4 className="ops-h4" id="ops-h-prefs">{t('Vorgaben beim Start', 'Settings on start')}</h4>
      <ul className="ops-layers is-plain">{lines.map((l) => <li key={l}><span>{l}</span></li>)}</ul>
      <p className="ops-note">
        {OPS_WINDOW_ONLY
          ? t('Diese Vorgaben gelten nur im Operations-Fenster.', 'These settings apply only in the operations window.')
          : t('Diese Vorgaben gelten nur, solange der Operations Mode läuft.', 'These settings apply only while operations mode runs.')}
      </p>
    </section>
  );
}
