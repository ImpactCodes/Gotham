/** Deutschland- und Welt-Ticker (je 28 px). Die Hülle stellt Zeile, Beschriftung und Menü, der Inhalt kommt aus der Panel-Registry. */
import { useMemo, useState } from 'react';
import { ExternalLink, EyeOff } from 'lucide-react';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { useSetting } from '@/core/settings';
import { openMenu, openView, type MenuItem } from '@/core/store';
import type { PanelDef } from '@/core/types';
import { cx, Icon } from '@/ui';
import { Boundary } from './Boundary';
import { detachArea, panelTarget, setAreaVisible, TICKERS, useDetached } from './layout';
import { AreaContext, type PanelFrame } from './slots';

export function TickerRow({ def, detached }: { def: PanelDef; detached?: boolean }) {
  const t = useT();
  const [metaEl, setMetaEl] = useState<HTMLElement | null>(null);
  const [actionsEl, setActionsEl] = useState<HTMLElement | null>(null);
  const [frame, setFrame] = useState<PanelFrame>({});
  const ctx = useMemo(() => ({
    areaId: def.id, detached: !!detached, maximized: false, metaEl, actionsEl,
    setFrame: (f: PanelFrame) => setFrame((old) => (old.count === f.count && old.live === f.live && old.title === f.title ? old : f)),
  }), [def.id, detached, metaEl, actionsEl]);
  const title = frame.title ?? t.bi(def);
  const menu = (): MenuItem[] => [
    ...(registry.views.has('news') ? [{ label: t('Newsroom öffnen', 'Open newsroom'), icon: registry.views.get('news')!.icon, run: () => openView('news') }] : []),
    { label: t('In eigenes Fenster lösen', 'Detach to window'), icon: ExternalLink, run: () => void detachArea(panelTarget(def.id), title) },
    { label: t('Ausblenden', 'Hide'), icon: EyeOff, run: () => setAreaVisible(def.id, false) },
  ];
  return (
    <div className={cx('sh-ticker', `is-${def.id}`)} role="region" aria-label={title} onContextMenu={detached ? undefined : (e) => openMenu(e, menu())}>
      <div className="sh-ticker-label">
        <Icon icon={def.icon} size="sm" />
        <span>{title}</span>
        {frame.live && <i className="ui-dot is-live sh-ticker-live" role="img" aria-label="live" />}
        <span className="sh-slot" ref={setMetaEl} />
      </div>
      <div className="sh-ticker-body">
        <AreaContext.Provider value={ctx}>
          <Boundary name={title} compact><def.Component detached={detached} /></Boundary>
        </AreaContext.Provider>
      </div>
      <span className="sh-slot" ref={setActionsEl} />
    </div>
  );
}

export function Tickers() {
  const de = useSetting('news.tickerEnabledDe');
  const world = useSetting('news.tickerEnabledWorld');
  const away = useDetached((s) => s.targets);
  const on: Record<string, boolean> = { 'ticker-de': de, 'ticker-world': world };
  const rows = TICKERS.map((x) => registry.panels.get(x.id)).filter((def): def is PanelDef => !!def && on[def.id] && !away.includes(panelTarget(def.id)));
  if (!rows.length) return null;
  return <div className="sh-tickers">{rows.map((def) => <TickerRow key={def.id} def={def} />)}</div>;
}
