/** Hooks für U6 und U9: Fallakte und Quellenliste folgen Änderungen, ohne sich selbst endlos neu zu laden. */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import { addToCase } from '@/core/actions';
import type { Row } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { useSources } from '@/core/source';
import { useSelection, useToasts } from '@/core/store';
import { resetCore, rpcMock, sourceDef } from '@/core/testing';
import { setEnabled, useSourceList } from '@/modules/datasources/logic';
import { fakeDb, type FakeDb } from '@/modules/objects/logic/test-db';
import { openCase, useCaseFile, useOpenCases, type CaseFileState } from './index';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderHook<T>(hook: () => T) {
  const result = { current: undefined as T, renders: 0 };
  const Probe = () => { result.current = hook(); result.renders++; return null; };
  const root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(Probe)));
  return { result, unmount: () => act(() => root.unmount()) };
}
const settle = (ms = 120) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

let db: FakeDb;
let unmount = () => {};
const calls = (cmd: string, table?: string) => rpc.mock.calls.filter(([c, a]) => c === cmd && (!table || a.table === table)).length;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  resetCore([sourceDef('usgs', { name: 'USGS', category: 'nature' }), sourceDef('geoapify', { name: 'Geoapify', access: 'key', secrets: ['geoapify'] })]);
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useOpenCases.setState({ open: [], activeId: null });
  useSelection.setState({ items: [], activeCaseId: null });
  useToasts.setState({ list: [] });
  db = fakeDb({ cases: [{ id: 'k1', case_no: 'GTH-2026-0001', title: 'Hafen', status: 'open', priority: 'normal', tags_json: [], created_at: 1, updated_at: 1 }] });
  rpc.mockImplementation(rpcMock({ ...db.handlers, 'secrets.status': () => [{ name: 'geoapify', present: false, hint: null, hosts: ['api.geoapify.com'] }] }));
});
afterEach(() => unmount());

describe('useCaseFile', () => {
  it('lädt die Akte, lädt nach addToCase neu und meldet einen fehlenden Fall', async () => {
    const h = renderHook<CaseFileState>(() => useCaseFile('k1'));
    unmount = h.unmount;
    expect(h.result.current.status).toBe('loading');
    await settle();
    expect(h.result.current).toMatchObject({ status: 'ok', file: { counts: { items: 0 } } });
    openCase('k1');
    await act(async () => { expect(await addToCase({ kind: 'article', id: 'n1', label: 'Meldung' })).toBe(true); });
    await settle();
    expect(h.result.current.file!.counts.items).toBe(1);
    // ohne weitere Änderung wird nicht weiter geladen
    const loads = calls('repo.get', 'cases');
    await settle(200);
    expect(calls('repo.get', 'cases')).toBe(loads);
    const missing = renderHook<CaseFileState>(() => useCaseFile('gibt-es-nicht'));
    await settle();
    expect(missing.result.current.status).toBe('missing');
    missing.unmount();
  });

  it('bei einem Fehler bleibt die letzte Fassung sichtbar und der Zustand heißt error', async () => {
    const h = renderHook<CaseFileState>(() => useCaseFile('k1'));
    unmount = h.unmount;
    await settle();
    rpc.mockImplementation(rpcMock({ ...db.handlers, 'repo.get': () => { throw new CoreError({ code: 'db', message: 'gesperrt' }); } }));
    act(() => h.result.current.reload());
    await settle();
    expect(h.result.current).toMatchObject({ status: 'error', error: { message: 'gesperrt' }, file: { id: 'k1' } });
  });
});

describe('useSourceList', () => {
  it('zeigt alle Quellen, folgt dem Umschalten und lädt nicht in einer Schleife nach', async () => {
    const h = renderHook(() => useSourceList());
    unmount = h.unmount;
    expect(h.result.current.status).toBe('loading');
    await settle();
    expect(h.result.current.status).toBe('ok');
    expect(h.result.current.sources.map((s) => [s.id, s.enabled, s.health])).toEqual([['usgs', true, 'idle'], ['geoapify', false, 'disabled']]);
    const lists = calls('repo.list', 'sources');
    const status = calls('secrets.status');
    await settle(300);
    expect([calls('repo.list', 'sources'), calls('secrets.status')]).toEqual([lists, status]);
    await act(async () => { await setEnabled('geoapify', true); });
    await settle();
    expect(h.result.current.sources.find((s) => s.id === 'geoapify')).toMatchObject({ enabled: true, health: 'needs_key' });
    // ein Abruf ändert den Zustand der Quelle: die Ansicht folgt sofort, ohne den Kern zu fragen
    const before = calls('repo.list', 'sources');
    act(() => useSources.setState((s) => ({ byId: { ...s.byId, usgs: { ...s.byId.usgs, lastOkAt: 5 } } })));
    expect(h.result.current.sources.find((s) => s.id === 'usgs')).toMatchObject({ health: 'ok', lastOkAt: 5 });
    expect(calls('repo.list', 'sources')).toBe(before);
  });

  it('meldet einen Fehler des Kerns als error, nicht als leere Liste', async () => {
    rpc.mockImplementation(rpcMock({ 'repo.list': () => { throw new CoreError({ code: 'db', message: 'gesperrt' }); } }));
    const h = renderHook(() => useSourceList());
    unmount = h.unmount;
    await settle();
    expect(h.result.current).toMatchObject({ status: 'error', error: { message: 'gesperrt' } });
  });
});
