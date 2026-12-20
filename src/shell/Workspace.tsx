/** Inhalt des aktiven Tabs: Dashboard, Kartenansicht mit Seitenbereich oder vollflächige Ansicht. */
import { useEffect, useMemo, useRef } from 'react';
import { Eye, Globe, LayoutDashboard } from 'lucide-react';
import { bus } from '@/core/bus';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { register } from '@/core/registry-store';
import { activeView, openView, useUi } from '@/core/store';
import type { ViewDef } from '@/core/types';
import { Button, EmptyState, Split, type SplitItem } from '@/ui';
import { AreaFrame } from './Area';
import { GLOBAL_VIEW, startView } from './nav-model';
import { Boundary } from './Boundary';
import { useExtent, useFittedSizes } from './fit-sizes';
import { isDashboardPanel, MAP_AREA, panelTarget, saveSizes, scopedSizes, setAreaVisible, showAllAreas, SIDE_AREA, useArrangement, useDetached } from './layout';

/* Die Startansicht gehört der Hülle: Karte links, rechts die Panels aus der Registry. */
if (!registry.views.has(GLOBAL_VIEW)) {
  register('views', [{ id: GLOBAL_VIEW, de: 'Globale Lage', en: 'Global Monitor', icon: Globe, order: 0, group: 'monitor', layout: 'map' }], 'src/shell');
}

const SHARE: Record<string, number> = { 'live-tv': 36, webcams: 32, 'news-feed': 32 };

/** Spalte des Dashboards: registrierte, eingeblendete und nicht abgelöste Panels in der gespeicherten Reihenfolge. */
function useColumnPanels() {
  const { order } = useArrangement();
  const hidden = useUi((s) => s.panels.hidden);
  const detached = useDetached((s) => s.targets);
  return order.filter((id) => isDashboardPanel(id) && !hidden.includes(id) && !detached.includes(panelTarget(id))).map((id) => registry.panels.get(id)!);
}

function DashboardColumn({ scope }: { scope: string }) {
  const t = useT();
  const panels = useColumnPanels();
  const sizes = useUi((s) => s.panels.sizes);
  const maximized = useUi((s) => s.panels.maximized);
  const box = useRef<HTMLDivElement>(null);
  const height = useExtent(box, 'column');
  const items: SplitItem[] = panels.map((def) => ({
    id: def.id, min: def.minHeight ?? 120, share: SHARE[def.id] ?? 28,
    node: (
      <AreaFrame id={def.id} title={t.bi(def)} icon={def.icon} HeaderExtra={def.headerExtra} movable>
        <def.Component />
      </AreaFrame>
    ),
  }));
  const stored = useMemo(() => scopedSizes(sizes, scope, items.map((i) => i.id)), [sizes, scope, items.map((i) => i.id).join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  // Ein neu eingeblendetes Panel bekommt mindestens seine Mindesthöhe (`PanelDef.minHeight`), soweit die Spalte reicht
  const shown = useFittedSizes(items, stored, height);
  return (
    <div ref={box} className="sh-fit" data-fit={shown === stored ? 'stored' : 'min'}>
      <Split direction="column" items={items} sizes={shown} onSizes={(next) => saveSizes(scope, next)} maximized={maximized} />
    </div>
  );
}

function MissingView({ id }: { id: string }) {
  const t = useT();
  return (
    <EmptyState
      icon={LayoutDashboard}
      title={t('Ansicht nicht verfügbar', 'View not available')}
      detail={t(`Die Ansicht „${id}“ ist in diesem Build nicht registriert.`, `The view “${id}” is not registered in this build.`)}
      actions={id === GLOBAL_VIEW ? undefined : <Button onClick={() => openView(startView())}>{t('Zur Startansicht', 'Go to start view')}</Button>}
    />
  );
}

/** Karte links, Seitenbereich rechts (oder getauscht). Fehlt eines von beiden, füllt das andere die Fläche. */
function MapLayout({ def, detached }: { def: ViewDef; detached?: boolean }) {
  const t = useT();
  const mapView = registry.views.get('map');
  const MapSurface = mapView?.Main;
  const { side } = useArrangement();
  const sizes = useUi((s) => s.panels.sizes);
  const hidden = useUi((s) => s.panels.hidden);
  const maximized = useUi((s) => s.panels.maximized);
  const away = useDetached((s) => s.targets);
  const column = useColumnPanels();
  const dashboard = def.id === GLOBAL_VIEW;
  const scope = dashboard ? 'dash' : `view.${def.id}`;

  const mapShown = !!MapSurface && (detached || (!hidden.includes(MAP_AREA) && !away.includes(panelTarget(MAP_AREA))));
  const Side = def.Side;
  const sideShown = dashboard ? column.length > 0 : !!Side;

  const items: SplitItem[] = [];
  if (mapShown && MapSurface) {
    const Overlay = def.MapOverlay;
    items.push({
      id: MAP_AREA, min: 360, share: 61,
      node: (
        <AreaFrame id={MAP_AREA} title={t.bi(def)} icon={def.icon} detached={detached}>
          <div className="sh-map">
            <MapSurface />
            {Overlay && <div className="sh-map-overlay"><Boundary name={t.bi(def)} silent><Overlay /></Boundary></div>}
          </div>
        </AreaFrame>
      ),
    });
  }
  if (sideShown) {
    items.push({
      id: SIDE_AREA, min: 300, share: 39,
      node: dashboard
        ? <DashboardColumn scope="dash.col" />
        : <div className="sh-side"><Boundary name={t.bi(def)}>{Side && <Side />}</Boundary></div>,
    });
  }
  if (side === 'left') items.reverse();

  if (!items.length) {
    const nothing = dashboard ? !MapSurface && ![...registry.panels.keys()].some(isDashboardPanel) : true;
    return nothing ? (
      <EmptyState
        icon={LayoutDashboard}
        title={t('Keine Bereiche vorhanden', 'No areas available')}
        detail={t('In diesem Build sind weder die Karte noch Panels für diese Ansicht registriert.', 'Neither the map nor panels for this view are registered in this build.')}
      />
    ) : (
      <EmptyState
        icon={Eye}
        title={t('Alle Bereiche sind ausgeblendet oder abgelöst', 'All areas are hidden or detached')}
        actions={<Button onClick={showAllAreas}>{t('Alle einblenden', 'Show all')}</Button>}
      />
    );
  }
  // Ein maximiertes Panel der Spalte braucht auch auf dieser Ebene die ganze Fläche
  const max = maximized === MAP_AREA ? MAP_AREA : maximized && column.some((p) => p.id === maximized) && dashboard ? SIDE_AREA : null;
  return (
    <div className="sh-grid">
      <Split direction="row" items={items} sizes={scopedSizes(sizes, scope, items.map((i) => i.id))} onSizes={(next) => saveSizes(scope, next)} maximized={max} />
    </div>
  );
}

/** Stellt eine Ansicht dar. Im Hauptfenster die des aktiven Tabs, im abgelösten Fenster die angeforderte. */
export function ViewHost({ viewId, detached }: { viewId: string; detached?: boolean }) {
  const t = useT();
  const def = registry.views.get(viewId);

  useEffect(() => {
    try { def?.onEnter?.(); } catch (e) { console.error(`onEnter ${viewId}`, e); }
  }, [def, viewId]);

  if (!def) return <MissingView id={viewId} />;
  if (def.layout === 'map') return <MapLayout def={def} detached={detached} />;
  const Main = def.Main;
  if (!Main) return <MissingView id={viewId} />;
  return <div className="sh-full" key={def.id}><Boundary name={t.bi(def)}><Main /></Boundary></div>;
}

export function Workspace() {
  const view = useUi(activeView);
  const tab = useUi((s) => s.activeTab);

  // Ein Panel, das angesprochen wird, muss sichtbar sein
  useEffect(() => bus.on('panel:focus', ({ panelId }) => {
    if (!registry.panels.has(panelId)) return;
    setAreaVisible(panelId, true);
    const ui = useUi.getState();
    if (ui.panels.maximized && ui.panels.maximized !== panelId) ui.setPanels({ maximized: null });
  }), []);

  return (
    <div className="sh-workspace" role="tabpanel" id={`sh-view-${tab}`} aria-label={registry.views.get(view)?.de ?? view}>
      <ViewHost viewId={view} />
    </div>
  );
}
