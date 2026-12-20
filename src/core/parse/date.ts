export interface DateOptions {
  /**
   * Zeitzone für Angaben ohne Zone, z. B. 'Europe/Berlin' (Sommerzeit wird beachtet) oder 'UTC'.
   * Ohne sie liefert eine Uhrzeit ohne Zone `null`, weil der Zeitpunkt nicht feststeht.
   */
  zone?: string;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTHS_DE: Record<string, number> = { mär: 2, mrz: 2, mae: 2, mai: 4, okt: 9, dez: 11 };
/** Feste Kürzel in Minuten. Mehrdeutige wie IST und BST fehlen bewusst. */
const ZONES: Record<string, number> = {
  z: 0, ut: 0, utc: 0, gmt: 0, est: -300, edt: -240, cst: -360, cdt: -300, mst: -420, mdt: -360, pst: -480, pdt: -420,
  wet: 0, west: 60, cet: 60, cest: 120, mez: 60, mesz: 120, eet: 120, eest: 180, msk: 180,
};

interface Parts { y: number; mo: number; d: number; h: number; mi: number; s: number; ms: number }

const toUtc = (p: Parts): number | null => {
  if (p.mo < 0 || p.mo > 11 || p.d < 1 || p.h > 24 || p.mi > 59 || p.s > 60) return null;
  if (p.h === 24 && (p.mi || p.s)) return null;
  const day = new Date(0);
  day.setUTCFullYear(p.y, p.mo, p.d);
  if (day.getUTCMonth() !== p.mo || day.getUTCDate() !== p.d) return null; // 31. Februar
  return day.getTime() + p.h * 3_600_000 + p.mi * 60_000 + Math.min(p.s, 59) * 1000 + p.ms;
};

const formatters = new Map<string, Intl.DateTimeFormat>();
/** Abstand der Zone zu UTC in Millisekunden zum Zeitpunkt t */
const offsetAt = (t: number, zone: string): number => {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formatters.set(zone, f);
  }
  const v: Record<string, number> = {};
  for (const { type, value } of f.formatToParts(t)) v[type] = Number(value);
  return Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute, v.second) - Math.floor(t / 1000) * 1000;
};

/** Ortszeit → UTC. Die doppelte Stunde im Herbst gilt als Sommerzeit, die fehlende im Frühjahr rückt eine Stunde vor. */
const fromZone = (wall: number, zone: string): number => {
  const before = offsetAt(wall - 86_400_000, zone);
  const after = offsetAt(wall + 86_400_000, zone);
  const first = wall - before;
  if (offsetAt(first, zone) === before) return first;
  const second = wall - after;
  return offsetAt(second, zone) === after ? second : first;
};

const resolve = (p: Parts, zone: string | undefined, opts: DateOptions, fallback: 'utc' | 'none'): number | null => {
  const wall = toUtc(p);
  if (wall == null) return null;
  if (zone) {
    const named = ZONES[zone.toLowerCase()];
    if (named != null) return wall - named * 60_000;
    const m = /^([+-])(\d{2}):?(\d{2})?$/.exec(zone);
    if (!m || Number(m[2]) > 14 || Number(m[3] ?? 0) > 59) return null;
    return wall - (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) * 60_000;
  }
  if (opts.zone) return fromZone(wall, opts.zone);
  return fallback === 'utc' ? wall : null;
};

const parts = (y: string, mo: number, d: string, h?: string, mi?: string, s?: string, frac?: string): Parts => ({
  // Zweistellige Jahre nach RFC 2822: 00–49 → 20xx, 50–99 → 19xx
  y: y.length === 2 ? Number(y) + (Number(y) < 50 ? 2000 : 1900) : Number(y),
  mo, d: Number(d), h: Number(h ?? 0), mi: Number(mi ?? 0), s: Number(s ?? 0), ms: frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0,
});

const monthOf = (name: string): number => {
  const key = name.toLowerCase().slice(0, 3);
  return MONTHS_DE[key] ?? MONTHS.indexOf(key);
};

const TIME = String.raw`(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?`;
const ZONE = String.raw`\s*([A-Za-z]{1,4}|[+-]\d{2}(?::?\d{2})?)?`;
const ISO = new RegExp(String.raw`^(\d{4})[-.](\d{2})[-.](\d{2})(?:[Tt ]${TIME}${ZONE})?$`);
const RFC = new RegExp(String.raw`^(?:[\p{L}.]+,?\s*)?(\d{1,2})\.?[\s-]+(\p{L}{3,9})\.?[\s-]+(\d{4}|\d{2})(?:,?\s+${TIME}${ZONE}(?:\s*\([^)]*\))?)?$`, 'u');
const GERMAN = new RegExp(String.raw`^(?:\p{L}+\.?,?\s+)?(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?:,?\s+(?:um\s+)?${TIME}(?:\s*Uhr)?${ZONE})?$`, 'u');
const COMPACT = /^(\d{4})(\d{2})(\d{2})(?:T?(\d{2})(?:(\d{2})(\d{2})?)?)?(Z|[+-]\d{2}:?\d{2})?$/i;
/**
 * IAEA: „26-12-17  13:52“, also JJ-MM-TT in ISO-Reihenfolge mit Uhrzeit, ohne Zone. Nur mit Uhrzeit: Ein bloßes „26-12-17“
 * könnte ebenso TT-MM-JJ sein. Wer TT-MM-JJ mit Uhrzeit liefert, würde falsch gelesen; bekannt ist kein solcher Feed.
 */
const SHORT_YEAR = new RegExp(String.raw`^(\d{2})-(\d{2})-(\d{2}) ${TIME}$`);

/**
 * Liest Zeitangaben aus Feeds und Schnittstellen und gibt Epoch-Millisekunden zurück, sonst `null`; nie „jetzt“.
 *
 * Ohne Zonenangabe gilt: Uhrzeiten brauchen `zone`. Reine Datumsangaben werden als 00:00 UTC gelesen, die durchgehend
 * geschriebenen Stempel von GDELT und DWD (20261217210000, 202612172100) sind UTC, solange `zone` nichts anderes sagt.
 */
export const parseDate = (input: string | number | null | undefined, opts: DateOptions = {}): number | null => {
  if (input == null) return null;
  if (typeof input === 'number') return Number.isFinite(input) && input > 0 ? Math.round(input < 1e11 ? input * 1000 : input) : null;
  const s = input.replace(/\s+/g, ' ').trim();
  if (!s || s.length > 80) return null;

  if (/^\d{13}$/.test(s)) return Number(s);
  if (/^1\d{9}$/.test(s)) return Number(s) * 1000; // Sekunden; 20… ist dagegen JJJJMMTTHH

  let m = COMPACT.exec(s);
  if (m) return resolve(parts(m[1], Number(m[2]) - 1, m[3], m[4], m[5], m[6]), m[7], opts, 'utc');
  m = ISO.exec(s);
  if (m) return resolve(parts(m[1], Number(m[2]) - 1, m[3], m[4], m[5], m[6], m[7]), m[8], opts, m[4] ? 'none' : 'utc');
  m = GERMAN.exec(s);
  if (m) return resolve(parts(m[3], Number(m[2]) - 1, m[1], m[4], m[5], m[6], m[7]), m[8], opts, m[4] ? 'none' : 'utc');
  m = RFC.exec(s);
  if (m) return resolve(parts(m[3], monthOf(m[2]), m[1], m[4], m[5], m[6], m[7]), m[8], opts, m[4] ? 'none' : 'utc');
  m = SHORT_YEAR.exec(s);
  if (m) return resolve(parts(m[1], Number(m[2]) - 1, m[3], m[4], m[5], m[6], m[7]), undefined, opts, 'none');
  return null;
};
