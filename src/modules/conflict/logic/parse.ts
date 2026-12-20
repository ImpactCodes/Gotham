/**
 * Leser der Konflikt- und Humanitärquellen (Bericht B, Abschnitt 3). Jeder Leser wirft bei falscher Struktur
 * („Abruf fehlgeschlagen“) und liefert bei gültiger, aber leerer Antwort eine leere Liste („keine Treffer“).
 */
import { countryToIso2, iso3ToIso2, parseCsvObjects, parseDate } from '@/core/parse';

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const opt = (v: unknown): string | null => str(v) || null;
const int = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null => {
  if (v == null || v === '' || v === '-') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const coord = (lat: unknown, lon: unknown): { lat: number; lon: number } | null => {
  const a = numOrNull(lat);
  const o = numOrNull(lon);
  return a != null && o != null && Math.abs(a) <= 90 && Math.abs(o) <= 180 && !(a === 0 && o === 0) ? { lat: a, lon: o } : null;
};

/* ── UCDP GED (Candidate-CSV und API) ─────────────────────────────────── */
export type Violence = 1 | 2 | 3;
export const VIOLENCE_LABEL: Record<Violence, { de: string; en: string }> = {
  1: { de: 'Staatlicher Konflikt', en: 'State-based conflict' },
  2: { de: 'Nichtstaatlicher Konflikt', en: 'Non-state conflict' },
  3: { de: 'Einseitige Gewalt gegen Zivilisten', en: 'One-sided violence' },
};

export interface UcdpEvent {
  id: string;
  conflictId: string; conflictName: string;
  dyadId: string; dyadName: string;
  /** dokumentierte Seiten (Regierungen, Organisationen), nie Einzelpersonen */
  sideA: string; sideB: string;
  violence: Violence;
  /** Ortsgenauigkeit nach UCDP: 1 genau … 4 Provinz, 5 unscharf, 6 nur Land, 7 internationale Gewässer */
  wherePrec: number;
  precision: 'city' | 'region' | 'country' | null;
  place: string; adm1: string; adm2: string;
  lat: number | null; lon: number | null;
  countryName: string; country: string | null; region: string;
  start: number | null; end: number | null;
  deaths: { best: number; low: number; high: number; civilians: number; a: number; b: number; unknown: number };
  sources: number;
  /** Medien, auf die UCDP sich stützt (Redaktion, Datum, Schlagzeile) */
  sourceOffices: string[]; sourceDates: string[]; sourceHeadlines: string[];
  status: string | null;   // code_status der Candidate-Daten (z. B. „Clear“)
}

/** UCDP-Ländernamen tragen alte Namen in Klammern: „DR Congo (Zaire)“ */
const UCDP_ALIASES: Record<string, string> = {
  'Ivory Coast': 'CI', 'Bosnia-Herzegovina': 'BA', 'Kingdom of eSwatini (Swaziland)': 'SZ', Congo: 'CG', 'Macedonia, FYR': 'MK',
  'United States of America': 'US', 'Yemen (North Yemen)': 'YE', 'Vietnam (North Vietnam)': 'VN', 'Russia (Soviet Union)': 'RU',
  'Serbia (Yugoslavia)': 'RS', 'DR Congo (Zaire)': 'CD', 'Myanmar (Burma)': 'MM', 'Cambodia (Kampuchea)': 'KH', 'Zimbabwe (Rhodesia)': 'ZW',
  'Madagascar (Malagasy)': 'MG', 'Turkey': 'TR', 'Kosovo': 'XK',
};
export function ucdpCountry(name: string): string | null {
  const n = name.trim();
  return UCDP_ALIASES[n] ?? countryToIso2(n) ?? countryToIso2(n.replace(/\s*\([^)]*\)\s*$/, '')) ?? null;
}

const UCDP_DATE = (s: string) => parseDate(s.replace(/\.\d+$/, '').trim().replace(' ', 'T') + (s.includes(':') ? 'Z' : ''));
const split = (s: string, sep = ';') => s.split(sep).map((x) => x.trim().replace(/^"+|"+$/g, '')).filter(Boolean);

function ucdpPrecision(p: number): UcdpEvent['precision'] {
  if (p === 1 || p === 2) return 'city';
  if (p >= 3 && p <= 5) return 'region';
  if (p === 6) return 'country';
  return null; // 7: internationale Gewässer oder Luftraum
}

/** Ein Datensatz aus CSV (Strings) oder API (Zahlen und Strings) */
export function ucdpEvent(r: Record<string, unknown>): UcdpEvent | null {
  const id = str(r.id);
  const violence = int(r.type_of_violence) as Violence;
  if (!id || ![1, 2, 3].includes(violence)) return null;
  const wherePrec = int(r.where_prec);
  const at = wherePrec >= 6 ? null : coord(r.latitude, r.longitude);
  const countryName = str(r.country);
  return {
    id, conflictId: str(r.conflict_new_id) || str(r.conflict_dset_id), conflictName: str(r.conflict_name),
    dyadId: str(r.dyad_new_id) || str(r.dyad_dset_id), dyadName: str(r.dyad_name), sideA: str(r.side_a), sideB: str(r.side_b), violence,
    wherePrec, precision: at ? ucdpPrecision(wherePrec) : wherePrec === 6 ? 'country' : null,
    place: str(r.where_coordinates) || str(r.where_description), adm1: str(r.adm_1), adm2: str(r.adm_2),
    lat: at?.lat ?? null, lon: at?.lon ?? null,
    countryName, country: ucdpCountry(countryName), region: str(r.region),
    start: UCDP_DATE(str(r.date_start)), end: UCDP_DATE(str(r.date_end)),
    deaths: {
      best: int(r.best), low: int(r.low), high: int(r.high), civilians: int(r.deaths_civilians), a: int(r.deaths_a), b: int(r.deaths_b), unknown: int(r.deaths_unknown),
    },
    sources: int(r.number_of_sources),
    sourceOffices: split(str(r.source_office)), sourceDates: split(str(r.source_date)), sourceHeadlines: split(str(r.source_headline)),
    status: opt(r.code_status),
  };
}

const UCDP_HEAD = ['id', 'type_of_violence', 'conflict_name', 'latitude', 'longitude', 'date_start', 'best'];

/** Candidate-GED als CSV (mehrzeilige Felder in Anführungszeichen) */
export function parseUcdpCsv(text: string): UcdpEvent[] {
  const rows = parseCsvObjects(text);
  const head = rows.length ? Object.keys(rows[0]) : text.split('\n', 1)[0].split(',').map((h) => h.trim());
  const missing = UCDP_HEAD.filter((h) => !head.includes(h));
  if (missing.length) throw new Error(`UCDP-CSV ohne Spalten ${missing.join(', ')}`);
  return rows.map(ucdpEvent).filter((e): e is UcdpEvent => !!e);
}

/** UCDP-API: { TotalCount, TotalPages, NextPageUrl, Result: [...] } */
export function parseUcdpApi(body: any): { events: UcdpEvent[]; total: number; next: string | null } {
  if (!Array.isArray(body?.Result)) throw new Error('UCDP-API: Result fehlt');
  return { events: body.Result.map(ucdpEvent).filter((e: UcdpEvent | null): e is UcdpEvent => !!e), total: int(body.TotalCount), next: opt(body.NextPageUrl) };
}

/** Verweise der Download-Seite auf monatliche Candidate-Dateien, neueste zuerst */
export interface UcdpFile { url: string; version: string; year: number; month: number }
export function parseUcdpDownloads(html: string): UcdpFile[] {
  const seen = new Map<string, UcdpFile>();
  for (const m of html.matchAll(/(?:https?:\/\/ucdp\.uu\.se)?\/?(?:downloads\/)?candidateged\/GEDEvent_v(\d{2})_0_(\d{1,2})\.csv/gi)) {
    const year = 2000 + Number(m[1]);
    const month = Number(m[2]);
    if (month < 1 || month > 12) continue;
    const url = `https://ucdp.uu.se/downloads/candidateged/GEDEvent_v${m[1]}_0_${m[2]}.csv`;
    seen.set(url, { url, version: `${m[1]}.0.${m[2]}`, year, month });
  }
  return [...seen.values()].sort((a, b) => b.year - a.year || b.month - a.month);
}
/** Erwartete Datei eines Monats, falls die Download-Seite nicht lesbar ist */
export const ucdpFileFor = (year: number, month: number): UcdpFile => {
  const yy = String(year - 2000).padStart(2, '0');
  return { url: `https://ucdp.uu.se/downloads/candidateged/GEDEvent_v${yy}_0_${month}.csv`, version: `${yy}.0.${month}`, year, month };
};

/* ── Wikidata ─────────────────────────────────────────────────────────── */
export interface WikidataParty { qid: string | null; name: string; iso2: string | null }
export interface WikidataConflict {
  qid: string; name: string; description: string | null;
  start: number | null;
  lat: number | null; lon: number | null;
  /** Länder laut P17 (ISO alpha-2) */
  countries: string[];
  /** Teilnehmer laut P710, ohne Personen */
  parties: WikidataParty[];
  enwiki: string | null; dewiki: string | null;
}

const qidOf = (uri: string): string | null => /\/(Q\d+)$/.exec(uri)?.[1] ?? null;
const wikiTitle = (url: string | null): string | null => {
  if (!url) return null;
  const m = /\/wiki\/(.+)$/.exec(url);
  try {
    return m ? decodeURIComponent(m[1]).replace(/_/g, ' ') : null;
  } catch {
    return null;
  }
};
const point = (wkt: string | null): { lat: number; lon: number } | null => {
  const m = wkt && /^Point\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)$/i.exec(wkt.trim());
  return m ? coord(m[2], m[1]) : null;
};

/**
 * SPARQL-Ergebnis zu Konflikten (oder Missionen). Versteht die ungruppierte Form der Probe (eine Zeile je Teilnehmer,
 * `partLabel`) und die gruppierte Form der App (`parts` = „uri~Name~ISO|…“, `countries` = „DE|FR“).
 */
export function parseWikidataConflicts(body: any, entityVar = 'c'): WikidataConflict[] {
  const rows = body?.results?.bindings;
  if (!Array.isArray(rows)) throw new Error('SPARQL: results.bindings fehlt');
  const val = (r: any, k: string): string | null => (typeof r?.[k]?.value === 'string' && r[k].value.trim() ? r[k].value.trim() : null);
  const byId = new Map<string, WikidataConflict>();
  for (const r of rows) {
    const qid = qidOf(val(r, entityVar) ?? '');
    if (!qid) continue;
    let c = byId.get(qid);
    if (!c) {
      const label = val(r, `${entityVar}Label`);
      const at = point(val(r, 'coord'));
      c = {
        qid, name: label && label !== qid ? label : qid, description: val(r, `${entityVar}Description`), start: parseDate(val(r, 'start')),
        lat: at?.lat ?? null, lon: at?.lon ?? null, countries: [], parties: [], enwiki: wikiTitle(val(r, 'enwiki')), dewiki: wikiTitle(val(r, 'dewiki')),
      };
      byId.set(qid, c);
    }
    if (c.lat == null) {
      const at = point(val(r, 'coord'));
      if (at) Object.assign(c, at);
    }
    const start = parseDate(val(r, 'start'));
    if (start != null && (c.start == null || start < c.start)) c.start = start;
    for (const iso of [...(val(r, 'countries')?.split('|') ?? []), val(r, 'countryIso')]) {
      const code = iso?.trim().toUpperCase();
      if (code && /^[A-Z]{2}$/.test(code) && !c.countries.includes(code)) c.countries.push(code);
    }
    const parties: WikidataParty[] = [];
    const single = val(r, 'partLabel');
    if (single) parties.push({ qid: qidOf(val(r, 'part') ?? ''), name: single, iso2: val(r, 'partIso')?.toUpperCase() ?? null });
    for (const entry of val(r, 'parts')?.split('|') ?? []) {
      const [uri = '', name = '', iso = ''] = entry.split('~');
      if (name.trim()) parties.push({ qid: qidOf(uri.trim()), name: name.trim(), iso2: iso.trim().toUpperCase() || null });
    }
    for (const p of parties) {
      if (p.qid && p.name === p.qid) continue; // ohne Bezeichnung
      if (!c.parties.some((x) => (x.qid && x.qid === p.qid) || x.name === p.name)) c.parties.push(p);
    }
  }
  return [...byId.values()];
}

/* ── Wikipedia ────────────────────────────────────────────────────────── */
export interface WikiSummary { title: string; extract: string; description: string | null; revisedAt: number | null; url: string | null; qid: string | null; lang: string }
export function parseWikiSummary(body: any, lang: string): WikiSummary {
  if (typeof body?.title !== 'string') throw new Error('Wikipedia: title fehlt');
  return {
    title: body.title, extract: str(body.extract), description: opt(body.description), revisedAt: parseDate(str(body.timestamp)),
    url: opt(body.content_urls?.desktop?.page), qid: opt(body.wikibase_item), lang,
  };
}

/* ── UNHCR ────────────────────────────────────────────────────────────── */
export interface DisplacementFigure {
  /** Herkunftsland */
  iso3: string; iso2: string | null; name: string;
  year: number;
  refugees: number | null; asylumSeekers: number | null; idps: number | null; returnedRefugees: number | null; returnedIdps: number | null;
  stateless: number | null; otherInNeed: number | null;
}
export function parseUnhcr(body: any): { items: DisplacementFigure[]; page: number; maxPages: number } {
  if (!Array.isArray(body?.items)) throw new Error('UNHCR: items fehlt');
  const items: DisplacementFigure[] = [];
  for (const r of body.items) {
    const iso3 = str(r.coo_iso) || str(r.coo);
    const year = int(r.year);
    if (!/^[A-Z]{3}$/.test(iso3) || !year) continue;
    items.push({
      iso3, iso2: iso3ToIso2(iso3), name: str(r.coo_name), year,
      refugees: numOrNull(r.refugees), asylumSeekers: numOrNull(r.asylum_seekers), idps: numOrNull(r.idps),
      returnedRefugees: numOrNull(r.returned_refugees), returnedIdps: numOrNull(r.returned_idps), stateless: numOrNull(r.stateless), otherInNeed: numOrNull(r.oip),
    });
  }
  return { items, page: int(body.page) || 1, maxPages: int(body.maxPages) || 1 };
}

/* ── HDX (CKAN) ───────────────────────────────────────────────────────── */
/** CKAN schreibt UTC ohne Zonenangabe und mit Mikrosekunden */
const ckanTime = (s: string) => parseDate(/T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(s) ? `${s}Z` : s);
export interface HdxDataset { name: string; title: string; organization: string | null; license: string | null; modifiedAt: number | null; period: string | null; url: string }
export function parseHdxSearch(body: any): { total: number; datasets: HdxDataset[] } {
  if (body?.success !== true || !Array.isArray(body?.result?.results)) throw new Error('HDX: result.results fehlt');
  return {
    total: int(body.result.count),
    datasets: body.result.results.flatMap((p: any) => {
      const name = str(p?.name);
      if (!name) return [];
      return [{
        name, title: str(p.title) || name, organization: opt(p.organization?.title), license: opt(p.license_title) ?? opt(p.license_id),
        modifiedAt: ckanTime(str(p.last_modified) || str(p.metadata_modified)), period: opt(p.dataset_date), url: `https://data.humdata.org/dataset/${encodeURIComponent(name)}`,
      }];
    }),
  };
}

/* ── ReliefWeb (nur mit Appname) ──────────────────────────────────────── */
export interface ReliefReport { id: string; title: string; url: string | null; publishedAt: number | null; sources: string[]; country: string | null; format: string | null }
export interface ReliefDisaster { id: string; name: string; status: string | null; types: string[]; countries: string[]; primary: string | null; lat: number | null; lon: number | null; createdAt: number | null; glide: string | null; url: string | null }

const rwData = (body: any): any[] => {
  if (!Array.isArray(body?.data)) throw new Error('ReliefWeb: data fehlt');
  return body.data;
};
export function parseReliefReports(body: any): ReliefReport[] {
  return rwData(body).flatMap((d) => {
    const f = d?.fields ?? {};
    const id = str(d?.id) || str(f.id);
    if (!id || !str(f.title)) return [];
    return [{
      id, title: str(f.title), url: opt(f.url_alias) ?? opt(f.url) ?? opt(d.href), publishedAt: parseDate(str(f.date?.created) || str(f.date?.original)),
      sources: (Array.isArray(f.source) ? f.source : []).map((s: any) => str(s?.shortname) || str(s?.name)).filter(Boolean),
      country: iso3ToIso2(str(f.primary_country?.iso3).toUpperCase()), format: opt((Array.isArray(f.format) ? f.format[0] : f.format)?.name),
    }];
  });
}
export function parseReliefDisasters(body: any): ReliefDisaster[] {
  return rwData(body).flatMap((d) => {
    const f = d?.fields ?? {};
    const id = str(d?.id) || str(f.id);
    if (!id || !str(f.name)) return [];
    const countries = (Array.isArray(f.country) ? f.country : []).map((c: any) => iso3ToIso2(str(c?.iso3).toUpperCase())).filter((c: string | null): c is string => !!c);
    const primary = iso3ToIso2(str(f.primary_country?.iso3).toUpperCase());
    const at = coord(f.primary_country?.location?.lat, f.primary_country?.location?.lon);
    return [{
      id, name: str(f.name), status: opt(f.status), types: (Array.isArray(f.type) ? f.type : []).map((t: any) => str(t?.name)).filter(Boolean),
      countries, primary, lat: at?.lat ?? null, lon: at?.lon ?? null, createdAt: parseDate(str(f.date?.created) || str(f.date?.event)), glide: opt(f.glide),
      url: opt(f.url_alias) ?? opt(f.url),
    }];
  });
}

/* ── ACLED (nur mit Zugang) ───────────────────────────────────────────── */
/** Ohne Akteursnamen und Notizen: Sie können Einzelpersonen nennen (Anforderung 12). */
export interface AcledEvent {
  id: string; date: number | null; day: string;
  eventType: string; subEventType: string;
  country: string | null; countryName: string; admin1: string; location: string;
  lat: number | null; lon: number | null;
  /** 1 Ort, 2 Umgebung, 3 Provinz */
  geoPrecision: number;
  fatalities: number; sourceScale: string | null; updatedAt: number | null;
}
export function parseAcled(body: any): AcledEvent[] {
  const list = Array.isArray(body?.data) ? body.data : null;
  if (!list) throw new Error(body?.error ? `ACLED: ${str(body.error?.message ?? body.error)}` : 'ACLED: data fehlt');
  return list.flatMap((r: any) => {
    const id = str(r?.event_id_cnty);
    const day = str(r?.event_date);
    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return [];
    const at = coord(r.latitude, r.longitude);
    return [{
      id, date: parseDate(day), day, eventType: str(r.event_type), subEventType: str(r.sub_event_type),
      country: countryToIso2(str(r.country)), countryName: str(r.country), admin1: str(r.admin1), location: str(r.location),
      lat: at?.lat ?? null, lon: at?.lon ?? null, geoPrecision: int(r.geo_precision) || 3, fatalities: int(r.fatalities),
      sourceScale: opt(r.source_scale), updatedAt: numOrNull(r.timestamp) != null ? int(r.timestamp) * 1000 : null,
    }];
  });
}
