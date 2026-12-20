/**
 * Konflikt- und Humanitärquellen (Bericht B, Abschnitt 3): UCDP (Forschungsdatensatz, 1–2 Monate alt; API nur mit
 * Schlüssel), ACLED und ReliefWeb nur mit Zugang, HDX (UN OCHA), UNHCR-Fluchtstatistik, Wikidata für Konflikt-Stammdaten
 * und Wikipedia für den Hintergrund. Gesperrte Anbieter und Regierungsveröffentlichungen stehen mit Grund am Ende.
 */
import { tr } from '@/core/i18n';
import { fetchSource, isAbort, SourceError, type SourceResult } from '@/core/source';
import type { Bi, SourceDef } from '@/core/types';
import {
  parseAcled, parseHdxSearch, parseReliefDisasters, parseReliefReports, parseUcdpApi, parseUcdpCsv, parseUcdpDownloads, parseUnhcr, parseWikidataConflicts,
  parseWikiSummary, ucdpFileFor, type AcledEvent, type DisplacementFigure, type HdxDataset, type ReliefDisaster, type ReliefReport, type UcdpEvent, type UcdpFile,
  type WikidataConflict, type WikiSummary,
} from '@/modules/conflict/logic/parse';

const DAY = 86_400;
const UCDP_DOWNLOADS = 'https://ucdp.uu.se/downloads/';
const UCDP_API = 'https://ucdpapi.pcr.uu.se/api';
/** Jährliche Fassung des GED in der API (Bericht B: Download-Seite nennt 26.1) */
export const UCDP_GED_VERSION = '26.1';
const ACLED = 'https://acleddata.com/api/acled/read';
const RELIEFWEB = 'https://api.reliefweb.int/v2';
const HDX = 'https://data.humdata.org/api/3/action/package_search';
const UNHCR = 'https://api.unhcr.org/population/v1/population/';
const SPARQL = 'https://query.wikidata.org/sparql';

/** Abfrage mit Klammern im Parameternamen (ReliefWeb); der Platzhalter für den Appname bleibt unkodiert. */
const query = (params: [string, string | number][]) => params.map(([k, v]) => `${encodeURIComponent(k)}=${String(v).startsWith('{{secret:') ? v : encodeURIComponent(String(v))}`).join('&');
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/* ── UCDP Candidate (frei) ────────────────────────────────────────────── */
/** Monatliche Candidate-Dateien laut Download-Seite, neueste zuerst */
export const fetchUcdpFiles = (signal?: AbortSignal, cacheTtlSec = DAY): Promise<SourceResult<UcdpFile[]>> =>
  fetchSource('ucdp', {
    url: UCDP_DOWNLOADS, expect: 'text', signal, cacheTtlSec, timeoutMs: 30_000,
    validate: (b: string) => {
      const files = parseUcdpDownloads(b);
      if (!files.length) throw new Error('Download-Seite verlinkt keine monatlichen Candidate-Dateien');
      return files;
    },
  });

export const fetchUcdpFile = (file: UcdpFile, signal?: AbortSignal): Promise<SourceResult<UcdpEvent[]>> =>
  fetchSource('ucdp', { url: file.url, expect: 'csv', signal, cacheTtlSec: 7 * DAY, timeoutMs: 120_000, validate: (b: string) => parseUcdpCsv(b) });

export interface UcdpRecent {
  events: UcdpEvent[];
  files: UcdpFile[];
  /** Erster und letzter Tag der Daten */
  coversFrom: number | null; coversTo: number | null;
  fetchedAt: number; stale: boolean;
  /** Download-Seite nicht lesbar: Dateinamen wurden aus dem Monat erschlossen */
  guessed: boolean;
}

/**
 * Ereignisse der neuesten `months` Candidate-Monate. Ist die Download-Seite nicht lesbar, werden die erwarteten Dateien
 * der letzten Monate versucht; fehlt eine (404), gilt der Monat als noch nicht veröffentlicht.
 */
export async function loadUcdpRecent(months = 2, signal?: AbortSignal, now = Date.now()): Promise<UcdpRecent> {
  let files: UcdpFile[];
  let guessed = false;
  let pageError: unknown = null;
  try {
    files = (await fetchUcdpFiles(signal)).data.slice(0, months);
  } catch (e) {
    if (isAbort(e)) throw e;
    pageError = e;
    guessed = true;
    const d = new Date(now);
    files = Array.from({ length: 4 }, (_, i) => {
      const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1 - i, 1));
      return ucdpFileFor(t.getUTCFullYear(), t.getUTCMonth() + 1);
    });
  }
  const used: UcdpFile[] = [];
  const events: UcdpEvent[] = [];
  let fetchedAt = Infinity;
  let stale = false;
  for (const file of files) {
    if (used.length >= months) break;
    try {
      const r = await fetchUcdpFile(file, signal);
      used.push(file);
      events.push(...r.data);
      fetchedAt = Math.min(fetchedAt, r.fetchedAt);
      stale ||= r.stale;
    } catch (e) {
      if (isAbort(e)) throw e;
      if (guessed && e instanceof SourceError && e.status === 404) continue;
      throw e;
    }
  }
  if (!used.length) throw pageError ?? new SourceError('http', 'ucdp', tr('Keine Candidate-Datei der letzten Monate erreichbar.', 'No candidate file of recent months reachable.'));
  const times = events.flatMap((e) => (e.start != null ? [e.start] : []));
  return {
    events, files: used, guessed, fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : Date.now(), stale,
    coversFrom: times.length ? Math.min(...times) : null, coversTo: times.length ? Math.max(...times) : null,
  };
}

/* ── UCDP-API (Schlüssel ucdp) ────────────────────────────────────────── */
/** Ereignisse eines UCDP-Konflikts aus dem jährlichen GED; nur mit Schlüssel, höchstens drei Seiten zu 1000. */
export async function fetchUcdpApiEvents(conflictId: string, opts: { from?: number; signal?: AbortSignal } = {}): Promise<SourceResult<UcdpEvent[]>> {
  const params: [string, string | number][] = [['pagesize', 1000], ['Conflict', conflictId]];
  if (opts.from) params.push(['StartDate', isoDay(opts.from)]);
  let url: string | null = `${UCDP_API}/gedevents/${UCDP_GED_VERSION}?${query(params)}`;
  const events: UcdpEvent[] = [];
  let first: SourceResult<ReturnType<typeof parseUcdpApi>> | null = null;
  for (let page = 0; url && page < 3; page++) {
    const r: SourceResult<ReturnType<typeof parseUcdpApi>> = await fetchSource('ucdp-api', {
      url, headers: { 'x-ucdp-access-token': '{{secret:ucdp}}' }, expect: 'json', signal: opts.signal, cacheTtlSec: DAY, timeoutMs: 60_000,
      validate: (b) => parseUcdpApi(b),
    });
    first ??= r;
    events.push(...r.data.events);
    url = r.data.next && r.data.next.startsWith(UCDP_API) ? r.data.next : null;
  }
  return { ...first!, data: events };
}

/* ── ACLED (Zugang acled) ─────────────────────────────────────────────── */
/**
 * Ereignisse aus ACLED. Erwartet ein Zugangstoken im Secret `acled` (Bearer). Ohne Schlüssel kein Abruf.
 * `filters` sind ACLED-Parameter (z. B. `event_type=Protests`, `country=Sudan`).
 */
export const fetchAcled = (filters: [string, string][], opts: { from: number; to: number; limit?: number; signal?: AbortSignal }): Promise<SourceResult<AcledEvent[]>> =>
  fetchSource('acled', {
    url: `${ACLED}?${query([['_format', 'json'], ...filters, ['event_date', `${isoDay(opts.from)}|${isoDay(opts.to)}`], ['event_date_where', 'BETWEEN'], ['limit', opts.limit ?? 500]])}`,
    headers: { authorization: 'Bearer {{secret:acled}}' }, expect: 'json', signal: opts.signal, cacheTtlSec: 3600, timeoutMs: 60_000, retries: 0,
    validate: (b) => parseAcled(b),
  });

/* ── ReliefWeb (Appname reliefweb_appname) ────────────────────────────── */
const RW_APP: [string, string] = ['appname', '{{secret:reliefweb_appname}}'];

export const fetchReliefReports = (iso3: string, opts: { limit?: number; signal?: AbortSignal } = {}): Promise<SourceResult<ReliefReport[]>> =>
  fetchSource('reliefweb', {
    url: `${RELIEFWEB}/reports?${query([
      RW_APP, ['limit', opts.limit ?? 10], ['preset', 'latest'], ['filter[field]', 'primary_country.iso3'], ['filter[value]', iso3.toLowerCase()],
      ['fields[include][]', 'title'], ['fields[include][]', 'url_alias'], ['fields[include][]', 'date.created'], ['fields[include][]', 'source.shortname'],
      ['fields[include][]', 'primary_country.iso3'], ['fields[include][]', 'format.name'],
    ])}`,
    expect: 'json', signal: opts.signal, cacheTtlSec: 3600, timeoutMs: 30_000, validate: (b) => parseReliefReports(b),
  });

export const fetchReliefDisasters = (signal?: AbortSignal): Promise<SourceResult<ReliefDisaster[]>> =>
  fetchSource('reliefweb', {
    url: `${RELIEFWEB}/disasters?${query([
      RW_APP, ['limit', 200], ['preset', 'latest'], ['filter[field]', 'status'], ['filter[value]', 'current'],
      ['fields[include][]', 'name'], ['fields[include][]', 'status'], ['fields[include][]', 'type.name'], ['fields[include][]', 'country.iso3'],
      ['fields[include][]', 'primary_country.iso3'], ['fields[include][]', 'primary_country.location'], ['fields[include][]', 'date.created'],
      ['fields[include][]', 'glide'], ['fields[include][]', 'url_alias'],
    ])}`,
    expect: 'json', signal, cacheTtlSec: 3600, timeoutMs: 30_000, validate: (b) => parseReliefDisasters(b),
  });

/* ── HDX (CKAN, frei) ─────────────────────────────────────────────────── */
/** Zuletzt geänderte Datensätze eines Landes (ISO alpha-3), nur Metadaten */
export const fetchHdxDatasets = (iso3: string, opts: { rows?: number; signal?: AbortSignal } = {}): Promise<SourceResult<{ total: number; datasets: HdxDataset[] }>> =>
  fetchSource('hdx', {
    url: `${HDX}?${query([['fq', `groups:${iso3.toLowerCase()}`], ['rows', opts.rows ?? 8], ['sort', 'metadata_modified desc']])}`,
    expect: 'json', signal: opts.signal, cacheTtlSec: DAY, timeoutMs: 30_000, validate: (b) => parseHdxSearch(b),
  });

/* ── UNHCR (frei) ─────────────────────────────────────────────────────── */
export interface Displacement { items: DisplacementFigure[]; year: number | null }

/** Bestandszahlen je Herkunftsland für die letzten zwei Jahre; je Land gilt das neueste Jahr. */
export async function fetchDisplacement(signal?: AbortSignal, now = Date.now()): Promise<SourceResult<Displacement>> {
  const year = new Date(now).getUTCFullYear();
  const page = (n: number) => fetchSource('unhcr', {
    url: `${UNHCR}?${query([['limit', 1000], ['yearFrom', year - 2], ['yearTo', year - 1], ['coo_all', 'true'], ['page', n]])}`,
    expect: 'json', signal, cacheTtlSec: DAY, timeoutMs: 45_000, validate: (b) => parseUnhcr(b),
  });
  const first = await page(1);
  const all = [...first.data.items];
  for (let n = 2; n <= Math.min(first.data.maxPages, 5); n++) all.push(...(await page(n)).data.items);
  const latest = new Map<string, DisplacementFigure>();
  for (const f of all) {
    const prev = latest.get(f.iso3);
    if (!prev || f.year > prev.year) latest.set(f.iso3, f);
  }
  const items = [...latest.values()];
  return { ...first, data: { items, year: items.length ? Math.max(...items.map((i) => i.year)) : null } };
}

/* ── Wikidata und Wikipedia ───────────────────────────────────────────── */
/** Laufende bewaffnete Konflikte seit 2000 (P31/P279* Q350604, ohne Enddatum), eine Zeile je Konflikt */
export const CONFLICTS_QUERY = `SELECT ?c ?cLabel ?cDescription (MIN(?startTime) AS ?start) (SAMPLE(?coordinate) AS ?coord)
  (GROUP_CONCAT(DISTINCT ?iso; separator="|") AS ?countries)
  (GROUP_CONCAT(DISTINCT CONCAT(STR(?part), "~", ?partName, "~", COALESCE(?partIso, "")); separator="|") AS ?parts)
  (SAMPLE(?en) AS ?enwiki) (SAMPLE(?de) AS ?dewiki)
WHERE {
  ?c wdt:P31/wdt:P279* wd:Q350604 .
  ?c wdt:P580 ?startTime .
  FILTER NOT EXISTS { ?c wdt:P582 ?end }
  FILTER(?startTime >= "2000-01-01"^^xsd:dateTime)
  OPTIONAL { ?c wdt:P625 ?coordinate }
  OPTIONAL { ?c wdt:P17 ?country . ?country wdt:P297 ?iso }
  OPTIONAL { ?c wdt:P710 ?part . FILTER NOT EXISTS { ?part wdt:P31 wd:Q5 } OPTIONAL { ?part wdt:P297 ?partIso } }
  OPTIONAL { ?en schema:about ?c ; schema:isPartOf <https://en.wikipedia.org/> }
  OPTIONAL { ?de schema:about ?c ; schema:isPartOf <https://de.wikipedia.org/> }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "de,en". ?c rdfs:label ?cLabel . ?c schema:description ?cDescription . ?part rdfs:label ?partName . }
} GROUP BY ?c ?cLabel ?cDescription LIMIT 400`;

/** Laufende Friedensmissionen der Vereinten Nationen (Typ über die englische Bezeichnung, nicht live geprüft) */
export const MISSIONS_QUERY = `SELECT ?c ?cLabel ?cDescription (MIN(?startTime) AS ?start) (SAMPLE(?coordinate) AS ?coord)
  (GROUP_CONCAT(DISTINCT ?iso; separator="|") AS ?countries) (SAMPLE(?en) AS ?enwiki) (SAMPLE(?de) AS ?dewiki)
WHERE {
  VALUES ?typeName { "United Nations peacekeeping mission"@en "United Nations peacekeeping operation"@en "peacekeeping mission"@en }
  ?type rdfs:label ?typeName .
  ?c wdt:P31 ?type .
  FILTER NOT EXISTS { ?c wdt:P582 ?end }
  OPTIONAL { ?c wdt:P580 ?startTime }
  OPTIONAL { ?c wdt:P625 ?coordinate }
  OPTIONAL { ?c wdt:P17 ?country . ?country wdt:P297 ?iso }
  OPTIONAL { ?en schema:about ?c ; schema:isPartOf <https://en.wikipedia.org/> }
  OPTIONAL { ?de schema:about ?c ; schema:isPartOf <https://de.wikipedia.org/> }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "de,en". ?c rdfs:label ?cLabel . ?c schema:description ?cDescription . }
} GROUP BY ?c ?cLabel ?cDescription LIMIT 200`;

const sparql = (q: string, signal?: AbortSignal, cacheTtlSec = DAY): Promise<SourceResult<WikidataConflict[]>> =>
  fetchSource('conflict-wikidata', {
    url: `${SPARQL}?format=json&query=${encodeURIComponent(q)}`, headers: { accept: 'application/sparql-results+json' },
    expect: 'json', signal, cacheTtlSec, timeoutMs: 70_000, validate: (b) => parseWikidataConflicts(b),
  });
export const fetchWikidataConflicts = (signal?: AbortSignal, cacheTtlSec = DAY) => sparql(CONFLICTS_QUERY, signal, cacheTtlSec);
export const fetchPeaceMissions = (signal?: AbortSignal, cacheTtlSec = DAY) => sparql(MISSIONS_QUERY, signal, cacheTtlSec);

/** Zusammenfassung eines Artikels; `null`, wenn es ihn nicht gibt (404). */
export async function fetchWikiSummary(lang: 'de' | 'en', title: string, signal?: AbortSignal): Promise<SourceResult<WikiSummary> | null> {
  try {
    return await fetchSource('conflict-wikipedia', {
      url: `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`,
      expect: 'json', signal, cacheTtlSec: DAY, timeoutMs: 20_000, validate: (b) => parseWikiSummary(b, lang),
    });
  } catch (e) {
    if (e instanceof SourceError && e.status === 404) return null;
    throw e;
  }
}

/* ── Definitionen ─────────────────────────────────────────────────────── */
const counted = (n: number, de: string, en: string) => ({ ok: true, count: n, message: n ? tr(`${n} ${de}`, `${n} ${en}`) : tr('Erreichbar, keine Treffer', 'Reachable, no hits') });

const unavailable = (d: { id: string; name: string; publisher: string; homepage: string; license?: string; purpose: Bi; note: Bi; category?: SourceDef['category'] }): SourceDef => ({
  id: d.id, name: d.name, publisher: d.publisher, homepage: d.homepage, license: d.license ?? 'Nicht geprüft', attribution: d.publisher,
  purpose: d.purpose, access: 'unavailable', accessNote: d.note, category: d.category ?? 'conflict', intervalSec: 0,
  test: async () => ({ ok: false, message: tr(d.note.de, d.note.en) }),
});

const UCDP_CITE = 'UCDP Candidate Events Dataset (Uppsala Conflict Data Program), CC BY 4.0';

export default [
  {
    id: 'ucdp', name: 'UCDP Candidate Events', publisher: 'Uppsala Conflict Data Program', category: 'conflict', access: 'free',
    purpose: { de: 'Georeferenzierte Ereignisse organisierter Gewalt mit Todesopfern, monatlich (Forschungsdatensatz)', en: 'Georeferenced events of organised violence with fatalities, monthly (research dataset)' },
    homepage: 'https://ucdp.uu.se/', docsUrl: 'https://ucdp.uu.se/downloads/', license: 'CC BY 4.0', attribution: UCDP_CITE,
    accessNote: {
      de: 'Monatliche CSV-Dateien ohne Schlüssel, etwa 1–2 Monate nach Monatsende veröffentlicht: zeitversetzt, nicht aktuell. Nur Ereignisse mit mindestens einem Todesopfer. Zitierhinweis: Sundberg & Melander; Högbladh.',
      en: 'Monthly CSV files without key, published about 1–2 months after the month ends: delayed, not current. Only events with at least one fatality. Citation: Sundberg & Melander; Högbladh.',
    },
    intervalSec: DAY, minIntervalSec: 3600, timeoutMs: 120_000,
    async test() {
      const files = (await fetchUcdpFiles(undefined, 0)).data;
      const r = await fetchUcdpFile(files[0]);
      return counted(r.data.length, `Ereignisse in ${files[0].version}`, `events in ${files[0].version}`);
    },
  },
  {
    id: 'ucdp-api', name: 'UCDP API', publisher: 'Uppsala Conflict Data Program', category: 'conflict', access: 'key', secrets: ['ucdp'],
    purpose: { de: 'Längere Ereignisreihen je Konflikt aus dem jährlichen GED', en: 'Longer event series per conflict from the annual GED' },
    homepage: 'https://ucdp.uu.se/apidocs/', docsUrl: 'https://ucdp.uu.se/apidocs/', license: 'CC BY 4.0', attribution: 'UCDP Georeferenced Event Dataset, CC BY 4.0',
    accessNote: {
      de: 'Die API verlangt ein Zugangstoken (HTTP 401 „API token required“). Token bei UCDP beantragen und als Schlüssel „ucdp“ hinterlegen. Ohne Token zeigen Konfliktakten nur die freien Candidate-Monate.',
      en: 'The API requires an access token (HTTP 401 "API token required"). Request a token from UCDP and store it as key "ucdp". Without a token, conflict files only show the free candidate months.',
    },
    intervalSec: DAY, minIntervalSec: 60, timeoutMs: 60_000,
    async test() {
      const { data } = await fetchUcdpApiEvents('333', { from: Date.now() - 400 * DAY * 1000 });
      return counted(data.length, 'Ereignisse (UCDP-Konflikt 333)', 'events (UCDP conflict 333)');
    },
  },
  {
    id: 'acled', name: 'ACLED', publisher: 'Armed Conflict Location & Event Data', category: 'conflict', access: 'key', secrets: ['acled'],
    purpose: { de: 'Konflikt- und Protestereignisse, wöchentlich gepflegt (nur mit Zugang)', en: 'Conflict and protest events, curated weekly (access only)' },
    homepage: 'https://acleddata.com/', docsUrl: 'https://acleddata.com/api-documentation/getting-started', termsUrl: 'https://acleddata.com/terms-of-use/',
    license: 'ACLED-Nutzungsbedingungen (Konto erforderlich)', attribution: 'Armed Conflict Location & Event Data Project (ACLED); acleddata.com',
    accessNote: {
      de: 'Nur mit eigenem ACLED-Konto: Zugangstoken als Schlüssel „acled“ hinterlegen. Ungeprüft: Die Seite zeigt ohne Anmeldung eine JavaScript-Prüfung, api.acleddata.com ist nicht mehr erreichbar. Akteursnamen und Notizen übernimmt die App nicht.',
      en: 'Only with your own ACLED account: store an access token as key "acled". Unverified: without login the site shows a JavaScript check, api.acleddata.com no longer resolves. The app does not take over actor names and notes.',
    },
    intervalSec: DAY, minIntervalSec: 600, timeoutMs: 60_000,
    async test() {
      const now = Date.now();
      const { data } = await fetchAcled([['event_type', 'Protests']], { from: now - 14 * DAY * 1000, to: now, limit: 5 });
      return counted(data.length, 'Ereignisse', 'events');
    },
  },
  {
    id: 'reliefweb', name: 'ReliefWeb API', publisher: 'UN OCHA ReliefWeb', category: 'conflict', access: 'key', secrets: ['reliefweb_appname'],
    purpose: { de: 'Humanitäre Lageberichte und laufende Katastrophen je Land', en: 'Humanitarian situation reports and ongoing disasters per country' },
    homepage: 'https://reliefweb.int/', docsUrl: 'https://apidoc.reliefweb.int/', termsUrl: 'https://reliefweb.int/terms-conditions',
    license: 'Bedingungen von ReliefWeb; Inhalte gehören den jeweiligen Organisationen', attribution: 'ReliefWeb (UN OCHA) und die jeweilige Organisation',
    accessNote: {
      de: 'Seit 2025 nur mit genehmigtem Appname (sonst HTTP 403 „not using an approved appname“). Appname bei ReliefWeb beantragen und als Schlüssel „reliefweb_appname“ hinterlegen. RSS ist gesperrt (HTTP 444).',
      en: 'Since 2025 only with an approved appname (otherwise HTTP 403 "not using an approved appname"). Request an appname from ReliefWeb and store it as key "reliefweb_appname". RSS is blocked (HTTP 444).',
    },
    intervalSec: 3600, minIntervalSec: 60, timeoutMs: 30_000,
    async test() { return counted((await fetchReliefDisasters()).data.length, 'laufende Katastrophen', 'ongoing disasters'); },
  },
  {
    id: 'hdx', name: 'Humanitarian Data Exchange', publisher: 'UN OCHA (HDX)', category: 'conflict', access: 'free',
    purpose: { de: 'Humanitäre Datensätze je Land (Metadaten, Verweise)', en: 'Humanitarian datasets per country (metadata, links)' },
    homepage: 'https://data.humdata.org/', docsUrl: 'https://data.humdata.org/faq', license: 'Je Datensatz verschieden (steht am Eintrag)', attribution: 'Humanitarian Data Exchange (UN OCHA) und die jeweilige Organisation',
    accessNote: {
      de: 'Nur die Katalogsuche (CKAN) ist frei; die App zeigt Titel, Herausgeber, Lizenz und Stand, keine Inhalte. Die HAPI-Schnittstelle verlangt eine aus einer E-Mail-Adresse erzeugte Kennung und ist nicht angebunden.',
      en: 'Only the catalogue search (CKAN) is free; the app shows title, publisher, licence and date, no content. The HAPI interface requires an identifier generated from an email address and is not connected.',
    },
    intervalSec: DAY, minIntervalSec: 600, timeoutMs: 30_000,
    async test() { return counted((await fetchHdxDatasets('sdn', { rows: 3 })).data.total, 'Datensätze für Sudan', 'datasets for Sudan'); },
  },
  {
    id: 'unhcr', name: 'UNHCR Refugee Data', publisher: 'UNHCR', category: 'conflict', access: 'free',
    purpose: { de: 'Geflüchtete, Asylsuchende und Binnenvertriebene je Herkunftsland (Jahreswerte)', en: 'Refugees, asylum seekers and IDPs per country of origin (annual figures)' },
    homepage: 'https://www.unhcr.org/refugee-statistics/', docsUrl: 'https://api.unhcr.org/docs/refugee-statistics.html',
    license: 'CC BY 4.0 (Angabe des Anbieters, nicht geprüft)', attribution: 'UNHCR Refugee Population Statistics Database',
    accessNote: {
      de: 'Jahres- und Halbjahreswerte, keine aktuellen Bewegungen. Die App nimmt je Herkunftsland das neueste Jahr.',
      en: 'Annual and mid-year figures, no current movements. The app takes the latest year per country of origin.',
    },
    intervalSec: DAY, minIntervalSec: 3600, timeoutMs: 45_000,
    async test() {
      const { data } = await fetchDisplacement();
      return counted(data.items.length, `Herkunftsländer (Stand ${data.year ?? '?'})`, `countries of origin (as of ${data.year ?? '?'})`);
    },
  },
  {
    id: 'conflict-wikidata', name: 'Wikidata (Konflikte, Missionen)', publisher: 'Wikimedia Foundation / Wikidata-Gemeinschaft', category: 'conflict', access: 'free',
    purpose: { de: 'Stammdaten laufender Konflikte und UN-Friedensmissionen: Bezeichnung, Beginn, Länder, Beteiligte', en: 'Master data of ongoing conflicts and UN peace missions: name, start, countries, participants' },
    homepage: 'https://www.wikidata.org/', docsUrl: 'https://query.wikidata.org/', license: 'CC0 1.0', attribution: 'Wikidata (CC0)',
    accessNote: {
      de: 'Von Freiwilligen gepflegt: Einträge ohne Enddatum gelten als laufend, auch wenn ein Konflikt längst ruht. Etwa die Hälfte hat keine Koordinaten. Einmal täglich abgefragt.',
      en: 'Maintained by volunteers: entries without end date count as ongoing even if a conflict has long been dormant. About half have no coordinates. Queried once a day.',
    },
    intervalSec: DAY, minIntervalSec: 3600, timeoutMs: 70_000,
    async test() { return counted((await fetchWikidataConflicts(undefined, 0)).data.length, 'laufende Konflikte', 'ongoing conflicts'); },
  },
  {
    id: 'conflict-wikipedia', name: 'Wikipedia (Hintergrund)', publisher: 'Wikimedia Foundation', category: 'conflict', access: 'free',
    purpose: { de: 'Kurzfassung des Artikels als historischer Hintergrund einer Konfliktakte', en: 'Article summary as historical background of a conflict file' },
    homepage: 'https://www.wikipedia.org/', docsUrl: 'https://en.wikipedia.org/api/rest_v1/', license: 'CC BY-SA 4.0', attribution: 'Wikipedia, CC BY-SA 4.0',
    accessNote: { de: 'Nur beim Öffnen einer Konfliktakte, einen Tag zwischengespeichert.', en: 'Only when a conflict file is opened, cached for a day.' },
    intervalSec: DAY, minIntervalSec: 1, timeoutMs: 20_000,
    async test() {
      const r = await fetchWikiSummary('en', 'Russo-Ukrainian war');
      return r ? { ok: true, count: 1, message: tr(`„${r.data.title}“ geladen`, `"${r.data.title}" loaded`) } : { ok: true, count: 0, message: tr('Artikel nicht gefunden', 'Article not found') };
    },
  },
  unavailable({
    id: 'hdx-hapi', name: 'HDX HAPI', publisher: 'UN OCHA (HDX)', homepage: 'https://hapi.humdata.org/',
    purpose: { de: 'Humanitäre Kennzahlen je Land über eine Schnittstelle', en: 'Humanitarian indicators per country via an API' },
    note: {
      de: 'Verlangt eine aus Anwendungsname und E-Mail-Adresse erzeugte Kennung (HTTP 403 „Invalid app identifier“). Persönliche Daten werden nicht an Dritte gesendet; deshalb nicht angebunden. Die freie Katalogsuche (HDX) ist angebunden.',
      en: 'Requires an identifier generated from an application name and an email address (HTTP 403 "Invalid app identifier"). Personal data is not sent to third parties, so it is not connected. The free catalogue search (HDX) is connected.',
    },
  }),
  unavailable({
    id: 'ocha-feeds', name: 'UN OCHA und ReliefWeb (RSS)', publisher: 'UN OCHA', homepage: 'https://www.unocha.org/',
    purpose: { de: 'Lageberichte als Feed', en: 'Situation reports as a feed' },
    note: {
      de: 'unocha.org und reliefweb.int sperren Feeds für automatische Abrufe (HTTP 444 „not available for scraping“). Humanitäre Berichte gibt es über die ReliefWeb-API mit Appname.',
      en: 'unocha.org and reliefweb.int block feeds for automated requests (HTTP 444 "not available for scraping"). Humanitarian reports are available via the ReliefWeb API with an appname.',
    },
  }),
  unavailable({
    id: 'crisiswatch', name: 'CrisisWatch (International Crisis Group)', publisher: 'International Crisis Group', homepage: 'https://www.crisisgroup.org/crisiswatch',
    purpose: { de: 'Monatliche Einschätzung von Konfliktlagen', en: 'Monthly assessment of conflict situations' },
    note: {
      de: 'Die CrisisWatch-Seite steht hinter einer Cloudflare-Prüfung (HTTP 403); einen Datenexport gibt es nicht. Nur der allgemeine Feed der Crisis Group ist erreichbar und läuft unter Nachrichten.',
      en: 'The CrisisWatch page is behind a Cloudflare check (HTTP 403); there is no data export. Only the general Crisis Group feed is reachable and runs under news.',
    },
  }),
  unavailable({
    id: 'un-peacekeeping', name: 'UN Peacekeeping (Daten)', publisher: 'Vereinte Nationen, Department of Peace Operations', homepage: 'https://peacekeeping.un.org/en/data',
    purpose: { de: 'Missionen, Truppensteller, Verluste', en: 'Missions, troop contributors, fatalities' },
    note: {
      de: 'Keine Schnittstelle gefunden: psdata.un.org ist eine JavaScript-Anwendung, Feed und JSON-Pfade antworten mit 404. Die Ebene „Friedensmissionen“ nutzt deshalb Wikidata.',
      en: 'No interface found: psdata.un.org is a JavaScript application, feed and JSON paths answer 404. The layer "Peace missions" therefore uses Wikidata.',
    },
  }),
  unavailable({
    id: 'bundestag-web', name: 'Deutscher Bundestag (Webseite, Feeds)', publisher: 'Deutscher Bundestag', homepage: 'https://www.bundestag.de/',
    purpose: { de: 'Parlamentarische Meldungen (hib, Presse) als Regierungsveröffentlichung', en: 'Parliamentary news (hib, press) as government publication' },
    note: {
      de: 'Webseite und Feeds stehen hinter einer Bot-Prüfung (Enodia); Sperren werden nicht umgangen. Die Dokumentations-API (DIP) braucht einen Schlüssel und gehört zu den Registern.',
      en: 'Website and feeds are behind a bot check (Enodia); blocks are not bypassed. The documentation API (DIP) needs a key and belongs to the registers.',
    },
  }),
  unavailable({
    id: 'bundesregierung', name: 'Bundesregierung (Pressemitteilungen)', publisher: 'Presse- und Informationsamt der Bundesregierung', homepage: 'https://www.bundesregierung.de/',
    purpose: { de: 'Regierungsveröffentlichungen zu Konflikten und Diplomatie', en: 'Government publications on conflicts and diplomacy' },
    note: {
      de: 'Webseite und Feeds stehen hinter einer Bot-Prüfung; ebenso Bundesinnenministerium und Auswärtiges Amt. Regierungsveröffentlichungen kommen deshalb aus den freien Feeds (UN, EU-Kommission, EU-Rat, britisches Außen- und Verteidigungsministerium).',
      en: 'Website and feeds are behind a bot check; so are the Federal Ministry of the Interior and the Foreign Office. Government publications therefore come from the free feeds (UN, EU Commission, EU Council, UK foreign and defence ministries).',
    },
  }),
] satisfies SourceDef[] as SourceDef[];
