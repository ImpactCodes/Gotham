/** Einträge der Befehlspalette: Ansichten, Layouts, Bereiche, alle `CommandDef` der Module, Aktionen und Darstellung. */
import { ArrowLeftRight, Eye, ExternalLink, FolderPlus, Keyboard, Languages, Layers, ListChecks, Palette, RotateCcw, SquareSplitVertical, X } from 'lucide-react';
import { runCommand } from '@/core/actions';
import { bi, tr } from '@/core/i18n';
import { registry } from '@/core/registry';
import { getSetting, setSetting } from '@/core/settings';
import { ACTIONS, comboOf, runAction } from '@/core/shortcuts';
import { activeView, openView, useUi } from '@/core/store';
import { DENSITIES, THEMES, type IconType } from '@/ui';
import { useShellUi } from './Dialogs';
import { detachArea, dockArea, flipSide, isAreaVisible, isDashboardPanel, MAP_AREA, panelTarget, resetLayout, setAreaVisible, showAllAreas, TICKERS, useDetached } from './layout';
import { ACTION_VIEW, actionOfView, navViews } from './nav-model';
import { askNewWorkspace } from './TabsBar';
import { openWorkspace, useWorkspaces } from './workspaces';

export interface PaletteItem {
  id: string;
  label: string;
  /** Zweite Sprache und Schlagwörter, nur für die Suche */
  search: string;
  group: string;
  icon?: IconType;
  shortcut?: string;
  /** Zusatz rechts: Zustand oder Ziel */
  hint?: string;
  /** `alt`: mit Strg+Eingabe ausgelöst (Ansichten: in neuem Tab) */
  run(alt: boolean): void;
}

const both = (de: string, en: string, extra = '') => `${de} ${en} ${extra}`;
const onOff = (on: boolean) => (on ? tr('an', 'on') : tr('aus', 'off'));

export function buildPaletteItems(): PaletteItem[] {
  const items: PaletteItem[] = [];
  const current = activeView(useUi.getState());

  /* Ansichten */
  const views = tr('Ansichten', 'Views');
  const { main, more } = navViews();
  for (const v of [...main, ...more]) {
    const action = actionOfView(v.def);
    items.push({
      id: `view:${v.def.id}`, group: views, icon: v.def.icon, label: bi(v.def), search: both(v.def.de, v.def.en, `${v.label} ${v.short} ${v.def.id}`),
      shortcut: (action && comboOf(action)) || undefined, hint: v.def.id === current ? tr('aktiv', 'active') : undefined,
      run: (alt) => openView(v.def.id, { newTab: alt }),
    });
  }

  /* Layouts */
  const layouts = tr('Layouts', 'Layouts');
  const activeWs = getSetting('workspace.active');
  for (const w of useWorkspaces.getState().list) {
    items.push({
      id: `ws:${w.id}`, group: layouts, icon: Layers, label: tr(`Workspace: ${w.name}`, `Workspace: ${w.name}`), search: both('Layout Arbeitsbereich', 'layout workspace', w.name),
      hint: w.id === activeWs ? tr('aktiv', 'active') : undefined, run: () => void openWorkspace(w.id),
    });
  }
  items.push(
    { id: 'ws.new', group: layouts, icon: FolderPlus, label: tr('Neuer Workspace …', 'New workspace …'), search: both('Layout anlegen', 'create layout'), run: () => void askNewWorkspace(false) },
    { id: 'ws.save', group: layouts, icon: FolderPlus, label: tr('Layout als Workspace speichern …', 'Save layout as workspace …'), search: both('duplizieren kopieren', 'duplicate copy'), run: () => void askNewWorkspace(true) },
    { id: 'layout.reset', group: layouts, icon: RotateCcw, label: tr('Layout zurücksetzen', 'Reset layout'), search: both('Standard Anordnung', 'default arrangement'), run: resetLayout },
    { id: 'layout.flip', group: layouts, icon: ArrowLeftRight, label: tr('Karte und Spalte tauschen', 'Swap map and column'), search: both('Seite links rechts', 'side left right'), run: flipSide },
    { id: 'layout.all', group: layouts, icon: Eye, label: tr('Alle Bereiche einblenden', 'Show all areas'), search: both('anzeigen Panels', 'show panels'), run: showAllAreas },
  );

  /* Bereiche */
  const areas = tr('Bereiche', 'Areas');
  const away = useDetached.getState().targets;
  const area = (id: string, de: string, en: string, icon?: IconType) => {
    const target = panelTarget(id);
    const name = tr(de, en);
    if (away.includes(target)) {
      items.push({ id: `dock:${id}`, group: areas, icon: ExternalLink, label: tr(`${name} andocken`, `Dock ${name}`), search: both(de, en, 'Fenster window'), run: () => dockArea(target) });
      return;
    }
    const on = isAreaVisible(id);
    items.push(
      { id: `area:${id}`, group: areas, icon, label: on ? tr(`${name} ausblenden`, `Hide ${name}`) : tr(`${name} einblenden`, `Show ${name}`), search: both(de, en, 'Panel Bereich area'), hint: onOff(on), run: () => setAreaVisible(id, !on) },
      { id: `detach:${id}`, group: areas, icon: ExternalLink, label: tr(`${name} in eigenes Fenster lösen`, `Detach ${name} to window`), search: both(de, en, 'abdocken Fenster Monitor detach window monitor'), run: () => void detachArea(target, name) },
    );
  };
  if (registry.views.get('map')?.Main) area(MAP_AREA, 'Karte', 'Map', registry.views.get('map')!.icon);
  for (const p of registry.panels.values()) if (isDashboardPanel(p.id) || TICKERS.some((x) => x.id === p.id) || p.id === 'ai') area(p.id, p.de, p.en, p.icon);
  const max = useUi.getState().panels.maximized;
  if (max) items.push({ id: 'area.restore', group: areas, icon: SquareSplitVertical, label: tr('Maximierten Bereich verkleinern', 'Restore maximised area'), search: both('maximieren', 'maximise'), run: () => useUi.getState().setPanels({ maximized: null }) });

  /* Befehle der Module */
  const fallbackGroup = tr('Befehle', 'Commands');
  for (const c of registry.commands.values()) {
    items.push({
      id: `cmd:${c.id}`, group: c.group ? bi(c.group) : fallbackGroup, icon: c.icon, label: bi(c), search: both(c.de, c.en, `${c.keywords ?? ''} ${c.id}`),
      shortcut: (c.shortcut && comboOf(c.shortcut)) || undefined, run: () => void runCommand(c.id),
    });
  }

  /* Aktionen mit Kürzel, soweit sie nicht schon als Ansicht oder Befehl in der Liste stehen */
  const actions = tr('Aktionen', 'Actions');
  const claimed = new Set([...registry.commands.values()].map((c) => c.shortcut));
  for (const a of ACTIONS) {
    if (a.id === 'palette.open' || a.id.startsWith('view.') || claimed.has(a.id)) continue;
    const view = ACTION_VIEW[a.id];
    if (view && !registry.views.has(view)) continue; // Zielmodul fehlt in diesem Build
    if (a.id === 'ai.open' && !registry.panels.has('ai')) continue;
    items.push({ id: `act:${a.id}`, group: actions, label: bi(a), search: both(a.de, a.en), shortcut: comboOf(a.id) || undefined, run: () => void runAction(a.id) });
  }
  const tabs = useUi.getState().tabs;
  if (tabs.length > 1) items.push({ id: 'tab.close', group: actions, icon: X, label: tr('Aktuellen Tab schließen', 'Close current tab'), search: both('Tab', 'tab'), run: () => useUi.getState().closeTab(useUi.getState().activeTab) });
  items.push(
    { id: 'help.keys', group: actions, icon: Keyboard, label: tr('Tastenkürzel anzeigen', 'Show keyboard shortcuts'), search: both('Hilfe Tastatur', 'help keyboard'), run: () => useUi.getState().set({ helpOpen: true }) },
    { id: 'boot.log', group: actions, icon: ListChecks, label: tr('Startprotokoll anzeigen', 'Show startup log'), search: both('Start Initialisierung Kern', 'boot initialisation core'), run: () => useShellUi.setState({ bootLog: true }) },
  );

  /* Darstellung */
  const look = tr('Darstellung', 'Appearance');
  const theme = getSetting('appearance.theme');
  const density = getSetting('appearance.density');
  const DENSITY = { compact: ['kompakt', 'compact'], normal: ['normal', 'normal'], comfortable: ['komfortabel', 'comfortable'] } as const;
  for (const id of THEMES) {
    items.push({ id: `theme:${id}`, group: look, icon: Palette, label: tr(`Farbschema: ${id}`, `Theme: ${id}`), search: both('Theme Farben dunkel', 'theme colours dark', id), hint: id === theme ? tr('aktiv', 'active') : undefined, run: () => setSetting('appearance.theme', id) });
  }
  for (const id of DENSITIES) {
    items.push({ id: `density:${id}`, group: look, icon: Palette, label: tr(`Dichte: ${DENSITY[id][0]}`, `Density: ${DENSITY[id][1]}`), search: both('Zeilenhöhe Abstand', 'row height spacing', id), hint: id === density ? tr('aktiv', 'active') : undefined, run: () => setSetting('appearance.density', id) });
  }
  const lang = getSetting('general.language');
  items.push({ id: 'lang', group: look, icon: Languages, label: lang === 'de' ? 'Switch language to English' : 'Sprache auf Deutsch umstellen', search: 'Sprache language Deutsch English', run: () => setSetting('general.language', lang === 'de' ? 'en' : 'de') });

  return items;
}

/* ── Suche ────────────────────────────────────────────────────────────── */
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss');

/** Alle Wörter der Eingabe müssen vorkommen. Treffer am Anfang der Bezeichnung stehen vorn, sonst bleibt die Reihenfolge. */
export function filterItems(items: PaletteItem[], query: string): PaletteItem[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  const scored: { item: PaletteItem; score: number; at: number }[] = [];
  items.forEach((item, at) => {
    const label = norm(item.label);
    const rest = norm(`${item.search} ${item.group}`);
    let score = 0;
    for (const w of words) {
      const i = label.indexOf(w);
      if (i === 0) score += 100;
      else if (i > 0 && /[\s:–(„-]/.test(label[i - 1])) score += 60;
      else if (i > 0) score += 30;
      else if (rest.includes(w)) score += 10;
      else return;
    }
    scored.push({ item, score, at });
  });
  return scored.sort((a, b) => b.score - a.score || a.at - b.at).map((s) => s.item);
}
