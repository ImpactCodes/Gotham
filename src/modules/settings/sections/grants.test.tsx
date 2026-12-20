/** U21: Quellen mit eigener Erlaubnis (cv.analysisGrants) in den Einstellungen und Auffindbarkeit über die Suche. */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const confirmDialog = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/ui', async (original) => ({ ...(await original<typeof import('@/ui')>()), confirmDialog }));

import { register } from '@/core/registry-store';
import { DEFAULTS, getCustom, getSetting, useSettings } from '@/core/settings';
import webcamSources from '@/sources/webcams.source';
import openSources from '@/sources/webcams-open.source';
import { matchSections } from '../sections';
import { AnalysisGrants } from './AnalysisGrants';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  // jsdom kennt scrollIntoView nicht (Auswahlliste)
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};
  register('sources', webcamSources, 'test');
  register('sources', openSources, 'test');
});
let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  confirmDialog.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(AnalysisGrants)));
});
afterEach(() => {
  act(() => root!.unmount());
  document.body.innerHTML = '';
});

const rows = () => [...host.querySelectorAll<HTMLElement>('[data-grant]')];
const row = (id: string) => host.querySelector<HTMLElement>(`[data-grant="${id}"]`)!;

describe('Quellen mit eigener Erlaubnis', () => {
  it('zeigt die Standardquellen mit Namen aus dem Register, Schalter an und Datum 19.12.2026', () => {
    expect(rows().map((r) => r.dataset.grant)).toEqual([...DEFAULTS['cv.analysisGrants']]);
    expect(row('windy').textContent).toContain('Windy Webcams');
    expect(row('skylinewebcams').textContent).toContain('Analyse nur mit Erlaubnis des Anbieters; laut dir eingeholt am 19.12.2026');
    expect(rows().every((r) => r.querySelector<HTMLInputElement>('input[role="switch"]')!.checked)).toBe(true);
  });

  it('Schalter widerruft, ohne die Quelle aus der Liste zu nehmen; erneut einschalten stellt sie wieder her', () => {
    const sw = row('youtube').querySelector<HTMLInputElement>('input[role="switch"]')!;
    act(() => sw.click());
    expect(getSetting('cv.analysisGrants')).toEqual(DEFAULTS['cv.analysisGrants'].filter((g) => g !== 'youtube'));
    expect(row('youtube').classList.contains('is-off')).toBe(true);
    expect(row('youtube').textContent).toContain('widerrufen');
    act(() => row('youtube').querySelector<HTMLInputElement>('input[role="switch"]')!.click());
    expect(getSetting('cv.analysisGrants')).toContain('youtube');
  });

  it('bietet zum Hinzufügen nur Kameraquellen ohne Lizenz-Erlaubnis an und vermerkt den Tag', async () => {
    act(() => host.querySelector<HTMLButtonElement>('[role="combobox"]')!.click());
    const options = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent ?? '');
    // offen lizenziert (Digitraffic, TfL, Bretten …) und nur extern (Kameraverweise) fehlen, Caltrans ist dabei
    expect(options.some((o) => o.includes('Caltrans CCTV'))).toBe(true);
    expect(options.some((o) => /Digitraffic|TfL JamCams|Webcams Stadt Bretten|Kameraverweise/.test(o))).toBe(false);
    expect(options.some((o) => /Windy Webcams|YouTube-Player/.test(o))).toBe(false);
    const caltrans = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.includes('Caltrans CCTV'))!;
    await act(async () => { caltrans.click(); });
    expect(confirmDialog).toHaveBeenCalledOnce();
    expect(getSetting('cv.analysisGrants')).toContain('caltrans-cctv');
    expect(row('caltrans-cctv').textContent).toMatch(/laut dir eingeholt, eingetragen am \d\d\.\d\d\.\d{4}/);
    expect(getCustom<Record<string, number>>('cv.analysisGrantDates', {})['caltrans-cctv']).toBeGreaterThan(0);
  });

  it('Entfernen nimmt Quelle und Erlaubnis heraus; Zurücksetzen stellt den Stand vom 19.12.2026 her', async () => {
    await act(async () => { row('windy').querySelector<HTMLButtonElement>('button[aria-label*="entfernen"]')!.click(); });
    expect(getSetting('cv.analysisGrants')).toEqual(DEFAULTS['cv.analysisGrants'].filter((g) => g !== 'windy'));
    expect(rows().map((r) => r.dataset.grant)).not.toContain('windy');
    const reset = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Zurücksetzen')!;
    await act(async () => { reset.click(); });
    expect(getSetting('cv.analysisGrants')).toEqual(DEFAULTS['cv.analysisGrants']);
    expect(rows().map((r) => r.dataset.grant)).toEqual([...DEFAULTS['cv.analysisGrants']]);
  });
});

describe('Einstellungssuche', () => {
  it('findet die Live-Kameras über „eigene Erlaubnis“, „Erlaubnis“ und „Spuren“', () => {
    for (const q of ['eigene erlaubnis', 'erlaubnis', 'spuren', 'grant']) expect(matchSections(q).map((s) => s.id)).toContain('cameras');
  });
});
