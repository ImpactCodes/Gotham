/** Zeiträume der Reihen: Schreibweise, Beginn und Ende, Anzeige. Alles in UTC, damit Tages- und Monatswerte nicht verrutschen. */
import { locale, tr } from '@/core/i18n';
import type { Frequency, Point } from './types';

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export const addMonths = (t: number, n: number): number => {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
};
export const addYears = (t: number, n: number): number => addMonths(t, 12 * n);

/** Tag in UTC als YYYY-MM-DD */
export const isoDay = (t: number): string => {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

/** Schreibweise eines Zeitraums je Frequenz */
export function periodOf(t: number, f: Frequency): string {
  const d = new Date(t);
  const y = d.getUTCFullYear();
  switch (f) {
    case 'quarterhour': case 'hour': return `${isoDay(t)}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}Z`;
    case 'monthly': return `${y}-${pad(d.getUTCMonth() + 1)}`;
    case 'quarterly': return `${y}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
    case 'annual': return String(y);
    default: return isoDay(t);
  }
}

/** YYYY-MM-DD → Beginn des Tages (UTC); sonst null */
export function parseDay(s: unknown): number | null {
  const m = typeof s === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim()) : null;
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return isoDay(t) === m[0] ? t : null;
}

/** YYYY-MM, YYYYMmm (Weltbank) oder YYYY-MM-01 → Monatsbeginn (UTC); sonst null */
export function parseMonth(s: unknown): number | null {
  const m = typeof s === 'string' ? /^(\d{4})(?:-|M)(\d{2})(?:-01)?$/.exec(s.trim()) : null;
  if (!m || +m[2] < 1 || +m[2] > 12) return null;
  return Date.UTC(+m[1], +m[2] - 1, 1);
}

/** YYYY → Jahresbeginn (UTC); sonst null */
export function parseYear(s: unknown): number | null {
  const m = typeof s === 'string' || typeof s === 'number' ? /^(\d{4})$/.exec(String(s).trim()) : null;
  return m ? Date.UTC(+m[1], 0, 1) : null;
}

/** Beginn des Zeitraums aus der Schreibweise der Anbieter (Tag, Monat, Quartal, Jahr) */
export function parsePeriod(s: unknown): number | null {
  if (typeof s !== 'string') return parseYear(s);
  const q = /^(\d{4})-?Q([1-4])$/.exec(s.trim());
  if (q) return Date.UTC(+q[1], (+q[2] - 1) * 3, 1);
  return parseDay(s) ?? parseMonth(s) ?? parseYear(s);
}

/** Ende eines Zeitraums (ausschließlich) */
export function periodEnd(t: number, f: Frequency): number {
  switch (f) {
    case 'quarterhour': return t + 15 * MINUTE;
    case 'hour': return t + HOUR;
    case 'weekly': return t + 7 * DAY;
    case 'monthly': return addMonths(t, 1);
    case 'quarterly': return addMonths(t, 3);
    case 'annual': return addYears(t, 1);
    default: return t + DAY;
  }
}

/** Nächster planmäßiger Zeitraum nach `t`; bei Handelstagen über das Wochenende */
export function nextPeriod(t: number, f: Frequency): number {
  if (f !== 'business-daily') return periodEnd(t, f);
  let n = t + DAY;
  while ([0, 6].includes(new Date(n).getUTCDay())) n += DAY;
  return n;
}

const MONTH_FMT = new Map<string, Intl.DateTimeFormat>();
const monthName = (t: number) => {
  const loc = locale();
  let f = MONTH_FMT.get(loc);
  if (!f) MONTH_FMT.set(loc, (f = new Intl.DateTimeFormat(loc, { month: 'long', year: 'numeric', timeZone: 'UTC' })));
  return f.format(t);
};

/** Zeitraum für Anzeige und Vergleichsangaben, in der Sprache der Oberfläche */
export function periodLabel(p: Pick<Point, 't'>, f: Frequency): string {
  const d = new Date(p.t);
  const day = tr(`${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`, isoDay(p.t));
  switch (f) {
    case 'quarterhour': case 'hour': return `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
    case 'weekly': return tr(`Woche ab ${day}`, `week of ${day}`);
    case 'monthly': return monthName(p.t);
    case 'quarterly': return `${tr('Q', 'Q')}${Math.floor(d.getUTCMonth() / 3) + 1} ${d.getUTCFullYear()}`;
    case 'annual': return String(d.getUTCFullYear());
    default: return day;
  }
}

/** Zahl oder null. Fehlende Werte: FRED „." oder leer, Weltbank „..", Pink Sheet „…", sonst „n/a" oder „-". */
export function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s || s === '.' || s === '..' || s === '…' || s === '-' || /^n\/?a$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
