/**
 * Registeradapter (L-RES) gegen die Proben in docs/research/samples, dazu je Adapter: Sperrseite mit HTTP 200, leere Antwort,
 * fehlender Schlüssel und 429. Die abgeschnittene Wikipedia-Probe wird nur an der Schnittstelle geschlossen.
 * Für `wbgetentities` und data.europa.eu gibt es keine Probe: Die Antworten unten sind nach der Dokumentation der Anbieter
 * nachgebaut (so benannt) und belegen nur, dass der Leser mit dieser Form umgeht, nicht, dass der Anbieter sie so liefert.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { testSource } from '@/core/source';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import {
  isLei, isoTime, parseEuropaData, parseGleif, parseGovData, parseOpenCorporates, parseTed, parseWikidataEntities, parseWikidataSearch, parseWikipediaSummary, wikidataTime,
} from '@/modules/objects/logic/registers';
import { WIKIDATA_ENTITY_REBUILT } from '@/modules/objects/logic/test-fixtures';
import registers, {
  fetchGleifParent, fetchGleifRecord, fetchWikidataEntities, fetchWikidataEntity, fetchWikipediaSummary, searchEuropaData, searchGleif, searchGovData,
  searchOpenCorporates, searchTed, searchWikidata, tedExpertQuery,
} from './registers.source';

const sample = (name: string) => readFileSync(`docs/research/samples/${name}`, 'utf8');
const json = (name: string) => JSON.parse(sample(name));
const wikipediaSample = () => JSON.parse(`${sample('wikipedia_summary_russo_ukrainian.json')}"}`);

/** Nachgebaut nach der Dokumentation der Suche von data.europa.eu; keine echte Antwort. */
const EUROPA_REBUILT = {
  result: {
    count: 55954,
    results: [{
      id: 'beispiel-datensatz', title: { en: 'Energy statistics', de: 'Energiestatistik' }, description: { en: 'Example' },
      catalog: { title: { en: 'Example catalogue' } }, modified: '2026-11-30T10:00:00Z',
      distributions: [{ license: { id: 'CC-BY-4.0', label: 'Creative Commons Attribution 4.0' } }, { license: { id: 'CC-BY-4.0', label: 'Creative Commons Attribution 4.0' } }],
    }, { title: { en: 'ohne Kennung' } }],
  },
};

const BLOCK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div id="cf-chl-widget"></div></body></html>';
const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);
const present = (...names: string[]): RpcHandlers => ({ 'secrets.status': () => names.map((name) => ({ name, present: true, hint: null, hosts: [] })) });
const enabled = (...ids: string[]): RpcHandlers => ({ 'repo.list': ({ table }) => (table === 'sources' ? ids.map((id) => ({ id, enabled: 1 })) : []) });
const reply = (body: unknown) => () => netResponse(body);
const kindOf = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.kind ?? e.name);
const status = (code: number) => () => { throw new CoreError({ code: 'http_status', message: `HTTP ${code}`, detail: { status: code, body: '' } }); };
/** Sperrseite mit HTTP 200, leere Antwort, 429: so meldet sie der Kern bei `expect: 'json'` */
const blockedPage = () => { throw new CoreError({ code: 'invalid', message: 'json', detail: { status: 200, excerpt: BLOCK } }); };
const blockedByCore = () => { throw new CoreError({ code: 'blocked', message: 'verification page', detail: { status: 200 } }); };
const emptyBody = () => { throw new CoreError({ code: 'invalid', message: 'empty', detail: { status: 200, reason: 'empty' } }); };
const tooMany = () => { throw new CoreError({ code: 'rate_limited', message: '429', detail: { status: 429, headers: { 'retry-after': '120' } } }); };

const ALL_FREE = ['wikidata', 'wikipedia', 'gleif', 'govdata', 'data-europa', 'ted'];

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore(registers);
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Definitionen', () => {
  it('jede Quelle hat Test, Lizenz, Intervall und Zweck; nicht nutzbare und Schlüsselquellen nennen den Grund', () => {
    const ids = registers.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(['wikidata', 'wikipedia', 'gleif', 'govdata', 'data-europa', 'ted', 'opencorporates', 'bundestag-dip', 'lobbyregister']);
    for (const d of registers) {
      expect(typeof d.test, d.id).toBe('function');
      expect(d.license.length, d.id).toBeGreaterThan(3);
      expect(Number.isFinite(d.intervalSec), d.id).toBe(true);
      expect(d.purpose.de && d.purpose.en, d.id).toBeTruthy();
      expect(d.category, d.id).toBe('registry');
      if (d.access !== 'free') expect(d.accessNote?.de.length ?? 0, d.id).toBeGreaterThan(40);
    }
    expect(registers.filter((d) => d.access === 'free').map((d) => d.id)).toEqual(ALL_FREE);
    expect(registers.find((d) => d.id === 'opencorporates')).toMatchObject({ access: 'key', secrets: ['opencorporates'] });
    expect(registers.filter((d) => d.access === 'unavailable').map((d) => d.id)).toEqual(['bundestag-dip', 'lobbyregister']);
  });

  it('nicht nutzbare Quellen fragen nie ab und nennen den Grund', async () => {
    for (const id of ['bundestag-dip', 'lobbyregister']) {
      const r = await testSource(id);
      expect(r.ok, id).toBe(false);
      expect(r.message, id).toMatch(/Bot-Prüfung/);
    }
    expect(fetches()).toHaveLength(0);
  });
});

describe('Wikidata', () => {
  it('liest die Suchprobe: zwei gleichnamige Einträge bleiben an der Beschreibung unterscheidbar', async () => {
    core({ 'net.fetch': reply(json('wikidata_search.json')) });
    const { data } = await searchWikidata('Siemens', { lang: 'en', limit: 2 });
    expect(data).toEqual([
      { id: 'Q81230', label: 'Siemens', description: 'German multinational conglomerate company', url: 'https://www.wikidata.org/wiki/Q81230', matchedAs: null },
      { id: 'Q16883318', label: 'Siemens', description: 'family name', url: 'https://www.wikidata.org/wiki/Q16883318', matchedAs: null },
    ]);
    const url = new URL(fetches()[0].url);
    expect(url.host).toBe('www.wikidata.org');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ action: 'wbsearchentities', search: 'Siemens', language: 'en', limit: '2', format: 'json', type: 'item' });
  });

  it('keine Treffer ist eine leere Liste, eine Fehlermeldung des Anbieters ein Fehler', async () => {
    expect(parseWikidataSearch({ searchinfo: { search: 'x' }, search: [], success: 1 })).toEqual([]);
    expect(() => parseWikidataSearch({ error: { code: 'badvalue', info: 'Unrecognized value' } })).toThrow(/Unrecognized value/);
    expect(() => parseWikidataSearch({})).toThrow();
  });

  it('liest einen Eintrag (nachgebaute Antwort): Aussagen mit Rang, Gültigkeit und Zahl der Nachweise', async () => {
    core({ 'net.fetch': reply(WIKIDATA_ENTITY_REBUILT) });
    const { data } = await fetchWikidataEntity('Q81230');
    expect(data).toMatchObject({ id: 'Q81230', labels: { de: 'Siemens' }, aliases: { en: ['Siemens AG', 'Siemens Aktiengesellschaft'] }, sitelinks: { dewiki: 'Siemens' }, revision: 2400000001 });
    expect(data!.modifiedAt).toBe(Date.UTC(2026, 11, 10, 8, 15));
    const of = (p: string) => data!.statements.filter((s) => s.property === p);
    expect(of('P31')[0]).toMatchObject({ value: { kind: 'item', id: 'Q4830453' }, references: 1, statementId: 'Q81230$a' });
    expect(of('P1278')[0]).toMatchObject({ value: { kind: 'string', value: 'W38RGI023J3WT1HWRP32' }, references: 2 });
    expect(of('P571')[0].value).toEqual({ kind: 'time', iso: '1847-10-01', at: Date.UTC(1847, 9, 1), precision: 11 });
    expect(of('P159').map((s) => [s.rank, s.qualifiers.from, s.qualifiers.to])).toEqual([['normal', Date.UTC(1847, 0, 1), Date.UTC(1949, 0, 1)], ['preferred', Date.UTC(1949, 0, 1), null]]);
    expect(of('P625')[0].value).toEqual({ kind: 'coordinate', lat: 48.1375, lon: 11.575 });
    expect(of('P1128')[0].rank).toBe('deprecated');
    expect(of('P999')).toEqual([]);   // „kein Wert“ ist keine Aussage
    expect(new URL(fetches()[0].url).searchParams.get('ids')).toBe('Q81230');
  });

  it('unbekannter Eintrag ist „nicht gefunden“, keine Störung; ungültige Kennungen gehen nicht hinaus', async () => {
    core({ 'net.fetch': reply(WIKIDATA_ENTITY_REBUILT) });
    expect((await fetchWikidataEntity('Q999999999')).data).toBeNull();
    expect(parseWikidataEntities({ error: { code: 'no-such-entity', info: 'x' } })).toEqual([]);
    const before = fetches().length;
    expect(await kindOf(fetchWikidataEntities(['Q1', 'P31']))).toBe('bad_payload');
    expect(await kindOf(fetchWikidataEntities(['Q1|Q2']))).toBe('bad_payload');
    expect(await kindOf(fetchWikidataEntities([]))).toBe('bad_payload');
    expect(fetches().length).toBe(before);
  });

  it('Zeitangaben: Genauigkeit bestimmt die Schreibweise, Daten vor unserer Zeitrechnung bekommen keinen Zeitpunkt', () => {
    expect(wikidataTime('+2019-00-00T00:00:00Z', 9)).toEqual({ iso: '2019', at: Date.UTC(2019, 0, 1) });
    expect(wikidataTime('+2019-06-00T00:00:00Z', 10)).toEqual({ iso: '2019-06', at: Date.UTC(2019, 5, 1) });
    expect(wikidataTime('-0044-03-15T00:00:00Z', 11)).toEqual({ iso: '-0044-03-15', at: null });
    expect(wikidataTime('gestern')).toBeNull();
  });
});

describe('Wikipedia', () => {
  it('liest die Probe mit Titel, Wikidata-Kennung, Adresse und Stand', async () => {
    core({ 'net.fetch': reply(wikipediaSample()) });
    const r = await fetchWikipediaSummary('en', 'Russo-Ukrainian war');
    expect(r!.data).toMatchObject({
      lang: 'en', title: 'Russo-Ukrainian war', description: 'Ongoing conflict since 2014', wikidataId: 'Q15860072',
      url: 'https://en.wikipedia.org/wiki/Russo-Ukrainian_war', disambiguation: false, revisedAt: Date.UTC(2026, 11, 17, 8, 2, 32),
    });
    expect(r!.data.extract.startsWith('The Russo-Ukrainian war began in February 2014')).toBe(true);
    expect(fetches()[0].url).toBe('https://en.wikipedia.org/api/rest_v1/page/summary/Russo-Ukrainian_war');
  });

  it('fehlender Artikel ist null, eine Begriffsklärung wird gekennzeichnet, fehlender Text ist ein Fehler', async () => {
    core({ 'net.fetch': status(404) });
    expect(await fetchWikipediaSummary('de', 'Gibt es nicht')).toBeNull();
    expect(parseWikipediaSummary({ type: 'disambiguation', title: 'Siemens', extract: 'Siemens steht für:' }, 'de')).toMatchObject({ disambiguation: true, url: 'https://de.wikipedia.org/wiki/Siemens' });
    expect(() => parseWikipediaSummary({ title: 'x' }, 'de')).toThrow();
  });
});

describe('GLEIF', () => {
  it('liest die Probe: Name, Sitz, Registernummer, Stand des Datensatzes, Meldeausnahme statt Mutter', async () => {
    core({ 'net.fetch': reply(json('gleif_lei.json')) });
    const { data } = await searchGleif('SIEMENS AKTIENGESELLSCHAFT', { limit: 2 });
    expect(data.total).toBe(2);
    expect(data.goldenCopyAt).toBe(Date.UTC(2026, 11, 17, 16));
    expect(data.records).toHaveLength(1);
    expect(data.records[0]).toMatchObject({
      lei: 'W38RGI023J3WT1HWRP32', legalName: 'Siemens Aktiengesellschaft', legalNameLang: 'de', jurisdiction: 'DE', legalFormCode: '6QQB',
      registeredAs: 'HRB 6684', registeredAt: 'RA000304', entityStatus: 'ACTIVE', registrationStatus: 'ISSUED', corroborationLevel: 'FULLY_CORROBORATED',
      legalAddress: { lines: ['Werner-von-Siemens-Str. 1'], city: 'München', region: 'DE-BY', country: 'DE', postalCode: '80333' },
      bic: ['SIEMDEMMXXX'], hasDirectParent: false, hasUltimateParent: false, url: 'https://api.gleif.org/api/v1/lei-records/W38RGI023J3WT1HWRP32',
      createdAt: Date.UTC(1996, 7, 27, 22), lastUpdateAt: Date.UTC(2026, 8, 1, 15, 35, 21), initialRegistrationAt: Date.UTC(2012, 5, 6, 15, 52),
    });
    expect(decodeURIComponent(fetches()[0].url)).toBe('https://api.gleif.org/api/v1/lei-records?filter[entity.legalName]=SIEMENS AKTIENGESELLSCHAFT&page[size]=2');
  });

  it('prüft die LEI vor dem Abruf (Prüfziffer) und unterscheidet „unbekannt“ von einer Störung', async () => {
    expect(isLei('W38RGI023J3WT1HWRP32')).toBe(true);
    expect(isLei('W38RGI023J3WT1HWRP33')).toBe(false);
    expect(isLei('w38rgi023j3wt1hwrp32')).toBe(false);
    expect(await kindOf(fetchGleifRecord('W38RGI023J3WT1HWRP33'))).toBe('bad_payload');
    expect(fetches()).toHaveLength(0);
    const one = json('gleif_lei.json');
    core({ 'net.fetch': reply({ data: one.data[0] }) });
    expect((await fetchGleifRecord(' w38rgi023j3wt1hwrp32 ')).data?.legalName).toBe('Siemens Aktiengesellschaft');
    core({ 'net.fetch': status(404) });
    expect((await fetchGleifRecord('W38RGI023J3WT1HWRP32')).data).toBeNull();
    expect((await fetchGleifParent('W38RGI023J3WT1HWRP32', 'direct')).data).toBeNull();
    core({ 'net.fetch': status(503) });
    expect(await kindOf(fetchGleifRecord('W38RGI023J3WT1HWRP32'))).toBe('http');
  });

  it('leere Liste ist „keine Treffer“, eine Liste ohne lesbaren Datensatz ein Fehler', () => {
    expect(parseGleif({ meta: { pagination: { total: 0 } }, data: [] })).toEqual({ records: [], total: 0, goldenCopyAt: null });
    expect(() => parseGleif({ data: [{ id: 'x', attributes: {} }] })).toThrow();
    expect(() => parseGleif({ errors: [{ status: '400' }] })).toThrow();
  });
});

describe('Kataloge und TED', () => {
  it('GovData: liest die Probe; eine fehlende Lizenzangabe bleibt leer und wird nicht geraten', async () => {
    core({ 'net.fetch': reply(json('govdata_ckan.json')) });
    const { data } = await searchGovData('energie', { rows: 1 });
    expect(data).toEqual({
      total: 3028,
      datasets: [{
        id: 'produktionsindex-energie', title: 'Produktionsindex Energie', description: null, publisher: null, license: null,
        modifiedAt: Date.UTC(2026, 10, 12, 9, 48, 41, 105), url: 'https://ckan.govdata.de/api/3/action/package_show?id=produktionsindex-energie',
      }],
    });
    expect(fetches()[0].url).toBe('https://ckan.govdata.de/api/3/action/package_search?q=energie&rows=1');
    expect(() => parseGovData({ success: false, error: { message: 'x' } })).toThrow();
    expect(parseGovData({ success: true, result: { count: 0, results: [] } })).toEqual({ total: 0, datasets: [] });
  });

  it('data.europa.eu (nachgebaute Antwort): deutscher Titel vor englischem, Lizenzen ohne Doppelte, Einträge ohne Kennung entfallen', async () => {
    core({ 'net.fetch': reply(EUROPA_REBUILT) });
    const { data } = await searchEuropaData('energy', { limit: 1 });
    expect(data.total).toBe(55954);
    expect(data.datasets).toEqual([{
      id: 'beispiel-datensatz', title: 'Energiestatistik', description: 'Example', publisher: 'Example catalogue', license: 'Creative Commons Attribution 4.0',
      modifiedAt: Date.UTC(2026, 10, 30, 10), url: 'https://data.europa.eu/data/datasets/beispiel-datensatz',
    }]);
    expect(fetches()[0].url).toBe('https://data.europa.eu/api/hub/search/search?q=energy&limit=1');
    expect(() => parseEuropaData({ result: {} })).toThrow();
  });

  it('TED: liest die Probe (deutscher Titel, Auftraggeber, Datum mit Zeitzone) und sendet die Abfrage als POST', async () => {
    core({ 'net.fetch': reply(json('ted_search.json')) });
    const { data } = await searchTed({ buyerCountry: 'deu', from: Date.UTC(2026, 11, 1), limit: 2 });
    expect(data.total).toBe(9370);
    expect(data.timedOut).toBe(false);
    expect(data.notices.map((n) => [n.id, n.buyers, n.titleLang, n.publishedAt])).toEqual([
      ['831829-2026', ['Gemeinde Steinmauern'], 'deu', Date.UTC(2026, 10, 30, 23)],
      ['831831-2026', ['Hamburger Stadtentwässerung AöR'], 'deu', Date.UTC(2026, 10, 30, 23)],
    ]);
    expect(data.notices[0].title).toContain('Planungsleistungen Heizung - Lüftung - Sanitär (HLS)');
    const req = fetches()[0];
    expect(req).toMatchObject({ url: 'https://api.ted.europa.eu/v3/notices/search', method: 'POST' });
    expect(JSON.parse(req.body!)).toEqual({ query: 'organisation-country-buyer=DEU AND publication-date>=20261201', fields: ['notice-title', 'publication-date', 'buyer-name'], limit: 2, page: 1 });
  });

  it('TED: Abfrage ohne Kriterium oder mit falschem Land geht nicht hinaus; Anführungszeichen im Freitext brechen die Syntax nicht', () => {
    expect(() => tedExpertQuery({})).toThrow();
    expect(() => tedExpertQuery({ buyerCountry: 'DE' })).toThrow();
    expect(tedExpertQuery({ text: 'Klär"schlamm' })).toBe('FT~"Klär schlamm"');
    expect(parseTed({ notices: [], totalNoticeCount: 0 })).toEqual({ total: 0, notices: [], timedOut: false });
    expect(() => parseTed({ message: 'Bad request' })).toThrow();
  });
});

describe('OpenCorporates (Schlüssel)', () => {
  it('ohne Schlüssel kein Abruf; mit Schlüssel geht nur der Platzhalter hinaus', async () => {
    core({ ...enabled('opencorporates') });
    expect(await kindOf(searchOpenCorporates('siemens'))).toBe('missing_secret');
    expect(fetches()).toHaveLength(0);
    core({ ...enabled('opencorporates'), ...present('opencorporates'), 'net.fetch': reply({ results: { total_count: 1, companies: [{ company: { name: 'SIEMENS LTD', company_number: '00727817', jurisdiction_code: 'gb', current_status: 'Active', incorporation_date: '1962-06-25', opencorporates_url: 'https://opencorporates.com/companies/gb/00727817' } }] } }) });
    resetCore(registers);
    const { data } = await searchOpenCorporates('siemens', { jurisdiction: 'GB', limit: 1 });
    expect(data.companies[0]).toMatchObject({ name: 'SIEMENS LTD', companyNumber: '00727817', jurisdiction: 'gb', incorporatedAt: Date.UTC(1962, 5, 25) });
    expect(fetches()[0].url).toBe('https://api.opencorporates.com/v0.4/companies/search?q=siemens&jurisdiction_code=gb&per_page=1&api_token={{secret:opencorporates}}');
    expect(() => parseOpenCorporates({ error: 'Invalid Api Token' })).toThrow();
  });

  it('ist nach dem Start nicht aktiv: Schlüsselquellen laufen erst nach ausdrücklicher Aktivierung', async () => {
    core({ ...present('opencorporates') });
    expect(await kindOf(searchOpenCorporates('siemens'))).toBe('disabled');
    expect(fetches()).toHaveLength(0);
  });
});

describe('Störungen je Adapter', () => {
  const calls: [string, () => Promise<unknown>][] = [
    ['wikidata', () => searchWikidata('Siemens')],
    ['wikidata', () => fetchWikidataEntity('Q81230')],
    ['wikipedia', () => fetchWikipediaSummary('de', 'Siemens')],
    ['gleif', () => fetchGleifRecord('W38RGI023J3WT1HWRP32')],
    ['gleif', () => searchGleif('Siemens')],
    ['govdata', () => searchGovData('energie')],
    ['data-europa', () => searchEuropaData('energy')],
    ['ted', () => searchTed({ buyerCountry: 'DEU' })],
  ];

  it.each(calls)('%s: Sperrseite mit HTTP 200 ist „gesperrt“, leere Antwort „unbrauchbar“, 429 „Abruflimit“', async (_id, call) => {
    core({ 'net.fetch': blockedPage });
    expect(await kindOf(call())).toBe('blocked');
    resetCore(registers);
    core({ 'net.fetch': blockedByCore });
    expect(await kindOf(call())).toBe('blocked');
    resetCore(registers);
    core({ 'net.fetch': emptyBody });
    expect(await kindOf(call())).toBe('bad_payload');
    resetCore(registers);
    core({ 'net.fetch': tooMany });
    expect(await kindOf(call())).toBe('rate_limited');
    resetCore(registers);
    core({ 'net.fetch': reply({ unerwartet: true }) });
    expect(await kindOf(call())).toBe('bad_payload');
  });

  it('Verbindungstests melden, was ankam, und werfen nie', async () => {
    const bodies: Record<string, unknown> = {
      'www.wikidata.org': WIKIDATA_ENTITY_REBUILT, 'de.wikipedia.org': { ...wikipediaSample(), title: 'Wikidata' }, 'api.gleif.org': { data: json('gleif_lei.json').data[0] },
      'ckan.govdata.de': json('govdata_ckan.json'), 'data.europa.eu': EUROPA_REBUILT, 'api.ted.europa.eu': json('ted_search.json'),
    };
    core({ 'net.fetch': (req) => netResponse(bodies[new URL(req.url).host]) });
    const results = Object.fromEntries(await Promise.all(ALL_FREE.map(async (id) => [id, await testSource(id)] as const)));
    expect(results.wikidata).toMatchObject({ ok: true, count: 9 });
    expect(results.gleif).toMatchObject({ ok: true, count: 1 });
    expect(results.gleif.message).toContain('Siemens Aktiengesellschaft');
    expect(results.govdata).toMatchObject({ ok: true, count: 3028 });
    expect(results['data-europa']).toMatchObject({ ok: true, count: 55954 });
    expect(results.ted).toMatchObject({ ok: true, count: 9370 });
    expect(results.wikipedia).toMatchObject({ ok: true, count: 1 });
    core({ 'net.fetch': blockedPage });
    resetCore(registers);
    for (const id of ALL_FREE) expect(await testSource(id), id).toMatchObject({ ok: false, kind: 'blocked' });
    expect(await testSource('opencorporates')).toMatchObject({ ok: false, kind: 'missing_secret' });
  });

  it('isoTime liest Zeiten mit und ohne Zone und weist Unsinn ab', () => {
    expect(isoTime('2026-11-12T09:48:41.105964')).toBe(Date.UTC(2026, 10, 12, 9, 48, 41, 105));
    expect(isoTime('2026-12-17T16:00:00Z')).toBe(Date.UTC(2026, 11, 17, 16));
    expect(isoTime('1962-06-25')).toBe(Date.UTC(1962, 5, 25));
    expect(isoTime('morgen')).toBeNull();
    expect(isoTime(null)).toBeNull();
  });
});
