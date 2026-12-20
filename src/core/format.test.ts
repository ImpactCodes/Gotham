import { afterEach, describe, expect, it } from 'vitest';
import { fmtBytes, fmtDate, fmtDateTime, fmtKm, fmtNum, fmtTime } from './format';
import { useSettings } from './settings';

/** Bisherige Umsetzung ohne Zwischenspeicher, als Maßstab für unveränderte Ausgaben */
const TZ = 'Europe/Berlin';
const reference = {
  num: (locale: string, n: number | null | undefined, digits = 0) =>
    n == null || !Number.isFinite(n) ? '–' : n.toLocaleString(locale, { maximumFractionDigits: digits, minimumFractionDigits: digits }),
  time: (locale: string, t: number | Date, sec = false) =>
    new Date(t).toLocaleTimeString(locale, { timeZone: TZ, hour: '2-digit', minute: '2-digit', ...(sec ? { second: '2-digit' } : {}) }),
  date: (locale: string, t: number | Date) => new Date(t).toLocaleDateString(locale, { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' }),
};

const language = (lang: 'de' | 'en') => useSettings.setState((s) => ({ values: { ...s.values, 'general.language': lang } }));
afterEach(() => language('de'));

const NUMBERS = [0, -0, 1, -1.5, 0.125, 2.5, 3.5, 999.995, 1234567.891, -98765.4321, 1e21, 1e-7, Number.MAX_SAFE_INTEGER, NaN, Infinity, -Infinity, null, undefined];
const TIMES = [
  0, Date.UTC(2026, 11, 17, 21, 5, 9), Date.UTC(2026, 2, 29, 0, 59, 59), Date.UTC(2026, 2, 29, 1, 0, 0), Date.UTC(2026, 9, 25, 0, 30),
  Date.UTC(2026, 9, 25, 1, 30), Date.UTC(1999, 11, 31, 23, 59, 59, 999), new Date(Date.UTC(2027, 0, 1, 12)), -86_400_000, NaN, new Date(NaN),
];

describe.each([['de', 'de-DE'], ['en', 'en-GB']] as const)('Formatierung %s', (lang, locale) => {
  it('Zahlen wie bisher', () => {
    language(lang);
    for (const digits of [0, 1, 2, 3]) for (const n of NUMBERS) expect(fmtNum(n, digits), `${n} / ${digits}`).toBe(reference.num(locale, n, digits));
    expect(fmtNum(1234.5)).toBe(reference.num(locale, 1234.5));
    expect(fmtBytes(1536)).toBe(`${reference.num(locale, 1.5, 1)} KB`);
    expect(fmtKm(0.4567)).toBe(`${reference.num(locale, 456.7)} m`);
  });
  it('Zeiten und Daten wie bisher', () => {
    language(lang);
    for (const t of TIMES) {
      expect(fmtTime(t), `Zeit ${String(t)}`).toBe(reference.time(locale, t));
      expect(fmtTime(t, true), `Zeit mit Sekunden ${String(t)}`).toBe(reference.time(locale, t, true));
      expect(fmtDate(t), `Datum ${String(t)}`).toBe(reference.date(locale, t));
    }
    expect(fmtDateTime(TIMES[1])).toBe(`${reference.date(locale, TIMES[1])} ${reference.time(locale, TIMES[1])}`);
    expect(fmtDateTime(null)).toBe('–');
  });
});

it('folgt einem Sprachwechsel', () => {
  const t = Date.UTC(2026, 11, 17, 21, 5);
  expect([fmtNum(1234.5, 1), fmtDate(t)]).toEqual(['1.234,5', '17.12.2026']);
  language('en');
  expect([fmtNum(1234.5, 1), fmtDate(t)]).toEqual(['1,234.5', '17/12/2026']);
});
