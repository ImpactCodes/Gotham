/**
 * Lesen der Registerantworten (Bericht D, Abschnitt 5): Wikidata, Wikipedia, GLEIF, GovData, data.europa.eu, TED, OpenCorporates.
 * Jede Funktion wirft bei falscher Struktur (unbrauchbare Antwort) und liefert bei leerer Trefferliste eine leere Liste.
 * Inhalte der Register sind Daten: Sie werden als Text übernommen und nie ausgeführt oder als Anweisung gelesen.
 */

const obj = (v: unknown): Record<string, any> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : null);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** ISO-Zeit als Epoch-Millisekunden; null bei allem, was kein Datum ist */
export function isoTime(v: unknown): number | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  const t = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(v) || !v.includes('T') ? v : `${v}Z`);
  return Number.isFinite(t) ? t : null;
}

/* ── Wikidata ─────────────────────────────────────────────────────────── */
export const isWikidataId = (id: string) => /^Q[1-9]\d{0,11}$/.test(id);

export interface WikidataCandidate { id: string; label: string; description: string | null; url: string; matchedAs: string | null }

/** Antwort von `wbsearchentities` */
export function parseWikidataSearch(body: unknown): WikidataCandidate[] {
  const b = obj(body);
  if (b?.error) throw new Error(`Wikidata meldet: ${text(b.error.info) ?? text(b.error.code) ?? 'Fehler'}`);
  if (!b || !Array.isArray(b.search)) throw new Error('search fehlt');
  return b.search.flatMap((s: unknown): WikidataCandidate[] => {
    const e = obj(s);
    const id = text(e?.id);
    if (!e || !id || !isWikidataId(id)) return [];
    return [{
      id, label: text(e.label) ?? text(e.display?.label?.value) ?? id, description: text(e.description) ?? text(e.display?.description?.value),
      url: `https://www.wikidata.org/wiki/${id}`, matchedAs: e.match?.type === 'alias' ? text(e.match?.text) : null,
    }];
  });
}

export interface WikidataQualifiers { from: number | null; to: number | null; pointInTime: number | null }
export type WikidataValue =
  | { kind: 'item'; id: string }
  | { kind: 'string'; value: string }
  | { kind: 'time'; iso: string; at: number | null; precision: number }
  | { kind: 'quantity'; amount: string; unit: string | null }
  | { kind: 'coordinate'; lat: number; lon: number }
  | { kind: 'text'; value: string; lang: string };
export interface WikidataStatement {
  property: string;
  value: WikidataValue;
  rank: 'preferred' | 'normal' | 'deprecated';
  qualifiers: WikidataQualifiers;
  /** Zahl der Einzelnachweise an der Aussage; 0 = in Wikidata unbelegt */
  references: number;
  /** Kennung der Aussage in Wikidata */
  statementId: string | null;
}
export interface WikidataEntity {
  id: string;
  labels: Record<string, string>;
  descriptions: Record<string, string>;
  aliases: Record<string, string[]>;
  statements: WikidataStatement[];
  /** Artikel je Wiki, z. B. dewiki → Titel */
  sitelinks: Record<string, string>;
  /** Stand des Eintrags (Zeit der letzten Bearbeitung in Wikidata) und Versionsnummer */
  modifiedAt: number | null; revision: number | null;
  url: string;
}

/** Wikidata-Zeit („+1847-10-01T00:00:00Z“, Genauigkeit 9 = Jahr, 10 = Monat, 11 = Tag). Daten vor unserer Zeitrechnung ergeben keinen Zeitpunkt. */
export function wikidataTime(raw: unknown, precision = 11): { iso: string; at: number | null } | null {
  const m = typeof raw === 'string' ? /^([+-])(\d{1,16})-(\d{2})-(\d{2})T/.exec(raw) : null;
  if (!m) return null;
  const year = m[2].replace(/^0+(?=\d{4})/, '').padStart(4, '0');
  const month = precision >= 10 && m[3] !== '00' ? m[3] : null;
  const day = precision >= 11 && month && m[4] !== '00' ? m[4] : null;
  const iso = `${m[1] === '-' ? '-' : ''}${year}${month ? `-${month}` : ''}${day ? `-${day}` : ''}`;
  if (m[1] === '-' || year.length > 4) return { iso, at: null };
  const at = Date.UTC(Number(year), Number(month ?? '01') - 1, Number(day ?? '01'));
  return { iso, at: Number.isFinite(at) ? at : null };
}

function snakValue(snak: unknown): WikidataValue | null {
  const s = obj(snak);
  if (!s || s.snaktype !== 'value') return null;
  const dv = obj(s.datavalue);
  const v = dv?.value;
  switch (dv?.type) {
    case 'wikibase-entityid': {
      const id = text(v?.id) ?? (typeof v?.['numeric-id'] === 'number' ? `Q${v['numeric-id']}` : null);
      return id && isWikidataId(id) ? { kind: 'item', id } : null;
    }
    case 'string': return text(v) ? { kind: 'string', value: text(v)! } : null;
    case 'time': {
      const precision = typeof v?.precision === 'number' ? v.precision : 11;
      const t = wikidataTime(v?.time, precision);
      return t ? { kind: 'time', iso: t.iso, at: t.at, precision } : null;
    }
    case 'quantity': {
      const amount = text(v?.amount);
      const unit = text(v?.unit);
      return amount ? { kind: 'quantity', amount: amount.replace(/^\+/, ''), unit: unit && unit !== '1' ? unit.replace(/^https?:\/\/www\.wikidata\.org\/entity\//, '') : null } : null;
    }
    case 'globecoordinate':
      return typeof v?.latitude === 'number' && typeof v?.longitude === 'number' && Math.abs(v.latitude) <= 90 && Math.abs(v.longitude) <= 180
        ? { kind: 'coordinate', lat: v.latitude, lon: v.longitude } : null;
    case 'monolingualtext': return text(v?.text) ? { kind: 'text', value: text(v.text)!, lang: text(v?.language) ?? '' } : null;
    default: return null;
  }
}

function qualifierTime(qualifiers: unknown, property: string): number | null {
  const list = obj(qualifiers)?.[property];
  if (!Array.isArray(list)) return null;
  for (const q of list) {
    const v = snakValue(q);
    if (v?.kind === 'time' && v.at != null) return v.at;
  }
  return null;
}

const byLang = <T>(v: unknown, pick: (x: any) => T | null): Record<string, T> =>
  Object.fromEntries(Object.entries(obj(v) ?? {}).flatMap(([lang, x]) => { const p = pick(x); return p == null ? [] : [[lang, p]]; }));

/**
 * Antwort von `wbgetentities`. Liefert die gefundenen Einträge; ein unbekannter Eintrag fehlt in der Liste (keine Treffer),
 * als veraltet markierte Aussagen (`deprecated`) bleiben mit ihrem Rang erhalten und werden vom Import nicht übernommen.
 */
export function parseWikidataEntities(body: unknown): WikidataEntity[] {
  const b = obj(body);
  if (b?.error) {
    if (b.error.code === 'no-such-entity') return [];
    throw new Error(`Wikidata meldet: ${text(b.error.info) ?? text(b.error.code) ?? 'Fehler'}`);
  }
  const entities = obj(b?.entities);
  if (!entities) throw new Error('entities fehlt');
  const out: WikidataEntity[] = [];
  for (const raw of Object.values(entities)) {
    const e = obj(raw);
    const id = text(e?.id);
    if (!e || !id || !isWikidataId(id) || 'missing' in e) continue;
    const statements: WikidataStatement[] = [];
    for (const [property, list] of Object.entries(obj(e.claims) ?? {})) {
      if (!/^P\d+$/.test(property) || !Array.isArray(list)) continue;
      for (const c of list) {
        const claim = obj(c);
        const value = snakValue(claim?.mainsnak);
        if (!claim || !value) continue;
        statements.push({
          property, value,
          rank: claim.rank === 'preferred' || claim.rank === 'deprecated' ? claim.rank : 'normal',
          qualifiers: { from: qualifierTime(claim.qualifiers, 'P580'), to: qualifierTime(claim.qualifiers, 'P582'), pointInTime: qualifierTime(claim.qualifiers, 'P585') },
          references: Array.isArray(claim.references) ? claim.references.length : 0,
          statementId: text(claim.id),
        });
      }
    }
    out.push({
      id,
      labels: byLang(e.labels, (x) => text(x?.value)),
      descriptions: byLang(e.descriptions, (x) => text(x?.value)),
      aliases: byLang(e.aliases, (x) => (Array.isArray(x) ? x.flatMap((a) => (text(a?.value) ? [text(a.value)!] : [])) : null)),
      statements,
      sitelinks: byLang(e.sitelinks, (x) => text(x?.title)),
      modifiedAt: isoTime(e.modified), revision: typeof e.lastrevid === 'number' ? e.lastrevid : null,
      url: `https://www.wikidata.org/wiki/${id}`,
    });
  }
  return out;
}

/* ── Wikipedia ────────────────────────────────────────────────────────── */
export interface WikipediaSummary {
  lang: 'de' | 'en';
  title: string;
  description: string | null;
  /** Einleitung des Artikels als reiner Text */
  extract: string;
  url: string;
  wikidataId: string | null;
  /** Stand des Artikels */
  revisedAt: number | null;
  /** Begriffsklärungsseite: nennt mehrere Bedeutungen und beschreibt kein einzelnes Objekt */
  disambiguation: boolean;
}

/** Antwort von `/api/rest_v1/page/summary/{Titel}` */
export function parseWikipediaSummary(body: unknown, lang: 'de' | 'en'): WikipediaSummary {
  const b = obj(body);
  const title = text(b?.title);
  if (!b || !title || typeof b.extract !== 'string') throw new Error('title oder extract fehlt');
  const page = text(b.content_urls?.desktop?.page);
  const wikidataId = text(b.wikibase_item);
  return {
    lang, title, description: text(b.description), extract: b.extract.trim(),
    url: page && /^https:\/\/(de|en)\.wikipedia\.org\//.test(page) ? page : `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
    wikidataId: wikidataId && isWikidataId(wikidataId) ? wikidataId : null,
    revisedAt: isoTime(b.timestamp), disambiguation: b.type === 'disambiguation',
  };
}

/* ── GLEIF ────────────────────────────────────────────────────────────── */
/** LEI nach ISO 17442: 18 Zeichen und zwei Prüfziffern (Modulo 97-10) */
export function isLei(value: string): boolean {
  if (!/^[A-Z0-9]{18}\d{2}$/.test(value)) return false;
  let rest = 0;
  for (const ch of value) {
    const digits = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest === 1;
}

export interface GleifAddress { lines: string[]; city: string | null; region: string | null; country: string | null; postalCode: string | null }
export interface GleifRecord {
  lei: string;
  legalName: string; legalNameLang: string | null;
  otherNames: string[];
  legalAddress: GleifAddress | null; headquartersAddress: GleifAddress | null;
  jurisdiction: string | null;
  /** Kennung der Rechtsform nach ISO 20275 (ELF-Code), nicht ihr Name */
  legalFormCode: string | null;
  /** Registernummer beim Register `registeredAt`, z. B. „HRB 6684“ */
  registeredAs: string | null; registeredAt: string | null;
  category: string | null;
  /** ACTIVE | INACTIVE … */
  entityStatus: string | null;
  createdAt: number | null;
  /** ISSUED | LAPSED | RETIRED … */
  registrationStatus: string | null;
  initialRegistrationAt: number | null;
  /** Stand des Datensatzes bei GLEIF */
  lastUpdateAt: number | null;
  nextRenewalAt: number | null;
  corroborationLevel: string | null;
  bic: string[];
  /** Es gibt laut Datensatz eine Mutter; null = der Datensatz sagt dazu nichts */
  hasDirectParent: boolean | null; hasUltimateParent: boolean | null;
  url: string;
  /** unveränderter Datensatz für die Ablage als Beleg */
  raw: unknown;
}

function gleifAddress(v: unknown): GleifAddress | null {
  const a = obj(v);
  if (!a) return null;
  const lines = Array.isArray(a.addressLines) ? a.addressLines.flatMap((l: unknown) => (text(l) ? [text(l)!] : [])) : [];
  const out = { lines, city: text(a.city), region: text(a.region), country: text(a.country)?.toUpperCase() ?? null, postalCode: text(a.postalCode) };
  return lines.length || out.city || out.country ? out : null;
}
const names = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap((n) => (text(obj(n)?.name) ? [text(n.name)!] : [])) : []);

function gleifRecord(raw: unknown): GleifRecord | null {
  const r = obj(raw);
  const a = obj(r?.attributes);
  const entity = obj(a?.entity);
  const lei = text(a?.lei) ?? text(r?.id);
  const legalName = text(entity?.legalName?.name);
  if (!r || !a || !entity || !lei || !legalName || !/^[A-Z0-9]{20}$/.test(lei)) return null;
  const reg = obj(a.registration) ?? {};
  const parent = (key: string): boolean | null => {
    const links = obj(obj(r.relationships)?.[key])?.links;
    return !obj(links) ? null : typeof links.related === 'string';
  };
  return {
    lei, legalName, legalNameLang: text(entity.legalName?.language),
    otherNames: [...new Set([...names(entity.otherNames), ...names(entity.transliteratedOtherNames)])],
    legalAddress: gleifAddress(entity.legalAddress), headquartersAddress: gleifAddress(entity.headquartersAddress),
    jurisdiction: text(entity.jurisdiction), legalFormCode: text(entity.legalForm?.id),
    registeredAs: text(entity.registeredAs), registeredAt: text(entity.registeredAt?.id),
    category: text(entity.category), entityStatus: text(entity.status), createdAt: isoTime(entity.creationDate),
    registrationStatus: text(reg.status), initialRegistrationAt: isoTime(reg.initialRegistrationDate), lastUpdateAt: isoTime(reg.lastUpdateDate),
    nextRenewalAt: isoTime(reg.nextRenewalDate), corroborationLevel: text(reg.corroborationLevel),
    bic: Array.isArray(a.bic) ? a.bic.flatMap((x: unknown) => (text(x) ? [text(x)!] : [])) : [],
    hasDirectParent: parent('direct-parent'), hasUltimateParent: parent('ultimate-parent'),
    // Adresse des Datensatzes selbst (so in `links.self` der Antwort): führt genau zu dem, was importiert wurde
    url: `https://api.gleif.org/api/v1/lei-records/${lei}`,
    raw,
  };
}

export interface GleifList { records: GleifRecord[]; total: number | null; goldenCopyAt: number | null }

/** Antwort von `/lei-records` (Liste) oder `/lei-records/{LEI}` (ein Datensatz). Unlesbare Einträge einer Liste entfallen. */
export function parseGleif(body: unknown): GleifList {
  const b = obj(body);
  if (!b || !('data' in b)) throw new Error('data fehlt');
  const list = Array.isArray(b.data) ? b.data : b.data == null ? [] : [b.data];
  const records = list.flatMap((r) => { const p = gleifRecord(r); return p ? [p] : []; });
  if (list.length && !records.length) throw new Error('kein lesbarer LEI-Datensatz');
  const total = b.meta?.pagination?.total;
  return { records, total: typeof total === 'number' ? total : null, goldenCopyAt: isoTime(b.meta?.goldenCopy?.publishDate) };
}

/* ── Kataloge: GovData, data.europa.eu ────────────────────────────────── */
export interface CatalogDataset {
  id: string; title: string; description: string | null; publisher: string | null;
  /** Lizenz des Datensatzes; null = der Katalog nennt keine */
  license: string | null;
  modifiedAt: number | null; url: string;
}
export interface CatalogResult { total: number; datasets: CatalogDataset[] }

/** Antwort von CKAN `package_search` (GovData) */
export function parseGovData(body: unknown): CatalogResult {
  const b = obj(body);
  const result = obj(b?.result);
  if (!b || b.success !== true || !result || !Array.isArray(result.results)) throw new Error('result.results fehlt');
  const datasets = result.results.flatMap((d: unknown): CatalogDataset[] => {
    const p = obj(d);
    const name = text(p?.name);
    if (!p || !name) return [];
    return [{
      id: name, title: text(p.title) ?? name, description: text(p.notes),
      publisher: text(p.organization?.title) ?? text(p.author) ?? text(p.maintainer),
      license: text(p.license_title) ?? text(p.license_id),
      modifiedAt: isoTime(p.metadata_modified), url: `https://ckan.govdata.de/api/3/action/package_show?id=${encodeURIComponent(name)}`,
    }];
  });
  return { total: typeof result.count === 'number' ? result.count : datasets.length, datasets };
}

const pickLang = (v: unknown): string | null => {
  if (typeof v === 'string') return text(v);
  const o = obj(v);
  return o ? text(o.de) ?? text(o.en) ?? text(Object.values(o).find((x) => text(x))) : null;
};

/** Antwort der Suche von data.europa.eu (`/api/hub/search/search`); Titel und Beschreibung bevorzugt deutsch, sonst englisch */
export function parseEuropaData(body: unknown): CatalogResult {
  const result = obj(obj(body)?.result);
  if (!result || !Array.isArray(result.results)) throw new Error('result.results fehlt');
  const datasets = result.results.flatMap((d: unknown): CatalogDataset[] => {
    const p = obj(d);
    const id = text(p?.id);
    if (!p || !id) return [];
    const licenses = Array.isArray(p.distributions) ? p.distributions.map((x: unknown) => pickLang(obj(x)?.license?.label) ?? text(obj(x)?.license?.id)).filter(Boolean) : [];
    return [{
      id, title: pickLang(p.title) ?? id, description: pickLang(p.description),
      publisher: pickLang(p.publisher?.name) ?? pickLang(p.catalog?.title),
      license: licenses.length ? [...new Set(licenses)].join(', ') : null,
      modifiedAt: isoTime(p.modified) ?? isoTime(p.issued), url: `https://data.europa.eu/data/datasets/${encodeURIComponent(id)}`,
    }];
  });
  return { total: typeof result.count === 'number' ? result.count : datasets.length, datasets };
}

/* ── TED ──────────────────────────────────────────────────────────────── */
export interface TedNotice {
  /** Veröffentlichungsnummer, z. B. „831829-2026“ */
  id: string;
  title: string | null; titleLang: string | null;
  buyers: string[];
  publishedAt: number | null;
  url: string;
}
export interface TedResult { total: number; notices: TedNotice[]; timedOut: boolean }

/** TED schreibt das Datum als „2026-12-01+01:00“ (Tag mit Zeitzone, ohne Uhrzeit). */
function tedDate(v: unknown): number | null {
  const m = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2})(Z|[+-]\d{2}:\d{2})?/.exec(v) : null;
  if (!m) return null;
  const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00${m[4] ?? 'Z'}`);
  return Number.isFinite(t) ? t : null;
}

/** Antwort von `POST /v3/notices/search`. Titel bevorzugt deutsch, sonst englisch, sonst die erste Sprache. */
export function parseTed(body: unknown): TedResult {
  const b = obj(body);
  if (!b || !Array.isArray(b.notices)) throw new Error('notices fehlt');
  const notices = b.notices.flatMap((n: unknown): TedNotice[] => {
    const p = obj(n);
    const id = text(p?.['publication-number']);
    if (!p || !id || !/^\d{1,8}-\d{4}$/.test(id)) return [];
    const titles = obj(p['notice-title']) ?? {};
    const lang = ['deu', 'eng'].find((l) => text(titles[l])) ?? Object.keys(titles).find((l) => text(titles[l])) ?? null;
    const buyers = Object.values(obj(p['buyer-name']) ?? {}).flatMap((x) => (Array.isArray(x) ? x : [x])).flatMap((x) => (text(x) ? [text(x)!] : []));
    return [{
      id, title: lang ? text(titles[lang]) : null, titleLang: lang, buyers: [...new Set(buyers)],
      publishedAt: tedDate(p['publication-date']), url: `https://ted.europa.eu/de/notice/-/detail/${id}`,
    }];
  });
  return { total: typeof b.totalNoticeCount === 'number' ? b.totalNoticeCount : notices.length, notices, timedOut: b.timedOut === true };
}

/* ── OpenCorporates (nur mit Schlüssel) ───────────────────────────────── */
export interface OpenCorporatesCompany {
  name: string; companyNumber: string; jurisdiction: string;
  status: string | null; incorporatedAt: number | null; url: string | null;
}

/** Antwort von `/v0.4/companies/search` laut Dokumentation des Anbieters; ohne Schlüssel nie live gesehen. */
export function parseOpenCorporates(body: unknown): { total: number; companies: OpenCorporatesCompany[] } {
  const results = obj(obj(body)?.results);
  if (!results || !Array.isArray(results.companies)) throw new Error('results.companies fehlt');
  const companies = results.companies.flatMap((c: unknown): OpenCorporatesCompany[] => {
    const p = obj(obj(c)?.company);
    const name = text(p?.name);
    const companyNumber = text(p?.company_number);
    const jurisdiction = text(p?.jurisdiction_code);
    if (!p || !name || !companyNumber || !jurisdiction) return [];
    const url = text(p.opencorporates_url);
    return [{
      name, companyNumber, jurisdiction, status: text(p.current_status), incorporatedAt: isoTime(p.incorporation_date),
      url: url && url.startsWith('https://opencorporates.com/') ? url : null,
    }];
  });
  return { total: typeof results.total_count === 'number' ? results.total_count : companies.length, companies };
}
