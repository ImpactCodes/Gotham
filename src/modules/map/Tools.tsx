/** Bedienelemente rechts auf der Karte (Zoom, Norden, Start, Werkzeuge) und die Leiste des laufenden Mess- oder Zeichenwerkzeugs. */
import { useRef } from 'react';
import {
  Bookmark, Check, Circle, Compass, Copy, Download, House, List, MapPin, MapPinPlus, Minus, Pencil, Pentagon, Plus, Radius, Ruler, Save, Search, Settings2, Spline, Trash2, Undo2, X,
} from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { toast } from '@/core/store';
import { Button, cx, Icon, IconButton, MapPanel, MenuButton, Popover, type IconType } from '@/ui';
import { coordPlain, coordText, placeMarker } from './actions';
import { describeResult, isMeasureTool, useEngine, type DrawTool, type MapEngine } from './logic';
import { useMapUi, type ToolPanel } from './state';
import { DataPanel, OptionsPanel, SearchPanel, ViewsPanel } from './ToolPanels';

export const TOOL_KEYS: Record<DrawTool, string> = { distance: 'M', area: 'F', radius: 'R', point: 'P', line: 'L', polygon: 'G', circle: 'K' };
const TOOL_ICON: Record<DrawTool, IconType> = { distance: Ruler, area: Pentagon, radius: Radius, point: MapPin, line: Spline, polygon: Pentagon, circle: Circle };
type T = ReturnType<typeof useT>;
export const toolName = (tool: DrawTool, t: T) => ({
  distance: t('Entfernung messen', 'Measure distance'), area: t('Fläche messen', 'Measure area'), radius: t('Umkreis auswählen', 'Select by radius'),
  point: t('Punkt setzen', 'Place point'), line: t('Linie zeichnen', 'Draw line'), polygon: t('Fläche zeichnen', 'Draw polygon'), circle: t('Kreis zeichnen', 'Draw circle'),
})[tool];

/** Schaltet ein Werkzeug ein; dasselbe noch einmal schaltet es aus. */
export function toggleTool(engine: MapEngine, tool: DrawTool): void {
  useMapUi.setState({ placing: null });
  engine.setDraw(engine.state.getState().draw.tool === tool ? null : tool);
}
export const togglePanel = (panel: ToolPanel) => useMapUi.setState((s) => ({ panel: s.panel === panel ? null : panel }));

export function NavColumn({ engine }: { engine: MapEngine }) {
  const t = useT();
  const tool = useEngine(engine, (s) => s.draw.tool);
  const bearing = useEngine(engine, (s) => s.view.bearing);
  const pitch = useEngine(engine, (s) => s.view.pitch);
  const placing = useMapUi((s) => s.placing);
  const panel = useMapUi((s) => s.panel);
  const anchors = useRef<Partial<Record<ToolPanel, HTMLButtonElement | null>>>({});
  const drawing = !placing && (tool === 'point' || tool === 'line' || tool === 'polygon' || tool === 'circle');
  const turned = Math.abs(bearing) > 0.5 || pitch > 0.5;

  const toolButton = (id: DrawTool) => (
    <IconButton variant="solid" icon={TOOL_ICON[id]} label={toolName(id, t)} shortcut={TOOL_KEYS[id]} tooltipPlacement="left" active={tool === id} onClick={() => toggleTool(engine, id)} />
  );
  const panelButton = (id: ToolPanel, icon: IconType, label: string, shortcut?: string) => (
    <IconButton
      ref={(el) => { anchors.current[id] = el; }} variant="solid" icon={icon} label={label} shortcut={shortcut} tooltipPlacement="left" active={panel === id}
      aria-haspopup="dialog" aria-expanded={panel === id} onClick={() => togglePanel(id)}
    />
  );
  const PANELS: Record<ToolPanel, [string, () => React.ReactNode]> = {
    views: [t('Gespeicherte Ausschnitte', 'Saved views'), () => <ViewsPanel engine={engine} />],
    search: [t('Ort suchen', 'Find place'), () => <SearchPanel engine={engine} />],
    data: [t('Export und Import', 'Export and import'), () => <DataPanel engine={engine} />],
    options: [t('Kartenoptionen', 'Map options'), () => <OptionsPanel engine={engine} />],
  };

  return (
    <div className="mp-nav" role="toolbar" aria-orientation="vertical" aria-label={t('Kartenwerkzeuge', 'Map tools')}>
      <div className="mp-nav-group">
        <IconButton variant="solid" icon={Plus} label={t('Hineinzoomen', 'Zoom in')} shortcut="+" tooltipPlacement="left" onClick={() => engine.zoomBy(1)} />
        <IconButton variant="solid" icon={Minus} label={t('Herauszoomen', 'Zoom out')} shortcut="-" tooltipPlacement="left" onClick={() => engine.zoomBy(-1)} />
        <IconButton
          variant="solid" icon={Compass} label={turned ? t(`Nach Norden ausrichten (gedreht um ${Math.round(bearing)}°, geneigt um ${Math.round(pitch)}°)`, `Reset to north (rotated ${Math.round(bearing)}°, tilted ${Math.round(pitch)}°)`) : t('Nach Norden ausrichten', 'Reset to north')}
          shortcut="0" tooltipPlacement="left" className={cx('mp-compass', turned && 'is-turned')} style={{ '--mp-bearing': `${-bearing}deg` } as React.CSSProperties} onClick={() => engine.resetNorth()}
        />
        <IconButton variant="solid" icon={House} label={t('Startansicht: Deutschland in Mitteleuropa', 'Home view: Germany in Central Europe')} shortcut="H" tooltipPlacement="left" onClick={() => engine.home()} />
      </div>
      <div className="mp-nav-group">
        {toolButton('distance')}
        {toolButton('area')}
        {toolButton('radius')}
        <span className={cx('mp-nav-menu', drawing && 'is-active')}>
          <MenuButton
            iconOnly icon={Pencil} label={t('Zeichnen', 'Draw')} placement="left-start"
            items={() => (['point', 'line', 'polygon', 'circle'] as DrawTool[]).map((id) => ({ label: toolName(id, t), icon: TOOL_ICON[id], shortcut: TOOL_KEYS[id], checked: !placing && tool === id, run: () => toggleTool(engine, id) }))}
          />
        </span>
        <IconButton
          variant="solid" icon={MapPinPlus} label={t('Markierung oder Notiz setzen', 'Place marker or note')} shortcut="N" tooltipPlacement="left" active={!!placing && tool === 'point'}
          onClick={() => (placing && tool === 'point' ? (useMapUi.setState({ placing: null }), engine.setDraw(null)) : placeMarker(engine))}
        />
      </div>
      <div className="mp-nav-group">
        {panelButton('search', Search, PANELS.search[0], '/')}
        {panelButton('views', Bookmark, PANELS.views[0], 'S')}
        {panelButton('data', Download, PANELS.data[0], 'Ctrl+E')}
        {panelButton('options', Settings2, PANELS.options[0])}
      </div>
      {panel && (
        <Popover anchor={() => anchors.current[panel]} onClose={() => useMapUi.setState({ panel: null })} placement="left-start" label={PANELS[panel][0]} className="mp-pop">
          <header className="mp-pop-head"><strong className="ui-caps">{PANELS[panel][0]}</strong><IconButton size="sm" icon={X} label={t('Schließen', 'Close')} onClick={() => useMapUi.setState({ panel: null })} /></header>
          {PANELS[panel][1]()}
        </Popover>
      )}
    </div>
  );
}

/** Leiste des aktiven Werkzeugs: was zu tun ist, das Ergebnis und was sich damit machen lässt. */
export function DrawBar({ engine }: { engine: MapEngine }) {
  const t = useT();
  const draw = useEngine(engine, (s) => s.draw);
  const inside = useEngine(engine, (s) => s.drawItems);
  const units = useSetting('map.units');
  const placing = useMapUi((s) => s.placing);
  const tool = draw.tool ?? draw.result?.tool;
  if (!tool) return null;

  const result = draw.result;
  const n = draw.vertices.length;
  const shape = tool === 'point' ? 'point' : tool === 'radius' || tool === 'circle' ? 'circle' : tool === 'distance' || tool === 'line' ? 'line' : 'polygon';
  const need = shape === 'line' ? 2 : shape === 'polygon' ? 3 : 0;
  const hint = !draw.tool ? null
    : shape === 'point' ? (placing === 'note' ? t('Ort der Notiz anklicken.', 'Click the place of the note.') : t('Ort auf der Karte anklicken.', 'Click the place on the map.'))
    : shape === 'circle' ? (n === 0 ? t('Mittelpunkt anklicken.', 'Click the centre.') : t('Rand anklicken.', 'Click the edge.'))
    : n === 0 ? t('Ersten Punkt anklicken.', 'Click the first point.')
    : n < need ? t(`${n} von mindestens ${need} Punkten gesetzt.`, `${n} of at least ${need} points set.`)
    : t(`${n} Punkte. Doppelklick oder Eingabetaste beendet.`, `${n} points. Double-click or Enter finishes.`);
  const text = result ? (result.shape === 'point' ? coordText(result.center!) : describeResult(result, units, t.locale, t.locale !== 'de-DE')) : null;
  const copy = async () => {
    const value = result?.shape === 'point' ? coordPlain(result.center!) : text ?? '';
    try { await navigator.clipboard.writeText(value); toast('ok', t(`Kopiert: ${value}`, `Copied: ${value}`)); } catch { toast('warn', t('Kopieren nicht möglich.', 'Could not copy.')); }
  };
  const close = () => { useMapUi.setState({ placing: null }); engine.setDraw(null); engine.draw('clear'); };

  return (
    <MapPanel className="mp-draw" label={toolName(tool, t)}>
      <Icon icon={placing && tool === 'point' ? MapPinPlus : TOOL_ICON[tool]} />
      <strong className="mp-draw-name">{placing && tool === 'point' ? t('Markierung setzen', 'Place marker') : toolName(tool, t)}</strong>
      {result && !n ? (
        <>
          <span className="mp-draw-value ui-selectable" aria-live="polite">{text}</span>
          {result.tool === 'radius' && (
            <Button size="sm" icon={List} disabled={!inside.length} tooltip={inside.length ? t('Objekte im Umkreis auflisten', 'List objects within the radius') : t('Im Umkreis liegt kein Objekt der aktiven Ebenen.', 'No object of the active layers lies within the radius.')}
              onClick={() => useMapUi.setState({ list: { title: t('Objekte im Umkreis', 'Objects within radius'), items: inside, more: 0 } })}
            >{t(`${fmtNum(inside.length)} Objekte`, `${fmtNum(inside.length)} objects`)}</Button>
          )}
          <IconButton size="sm" icon={Copy} label={t('Wert kopieren', 'Copy value')} onClick={() => void copy()} />
          <Button size="sm" icon={Save} tooltip={isMeasureTool(result.tool) ? t('Messung als eigene Markierung oder Region speichern', 'Save measurement as your own marker or region') : t('Als eigene Markierung oder Region speichern', 'Save as your own marker or region')}
            onClick={() => useMapUi.setState({ save: result.shape === 'point' ? { at: result.center!, kind: 'marker' } : { result } })}
          >{t('Speichern …', 'Save …')}</Button>
          <IconButton size="sm" icon={Trash2} label={t('Ergebnis löschen', 'Clear result')} onClick={() => engine.draw('clear')} />
        </>
      ) : (
        <>
          <span className="mp-draw-hint" aria-live="polite">{hint}</span>
          {need > 0 && (
            <>
              <IconButton size="sm" icon={Undo2} label={t('Letzten Punkt zurücknehmen', 'Remove last point')} shortcut="Backspace" disabled={!n} onClick={() => engine.draw('undo')} />
              <Button size="sm" icon={Check} disabled={n < need} shortcut="Enter" tooltip={t('Abschließen', 'Finish')} onClick={() => engine.draw('finish')}>{t('Fertig', 'Done')}</Button>
            </>
          )}
        </>
      )}
      <IconButton size="sm" icon={X} label={t('Werkzeug beenden', 'Close tool')} shortcut="Escape" onClick={close} />
    </MapPanel>
  );
}
