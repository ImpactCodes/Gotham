/** Workspace-Tabs (32 px): Tabs der geöffneten Ansichten, Bereiche ein- und ausblenden, Workspaces als gespeicherte Layouts. */
import { ArrowLeftRight, Copy, ExternalLink, Eye, FolderPlus, LayoutGrid, Layers, PanelRight, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { tr, useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { useSetting } from '@/core/settings';
import { runAction, useCombo } from '@/core/shortcuts';
import { openMenu, useUi, type MenuItem, type Tab } from '@/core/store';
import { confirmDialog, IconButton, MenuButton, Tabs } from '@/ui';
import { promptText } from './Dialogs';
import { detachArea, dockArea, flipSide, isAreaVisible, isDashboardPanel, MAP_AREA, panelTarget, resetLayout, setAreaVisible, showAllAreas, TICKERS, useArrangement, useDetached } from './layout';
import { activeWorkspaceName, createWorkspace, deleteWorkspace, openWorkspace, renameWorkspace, useWorkspaces } from './workspaces';

/** Menü „Bereiche“: alles, was sich im Dashboard und am unteren Rand ein- und ausblenden lässt. */
export function useAreaMenu(): () => MenuItem[] {
  const t = useT();
  // Abonnieren, damit die Häkchen beim nächsten Öffnen stimmen
  useUi((s) => s.panels.hidden);
  useUi((s) => s.aiOpen);
  useSetting('news.tickerEnabledDe');
  useSetting('news.tickerEnabledWorld');
  const { order } = useArrangement();
  const away = useDetached((s) => s.targets);

  return () => {
    const entry = (id: string, label: string): MenuItem => {
      const target = panelTarget(id);
      if (away.includes(target)) return { label: t(`${label} (abgelöst, andocken)`, `${label} (detached, dock)`), icon: ExternalLink, run: () => dockArea(target) };
      const on = isAreaVisible(id);
      return { label, checked: on, run: () => setAreaVisible(id, !on) };
    };
    const items: MenuItem[] = [];
    const map = registry.views.get('map');
    if (map?.Main) items.push(entry(MAP_AREA, t('Karte', 'Map')));
    const panels = [...registry.panels.values()].filter((p) => isDashboardPanel(p.id));
    const placed = order.map((id) => panels.find((p) => p.id === id)).filter((p) => !!p);
    const rest = panels.filter((p) => !order.includes(p.id));
    for (const p of [...placed, ...rest]) items.push(entry(p.id, t.bi(p)));
    const fixed = [...TICKERS.map((x) => x.id), 'ai'].map((id) => registry.panels.get(id)).filter((p) => !!p);
    if (items.length && fixed.length) items.push({ separator: true });
    for (const p of fixed) items.push(entry(p.id, t.bi(p)));
    if (items.length) items.push({ separator: true });
    items.push(
      { label: t('Alle einblenden', 'Show all'), icon: Eye, run: showAllAreas },
      { label: t('Karte und Spalte tauschen', 'Swap map and column'), icon: ArrowLeftRight, run: flipSide },
      { label: t('Layout zurücksetzen', 'Reset layout'), icon: RotateCcw, run: resetLayout },
    );
    return items;
  };
}

export async function askNewWorkspace(copy: boolean) {
  const t = tr;
  const name = await promptText({
    title: copy ? t('Layout als Workspace speichern', 'Save layout as workspace') : t('Neuer Workspace', 'New workspace'),
    label: t('Name', 'Name'), confirm: t('Anlegen', 'Create'),
  });
  if (name) await createWorkspace(name, copy);
}

function useWorkspaceMenu(): { label: string; items: () => MenuItem[] } {
  const t = useT();
  const active = useSetting('workspace.active');
  const list = useWorkspaces((s) => s.list);
  const name = activeWorkspaceName(list, active);
  const items = (): MenuItem[] => [
    ...list.map((w): MenuItem => ({ label: w.name, checked: w.id === active, run: () => void openWorkspace(w.id) })),
    { separator: true },
    { label: t('Neuer Workspace …', 'New workspace …'), icon: FolderPlus, run: () => void askNewWorkspace(false) },
    { label: t('Layout als Workspace speichern …', 'Save layout as workspace …'), icon: Copy, run: () => void askNewWorkspace(true) },
    {
      label: t('Umbenennen …', 'Rename …'), icon: Pencil, run: async () => {
        const next = await promptText({ title: t('Workspace umbenennen', 'Rename workspace'), label: t('Name', 'Name'), initial: name, confirm: t('Umbenennen', 'Rename') });
        if (next && next !== name) await renameWorkspace(active, next);
      },
    },
    { label: t('Layout zurücksetzen', 'Reset layout'), icon: RotateCcw, run: resetLayout },
    {
      label: t('Workspace löschen …', 'Delete workspace …'), icon: Trash2, danger: true, disabled: list.length < 2, run: async () => {
        const ok = await confirmDialog({
          title: t(`Workspace „${name}“ löschen?`, `Delete workspace “${name}”?`),
          text: t('Tabs, Fenster und Anordnung dieses Workspace gehen verloren. Daten und Fälle bleiben erhalten.', 'Tabs, windows and arrangement of this workspace are lost. Data and cases are kept.'),
          confirm: t('Löschen', 'Delete'), danger: true,
        });
        if (ok) await deleteWorkspace(active);
      },
    },
  ];
  return { label: name, items };
}

export function TabsBar() {
  const t = useT();
  const tabs = useUi((s) => s.tabs);
  const activeTab = useUi((s) => s.activeTab);
  const newTab = useCombo('tab.new');
  const aiCombo = useCombo('ai.open');
  const areaMenu = useAreaMenu();
  const workspace = useWorkspaceMenu();
  const ui = useUi.getState();

  const title = (tab: Tab) => {
    const def = registry.views.get(tab.view);
    return tab.title ?? (def ? t.bi(def) : tab.view);
  };
  const tabMenu = (id: string): MenuItem[] => {
    const tab = tabs.find((x) => x.id === id);
    if (!tab) return [];
    const at = tabs.indexOf(tab);
    const keepOnly = (keep: string[]) => {
      if (!keep.includes(useUi.getState().activeTab)) ui.activateTab(id);
      for (const x of tabs) if (!keep.includes(x.id)) useUi.getState().closeTab(x.id);
    };
    return [
      { label: t('Neuer Tab', 'New tab'), icon: Plus, shortcut: newTab || undefined, run: () => void runAction('tab.new') },
      { label: t('Tab duplizieren', 'Duplicate tab'), icon: Copy, run: () => ui.addTab(tab.view) },
      {
        label: t('Umbenennen …', 'Rename …'), icon: Pencil, run: async () => {
          const next = await promptText({ title: t('Tab umbenennen', 'Rename tab'), label: t('Name', 'Name'), initial: title(tab), confirm: t('Umbenennen', 'Rename') });
          if (next != null) ui.renameTab(id, next);
        },
      },
      { label: t('In eigenes Fenster lösen', 'Detach to window'), icon: ExternalLink, run: () => void detachArea(`view:${tab.view}`, title(tab)) },
      { separator: true },
      { label: t('Schließen', 'Close'), icon: X, disabled: tabs.length < 2, run: () => ui.closeTab(id) },
      { label: t('Andere Tabs schließen', 'Close other tabs'), disabled: tabs.length < 2, run: () => keepOnly([id]) },
      { label: t('Tabs rechts schließen', 'Close tabs to the right'), disabled: at === tabs.length - 1, run: () => keepOnly(tabs.slice(0, at + 1).map((x) => x.id)) },
    ];
  };

  return (
    <div className="sh-tabs">
      <Tabs
        variant="workspace" label={t('Geöffnete Ansichten', 'Open views')} panelId="sh-view"
        items={tabs.map((tab) => ({ id: tab.id, label: title(tab), icon: registry.views.get(tab.view)?.icon, closable: tabs.length > 1 }))}
        value={activeTab} onChange={ui.activateTab} onClose={ui.closeTab} onRename={ui.renameTab} onMove={ui.moveTab}
        onItemContextMenu={(id, e) => openMenu(e, tabMenu(id))}
        extra={
          <>
            <IconButton icon={Plus} size="sm" variant="outline" label={t('Neuer Tab', 'New tab')} shortcut={newTab || undefined} onClick={() => void runAction('tab.new')} />
            <span className="ui-spacer" />
            <MenuButton label={t('Bereiche', 'Areas')} icon={LayoutGrid} variant="ghost" size="sm" placement="bottom-end" items={areaMenu} />
            {registry.panels.has('ai') && (
              <IconButton icon={PanelRight} size="sm" label={t('GOTHAM AI Seitenbereich', 'GOTHAM AI side panel')} shortcut={aiCombo || undefined} active={isAreaVisible('ai')} onClick={() => setAreaVisible('ai', !isAreaVisible('ai'))} />
            )}
            <span className="sh-tabs-ws">
              <MenuButton label={workspace.label} icon={Layers} variant="ghost" size="sm" placement="bottom-end" items={workspace.items} />
            </span>
          </>
        }
      />
    </div>
  );
}
