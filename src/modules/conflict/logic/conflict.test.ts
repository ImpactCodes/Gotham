/**
 * Konfliktmonitor (Anforderung 13, AK 14): Liste und Akte gegen die Proben. Geprüft wird vor allem, dass jede Angabe
 * Quelle, Art und Stand trägt, aktuelle Medienmeldungen getrennt von zeitversetzten Forschungsdaten stehen und leere
 * Felder einen Grund nennen. Nachrichtenmeldungen und die gruppierte Wikidata-Antwort sind Testeingaben.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest, Row } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { netResponse, resetCore, rpcMock } from '@/core/testing';
import airspace from '@/sources/airspace.source';
import conflictSources from '@/sources/conflict.source';
import gdelt from '@/sources/gdelt.source';
import sanctions from '@/sources/sanctions.source';
import travel from '@/sources/travel.source';
import {
  aggregateMonths, conflictBrief, conflictFile, conflictMonths, conflictSignals, listConflicts, resetConflictCache, VIOLENCE_LABEL, type ConflictFile, type Section,
} from './index';
import { ucdpEvent } from './parse';
import { forgetSecrets } from './shared';
import { BLOCK, hdxSample, sample, sanctionsSample, travelSample, wikiSample } from './test-fixtures';

const NOW = Date.UTC(2026, 11, 17, 21, 0);
const DOWNLOADS = '<html><body><a href="/downloads/candidateged/GEDEvent_v26_0_10.csv">Oktober 2026</a></body></html>';
/** Gruppierte SPARQL-Antwort, wie sie die App anfragt (Testeingabe; die Probe ist ungruppiert) */
const GROUPED = { head: { vars: [] }, results: { bindings: [{
  c: { value: 'http://www.wikidata.org/entity/Q1' }, cLabel: { value: 'Konflikt in Afghanistan' }, cDescription: { value: 'bewaffneter Konflikt' },
  start: { value: '2021-08-15T00:00:00Z' }, countries: { value: 'AF' }, parts: { value: 'http://www.wikidata.org/entity/Q2~Islamischer Staat – Provinz Khorasan~|http://www.wikidata.org/entity/Q889~Afghanistan~AF' },
  enwiki: { value: 'https://en.wikipedia.org/wiki/Russo-Ukrainian_war' },
}] } };

let wikidata: unknown;
let ucdpBlocked = false;
let news: Row[] = [];
const art = (title: string, p: Partial<Row> = {}): Row => ({
  id: title, feed_id: 'ts-ausland', publisher: 'ARD-aktuell / tagesschau.de', title, summary: null, url: `https://example.org/${encodeURIComponent(title)}`, published_at: NOW - 3_600_000,
  fetched_at: NOW - 3_500_000, scope: 'WORLD', category: 'politics', lang: 'de', region: null, country: null, lat: null, lon: null, place: null, priority: 0, cluster_id: null, agency: null, ...p,
});

const net = (req: NetRequest) => {
  const { url } = req;
  const json = (body: unknown) => netResponse(body);
  if (url.startsWith('https://query.wikidata.org/')) return json(wikidata);
  if (url.startsWith('https://ucdp.uu.se/')) {
    if (ucdpBlocked) return netResponse(BLOCK);
    return netResponse(url.endsWith('/downloads/') ? DOWNLOADS : sample('ucdp_candidate_ged_head.csv'));
  }
  if (url.includes('wikipedia.org')) return json(wikiSample());
  if (url.startsWith('https://api.unhcr.org/')) return json(JSON.parse(sample('unhcr_population.json')));
  if (url.startsWith('https://data.humdata.org/')) return json(hdxSample());
  if (url.startsWith('https://api.gdeltproject.org/api/v2/doc')) return json(JSON.parse(sample('gdelt_doc_artlist.json')));
  if (url.startsWith('https://www.sanctionsmap.eu/')) return json(sanctionsSample());
  if (url.startsWith('https://cadataapi.state.gov/')) return json(travelSample());
  if (url.startsWith('https://www.easa.europa.eu/')) return netResponse(`<html><body>${sample('easa_czib_list_excerpt.txt')}</body></html>`);
  throw new CoreError({ code: 'network', message: `nicht vorgesehen: ${url}` });
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  wikidata = JSON.parse(sample('wikidata_ongoing_conflicts.json'));
  ucdpBlocked = false;
  news = [];
  rpc.mockImplementation(rpcMock({ 'net.fetch': net, 'repo.list': (q) => (q.table === 'news_articles' ? news : []) }));
  resetCore([...conflictSources, ...gdelt, ...sanctions, ...travel, ...airspace]);
  resetConflictCache();
  forgetSecrets();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

const allSections = (f: ConflictFile): [string, Section<unknown>][] => [
  ['name', f.name], ['countries', f.countries], ['parties', f.parties], ['background', f.background], ['political', f.political],
  ['events.research', f.events.research], ['events.researchStats', f.events.researchStats], ['events.media', f.events.media],
  ['humanitarian', f.humanitarian], ['negotiations', f.negotiations], ['reactions', f.reactions],
];

describe('listConflicts', () => {
  it('Wikidata-Konflikte der Probe und UCDP-Konflikte ohne Wikidata-Land', async () => {
    const list = await listConflicts();
    expect(list.conflicts.map((c) => [c.id, c.origin, c.link])).toEqual([
      ['ucdp:484', 'ucdp', 'identity'], ['wikidata:Q123036458', 'wikidata', null], ['wikidata:Q2946372', 'wikidata', null],
    ]);
    const ucdp = list.conflicts[0];
    expect(ucdp).toMatchObject({ name: 'Government of Afghanistan - Civilians', countries: ['AF'], parties: ['Government of Afghanistan'], ucdp: { events: 2, deaths: { best: 1 }, versions: ['26.0.10'] } });
    expect(list.ucdp).toMatchObject({ versions: ['26.0.10'], coversFrom: Date.UTC(2026, 9, 6), coversTo: Date.UTC(2026, 9, 18), guessed: false });
    expect(list.sources.map((s) => [s.sourceId, s.state])).toEqual(expect.arrayContaining([['conflict-wikidata', 'ok'], ['ucdp', 'ok']]));
  });
  it('UCDP-Zahlen hängen an einem Wikidata-Konflikt nur über das Land und sind so gekennzeichnet', async () => {
    wikidata = GROUPED;
    const list = await listConflicts();
    expect(list.conflicts.map((c) => c.id)).toEqual(['wikidata:Q1']);
    expect(list.conflicts[0]).toMatchObject({ countries: ['AF'], link: 'country', ucdp: { events: 2, conflictIds: ['484'] }, sources: [{ id: 'conflict-wikidata', kind: 'reference' }, { id: 'ucdp', kind: 'research' }] });
  });
  it('fällt UCDP aus, bleibt die Liste; der Zustand nennt den Grund', async () => {
    ucdpBlocked = true;
    const list = await listConflicts();
    expect(list.conflicts.map((c) => c.origin)).toEqual(['wikidata', 'wikidata']);
    expect(list.sources.find((s) => s.sourceId === 'ucdp')).toMatchObject({ state: 'blocked' });
    expect(list.ucdp).toBeNull();
  });
});

describe('conflictFile', () => {
  it('UCDP-Konflikt: jede Angabe mit Quelle, Art und Stand; Forschung und Medien getrennt', async () => {
    news = [
      art('Pakistan und Afghanistan verhandeln über Waffenruhe an der Grenze'),
      art('UN-Sicherheitsrat verurteilt Angriffe in Afghanistan'),
      art('Afghanistan: Regierung tauscht Minister aus'),
      art('Explosion in Kabul', { country: 'AF' }),
      art('Wahl in Chile', { country: 'CL' }),
    ];
    const file = (await conflictFile('ucdp:484', { now: NOW }))!;
    for (const [name, s] of allSections(file)) {
      if (!s.facts.length) expect(s.empty?.de.length, name).toBeGreaterThan(10);
      for (const f of s.facts) {
        expect(f.source.id, name).toBeTruthy();
        expect(f.source.name, name).toBeTruthy();
        expect(['media', 'research', 'official', 'reference', 'derived'], name).toContain(f.kind);
        expect(f.asOf != null || f.fetchedAt != null, name).toBe(true);
      }
    }
    // Forschungsdaten zeitversetzt und gekennzeichnet, Medien aktuell
    expect(file.events.research.facts.map((f) => [f.value.id, f.kind, f.source.id])).toEqual([['646146', 'research', 'ucdp'], ['644785', 'research', 'ucdp']]);
    expect(file.events.research.facts[0].note!.de).toMatch(/1–2 Monate/);
    expect(file.events.media.facts.every((f) => f.kind === 'media')).toBe(true);
    expect(file.events.media.facts.map((f) => f.value.title)).toEqual(['Explosion in Kabul', expect.stringContaining('Verfassungsschutz'), expect.stringContaining('Gesundheitsreform')]);
    expect(file.events.media.facts[1].note!.de).toBe('GDELT-Suche: "Afghanistan" (war OR conflict OR fighting OR ceasefire)');
    expect(file.events.researchStats.facts[0].value).toMatchObject({ events: 2, deaths: { best: 1, low: 1, high: 2 }, byMonth: [{ month: '2026-10', events: 2, deaths: 1 }] });
    // Stichwort-Zuordnung der Meldungen
    expect(file.negotiations.facts.map((f) => f.value.title)).toEqual(['Pakistan und Afghanistan verhandeln über Waffenruhe an der Grenze']);
    expect(file.political.facts.map((f) => f.value.title)).toEqual(['Afghanistan: Regierung tauscht Minister aus']);
    expect(file.reactions.facts.map((f) => [f.value.type, f.kind])).toEqual([['sanctions', 'official'], ['news', 'media']]);
    // Parteien aus UCDP, Hintergrund leer mit Grund
    expect(file.parties.facts.map((f) => [f.value.name, f.value.side, f.kind])).toEqual([['Government of Afghanistan', 'a', 'research'], ['Civilians', 'b', 'research']]);
    expect(file.background).toEqual({ facts: [], empty: { de: expect.stringMatching(/Kein Wikipedia-Artikel/), en: expect.any(String) } });
    // Humanitäres: UNHCR amtlich (Jahreswert), UCDP-Todesopfer Forschung, HDX Nachschlagewerk
    expect(file.humanitarian.facts.map((f) => [f.source.id, f.kind, f.value.label.de, f.value.value])).toEqual([
      ['unhcr', 'official', 'Geflüchtete', 5766586], ['unhcr', 'official', 'Asylsuchende', 384732], ['unhcr', 'official', 'Binnenvertriebene', 3199710],
      ['ucdp', 'research', 'Todesopfer laut UCDP (beste Schätzung)', 1], ['hdx', 'reference', 'Datensatz', 'Burundi - Data on Conflict Events'],
    ]);
    // Zustand je Quelle: ohne Zugang „aus“, nicht „keine Treffer“
    const state = Object.fromEntries(file.sources.map((s) => [s.ref.id, s.status.state]));
    expect(state).toMatchObject({ reliefweb: 'disabled', 'ucdp-api': 'disabled', 'gdelt-doc': 'ok', 'us-travel': 'empty', 'easa-czib': 'empty', 'eu-sanctionsmap': 'ok', 'conflict-wikipedia': 'skipped' });
    expect(file.updated.find((u) => u.sourceId === 'ucdp')).toMatchObject({ asOf: Date.UTC(2026, 9, 18), delay: { de: expect.stringMatching(/1–2 Monate/) } });
    expect(file.updated.find((u) => u.sourceId === 'unhcr')!.asOf).toBe(Date.UTC(2024, 11, 31));
  });
  it('Wikidata-Konflikt: Hintergrund aus Wikipedia mit Lizenz und Stand, Parteien aus Wikidata und UCDP', async () => {
    wikidata = GROUPED;
    const file = (await conflictFile('wikidata:Q1', { now: NOW, media: false }))!;
    expect(file.background.facts[0]).toMatchObject({ kind: 'reference', source: { id: 'conflict-wikipedia' }, asOf: Date.UTC(2026, 11, 17, 8, 2, 32), url: 'https://en.wikipedia.org/wiki/Russo-Ukrainian_war' });
    expect(file.background.facts[0].note!.de).toMatch(/CC BY-SA/);
    expect(file.parties.facts.map((f) => [f.value.name, f.source.id])).toEqual([
      ['Islamischer Staat – Provinz Khorasan', 'conflict-wikidata'], ['Afghanistan', 'conflict-wikidata'], ['Government of Afghanistan', 'ucdp'], ['Civilians', 'ucdp'],
    ]);
    expect(file.parties.facts[2].note!.de).toMatch(/Zuordnung über das Land/);
    expect(file.sources.find((s) => s.ref.id === 'gdelt-doc')!.status).toMatchObject({ state: 'skipped' });
  });
  it('unbekannte Kennung ergibt null', async () => {
    expect(await conflictFile('wikidata:Q999999')).toBeNull();
  });
  it('ohne UCDP: Forschungsabschnitte leer mit Grund, Medien unberührt', async () => {
    ucdpBlocked = true;
    wikidata = GROUPED;
    news = [art('Explosion in Kabul', { country: 'AF' })];
    const file = (await conflictFile('wikidata:Q1', { now: NOW, media: false }))!;
    expect(file.events.research).toEqual({ facts: [], empty: { de: 'UCDP nicht abrufbar.', en: 'UCDP not available.' } });
    expect(file.events.media.facts).toHaveLength(1);
    expect(file.sources.find((s) => s.ref.id === 'ucdp')!.status.state).toBe('blocked');
  });
  it('Faktenblatt für GOTHAM AI trennt die Quellenperspektiven', async () => {
    news = [art('Explosion in Kabul', { country: 'AF' })];
    const brief = conflictBrief((await conflictFile('ucdp:484', { now: NOW, media: false }))!);
    expect(brief).toMatch(/Ereignisse \(Forschungsdatensatz, zeitversetzt\):/);
    expect(brief).toMatch(/\[Uppsala|\[UCDP Candidate Events; Forschungsdatensatz \(zeitversetzt\)/);
    expect(brief).toMatch(/\[ARD-aktuell|\[news-tagesschau|Aktuelle Medienmeldung/);
    expect(brief).toMatch(/Hintergrund: keine Angaben \(Kein Wikipedia-Artikel/);
    expect(brief).toMatch(/Quellenperspektiven: .*Forschungsdatensatz/);
  });
});

describe('Monatswerte über alle Konflikte (Wunsch 4 aus U12)', () => {
  const ev = (id: string, p: Record<string, string>) => ucdpEvent({
    id, type_of_violence: '1', conflict_new_id: 'k1', latitude: '10', longitude: '20', where_prec: '1', country: 'DR Congo (Zaire)', adm_1: 'Nord-Kivu',
    date_start: '2026-10-05 00:00:00.000', best: '2', low: '1', high: '3', ...p,
  })!;
  it('je Monat und Provinz zusammengefasst, Monate der Dateien auch ohne Ereignis, Unplatziertes und Undatiertes gezählt', () => {
    const events = [
      ev('1', {}), ev('2', { latitude: '12', best: '5', low: '4', high: '9', type_of_violence: '3', conflict_new_id: 'k2' }),
      ev('3', { where_prec: '6' }), ev('4', { date_start: '2026-09-30 00:00:00.000', adm_1: 'Ituri', latitude: '2', longitude: '30' }), ev('5', { date_start: '' }),
    ];
    const files = [{ url: 'u10', version: '26.0.10', year: 2026, month: 10 }, { url: 'u11', version: '26.0.11', year: 2026, month: 11 }];
    const m = aggregateMonths({ events, files, coversFrom: null, coversTo: null, fetchedAt: 7, stale: false, guessed: false });
    expect(m.months.map((x) => [x.month, x.events, x.deaths.best, x.notPlaced])).toEqual([['2026-09', 1, 2, 0], ['2026-10', 3, 9, 1], ['2026-11', 0, 0, 0]]);
    const oct = m.months[1];
    expect(oct.regions).toEqual([{ key: 'CD:nord kivu', country: 'CD', countryName: 'DR Congo (Zaire)', adm1: 'Nord-Kivu', lat: 11, lon: 20, events: 2, deaths: 7, conflicts: 2 }]);
    expect(oct.deaths).toEqual({ best: 9, low: 6, high: 15 });
    expect(oct.byViolence.map((v) => [v.violence.de, v.events, v.deaths])).toEqual([[VIOLENCE_LABEL[1].de, 2, 4], [VIOLENCE_LABEL[3].de, 1, 5]]);
    expect(m).toMatchObject({ undated: 1, versions: ['26.0.10', '26.0.11'], source: { id: 'ucdp', kind: 'research' }, note: { de: expect.stringMatching(/Nur zusammengefasst/) } });
    // keine Einzelereignisse im Ergebnis
    expect(JSON.stringify(m)).not.toMatch(/"id":"[1-5]"/);
  });
  it('conflictMonths liest die Candidate-Dateien über den Kern', async () => {
    const m = await conflictMonths({ months: 3, now: NOW });
    expect(m.months.map((x) => [x.month, x.events])).toEqual([['2026-10', 2]]);
    expect(m.versions).toEqual(['26.0.10']);
    ucdpBlocked = true;
    resetConflictCache();
    await expect(conflictMonths({ months: 3, now: NOW, signal: new AbortController().signal })).rejects.toMatchObject({ kind: 'blocked' });
  });
});

describe('UCDP-Genauigkeit und Länder-Signale', () => {
  it('nur Land (where_prec 6) oder Gewässer (7) ergibt keinen Punkt', () => {
    const base = { id: '1', type_of_violence: '1', conflict_new_id: '2', latitude: '10', longitude: '20', country: 'DR Congo (Zaire)', date_start: '2026-10-01 00:00:00.000' };
    expect(ucdpEvent({ ...base, where_prec: '6' })).toMatchObject({ precision: 'country', lat: null, country: 'CD' });
    expect(ucdpEvent({ ...base, where_prec: '7' })).toMatchObject({ precision: null, lat: null });
    expect(ucdpEvent({ ...base, where_prec: '4' })).toMatchObject({ precision: 'region', lat: 10 });
  });
  it('conflictSignals für das Hotspot-Paket: je Land, mit Quellenzustand', async () => {
    const { countries, sources } = await conflictSignals();
    expect(countries.find((c) => c.country === 'AF')).toMatchObject({ ucdp: { events: 2, deaths: 1 }, travelLevel: null });
    expect(countries.find((c) => c.country === 'OM')).toMatchObject({ travelLevel: 3 });
    expect(countries.find((c) => c.country === 'UA')!.airspaceBulletins).toEqual(['CZIB-2022-01-R14']);
    expect(sources.map((s) => s.state)).toEqual(['ok', 'ok', 'ok']);
  });
});
