/**
 * Die Karte: `Main` der Ansicht `map`. Die Hülle setzt genau diese eine Instanz in jede Kartenansicht samt Dashboard.
 * Die Komponente füllt ihre Fläche, baut die Engine auf und legt Zeitraum, Werkzeuge, Ebenenmenü, Zeitleiste, Legende
 * und Fußzeile darüber. Ist die Karte unsichtbar (neben einem maximierten Bereich), wird die Engine abgebaut: Sie zeichnet
 * dann nicht weiter, und Ebenen, die an `useMap.ready` hängen, laden nicht.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FileUp } from 'lucide-react';
import { registerExporter } from '@/core/actions';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { onAction } from '@/core/shortcuts';
import { activeView, openMenu, useHistoric, useUi } from '@/core/store';
import { Button, cx, ErrorState, hasOpenLayer, Icon, LoadingState } from '@/ui';
import { usePlayback } from '@/modules/timeline/logic';
import { registerLayerCommands } from './commands';
import { contextMenu, exportGeoJson, exportPng, importFiles, openItem, placeMarker } from './actions';
import { MapHeader } from './Header';
import { HoverCard, ItemList } from './Hover';
import { LayerMenu } from './LayerMenu';
import { Legend, MapFooter } from './Legend';
import { createMapEngine, MapEngineError, type DrawTool, type MapEngine } from './logic';
import { SaveDialog } from './SaveDialog';
import { getTimelineOpen, setTimelineOpen, useEngineValue, useMapUi, useTimelineOpen } from './state';
import { HistoricBar, TimeBar } from './TimeBar';
import { Timeline } from './Timeline';
import { DrawBar, NavColumn, togglePanel, toggleTool, TOOL_KEYS } from './Tools';
import './map.css';

const KEY_TOOL = Object.fromEntries(Object.entries(TOOL_KEYS).map(([tool, key]) => [key.toLowerCase(), tool])) as Record<string, DrawTool>;
const isField = (el: EventTarget | null) => el instanceof HTMLElement && (el.matches('input,textarea,select') || el.isContentEditable);

/** Tasten der Karte. Sie gelten, solange der Fokus in der Karte liegt oder der Zeiger über ihr steht; Textfelder, Menüs und Dialoge gehen vor. */
function handleKey(e: KeyboardEvent, engine: MapEngine, root: HTMLElement, hovering: boolean): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || isField(e.target) || hasOpenLayer()) return false;
  const target = e.target as HTMLElement | null;
  if (!hovering && !(target && root.contains(target))) return false;
  const onCanvas = !!target && target.classList.contains('maplibregl-canvas');
  const draw = engine.state.getState().draw;
  const play = usePlayback.getState();
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  switch (key) {
    // Auf der Zeichenfläche behandelt die Karte diese Tasten selbst
    case '+': case '=': if (onCanvas) return false; engine.zoomBy(1); return true;
    case '-': if (onCanvas) return false; engine.zoomBy(-1); return true;
    case 'Enter': if (onCanvas || !draw.tool || target?.closest('button,a')) return false; engine.draw('finish'); return true;
    case 'Backspace': if (onCanvas || !draw.tool) return false; engine.draw('undo'); return true;
    case '0': engine.resetNorth(); return true;
    case 'h': engine.home(); return true;
    case 'n': placeMarker(engine); return true;
    case 's': togglePanel('views'); return true;
    case '/': togglePanel('search'); return true;
    case 't': if (getTimelineOpen()) play.pause(); setTimelineOpen(!getTimelineOpen()); return true;
    case 'j': play.goLive(); return true;
    case ',': if (!getTimelineOpen()) return false; play.step(-1); return true;
    case '.': if (!getTimelineOpen()) return false; play.step(1); return true;
    case ' ': if (!getTimelineOpen() || target?.closest('button,a,[role=slider]')) return false; play.toggle(); return true;
    default:
      if (key in KEY_TOOL) { toggleTool(engine, KEY_TOOL[key]); return true; }
      return false;
  }
}

export default function MapSurface() {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const hovering = useRef(false);
  const engine = useMapUi((s) => s.engine);
  const failure = useMapUi((s) => s.failure);
  const attempt = useMapUi((s) => s.attempt);
  const save = useMapUi((s) => s.save);
  const ready = useEngineValue((s) => s.ready, false);
  const error = useEngineValue((s) => s.error, null);
  const timeline = useTimelineOpen();
  const historic = useHistoric();
  const [shown, setShown] = useState<boolean | null>(null);
  const [dropping, setDropping] = useState(false);

  useEffect(registerLayerCommands, []);

  /* Sichtbarkeit: `display: none` neben einem maximierten Bereich meldet der Beobachter als „nicht im Bild" */
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    setShown(el.getClientRects().length > 0 && el.clientWidth > 0);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      if (entry.isIntersecting) setShown(true);
      else timer = setTimeout(() => setShown(false), 1200); // kurzes Umschalten baut die Karte nicht ab
    });
    io.observe(el);
    return () => { io.disconnect(); clearTimeout(timer); };
  }, []);

  /* Engine: nur solange die Karte sichtbar ist */
  useEffect(() => {
    if (!shown || !host.current) return;
    let engine: MapEngine;
    try {
      engine = createMapEngine(host.current);
    } catch (e) {
      console.error('Karte nicht gestartet', e);
      useMapUi.setState({ engine: null, failure: e instanceof MapEngineError ? e.bi : { de: e instanceof Error ? e.message : String(e), en: e instanceof Error ? e.message : String(e) } });
      return;
    }
    useMapUi.setState({ engine, failure: null });
    const offs = [
      engine.on('click', (e) => {
        const top = e.hits[0];
        // Mit Strg oder Umschalt wird nur die Auswahl ergänzt
        if (top?.kind === 'item' && !e.original.ctrlKey && !e.original.metaKey && !e.original.shiftKey) openItem(top.item, top.def, e.client);
      }),
      engine.on('contextmenu', (e) => openMenu({ clientX: e.client.x, clientY: e.client.y, preventDefault: () => e.original.preventDefault() }, contextMenu(engine, e))),
      // Ein gesetzter Punkt wird sofort benannt und gespeichert
      engine.state.subscribe((s, p) => {
        const result = s.draw.result;
        if (result === p.draw.result || result?.shape !== 'point' || !result.center) return;
        const at = result.center;
        queueMicrotask(() => {
          useMapUi.setState((ui) => ({ save: { at, kind: ui.placing ?? 'marker' }, placing: null }));
          engine.setDraw(null);
          engine.draw('clear');
        });
      }),
    ];
    return () => {
      offs.forEach((off) => off());
      usePlayback.getState().pause();
      useMapUi.setState({ engine: null, list: null, panel: null, placing: null });
      engine.destroy();
    };
  }, [shown, attempt]);

  /*
   * Das Ebenenmenü verdeckt den linken Teil der Karte. Die Kartenmitte rückt deshalb in die freie Fläche daneben,
   * damit Deutschland beim Start und nach „Start", Suche oder „Auf Karte zeigen" nicht unter dem Menü liegt.
   */
  const menuOpen = useSetting('map.layerPanelOpen');
  const padded = useRef<{ engine: MapEngine | null; left: number }>({ engine: null, left: -1 });
  useEffect(() => {
    const el = root.current;
    if (!engine || !ready || !el) return;
    if (padded.current.engine !== engine) padded.current = { engine, left: -1 };
    const apply = (animate: boolean) => {
      const menu = el.querySelector<HTMLElement>('.mp-layers');
      const box = menu?.getBoundingClientRect();
      const gap = box ? box.left - el.getBoundingClientRect().left : 0;
      const wanted = box && menuOpen ? Math.round(box.width + 2 * gap) : 0;
      // Nur wenn daneben genug Karte bleibt
      const left = el.clientWidth - wanted >= 380 ? wanted : 0;
      const before = padded.current.left;
      if (left === before) return;
      padded.current.left = left;
      try { engine.map.easeTo({ padding: { left, top: 0, right: 0, bottom: 0 }, duration: animate && before >= 0 ? 220 : 0 }); } catch (e) { console.error('Karte: Rand nicht gesetzt', e); }
    };
    apply(true);
    const ro = new ResizeObserver(() => apply(false));
    ro.observe(el);
    return () => ro.disconnect();
  }, [engine, ready, menuOpen]);

  /* Tasten, Escape und Export */
  useEffect(() => {
    if (!engine) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || !root.current) return;
      if (handleKey(e, engine, root.current, hovering.current)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    // Im verdeckten Fenster zeichnet der Browser die Karte ohnehin nicht; die Wiedergabe der Zeitleiste hält dann ebenfalls an
    const onHidden = () => { if (document.hidden) usePlayback.getState().pause(); };
    document.addEventListener('visibilitychange', onHidden);
    const exporter = {
      formats: [
        { id: 'png', de: 'Kartenbild (PNG)', en: 'Map image (PNG)' },
        { id: 'geojson', de: 'Objekte im Ausschnitt (GeoJSON)', en: 'Objects in view (GeoJSON)' },
        { id: 'geojson-all', de: 'Alle Objekte (GeoJSON)', en: 'All objects (GeoJSON)' },
      ],
      run: (id: string) => (id === 'png' ? exportPng(engine) : exportGeoJson(engine, id === 'geojson')),
    };
    const offs = [
      () => window.removeEventListener('keydown', onKey),
      () => document.removeEventListener('visibilitychange', onHidden),
      registerExporter('map', exporter),
      registerExporter('global', exporter),
      // Escape beendet zuerst das Werkzeug, dann die Liste; erst danach schließt die Hülle Fenster und Auswahl
      onAction('selection.close', () => {
        const ui = useMapUi.getState();
        const draw = engine.state.getState().draw;
        // Wie auf der Zeichenfläche selbst: erst die gesetzten Punkte, dann das Werkzeug, zuletzt das Ergebnis
        if (draw.tool) { if (!draw.vertices.length) useMapUi.setState({ placing: null }); engine.draw('cancel'); return true; }
        if (draw.result) { engine.draw('clear'); return true; }
        if (ui.list) { useMapUi.setState({ list: null }); return true; }
        return false;
      }),
      onAction('search.open', () => {
        if (activeView(useUi.getState()) !== 'map') return false;
        useMapUi.setState({ panel: 'search' });
        return true;
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [engine]);

  const hasFiles = (e: React.DragEvent) => [...e.dataTransfer.types].includes('Files');
  return (
    <div
      ref={root} className={cx('mp-root', historic && 'is-historic')}
      onPointerEnter={() => { hovering.current = true; }} onPointerLeave={() => { hovering.current = false; }}
      onDragEnter={(e) => { if (hasFiles(e)) { e.preventDefault(); setDropping(true); } }}
      onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }}
      onDrop={(e) => { if (!hasFiles(e)) return; e.preventDefault(); setDropping(false); void importFiles([...e.dataTransfer.files], engine); }}
    >
      <div ref={host} className="mp-canvas" />
      <MapHeader engine={engine} />
      {!failure && (
        <div className="mp-over">
          <div className="mp-top">
            <TimeBar />
            <HistoricBar />
            {engine && ready && <DrawBar engine={engine} />}
          </div>
          {engine && ready && <NavColumn engine={engine} />}
          {engine && ready && <ItemList engine={engine} />}
          {engine && ready && <HoverCard engine={engine} />}
          <div className="mp-dock">
            <LayerMenu />
            <div className="mp-bottom">
              {timeline && <Timeline />}
              {engine && ready && <Legend engine={engine} />}
            </div>
          </div>
          {error && (
            <div className="mp-alert" role="alert">
              <span>{t.bi(error)}</span>
              <Button size="sm" onClick={() => useMapUi.setState((s) => ({ attempt: s.attempt + 1 }))}>{t('Karte neu aufbauen', 'Rebuild map')}</Button>
            </div>
          )}
          {!error && shown && (!engine || !ready) && <div className="mp-loading"><LoadingState compact title={t('Karte wird aufgebaut', 'Building the map')} /></div>}
        </div>
      )}
      {engine && <MapFooter engine={engine} />}
      {failure && (
        <div className="mp-fail">
          <ErrorState title={t('Die Karte kann nicht starten', 'The map cannot start')} detail={t.bi(failure)} onRetry={() => useMapUi.setState((s) => ({ attempt: s.attempt + 1, failure: null }))} />
        </div>
      )}
      {dropping && <div className="mp-drop" aria-hidden><Icon icon={FileUp} size="xl" /><strong>{t('GeoJSON hier ablegen', 'Drop GeoJSON here')}</strong><span>{t('WGS84, Länge vor Breite, höchstens 12 MB', 'WGS84, longitude first, 12 MB at most')}</span></div>}
      {save && <SaveDialog request={save} onClose={() => useMapUi.setState({ save: null })} />}
    </div>
  );
}
