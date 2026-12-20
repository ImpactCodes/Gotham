/** Speichern vor dem Schließen des Desktop-Fensters (FIX5): Die Hülle wartet auf `close_window`, die Seite speichert vorher. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc, shellCall } = vi.hoisted(() => ({ rpc: vi.fn(), shellCall: vi.fn() }));
vi.mock('./rpc', async (original) => ({ ...(await original<typeof import('./rpc')>()), rpc, shellCall, IN_TAURI: true }));

import { BEFORE_CLOSE, beforeClose, onBeforeClose, saveBeforeClose } from './close-guard';
import { clearRegistry } from './registry-store';
import { restoreSession, startAutosave } from './session';
import { DEFAULTS, setSetting, useSettings } from './settings';
import { useUi } from './store';
import { rpcMock } from './testing';

/** Reihenfolge der Aufrufe an Kern und Hülle */
const log: string[] = [];

beforeEach(() => {
  log.length = 0;
  rpc.mockReset();
  shellCall.mockReset();
  const core = rpcMock({ 'repo.get': () => null, 'repo.upsert': ({ row }) => row });
  rpc.mockImplementation(async (cmd: string, args: any) => {
    log.push(cmd === 'settings.set' ? `settings.set ${args.key}` : cmd === 'repo.upsert' ? `repo.upsert ${args.table}` : cmd);
    return core(cmd as never, args);
  });
  shellCall.mockImplementation(async (cmd: string) => { log.push(`shell ${cmd}`); return null; });
  clearRegistry();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useUi.setState({ tabs: [{ id: 'main', view: 'global' }], activeTab: 'main', panels: { hidden: [], maximized: null, sizes: {} } });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('saveBeforeClose', () => {
  it('führt alle Aufgaben aus; eine fehlerhafte hält die anderen nicht auf', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ran: string[] = [];
    const offs = [
      beforeClose(async () => { ran.push('a'); }),
      beforeClose(() => { throw new Error('kaputt'); }),
      beforeClose(async () => { ran.push('b'); }),
    ];
    expect(await saveBeforeClose()).toBe(true);
    expect(ran).toEqual(['a', 'b']);
    offs.forEach((off) => off());
  });
  it('wartet höchstens das Budget, dann geht es trotzdem weiter', async () => {
    const off = beforeClose(() => new Promise(() => {}));
    const t0 = Date.now();
    expect(await saveBeforeClose(60)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1000);
    off();
  });
});

describe('Ereignis der Hülle vor dem Schließen', () => {
  it('schreibt eine gerade geänderte Einstellung, bevor es der Hülle das Schließen erlaubt', async () => {
    setSetting('news.tickerEnabledWorld', !DEFAULTS['news.tickerEnabledWorld']); // würde erst nach 400 ms geschrieben
    expect(log).toEqual([]);
    window.dispatchEvent(new CustomEvent(BEFORE_CLOSE));
    await vi.waitFor(() => expect(log).toContain('shell close_window'));
    expect(log).toEqual(['settings.set news.tickerEnabledWorld', 'shell close_window']);
    expect(shellCall).toHaveBeenCalledTimes(1);
  });

  it('speichert im Hauptfenster auch die Sitzung; mehrfache Anfragen teilen sich einen Lauf', async () => {
    await restoreSession();
    const stop = startAutosave();
    log.length = 0;
    useUi.getState().setPanels({ sizes: { 'global/map': 0.42 } }); // würde erst nach 800 ms gespeichert
    window.dispatchEvent(new CustomEvent(BEFORE_CLOSE));
    window.dispatchEvent(new CustomEvent(BEFORE_CLOSE));
    await vi.waitFor(() => expect(log).toContain('shell close_window'));
    expect(log.filter((l) => l === 'repo.upsert workspaces')).toHaveLength(1);
    expect(log.indexOf('repo.upsert workspaces')).toBeLessThan(log.indexOf('shell close_window'));
    expect(shellCall).toHaveBeenCalledTimes(1);
    stop();
  });

  it('erlaubt das Schließen auch, wenn das Speichern hängt (nach dem Budget)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers();
    const off = beforeClose(() => new Promise(() => {}));
    const done = onBeforeClose();
    await vi.advanceTimersByTimeAsync(1199);
    expect(shellCall).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    await done;
    expect(shellCall).toHaveBeenCalledWith('close_window');
    off();
  });
});
