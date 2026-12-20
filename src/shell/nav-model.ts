/** Feste Reihenfolge und Beschriftung der Hauptnavigation (Anforderung 05.2). Angezeigt wird nur, was registriert ist. */
import { registry } from '@/core/registry';
import { getSetting } from '@/core/settings';
import type { ViewDef } from '@/core/types';

/** Das Dashboard; die Hülle registriert es selbst (Workspace.tsx). */
export const GLOBAL_VIEW = 'global';
/** Startansicht aus den Einstellungen; fehlt sie in diesem Build, das Dashboard. */
export const startView = (): string => (registry.views.has(getSetting('general.startView')) ? getSetting('general.startView') : GLOBAL_VIEW);

export interface NavEntry { id: string; label: string; short: string }

/** `label` im Wortlaut der Anforderung: Name im Tooltip unter dem Symbol und für Bildschirmleser (die Leiste zeigt nur Symbole). `short` hilft der Suche in der Befehlspalette. */
export const NAV: readonly NavEntry[] = [
  { id: 'global', label: 'GLOBAL MONITOR', short: 'GLOBAL' },
  { id: 'germany', label: 'DEUTSCHLAND', short: 'DE' },
  { id: 'map', label: 'WORLD MAP', short: 'MAP' },
  { id: 'cameras', label: 'LIVE CAMERAS', short: 'CAMS' },
  { id: 'tv', label: 'LIVE TV', short: 'TV' },
  { id: 'aviation', label: 'AIR TRAFFIC', short: 'AIR' },
  { id: 'maritime', label: 'MARITIME', short: 'SEA' },
  { id: 'news', label: 'NEWSROOM', short: 'NEWS' },
  { id: 'conflict', label: 'CONFLICT MONITOR', short: 'CONFLICT' },
  { id: 'search', label: 'GLOBAL SEARCH', short: 'SEARCH' },
  // Nicht in 05.2; Wunsch des Nutzers (U18): Adresssuche direkt nach GLOBAL SEARCH in der Leiste statt im Menü „Mehr“
  { id: 'address', label: 'ADDRESS', short: 'ADDR' },
  { id: 'objects', label: 'OBJECT EXPLORER', short: 'OBJECTS' },
  { id: 'graph', label: 'GRAPH', short: 'GRAPH' },
  { id: 'timeline', label: 'TIMELINE', short: 'TIME' },
  { id: 'cases', label: 'CASES', short: 'CASES' },
  { id: 'documents', label: 'DOCUMENTS', short: 'DOCS' },
  { id: 'ai', label: 'GOTHAM AI', short: 'AI' },
  { id: 'reports', label: 'REPORTS', short: 'REPORTS' },
  { id: 'sources', label: 'DATA SOURCES', short: 'SOURCES' },
  { id: 'settings', label: 'SETTINGS', short: 'SETTINGS' },
  // Nicht in 05.2, aber Teil von 30 (Operations Mode); steht deshalb nach den 19 festen Bereichen
  { id: 'ops', label: 'OPERATIONS', short: 'OPS' },
];

const position = (id: string) => { const i = NAV.findIndex((n) => n.id === id); return i < 0 ? NAV.length : i; };

export interface NavView { def: ViewDef; label: string; short: string }

/** Registrierte Ansichten, getrennt nach Hauptleiste und Menü „Mehr“. Unbekannte Kennungen folgen nach den 19 festen. */
export function navViews(): { main: NavView[]; more: NavView[] } {
  const all = [...registry.views.values()].map((def): NavView => {
    const fixed = NAV.find((n) => n.id === def.id);
    return { def, label: fixed?.label ?? def.en.toUpperCase(), short: fixed?.short ?? def.en.toUpperCase() };
  });
  const sorted = all.sort((a, b) => position(a.def.id) - position(b.def.id) || a.def.order - b.def.order);
  return { main: sorted.filter((v) => v.def.nav !== 'more'), more: sorted.filter((v) => v.def.nav === 'more') };
}

/** Aktionen, deren Standard eine Ansicht öffnet. Fehlt sie, bleibt das Kürzel ohne Wirkung. */
export const ACTION_VIEW: Record<string, string> = {
  'view.map': 'map', 'view.graph': 'graph', 'view.cameras': 'cameras', 'view.tv': 'tv', 'view.aviation': 'aviation', 'view.maritime': 'maritime',
  'search.open': 'search', 'search.global': 'search', 'case.new': 'cases', 'data.import': 'documents',
};
const VIEW_SHORTCUT: Record<string, string> = {
  map: 'view.map', graph: 'view.graph', cameras: 'view.cameras', tv: 'view.tv', aviation: 'view.aviation', maritime: 'view.maritime', search: 'search.global',
};
/** Aktion aus `shortcuts.ts`, deren Kürzel diese Ansicht öffnet (für Tooltips und Palette). */
export const actionOfView = (def: ViewDef): string | undefined => def.shortcut ?? VIEW_SHORTCUT[def.id];
