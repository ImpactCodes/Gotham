/**
 * Register und Kataloge (Bericht D, Abschnitt 5): Wikidata (Suche, Eintrag), Wikipedia-Zusammenfassung, GLEIF (LEI),
 * GovData, data.europa.eu, TED. OpenCorporates nur mit Schlüssel. Bundestag (DIP) und Lobbyregister stehen mit Grund als
 * nicht nutzbar am Ende.
 *
 * Abgrenzung zu `conflict.source.ts` (S-GEO): Dort fragt `conflict-wikidata` den SPARQL-Dienst `query.wikidata.org` ab und
 * `conflict-wikipedia` holt den Hintergrund einer Konfliktakte. Hier nutzt `wikidata` nur die Wikibase-API auf
 * `www.wikidata.org` (Suche und einzelne Einträge für Objektakten), `wikipedia` die Zusammenfassung zu einem Objekt.
 * SPARQL wird hier nicht verwendet.
 */
import { tr } from '@/core/i18n';
import { fetchSource, SourceError, type SourceResult } from '@/core/source';
import type { Bi, SourceDef } from '@/core/types';
import {
  isLei, isWikidataId, parseEuropaData, parseGleif, parseGovData, parseOpenCorporates, parseTed, parseWikidataEntities, parseWikidataSearch, parseWikipediaSummary,
  type CatalogResult, type GleifList, type GleifRecord, type OpenCorporatesCompany, type TedResult, type WikidataCandidate, type WikidataEntity, type WikipediaSummary,
} from '@/modules/objects/logic/registers';

const DAY = 86_400;
const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const GLEIF_API = 'https://api.gleif.org/api/v1';
const GOVDATA_API = 'https://ckan.govdata.de/api/3/action/package_search';
const EUROPA_API = 'https://data.europa.eu/api/hub/search/search';
const TED_API = 'https://api.ted.europa.eu/v3/notices/search';
const OPENCORPORATES_API = 'https://api.opencorporates.com/v0.4/companies/search';

const query = (params: [string, string | number][]) =>
  params.map(([k, v]) => `${encodeURIComponent(k)}=${String(v).startsWith('{{secret:') ? v : encodeURIComponent(String(v))}`).join('&');
const invalid = (sourceId: string, de: string, en: string) => new SourceError('bad_payload', sourceId, tr(de, en));

/* ── Wikidata ─────────────────────────────────────────────────────────── */
/** Sucht Einträge nach Bezeichnung oder Alias. Leere Liste = keine Treffer. */
export const searchWikidata = (text: string, opts: { lang?: 'de' | 'en'; limit?: number; signal?: AbortSignal } = {}): Promise<SourceResult<WikidataCandidate[]>> =>
  fetchSource('wikidata', {
    url: `${WIKIDATA_API}?${query([
      ['action', 'wbsearchentities'], ['search', text.trim()], ['language', opts.lang ?? 'de'], ['uselang', opts.lang ?? 'de'], ['type', 'item'],
      ['format', 'json'], ['limit', Math.min(50, Math.max(1, opts.limit ?? 10))],
    ])}`,
    expect: 'json', signal: opts.signal, cacheTtlSec: 3600, timeoutMs: 20_000, validate: (b) => parseWikidataSearch(b),
  });

/** Lädt bis zu 50 Einträge. Unbekannte Kennungen fehlen im Ergebnis. `props` begrenzt den Umfang (z. B. nur `labels`). */
export function fetchWikidataEntities(ids: string[], opts: { props?: string; signal?: AbortSignal; cacheTtlSec?: number } = {}): Promise<SourceResult<WikidataEntity[]>> {
  const wanted = [...new Set(ids)];
  const bad = wanted.find((id) => !isWikidataId(id));
  if (bad != null || !wanted.length || wanted.length > 50) {
    return Promise.reject(invalid('wikidata', `Ungültige Wikidata-Kennung: ${bad ?? `${wanted.length} Kennungen`}`, `Invalid Wikidata id: ${bad ?? `${wanted.length} ids`}`));
  }
  return fetchSource('wikidata', {
    url: `${WIKIDATA_API}?${query([
      ['action', 'wbgetentities'], ['ids', wanted.join('|')], ['props', opts.props ?? 'labels|descriptions|aliases|claims|sitelinks|info'],
      ['languages', 'de|en'], ['format', 'json'],
    ])}`,
    expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 3600, timeoutMs: 30_000, validate: (b) => parseWikidataEntities(b),
  });
}

/** Ein Eintrag; `data: null` = es gibt ihn nicht (keine Treffer, kein Fehler). */
export async function fetchWikidataEntity(id: string, signal?: AbortSignal, cacheTtlSec?: number): Promise<SourceResult<WikidataEntity | null>> {
  const r = await fetchWikidataEntities([id], { signal, cacheTtlSec });
  return { ...r, data: r.data.find((e) => e.id === id) ?? null };
}

/* ── Wikipedia ────────────────────────────────────────────────────────── */
/** Zusammenfassung eines Artikels; `null`, wenn es ihn nicht gibt (404). */
export async function fetchWikipediaSummary(lang: 'de' | 'en', title: string, signal?: AbortSignal): Promise<SourceResult<WikipediaSummary> | null> {
  try {
    return await fetchSource('wikipedia', {
      url: `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.trim().replace(/ /g, '_'))}`,
      expect: 'json', signal, cacheTtlSec: DAY, timeoutMs: 20_000, validate: (b) => parseWikipediaSummary(b, lang),
    });
  } catch (e) {
    if (e instanceof SourceError && e.status === 404) return null;
    throw e;
  }
}

/* ── GLEIF ────────────────────────────────────────────────────────────── */
const leiOrThrow = (lei: string) => {
  const value = lei.trim().toUpperCase();
  if (!isLei(value)) throw invalid('gleif', `„${lei}“ ist keine gültige LEI (20 Zeichen mit Prüfziffer).`, `"${lei}" is not a valid LEI (20 characters with check digits).`);
  return value;
};

/** Ein LEI-Datensatz; `data: null` = GLEIF kennt die LEI nicht (404). */
export async function fetchGleifRecord(lei: string, signal?: AbortSignal, cacheTtlSec = 3600): Promise<SourceResult<GleifRecord | null> & { goldenCopyAt: number | null }> {
  const value = leiOrThrow(lei);
  try {
    const r = await fetchSource('gleif', {
      url: `${GLEIF_API}/lei-records/${value}`, headers: { accept: 'application/vnd.api+json' },
      expect: 'json', signal, cacheTtlSec, timeoutMs: 20_000, validate: (b) => parseGleif(b),
    });
    return { ...r, data: r.data.records.find((x) => x.lei === value) ?? null, goldenCopyAt: r.data.goldenCopyAt };
  } catch (e) {
    if (e instanceof SourceError && e.status === 404) {
      return { data: null, fetchedAt: Date.now(), stale: false, headers: {}, finalUrl: `${GLEIF_API}/lei-records/${value}`, redirected: false, goldenCopyAt: null };
    }
    throw e;
  }
}

/** Datensätze nach Namen im Feld `entity.legalName`. Mehrere Treffer sind verschiedene Rechtsträger, nicht Dubletten. */
export const searchGleif = (name: string, opts: { limit?: number; signal?: AbortSignal } = {}): Promise<SourceResult<GleifList>> =>
  fetchSource('gleif', {
    url: `${GLEIF_API}/lei-records?${query([['filter[entity.legalName]', name.trim()], ['page[size]', Math.min(50, Math.max(1, opts.limit ?? 10))]])}`,
    headers: { accept: 'application/vnd.api+json' }, expect: 'json', signal: opts.signal, cacheTtlSec: 3600, timeoutMs: 20_000, validate: (b) => parseGleif(b),
  });

/** Direkte oder oberste Mutter laut GLEIF; `data: null` = keine gemeldet (404, etwa bei einer Meldeausnahme). */
export async function fetchGleifParent(lei: string, which: 'direct' | 'ultimate', signal?: AbortSignal): Promise<SourceResult<GleifRecord | null>> {
  const value = leiOrThrow(lei);
  const url = `${GLEIF_API}/lei-records/${value}/${which}-parent`;
  try {
    const r = await fetchSource('gleif', { url, headers: { accept: 'application/vnd.api+json' }, expect: 'json', signal, cacheTtlSec: 3600, timeoutMs: 20_000, validate: (b) => parseGleif(b) });
    return { ...r, data: r.data.records[0] ?? null };
  } catch (e) {
    if (e instanceof SourceError && e.status === 404) return { data: null, fetchedAt: Date.now(), stale: false, headers: {}, finalUrl: url, redirected: false };
    throw e;
  }
}

/* ── Kataloge ─────────────────────────────────────────────────────────── */
/** Datensätze im deutschen Verwaltungsdatenportal (nur Metadaten; die Lizenz steht je Datensatz) */
export const searchGovData = (text: string, opts: { rows?: number; signal?: AbortSignal } = {}): Promise<SourceResult<CatalogResult>> =>
  fetchSource('govdata', {
    url: `${GOVDATA_API}?${query([['q', text.trim()], ['rows', Math.min(100, Math.max(1, opts.rows ?? 10))]])}`,
    expect: 'json', signal: opts.signal, cacheTtlSec: 3600, timeoutMs: 30_000, validate: (b) => parseGovData(b),
  });

/** Datensätze im europäischen Datenportal (nur Metadaten). Die Antworten sind groß (rund 60 KB je Datensatz), deshalb wenige Zeilen. */
export const searchEuropaData = (text: string, opts: { limit?: number; signal?: AbortSignal } = {}): Promise<SourceResult<CatalogResult>> =>
  fetchSource('data-europa', {
    url: `${EUROPA_API}?${query([['q', text.trim()], ['limit', Math.min(20, Math.max(1, opts.limit ?? 5))]])}`,
    expect: 'json', signal: opts.signal, cacheTtlSec: 3600, timeoutMs: 45_000, maxBytes: 8 * 1024 * 1024, validate: (b) => parseEuropaData(b),
  });

/* ── TED ──────────────────────────────────────────────────────────────── */
export interface TedQuery {
  /** Land des Auftraggebers als ISO alpha-3, z. B. DEU */
  buyerCountry?: string;
  /** frühestes Veröffentlichungsdatum */
  from?: number;
  /** Freitext im Volltext der Bekanntmachung (`FT~"…"` laut Dokumentation von TED; nicht live geprüft) */
  text?: string;
  limit?: number; page?: number;
}

/** Baut die Abfrage in der Expertensyntax von TED (`feld=wert AND …`, Datum als JJJJMMTT). */
export function tedExpertQuery(q: TedQuery): string {
  const parts: string[] = [];
  if (q.buyerCountry) {
    const c = q.buyerCountry.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) throw invalid('ted', `Land „${q.buyerCountry}“ ist kein ISO-Kürzel mit drei Buchstaben.`, `Country "${q.buyerCountry}" is not a three-letter ISO code.`);
    parts.push(`organisation-country-buyer=${c}`);
  }
  if (q.from != null) parts.push(`publication-date>=${new Date(q.from).toISOString().slice(0, 10).replaceAll('-', '')}`);
  if (q.text?.trim()) parts.push(`FT~"${q.text.trim().replace(/["\\]/g, ' ')}"`);
  if (!parts.length) throw invalid('ted', 'Die Suche in TED braucht mindestens ein Kriterium.', 'The TED search needs at least one criterion.');
  return parts.join(' AND ');
}

/** Bekanntmachungen öffentlicher Aufträge oberhalb der EU-Schwellenwerte */
export const searchTed = (q: TedQuery, signal?: AbortSignal): Promise<SourceResult<TedResult>> =>
  fetchSource('ted', {
    url: TED_API, method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      query: tedExpertQuery(q), fields: ['notice-title', 'publication-date', 'buyer-name'],
      limit: Math.min(100, Math.max(1, q.limit ?? 10)), page: Math.max(1, q.page ?? 1),
    }),
    expect: 'json', signal, cacheTtlSec: 3600, timeoutMs: 45_000, validate: (b) => parseTed(b),
  });

/* ── OpenCorporates (Schlüssel) ───────────────────────────────────────── */
export const searchOpenCorporates = (name: string, opts: { jurisdiction?: string; limit?: number; signal?: AbortSignal } = {}): Promise<SourceResult<{ total: number; companies: OpenCorporatesCompany[] }>> =>
  fetchSource('opencorporates', {
    url: `${OPENCORPORATES_API}?${query([
      ['q', name.trim()], ...(opts.jurisdiction ? [['jurisdiction_code', opts.jurisdiction.toLowerCase()] as [string, string]] : []),
      ['per_page', Math.min(30, Math.max(1, opts.limit ?? 10))], ['api_token', '{{secret:opencorporates}}'],
    ])}`,
    expect: 'json', signal: opts.signal, cacheTtlSec: DAY, timeoutMs: 30_000, retries: 0, validate: (b) => parseOpenCorporates(b),
  });

/* ── Definitionen ─────────────────────────────────────────────────────── */
const counted = (n: number, de: string, en: string) => ({ ok: true, count: n, message: n ? tr(`${n} ${de}`, `${n} ${en}`) : tr('Erreichbar, keine Treffer', 'Reachable, no hits') });

const unavailable = (d: { id: string; name: string; publisher: string; homepage: string; docsUrl?: string; license: string; purpose: Bi; note: Bi }): SourceDef => ({
  id: d.id, name: d.name, publisher: d.publisher, homepage: d.homepage, docsUrl: d.docsUrl, license: d.license, attribution: d.publisher,
  purpose: d.purpose, access: 'unavailable', accessNote: d.note, category: 'registry', intervalSec: 0,
  test: async () => ({ ok: false, message: tr(d.note.de, d.note.en) }),
});

/** Datensatz aus der Stichprobe des Quellenberichts; nur für den Verbindungstest */
const TEST_LEI = 'W38RGI023J3WT1HWRP32';
const TEST_QID = 'Q81230';

export default [
  {
    id: 'wikidata', name: 'Wikidata', publisher: 'Wikimedia Foundation / Wikidata-Gemeinschaft', category: 'registry', access: 'free',
    purpose: { de: 'Strukturierte Angaben zu Objekten: Bezeichnungen, Kennungen, Sitz, Gründung, verknüpfte Einträge', en: 'Structured facts about objects: names, identifiers, seat, inception, linked entries' },
    homepage: 'https://www.wikidata.org/', docsUrl: 'https://www.wikidata.org/w/api.php', termsUrl: 'https://foundation.wikimedia.org/wiki/Policy:User-Agent_policy',
    license: 'CC0 1.0', attribution: 'Wikidata (CC0)',
    accessNote: {
      de: 'Von Freiwilligen gepflegt, Aussagen können fehlen, veraltet oder unbelegt sein. Abruf nur auf ausdrückliche Suche oder Import, eine Stunde zwischengespeichert. Übernommene Aussagen behalten Wikidata als Herkunft und überschreiben keine vorhandenen Werte.',
      en: 'Maintained by volunteers; statements may be missing, outdated or unreferenced. Fetched only on explicit search or import, cached for an hour. Imported statements keep Wikidata as origin and never overwrite existing values.',
    },
    intervalSec: 3600, minIntervalSec: 1, timeoutMs: 30_000,
    async test() {
      const r = await fetchWikidataEntity(TEST_QID, undefined, 0);
      return r.data ? { ok: true, count: r.data.statements.length, message: tr(`${TEST_QID} geladen, ${r.data.statements.length} Aussagen`, `${TEST_QID} loaded, ${r.data.statements.length} statements`) }
        : { ok: true, count: 0, message: tr(`Erreichbar, ${TEST_QID} nicht gefunden`, `Reachable, ${TEST_QID} not found`) };
    },
  },
  {
    id: 'wikipedia', name: 'Wikipedia (Objekthintergrund)', publisher: 'Wikimedia Foundation', category: 'registry', access: 'free',
    purpose: { de: 'Einleitung des Artikels als Hintergrund zu einem Objekt (deutsch oder englisch)', en: 'Article lead as background on an object (German or English)' },
    homepage: 'https://www.wikipedia.org/', docsUrl: 'https://en.wikipedia.org/api/rest_v1/', termsUrl: 'https://foundation.wikimedia.org/wiki/Policy:User-Agent_policy',
    license: 'CC BY-SA 4.0', attribution: 'Wikipedia, CC BY-SA 4.0',
    accessNote: {
      de: 'Nur beim Öffnen des Hintergrunds einer Objektakte, einen Tag zwischengespeichert. Der Text ist ein Lexikonartikel, kein Beleg für einzelne Aussagen; er wird mit Titel, Sprachfassung und Stand angezeigt.',
      en: 'Only when the background of an object file is opened, cached for a day. The text is an encyclopedia article, not evidence for single statements; it is shown with title, language version and revision time.',
    },
    intervalSec: DAY, minIntervalSec: 1, timeoutMs: 20_000,
    async test() {
      const r = await fetchWikipediaSummary('de', 'Wikidata');
      return r ? { ok: true, count: 1, message: tr(`„${r.data.title}“ geladen`, `"${r.data.title}" loaded`) } : { ok: true, count: 0, message: tr('Erreichbar, Artikel nicht gefunden', 'Reachable, article not found') };
    },
  },
  {
    id: 'gleif', name: 'GLEIF (LEI-Register)', publisher: 'Global Legal Entity Identifier Foundation', category: 'registry', access: 'free',
    purpose: { de: 'Rechtsträger mit LEI: Name, Sitz, Rechtsform, Registernummer, Status, Konzernmütter', en: 'Legal entities with LEI: name, seat, legal form, register number, status, parent companies' },
    homepage: 'https://www.gleif.org/', docsUrl: 'https://www.gleif.org/en/lei-data/gleif-api', termsUrl: 'https://www.gleif.org/en/meta/lei-data-terms-of-use',
    license: 'CC0 1.0', attribution: 'GLEIF, LEI-Daten (CC0)',
    accessNote: {
      de: 'Ohne Schlüssel, laut Anbieter höchstens 60 Abrufe je Minute. Der Datenbestand wird dreimal täglich erneuert; jeder Datensatz nennt seinen eigenen Stand. Nur Rechtsträger mit LEI sind enthalten.',
      en: 'No key, at most 60 requests per minute according to the provider. The data set is refreshed three times a day; each record states its own date. Only legal entities with an LEI are included.',
    },
    intervalSec: 8 * 3600, minIntervalSec: 1, timeoutMs: 20_000,
    async test() {
      const r = await fetchGleifRecord(TEST_LEI, undefined, 0);
      return r.data ? { ok: true, count: 1, message: tr(`${r.data.legalName} (${r.data.lei}) geladen`, `${r.data.legalName} (${r.data.lei}) loaded`) }
        : { ok: true, count: 0, message: tr('Erreichbar, Testdatensatz nicht gefunden', 'Reachable, test record not found') };
    },
  },
  {
    id: 'govdata', name: 'GovData', publisher: 'GovData, Datenportal für Deutschland', category: 'registry', access: 'free',
    purpose: { de: 'Katalog offener Verwaltungsdaten von Bund, Ländern und Kommunen (Metadaten, Verweise)', en: 'Catalogue of open administrative data of German federal, state and local authorities (metadata, links)' },
    homepage: 'https://www.govdata.de/', docsUrl: 'https://ckan.govdata.de/api/3/action/help_show?name=package_search',
    license: 'Je Datensatz verschieden (oft Datenlizenz Deutschland); steht am Eintrag', attribution: 'GovData (www.govdata.de) und die jeweilige datenhaltende Stelle',
    accessNote: {
      de: 'Nur die Katalogsuche: Titel, Herausgeber, Lizenz und Stand. Die Daten selbst liegen bei der jeweiligen Behörde und werden nicht abgerufen.',
      en: 'Catalogue search only: title, publisher, licence and date. The data itself is held by the respective authority and is not fetched.',
    },
    intervalSec: DAY, minIntervalSec: 1, timeoutMs: 30_000,
    async test() { return counted((await searchGovData('energie', { rows: 1 })).data.total, 'Datensätze zu „energie“', 'datasets for "energie"'); },
  },
  {
    id: 'data-europa', name: 'data.europa.eu', publisher: 'Amt für Veröffentlichungen der Europäischen Union', category: 'registry', access: 'free',
    purpose: { de: 'Katalog offener Daten der EU-Organe und der Mitgliedstaaten (Metadaten, Verweise)', en: 'Catalogue of open data of EU institutions and member states (metadata, links)' },
    homepage: 'https://data.europa.eu/', docsUrl: 'https://data.europa.eu/api/hub/search/',
    license: 'Je Datensatz verschieden (steht am Eintrag); Lizenz der Katalogmetadaten nicht geprüft', attribution: 'data.europa.eu und der jeweilige Herausgeber',
    accessNote: {
      de: 'Nur die Katalogsuche. Die Antworten sind groß (rund 60 KB je Datensatz), deshalb höchstens 20 Treffer je Abruf.',
      en: 'Catalogue search only. Answers are large (about 60 KB per dataset), hence at most 20 hits per request.',
    },
    intervalSec: DAY, minIntervalSec: 1, timeoutMs: 45_000,
    async test() { return counted((await searchEuropaData('energy', { limit: 1 })).data.total, 'Datensätze zu „energy“', 'datasets for "energy"'); },
  },
  {
    id: 'ted', name: 'TED (Tenders Electronic Daily)', publisher: 'Amt für Veröffentlichungen der Europäischen Union', category: 'registry', access: 'free',
    purpose: { de: 'Bekanntmachungen öffentlicher Aufträge oberhalb der EU-Schwellenwerte: Auftraggeber, Titel, Datum', en: 'Public procurement notices above EU thresholds: buyer, title, date' },
    homepage: 'https://ted.europa.eu/', docsUrl: 'https://docs.ted.europa.eu/api/latest/search.html', license: 'CC BY 4.0 (Weiterverwendung von EU-Daten)', attribution: 'TED, © Europäische Union',
    accessNote: {
      de: 'Suche ohne Schlüssel über die Expertensyntax. Enthalten sind nur Vergaben oberhalb der Schwellenwerte; kleinere Aufträge deutscher Stellen fehlen.',
      en: 'Search without key using the expert syntax. Only procurements above the thresholds are included; smaller contracts of German bodies are missing.',
    },
    intervalSec: DAY, minIntervalSec: 1, timeoutMs: 45_000,
    async test() {
      const { data } = await searchTed({ buyerCountry: 'DEU', from: Date.now() - 30 * DAY * 1000, limit: 1 });
      return counted(data.total, 'Bekanntmachungen deutscher Auftraggeber in 30 Tagen', 'notices of German buyers in 30 days');
    },
  },
  {
    id: 'opencorporates', name: 'OpenCorporates', publisher: 'OpenCorporates Ltd', category: 'registry', access: 'key', secrets: ['opencorporates'],
    purpose: { de: 'Handelsregisterdaten vieler Länder: Firmenname, Registernummer, Status', en: 'Company register data of many jurisdictions: name, company number, status' },
    homepage: 'https://opencorporates.com/', docsUrl: 'https://api.opencorporates.com/documentation/API-Reference',
    license: 'Bedingungen des Anbieters (laut Anbieter ODbL mit Namensnennung; nicht geprüft)', attribution: 'OpenCorporates (opencorporates.com)',
    accessNote: {
      de: 'Ohne Zugang antwortet die API mit HTTP 401 „Invalid Api Token“. Einen kostenlosen Schlüssel vergibt der Anbieter nur auf Antrag an Projekte mit offenen Daten, sonst ist der Zugang kostenpflichtig. Schlüssel als „opencorporates“ hinterlegen und die Quelle ausdrücklich aktivieren. Mit Schlüssel nie live geprüft.',
      en: 'Without access the API answers HTTP 401 "Invalid Api Token". A free key is granted only on application to open-data projects, otherwise access is paid. Store the key as "opencorporates" and enable the source explicitly. Never tested live with a key.',
    },
    intervalSec: DAY, minIntervalSec: 2, timeoutMs: 30_000,
    async test() { return counted((await searchOpenCorporates('siemens', { limit: 1 })).data.total, 'Treffer für „siemens“', 'hits for "siemens"'); },
  },
  unavailable({
    id: 'bundestag-dip', name: 'Deutscher Bundestag (DIP)', publisher: 'Deutscher Bundestag', homepage: 'https://dip.bundestag.de/',
    license: 'Nicht geprüft (Dokumentation nicht abrufbar)',
    purpose: { de: 'Parlamentarische Vorgänge, Drucksachen und Plenarprotokolle', en: 'Parliamentary proceedings, printed papers and plenary minutes' },
    note: {
      de: 'Die Schnittstelle search.dip.bundestag.de und ihre Dokumentation antworten automatischen Abrufen mit einer Bot-Prüfung (HTTP 400, „Enodia“). Sperren werden nicht umgangen. Wo der öffentliche Schlüssel steht und wie lange er gilt, ließ sich deshalb nicht prüfen. Parlamentsdokumente können als Datei importiert werden.',
      en: 'The interface search.dip.bundestag.de and its documentation answer automated requests with a bot check (HTTP 400, "Enodia"). Blocks are not bypassed. Where the public key is published and how long it is valid could therefore not be verified. Parliamentary documents can be imported as files.',
    },
  }),
  unavailable({
    id: 'lobbyregister', name: 'Lobbyregister des Bundestages', publisher: 'Deutscher Bundestag', homepage: 'https://www.lobbyregister.bundestag.de/',
    license: 'Nicht geprüft',
    purpose: { de: 'Registrierte Interessenvertreter gegenüber Bundestag und Bundesregierung', en: 'Registered lobbyists towards the Bundestag and the federal government' },
    note: {
      de: 'Die Suche antwortet automatischen Abrufen mit einer Bot-Prüfung (HTTP 400, „Enodia“). Sperren werden nicht umgangen; die amtliche Schnittstelle verlangt einen Schlüssel und wurde nicht geprüft.',
      en: 'The search answers automated requests with a bot check (HTTP 400, "Enodia"). Blocks are not bypassed; the official interface requires a key and was not verified.',
    },
  }),
] satisfies SourceDef[] as SourceDef[];
