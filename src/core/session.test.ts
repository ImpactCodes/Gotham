/** Sitzung: Panel-Reihenfolge als Teil des Workspace und kein fremder Name beim ersten Speichern (Wünsche U1). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row } from './contracts';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./rpc', async (original) => ({ ...(await original<typeof import('./rpc')>()), rpc }));

import { clearRegistry } from './registry-store';
import { restoreSession, saveSession, switchWorkspace } from './session';
import { DEFAULTS, setSetting, useSettings } from './settings';
import { useUi } from './store';
import { rpcMock } from './testing';

const rows = new Map<string, Row>();
const upserts = () => rpc.mock.calls.filter(([c]) => c === 'repo.upsert').map(([, a]) => a.row as Row);

beforeEach(() => {
  rows.clear();
  rpc.mockReset();
  rpc.mockImplementation(rpcMock({
    'repo.get': ({ id }) => rows.get(id) ?? null,
    'repo.upsert': ({ row }) => { const next = { ...rows.get(row.id), ...row }; rows.set(row.id, next); return next; },
  }));
  clearRegistry();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useUi.setState({ tabs: [{ id: 'main', view: 'global' }], activeTab: 'main', panels: { hidden: [], maximized: null, sizes: {} } });
});

describe('Panel-Reihenfolge in der Sitzung', () => {
  it('speichert Reihenfolge und Kartenseite mit dem Workspace und stellt sie wieder her', async () => {
    rows.set('default', { id: 'default', name: 'Standard', layout_json: { tabs: [{ id: 'main', view: 'global' }] } });
    await restoreSession();
    useUi.getState().setPanels({ order: ['webcams', 'live-tv', 'news-feed'], side: 'left' });
    await saveSession();
    expect(upserts().at(-1)?.layout_json.panels).toMatchObject({ order: ['webcams', 'live-tv', 'news-feed'], side: 'left' });
    useUi.setState({ panels: { hidden: [], maximized: null, sizes: {} } });
    await restoreSession();
    expect(useUi.getState().panels).toMatchObject({ order: ['webcams', 'live-tv', 'news-feed'], side: 'left' });
  });
  it('lässt beides weg, solange nichts gespeichert ist, und verwirft Unbrauchbares', async () => {
    rows.set('default', { id: 'default', name: 'Standard', layout_json: { tabs: [{ id: 'main', view: 'global' }], panels: { hidden: [] } } });
    await restoreSession();
    expect(useUi.getState().panels.order).toBeUndefined();
    expect(useUi.getState().panels.side).toBeUndefined();
    rows.set('default', { id: 'default', name: 'Standard', layout_json: { tabs: [{ id: 'main', view: 'global' }], panels: { order: ['a', 3, 'a', '', 'b'], side: 'oben' } } });
    await restoreSession();
    expect(useUi.getState().panels).toMatchObject({ order: ['a', 'b'] });
    expect(useUi.getState().panels.side).toBeUndefined();
  });
  it('beginnt beim Wechsel des Workspace ohne die Reihenfolge des vorigen', async () => {
    rows.set('default', { id: 'default', name: 'Standard', layout_json: { tabs: [{ id: 'main', view: 'global' }], panels: { order: ['webcams'], side: 'left' } } });
    rows.set('b', { id: 'b', name: 'Lage Nord', layout_json: { tabs: [{ id: 'main', view: 'map' }] } });
    await restoreSession();
    await switchWorkspace('b');
    expect(useUi.getState().panels.order).toBeUndefined();
    setSetting('workspace.active', 'default');
  });
});

describe('Name des Workspace', () => {
  it('überschreibt beim ersten Speichern keinen Namen, den die Zeile inzwischen hat', async () => {
    await restoreSession(); // Zeile fehlt noch
    rows.set('default', { id: 'default', name: 'Lagebild Nord' }); // die Hülle legt sie an oder benennt sie um
    useUi.getState().addTab('graph');
    await saveSession();
    expect(upserts().at(-1)).not.toHaveProperty('name');
    expect(rows.get('default')?.name).toBe('Lagebild Nord');
  });
  it('legt eine fehlende Zeile mit dem Namen an, den auch die Hülle vergibt', async () => {
    await restoreSession();
    useUi.getState().addTab('graph');
    await saveSession();
    expect(rows.get('default')?.name).toBe('Standard');
    setSetting('workspace.active', 'einsatz-2');
    await restoreSession();
    useUi.getState().addTab('map');
    await saveSession();
    expect(rows.get('einsatz-2')?.name).toBe('einsatz-2');
    setSetting('workspace.active', 'default');
  });
});

describe('Neuladen kurz nach einer Änderung (Befund T1, FIX4)', () => {
  const pause = () => new Promise((r) => setTimeout(r, 30));
  /** Neue Seite: frische Modulinstanzen (Sitzung, Einstellungen, Stores); `sessionStorage` bleibt wie beim Neuladen */
  const reload = async () => {
    vi.resetModules();
    const [session, store] = await Promise.all([import('./session'), import('./store')]);
    return { ...session, useUi: store.useUi };
  };
  let lose: boolean;
  beforeEach(() => {
    lose = false;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    rpc.mockImplementation(rpcMock({
      'repo.get': ({ id }) => structuredClone(rows.get(id) ?? null),
      'repo.upsert': ({ row }) => {
        if (lose) throw new Error('beim Entladen abgebrochen');
        const next = { ...rows.get(row.id), ...structuredClone(row) };
        rows.set(row.id, next);
        return next;
      },
    }));
    rows.set('default', { id: 'default', name: 'Standard', layout_json: { v: 1, tabs: [{ id: 'main', view: 'global' }], panels: { hidden: [], sizes: {} } } });
  });
  afterEach(() => { sessionStorage.clear(); history.replaceState(null, '', '/'); });

  /** Seite mit Autosave, ändert den Splitter und wird sofort neu geladen */
  async function changeAndUnload(size: number) {
    const page = await reload();
    await page.restoreSession();
    const stop = page.startAutosave();
    page.useUi.getState().setPanels({ sizes: { 'map|side': size } });
    window.dispatchEvent(new Event('pagehide'));
    await pause();
    stop();
    return page;
  }

  it('trägt einen beim Entladen verlorenen Stand beim nächsten Start genau einmal nach', async () => {
    lose = true; // wie der IPC-Aufruf im Desktop-Fenster, der beim Entladen nicht mehr ankommt
    await changeAndUnload(0.42);
    expect(rows.get('default')?.layout_json.panels.sizes).toEqual({});
    lose = false;
    rpc.mockClear();
    const next = await reload();
    expect(await next.restoreSession()).toBe(true);
    expect(next.useUi.getState().panels.sizes).toEqual({ 'map|side': 0.42 });
    expect(rows.get('default')?.layout_json.panels.sizes).toEqual({ 'map|side': 0.42 });
    expect(rows.get('default')?.name).toBe('Standard');
    expect(upserts()).toHaveLength(1);
    // danach gilt der Stand als gespeichert: keine weitere Speicherung ohne Änderung
    await next.saveSession();
    expect(upserts()).toHaveLength(1);
  });

  it('sendet beim Entladen mit keepalive und schreibt nichts doppelt, wenn das ankam', async () => {
    await changeAndUnload(0.37);
    const sent = rpc.mock.calls.filter(([c]) => c === 'repo.upsert');
    expect(sent.map(([, , o]) => o)).toEqual([{ keepalive: true }]);
    expect(rows.get('default')?.layout_json.panels.sizes).toEqual({ 'map|side': 0.37 });
    rpc.mockClear();
    const next = await reload();
    await next.restoreSession();
    expect(upserts()).toEqual([]);
    expect(next.useUi.getState().panels.sizes).toEqual({ 'map|side': 0.37 });
  });

  it('ein gemerkter Stand eines anderen Workspace gilt nicht', async () => {
    lose = true;
    await changeAndUnload(0.61);
    lose = false;
    rpc.mockClear();
    const next = await reload();
    const { setSetting: set } = await import('./settings');
    set('workspace.active', 'b');
    rows.set('b', { id: 'b', name: 'B', layout_json: { tabs: [{ id: 'main', view: 'map' }] } });
    await next.restoreSession();
    expect(upserts()).toEqual([]);
    expect(rows.get('default')?.layout_json.panels.sizes).toEqual({});
  });

  it('scheitert das Nachtragen, gilt der Stand trotzdem und die nächste Speicherung holt es nach', async () => {
    lose = true;
    await changeAndUnload(0.55);
    rpc.mockClear();
    const next = await reload();
    await next.restoreSession(); // Kern lehnt weiter ab
    expect(next.useUi.getState().panels.sizes).toEqual({ 'map|side': 0.55 });
    lose = false;
    await next.saveSession();
    expect(rows.get('default')?.layout_json.panels.sizes).toEqual({ 'map|side': 0.55 });
  });
});
