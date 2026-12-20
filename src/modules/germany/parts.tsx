/** Gemeinsame Teile der Deutschland-Reiter: Block mit Ebenenzustand und Zeile eines Kartenobjekts. Fremde Texte als Text. */
import type { ReactNode } from 'react';
import { Crosshair, Power } from 'lucide-react';
import { showOnMap } from '@/core/actions';
import { fmtAgo, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { refreshLayer, setLayer, useLayer, type LayerState } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { failLabel } from '@/core/source';
import { useSetting } from '@/core/settings';
import { toastError } from '@/core/store';
import type { GeoItem, Severity } from '@/core/types';
import { BlockedState, Button, cx, ErrorState, IconButton, LoadingState, SeverityMark, useNow } from '@/ui';
import { openItem, selectItem } from '@/modules/map/actions';
import { LayerChip } from '@/modules/conflict/parts';

/** Zustand einer Ebene für einen Block: aus, lädt, Fehler, gesperrt oder Daten */
export function useLayerBlock(id: string): { on: boolean; st: LayerState } {
  const active = useSetting('map.activeLayers');
  return { on: active.includes(id), st: useLayer(id) };
}

/**
 * Rahmen eines Blocks mit Überschrift, Ebenen-Schalter und den Zuständen „aus“, „lädt“, „Abruf fehlgeschlagen“, „gesperrt“.
 * `children` erscheint nur, wenn die Ebene Daten liefert (auch leere).
 */
export function LayerSection({ id, title, count, children, note }: { id: string; title: string; count?: ReactNode; children: ReactNode; note?: ReactNode }) {
  const t = useT();
  const { on, st } = useLayerBlock(id);
  const def = registry.layers.get(id);
  let body: ReactNode = children;
  if (!def) body = <p className="de-note">{t('Diese Ebene ist in diesem Build nicht vorhanden.', 'This layer is not part of this build.')}</p>;
  else if (!on) {
    body = (
      <div className="de-line">
        <span className="de-note">{t('Ebene ist aus; es wird nichts abgerufen.', 'Layer is off; nothing is requested.')}</span>
        <Button size="sm" icon={Power} onClick={() => setLayer(id, true)}>{t('Einschalten', 'Switch on')}</Button>
      </div>
    );
  } else if (st.status === 'loading') body = <LoadingState compact title={t('Erster Abruf läuft', 'First request running')} />;
  else if (st.status === 'error' && !st.total) {
    body = <ErrorState compact detail={st.error ? `${failLabel(st.error.kind)}: ${st.error.message}` : undefined} onRetry={() => refreshLayer(id).catch((e) => toastError(t.bi(def), e))} />;
  } else if (st.status === 'blocked') body = <BlockedState compact detail={st.note ? t.bi(st.note) : st.error?.message} />;
  return (
    <section className="de-block" data-de-layer={id} data-status={on ? st.status : 'off'}>
      <header className="de-block-head">
        <h4>{title}</h4>
        {count}
        <span className="ui-spacer" />
        <LayerChip id={id} label={t('Ebene', 'Layer')} />
      </header>
      {on && st.status === 'error' && st.total > 0 && (
        <p className="de-note is-warn">{t(`Letzter Abruf fehlgeschlagen (${st.error ? failLabel(st.error.kind) : ''}); gezeigt wird der Stand ${st.fetchedAt ? fmtAgo(st.fetchedAt) : ''}.`, `Last request failed (${st.error ? failLabel(st.error.kind) : ''}); showing the state ${st.fetchedAt ? fmtAgo(st.fetchedAt) : ''}.`)}</p>
      )}
      {body}
      {note}
    </section>
  );
}

export const countText = (inRegion: number, total: number, t: ReturnType<typeof useT>) => (
  <span className="de-count"><b>{fmtNum(inRegion)}</b> {t('im Gebiet', 'in area')} · {fmtNum(total)} {t('gesamt', 'total')}</span>
);

/** Zeile eines Kartenobjekts: Schweregrad, Titel (öffnet das Objektfenster), Ort, Zeiten, Quelle, Karte */
export function ItemRow({ item, meta, media }: { item: GeoItem; meta?: ReactNode; media?: boolean }) {
  const t = useT();
  const now = useNow(60_000);
  const sev = (item.severity ?? 0) as Severity;
  const open = (e: React.MouseEvent) => { selectItem(item); openItem(item, undefined, { x: e.clientX, y: e.clientY }); };
  return (
    <li className={cx('de-item', `sev-${sev}`, media && 'is-media')} data-item={item.id}>
      <SeverityMark level={sev} hideLabel />
      <span className="de-item-main">
        <button type="button" className="de-item-title ui-selectable" onClick={open}>{item.title}</button>
        <span className="de-item-meta">
          {meta}
          {item.eventTime != null && <span title={t('Ereigniszeit', 'Event time')}>{item.eventTime > now ? t('ab', 'from') : t('seit', 'since')} {fmtDateTime(item.eventTime)}</span>}
          {item.eventTime == null && item.publishedAt != null && <span title={t('Veröffentlicht', 'Published')}>{fmtDateTime(item.publishedAt)}</span>}
          <span className="ui-faint">{item.sourceName} · {t('abgerufen', 'retrieved')} {fmtAgo(item.fetchedAt, Math.max(now, item.fetchedAt))}</span>
        </span>
      </span>
      <IconButton size="sm" icon={Crosshair} label={t('Auf der Karte zeigen', 'Show on the map')} onClick={() => showOnMap([item], item.title)} />
    </li>
  );
}

/** Liste mit „mehr zeigen“ */
export function MoreList<T>({ items, limit, render, more }: { items: readonly T[]; limit: number; render: (x: T) => ReactNode; more: (n: number) => ReactNode }) {
  return <>{items.slice(0, limit).map(render)}{items.length > limit && more(items.length - limit)}</>;
}
