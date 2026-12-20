/**
 * Operations-Fenster (`?window=ops:<layout>`): Vollbild auf dem gewählten Monitor, eine schmale Leiste (ausblendbar), das Raster
 * des Layouts und auf Wunsch beide Ticker. Wechsel über die Leiste, Alt+1 bis Alt+9 und die Palette (Strg+K); Esc verlässt den
 * Operations Mode und stellt den Stand davor wieder her.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Building2, Check, Command, Crosshair, Layers, LogOut, Maximize, Minimize, Monitor, PanelTopClose, PanelTopOpen, PencilRuler, Plus, RotateCcw, Rows3, ZoomIn,
} from 'lucide-react';
import { bi, tr, useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { IN_TAURI, shellCall } from '@/core/rpc';
import { DEFAULTS, getCustom, getSetting, setCustom, setSetting, useCustom, useSetting } from '@/core/settings';
import { onAction } from '@/core/shortcuts';
import { toast, toastError, useMap, useMenu, useSelection, useUi, useWindows, type MenuItem } from '@/core/store';
import { LOGO_URL } from '@/shell/brand';
import { TickerRow } from '@/shell/Tickers';
import { Button, Checkbox, confirmDialog, cx, EmptyState, ErrorState, hasOpenLayer, IconButton, Kbd, LoadingState, MenuButton } from '@/ui';
import { OpsGrid } from './Grid';
import {
  addSlot, applyLayout, areaCatalog, areaInfo, areasOf, attachScreen, beginSession, hasMap, isCustomised, isOpsLayoutId, kindName, LAYOUT_LIST, layoutByKey,
  layoutFromTarget, LAYOUTS, linkOpsWindow, listMonitors, logicalSize, MAX_COLUMNS, MAX_SLOTS, opsTarget, postOps, resetLayout, restoreSession,
  setLayoutLayers, setLayoutView, setSessionLayout, takePending, updateArrangement, useLayoutState, WINDOW_PARAM, withTicker,
  type Applied, type AreaId, type AreaInfo, type OpsCity, type OpsLayoutId, type OpsMonitor, type StateMessage, type TickerId,
} from './logic';
import { OpsPalette, type OpsCommand } from './Palette';
import { CityPicker, monitorLabel, OpsClock } from './parts';
import { OPS_WINDOW_ONLY, validZoom, withName, ZOOM_KEY, ZOOMS, zoomText as pct } from './scope';
import './ops.css';

type Phase = 'run' | 'leaving' | 'ended';
const PIN_KEY = 'ops.ui.barPinned';
/** Grenzen für die Leiste in Einheiten der Oberfläche (CSS-Pixel geteilt durch die Skalierung) */
const SHORT_BELOW = 1500;
const WHERE_BELOW = 1180;

/**
 * Anzeigegröße nur dieses Fensters, damit eine Wand auch aus Entfernung lesbar ist.
 * Setzt `--scale` dieses Dokuments auf globale Skalierung × Anzeigegröße. Hängt auch an Theme, Dichte und Schriftgröße, weil die
 * App bei jeder Änderung daran die globale Skalierung neu setzt; dieser Effekt läuft danach und behält das letzte Wort.
 */
function useOpsZoom() {
  const zoom = validZoom(useCustom<number>(ZOOM_KEY, 1));
  const base = useSetting('appearance.scale');
  const theme = useSetting('appearance.theme');
  const density = useSetting('appearance.density');
  const fontSize = useSetting('appearance.fontSize');
  const scale = Math.min(2.5, Math.max(0.7, (Number.isFinite(base) && base > 0 ? base : 1) * zoom));
  useEffect(() => { document.documentElement.style.setProperty('--scale', String(scale)); }, [scale, theme, density, fontSize]);
  const setZoom = useCallback((z: number) => setCustom(ZOOM_KEY, validZoom(z)), []);
  const stepZoom = useCallback((dir: 1 | -1 | 0) => {
    const i = (ZOOMS as readonly number[]).indexOf(validZoom(getCustom<number>(ZOOM_KEY, 1)));
    setCustom(ZOOM_KEY, dir === 0 ? 1 : ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, i + dir))]);
  }, []);
  return { zoom, scale, setZoom, stepZoom };
}

const validCity = (c: unknown): c is OpsCity =>
  !!c && typeof c === 'object' && typeof (c as OpsCity).name === 'string' && Number.isFinite((c as OpsCity).lat) && Number.isFinite((c as OpsCity).lon);

function closeWindow() {
  if (IN_TAURI) void shellCall('close_window').catch((e) => console.error('Fenster nicht geschlossen', e));
  else window.close();
}

/** Die Umgebungssuche im Layout CITY beginnt an der gewählten Stadt (nur in diesem Fenster; gesucht wird erst auf Klick). */
function presetAddress(city: OpsCity) {
  void import('@/modules/address/state').then(({ useAddress }) => {
    const label = tr(`${city.name} · Stadtmitte`, `${city.name} · city centre`);
    if (useAddress.getState().center?.label === label) return;
    useAddress.setState({ center: { lat: city.lat, lon: city.lon, label, kind: 'map' }, near: null, nearError: null, selectedHit: null, activePlace: null });
  }).catch((e) => console.error('Umgebungssuche nicht vorbelegt', e));
}

export default function OpsScreen() {
  const t = useT();
  const [init] = useState(() => {
    linkOpsWindow();
    const p = takePending();
    const stored = getSetting('ops.layout');
    const wanted = p.layout ?? layoutFromTarget(WINDOW_PARAM) ?? (isOpsLayoutId(stored) ? stored : 'germany');
    // Läuft schon eine Sitzung (Fenster neu geladen, vom Hauptfenster angelegt), gilt deren Layout
    const session = beginSession(wanted);
    return { layout: p.layout ?? session.layout, leave: p.leave, since: session.startedAt };
  });
  const [layout, setLayout] = useState<OpsLayoutId>(init.layout);
  const [phase, setPhase] = useState<Phase>(init.leave ? 'leaving' : 'run');
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [maximized, setMaximized] = useState<AreaId | null>(null);
  const [palette, setPalette] = useState(false);
  const [cityOpen, setCityOpen] = useState(false);
  const [peek, setPeek] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [applied, setApplied] = useState<Applied | null>(null);
  const [monitors, setMonitors] = useState<OpsMonitor[] | null>(null);
  const [width, setWidth] = useState(1920);
  const pinned = useCustom<boolean>(PIN_KEY, true);
  const { zoom, scale, setZoom, stepZoom } = useOpsZoom();
  const rawCity = useSetting('ops.city');
  const city: OpsCity = validCity(rawCity) ? rawCity : DEFAULTS['ops.city'];
  const { arrangement, custom } = useLayoutState(layout);
  const def = LAYOUTS[layout];
  const withMap = hasMap(arrangement);

  /* Aktuelle Werte für Tastatur- und Kanalhandler */
  const live = useRef({ layout, phase, editing, maximized, fullscreen, since: init.since, monitor: null as number | null, bye: false });
  live.current = { ...live.current, layout, phase, editing, maximized, fullscreen };
  const state = useCallback((): StateMessage => {
    const s = live.current;
    return { t: 'state', layout: s.layout, since: s.since, monitor: s.monitor, fullscreen: s.fullscreen, booting: false };
  }, []);
  const announce = useCallback(() => postOps(state()), [state]);

  const switchTo = useCallback((next: OpsLayoutId) => {
    if (live.current.phase !== 'run') return;
    setMaximized(null);
    setLayout(next);
  }, []);
  const leave = useCallback(() => { if (live.current.phase === 'run') setPhase('leaving'); }, []);
  const setPinned = useCallback((on: boolean) => { setCustom(PIN_KEY, on); setPeek(false); }, []);

  /* Breite der Leiste: Kurzformen bei wenig Platz */
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* Layout anwenden: Ebenen, Panel-Vorgaben, Kartenausschnitt; bei CITY auch bei jeder neuen Stadt */
  const cityKey = layout === 'city' ? `${city.name}|${city.lat}|${city.lon}` : '';
  useEffect(() => {
    if (phase !== 'run') return;
    setSessionLayout(layout);
    setSetting('ops.layout', layout);
    try {
      setApplied(applyLayout(layout, city));
    } catch (e) {
      toastError(tr('Layout nicht vollständig angewendet', 'Layout not fully applied'), e);
    }
    if (layout === 'city') presetAddress(city);
    useUi.getState().set({ opsMode: layout });
    document.title = `Operations Mode · ${LAYOUTS[layout].label} – Palantir GOTHAM`;
    announce();
    // city steckt im Schlüssel
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, phase, cityKey, announce]);

  /* Vollbild: in der Desktop-App sofort, im Browser nur auf Klick (Vorgabe des Browsers) */
  const readFullscreen = useCallback(async () => {
    try {
      const on = IN_TAURI ? await getCurrentWindow().isFullscreen() : !!document.fullscreenElement;
      setFullscreen(on);
      live.current.fullscreen = on;
    } catch (e) {
      console.error('Vollbild nicht gelesen', e);
    }
  }, []);
  useEffect(() => {
    if (IN_TAURI) void shellCall('set_fullscreen', { fullscreen: true }).then(readFullscreen).catch((e) => toastError(tr('Vollbild nicht möglich', 'Fullscreen not possible'), e));
    else void readFullscreen();
    const onChange = () => void readFullscreen().then(announce);
    window.addEventListener('resize', onChange);
    document.addEventListener('fullscreenchange', onChange);
    return () => { window.removeEventListener('resize', onChange); document.removeEventListener('fullscreenchange', onChange); };
  }, [readFullscreen, announce]);
  const toggleFullscreen = useCallback(async () => {
    try {
      if (IN_TAURI) await shellCall('set_fullscreen', { fullscreen: !live.current.fullscreen });
      else if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch (e) {
      toastError(tr('Vollbild nicht möglich', 'Fullscreen not possible'), e);
    }
    await readFullscreen();
    announce();
  }, [readFullscreen, announce]);

  /* Monitore (nur Desktop) für „Auf Monitor verschieben“ */
  useEffect(() => {
    if (!IN_TAURI) return;
    listMonitors().then((list) => setMonitors(list), (e) => console.error('Monitore nicht gelesen', e));
  }, []);
  const moveTo = useCallback(async (m: OpsMonitor) => {
    try {
      await shellCall('set_fullscreen', { fullscreen: false });
      const size = logicalSize(m);
      await shellCall('open_view_window', { view: WINDOW_PARAM ?? opsTarget(live.current.layout), title: document.title, width: size.width, height: size.height, monitor: m.index });
      await shellCall('set_fullscreen', { fullscreen: true });
      live.current.monitor = m.index;
    } catch (e) {
      toastError(tr('Fenster nicht verschoben', 'Window not moved'), e);
    }
    await readFullscreen();
    announce();
  }, [readFullscreen, announce]);

  /* Hauptfenster: Anmeldung am Kanal, Abmeldung beim Schließen */
  useEffect(() => attachScreen({ state, switchTo, leave }), [state, switchTo, leave]);
  useEffect(() => {
    const onHide = () => {
      if (live.current.bye) return;
      live.current.bye = true;
      postOps({ t: 'bye', left: false });
    };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, []);

  /* Tastatur: Esc, Strg+K, F11, Alt+1…9, Alt+0 */
  useEffect(() => {
    const offs = [
      onAction('selection.close', () => {
        // Erst das Oberste: Menü, Fenster, Auswahl (Standard der Hülle); dann maximierter Bereich, Bearbeiten, Verlassen
        if (hasOpenLayer() || useMenu.getState().menu || useWindows.getState().list.length || useSelection.getState().items.length) return false;
        const s = live.current;
        if (s.phase !== 'run') return true;
        if (s.maximized) { setMaximized(null); return true; }
        if (s.editing) { setEditing(false); return true; }
        leave();
        return true;
      }),
      onAction('palette.open', () => { setPalette((p) => !p); return true; }),
      onAction('window.fullscreen', () => { void toggleFullscreen(); return true; }),
    ];
    const onKey = (e: KeyboardEvent) => {
      // Strg+Plus, Strg+Minus, Strg+0: Anzeigegröße dieses Fensters (statt Zoom des Browsers)
      if (e.ctrlKey && !e.altKey && !e.metaKey && !e.defaultPrevented) {
        const dir = e.key === '+' || e.key === '=' || e.code === 'NumpadAdd' ? 1 : e.key === '-' || e.code === 'NumpadSubtract' ? -1 : e.key === '0' || e.code === 'Numpad0' ? 0 : null;
        if (dir !== null) { e.preventDefault(); stepZoom(dir); }
        return;
      }
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat || e.defaultPrevented) return;
      const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1];
      if (digit == null) return;
      e.preventDefault();
      if (digit === '0') { setPinned(!getCustom<boolean>(PIN_KEY, true)); return; }
      const next = layoutByKey(Number(digit));
      if (next) switchTo(next.id);
    };
    window.addEventListener('keydown', onKey);
    return () => { offs.forEach((off) => off()); window.removeEventListener('keydown', onKey); };
  }, [leave, switchTo, toggleFullscreen, setPinned, stepZoom]);

  /* Verlassen: erst alle Bereiche aushängen (sie räumen ihre Ebenen auf), dann den Stand davor herstellen, dann schließen */
  useEffect(() => {
    if (phase !== 'leaving') return;
    let alive = true;
    void (async () => {
      await new Promise((r) => setTimeout(r, 0));
      try {
        await restoreSession();
      } catch (e) {
        if (alive) setLeaveError(e instanceof Error ? e.message : String(e));
        return;
      }
      live.current.bye = true;
      postOps({ t: 'bye', left: true });
      useUi.getState().set({ opsMode: null });
      try {
        if (IN_TAURI) await shellCall('set_fullscreen', { fullscreen: false });
        else if (document.fullscreenElement) await document.exitFullscreen();
      } catch (e) {
        console.error('Vollbild nicht beendet', e);
      }
      closeWindow();
      // Bleibt das Fenster offen (im Browser direkt aufgerufen), steht hier, dass alles zurückgesetzt ist
      setTimeout(() => { if (alive) setPhase('ended'); }, 700);
    })();
    return () => { alive = false; };
  }, [phase]);
  const restart = () => {
    const s = beginSession(layout);
    live.current.since = s.startedAt;
    live.current.bye = false;
    setLeaveError(null);
    setPhase('run');
  };

  /* Befehle der Palette */
  const catalog = useMemo(() => (editing ? areaCatalog() : []), [editing]);
  const saveView = () => {
    const { center, zoom } = useMap.getState();
    setLayoutView(layout, { lon: Math.round(center[0] * 1e5) / 1e5, lat: Math.round(center[1] * 1e5) / 1e5, zoom: Math.round(zoom * 100) / 100 });
    toast('ok', tr(`Kartenausschnitt für ${def.label} gespeichert.`, `Map view saved for ${def.label}.`));
  };
  const saveLayers = () => {
    const own = new Set([...registry.layers.values()].filter((l) => l.category === 'own').map((l) => l.id));
    const list = getSetting('map.activeLayers').filter((id) => !own.has(id));
    setLayoutLayers(layout, list);
    toast('ok', tr(`${list.length} Ebenen als Standard für ${def.label} gespeichert.`, `${list.length} layers saved as default for ${def.label}.`));
  };
  const reset = async () => {
    if (!(await confirmDialog({
      title: tr(`${def.label} zurücksetzen?`, `Reset ${def.label}?`),
      text: tr('Aufteilung, Größen, Ticker, eigene Ebenen und gespeicherter Kartenausschnitt dieses Layouts gehen auf den Standard zurück.', 'Arrangement, sizes, tickers, own layers and the saved map view of this layout return to the default.'),
      confirm: tr('Zurücksetzen', 'Reset'), danger: true,
    }))) return;
    resetLayout(layout);
    setMaximized(null);
    // Ebenen und Ausschnitt des Standards gleich anwenden
    setApplied(applyLayout(layout, city));
  };

  const commands = (): OpsCommand[] => {
    const layouts = t('Layouts', 'Layouts');
    const view = t('Darstellung', 'Display');
    const edit = t('Layout anpassen', 'Customise layout');
    const list: OpsCommand[] = LAYOUT_LIST.map((l) => ({
      id: `layout:${l.id}`, group: layouts, icon: l.icon, label: withName(l.label, t.bi(l)), keys: `Alt+${l.key}`, search: `${l.de} ${l.en} ${bi(l.brief)}`,
      hint: l.id === layout ? t('aktiv', 'active') : undefined, run: () => switchTo(l.id),
    }));
    if (layout === 'city') list.push({ id: 'city', group: layouts, icon: Building2, label: t(`Stadt wählen (jetzt ${city.name}) …`, `Choose city (now ${city.name}) …`), search: 'stadt city ort place', run: () => setCityOpen(true) });
    list.push(
      { id: 'bar', group: view, icon: pinned ? PanelTopClose : PanelTopOpen, label: pinned ? t('Leiste ausblenden (erscheint am oberen Rand)', 'Hide bar (appears at the top edge)') : t('Leiste anheften', 'Pin bar'), keys: 'Alt+0', run: () => setPinned(!pinned) },
      { id: 'fullscreen', group: view, icon: fullscreen ? Minimize : Maximize, label: fullscreen ? t('Vollbild beenden', 'Exit fullscreen') : t('Vollbild', 'Fullscreen'), keys: 'F11', run: () => void toggleFullscreen() },
      ...ZOOMS.map((z): OpsCommand => ({
        id: `zoom:${z}`, group: view, icon: ZoomIn, label: t(`Anzeigegröße ${pct(z)}`, `Display size ${pct(z)}`), search: 'zoom groesse größe skalierung schrift size scale font',
        hint: z === zoom ? t('aktiv', 'active') : undefined, keys: z === 1 ? 'Ctrl+0' : undefined, run: () => setZoom(z),
      })),
    );
    if (monitors && monitors.length > 1) {
      for (const m of monitors) list.push({ id: `monitor:${m.index}`, group: view, icon: Monitor, label: t(`Auf ${monitorLabel(m, t)} verschieben`, `Move to ${monitorLabel(m, t)}`), run: () => void moveTo(m) });
    }
    list.push({ id: 'edit', group: edit, icon: PencilRuler, label: editing ? t('Anpassen beenden', 'Finish customising') : t('Layout anpassen (umsortieren, Größen, Ticker)', 'Customise layout (order, sizes, tickers)'), run: () => setEditing(!editing) });
    if (withMap) {
      list.push(
        { id: 'save-view', group: edit, icon: Crosshair, label: t(`Aktuellen Kartenausschnitt für ${def.label} speichern`, `Save current map view for ${def.label}`), run: saveView },
        { id: 'save-layers', group: edit, icon: Layers, label: t(`Aktive Ebenen für ${def.label} speichern`, `Save active layers for ${def.label}`), run: saveLayers },
      );
    }
    list.push(
      { id: 'reset', group: edit, icon: RotateCcw, label: t(`${def.label} auf Standard zurücksetzen`, `Reset ${def.label} to default`), disabled: !isCustomised(custom), hint: isCustomised(custom) ? t('angepasst', 'customised') : t('Standard', 'default'), run: () => void reset() },
      {
        id: 'leave', group: t('Beenden', 'Exit'), icon: LogOut, keys: 'Escape', search: 'verlassen schließen exit close quit', run: leave,
        label: OPS_WINDOW_ONLY ? t('Operations Mode beenden (Fenster schließen)', 'Exit operations mode (close window)') : t('Operations Mode beenden (vorherigen Stand wiederherstellen)', 'Exit operations mode (restore previous state)'),
      },
    );
    return list;
  };

  /* ── Darstellung ────────────────────────────────────────────────────── */
  if (phase !== 'run') {
    return (
      <div className="ops-state" ref={root}>
        {phase === 'leaving' && !leaveError && (
          <LoadingState
            title={t('Operations Mode wird beendet', 'Exiting operations mode')}
            detail={OPS_WINDOW_ONLY
              ? t('Das Fenster schließt gleich. Das Hauptfenster war davon nicht betroffen.', 'The window closes shortly. The main window was not affected.')
              : t('Ebenen, Kartenausschnitt und Panel-Vorgaben kehren zum Stand vor dem Start zurück.', 'Layers, map view and panel settings return to the state before the start.')}
          />
        )}
        {leaveError && (
          <ErrorState
            title={t('Stand nicht wiederhergestellt', 'State not restored')} detail={leaveError}
            onRetry={() => { setLeaveError(null); setPhase('run'); queueMicrotask(() => setPhase('leaving')); }}
          />
        )}
        {phase === 'ended' && (
          <EmptyState
            icon={LogOut} title={t('Operations Mode beendet', 'Operations mode ended')}
            detail={OPS_WINDOW_ONLY
              ? t('Das Hauptfenster hat seinen Stand behalten. Dieses Fenster kann geschlossen werden.', 'The main window kept its state. This window can be closed.')
              : t('Ebenen, Kartenausschnitt und Panel-Vorgaben sind wie vor dem Start. Dieses Fenster kann geschlossen werden.', 'Layers, map view and panel settings are as before the start. This window can be closed.')}
            actions={<><Button onClick={closeWindow}>{t('Fenster schließen', 'Close window')}</Button><Button variant="primary" onClick={restart}>{t(`${def.label} erneut starten`, `Restart ${def.label}`)}</Button></>}
          />
        )}
      </div>
    );
  }

  // Breite in Einheiten der Oberfläche: Bei größerer Anzeige werden die Reiter früher kurz
  const units = width / scale;
  const short = units < SHORT_BELOW;
  const missingAreas = areasOf(arrangement).filter((id) => !areaInfo(id).available).length;
  const tickers = arrangement.tickers.map((id) => registry.panels.get(id)).filter((p): p is NonNullable<typeof p> => !!p);
  const mapTitle = withName(def.label, t.bi(def.place(city)));

  return (
    <div ref={root} className={cx('ops-screen', !pinned && 'is-unpinned')}>
      {!pinned && <div className="ops-peek" aria-hidden onPointerEnter={() => setPeek(true)} />}
      <header className={cx('ops-bar', peek && 'is-peek')} onPointerLeave={() => { if (!pinned) setPeek(false); }} aria-label={t('Operations Mode', 'Operations mode')}>
        <div className="ops-brand">
          <img src={LOGO_URL} alt="" draggable={false} />
          <span>OPS</span>
          <i className="ui-dot is-live ops-live" role="img" aria-label={t('läuft', 'running')} />
        </div>
        <div className="ops-tabs" role="tablist" aria-label={t('Layouts', 'Layouts')} onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          const i = LAYOUT_LIST.findIndex((l) => l.id === layout) + (e.key === 'ArrowRight' ? 1 : -1);
          const next = LAYOUT_LIST[(i + LAYOUT_LIST.length) % LAYOUT_LIST.length];
          switchTo(next.id);
          requestAnimationFrame(() => (e.currentTarget.querySelector(`[data-layout="${next.id}"]`) as HTMLElement | null)?.focus());
        }}>
          {LAYOUT_LIST.map((l) => (
            <button
              key={l.id} type="button" role="tab" aria-selected={l.id === layout} tabIndex={l.id === layout ? 0 : -1} data-layout={l.id}
              className="ops-tab" title={`${withName(l.label, t.bi(l))} (Alt+${l.key})`} onClick={() => switchTo(l.id)}
            >
              <span className="ops-tab-key">{l.key}</span>{short ? l.short : l.label}
            </button>
          ))}
        </div>
        {units >= WHERE_BELOW && (
          <div className="ops-where">
            <span><b>{t.bi(def.place(city))}</b>{applied?.layers ? ` · ${t(`${applied.layers.length} Ebenen`, `${applied.layers.length} layers`)}` : ''}</span>
            {(applied?.missingLayers.length || missingAreas) ? (
              <span className="is-warn" title={applied?.missingLayers.join(', ')}>
                {t(`${(applied?.missingLayers.length ?? 0) + missingAreas} nicht verfügbar`, `${(applied?.missingLayers.length ?? 0) + missingAreas} unavailable`)}
              </span>
            ) : null}
          </div>
        )}
        <span className="ui-spacer" />
        {layout === 'city' && <Button size="sm" icon={Building2} onClick={() => setCityOpen(true)} tooltip={t('Stadt wählen', 'Choose city')}>{city.name}</Button>}
        <OpsClock />
        <div className="ops-actions">
          <MenuButton
            size="sm" variant="ghost" icon={ZoomIn} label={units >= SHORT_BELOW ? t(`Größe ${pct(zoom)}`, `Size ${pct(zoom)}`) : pct(zoom)}
            items={() => [
              ...ZOOMS.map((z): MenuItem => ({ label: pct(z), checked: z === zoom, shortcut: z === 1 ? 'Ctrl+0' : undefined, run: () => setZoom(z) })),
              { separator: true },
              { label: t('Größer', 'Larger'), shortcut: 'Ctrl+Plus', disabled: zoom >= ZOOMS[ZOOMS.length - 1], run: () => stepZoom(1) },
              { label: t('Kleiner', 'Smaller'), shortcut: 'Ctrl+Minus', disabled: zoom <= ZOOMS[0], run: () => stepZoom(-1) },
            ]}
          />
          <IconButton size="sm" icon={Command} label={t('Layouts und Befehle', 'Layouts and commands')} shortcut="Ctrl+K" onClick={() => setPalette(true)} />
          <IconButton size="sm" icon={PencilRuler} active={editing} label={editing ? t('Anpassen beenden', 'Finish customising') : t('Layout anpassen', 'Customise layout')} onClick={() => setEditing(!editing)} />
          <IconButton size="sm" icon={fullscreen ? Minimize : Maximize} label={fullscreen ? t('Vollbild beenden', 'Exit fullscreen') : t('Vollbild', 'Fullscreen')} shortcut="F11" onClick={() => void toggleFullscreen()} />
          <IconButton size="sm" icon={pinned ? PanelTopClose : PanelTopOpen} label={pinned ? t('Leiste ausblenden', 'Hide bar') : t('Leiste anheften', 'Pin bar')} shortcut="Alt+0" onClick={() => setPinned(!pinned)} />
          <Button size="sm" variant="ghost" icon={LogOut} className="ops-exit" onClick={leave} tooltip={OPS_WINDOW_ONLY ? t('Operations Mode beenden und Fenster schließen', 'Exit operations mode and close the window') : t('Operations Mode beenden, vorherigen Stand wiederherstellen', 'Exit operations mode, restore previous state')}>
            {t('Beenden', 'Exit')}<Kbd keys="Escape" />
          </Button>
        </div>
      </header>

      {editing && (
        <EditBar
          layout={layout} catalog={catalog} withMap={withMap} tickers={arrangement.tickers} customised={isCustomised(custom)}
          columns={arrangement.columns.map((c, i) => ({ id: c.id, label: t(`Spalte ${i + 1}`, `Column ${i + 1}`), full: c.slots.length >= MAX_SLOTS }))}
          canAddColumn={arrangement.columns.length < MAX_COLUMNS} taken={areasOf(arrangement)}
          onSaveView={saveView} onSaveLayers={saveLayers} onReset={() => void reset()} onDone={() => setEditing(false)}
        />
      )}

      <main className="ops-body">
        {arrangement.columns.length ? (
          <OpsGrid layout={layout} arrangement={arrangement} editing={editing} maximized={maximized} onMaximize={setMaximized} mapTitle={mapTitle} />
        ) : (
          <div className="ops-empty">
            <EmptyState
              icon={Rows3} title={t('Dieses Layout hat keinen Bereich', 'This layout has no area')}
              actions={<><Button icon={PencilRuler} onClick={() => setEditing(true)}>{t('Bereich hinzufügen', 'Add area')}</Button><Button icon={RotateCcw} onClick={() => void reset()}>{t('Zurücksetzen', 'Reset')}</Button></>}
            />
          </div>
        )}
      </main>

      {tickers.length > 0 && (
        <div className="ops-tickers">
          {tickers.map((p) => <TickerRow key={p.id} def={p} detached />)}
        </div>
      )}

      {palette && <OpsPalette items={commands()} onClose={() => setPalette(false)} />}
      {cityOpen && <CityPicker value={city} onPick={(c) => setSetting('ops.city', c)} onClose={() => setCityOpen(false)} />}
    </div>
  );
}

interface EditBarProps {
  layout: OpsLayoutId;
  catalog: AreaInfo[];
  withMap: boolean;
  tickers: TickerId[];
  customised: boolean;
  columns: { id: string; label: string; full: boolean }[];
  canAddColumn: boolean;
  taken: AreaId[];
  onSaveView: () => void;
  onSaveLayers: () => void;
  onReset: () => void;
  onDone: () => void;
}

function EditBar({ layout, catalog, withMap, tickers, customised, columns, canAddColumn, taken, onSaveView, onSaveLayers, onReset, onDone }: EditBarProps) {
  const t = useT();
  const add = (area: AreaId, column?: string) => updateArrangement(layout, (a) => addSlot(a, area, column));
  const items = (): MenuItem[] => {
    const free = catalog.filter((a) => !taken.includes(a.id));
    if (!free.length) return [{ label: t('Alle verfügbaren Bereiche sind schon im Layout', 'All available areas are already in the layout'), disabled: true }];
    const kinds = ['map', 'panel', 'side', 'main'] as const;
    return kinds.flatMap((kind): MenuItem[] => {
      const list = free.filter((a) => a.kind === kind);
      if (!list.length) return [];
      return [{
        label: t.bi(kindName(kind)), items: list.map((a): MenuItem => ({
          label: t.bi(a), icon: a.icon ?? undefined,
          items: [
            ...columns.map((c): MenuItem => ({ label: c.label, disabled: c.full, run: () => add(a.id, c.id) })),
            { label: t('Neue Spalte rechts', 'New column on the right'), icon: Plus, disabled: !canAddColumn, run: () => add(a.id) },
          ],
        })),
      }];
    });
  };
  const toggleTicker = (id: TickerId, on: boolean) => updateArrangement(layout, (a) => withTicker(a, id, on));
  return (
    <div className="ops-editbar" role="toolbar" aria-label={t('Layout anpassen', 'Customise layout')}>
      <span className="ops-editbar-title">{t(`Layout anpassen · ${LAYOUTS[layout].label}`, `Customise layout · ${LAYOUTS[layout].label}`)}</span>
      <MenuButton size="sm" icon={Plus} label={t('Bereich hinzufügen', 'Add area')} items={items} />
      <Checkbox checked={tickers.includes('ticker-de')} onChange={(on) => toggleTicker('ticker-de', on)} label={t('Ticker Deutschland', 'Germany ticker')} />
      <Checkbox checked={tickers.includes('ticker-world')} onChange={(on) => toggleTicker('ticker-world', on)} label={t('Ticker Welt', 'World ticker')} />
      {withMap && <Button size="sm" icon={Crosshair} onClick={onSaveView}>{t('Kartenausschnitt speichern', 'Save map view')}</Button>}
      {withMap && <Button size="sm" icon={Layers} onClick={onSaveLayers}>{t('Ebenen speichern', 'Save layers')}</Button>}
      <span className="ops-editbar-hint">
        {t('Größen mit den Trennlinien ändern (Maus oder Pfeiltasten), Bereiche mit den Pfeilen verschieben. Alles wird sofort gespeichert und gilt auch in der Übersicht im Hauptfenster.',
          'Resize with the dividers (mouse or arrow keys), move areas with the arrows. Everything is saved at once and also applies in the overview in the main window.')}
      </span>
      <Button size="sm" icon={RotateCcw} disabled={!customised} tooltip={customised ? undefined : t('Dieses Layout ist im Standard', 'This layout is at its default')} onClick={onReset}>{t('Zurücksetzen', 'Reset')}</Button>
      <Button size="sm" variant="primary" icon={Check} onClick={onDone}>{t('Fertig', 'Done')}</Button>
    </div>
  );
}
