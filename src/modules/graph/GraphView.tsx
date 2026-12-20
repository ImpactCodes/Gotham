/**
 * GRAPH (Anforderung 18): Beziehungsgraph mit Sigma.js (WebGL). Layouts im Worker (Kräfte, hierarchisch, radial, Raster),
 * manuelles Anordnen durch Ziehen, Fixieren, Gruppen und Cluster, Filter nach Objekt- und Beziehungstyp, Status und Zeit,
 * Search Around im Rechtsklickmenü, kürzeste Verbindung, Undo/Redo der Ansicht, gespeicherte Ansichten, Export.
 * Ein Klick auf eine Beziehung öffnet ihre Fundstelle; Vorschläge der KI sind gestrichelt und erst nach Prüfung übernommen.
 */
import './graph.css';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Download, Eye, EyeOff, FolderOpen, Layers, LoaderCircle, Maximize, Minus, PanelLeft, PanelRight, Pin, PinOff, Plus, Redo2, Route, Save, Trash2, Undo2, Waypoints, X,
} from 'lucide-react';
import { registerExporter } from '@/core/actions';
import { bus } from '@/core/bus';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { onAction } from '@/core/shortcuts';
import { openMenu, openView, useSelection } from '@/core/store';
import { Badge, Button, cx, EmptyState, Icon, IconButton, MenuButton, Select, useThemeVersion } from '@/ui';
import { facets, filterGraph, updateGroupBounds, type Grouping, type LayoutKind } from './logic';
import {
  applyGrouping, around, clearGraph, clickEdge, exportGraphML, exportPng, exportSvg, loadCase, openEntities, runLayout, shortest, typeName, typeToken,
} from './actions';
import { GraphDialogs } from './dialogs';
import { Filters } from './Filters';
import { Inspector } from './Inspector';
import { edgeMenu, nodeMenu, stageMenu } from './menus';
import { createRenderer, type Look, type Renderer } from './renderer';
import { select, setRefresher, useGraphUi } from './state';

const LAYOUTS: { kind: LayoutKind; de: string; en: string }[] = [
  { kind: 'force', de: 'Kräfte', en: 'Force' },
  { kind: 'hierarchical', de: 'Hierarchisch', en: 'Hierarchical' },
  { kind: 'radial', de: 'Radial', en: 'Radial' },
  { kind: 'grid', de: 'Raster', en: 'Grid' },
];
const GROUPINGS: { value: Grouping['by']; de: string; en: string }[] = [
  { value: 'none', de: 'Keine Gruppen', en: 'No groups' },
  { value: 'type', de: 'Nach Objekttyp', en: 'By object type' },
  { value: 'country', de: 'Nach Land', en: 'By country' },
  { value: 'origin', de: 'Nach Herkunft', en: 'By origin' },
  { value: 'cluster', de: 'Cluster (Louvain)', en: 'Clusters (Louvain)' },
];

/** Umrisse der Gruppen als SVG über dem Graphen, bei jedem Bild nachgeführt (Texte als textContent). */
function drawGroups(svg: SVGSVGElement, r: Renderer | null) {
  const { groups, view } = useGraphUi.getState();
  while (svg.firstChild) svg.firstChild.remove();
  if (!r || !groups.length) return;
  updateGroupBounds(view.graph, groups);
  const ns = 'http://www.w3.org/2000/svg';
  groups.slice(0, 40).forEach((g, i) => {
    if (!g.nodes.length) return;
    const c = r.toViewport({ x: g.x, y: g.y });
    const edge = r.toViewport({ x: g.x + g.radius, y: g.y });
    const radius = Math.max(18, Math.hypot(edge.x - c.x, edge.y - c.y) + 14);
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', String(c.x)); circle.setAttribute('cy', String(c.y)); circle.setAttribute('r', String(radius));
    const byType = useGraphUi.getState().view.grouping.by === 'type';
    circle.setAttribute('class', `gr-group s${(i % 8) + 1}${g.missing ? ' is-missing' : ''}`);
    if (byType) circle.style.color = `var(${typeToken(g.id)})`;
    const text = document.createElementNS(ns, 'text');
    text.setAttribute('x', String(c.x)); text.setAttribute('y', String(Math.max(14, c.y - radius - 6)));
    if (byType) text.style.color = `var(${typeToken(g.id)})`;
    text.setAttribute('class', `gr-group-label s${(i % 8) + 1}`);
    text.textContent = `${useGraphUi.getState().view.grouping.by === 'type' ? typeName(g.id) : g.label.de} · ${g.nodes.length}`;
    svg.append(circle, text);
  });
}

export default function GraphView() {
  const t = useT();
  const ui = useGraphUi();
  const view = ui.view;
  const viewVersion = useSyncExternalStore(view.subscribe, view.version);
  const theme = useThemeVersion();
  const activeCase = useSelection((s) => s.activeCaseId);
  const host = useRef<HTMLDivElement>(null);
  const overlay = useRef<SVGSVGElement>(null);
  const renderer = useRef<Renderer | null>(null);
  const [showFilters, setShowFilters] = useState(true);
  const [showInspector, setShowInspector] = useState(true);
  const [hover, setHover] = useState<string | null>(null);

  /* Bus und Kürzel */
  useEffect(() => bus.on('graph:open', (p) => { openView('graph'); void openEntities(p.entityIds, { expand: p.expand, title: p.title, replace: true }); }), []);
  useEffect(() => onAction('selection.close', () => {
    const s = useGraphUi.getState();
    if (!s.selected.length && !s.edge && !s.path) return false;
    useGraphUi.setState({ selected: [], edge: null, path: null });
    return true;
  }), []);

  /* Sichtbarkeit und Kennzahlen */
  const visibility = useMemo(() => filterGraph(view.graph, ui.filter), [view, ui.filter, ui.revision, viewVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = useMemo(() => facets(view.graph), [view, ui.revision]); // eslint-disable-line react-hooks/exhaustive-deps
  const stats = {
    nodes: view.graph.order, edges: view.graph.size, proposed: counts.statuses.proposed,
    hiddenByFilter: view.graph.order - visibility.nodes.size, undated: visibility.undatedEdges,
  };

  /* Hervorhebung: Auswahl mit Nachbarn, sonst der Zeiger, dazu ein gefundener Weg */
  const look = useMemo<Look>(() => {
    const g = view.graph;
    const focus = ui.selected.length ? ui.selected : hover ? [hover] : [];
    let focusNodes: Set<string> | null = null, focusEdges: Set<string> | null = null;
    if (focus.length) {
      focusNodes = new Set(focus.filter((n) => g.hasNode(n)));
      focusEdges = new Set();
      for (const n of [...focusNodes]) {
        g.forEachEdge(n, (e, _a, s, d) => { focusEdges!.add(e); focusNodes!.add(s).add(d); });
      }
    } else if (ui.edge && g.hasEdge(ui.edge)) {
      focusNodes = new Set(g.extremities(ui.edge));
      focusEdges = new Set([ui.edge]);
    }
    return {
      visible: visibility, focusNodes, focusEdges, selected: new Set(ui.selected), edge: ui.edge,
      pathNodes: new Set(ui.path?.found ? ui.path.nodes : []), pathEdges: new Set(ui.path?.found ? ui.path.edges : []),
    };
  }, [view, visibility, ui.selected, ui.edge, ui.path, hover]);
  const lookRef = useRef(look);
  lookRef.current = look;

  /* Renderer anlegen und aufräumen. Neu je Graph: Sigma 4 führt beim Austausch des Graphen das Ziehen am alten weiter. */
  useEffect(() => {
    if (!host.current) return;
    const r = createRenderer(host.current, view.graph, {
      onNode: (id, e) => { useGraphUi.setState({ inspect: null }); select([id], { add: e.ctrlKey || e.metaKey || e.shiftKey }); },
      onNodeDouble: (id) => void around([id], { depth: 1, what: 'Expand Connections' }),
      onNodeMenu: (id, e) => { if (!useGraphUi.getState().selected.includes(id)) select([id]); openMenu(e, nodeMenu(id)); },
      onEdge: (id) => void clickEdge(id),
      onEdgeMenu: (id, e) => openMenu(e, edgeMenu(id)),
      onStage: (e) => { if (!e.ctrlKey && !e.shiftKey) useGraphUi.setState({ selected: [], edge: null, inspect: null }); },
      onStageMenu: (e) => openMenu(e, stageMenu()),
      onHover: (id) => setHover(id),
      onMoved: (positions, gesture) => useGraphUi.getState().view.move(positions, gesture),
      onFrame: () => { if (overlay.current) drawGroups(overlay.current, renderer.current); },
      draggedNodes: (n) => { const s = useGraphUi.getState().selected; return s.includes(n) ? s : [n]; },
    }, lookRef.current);
    renderer.current = r;
    // Nur im Entwicklungsbetrieb: Prüfskripte lesen hierüber die Bildschirmlage von Knoten
    if (import.meta.env.DEV) (host.current as HTMLDivElement & { __gothamGraph?: Renderer }).__gothamGraph = r;
    setRefresher(() => r.sigma.refresh());
    const ro = new ResizeObserver(() => r.sigma.resize());
    ro.observe(host.current);
    return () => { ro.disconnect(); setRefresher(null); r.kill(); renderer.current = null; };
  }, [view]);
  useEffect(() => { renderer.current?.setLook(look); }, [look]);
  useEffect(() => { renderer.current?.adapt(); }, [ui.revision]);
  useEffect(() => { renderer.current?.refreshColors(); }, [theme]);
  useEffect(() => { if (overlay.current) drawGroups(overlay.current, renderer.current); }, [ui.groups]);
  // Gruppen folgen Filtern und neuen Objekten
  useEffect(() => { if (view.grouping.by !== 'none') void applyGrouping(view.grouping, false); }, [ui.revision, ui.filter, view.grouping]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Export über Strg+E */
  const capture = useCallback(() => renderer.current?.capture() ?? Promise.resolve(null), []);
  useEffect(() => registerExporter('graph', {
    formats: [{ id: 'png', de: 'Bild (PNG)', en: 'Image (PNG)' }, { id: 'svg', de: 'Vektorgrafik (SVG)', en: 'Vector graphic (SVG)' }, { id: 'graphml', de: 'GraphML', en: 'GraphML' }],
    run: (id) => (id === 'png' ? exportPng(capture) : id === 'svg' ? exportSvg() : exportGraphML()),
  }), [capture]);

  const empty = !view.graph.order;
  const running = view.layoutRunning;
  const sel = ui.selected;
  const anyFixed = sel.some((n) => view.graph.hasNode(n) && view.graph.getNodeAttribute(n, 'fixed'));
  const hiddenCount = view.graph.filterNodes((_, a) => a.hidden).length;
  const present = Object.keys(counts.entityTypes);

  return (
    <div className="gr-view">
      <div className="gr-toolbar" role="toolbar" aria-label={t('Graph', 'Graph')}>
        <IconButton size="sm" icon={PanelLeft} active={showFilters} label={t('Filter ein/aus', 'Toggle filters')} onClick={() => setShowFilters((v) => !v)} />
        <span className="gr-title ui-caps">{ui.title ?? t('Graph', 'Graph')}</span>
        {ui.saved && <Badge tone="info">{t('gespeichert', 'saved')}</Badge>}
        <Button size="sm" variant="primary" icon={Plus} onClick={() => useGraphUi.setState({ dialog: { kind: 'add' } })}>{t('Objekte', 'Objects')}</Button>
        {activeCase && <Button size="sm" icon={Layers} onClick={() => void loadCase(activeCase)}>{t('Aktiver Fall', 'Active case')}</Button>}
        <span className="gr-sep" aria-hidden />
        <div className="gr-layouts" role="group" aria-label={t('Layout', 'Layout')}>
          {LAYOUTS.map((l) => <Button key={l.kind} size="sm" variant="ghost" disabled={empty} onClick={() => void runLayout(l.kind)} tooltip={l.kind === 'grid' ? t('Raster nach Gruppe, Typ und Name', 'Grid by group, type and name') : l.kind === 'force' ? t('ForceAtlas2 im Hintergrund; fixierte und von Hand gesetzte Objekte bleiben stehen', 'ForceAtlas2 in the background; pinned and hand-placed objects stay') : t('Wurzel bzw. Mitte: das gewählte Objekt', 'Root or centre: the selected object')}>{t(l.de, l.en)}</Button>)}
          {running && <Button size="sm" variant="ghost" icon={LoaderCircle} onClick={() => view.cancelLayout()} tooltip={t('Layout abbrechen', 'Cancel layout')}>{t('läuft', 'running')}</Button>}
        </div>
        <Select size="sm" className="gr-grouping" label={t('Gruppierung', 'Grouping')} value={view.grouping.by} onChange={(v) => void applyGrouping(v === 'none' ? { by: 'none' } : { by: v as Exclude<Grouping['by'], 'none' | 'property'> })} options={GROUPINGS.map((g) => ({ value: g.value, label: t(g.de, g.en) }))} />
        <span className="gr-sep" aria-hidden />
        <IconButton size="sm" icon={Undo2} disabled={!view.undoLabel} label={view.undoLabel ? `${t('Ansicht zurück', 'View undo')}: ${t.bi(view.undoLabel)}` : t('Ansicht: nichts zurückzunehmen', 'View: nothing to undo')} onClick={() => view.undo()} />
        <IconButton size="sm" icon={Redo2} disabled={!view.redoLabel} label={view.redoLabel ? `${t('Ansicht wiederholen', 'View redo')}: ${t.bi(view.redoLabel)}` : t('Ansicht: nichts zu wiederholen', 'View: nothing to redo')} onClick={() => view.redo()} />
        <IconButton size="sm" icon={anyFixed ? PinOff : Pin} disabled={!sel.length} label={anyFixed ? t('Fixierung lösen', 'Unpin') : t('Auswahl fixieren', 'Pin selection')} onClick={() => view.setFixed(sel, !anyFixed)} />
        <IconButton size="sm" icon={EyeOff} disabled={!sel.length} label={t('Auswahl ausblenden', 'Hide selection')} onClick={() => { view.setHidden(sel, true); select([]); }} />
        <IconButton size="sm" icon={Eye} disabled={!hiddenCount} label={t(`${hiddenCount} ausgeblendete einblenden`, `Show ${hiddenCount} hidden`)} onClick={() => view.showAll()} />
        <IconButton size="sm" icon={Route} disabled={sel.length !== 2} label={sel.length === 2 ? t('Kürzeste Verbindung der zwei gewählten Objekte', 'Shortest connection of the two selected objects') : t('Kürzeste Verbindung: zwei Objekte mit Strg+Klick wählen', 'Shortest connection: select two objects with Ctrl+click')} onClick={() => void shortest(sel[0], sel[1])} />
        <span className="ui-spacer" />
        <IconButton size="sm" icon={Minus} label={t('Verkleinern', 'Zoom out')} onClick={() => renderer.current?.zoom(0.66)} />
        <IconButton size="sm" icon={Maximize} label={t('Alles einpassen', 'Fit all')} onClick={() => renderer.current?.fit()} />
        <IconButton size="sm" icon={Plus} label={t('Vergrößern', 'Zoom in')} onClick={() => renderer.current?.zoom(1.5)} />
        <MenuButton size="sm" variant="ghost" icon={Save} label={t('Ansicht', 'View')} items={[
          { label: t('Ansicht speichern …', 'Save view …'), icon: Save, disabled: empty, run: () => useGraphUi.setState({ dialog: { kind: 'save' } }) },
          { label: t('Gespeicherte Ansichten …', 'Saved views …'), icon: FolderOpen, run: () => useGraphUi.setState({ dialog: { kind: 'open' } }) },
          { separator: true },
          { label: t('Graph leeren', 'Clear graph'), icon: Trash2, disabled: empty, run: clearGraph },
        ]} />
        <MenuButton size="sm" variant="ghost" icon={Download} label={t('Export', 'Export')} disabled={empty} items={[
          { label: t('Bild (PNG)', 'Image (PNG)'), run: () => void exportPng(capture) },
          { label: t('Vektorgrafik (SVG)', 'Vector graphic (SVG)'), run: () => void exportSvg() },
          { label: 'GraphML', run: () => void exportGraphML() },
        ]} />
        <IconButton size="sm" icon={PanelRight} active={showInspector} label={t('Inspektor ein/aus', 'Toggle inspector')} onClick={() => setShowInspector((v) => !v)} />
      </div>
      <div className={cx('gr-main', showFilters && 'has-filters', showInspector && 'has-inspector')}>
        {showFilters && <Filters facets={counts} undated={visibility.undatedEdges} />}
        <div className="gr-stage">
          <div ref={host} className="gr-canvas" role="application" aria-label={t('Beziehungsgraph. Rechtsklick auf Objekte und Beziehungen öffnet Menüs.', 'Relationship graph. Right-click objects and relationships for menus.')} tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Delete' && sel.length) { view.setHidden(sel, true); select([]); e.preventDefault(); }
              else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { select([...visibility.nodes]); e.preventDefault(); }
            }}
          />
          <svg ref={overlay} className="gr-overlay" aria-hidden />
          {empty && !ui.busy && (
            <div className="gr-empty">
              <EmptyState
                icon={Waypoints} title={t('Der Graph ist leer', 'The graph is empty')}
                detail={t('Objekte suchen und hinzufügen, einen Fall laden, eine gespeicherte Ansicht öffnen oder in Object Explorer, Suche oder Fallakte „Im Graph zeigen“ wählen.', 'Search and add objects, load a case, open a saved view, or choose "Show in graph" in Object Explorer, search or a case file.')}
                actions={<>
                  <Button variant="primary" icon={Plus} onClick={() => useGraphUi.setState({ dialog: { kind: 'add' } })}>{t('Objekte hinzufügen', 'Add objects')}</Button>
                  {activeCase && <Button icon={Layers} onClick={() => void loadCase(activeCase)}>{t('Aktiven Fall laden', 'Load active case')}</Button>}
                  <Button icon={FolderOpen} onClick={() => useGraphUi.setState({ dialog: { kind: 'open' } })}>{t('Gespeicherte Ansicht', 'Saved view')}</Button>
                </>}
              />
            </div>
          )}
          {(ui.busy || running) && <div className="gr-busy" role="status"><Icon icon={LoaderCircle} size="sm" className="ui-spin" />{ui.busy ?? t('Layout wird berechnet (im Hintergrund)', 'Computing layout (in the background)')}</div>}
          {(ui.notice || ui.error) && (
            <div className={cx('gr-notice', ui.error && 'is-error')} role="status">
              <span>{ui.error ?? ui.notice}</span>
              <IconButton size="sm" icon={X} label={t('Hinweis schließen', 'Close notice')} onClick={() => useGraphUi.setState({ notice: null, error: null })} />
            </div>
          )}
          {!empty && (
            <div className="gr-legend" aria-label={t('Legende', 'Legend')}>
              {present.slice(0, 10).map((type) => <span key={type}><i className="gr-swatch" style={{ background: `var(${typeToken(type)})` }} />{typeName(type)}</span>)}
              <span><i className="gr-line is-confirmed" />{t('bestätigt', 'confirmed')}</span>
              <span><i className="gr-line is-proposed" />{t('vorgeschlagen, ungeprüft', 'proposed, unreviewed')}</span>
              <span><i className="gr-line is-thick" />{t('Stärke = unabhängige Belege', 'width = independent evidence')}</span>
              {ui.clusterInfo && <span className="ui-mono">{t(`${ui.clusterInfo.count} Cluster · Modularität ${ui.clusterInfo.modularity.toFixed(2)}`, `${ui.clusterInfo.count} clusters · modularity ${ui.clusterInfo.modularity.toFixed(2)}`)}</span>}
              <span className="ui-mono ui-faint">{t(`${fmtNum(visibility.nodes.size)} von ${fmtNum(stats.nodes)} Objekten · ${fmtNum(visibility.edges.size)} Beziehungen`, `${fmtNum(visibility.nodes.size)} of ${fmtNum(stats.nodes)} objects · ${fmtNum(visibility.edges.size)} relationships`)}</span>
            </div>
          )}
        </div>
        {showInspector && <Inspector stats={stats} />}
      </div>
      <GraphDialogs />
    </div>
  );
}
