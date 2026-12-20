/**
 * Chart-Zeiträume, Zuschnitt und Veränderungsrechnung.
 *
 * - Ein Zeitraum endet beim letzten Ist-Wert (höchstens jetzt), nicht beim heutigen Datum: Monatsreihen mit sechs Wochen
 *   Verzögerung zeigen bei „1J" so zwölf Werte. Spätere Werte (Day-Ahead-Preise für morgen, IWF-Prognosen) bleiben sichtbar.
 * - Angeboten wird ein Zeitraum nur, wenn er mindestens vier planmäßige Werte enthält; „1T" nur bei Werten unter einem Tag.
 * - Veränderungen vergleichen immer echte Werte. Liegt zwischen beiden ein fehlender Wert, sagt die Beschriftung das.
 */
import { tr } from '@/core/i18n';
import type { Bi } from '@/core/types';
import { addMonths, addYears, DAY, HOUR, MINUTE, nextPeriod, periodLabel } from './period';
import type { Change, Frequency, Point, Range } from './types';

export const RANGES: readonly Range[] = ['1D', '1W', '1M', '3M', '1Y', '5Y', 'MAX'];
export const RANGE_LABEL: Record<Range, Bi> = {
  '1D': { de: '1T', en: '1D' }, '1W': { de: '1W', en: '1W' }, '1M': { de: '1M', en: '1M' }, '3M': { de: '3M', en: '3M' },
  '1Y': { de: '1J', en: '1Y' }, '5Y': { de: '5J', en: '5Y' }, MAX: { de: 'Max', en: 'Max' },
};

/** Planmäßiger Abstand zweier Werte (Mittelwert bei Monaten und Jahren) */
export const PERIOD_MS: Record<Frequency, number> = {
  quarterhour: 15 * MINUTE, hour: HOUR, 'business-daily': DAY, daily: DAY, weekly: 7 * DAY, monthly: 30.44 * DAY, quarterly: 91.31 * DAY, annual: 365.25 * DAY,
};
const SPAN_MS: Record<Exclude<Range, 'MAX'>, number> = { '1D': DAY, '1W': 7 * DAY, '1M': 30.44 * DAY, '3M': 91.31 * DAY, '1Y': 365.25 * DAY, '5Y': 5 * 365.25 * DAY };
const SUB_DAILY: readonly Frequency[] = ['quarterhour', 'hour'];

/** Zeiträume, die die Frequenz hergibt */
export function rangesForFrequency(f: Frequency): Range[] {
  return RANGES.filter((r) => {
    if (r === 'MAX') return true;
    if (r === '1D') return SUB_DAILY.includes(f);
    // Handelstage: eine Woche hat fünf Werte, deshalb zählt die Kalenderspanne
    return SPAN_MS[r] / PERIOD_MS[f] >= 4;
  });
}

/** Erster Zeitpunkt vor dem Zeitraum (ausschließlich): Werte mit `t > rangeStart` gehören dazu */
export function rangeStart(range: Range, anchor: number): number {
  switch (range) {
    case '1D': return anchor - DAY;
    case '1W': return anchor - 7 * DAY;
    case '1M': return addMonths(anchor, -1);
    case '3M': return addMonths(anchor, -3);
    case '1Y': return addYears(anchor, -1);
    case '5Y': return addYears(anchor, -5);
    default: return -Infinity;
  }
}

/** Letzter Ist-Wert: kein Prognosewert und nicht in der Zukunft; gibt es keinen, der letzte Wert überhaupt */
export function currentPoint(points: readonly Point[], now = Date.now()): Point | null {
  for (let i = points.length - 1; i >= 0; i--) if (points[i].t <= now && !points[i].projection) return points[i];
  return null;
}

/** Werte im Zeitraum (aufsteigend); Werte nach dem Ankerpunkt (Zukunft, Prognosen) bleiben erhalten */
export function filterRange(points: readonly Point[], range: Range, now = Date.now()): Point[] {
  if (!points.length) return [];
  const anchor = currentPoint(points, now)?.t ?? Math.min(points[points.length - 1].t, now);
  const start = rangeStart(range, anchor);
  return points.filter((p) => p.t > start);
}

/** Fehlende Zeiträume, die in den Zeitraum der Werte fallen */
export function missingInRange(missing: readonly string[], inRange: readonly Point[]): string[] {
  if (!inRange.length) return [];
  const first = inRange[0].period, last = inRange[inRange.length - 1].period;
  return missing.filter((p) => p >= first && p <= last);
}

const PREVIOUS: Record<Frequency, Bi> = {
  quarterhour: { de: 'gegenüber der vorherigen Viertelstunde', en: 'vs. the previous quarter-hour' },
  hour: { de: 'gegenüber der Vorstunde', en: 'vs. the previous hour' },
  'business-daily': { de: 'gegenüber dem vorherigen Handelstag', en: 'vs. the previous trading day' },
  daily: { de: 'gegenüber dem Vortag', en: 'vs. the previous day' },
  weekly: { de: 'gegenüber der Vorwoche', en: 'vs. the previous week' },
  monthly: { de: 'gegenüber dem Vormonat', en: 'vs. the previous month' },
  quarterly: { de: 'gegenüber dem Vorquartal', en: 'vs. the previous quarter' },
  annual: { de: 'gegenüber dem Vorjahr', en: 'vs. the previous year' },
};

function build(from: Point, to: Point, rate: boolean, basis: Change['basis'], label: Bi, gap: boolean): Change {
  const abs = to.v - from.v;
  return { abs, pct: rate || from.v === 0 ? null : (abs / Math.abs(from.v)) * 100, unit: rate ? 'points' : 'percent', from, to, basis, label, gap };
}

/**
 * Letzter Ist-Wert gegenüber dem Wert davor. `missing` sind Zeiträume ohne Wert; liegen solche dazwischen oder ist der
 * Abstand größer als planmäßig (Wochenenden zählen bei Handelstagen nicht), heißt die Vergleichsperiode „letzter verfügbarer Wert".
 */
export function previousChange(points: readonly Point[], f: Frequency, opts: { rate?: boolean; missing?: readonly string[]; now?: number } = {}): Change | null {
  const cur = currentPoint(points, opts.now);
  if (!cur) return null;
  const i = points.indexOf(cur);
  const prev = [...points.slice(0, i)].reverse().find((p) => !p.projection);
  if (!prev) return null;
  const between = (opts.missing ?? []).filter((p) => p > prev.period && p < cur.period);
  const gap = between.length > 0 || nextPeriod(prev.t, f) < cur.t;
  const when = periodLabel(prev, f);
  const label: Bi = gap
    ? {
      de: `gegenüber dem letzten verfügbaren Wert (${when}${between.length ? `; ${between.length} Zeitpunkt${between.length === 1 ? '' : 'e'} ohne Wert dazwischen` : ''})`,
      en: `vs. the last available value (${when}${between.length ? `; ${between.length} period${between.length === 1 ? '' : 's'} without value in between` : ''})`,
    }
    : { de: `${PREVIOUS[f].de} (${when})`, en: `${PREVIOUS[f].en} (${when})` };
  return build(prev, cur, !!opts.rate, 'previous', label, gap);
}

/** Erster gegenüber letztem Ist-Wert im Zeitraum */
export function rangeChange(inRange: readonly Point[], f: Frequency, opts: { rate?: boolean; now?: number } = {}): Change | null {
  const cur = currentPoint(inRange, opts.now);
  const first = inRange.find((p) => !p.projection);
  if (!cur || !first || first === cur) return null;
  const when = periodLabel(first, f);
  return build(first, cur, !!opts.rate, 'range', { de: `im Zeitraum (seit ${when})`, en: `over the period (since ${when})` }, false);
}

/** Veränderung als Text: „+1,25 %", „−0,3 Pp." */
export function changeText(c: Change | null, decimals = 2): string {
  if (!c) return '–';
  const fmt = (n: number, d: number) => {
    const s = Math.abs(n).toLocaleString(tr('de-DE', 'en-GB'), { minimumFractionDigits: d, maximumFractionDigits: d });
    return `${n > 0 ? '+' : n < 0 ? '−' : '±'}${s}`;
  };
  if (c.unit === 'points') return `${fmt(c.abs, Math.min(decimals, 2))} ${tr('Pp.', 'pp')}`;
  return c.pct == null ? fmt(c.abs, decimals) : `${fmt(c.pct, 2)} %`;
}
