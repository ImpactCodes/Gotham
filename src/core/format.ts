import { locale, tr } from './i18n';

const TZ = 'Europe/Berlin';
const pad = (n: number) => String(n).padStart(2, '0');

/*
 * Ein Intl-Formatierer je Sprache und Optionssatz. `toLocaleString` legt bei jedem Aufruf einen neuen an; beim Scrollen
 * großer Tabellen kostete das rund 5 ms je Bild. Die Ausgaben sind dieselben (format.test.ts).
 */
const numberFormats = new Map<string, Intl.NumberFormat>();
const numberFormat = (lang: string, digits: number) => {
  const key = `${lang}|${digits}`;
  let f = numberFormats.get(key);
  if (!f) {
    f = new Intl.NumberFormat(lang, { maximumFractionDigits: digits, minimumFractionDigits: digits });
    numberFormats.set(key, f);
  }
  return f;
};
const DATE_OPTIONS = {
  date: { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' },
  time: { timeZone: TZ, hour: '2-digit', minute: '2-digit' },
  seconds: { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit' },
} satisfies Record<string, Intl.DateTimeFormatOptions>;
const dateFormats = new Map<string, Intl.DateTimeFormat>();
const formatDate = (kind: keyof typeof DATE_OPTIONS, t: number | Date) => {
  const d = new Date(t);
  // toLocale…String liefert für ungültige Daten diesen Text, Intl.DateTimeFormat würde werfen
  if (Number.isNaN(d.getTime())) return 'Invalid Date';
  const lang = locale();
  const key = `${lang}|${kind}`;
  let f = dateFormats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(lang, DATE_OPTIONS[kind]);
    dateFormats.set(key, f);
  }
  return f.format(d);
};

export const fmtNum = (n: number | null | undefined, digits = 0) =>
  n == null || !Number.isFinite(n) ? '–' : numberFormat(locale(), digits).format(n);

export const fmtUtc = (t: number | Date, sec = true) => {
  const d = new Date(t);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${sec ? `:${pad(d.getUTCSeconds())}` : ''}`;
};
export const fmtTime = (t: number | Date, sec = false) => formatDate(sec ? 'seconds' : 'time', t);
export const fmtDate = (t: number | Date) => formatDate('date', t);
export const fmtDateTime = (t: number | Date | null | undefined) => (t == null ? '–' : `${fmtDate(t)} ${fmtTime(t)}`);

export const fmtAgo = (t: number | null | undefined, now = Date.now()) => {
  if (t == null) return '–';
  const s = Math.round((now - t) / 1000);
  const a = Math.abs(s);
  const [n, unit] =
    a < 60 ? [a, 's'] : a < 3600 ? [Math.round(a / 60), 'min'] : a < 86400 ? [Math.round(a / 3600), 'h'] : [Math.round(a / 86400), tr('T', 'd')];
  return s >= 0 ? tr(`vor ${n} ${unit}`, `${n} ${unit} ago`) : tr(`in ${n} ${unit}`, `in ${n} ${unit}`);
};

export const fmtBytes = (b: number) =>
  b < 1024 ? `${b} B` : b < 1024 ** 2 ? `${fmtNum(b / 1024, 1)} KB` : b < 1024 ** 3 ? `${fmtNum(b / 1024 ** 2, 1)} MB` : `${fmtNum(b / 1024 ** 3, 2)} GB`;
export const fmtCoord = (lat: number, lon: number, digits = 4) =>
  `${Math.abs(lat).toFixed(digits)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(digits)}°${lon >= 0 ? 'E' : 'W'}`;
export const fmtKm = (km: number) => (km < 1 ? `${fmtNum(km * 1000)} m` : `${fmtNum(km, km < 10 ? 2 : km < 100 ? 1 : 0)} km`);
export const fmtUsd = (n: number) => `$${n.toFixed(n !== 0 && Math.abs(n) < 0.1 ? 4 : 2)}`;

/** Großkreisentfernung in Kilometern */
export const distanceKm = (aLat: number, aLon: number, bLat: number, bLon: number) => {
  const r = Math.PI / 180;
  const dLat = (bLat - aLat) * r;
  const dLon = (bLon - aLon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
};
