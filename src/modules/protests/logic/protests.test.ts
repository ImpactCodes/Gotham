/**
 * Protest-Monitor (Anforderung 12, AK 13): Artikelzahl gegen Veranstaltungszahl, Status-Ableitung, unabhängige Herkünfte
 * (N1, N11), Ortszuordnung mit Namensvettern (N2), GDELT-Zeilen ohne Koordinaten oder nur mit Land, Quellenangaben,
 * Trennung von „Abruf fehlgeschlagen“ und „keine Treffer“, Ende verschwundener Anzeigen (N6), keine Personennamen.
 * Nachrichtenmeldungen sind Testeingaben (die Feed-Proben enthalten keine Protestmeldung), alles andere stammt aus den Proben.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest, Row } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { netResponse, resetCore, rpcMock } from '@/core/testing';
import type { ArticleRow } from '@/modules/news/logic';
import { forgetSecrets } from '@/modules/conflict/logic/shared';
import { BLOCK, gdeltSample, gdeltTsv, sample, zipBase64 } from '@/modules/conflict/logic/test-fixtures';
import assemblies, { parseBerlinAssemblies } from '@/sources/assemblies.source';
import conflictSources from '@/sources/conflict.source';
import gdeltSources, { clearGdeltCache } from '@/sources/gdelt.source';
import { parseGdeltExport } from './gdelt';
import { groupRecords } from './group';
import { groupItem, groupProtests, layerOf, protestLayer, resetProtestCache } from './load';
import { countOrigins, publisherKey } from './origins';
import { BERLIN_CENTRE, berlinRecord, gdeltRecord, newsRecord } from './records';
import { protestBrief } from './brief';
import type { ProtestRecord } from './types';
import { feedById } from '@/modules/news/logic';

const H = 3_600_000;
const MORNING = Date.UTC(2026, 11, 17, 7, 30); // 08:30 in Berlin
const NOON = Date.UTC(2026, 11, 17, 10, 30); // 11:30 in Berlin
const NEXT_DAY = Date.UTC(2026, 11, 18, 12, 0);
const FETCHED = Date.UTC(2026, 11, 17, 21, 5);

const berlin = () => parseBerlinAssemblies(JSON.parse(sample('berlin_versammlungen.json'))).items.map((a) => berlinRecord(a, MORNING - H));
const gdelt = (mutate?: (rows: Record<string, string>[]) => Record<string, string>[]) =>
  parseGdeltExport(gdeltTsv(mutate), { roots: new Set(['14']) }).rows.map((r) => gdeltRecord(r, FETCHED)).filter((r): r is ProtestRecord => !!r);

let n = 0;
/** Gespeicherte Meldung wie aus `news_articles` */
const art = (p: Partial<ArticleRow> & Pick<ArticleRow, 'title' | 'feed_id'>): ArticleRow => ({
  id: `a${++n}`, publisher: feedById(p.feed_id)?.publisher ?? 'Unbekannt', summary: null, url: `https://example.org/${n}`, published_at: NOON, fetched_at: NOON,
  scope: 'DE', category: 'federal', lang: 'de', region: null, country: 'DE', lat: null, lon: null, place: null, priority: 0, cluster_id: null, agency: null, ...p,
});
const LEIPZIG = { lat: 51.34, lon: 12.37, place: 'Leipzig' };
const rec = (a: ArticleRow) => newsRecord(a, feedById(a.feed_id))!;

beforeEach(() => {
  n = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  rpc.mockImplementation(rpcMock({}));
  resetCore([...assemblies, ...gdeltSources, ...conflictSources]);
  clearGdeltCache();
  resetProtestCache();
  forgetSecrets();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Artikelzahl und Zahl der Veranstaltungen sind getrennt', () => {
  it('GDELT: zwei Zeilen aus demselben Artikel am selben Ort sind 2 Einträge, 1 Artikel, mindestens 1 Veranstaltung', () => {
    const groups = groupRecords(gdelt(), FETCHED);
    const gaza = groups.find((g) => g.area.label === 'Gaza')!;
    expect(gaza).toMatchObject({ entries: 2, articleCount: 1, reportedArticles: 6, events: { count: 1, exact: false }, status: 'unconfirmed', family: 'protest', precision: 'city' });
    expect(gaza.events.basis.de).toMatch(/Zahl der Artikel sagt nichts/);
    expect(gaza.articles[0].url).toBe('https://thedailyblog.co.nz/ian-powell-have-you-ever-seen-an-unborn-child-with-israeli-shrapnel-lodged-in-his-back/');
    expect(gaza.sources.map((s) => [s.id, s.kind])).toEqual([['gdelt-events', 'media']]);
  });
  it('Berlin: zwei gleiche Anzeigen sind 2 Einträge, aber 1 Veranstaltung (amtlich gezählt)', () => {
    const groups = groupRecords(berlin(), MORNING);
    expect(groups).toHaveLength(2);
    const twin = groups.find((g) => g.entries === 2)!;
    expect(twin).toMatchObject({ status: 'registered', articleCount: 0, events: { count: 1, exact: true }, start: Date.UTC(2026, 11, 17, 8), end: Date.UTC(2026, 11, 17, 9) });
    expect(twin.events.basis.de).toMatch(/1 doppelte Anzeige/);
    expect(twin.addresses).toEqual(['12101 Tempelhofer Damm 12']);
  });
  it('viele Artikel zu einer Anzeige erhöhen nicht die Zahl der Veranstaltungen', () => {
    const reports = ['Falun-Gong-Anhänger demonstrieren gegen Verfolgung in China', 'Mahnwache an der Jannowitzbrücke: Falun Gong erinnert an Verfolgung in China']
      .map((title, i) => rec(art({ title, feed_id: i ? 'rbb' : 'spiegel-top', place: 'Berlin', lat: 52.52, lon: 13.4, published_at: NOON })));
    const group = groupRecords([...berlin(), ...reports], NOON).find((g) => g.topics.some((t) => t.includes('FALUN')))!;
    expect(group).toMatchObject({ entries: 3, articleCount: 2, events: { count: 1, exact: true }, status: 'confirmed' });
  });
});

describe('Status nach Anforderung 12', () => {
  it('Angemeldet, bestätigt nach Beginn mit unabhängiger Meldung, danach beendet', () => {
    const report = rec(art({ title: 'Falun-Gong-Anhänger demonstrieren gegen Verfolgung in China', feed_id: 'rbb', place: 'Berlin', lat: 52.52, lon: 13.4, published_at: NOON }));
    const falun = (records: ProtestRecord[], now: number) => groupRecords(records, now).find((g) => g.title.includes('FALUN'))!;
    expect(falun(berlin(), MORNING).status).toBe('registered');
    expect(falun(berlin(), NOON).status).toBe('registered'); // läuft, aber ohne Meldung bleibt es angemeldet
    expect(falun([...berlin(), report], NOON)).toMatchObject({ status: 'confirmed', phase: 'ongoing' });
    const ended = falun([...berlin(), report], NEXT_DAY);
    expect(ended).toMatchObject({ status: 'ended', phase: 'past' });
    expect(ended.statusReason.de).toMatch(/1 unabhängige Meldung/);
    expect(falun(berlin(), NEXT_DAY).statusReason.de).toMatch(/Ob sie stattfand, meldet die Quelle nicht/);
  });
  it('Medien: eine Herkunft unbestätigt, zwei unabhängige bestätigt, vorbei beendet', () => {
    const a = rec(art({ title: 'Tausende demonstrieren in Leipzig gegen Sozialkürzungen', feed_id: 'spiegel-top', ...LEIPZIG }));
    const b = rec(art({ title: 'Großdemo in Leipzig: Gewerkschaften und Sozialverbände auf der Straße', feed_id: 'zeit-all', ...LEIPZIG }));
    expect(groupRecords([a], NOON)[0]).toMatchObject({ status: 'unconfirmed', origins: 1 });
    expect(groupRecords([a, b], NOON)[0]).toMatchObject({ status: 'confirmed', origins: 2, checkableOrigins: 2 });
    expect(groupRecords([a, b], NEXT_DAY)[0].status).toBe('ended');
    // Unbestätigtes wird nicht zu „Beendet“: Ob es stattfand, ist offen
    expect(groupRecords([a], NEXT_DAY)[0]).toMatchObject({ status: 'unconfirmed', phase: 'past' });
  });
  it('Medien ohne Uhrzeit: am Tag der Meldung „läuft“, nicht „bevorstehend“ (U12); danach vorbei', () => {
    const a = rec(art({ title: 'Tausende demonstrieren in Leipzig gegen Sozialkürzungen', feed_id: 'spiegel-top', ...LEIPZIG }));
    const g = groupRecords([a], NOON)[0];
    expect(g).toMatchObject({ start: null, phase: 'ongoing' });
    expect(groupRecords([a], MORNING)[0].phase).toBe('ongoing');
    expect(groupRecords([a], NEXT_DAY)[0].phase).toBe('past');
    // ein Aufruf ohne Termin bleibt bevorstehend
    const call = rec(art({ title: 'Verdi ruft zu Warnstreik am Flughafen Leipzig/Halle auf', feed_id: 'spiegel-top', ...LEIPZIG }));
    expect(groupRecords([call], NOON)[0]).toMatchObject({ status: 'announced', phase: 'upcoming' });
  });
  it('Angekündigt, Abgesagt, Behörde', () => {
    const call = rec(art({ title: 'Verdi ruft zu Warnstreik am Flughafen Leipzig/Halle auf', feed_id: 'spiegel-top', ...LEIPZIG }));
    expect(groupRecords([call], NOON)[0]).toMatchObject({ family: 'strike', status: 'announced' });
    const off = rec(art({ title: 'Demo in Leipzig abgesagt', feed_id: 'zeit-all', ...LEIPZIG }));
    expect(groupRecords([off], NOON)[0].status).toBe('cancelled');
    const police = rec(art({ title: 'POL-L: Versammlung und Demonstration in Leipzig verlief friedlich', feed_id: 'pp-polizei', category: 'police', ...LEIPZIG }));
    expect(groupRecords([police], NOON)[0]).toMatchObject({ status: 'confirmed', statusReason: { de: expect.stringMatching(/Behörde/) } });
  });
  it('GDELT allein bestätigt nie, auch nicht mit mehreren Adressen', () => {
    const rows = gdelt((r) => [r[0], { ...r[0], GlobalEventID: '9', SOURCEURL: 'https://www.aljazeera.com/news/x' }]);
    const g = groupRecords(rows, FETCHED)[0];
    expect(g).toMatchObject({ status: 'unconfirmed', origins: 2, checkableOrigins: 0, articleCount: 2 });
    expect(g.statusReason.de).toMatch(/maschinell kodierte Hinweise/);
  });
});

describe('Unabhängige Herkünfte (N1, N11)', () => {
  it('wortgleiche Schlagzeile bei drei Verlagen zählt einmal, auch mit nur vier Wörtern', () => {
    const title = 'Bundestag beschließt Reform der Schuldenbremse';
    const list = ['zdf-top', 'ndr-sh', 'shz'].map((feed_id) => rec(art({ title: `Protest: ${title}`, feed_id, ...LEIPZIG })));
    expect(countOrigins(list).origins).toBe(1);
    expect(groupRecords(list, NOON)[0].status).toBe('unconfirmed');
  });
  it('gekürzter Agenturtext gegen vollen Text zählt einmal (Enthaltensein)', () => {
    const full = 'Mehrere tausend Menschen haben am Mittwoch in Leipzig gegen geplante Kürzungen im Sozialhaushalt protestiert. Aufgerufen hatten Gewerkschaften, Sozialverbände und Studierendenvertretungen aus ganz Sachsen. Die Veranstalter sprachen von zwölftausend Teilnehmenden, die Polizei nannte keine Zahl.';
    const short = full.slice(0, 120);
    const a = rec(art({ title: 'Proteste gegen Sozialkürzungen in Leipzig', summary: full, feed_id: 'spiegel-top', ...LEIPZIG }));
    const b = rec(art({ title: 'Tausende bei Demonstration in Leipzig', summary: short, feed_id: 'zeit-all', ...LEIPZIG }));
    expect(countOrigins([a, b]).origins).toBe(1);
  });
  it('ARD-Anstalten sind ein Verbund; gleiche Agentur zählt einmal; Polizeiangaben sind eine Erstquelle', () => {
    expect(publisherKey({ publisher: 'NDR', url: 'https://www.ndr.de/x' })).toBe('verbund:ard');
    expect(publisherKey({ publisher: 'ARD-aktuell / tagesschau.de', url: null })).toBe('verbund:ard');
    expect(publisherKey({ publisher: null, url: 'https://www.mdr.de/nachrichten/x.html' })).toBe('verbund:ard');
    const ard = [rec(art({ title: 'Demo in Leipzig gegen Kürzungen', feed_id: 'ts-sachsen', ...LEIPZIG })), rec(art({ title: 'Leipzig: Tausende protestieren', feed_id: 'ndr-sh', ...LEIPZIG }))];
    expect(countOrigins(ard).origins).toBe(1);
    const dpa = [rec(art({ title: 'Kundgebung in Leipzig', feed_id: 'spiegel-top', agency: 'dpa', ...LEIPZIG })), rec(art({ title: 'Viele Menschen bei Protest in Leipzig', feed_id: 'zeit-all', agency: 'dpa', ...LEIPZIG }))];
    expect(countOrigins(dpa).origins).toBe(1);
    const police = [
      rec(art({ title: 'Demo in Leipzig weitgehend friedlich', summary: 'Rund 3000 Menschen zogen durch die Innenstadt, teilte die Polizei mit.', feed_id: 'spiegel-top', ...LEIPZIG })),
      rec(art({ title: 'Protestzug durch Leipzig', summary: 'Laut Polizei blieb es ruhig.', feed_id: 'zeit-all', ...LEIPZIG })),
    ];
    expect(countOrigins(police).origins).toBe(1);
  });
});

describe('Ortszuordnung', () => {
  it('Namensvettern in Berliner Straßennamen: Punkt bleibt in Berlin (keine Suche nach Potsdam, Frankfurt, Leipzig)', () => {
    const { items } = parseBerlinAssemblies({ results: { count: 3 }, index: ['Potsdamer Platz 1', 'Frankfurter Allee 100', 'Leipziger Straße 5'].map((street, i) => ({ id: i + 1, datum: '18.12.2026', von: '10:00', bis: '12:00', thema: `Thema ${i}`, plz: '10117', strasse_nr: street, aufzugsstrecke: '' })) });
    for (const r of items.map((a) => berlinRecord(a, MORNING))) {
      expect(r).toMatchObject({ lat: BERLIN_CENTRE.lat, lon: BERLIN_CENTRE.lon, country: 'DE', region: 'Berlin', area: { key: 'DE|c:berlin' }, precision: 'city' });
    }
  });
  it('gleichnamige Orte in verschiedenen Ländern werden nie zusammengelegt (Paris, Texas gegen Paris)', () => {
    const rows = gdelt((r) => [
      { ...r[0], GlobalEventID: '1', ActionGeo_FullName: 'Paris, Texas, United States', ActionGeo_CountryCode: 'US', ActionGeo_Type: '3', ActionGeo_Lat: '33.6609', ActionGeo_Long: '-95.5555', ActionGeo_FeatureID: '1344' },
      { ...r[0], GlobalEventID: '2', ActionGeo_FullName: 'Paris, Ile-de-France, France', ActionGeo_CountryCode: 'FR', ActionGeo_Type: '4', ActionGeo_Lat: '48.8667', ActionGeo_Long: '2.3333', ActionGeo_FeatureID: '-1456928' },
    ]);
    const groups = groupRecords(rows, FETCHED);
    expect(groups.map((g) => [g.country, g.area.label, g.region]).sort()).toEqual([['FR', 'Paris', 'Ile-de-France'], ['US', 'Paris', 'Texas']]);
  });
  it('GDELT ohne Koordinaten oder nur mit Land: gezählt, aber kein Ereignispunkt', () => {
    const rows = gdelt((r) => [{ ...r[0], ActionGeo_Lat: '', ActionGeo_Long: '' }, r[2]]);
    expect(rows.map((r) => [r.lat, r.precision])).toEqual([[null, null], [null, 'country']]);
    const groups = groupRecords(rows, FETCHED);
    expect(groups.map((g) => [g.country, g.lat, g.precision])).toEqual(expect.arrayContaining([['IL', null, 'country'], ['CA', null, 'country']]));
    for (const g of groups) expect(groupItem(g, layerOf(g), FETCHED)).toBeNull();
  });
  it('Nachricht ohne sicheren Ort (vom Nachrichtenmodul nicht verortet) bleibt landesgenau', () => {
    const r = rec(art({ title: 'Warnstreik bei der Bahn in Buchholz', feed_id: 'ndr-sh', region: 'Schleswig-Holstein' }));
    expect(r).toMatchObject({ lat: null, precision: 'country', area: { precision: 'country' } });
  });
});

describe('Keine Identifizierung von Teilnehmern', () => {
  it('GDELT-Akteursnamen landen nirgends; nur Akteurstypen als Gruppen', () => {
    const groups = groupRecords(gdelt(), FETCHED);
    const text = JSON.stringify(groups) + groups.map(protestBrief).join('\n');
    for (const name of ['POPULATION', 'PALESTINIAN', 'MEXICO']) expect(text).not.toContain(name);
    expect(groups.find((g) => g.area.label === 'Gaza')!.groups.map((g) => g.de)).toEqual(['Zivilbevölkerung']);
  });
  it('Faktenblatt für GOTHAM AI nennt Quellen, Status, Zählungen und Artikel', () => {
    const brief = protestBrief(groupRecords(berlin(), MORNING)[0]);
    expect(brief).toMatch(/Status: Angemeldet/);
    expect(brief).toMatch(/Einträge: \d+; Artikel: 0; Veranstaltungen: 1 \(amtlich/);
    expect(brief).toMatch(/Quellen: Versammlungen Berlin \(official, Land Berlin/);
  });
});

/* ── Zusammenspiel mit dem nachgebildeten Kern ────────────────────────── */
const enabledSources = (...ids: string[]) => ({ table }: { table: string }): Row[] => (table === 'sources' ? ids.map((id) => ({ id, enabled: 1 })) : []);

async function world(opts: { berlin?: unknown; gdelt?: 'ok' | 'blocked'; news?: ArticleRow[]; stored?: Row[] } = {}) {
  const zip = await zipBase64('20261217210000.export.CSV', gdeltTsv());
  const upserts: Row[][] = [];
  rpc.mockImplementation(rpcMock({
    'repo.list': (q) => (q.table === 'news_articles' ? (opts.news ?? []) : enabledSources()(q)),
    'events.query': () => opts.stored ?? [],
    'events.upsert_many': ({ events }) => { upserts.push(events as Row[]); return { inserted: 0, updated: events.length, skipped: 0 }; },
    'net.fetch': (req: NetRequest) => {
      if (req.url.includes('berlin.de')) return netResponse(opts.berlin ?? JSON.parse(sample('berlin_versammlungen.json')));
      if (opts.gdelt === 'blocked') return req.responseType === 'json' ? (() => { throw new CoreError({ code: 'invalid', message: 'x', detail: { excerpt: BLOCK } }); })() : netResponse(BLOCK);
      if (req.url.endsWith('lastupdate.txt')) return netResponse(sample('gdelt_lastupdate.txt'));
      if (req.url.includes('.export.CSV.zip')) {
        if (!req.url.includes('20261217210000')) throw new CoreError({ code: 'http_status', message: '404', detail: { status: 404 } });
        return netResponse(zip);
      }
      throw new CoreError({ code: 'network', message: `unerwartet: ${req.url}` });
    },
  }));
  return upserts;
}

describe('groupProtests: Quellenangaben und Zustände', () => {
  afterEach(() => vi.useRealTimers());
  it('jede Gruppe trägt ihre Quellen; ACLED und GKG melden „aus“ statt „keine Treffer“', async () => {
    await world({ news: [art({ title: 'Falun-Gong-Anhänger demonstrieren gegen Verfolgung in China', feed_id: 'rbb', place: 'Berlin', lat: 52.52, lon: 13.4 })] });
    const o = await groupProtests({ from: Date.UTC(2026, 11, 17), to: Date.UTC(2026, 11, 18) }, { now: NOON });
    const state = Object.fromEntries(o.sources.map((s) => [s.sourceId, s.state]));
    expect(state).toMatchObject({ 'berlin-versammlungen': 'ok', 'gdelt-events': 'ok', news: 'ok', acled: 'disabled', 'gdelt-gkg': 'disabled', events: 'empty' });
    expect(o.groups.every((g) => g.sources.length > 0 && g.sources.every((s) => s.license !== undefined))).toBe(true);
    expect(o.totals).toMatchObject({ groups: 4, entries: 7, notPlaced: 1 });
    expect(o.totals.byStatus).toMatchObject({ confirmed: 1, ended: 1, unconfirmed: 2 });
  });
  it('fällt GDELT aus, bleiben die anderen Quellen; „gesperrt“ steht getrennt', async () => {
    await world({ gdelt: 'blocked' });
    const o = await groupProtests({ from: Date.UTC(2026, 11, 17), to: Date.UTC(2026, 11, 18) }, { now: MORNING });
    expect(o.sources.find((s) => s.sourceId === 'gdelt-events')).toMatchObject({ state: 'blocked' });
    expect(o.groups.map((g) => g.status)).toEqual(['registered', 'registered']);
  });
  it('leere amtliche Liste heißt „keine Treffer“, nicht Fehler', async () => {
    await world({ berlin: { results: { count: 0 }, index: [] } });
    const o = await groupProtests({ from: Date.UTC(2026, 11, 17), to: Date.UTC(2026, 11, 18) }, { now: MORNING });
    expect(o.sources.find((s) => s.sourceId === 'berlin-versammlungen')).toMatchObject({ state: 'empty', count: 0 });
  });
  it('ältere Zeiträume kommen aus dem Verlauf und sind so gekennzeichnet', async () => {
    const stored = groupItem(groupRecords(berlin(), MORNING)[0], 'demo-announcements', MORNING)!;
    await world({ stored: [{ id: stored.id, status: 'ended', props_json: stored.props, layer_id: 'demo-announcements' }] });
    const o = await groupProtests({ from: Date.UTC(2026, 10, 1), to: Date.UTC(2026, 10, 2) }, { now: NEXT_DAY + 40 * 24 * H });
    expect(o.sources.find((s) => s.sourceId === 'berlin-versammlungen')!.state).toBe('skipped');
    expect(o.groups).toHaveLength(1);
    expect(o.groups[0]).toMatchObject({ historic: true, status: 'ended', records: [] });
  });
});

describe('Protest-Ebenen', () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
  const signal = () => new AbortController().signal;
  it('jede Gruppe in genau einer Ebene; Kennung ohne Dubletten; Popup-Angaben in props', async () => {
    await world();
    const [reports, announcements, strikes] = await Promise.all((['protest-reports', 'demo-announcements', 'strikes'] as const).map((id) => protestLayer(id, { signal: signal() }, MORNING)));
    const ids = [...reports, ...announcements, ...strikes].map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(announcements).toHaveLength(2);
    expect(reports.map((i) => i.title)).toEqual(['Demonstration – Gaza']);
    expect(strikes).toEqual([]); // Streik der Probe ist nur landesgenau (Kanada)
    expect(announcements[0].props).toMatchObject({ entries: expect.any(Number), events: { exact: true }, articleCount: 0, statusLabel: { de: 'Angemeldet' }, official: true, precision: 'city' });
    expect(reports[0]).toMatchObject({ status: 'unconfirmed', sourceId: 'gdelt-events', sourceName: 'GDELT Events (Export)', props: { entries: 2, articleCount: 1, reportedArticles: 6 } });
  });
  it('fallen alle Quellen einer Ebene aus, meldet sie einen Fehler statt „keine Treffer“', async () => {
    await world({ gdelt: 'blocked' });
    const impl = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (cmd: string, args: any) => (cmd === 'repo.list' && args.table === 'news_articles' ? Promise.reject(new CoreError({ code: 'internal', message: 'db' })) : impl(cmd, args)));
    const err = await protestLayer('protest-reports', { signal: signal() }, MORNING).catch((e) => e);
    expect(err).toMatchObject({ name: 'SourceError' });
    expect(['blocked', 'http']).toContain(err.kind);
    // Mit einer erreichbaren Quelle (Berlin) bleibt die Ankündigungs-Ebene nutzbar
    resetProtestCache();
    expect(await protestLayer('demo-announcements', { signal: signal() }, MORNING)).toHaveLength(2);
  });
  it('N6: verschwundene Anzeige vor dem Termin → abgesagt, nach dem Termin → beendet; nichts bei unvollständiger Liste', async () => {
    const gone = (id: string, end: number) => ({ id, status: 'registered', source_id: 'berlin-versammlungen', title: 'Alt', props_json: { official: true, end, recordIds: [`berlin-versammlungen:${id}`] } });
    const full = { results: { count: 3 }, index: JSON.parse(sample('berlin_versammlungen.json')).index };
    const upserts = await world({ berlin: full, stored: [gone('900', MORNING + 48 * H), gone('901', MORNING - 2 * H), gone('2', MORNING + 9 * H)] });
    await protestLayer('demo-announcements', { signal: signal() }, MORNING);
    await flush();
    const written = upserts.flat().map((e) => [e.id, e.status]);
    expect(written).toEqual([['900', 'cancelled'], ['901', 'ended']]); // '2' steht noch in der Liste
    resetProtestCache();
    const partial = await world({ stored: [gone('900', MORNING + 48 * H)] }); // Probe: 3 von 1228, unvollständig
    await protestLayer('demo-announcements', { signal: signal() }, MORNING);
    await flush();
    expect(partial.flat()).toEqual([]);
  });
});

it('Probe der GDELT-Zeilen hat 61 Spalten', () => {
  expect(gdeltSample().columns).toHaveLength(61);
});
