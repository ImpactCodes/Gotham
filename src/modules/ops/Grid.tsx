/**
 * Raster eines Layouts im Operations-Fenster: Spalten und Bereiche mit Splittern (Größen werden sofort gespeichert),
 * Rahmen mit Kopfzeile für Karte und Panels, rahmenlose Seitenleisten und Ansichten, Werkzeuge zum Umsortieren.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Maximize2, Minimize2, Move, PanelsTopLeft, X, type LucideIcon } from 'lucide-react';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { openMenu, type MenuItem } from '@/core/store';
import { Boundary } from '@/shell/Boundary';
import { AreaContext, type PanelFrame } from '@/shell/slots';
import { cx, EmptyState, Icon, IconButton, Panel, Split, type SplitItem } from '@/ui';
import {
  areaInfo, canMove, moveSlot, parseArea, removeSlot, updateArrangement, withColumnShares, withSlotShares,
  type AreaId, type AreaInfo, type MoveDir, type OpsArrangement, type OpsLayoutId,
} from './logic';

interface GridProps {
  layout: OpsLayoutId;
  arrangement: OpsArrangement;
  editing: boolean;
  maximized: AreaId | null;
  onMaximize: (id: AreaId | null) => void;
  /** Titel der Karte (Layoutname und Ausschnitt) */
  mapTitle: string;
}

const MOVES: { dir: MoveDir; icon: LucideIcon; de: string; en: string }[] = [
  { dir: 'left', icon: ArrowLeft, de: 'Nach links', en: 'Move left' },
  { dir: 'up', icon: ArrowUp, de: 'Nach oben', en: 'Move up' },
  { dir: 'down', icon: ArrowDown, de: 'Nach unten', en: 'Move down' },
  { dir: 'right', icon: ArrowRight, de: 'Nach rechts', en: 'Move right' },
];

export function OpsGrid({ layout, arrangement, editing, maximized, onMaximize, mapTitle }: GridProps) {
  const max = maximized && arrangement.columns.some((c) => c.slots.some((s) => s.area === maximized)) ? maximized : null;
  const maxColumn = max ? arrangement.columns.find((c) => c.slots.some((s) => s.area === max))?.id ?? null : null;
  // Kartenüberlagerungen der Seitenleisten im Layout (wie in der jeweiligen Kartenansicht)
  const overlays = arrangement.columns.flatMap((c) => c.slots).map((s) => parseArea(s.area)).filter((p) => p?.kind === 'side').map((p) => p!.ref);

  const columns: SplitItem[] = arrangement.columns.map((col) => ({
    id: col.id, min: 280, share: col.share,
    node: (
      <Split
        direction="column"
        items={col.slots.map((slot): SplitItem => {
          const info = areaInfo(slot.area);
          const p = parseArea(slot.area);
          const min = p?.kind === 'panel' ? registry.panels.get(p.ref)?.minHeight ?? 120 : p?.kind === 'map' ? 220 : 180;
          return {
            id: slot.area, min, share: slot.share,
            node: <Area layout={layout} arrangement={arrangement} info={info} editing={editing} maximized={max === slot.area} onMaximize={onMaximize} mapTitle={mapTitle} overlays={overlays} />,
          };
        })}
        sizes={Object.fromEntries(col.slots.map((s) => [s.area, s.share]))}
        onSizes={(next) => updateArrangement(layout, (a) => withSlotShares(a, col.id, next))}
        maximized={maxColumn === col.id ? max : null}
      />
    ),
  }));

  return (
    <div className="ops-grid">
      <Split
        direction="row" items={columns}
        sizes={Object.fromEntries(arrangement.columns.map((c) => [c.id, c.share]))}
        onSizes={(next) => updateArrangement(layout, (a) => withColumnShares(a, next))}
        maximized={maxColumn}
      />
    </div>
  );
}

interface AreaProps {
  layout: OpsLayoutId;
  arrangement: OpsArrangement;
  info: AreaInfo;
  editing: boolean;
  maximized: boolean;
  onMaximize: (id: AreaId | null) => void;
  mapTitle: string;
  overlays: string[];
}

function Area({ layout, arrangement, info, editing, maximized, onMaximize, mapTitle, overlays }: AreaProps) {
  const t = useT();
  const title = info.kind === 'map' ? mapTitle : t.bi(info);
  const toggle = () => onMaximize(maximized ? null : info.id);
  const move = (dir: MoveDir) => updateArrangement(layout, (a) => moveSlot(a, info.id, dir));
  const remove = () => { if (maximized) onMaximize(null); updateArrangement(layout, (a) => removeSlot(a, info.id)); };
  const menu = (): MenuItem[] => [
    { label: maximized ? t('Verkleinern', 'Restore') : t('Maximieren', 'Maximise'), icon: maximized ? Minimize2 : Maximize2, run: toggle },
    { separator: true },
    ...MOVES.map((m): MenuItem => ({ label: t(m.de, m.en), icon: m.icon, disabled: !canMove(arrangement, info.id, m.dir), run: () => move(m.dir) })),
    { separator: true },
    { label: t('Aus diesem Layout entfernen', 'Remove from this layout'), icon: X, danger: true, run: remove },
  ];

  // Beim Anpassen eine eigene Zeile über dem Bereich: verdeckt keine Bedienelemente des Inhalts
  const tools = editing && (
    <div className="ops-tools" role="toolbar" aria-label={t(`${title} anordnen`, `Arrange ${title}`)}>
      <Icon icon={Move} size="sm" />
      <span className="ops-tools-name" title={title}>{title}</span>
      {MOVES.map((m) => (
        <IconButton key={m.dir} size="sm" icon={m.icon} label={t(m.de, m.en)} disabled={!canMove(arrangement, info.id, m.dir)} onClick={() => move(m.dir)} />
      ))}
      <IconButton size="sm" icon={maximized ? Minimize2 : Maximize2} label={maximized ? t('Verkleinern', 'Restore') : t('Maximieren', 'Maximise')} onClick={toggle} />
      <IconButton size="sm" icon={X} danger label={t('Aus diesem Layout entfernen', 'Remove from this layout')} onClick={remove} />
    </div>
  );

  if (!info.available) {
    return (
      <Framed id={info.id} title={title} icon={PanelsTopLeft} maximized={maximized} onMaximize={toggle} onMenu={menu} editing={editing} tools={tools}>
        <div className="ops-missing">
          <EmptyState
            icon={PanelsTopLeft} title={t('Bereich nicht verfügbar', 'Area not available')}
            detail={t(`„${info.id}“ ist in diesem Build nicht registriert. Über „Layout anpassen“ entfernen oder das Layout zurücksetzen.`, `“${info.id}” is not registered in this build. Remove it via “Customise layout” or reset the layout.`)}
          />
        </div>
      </Framed>
    );
  }

  if (info.kind === 'map') {
    const MapSurface = registry.views.get('map')?.Main;
    return (
      <Framed id={info.id} title={title} icon={info.icon ?? undefined} maximized={maximized} onMaximize={toggle} onMenu={menu} editing={editing} tools={tools}>
        <div className="ops-map">
          {MapSurface && <MapSurface />}
          {overlays.map((viewId) => {
            const Overlay = registry.views.get(viewId)?.MapOverlay;
            return Overlay ? <div key={viewId} className="ops-map-overlay"><Boundary name={viewId} silent><Overlay /></Boundary></div> : null;
          })}
        </div>
      </Framed>
    );
  }

  if (info.kind === 'panel') {
    const def = registry.panels.get(info.ref)!;
    return (
      <Framed id={info.id} title={title} icon={def.icon} maximized={maximized} onMaximize={toggle} onMenu={menu} editing={editing} tools={tools} HeaderExtra={def.headerExtra}>
        <def.Component detached />
      </Framed>
    );
  }

  // Seitenleisten und ganze Ansichten bringen eigene Kopfzeilen mit
  const view = registry.views.get(info.ref)!;
  const Body = info.kind === 'side' ? view.Side : view.Main;
  return (
    <div className={cx('ops-area', 'is-bare', editing && 'is-editing')} data-ops-area={info.id}>
      {tools}
      <div className="ops-bare">
        <Boundary name={title}>{Body && <Body />}</Boundary>
      </div>
    </div>
  );
}

interface FramedProps {
  id: AreaId;
  title: string;
  icon?: LucideIcon;
  maximized: boolean;
  onMaximize: () => void;
  onMenu: () => MenuItem[];
  editing: boolean;
  tools: ReactNode;
  HeaderExtra?: React.ComponentType;
  children: ReactNode;
}

/** Rahmen mit Kopfzeile; Panels füllen sie wie in der Hülle über `HeaderSlot` und `usePanelFrame`. */
function Framed({ id, title, icon, maximized, onMaximize, onMenu, editing, tools, HeaderExtra, children }: FramedProps) {
  const [metaEl, setMetaEl] = useState<HTMLElement | null>(null);
  const [actionsEl, setActionsEl] = useState<HTMLElement | null>(null);
  const [frame, setFrame] = useState<PanelFrame>({});
  const ctx = useMemo(() => ({
    // Das Operations-Fenster ist ein eigenes Fenster: Panels zeigen sich wie abgelöst (z. B. ausführlicher Feed)
    areaId: id, detached: true, maximized, metaEl, actionsEl,
    setFrame: (f: PanelFrame) => setFrame((old) => (old.count === f.count && old.live === f.live && old.title === f.title ? old : f)),
  }), [id, maximized, metaEl, actionsEl]);
  const shown = frame.title ?? title;
  return (
    <div className={cx('ops-area', editing && 'is-editing')} data-ops-area={id}>
      {tools}
      <Panel
        title={shown} icon={icon} count={frame.count} live={frame.live} scroll={false} maximized={maximized}
        meta={<span className="ops-slot" ref={setMetaEl} />}
        actions={<><span className="ops-slot" ref={setActionsEl} />{HeaderExtra && <Boundary name={title} silent><HeaderExtra /></Boundary>}</>}
        onMaximize={onMaximize}
        onHeaderContextMenu={(e) => openMenu(e, onMenu())}
      >
        <AreaContext.Provider value={ctx}>
          <Boundary name={title}>{children}</Boundary>
        </AreaContext.Provider>
      </Panel>
    </div>
  );
}
