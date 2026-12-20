/** Kurzinfo unter dem Zeiger und die Objektliste einer Gruppe oder Radiusauswahl. Fremde Texte stehen immer als Text im DOM. */
import { useEffect, useState } from 'react';
import { Clock, X } from 'lucide-react';
import { fmtAgo, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { openMenu } from '@/core/store';
import type { GeoItem } from '@/core/types';
import { Icon, IconButton, MapPanel, SeverityMark, useNow, VirtualList } from '@/ui';
import { itemMenu, openItem, selectItem } from './actions';
import { Glyph } from './Glyph';
import { useEngine, type MapEngine } from './logic';
import { useMapUi } from './state';

/** Zeit, die ein Objekt auf der Zeitachse einordnet, mit ihrer Bezeichnung. Die Abrufzeit zählt nur, wenn nichts anderes bekannt ist. */
export function leadTime(item: GeoItem, t: ReturnType<typeof useT>): { label: string; at: number } {
  if (item.eventTime != null) return { label: t('Ereignis', 'Event'), at: item.eventTime };
  if (item.publishedAt != null) return { label: t('Veröffentlicht', 'Published'), at: item.publishedAt };
  return { label: t('Abgerufen', 'Retrieved'), at: item.fetchedAt };
}

export function HoverCard({ engine }: { engine: MapEngine }) {
  const t = useT();
  const hover = useEngine(engine, (s) => s.hover);
  const view = useEngine(engine, (s) => s.view);
  const tool = useEngine(engine, (s) => s.draw.tool);
  const now = useNow(30_000);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = engine.map.getContainer();
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [engine]);
  if (!hover || tool) return null;

  const at: [number, number] = hover.kind === 'item' ? [hover.item.lon, hover.item.lat] : hover.lngLat;
  let p: { x: number; y: number };
  try { p = engine.map.project(at); } catch { return null; }
  void view; // neu zeichnen, sobald sich der Ausschnitt ändert
  // Rechts unten vom Objekt; reicht der Platz bis zur Werkzeugspalte nicht, auf die andere Seite
  const left = p.x > size.w - 340;
  const up = p.y > size.h - 120;
  const style = { left: left ? undefined : p.x + 16, right: left ? size.w - p.x + 16 : undefined, top: up ? undefined : p.y + 14, bottom: up ? size.h - p.y + 14 : undefined };
  const def = hover.def;

  if (hover.kind === 'cluster') {
    return (
      <div className="mp-hover" style={style} role="tooltip">
        <span className="mp-hover-layer">{def ? t.bi(def) : t('Ergebnis', 'Result')}</span>
        <strong>{t(`${fmtNum(hover.count)} Objekte in dieser Gruppe`, `${fmtNum(hover.count)} objects in this group`)}</strong>
        <span className="mp-hover-meta">{t('Klick öffnet die Gruppe · Rechtsklick listet die Objekte', 'Click expands the group · right-click lists the objects')}</span>
      </div>
    );
  }
  const item = hover.item;
  const time = leadTime(item, t);
  return (
    <div className="mp-hover" style={style} role="tooltip">
      <span className="mp-hover-layer">
        <Glyph name={(item.props?.icon as string) ?? def?.icon} color={item.color ?? def?.color} />
        {def ? t.bi(def) : item.layerId}
        {!!item.severity && <SeverityMark level={item.severity} hideLabel />}
      </span>
      <strong>{item.title}</strong>
      {item.value != null && <span className="mp-hover-value">{fmtNum(item.value, Number.isInteger(item.value) ? 0 : 2)}{item.unit ? ` ${item.unit}` : ''}</span>}
      <span className="mp-hover-meta">{item.sourceName} · {time.label} {fmtAgo(time.at, Math.max(now, Math.min(time.at, Date.now())))}</span>
    </div>
  );
}

/** Liste der Objekte einer Gruppe oder einer Radiusauswahl; schwebt rechts oben auf der Karte. */
export function ItemList({ engine }: { engine: MapEngine }) {
  const t = useT();
  const list = useMapUi((s) => s.list);
  const now = useNow(30_000);
  if (!list) return null;
  const close = () => useMapUi.setState({ list: null });
  return (
    <MapPanel className="mp-list" label={list.title}>
      <header>
        <strong className="ui-caps ui-truncate">{list.title}</strong>
        <span className="ui-count">{fmtNum(list.items.length)}</span>
        <span className="ui-spacer" />
        <IconButton size="sm" icon={X} label={t('Liste schließen', 'Close list')} onClick={close} />
      </header>
      {list.items.length ? (
        <VirtualList
          className="mp-list-rows" items={list.items} getId={(i) => i.id} label={list.title} estimate={36}
          onOpen={(i) => { selectItem(i); openItem(i); engine.flyTo({ lon: i.lon, lat: i.lat }); }}
          onContextMenu={(i, e) => openMenu(e, itemMenu(engine, i, registry.layers.get(i.layerId), { x: e.clientX, y: e.clientY }))}
          renderItem={(i) => {
            const def = registry.layers.get(i.layerId);
            const time = leadTime(i, t);
            return (
              <div className="mp-list-row">
                <Glyph name={(i.props?.icon as string) ?? def?.icon} color={i.color ?? def?.color} />
                <span className="mp-list-text">
                  <span className="ui-truncate">{i.title}</span>
                  <small className="ui-truncate">{def ? t.bi(def) : i.layerId} · <Icon icon={Clock} size="sm" /> {time.label} {fmtAgo(time.at, Math.max(now, Math.min(time.at, Date.now())))}</small>
                </span>
              </div>
            );
          }}
          footer={list.more > 0 ? <p className="mp-note">{t(`${fmtNum(list.more)} weitere Objekte sind nicht aufgeführt. Zum Eingrenzen hineinzoomen.`, `${fmtNum(list.more)} more objects are not listed. Zoom in to narrow down.`)}</p> : undefined}
        />
      ) : <p className="mp-note">{t('Keine Objekte.', 'No objects.')}</p>}
    </MapPanel>
  );
}
