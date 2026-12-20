/** askAi ohne KI-Bereich (Wunsch U4): verständliche Meldung statt nichts. */
import { beforeEach, describe, expect, it } from 'vitest';
import { addToCase, askAi } from './actions';
import { bus } from './bus';
import { clearRegistry, register } from './registry-store';
import { DEFAULTS, useSettings } from './settings';
import { useToasts, useUi } from './store';

const view = (id: string) => ({ id, de: id, en: id, icon: (() => null) as never, order: 1, group: 'monitor' as const, layout: 'full' as const });

beforeEach(() => {
  clearRegistry();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useToasts.setState({ list: [] });
  useUi.setState({ aiOpen: false });
});

describe('askAi', () => {
  it('meldet, dass GOTHAM AI fehlt, und hinterlässt keinen wartenden Auftrag', async () => {
    register('views', [view('global'), view('map')], 'test');
    askAi('Was ist los?');
    expect(useToasts.getState().list.map((t) => [t.tone, t.text])).toEqual([['info', 'GOTHAM AI ist in diesem Build nicht enthalten.']]);
    expect(useUi.getState().aiOpen).toBe(false);
    const got: string[] = [];
    const off = bus.on('ai:ask', (p) => got.push(p.prompt));
    await Promise.resolve();
    expect(got).toEqual([]);
    off();
  });
  it('öffnet den KI-Bereich und übergibt die Frage, wenn es ihn gibt', () => {
    register('views', [view('global')], 'test');
    register('panels', [{ id: 'ai', de: 'KI', en: 'AI', icon: (() => null) as never, Component: () => null }], 'test');
    const got: string[] = [];
    const off = bus.on('ai:ask', (p) => got.push(p.prompt));
    askAi('Lage in Kiel?');
    expect([useUi.getState().aiOpen, got, useToasts.getState().list]).toEqual([true, ['Lage in Kiel?'], []]);
    off();
  });
  it('meldet weiter zuerst, wenn GOTHAM AI abgeschaltet ist', () => {
    useSettings.setState({ values: { ...DEFAULTS, 'ai.enabled': false }, loaded: true });
    askAi('x');
    expect(useToasts.getState().list[0].text).toBe('GOTHAM AI ist in den Einstellungen deaktiviert.');
  });
});

describe('addToCase ohne aktiven Fall', () => {
  it('bietet „Fälle öffnen“ nur an, wenn es die Ansicht gibt', async () => {
    register('views', [view('global')], 'test');
    expect(await addToCase({ kind: 'url', label: 'x' })).toBe(false);
    expect(useToasts.getState().list.map((t) => [t.text, t.action])).toEqual([['Kein Fall aktiv. Bitte zuerst einen Fall öffnen.', undefined]]);
    register('views', [view('cases')], 'test');
    await addToCase({ kind: 'url', label: 'x' });
    expect(useToasts.getState().list.at(-1)?.action?.label).toBe('Fälle öffnen');
  });
});
