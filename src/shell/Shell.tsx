/** Rahmen des Hauptfensters: Navigation, Tabs, Arbeitsfläche mit Fenstern, Ticker, Statusleiste. */
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { useUi } from '@/core/store';
import { Split, type SplitItem } from '@/ui';
import { AreaDragOverlay, AreaFrame } from './Area';
import { ShellDialogs } from './Dialogs';
import { panelTarget, saveSizes, scopedSizes, useDetached } from './layout';
import { Nav } from './Nav';
import { Palette } from './Palette';
import { ScaleHint } from './ScaleHint';
import { StatusBar } from './StatusBar';
import { TabsBar } from './TabsBar';
import { Tickers } from './Tickers';
import { Windows } from './Windows';
import { Workspace } from './Workspace';

export function Shell() {
  const t = useT();
  const aiOpen = useUi((s) => s.aiOpen);
  const sizes = useUi((s) => s.panels.sizes);
  const away = useDetached((s) => s.targets);
  const ai = registry.panels.get('ai');

  const items: SplitItem[] = [{ id: 'main', min: 520, share: 74, node: <Workspace /> }];
  if (ai && aiOpen && !away.includes(panelTarget('ai'))) {
    items.push({
      id: 'ai', min: 300, share: 26,
      node: (
        <div className="sh-aside">
          <AreaFrame id="ai" title={t.bi(ai)} icon={ai.icon} HeaderExtra={ai.headerExtra} noMaximize onHide={() => useUi.getState().set({ aiOpen: false })}>
            <ai.Component />
          </AreaFrame>
        </div>
      ),
    });
  }

  return (
    <div className="sh-root">
      <Nav />
      <TabsBar />
      <main className="sh-main">
        <Split direction="row" items={items} sizes={scopedSizes(sizes, 'shell', items.map((i) => i.id))} onSizes={(next) => saveSizes('shell', next)} />
        <Windows />
      </main>
      <Tickers />
      <StatusBar />
      <AreaDragOverlay />
      <Palette />
      <ShellDialogs />
      <ScaleHint />
    </div>
  );
}
