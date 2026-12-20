/** Tastenkürzel: Standardbelegung, eigene Belegung, Konflikterkennung, Ausführung. */
import { exportActiveView, redo, runCommand, toggleFullscreen, undo } from './actions';
import { registry } from './registry-store';
import { getSetting, setSetting, useSettings } from './settings';
import { openView, useMenu, useSelection, useUi, useWindows } from './store';
import type { Bi } from './types';

export interface ActionDef extends Bi { id: string; keys: string }

export const ACTIONS: ActionDef[] = [
  { id: 'palette.open', de: 'Befehlspalette', en: 'Command palette', keys: 'Ctrl+K' },
  { id: 'search.open', de: 'Suche', en: 'Search', keys: 'Ctrl+F' },
  { id: 'search.global', de: 'Globale Suche', en: 'Global search', keys: 'Ctrl+Shift+F' },
  { id: 'case.new', de: 'Neuer Fall', en: 'New case', keys: 'Ctrl+N' },
  { id: 'view.map', de: 'Weltkarte', en: 'World map', keys: 'Ctrl+M' },
  { id: 'view.graph', de: 'Graph', en: 'Graph', keys: 'Ctrl+G' },
  { id: 'tab.new', de: 'Neuer Tab', en: 'New tab', keys: 'Ctrl+T' },
  { id: 'ai.open', de: 'GOTHAM AI', en: 'GOTHAM AI', keys: 'Ctrl+Shift+A' },
  { id: 'view.cameras', de: 'Webcams', en: 'Webcams', keys: 'Ctrl+Shift+W' },
  { id: 'view.tv', de: 'Live-TV', en: 'Live TV', keys: 'Ctrl+Shift+L' },
  { id: 'view.aviation', de: 'Flugradar', en: 'Flight radar', keys: 'Ctrl+Shift+P' },
  { id: 'view.maritime', de: 'Schiffsradar', en: 'Ship radar', keys: 'Ctrl+Shift+S' },
  { id: 'data.import', de: 'Datenimport', en: 'Import data', keys: 'Ctrl+I' },
  { id: 'data.export', de: 'Export', en: 'Export', keys: 'Ctrl+E' },
  { id: 'edit.undo', de: 'Rückgängig', en: 'Undo', keys: 'Ctrl+Z' },
  { id: 'edit.redo', de: 'Wiederholen', en: 'Redo', keys: 'Ctrl+Shift+Z' },
  { id: 'window.fullscreen', de: 'Vollbild', en: 'Fullscreen', keys: 'F11' },
  { id: 'selection.close', de: 'Aktuelle Auswahl schließen', en: 'Close current selection', keys: 'Esc' },
];

/* ── Kombinationen ────────────────────────────────────────────────────── */
const MODIFIERS: readonly string[] = ['Ctrl', 'Alt', 'Shift'];
const ALIASES: Record<string, string> = {
  control: 'Ctrl', strg: 'Ctrl', ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', umschalt: 'Shift',
  escape: 'Esc', esc: 'Esc', ' ': 'Space', space: 'Space', arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right',
  delete: 'Del', entf: 'Del', '+': 'Plus', plus: 'Plus',
};
/** Vom System oder für Textbearbeitung belegt */
const RESERVED = new Set(['Alt+F4', 'Alt+Tab', 'Ctrl+Alt+Del', 'Ctrl+A', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Tab', 'Shift+Tab', 'Enter', 'Space']);
/** In Textfeldern gehören diese Kürzel dem Feld: Sonst nähme Ctrl+Z eine Datenbankänderung statt eines Tippfehlers zurück. */
const FIELD_EDITING = new Set(['Ctrl+Z', 'Ctrl+Shift+Z', 'Ctrl+Y', 'Ctrl+A', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X']);

const keyName = (key: string) => ALIASES[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1));

/** Einheitliche Schreibweise „Ctrl+Alt+Shift+Taste"; null bei ungültiger Eingabe. */
export function normalizeCombo(keys: string): string | null {
  const parts = keys.trim().replace(/\+\s*\+$/, '+Plus').split('+').map((p) => p.trim());
  if (parts.some((p) => !p)) return null;
  const names = parts.map(keyName);
  const main = names.filter((n) => !MODIFIERS.includes(n));
  if (main.length !== 1) return null;
  return [...MODIFIERS.filter((m) => names.includes(m)), main[0]].join('+');
}

/** Kombination eines Tastendrucks; null, solange nur Zusatztasten gedrückt sind. Auch für das Aufnehmen neuer Kürzel. */
export function comboFromEvent(e: KeyboardEvent): string | null {
  // AltGr meldet Windows als Ctrl+Alt: Das sind Zeichen wie @ oder €, keine Kürzel
  if (!e.key || e.metaKey || e.getModifierState?.('AltGraph')) return null;
  if (['Control', 'Shift', 'Alt', 'Meta', 'Dead', 'Process', 'Unidentified'].includes(e.key)) return null;
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code)?.[1];
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean);
  return [...mods, digit ?? keyName(e.key)].join('+');
}

/* ── Belegung ─────────────────────────────────────────────────────────── */
const resolve = (id: string, overrides: Record<string, string>) => overrides[id] ?? ACTIONS.find((a) => a.id === id)?.keys ?? '';

/** Wirksame Kombination einer Aktion; '' = nicht belegt */
export const comboOf = (actionId: string): string => resolve(actionId, getSetting('shortcuts.overrides'));
export const useCombo = (actionId: string): string => useSettings((s) => resolve(actionId, s.values['shortcuts.overrides']));
/** Aktion, die eine Kombination bereits belegt */
export const actionFor = (combo: string, exceptId?: string) => ACTIONS.find((a) => a.id !== exceptId && comboOf(a.id) === combo);

export type SetComboResult = { ok: true } | { ok: false; reason: 'invalid' | 'reserved' } | { ok: false; reason: 'conflict'; with: ActionDef };

/** Belegt eine Aktion neu. '' entfernt das Kürzel, null stellt den Standard her. Bei `replace` verliert die andere Aktion ihr Kürzel. */
export function setCombo(actionId: string, keys: string | null, opts: { replace?: boolean } = {}): SetComboResult {
  const action = ACTIONS.find((a) => a.id === actionId);
  if (!action) return { ok: false, reason: 'invalid' };
  const combo = keys === '' ? '' : normalizeCombo(keys ?? action.keys);
  if (combo == null) return { ok: false, reason: 'invalid' };
  if (RESERVED.has(combo)) return { ok: false, reason: 'reserved' };
  const next = { ...getSetting('shortcuts.overrides') };
  const other = combo ? actionFor(combo, actionId) : undefined;
  if (other) {
    if (!opts.replace) return { ok: false, reason: 'conflict', with: other };
    next[other.id] = '';
  }
  if (combo === action.keys) delete next[actionId];
  else next[actionId] = combo;
  setSetting('shortcuts.overrides', next);
  return { ok: true };
}
export const resetCombos = () => setSetting('shortcuts.overrides', {});

/* ── Ausführung ───────────────────────────────────────────────────────── */
type ActionHandler = () => boolean | void;
const handlers = new Map<string, ActionHandler[]>();

/** Übernimmt eine Aktion, solange ein Modul sichtbar ist. `false` reicht an den vorherigen Empfänger weiter. */
export function onAction(actionId: string, fn: ActionHandler): () => void {
  handlers.set(actionId, [...(handlers.get(actionId) ?? []), fn]);
  return () => { handlers.set(actionId, (handlers.get(actionId) ?? []).filter((f) => f !== fn)); };
}

/** Schließt das Oberste: Menü, Palette, Hilfe, Fenster, maximiertes Panel, Auswahl. */
function closeTop(): boolean {
  const ui = useUi.getState();
  if (useMenu.getState().menu) useMenu.setState({ menu: null });
  else if (ui.paletteOpen) ui.set({ paletteOpen: false });
  else if (ui.helpOpen) ui.set({ helpOpen: false });
  else if (useWindows.getState().closeTop()) return true;
  else if (ui.panels.maximized) ui.setPanels({ maximized: null });
  else if (useSelection.getState().items.length) useSelection.getState().select(null);
  else return false;
  return true;
}

/**
 * Gibt es die Ansicht in diesem Build? Ohne jede registrierte Ansicht (Tests, Start vor den Modulen) gilt jede als vorhanden.
 * Fehlt sie, tut das Kürzel nichts, gilt aber als erledigt: Sonst führte der Browser seine eigene Belegung aus (Ctrl+Shift+P).
 */
const known = (view: string) => !registry.views.size || registry.views.has(view);
const show = (view: string): ActionHandler => () => { if (known(view)) openView(view); };
const aiAvailable = () => !registry.views.size || registry.panels.has('ai') || registry.views.has('ai');

const FALLBACK: Record<string, ActionHandler> = {
  'palette.open': () => { const ui = useUi.getState(); ui.set({ paletteOpen: !ui.paletteOpen }); },
  'search.open': show('search'),
  'search.global': show('search'),
  'case.new': show('cases'),
  'view.map': show('map'),
  'view.graph': show('graph'),
  'tab.new': () => useUi.getState().addTab(),
  'ai.open': () => { if (!aiAvailable()) return; const ui = useUi.getState(); ui.set({ aiOpen: !ui.aiOpen }); },
  'view.cameras': show('cameras'),
  'view.tv': show('tv'),
  'view.aviation': show('aviation'),
  'view.maritime': show('maritime'),
  'data.import': show('documents'),
  'data.export': () => exportActiveView(),
  'edit.undo': () => void undo(),
  'edit.redo': () => void redo(),
  'window.fullscreen': () => void toggleFullscreen(),
  'selection.close': closeTop,
};

/** Reihenfolge: zuletzt angemeldeter Empfänger, Befehl mit diesem `shortcut`, Standard. false = nichts zu tun */
export function runAction(actionId: string): boolean {
  for (const fn of [...(handlers.get(actionId) ?? [])].reverse()) if (fn() !== false) return true;
  const command = [...registry.commands.values()].find((c) => c.shortcut === actionId);
  if (command) return runCommand(command.id);
  const fallback = FALLBACK[actionId];
  return !!fallback && fallback() !== false;
}

const NO_TEXT = ['button', 'checkbox', 'radio', 'range', 'color', 'submit', 'reset', 'file', 'image'];
function isField(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t instanceof HTMLInputElement) return !NO_TEXT.includes(t.type);
  return t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.closest('[contenteditable=""],[contenteditable="true"]') != null;
}

function onKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.repeat || e.isComposing) return;
  const combo = comboFromEvent(e);
  if (!combo) return;
  if (isField(e.composedPath()[0] ?? e.target) && (!e.ctrlKey || FIELD_EDITING.has(combo))) return;
  const action = actionFor(combo);
  if (!action) return;
  try {
    if (runAction(action.id)) e.preventDefault();
  } catch (err) {
    console.error(`Kürzel ${action.id}`, err);
  }
}

/** Aktiviert die Kürzel in diesem Fenster. Rückgabe deaktiviert sie. */
export function bindShortcuts(): () => void {
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
