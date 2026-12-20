import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./rpc', async (original) => ({ ...(await original<typeof import('./rpc')>()), rpc }));

import { savePdf, safeFileName, toCsv } from './export';
import { clearRegistry, register, registry } from './registry-store';
import { restoreSession, saveSession } from './session';
import { useSettings } from './settings';
import { ACTIONS, bindShortcuts, comboOf, normalizeCombo, onAction, resetCombos, setCombo } from './shortcuts';
import { activeView, useToasts, useUi, useWindows } from './store';
import { rpcMock } from './testing';

const press = (key: string, p: KeyboardEventInit = {}, target: EventTarget = document.body) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true, ...p });
  target.dispatchEvent(e);
  return e;
};
let unbind = () => {};
beforeEach(() => {
  rpc.mockReset();
  rpc.mockImplementation(rpcMock());
  clearRegistry();
  resetCombos();
  useUi.setState({ tabs: [{ id: 'main', view: 'global' }], activeTab: 'main', paletteOpen: false, aiOpen: false });
  unbind = bindShortcuts();
});
afterEach(() => { unbind(); document.body.innerHTML = ''; });

describe('Kürzel', () => {
  it('belegt alle 18 Aktionen eindeutig', () => {
    expect(ACTIONS).toHaveLength(18);
    expect(new Set(ACTIONS.map((a) => a.keys)).size).toBe(18);
    expect(ACTIONS.every((a) => normalizeCombo(a.keys) === a.keys)).toBe(true);
  });
  it('führt Aktionen aus und unterdrückt die Browserfunktion', () => {
    expect(press('k', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(useUi.getState().paletteOpen).toBe(true);
    press('P', { ctrlKey: true, shiftKey: true });
    expect(activeView(useUi.getState())).toBe('aviation');
  });
  it('löst in Textfeldern nur Ctrl-Kombinationen aus und lässt Ctrl+Z dem Feld', () => {
    const input = document.body.appendChild(document.createElement('input'));
    const undo = vi.fn();
    const off = onAction('edit.undo', undo);
    press('z', { ctrlKey: true }, input);
    expect(undo).not.toHaveBeenCalled();
    press('z', { ctrlKey: true });
    expect(undo).toHaveBeenCalledTimes(1);
    off();
    setCombo('view.map', 'M');
    press('m', {}, input);
    expect(activeView(useUi.getState())).toBe('global');
    press('m');
    expect(activeView(useUi.getState())).toBe('map');
    press('k', { ctrlKey: true }, input);
    expect(useUi.getState().paletteOpen).toBe(true);
  });
  it('erkennt Konflikte, reservierte und ungültige Kombinationen', () => {
    expect(setCombo('view.map', 'strg + k')).toMatchObject({ ok: false, reason: 'conflict', with: { id: 'palette.open' } });
    expect(comboOf('view.map')).toBe('Ctrl+M');
    expect(setCombo('view.map', 'Ctrl+C')).toMatchObject({ reason: 'reserved' });
    expect(setCombo('view.map', 'Ctrl+Shift')).toMatchObject({ reason: 'invalid' });
    expect(setCombo('view.map', 'Ctrl+K', { replace: true })).toEqual({ ok: true });
    expect([comboOf('view.map'), comboOf('palette.open')]).toEqual(['Ctrl+K', '']);
    expect(setCombo('view.map', null)).toEqual({ ok: true });
    expect(comboOf('view.map')).toBe('Ctrl+M');
  });
  it('Esc schließt zuerst das oberste Element', () => {
    useWindows.getState().open('geoitem', {}, { id: 'w' });
    useUi.setState({ paletteOpen: true });
    press('Escape');
    expect([useUi.getState().paletteOpen, useWindows.getState().list.length]).toEqual([false, 1]);
    press('Escape');
    expect(useWindows.getState().list).toHaveLength(0);
    expect(press('Escape').defaultPrevented).toBe(false);
  });
});

describe('Standardaktionen und registrierte Ansichten (Wunsch U1)', () => {
  const view = (id: string) => ({ id, de: id, en: id, icon: (() => null) as never, order: 1, group: 'monitor' as const, layout: 'full' as const });
  it('öffnet keine Ansicht, die in diesem Build fehlt, und lässt das Kürzel trotzdem nicht an den Browser durch', () => {
    register('views', [view('global'), view('map')], 'test');
    const e = press('P', { ctrlKey: true, shiftKey: true });
    expect([activeView(useUi.getState()), e.defaultPrevented]).toEqual(['global', true]);
    for (const [key, shift] of [['f', false], ['n', false], ['i', false], ['G', false], ['W', true], ['L', true], ['S', true]] as const) {
      press(key, { ctrlKey: true, shiftKey: shift });
    }
    expect(useUi.getState().tabs.map((t) => t.view)).toEqual(['global']);
    press('m', { ctrlKey: true });
    expect(activeView(useUi.getState())).toBe('map');
  });
  it('öffnet den KI-Bereich nur, wenn es ihn gibt', () => {
    register('views', [view('global')], 'test');
    press('A', { ctrlKey: true, shiftKey: true });
    expect(useUi.getState().aiOpen).toBe(false);
    register('panels', [{ id: 'ai', de: 'KI', en: 'AI', icon: (() => null) as never, Component: () => null }], 'test');
    press('A', { ctrlKey: true, shiftKey: true });
    expect(useUi.getState().aiOpen).toBe(true);
  });
  it('lässt einem Empfänger der Hülle weiter den Vortritt', () => {
    register('views', [view('global'), view('aviation')], 'test');
    const off = onAction('view.aviation', () => undefined);
    press('P', { ctrlKey: true, shiftKey: true });
    expect(activeView(useUi.getState())).toBe('global');
    off();
    press('P', { ctrlKey: true, shiftKey: true });
    expect(activeView(useUi.getState())).toBe('aviation');
  });
});

describe('Registrierung', () => {
  it('überspringt fehlerhafte Einträge und behält die übrigen', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const cmd = (id: string) => ({ id, de: id, en: id, run: () => {} });
    register('commands', [cmd('a'), cmd('a'), {} as never, cmd('b')], 'test');
    register('commands', null as never, 'ohne Liste');
    expect([...registry.commands.keys()]).toEqual(['a', 'b']);
    expect(registry.problems).toHaveLength(3);
  });
});

describe('Sitzung', () => {
  it('stellt Tabs wieder her, verwirft Beschädigtes und speichert nur Änderungen', async () => {
    const layout_json = { tabs: [{ id: '1', view: 'map' }, { view: 5 }], activeTab: '1', panels: { hidden: ['ai', 3], sizes: { a: 0.4, b: 9 } }, windows: [{ id: 'x' }] };
    rpc.mockImplementation(rpcMock({ 'repo.get': () => ({ id: 'default', layout_json }) }));
    expect(await restoreSession()).toBe(true);
    expect(activeView(useUi.getState())).toBe('map');
    expect(useUi.getState().panels).toMatchObject({ hidden: ['ai'], sizes: { a: 0.4 } });
    const saves = () => rpc.mock.calls.filter(([c]) => c === 'repo.upsert').length;
    await saveSession();
    expect(saves()).toBe(0);
    useUi.getState().addTab('graph');
    await saveSession();
    expect(saves()).toBe(1);
  });
  it('überschreibt nichts, wenn der gespeicherte Stand nicht lesbar war', async () => {
    rpc.mockImplementation(rpcMock({ 'repo.get': () => { throw new Error('Kern weg'); } }));
    await expect(restoreSession()).rejects.toThrow();
    useUi.getState().addTab('graph');
    await saveSession();
    expect(rpc.mock.calls.some(([c]) => c === 'repo.upsert')).toBe(false);
  });
});

describe('Export', () => {
  it('schreibt CSV mit Maskierung und ohne ausführbare Formeln', () => {
    expect(toCsv([{ a: 'x;y', b: '=1+1' }, { a: 'sagt "ja"', b: -5 }])).toBe('a;b\r\n"x;y";\'=1+1\r\n"sagt ""ja""";-5');
  });
  it('macht Dateinamen gültig', () => {
    expect(safeFileName('a/b:c?.csv')).toBe('a_b_c_.csv');
    expect(safeFileName('con.txt')).toBe('_con.txt');
  });
  it('meldet im Browser, dass PDF die Desktop-App braucht', async () => {
    useToasts.setState({ list: [] });
    expect(await savePdf('<p>x</p>', 'Bericht')).toBeNull();
    expect(useToasts.getState().list[0].text).toContain('Desktop-App');
  });
  it('Budget der Luftfahrt beträgt 500', () => {
    expect(useSettings.getState().values['aviation.dailyBudget']).toBe(500);
  });
});
