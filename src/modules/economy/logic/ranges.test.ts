/** Zeiträume je Frequenz, Zuschnitt und Veränderung mit Vergleichsperiode. */
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULTS, useSettings } from '@/core/settings';
import { parseFredCsv } from './parse';
import { DAY, periodOf } from './period';
import { changeText, currentPoint, filterRange, previousChange, rangeChange, rangesForFrequency } from './ranges';
import type { Frequency, Point } from './types';
import { FRED_WITH_GAPS, sampleText } from './fixtures.test-util';

const NOW = Date.UTC(2026, 11, 18, 12);
const pt = (t: number, v: number, f: Frequency = 'daily', extra: Partial<Point> = {}): Point => ({ t, v, period: periodOf(t, f), ...extra });
const months = (from: [number, number], n: number, v = (i: number) => 100 + i) =>
  Array.from({ length: n }, (_, i) => pt(Date.UTC(from[0], from[1] - 1 + i, 1), v(i), 'monthly'));

beforeEach(() => useSettings.setState({ values: { ...DEFAULTS }, loaded: true }));

describe('Zeiträume je Frequenz', () => {
  it('nur, was die Frequenz hergibt', () => {
    expect(rangesForFrequency('quarterhour')).toEqual(['1D', '1W', '1M', '3M', '1Y', '5Y', 'MAX']);
    expect(rangesForFrequency('business-daily')).toEqual(['1W', '1M', '3M', '1Y', '5Y', 'MAX']);
    expect(rangesForFrequency('monthly')).toEqual(['1Y', '5Y', 'MAX']);
    expect(rangesForFrequency('quarterly')).toEqual(['1Y', '5Y', 'MAX']);
    expect(rangesForFrequency('annual')).toEqual(['5Y', 'MAX']);
  });
});

describe('Zuschnitt', () => {
  it('Monatsreihe mit Verzögerung: 1J endet beim letzten Wert und zeigt zwölf Monate', () => {
    const list = months([2024, 1], 34); // Januar 2024 bis Oktober 2026
    const y = filterRange(list, '1Y', NOW);
    expect(y.map((p) => p.period)).toEqual(['2025-11', '2025-12', ...Array.from({ length: 10 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`)]);
    expect(filterRange(list, 'MAX', NOW)).toHaveLength(34);
    expect(filterRange([], '1Y', NOW)).toEqual([]);
  });
  it('Handelstage: Wochenenden sind keine Lücken, 1W hat fünf Werte', () => {
    const days = [14, 15, 16, 17, 18, 21, 22, 23].map((d) => pt(Date.UTC(2026, 11, d), d, 'business-daily'));
    expect(filterRange(days, '1W', Date.UTC(2026, 11, 23, 20)).map((p) => p.period)).toEqual(['2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23']);
  });
  it('Day-Ahead: Werte für morgen bleiben sichtbar, der Zeitraum endet beim aktuellen Wert', () => {
    const q = Array.from({ length: 4 * 48 }, (_, i) => pt(NOW - DAY + i * 15 * 60_000, i, 'quarterhour'));
    const d = filterRange(q, '1D', NOW);
    expect(d.at(-1)!.t).toBeGreaterThan(NOW);
    expect(d[0].t).toBeGreaterThan(NOW - DAY);
    expect(currentPoint(q, NOW)!.t).toBe(NOW);
  });
  it('Prognosen zählen nicht als aktueller Wert', () => {
    const list = [pt(Date.UTC(2024, 0, 1), 0.2, 'annual'), pt(Date.UTC(2025, 0, 1), 0.4, 'annual'), pt(Date.UTC(2026, 0, 1), 1.1, 'annual', { projection: true })];
    expect(currentPoint(list, NOW)!.period).toBe('2025');
    expect(filterRange(list, '5Y', NOW)).toHaveLength(3);
  });
});

describe('Veränderung', () => {
  it('gegenüber dem Vormonat, in Prozent, mit Vergleichsperiode', () => {
    const cu = parseFredCsv(sampleText('fred_PCOPPUSDM.csv'), 'PCOPPUSDM', 'monthly');
    const c = previousChange(cu.points, 'monthly', { now: NOW })!;
    expect(c.from.period).toBe('2026-09');
    expect(c.to.period).toBe('2026-10');
    expect(c.abs).toBeCloseTo(14507.973636 - 14473.055909, 4);
    expect(c.pct).toBeCloseTo(((14507.973636 - 14473.055909) / 14473.055909) * 100, 6);
    expect(c).toMatchObject({ unit: 'percent', basis: 'previous', gap: false, label: { de: 'gegenüber dem Vormonat (September 2026)' } });
    expect(changeText(c)).toBe('+0,24 %');
  });
  it('Raten (Inflation) in Prozentpunkten, nicht in Prozent', () => {
    const list = [pt(Date.UTC(2026, 9, 1), 2.9, 'monthly'), pt(Date.UTC(2026, 10, 1), 2.7, 'monthly')];
    const c = previousChange(list, 'monthly', { rate: true, now: NOW })!;
    expect(c).toMatchObject({ unit: 'points', pct: null });
    expect(c.abs).toBeCloseTo(-0.2, 10);
    expect(changeText(c, 1)).toBe('−0,2 Pp.');
  });
  it('FRED-Lücke dazwischen: Vergleich mit dem letzten verfügbaren Wert, so beschriftet', () => {
    const r = parseFredCsv(`${FRED_WITH_GAPS.trim()}\n2026-12-21,7000.00\n`, 'SP500', 'business-daily');
    const c = previousChange(r.points, 'business-daily', { missing: r.missing, now: Date.UTC(2026, 11, 22) })!;
    expect(c.from.period).toBe('2026-12-16');
    expect(c.gap).toBe(true);
    expect(c.label.de).toBe('gegenüber dem letzten verfügbaren Wert (16.12.2026; 2 Zeitpunkte ohne Wert dazwischen)');
  });
  it('Wochenende ist keine Lücke: Freitag gegenüber Montag', () => {
    const list = [pt(Date.UTC(2026, 11, 18), 1, 'business-daily'), pt(Date.UTC(2026, 11, 21), 2, 'business-daily')];
    expect(previousChange(list, 'business-daily', { now: Date.UTC(2026, 11, 22) })).toMatchObject({ gap: false, label: { de: 'gegenüber dem vorherigen Handelstag (18.12.2026)' } });
  });
  it('Zeitraum: erster gegenüber letztem Ist-Wert; Vergleichswert 0 ergibt keine Prozentangabe', () => {
    const list = months([2025, 11], 12);
    const c = rangeChange(list, 'monthly', { now: NOW })!;
    expect(c).toMatchObject({ basis: 'range', abs: 11, label: { de: 'im Zeitraum (seit November 2025)' } });
    expect(rangeChange([list[0]], 'monthly', { now: NOW })).toBeNull();
    expect(previousChange([pt(1, 0), pt(DAY + 1, 5)], 'daily', { now: NOW })!.pct).toBeNull();
    expect(previousChange([pt(1, 5)], 'daily', { now: NOW })).toBeNull();
  });
  it('englische Beschriftung', () => {
    useSettings.setState({ values: { ...DEFAULTS, 'general.language': 'en' }, loaded: true });
    const c = previousChange(months([2026, 9], 2), 'monthly', { now: NOW })!;
    expect(c.label.en).toBe('vs. the previous month (September 2026)');
  });
});
