/**
 * Parser der Wirtschafts-, Energie-, Statistik-, Internet- und Handelsquellen (Bericht D, Proben in `docs/research/samples/`).
 * Jeder Parser wirft bei falscher Struktur (Abruf fehlgeschlagen) und liefert eine leere Liste nur, wenn die Antwort gültig ist
 * und nichts enthält (keine Treffer). Fehlende Einzelwerte werden als `missing` gemeldet, nie geschätzt.
 */
import { countryByIso2, iso3ToIso2 } from '@/core/parse/countries';
import { csvRows, parseCsv, parseCsvObjects } from '@/core/parse/csv';
import { decodeEntities } from '@/core/parse/entities';
import { parseXml, type XmlNode } from '@/core/parse/xml';
import type { ZipFile } from '@/core/parse/zip';
import { num, parseDay, parseMonth, parsePeriod, periodOf } from './period';
import type {
  Chokepoint, ChokepointDay, Frequency, OutageEvent, Point, PowerCountry, RadarOutage, TradePartner,
} from './types';

export interface Parsed { points: Point[]; missing: string[] }

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const byTime = (a: Point, b: Point) => a.t - b.t;

/* ── FRED (fredgraph.csv) ─────────────────────────────────────────────── */
/**
 * `observation_date,<ID>`; ältere Dateien `DATE,<ID>`. Fehlende Werte sind leer oder „.". Monatsreihen datieren auf den
 * Monatsersten; die Schreibweise des Zeitraums folgt der Frequenz der Reihe.
 */
export function parseFredCsv(body: string, fredId: string, frequency: Frequency): Parsed {
  const rows = parseCsv(String(body ?? ''));
  const head = rows[0]?.map((h) => h.trim()) ?? [];
  if (!/^(observation_date|DATE)$/i.test(head[0] ?? '') || (head[1] ?? '').toUpperCase() !== fredId.toUpperCase()) {
    throw new Error(`Kopfzeile unerwartet (${head.slice(0, 2).join(',') || 'leer'})`);
  }
  const points: Point[] = [];
  const missing: string[] = [];
  for (const row of rows.slice(1)) {
    const t = parseDay(row[0]);
    if (t == null) throw new Error(`Datum unlesbar: ${String(row[0]).slice(0, 20)}`);
    const v = num(row[1]);
    const period = periodOf(t, frequency);
    if (v == null) missing.push(period);
    else points.push({ t, v, period });
  }
  return { points: points.sort(byTime), missing };
}

/**
 * Beobachtungen der FRED-API (mit Schlüssel, `series/observations?file_type=json`): `observations: [{ date, value }]`, fehlende
 * Werte als „.". Format nach der Dokumentation von FRED; eine Fehlerantwort hat `error_message` statt `observations`.
 */
export function parseFredObservations(body: any, frequency: Frequency): Parsed {
  if (!isObj(body) || !Array.isArray(body.observations)) throw new Error(text(body?.error_message) ?? 'observations fehlt');
  const points: Point[] = [];
  const missing: string[] = [];
  for (const o of body.observations) {
    const t = parseDay(isObj(o) ? o.date : null);
    if (t == null) throw new Error(`Datum unlesbar: ${String(isObj(o) ? o.date : o).slice(0, 20)}`);
    const v = num(o.value);
    const period = periodOf(t, frequency);
    if (v == null) missing.push(period);
    else points.push({ t, v, period });
  }
  return { points: points.sort(byTime), missing };
}

/** Metadaten der FRED-API (mit Schlüssel): `seriess[0].last_updated` wie „2026-12-16 19:11:03-06" */
export function parseFredInfo(body: any): { lastUpdated: number | null; observationEnd: string | null; title: string | null } {
  if (!isObj(body) || !Array.isArray(body.seriess)) throw new Error(body?.error_message ?? 'seriess fehlt');
  const s = body.seriess[0];
  if (!isObj(s)) throw new Error('Reihe fehlt');
  const raw = text(s.last_updated);
  const m = raw ? /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})([+-]\d{2})$/.exec(raw) : null;
  return {
    lastUpdated: m ? Date.parse(`${m[1]}T${m[2]}${m[3]}:00`) : null,
    observationEnd: text(s.observation_end),
    title: text(s.title),
  };
}

/* ── EZB (SDMX csvdata) ───────────────────────────────────────────────── */
export interface EcbRow { key: string; currency: string | null; refArea: string | null; period: string; t: number; value: number | null }

/** Zeilen des EZB-Datenportals; Spalten nach Namen, damit `detail=dataonly` und volle Antworten gleich gelesen werden */
export function parseEcbCsv(body: string): EcbRow[] {
  const rows = parseCsvObjects(String(body ?? ''));
  if (rows.length && !('TIME_PERIOD' in rows[0] && 'OBS_VALUE' in rows[0] && 'KEY' in rows[0])) throw new Error('Spalten KEY, TIME_PERIOD oder OBS_VALUE fehlen');
  if (!rows.length && !/TIME_PERIOD/.test(String(body ?? ''))) throw new Error('keine Kopfzeile');
  return rows.map((r) => {
    const t = parsePeriod(r.TIME_PERIOD);
    if (t == null) throw new Error(`Zeitraum unlesbar: ${r.TIME_PERIOD}`);
    return { key: r.KEY, currency: r.CURRENCY || null, refArea: r.REF_AREA || null, period: r.TIME_PERIOD.trim(), t, value: num(r.OBS_VALUE) };
  });
}

/** Zeilen einer Reihe als Punkte; `missing` sind Zeilen ohne Wert */
export function ecbPoints(rows: EcbRow[], pick: (r: EcbRow) => boolean, frequency: Frequency): Parsed {
  const points: Point[] = [];
  const missing: string[] = [];
  for (const r of rows.filter(pick)) {
    const period = periodOf(r.t, frequency);
    if (r.value == null) missing.push(period);
    else points.push({ t: r.t, v: r.value, period });
  }
  return { points: points.sort(byTime), missing };
}

/* ── Frankfurter ──────────────────────────────────────────────────────── */
/** `latest` ({date, rates}) oder Zeitreihe ({start_date, rates: {Tag: {USD: …}}}); Basis muss EUR sein */
export function parseFrankfurter(body: any, currency: string): Parsed {
  if (!isObj(body) || !isObj(body.rates)) throw new Error(body?.message ?? 'rates fehlt');
  if (body.base !== 'EUR') throw new Error(`Basis ${String(body.base)} statt EUR`);
  const days: [string, unknown][] = typeof body.date === 'string' && !body.start_date
    ? [[body.date, body.rates]] : Object.entries(body.rates);
  const points: Point[] = [];
  const missing: string[] = [];
  for (const [day, rates] of days) {
    const t = parseDay(day);
    if (t == null || !isObj(rates)) throw new Error(`Tag unlesbar: ${day}`);
    const v = num(rates[currency]);
    if (v == null) missing.push(day);
    else points.push({ t, v, period: day });
  }
  return { points: points.sort(byTime), missing };
}

/* ── Eurostat (JSON-stat 2.0) ─────────────────────────────────────────── */
/** Codes einer Dimension in Indexreihenfolge */
function categoryCodes(dim: any): string[] {
  const index = dim?.category?.index;
  if (Array.isArray(index)) return index.map(String);
  if (isObj(index)) return Object.entries(index).sort((a, b) => Number(a[1]) - Number(b[1])).map(([k]) => k);
  // Eine Kategorie ohne Index ist erlaubt (JSON-stat), dann steht sie nur unter `label`
  const labels = dim?.category?.label;
  if (isObj(labels) && Object.keys(labels).length === 1) return Object.keys(labels);
  throw new Error('Dimension ohne Kategorien');
}

/**
 * Werte je Gebiet aus einem Eurostat-Datensatz. Alle Dimensionen außer `geo` und `time` müssen genau eine Kategorie haben
 * (die Anfrage legt Einheit und Warenkorb fest). Fehlende Zellen (dünn besetzte `value`, Status „:") zählen als fehlend.
 */
export function parseEurostat(body: any, monthly = true): { byGeo: Record<string, Parsed>; updated: number | null } {
  if (isObj(body) && Array.isArray(body.error)) throw new Error(body.error.map((e: any) => e?.label).filter(Boolean).join('; ') || 'Eurostat-Fehler');
  if (!isObj(body) || !Array.isArray(body.id) || !Array.isArray(body.size) || !isObj(body.dimension)) throw new Error('JSON-stat unvollständig (id, size, dimension)');
  const ids: string[] = body.id.map(String);
  const sizes: number[] = body.size.map(Number);
  if (ids.length !== sizes.length || !ids.includes('geo') || !ids.includes('time')) throw new Error('Dimensionen geo und time fehlen');
  const codes = ids.map((d) => categoryCodes(body.dimension[d]));
  codes.forEach((c, i) => {
    if (c.length !== sizes[i]) throw new Error(`Dimension ${ids[i]}: ${c.length} Kategorien, Größe ${sizes[i]}`);
    if (ids[i] !== 'geo' && ids[i] !== 'time' && c.length !== 1) throw new Error(`Dimension ${ids[i]} nicht eindeutig`);
  });
  const stride = sizes.map((_, i) => sizes.slice(i + 1).reduce((a, b) => a * b, 1));
  const gi = ids.indexOf('geo');
  const ti = ids.indexOf('time');
  const valueAt = (n: number): number | null => {
    const raw = Array.isArray(body.value) ? body.value[n] : isObj(body.value) ? body.value[String(n)] : undefined;
    return num(raw);
  };
  const byGeo: Record<string, Parsed> = {};
  codes[gi].forEach((geo, g) => {
    const points: Point[] = [];
    const missing: string[] = [];
    codes[ti].forEach((time, k) => {
      const t = monthly ? parseMonth(time) : parsePeriod(time);
      if (t == null) throw new Error(`Zeitraum unlesbar: ${time}`);
      const v = valueAt(g * stride[gi] + k * stride[ti]);
      if (v == null) missing.push(time);
      else points.push({ t, v, period: time });
    });
    byGeo[geo] = { points: points.sort(byTime), missing };
  });
  const updated = typeof body.updated === 'string' ? Date.parse(body.updated) : NaN;
  return { byGeo, updated: Number.isFinite(updated) ? updated : null };
}

/* ── Weltbank API v2 ──────────────────────────────────────────────────── */
export interface WorldBankRow { iso3: string; iso2: string | null; country: string; year: string; t: number; value: number | null }

/** `[meta, rows]`; Fehler meldet die API mit HTTP 200 als `[{message: [...]}]`. `rows` null heißt „keine Daten". */
export function parseWorldBank(body: any): { rows: WorldBankRow[]; page: number; pages: number; lastUpdated: number | null } {
  if (!Array.isArray(body) || !isObj(body[0])) throw new Error('Antwort ist kein [meta, daten]');
  const meta = body[0];
  if (Array.isArray(meta.message)) throw new Error(meta.message.map((m: any) => m?.value ?? m?.key).filter(Boolean).join('; ') || 'Weltbank-Fehler');
  if (body[1] != null && !Array.isArray(body[1])) throw new Error('Datenteil ist keine Liste');
  const rows: WorldBankRow[] = [];
  for (const r of (body[1] ?? []) as any[]) {
    const iso3 = text(r?.countryiso3code)?.toUpperCase() ?? '';
    const t = parsePeriod(String(r?.date ?? ''));
    if (t == null) continue;
    rows.push({ iso3, iso2: iso3ToIso2(iso3), country: text(r?.country?.value) ?? iso3, year: String(r.date), t, value: num(r?.value) });
  }
  const lu = parseDay(meta.lastupdated);
  return { rows, page: Number(meta.page) || 1, pages: Number(meta.pages) || 1, lastUpdated: lu };
}

/* ── IWF DataMapper ───────────────────────────────────────────────────── */
/** `values.INDIKATOR.LAND.Jahr`. Jahre ab `firstProjectionYear` sind Prognosen des WEO. */
export function parseImf(body: any, indicator: string, country: string, firstProjectionYear: number): Parsed {
  if (!isObj(body) || !isObj(body.values)) throw new Error('values fehlt');
  const series = body.values[indicator]?.[country];
  if (series == null) return { points: [], missing: [] };
  if (!isObj(series)) throw new Error('Reihe ist kein Objekt');
  const points: Point[] = [];
  const missing: string[] = [];
  for (const [year, raw] of Object.entries(series)) {
    const t = parsePeriod(year);
    if (t == null) continue;
    const v = num(raw);
    if (v == null) missing.push(year);
    else points.push({ t, v, period: year, ...(+year >= firstProjectionYear ? { projection: true } : {}) });
  }
  return { points: points.sort(byTime), missing };
}

/* ── Energy-Charts (Fraunhofer ISE) ───────────────────────────────────── */
const unixList = (body: any): number[] => {
  if (!Array.isArray(body?.unix_seconds)) throw new Error('unix_seconds fehlt');
  return body.unix_seconds.map((s: unknown) => {
    const n = Number(s);
    if (!Number.isFinite(n)) throw new Error('Zeitstempel unlesbar');
    return n * 1000;
  });
};

/** Day-Ahead-Preise. Werte ohne Preis in der Vergangenheit sind fehlend, in der Zukunft noch nicht veröffentlicht. */
export function parseEnergyChartsPrice(body: any, now = Date.now()): Parsed & { unit: string; license: string | null; deprecated: boolean } {
  if (!isObj(body)) throw new Error('kein Objekt');
  const times = unixList(body);
  if (!Array.isArray(body.price) || body.price.length !== times.length) throw new Error('price fehlt oder passt nicht zu unix_seconds');
  const points: Point[] = [];
  const missing: string[] = [];
  times.forEach((t, i) => {
    const v = num(body.price[i]);
    const period = periodOf(t, 'quarterhour');
    if (v != null) points.push({ t, v, period });
    else if (t <= now) missing.push(period);
  });
  return { points: points.sort(byTime), missing, unit: text(body.unit) ?? '', license: text(body.license_info), deprecated: body.deprecated === true };
}

/** Erzeugung, Last und Handel je Art; Werte in MW (Anteile in %) */
export function parseEnergyChartsPower(body: any): { times: number[]; types: Record<string, (number | null)[]>; deprecated: boolean } {
  if (!isObj(body) || !Array.isArray(body.production_types)) throw new Error('production_types fehlt');
  const times = unixList(body);
  const types: Record<string, (number | null)[]> = {};
  for (const p of body.production_types) {
    const name = text(p?.name);
    if (!name || !Array.isArray(p.data)) continue;
    if (p.data.length !== times.length) throw new Error(`${name}: Länge passt nicht zu unix_seconds`);
    types[name] = p.data.map(num);
  }
  return { times, types, deprecated: body.deprecated === true };
}

/** Ökostrom-Ampel: Anteil erneuerbarer Energien und Signal 0 (rot) bis 2 (grün) */
export function parseEnergyChartsSignal(body: any): { times: number[]; share: (number | null)[]; signal: (number | null)[]; substitute: boolean } {
  if (!isObj(body)) throw new Error('kein Objekt');
  const times = unixList(body);
  if (!Array.isArray(body.share) || !Array.isArray(body.signal) || body.share.length !== times.length || body.signal.length !== times.length) {
    throw new Error('share oder signal fehlt');
  }
  return { times, share: body.share.map(num), signal: body.signal.map(num), substitute: body.substitute === true };
}

/* ── SMARD (Bundesnetzagentur) ────────────────────────────────────────── */
/** Beginn der Dateiabschnitte (Millisekunden), aufsteigend */
export function parseSmardIndex(body: any): number[] {
  if (!isObj(body) || !Array.isArray(body.timestamps)) throw new Error('timestamps fehlt');
  const list = body.timestamps.map(Number);
  if (list.some((n: number) => !Number.isFinite(n))) throw new Error('Zeitstempel unlesbar');
  return [...list].sort((a, b) => a - b);
}

/** `series: [[ms, wert|null], …]`; leere Plätze in der Zukunft sind noch nicht veröffentlicht, in der Vergangenheit fehlend */
export function parseSmardSeries(body: any, resolution: Frequency, now = Date.now()): Parsed {
  if (!isObj(body) || !Array.isArray(body.series)) throw new Error('series fehlt');
  const points: Point[] = [];
  const missing: string[] = [];
  for (const pair of body.series) {
    if (!Array.isArray(pair) || pair.length < 2) throw new Error('Wertpaar unlesbar');
    const t = Number(pair[0]);
    if (!Number.isFinite(t)) throw new Error('Zeitstempel unlesbar');
    const v = num(pair[1]);
    const period = periodOf(t, resolution);
    if (v != null) points.push({ t, v, period });
    else if (t <= now) missing.push(period);
  }
  return { points: points.sort(byTime), missing };
}

/* ── ENTSO-E (Transparency Platform, XML) ─────────────────────────────── */
const child = (n: XmlNode | undefined, local: string) => n?.children.find((c) => c.local === local);
const children = (n: XmlNode | undefined, local: string) => n?.children.filter((c) => c.local === local) ?? [];
const textIn = (n: XmlNode | undefined, local: string) => child(n, local)?.text.trim() ?? '';

const ISO_DURATION: Record<string, number> = { PT15M: 15 * 60_000, PT30M: 30 * 60_000, PT60M: 3_600_000, P1D: 86_400_000 };

/**
 * Day-Ahead-Preise (documentType A44). Bei Kurventyp A03 lässt ENTSO-E Positionen aus, deren Wert dem vorherigen gleicht;
 * das ist die Kodierung des Formats, keine Schätzung, und wird deshalb aufgefüllt. „No matching data" ist keine Störung.
 */
export function parseEntsoePrices(body: string): Parsed & { resolution: Frequency } {
  // parseXml liefert das Wurzelelement und wirft bei leerer oder nicht lesbarer Antwort
  const root = parseXml(String(body ?? ''));
  if (root.local === 'Acknowledgement_MarketDocument') {
    const reason = child(root, 'Reason');
    const msg = textIn(reason, 'text');
    if (textIn(reason, 'code') === '999' || /no matching data/i.test(msg)) return { points: [], missing: [], resolution: 'hour' };
    throw new Error(`ENTSO-E: ${msg || textIn(reason, 'code') || 'Ablehnung'}`);
  }
  if (root.local !== 'Publication_MarketDocument') throw new Error(`unerwartetes Dokument ${root.local}`);
  const byT = new Map<number, number>();
  let step = Infinity;
  for (const ts of children(root, 'TimeSeries')) {
    const curve = textIn(ts, 'curveType') || 'A01';
    for (const period of children(ts, 'Period')) {
      const start = Date.parse(textIn(child(period, 'timeInterval'), 'start'));
      const end = Date.parse(textIn(child(period, 'timeInterval'), 'end'));
      const res = ISO_DURATION[textIn(period, 'resolution')];
      if (!Number.isFinite(start) || !Number.isFinite(end) || !res) throw new Error('Zeitintervall oder Auflösung unlesbar');
      step = Math.min(step, res);
      const pts = children(period, 'Point')
        .map((p) => ({ pos: Number(textIn(p, 'position')), v: num(textIn(p, 'price.amount')) }))
        .filter((p) => Number.isInteger(p.pos) && p.pos >= 1 && p.v != null)
        .sort((a, b) => a.pos - b.pos);
      const slots = Math.round((end - start) / res);
      for (let i = 0; i < pts.length; i++) {
        const last = curve === 'A03' ? (pts[i + 1]?.pos ?? slots + 1) - 1 : pts[i].pos;
        for (let pos = pts[i].pos; pos <= Math.min(last, slots); pos++) byT.set(start + (pos - 1) * res, pts[i].v!);
      }
    }
  }
  const resolution: Frequency = step <= 15 * 60_000 ? 'quarterhour' : 'hour';
  const points = [...byT].map(([t, v]) => ({ t, v, period: periodOf(t, resolution) })).sort(byTime);
  return { points, missing: [], resolution };
}

/* ── Twelve Data (mit Schlüssel) ──────────────────────────────────────── */
export class ProviderStatusError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}

/** `values: [{datetime, close}]`, neueste zuerst. Fehler kommen teils mit HTTP 200 als `{status: 'error', code, message}`. */
export function parseTwelveData(body: any): Parsed {
  if (isObj(body) && body.status === 'error') throw new ProviderStatusError(Number(body.code) || 0, String(body.message ?? 'Fehler'));
  if (!isObj(body) || !Array.isArray(body.values)) throw new Error('values fehlt');
  const points: Point[] = [];
  for (const r of body.values) {
    const m = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}):(\d{2})(?::\d{2})?)?$/.exec(String(r?.datetime ?? ''));
    const v = num(r?.close);
    if (!m || v == null) continue;
    const t = Date.parse(`${m[1]}T${m[2] ?? '00'}:${m[3] ?? '00'}:00Z`);
    points.push({ t, v, period: periodOf(t, m[2] ? 'hour' : 'daily') });
  }
  return { points: points.sort(byTime), missing: [] };
}

/* ── Weltbank Pink Sheet (CMO-Historical-Data-Monthly.xlsx) ───────────── */
/** Link zur Monatsdatei; der Pfad enthält eine Kennung, die sich jeden Monat ändert (Bericht D) */
export function parsePinkSheetLink(html: string): string {
  const m = /https:\/\/thedocs\.worldbank\.org\/en\/doc\/[A-Za-z0-9-]+\/related\/CMO-Historical-Data-Monthly\.xlsx/i.exec(String(html ?? ''));
  if (!m) throw new Error('Link zur Monatsdatei (CMO-Historical-Data-Monthly.xlsx) nicht gefunden');
  return m[0];
}

export interface PinkSheet {
  /** Monate aufsteigend als YYYY-MM */
  periods: string[];
  columns: { name: string; unit: string | null; values: (number | null)[] }[];
  /** „Updated on December 02, 2026" in den Kopfzeilen */
  updated: number | null;
}

const XML_ATTR = (attrs: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1] ?? null;
const colIndex = (ref: string) => {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? '';
  return [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
};
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function sharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  return [...xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) =>
    decodeEntities([...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
}

/** Zeilen eines Arbeitsblatts als Zellwerte (Text oder Zahl), ohne vollständigen XML-Baum (Blatt ist mehrere MB groß) */
function sheetRows(xml: string, strings: string[]): Map<number, Map<number, string | number>> {
  const rows = new Map<number, Map<number, string | number>>();
  for (const row of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(XML_ATTR(row[1], 'r'));
    if (!row[2] || !Number.isInteger(r)) continue;
    const cells = new Map<number, string | number>();
    for (const c of row[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = XML_ATTR(c[1], 'r');
      if (!ref || !c[2]) continue;
      const type = XML_ATTR(c[1], 't');
      const raw = /<v>([\s\S]*?)<\/v>/.exec(c[2])?.[1];
      let value: string | number | undefined;
      if (type === 's') value = raw != null ? strings[Number(raw)] : undefined;
      else if (type === 'inlineStr') value = decodeEntities([...c[2].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''));
      else if (type === 'str' || type === 'e' || type === 'b') value = raw != null ? decodeEntities(raw) : undefined;
      else value = raw != null && Number.isFinite(Number(raw)) ? Number(raw) : raw;
      if (value !== undefined && value !== '') cells.set(colIndex(ref), value);
    }
    rows.set(r, cells);
  }
  return rows;
}

/**
 * Blatt „Monthly Prices": Kopfzeile mit den Rohstoffnamen (erkannt an der Spalte „Gold"), darunter die Einheiten,
 * Datenzeilen mit Monaten wie „1960M01". Leere Zellen und „…" sind fehlende Werte.
 */
export function parsePinkSheet(files: ZipFile[]): PinkSheet {
  const file = (name: string) => files.find((f) => f.name.replace(/^\/+/, '').toLowerCase() === name.toLowerCase());
  const workbook = file('xl/workbook.xml')?.text();
  const rels = file('xl/_rels/workbook.xml.rels')?.text();
  if (!workbook || !rels) throw new Error('keine Excel-Arbeitsmappe');
  const sheet = [...workbook.matchAll(/<sheet\b([^>]*?)\/?>/g)].map((m) => m[1]).find((a) => /monthly prices/i.test(decodeEntities(XML_ATTR(a, 'name') ?? '')));
  const rid = sheet && (/\br:id="([^"]+)"/.exec(sheet)?.[1] ?? /\bid="([^"]+)"/.exec(sheet)?.[1]);
  if (!rid) throw new Error('Blatt „Monthly Prices" fehlt');
  const rel = [...rels.matchAll(/<Relationship\b([^>]*?)\/?>/g)].map((m) => m[1]).find((a) => XML_ATTR(a, 'Id') === rid);
  const target = rel && XML_ATTR(rel, 'Target');
  if (!target) throw new Error('Verweis auf das Blatt fehlt');
  const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  const xml = file(path)?.text();
  if (!xml) throw new Error(`Blattdatei ${path} fehlt`);
  const rows = sheetRows(xml, sharedStrings(file('xl/sharedStrings.xml')?.text()));

  const ordered = [...rows.keys()].sort((a, b) => a - b);
  const headRow = ordered.find((r) => [...rows.get(r)!.values()].some((v) => typeof v === 'string' && v.trim().toLowerCase() === 'gold'));
  if (headRow == null) throw new Error('Kopfzeile mit „Gold" fehlt');
  const head = rows.get(headRow)!;
  const unitRow = rows.get(headRow + 1);
  const columns = [...head].filter(([c, v]) => c > 0 && typeof v === 'string' && v.trim())
    .map(([c, v]) => {
      const u = unitRow?.get(c);
      return { col: c, name: String(v).trim(), unit: typeof u === 'string' && /^\(.*\)$/.test(u.trim()) ? u.trim() : null, values: [] as (number | null)[] };
    });
  const periods: string[] = [];
  for (const r of ordered) {
    if (r <= headRow) continue;
    const label = rows.get(r)!.get(0);
    const m = typeof label === 'string' ? /^(\d{4})M(\d{2})$/.exec(label.trim()) : null;
    if (!m) continue;
    periods.push(`${m[1]}-${m[2]}`);
    for (const c of columns) c.values.push(num(rows.get(r)!.get(c.col)));
  }
  if (!periods.length) throw new Error('keine Monatszeilen (Format „1960M01")');

  let updated: number | null = null;
  for (const r of ordered.filter((n) => n < headRow)) {
    for (const v of rows.get(r)!.values()) {
      const m = typeof v === 'string' ? /updated on\s+([a-z]+)\s+(\d{1,2}),?\s*(\d{4})/i.exec(v) : null;
      const month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
      if (m && month >= 0) updated = Date.UTC(+m[3], month, +m[2]);
    }
  }
  return { periods, columns: columns.map(({ name, unit, values }) => ({ name, unit, values })), updated };
}

const norm = (s: string) => s.toLowerCase().replace(/\*/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Spalte des Pink Sheet als Monatsreihe. `match` vergleicht mit dem bereinigten Spaltennamen (genau oder als Anfang). */
export function pinkSheetSeries(sheet: PinkSheet, match: { exact?: string; prefix?: string }): Parsed & { column: string; unit: string | null } {
  const col = sheet.columns.find((c) => (match.exact && norm(c.name) === norm(match.exact)) || (match.prefix && norm(c.name).startsWith(norm(match.prefix))));
  if (!col) throw new Error(`Spalte „${match.exact ?? match.prefix}" fehlt im Pink Sheet`);
  const points: Point[] = [];
  const missing: string[] = [];
  sheet.periods.forEach((period, i) => {
    const t = parseMonth(period)!;
    const v = col.values[i];
    if (v == null) missing.push(period);
    else points.push({ t, v, period });
  });
  // Monate vor dem Beginn einer Reihe sind keine Lücken
  const first = points[0]?.period;
  return { points: points.sort(byTime), missing: first ? missing.filter((p) => p > first) : [], column: col.name, unit: col.unit };
}

/* ── IODA ─────────────────────────────────────────────────────────────── */
function iodaData(body: any, type: string): any[] {
  if (!isObj(body)) throw new Error('kein Objekt');
  if (body.error) throw new Error(`IODA: ${typeof body.error === 'string' ? body.error : JSON.stringify(body.error).slice(0, 120)}`);
  if (body.type && body.type !== type) throw new Error(`Antworttyp ${body.type} statt ${type}`);
  if (!Array.isArray(body.data)) throw new Error('data fehlt');
  return body.data;
}

/** Störungsereignisse je Land (`location: "country/BW"`); Zeiten in Sekunden */
export function parseIodaEvents(body: any): OutageEvent[] {
  const out: OutageEvent[] = [];
  for (const e of iodaData(body, 'outages.events')) {
    const m = /^country\/([A-Za-z]{2})$/.exec(String(e?.location ?? ''));
    const start = Number(e?.start), duration = Number(e?.duration);
    if (!m || !Number.isFinite(start) || !Number.isFinite(duration) || duration < 0) continue;
    const iso2 = m[1].toUpperCase();
    out.push({
      country: iso2, name: text(e.location_name) ?? countryByIso2(iso2)?.en ?? iso2, start: start * 1000, end: (start + duration) * 1000,
      datasource: text(e.datasource) ?? 'unbekannt', method: text(e.method), score: num(e.score),
    });
  }
  return out;
}

/** Zusammenfassung je Land: Gesamtwert und Zahl der Ereignisse */
export function parseIodaSummary(body: any): { country: string; name: string; score: number | null; events: number }[] {
  return iodaData(body, 'outages.summary').flatMap((s) => {
    const code = text(s?.entity?.code)?.toUpperCase();
    if (!code || s?.entity?.type !== 'country') return [];
    return [{ country: code, name: text(s.entity.name) ?? code, score: num(s.scores?.overall), events: Number(s.event_cnt) || 0 }];
  });
}

/* ── Cloudflare Radar (mit Schlüssel) ─────────────────────────────────── */
export function parseRadarOutages(body: any): RadarOutage[] {
  if (!isObj(body)) throw new Error('kein Objekt');
  if (body.success === false) throw new Error((body.errors ?? []).map((e: any) => e?.message).filter(Boolean).join('; ') || 'Cloudflare-Fehler');
  const list = body.result?.annotations;
  if (!Array.isArray(list)) throw new Error('result.annotations fehlt');
  return list.flatMap((a: any): RadarOutage[] => {
    const start = Date.parse(String(a?.startDate ?? ''));
    const id = text(a?.id) ?? (a?.id != null ? String(a.id) : null);
    if (!id || !Number.isFinite(start)) return [];
    const end = a?.endDate ? Date.parse(String(a.endDate)) : NaN;
    const countries = (Array.isArray(a.locations) ? a.locations : []).map((c: unknown) => String(c).toUpperCase()).filter((c: string) => /^[A-Z]{2}$/.test(c));
    return [{
      id, countries, start, end: Number.isFinite(end) ? end : null, description: text(a.description),
      cause: text(a.outage?.outageCause), type: text(a.outage?.outageType), url: text(a.linkedUrl),
      asns: (Array.isArray(a.asns) ? a.asns : []).map(Number).filter(Number.isFinite),
    }];
  });
}

/* ── UN Comtrade (öffentliche Vorschau) ───────────────────────────────── */
interface ComtradeRow {
  refYear: number; flowCode: string; partnerCode: number; partner2Code: number; partnerISO: string | null; partnerDesc: string | null;
  cmdCode: string; customsCode: string; motCode: number; mosCode: string; isOriginal: boolean; value: number | null;
}

function comtradeRows(body: any): ComtradeRow[] {
  if (!isObj(body)) throw new Error('kein Objekt');
  if (!Array.isArray(body.data)) throw new Error(text(body.error) ?? text(body.message) ?? 'data fehlt');
  return body.data.map((r: any) => ({
    refYear: Number(r?.refYear), flowCode: String(r?.flowCode ?? ''), partnerCode: Number(r?.partnerCode), partner2Code: Number(r?.partner2Code ?? 0),
    partnerISO: text(r?.partnerISO), partnerDesc: text(r?.partnerDesc), cmdCode: String(r?.cmdCode ?? ''), customsCode: String(r?.customsCode ?? 'C00'),
    motCode: Number(r?.motCode ?? 0), mosCode: String(r?.mosCode ?? '0'), isOriginal: r?.isOriginalClassification !== false, value: num(r?.primaryValue),
  }));
}
/** Gesamtsummen: alle Zollverfahren, Verkehrswege und Partner zusammen */
const isTotalRow = (r: ComtradeRow) => r.partner2Code === 0 && r.customsCode === 'C00' && r.motCode === 0 && r.mosCode === '0' && r.cmdCode === 'TOTAL';

/** Jahressummen eines Landes gegenüber der Welt (Partner 0) in US-Dollar */
export function parseComtradeTotals(body: any, flow: 'X' | 'M'): Parsed {
  const rows = comtradeRows(body).filter((r) => isTotalRow(r) && r.partnerCode === 0 && r.flowCode === flow && Number.isInteger(r.refYear));
  const byYear = new Map<number, ComtradeRow>();
  for (const r of rows) {
    const prev = byYear.get(r.refYear);
    if (!prev || (!prev.isOriginal && r.isOriginal)) byYear.set(r.refYear, r);
  }
  const points: Point[] = [];
  const missing: string[] = [];
  for (const [year, r] of [...byYear].sort((a, b) => a[0] - b[0])) {
    if (r.value == null) missing.push(String(year));
    else points.push({ t: Date.UTC(year, 0, 1), v: r.value, period: String(year) });
  }
  return { points, missing };
}

/** Handelspartner eines Jahres, größte zuerst; Partner 0 (Welt) entfällt */
export function parseComtradePartners(body: any, flow: 'X' | 'M'): TradePartner[] {
  const seen = new Set<number>();
  return comtradeRows(body)
    .filter((r) => isTotalRow(r) && r.partnerCode !== 0 && r.flowCode === flow && r.value != null && Number.isInteger(r.partnerCode))
    .sort((a, b) => b.value! - a.value!)
    .filter((r) => !seen.has(r.partnerCode) && !!seen.add(r.partnerCode))
    .map((r) => ({ code: r.partnerCode, iso3: r.partnerISO, name: r.partnerDesc, valueUsd: r.value! }));
}

/* ── IMF PortWatch (ArcGIS) ───────────────────────────────────────────── */
export function arcgis(body: any): { features: any[]; more: boolean } {
  if (!isObj(body)) throw new Error('kein Objekt');
  if (isObj(body.error)) throw new Error(`ArcGIS: ${body.error.message ?? body.error.code ?? 'Fehler'}`);
  if (!Array.isArray(body.features)) throw new Error('features fehlt');
  return { features: body.features, more: body.exceededTransferLimit === true && body.features.length > 0 };
}

export function parseChokepoints(body: any): { list: Chokepoint[]; more: boolean } {
  const { features, more } = arcgis(body);
  const list = features.flatMap((f): Chokepoint[] => {
    const a = f?.attributes ?? {};
    const portId = text(a.portid), name = text(a.portname), lat = num(a.lat), lon = num(a.lon);
    if (!portId || !name || lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return [];
    return [{ portId, name, lat, lon, vesselCountTotal: num(a.vessel_count_total) }];
  });
  if (features.length && !list.length) throw new Error('keine Engpässe mit Kennung und Koordinaten');
  return { list, more };
}

/** Datum als Text (YYYY-MM-DD) oder als ArcGIS-Datum (Millisekunden) */
const arcDate = (a: any): string | null => {
  if (typeof a.date === 'string' && parseDay(a.date.slice(0, 10)) != null) return a.date.slice(0, 10);
  if (typeof a.date === 'number' && Number.isFinite(a.date)) return periodOf(a.date, 'daily');
  const y = Number(a.year), m = Number(a.month), d = Number(a.day);
  return y && m && d ? periodOf(Date.UTC(y, m - 1, d), 'daily') : null;
};

export function parseChokepointDays(body: any): { days: ChokepointDay[]; more: boolean; read: number } {
  const { features, more } = arcgis(body);
  const days = features.flatMap((f): ChokepointDay[] => {
    const a = f?.attributes ?? {};
    const date = arcDate(a), portId = text(a.portid);
    if (!date || !portId) return [];
    return [{
      date, portId, name: text(a.portname) ?? portId, nTotal: num(a.n_total), nTanker: num(a.n_tanker), nContainer: num(a.n_container),
      nDryBulk: num(a.n_dry_bulk), nGeneralCargo: num(a.n_general_cargo), nRoro: num(a.n_roro), nCargo: num(a.n_cargo), capacity: num(a.capacity),
    }];
  });
  if (features.length && !days.length) throw new Error('keine Tageswerte mit Datum und Kennung');
  return { days, more, read: features.length };
}

/** Tageswerte eines Engpasses als Reihe; Tage ohne Zeile zwischen zwei Werten sind fehlend */
export function chokepointPoints(days: ChokepointDay[], portId: string, field: 'nTotal' | 'nTanker' | 'nContainer' | 'capacity' = 'nTotal'): Parsed {
  const byDay = new Map<string, number | null>();
  for (const d of days) if (d.portId === portId) byDay.set(d.date, d[field]);
  const dates = [...byDay.keys()].sort();
  const points: Point[] = [];
  const missing: string[] = [];
  let prev: number | null = null;
  for (const date of dates) {
    const t = parseDay(date)!;
    for (let g = prev == null ? t : prev + 86_400_000; g < t; g += 86_400_000) missing.push(periodOf(g, 'daily'));
    const v = byDay.get(date);
    if (v == null) missing.push(date);
    else points.push({ t, v, period: date });
    prev = t;
  }
  return { points, missing };
}

/* ── WRI Global Power Plant Database (CSV) ────────────────────────────── */
/** Nur Summen je Land (Anforderung 07.6: Energieinfrastruktur aggregiert); einzelne Kraftwerke werden nicht übernommen. */
export function parsePowerPlants(body: string): PowerCountry[] {
  const rows = csvRows(String(body ?? ''));
  const head = rows.next().value?.map((h: string) => h.trim()) ?? [];
  const col = (name: string) => head.indexOf(name);
  const [ci, cn, cap, fuel, yr] = [col('country'), col('country_long'), col('capacity_mw'), col('primary_fuel'), col('year_of_capacity_data')];
  if (ci < 0 || cap < 0 || fuel < 0) throw new Error('Spalten country, capacity_mw oder primary_fuel fehlen');
  const by = new Map<string, PowerCountry>();
  for (const r of rows) {
    const iso3 = (r[ci] ?? '').trim().toUpperCase();
    const mw = num(r[cap]);
    if (!/^[A-Z]{3}$/.test(iso3) || mw == null || mw < 0) continue;
    let c = by.get(iso3);
    if (!c) by.set(iso3, (c = { iso3, name: (r[cn] ?? '').trim() || iso3, plants: 0, capacityMw: 0, byFuel: {}, dataYear: null }));
    const f = (r[fuel] ?? '').trim() || 'Other';
    c.plants += 1;
    c.capacityMw += mw;
    c.byFuel[f] = (c.byFuel[f] ?? 0) + mw;
    const y = yr >= 0 ? num(r[yr]) : null;
    if (y != null && (c.dataYear == null || y > c.dataYear)) c.dataYear = y;
  }
  return [...by.values()].sort((a, b) => b.capacityMw - a.capacityMw);
}

/** Kopfzeile der CSV für den Verbindungstest (Teilabruf) */
export function powerPlantColumns(body: string): string[] {
  const head = parseCsv(String(body ?? '').split('\n')[0] ?? '')[0] ?? [];
  if (!head.includes('country') || !head.includes('capacity_mw')) throw new Error('Kopfzeile der Kraftwerksliste unerwartet');
  return head;
}
