/**
 * Ebenen Geopolitik (07.1) und Sicherheitslage (07.2): Vollständigkeit, Laden gegen die Proben, Ländermarker ohne
 * erfundenen Ort, Sperrseite und leere Antwort als Fehler (nie „keine Treffer“), Dubletten zwischen verwandten Ebenen
 * über die echte Laufzeit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest, Row } from '@/core/contracts';
import { getLayer, startLayerRuntime } from '@/core/layer-runtime';
import { register } from '@/core/registry-store';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { useMap } from '@/core/store';
import { netResponse, resetCore, rpcMock } from '@/core/testing';
import type { GeoItem, LayerDef } from '@/core/types';
import { resetConflictCache } from '@/modules/conflict/logic';
import { forgetSecrets } from '@/modules/conflict/logic/shared';
import { BLOCK, gdeltTsv, sample, sanctionsSample, travelSample, zipBase64 } from '@/modules/conflict/logic/test-fixtures';
import { resetProtestCache } from '@/modules/protests/logic/load';
import airspace from '@/sources/airspace.source';
import assemblies from '@/sources/assemblies.source';
import conflictSources from '@/sources/conflict.source';
import gdelt, { clearGdeltCache } from '@/sources/gdelt.source';
import hazards from '@/sources/hazards.source';
import sanctions from '@/sources/sanctions.source';
import travel from '@/sources/travel.source';
import aviationLayers from './aviation.layers';
import geopolitics from './geopolitics.layers';
import germany from './germany-hazards.layers';
import nature from './nature.layers';
import newsLayers from './news.layers';
import security from './security.layers';

const NOW = Date.UTC(2026, 11, 17, 21, 10);
const SOURCES = [...gdelt, ...assemblies, ...conflictSources, ...travel, ...sanctions, ...airspace, ...hazards];
const MINE = [...geopolitics, ...security];
const byId = (id: string) => MINE.find((l) => l.id === id)!;
const ids = (items: GeoItem[]) => items.map((i) => i.id).sort();
const ctx = () => ({ bbox: [-180, -85, 180, 85] as [number, number, number, number], zoom: 2, from: NOW - 86_400_000, to: NOW, live: true, signal: new AbortController().signal });
const load = (l: LayerDef) => l.load!(ctx());

/** Abgewandelte GDACS-Probe: das erste Ereignis mit Alarmstufe Orange (die Probe enthält nur Grün) */
const gdacsOrange = () => {
  const d = JSON.parse(sample('gdacs_EVENTS4APP.json'));
  d.features[0].properties.alertlevel = 'Orange';
  return d;
};
const PEACE = { results: { bindings: [
  { c: { value: 'http://www.wikidata.org/entity/Q10' }, cLabel: { value: 'Mission A' }, coord: { value: 'Point(35.5 33.2)' }, countries: { value: 'LB' } },
  { c: { value: 'http://www.wikidata.org/entity/Q11' }, cLabel: { value: 'Mission B' }, countries: { value: 'SS' } },
  { c: { value: 'http://www.wikidata.org/entity/Q12' }, cLabel: { value: 'Mission C' }, countries: { value: 'CY|LB' } },
] } };

let news: Row[] = [];
let zip = '';
const art = (title: string, p: Partial<Row> = {}): Row => ({
  id: title, feed_id: 'un-world', publisher: 'United Nations', title, summary: null, url: `https://example.org/${encodeURIComponent(title)}`, published_at: NOW - 3_600_000,
  fetched_at: NOW - 3_500_000, scope: 'WORLD', category: 'diplomacy', lang: 'en', region: null, country: 'CH', lat: 46.2, lon: 6.15, place: 'Genf', priority: 0, cluster_id: null, agency: null, ...p,
});

const net = (req: NetRequest) => {
  const { url } = req;
  const json = (body: unknown) => netResponse(body);
  if (url.startsWith('https://query.wikidata.org/')) return json(decodeURIComponent(url).includes('peacekeeping') ? PEACE : JSON.parse(sample('wikidata_ongoing_conflicts.json')));
  if (url.startsWith('https://ucdp.uu.se/')) return netResponse(url.endsWith('/downloads/') ? '<html><body><a href="/downloads/candidateged/GEDEvent_v26_0_10.csv">x</a></body></html>' : sample('ucdp_candidate_ged_head.csv'));
  if (url.startsWith('https://api.unhcr.org/')) return json(JSON.parse(sample('unhcr_population.json')));
  if (url.startsWith('https://www.sanctionsmap.eu/')) return json(sanctionsSample());
  if (url.startsWith('https://cadataapi.state.gov/')) return json(travelSample());
  if (url.startsWith('https://www.easa.europa.eu/')) return netResponse(`<html><body>${sample('easa_czib_list_excerpt.txt')}</body></html>`);
  if (url.startsWith('https://www.gdacs.org/')) return json(gdacsOrange());
  if (url.includes('/mowas/mapData.json')) return json(JSON.parse(sample('nina_mowas_mapData.json')));
  if (url.includes('/katwarn/mapData.json')) return json([]);
  if (url.endsWith('.geojson') && url.includes('warnung.bund.de')) return json(JSON.parse(sample('nina_warning_geojson.json')));
  if (url.endsWith('lastupdate.txt')) return netResponse(sample('gdelt_lastupdate.txt'));
  if (url.includes('20261217210000.export.CSV.zip')) return netResponse(zip);
  if (url.includes('berlin.de')) return json(JSON.parse(sample('berlin_versammlungen.json')));
  throw new CoreError({ code: 'http_status', message: '404', detail: { status: 404 } });
};

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  news = [];
  // Abgewandelte GDELT-Probe: Erklärungen (01) und Konsultationen (04) an einem Ort, aus verschiedenen Artikeln
  zip = await zipBase64('20261217210000.export.CSV', gdeltTsv((r) => [
    ...r,
    { ...r[0], GlobalEventID: '11', EventCode: '010', EventBaseCode: '010', EventRootCode: '01', SOURCEURL: 'https://a.example/1' },
    { ...r[0], GlobalEventID: '12', EventCode: '012', EventBaseCode: '012', EventRootCode: '01', SOURCEURL: 'https://b.example/2' },
    { ...r[0], GlobalEventID: '13', EventCode: '040', EventBaseCode: '040', EventRootCode: '04', SOURCEURL: 'https://c.example/3' },
    { ...r[0], GlobalEventID: '14', EventCode: '042', EventBaseCode: '042', EventRootCode: '04', SOURCEURL: 'https://d.example/4' },
    { ...r[0], GlobalEventID: '15', EventCode: '010', EventBaseCode: '010', EventRootCode: '01', ActionGeo_FeatureID: '999', ActionGeo_Lat: '10', ActionGeo_Long: '10', SOURCEURL: 'https://e.example/5' },
  ]));
  rpc.mockReset();
  rpc.mockImplementation(rpcMock({ 'net.fetch': net, 'repo.list': (q) => (q.table === 'news_articles' ? news : []) }));
  resetCore(SOURCES);
  clearGdeltCache();
  resetConflictCache();
  resetProtestCache();
  forgetSecrets();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  useMap.setState({ bbox: [-180, -85, 180, 85], zoom: 2, ready: true, preset: '24h', playhead: null });
});

describe('Vollständigkeit nach 07.1 und 07.2', () => {
  it('alle Ebenen sind da, beschrieben und eindeutig', () => {
    expect(geopolitics.map((l) => l.id)).toEqual([
      'conflict-zones', 'political-events', 'protest-reports', 'demo-announcements', 'strikes', 'sanctions', 'international-crises', 'diplomacy', 'travel-advisories',
      'humanitarian-crises', 'displacement',
    ]);
    expect(security.map((l) => l.id)).toEqual([
      'conflict-regions', 'conflict-events', 'military-news', 'exercises', 'airspace-restrictions', 'security-warnings', 'gnss-interference', 'peacekeeping', 'civil-protection',
    ]);
    for (const l of geopolitics) expect(l.category, l.id).toBe('geopolitics');
    for (const l of security) expect(l.category, l.id).toBe('security');
    for (const l of MINE) {
      expect(l.coverage.de && l.description.de && l.description.en && l.attribution, l.id).toBeTruthy();
      expect(l.load || l.blocked, l.id).toBeTruthy();
    }
    const all = [...MINE, ...aviationLayers, ...germany, ...nature, ...newsLayers].map((l) => l.id);
    expect(new Set(all).size).toBe(all.length);
    expect(all.some((id) => /hotspot/.test(id))).toBe(false); // gehört dem Hotspot-Paket
  });
  it('GPS-/GNSS-Störungen: gesperrt mit Grund, ohne Ladefunktion', () => {
    const gnss = byId('gnss-interference');
    expect(gnss.load).toBeUndefined();
    expect(gnss.blocked!()!.de).toMatch(/GPSJam.*Entscheidung des Nutzers/);
    expect(gnss.sourceIds).toEqual(['gpsjam']);
  });
  it('Protest-Ebenen öffnen das Protest-Fenster, Konfliktzonen die Konfliktakte, Meldungen den Artikel', () => {
    expect(['protest-reports', 'demo-announcements', 'strikes'].map((id) => [byId(id).inspector, byId(id).icon])).toEqual([['protest', 'megaphone'], ['protest', 'megaphone'], ['protest', 'people']]);
    expect(byId('conflict-zones').inspector).toBe('conflict');
    expect(['diplomacy', 'military-news', 'exercises'].map((id) => byId(id).inspector)).toEqual(['article', 'article', 'article']);
  });
});

describe('Laden gegen die Proben', () => {
  it('Konfliktzonen, Regionen und Ereignisse', async () => {
    expect(ids(await load(byId('conflict-zones')))).toEqual(['conflict-wikidata:Q123036458', 'conflict-wikidata:Q2946372']);
    const regions = await load(byId('conflict-regions'));
    expect(regions.map((i) => [i.title, i.props!.precision, i.props!.aggregated])).toEqual([
      ['Laghman province: 1 Ereignisse, 1 Todesopfer', 'region', true], ['Kandahar province: 1 Ereignisse, 0 Todesopfer', 'region', true],
    ]);
    const events = await load(byId('conflict-events'));
    expect(events.map((i) => [i.id, i.eventTime, i.props!.precision])).toEqual([['ucdp:644785', Date.UTC(2026, 9, 6), 'city'], ['ucdp:646146', Date.UTC(2026, 9, 18), 'city']]);
  });
  it('Länderangaben: Punkt am Landesmittelpunkt, als solcher gekennzeichnet (auch Russland, Mittelpunkt in countries.json korrigiert)', async () => {
    const travelItems = await load(byId('travel-advisories'));
    expect(travelItems).toHaveLength(1);
    expect(travelItems[0]).toMatchObject({ id: 'us-travel:OM', country: 'OM', severity: 3, props: { precision: 'country', level: 3 } });
    expect(ids(await load(byId('security-warnings')))).toEqual(['us-travel:OM']);
    expect((await load(byId('sanctions')))[0]).toMatchObject({ id: 'eu-sanctionsmap:AF', props: { precision: 'country', regimes: [{ adoptedBy: 'UN' }] } });
    expect(ids(await load(byId('airspace-restrictions')))).toEqual(['easa-czib:CZIB-2022-01', 'easa-czib:CZIB-2023-01', 'easa-czib:CZIB-2025-01', 'easa-czib:CZIB-2026-04', 'easa-czib:CZIB-2026-05', 'easa-czib:CZIB-2026-06', 'easa-czib:CZIB-2026-08']);
    const crises = await load(byId('international-crises'));
    expect(crises.map((i) => i.country).sort()).toEqual(['IQ', 'IR', 'JO', 'LB', 'RU', 'SD', 'UA']);
    expect(crises[0].props).toMatchObject({ derived: true, missingSource: null });
    expect((await load(byId('displacement'))).map((i) => [i.id, i.value])).toEqual([['unhcr:AFG', 5766586 + 384732 + 3199710]]);
  });
  it('Humanitäre Krisen: GDACS ab Orange; ReliefWeb ohne Freischaltung fehlt ohne Fehler', async () => {
    expect(ids(await load(byId('humanitarian-crises')))).toEqual(['gdacs:EQ:1583105']);
  });
  it('Friedensmissionen: hinterlegter Ort, sonst Einsatzland; mehrere Länder ohne Punkt', async () => {
    const items = await load(byId('peacekeeping'));
    expect(items.map((i) => [i.id, i.props!.precision])).toEqual([['conflict-wikidata:Q10', 'representative'], ['conflict-wikidata:Q11', 'country']]);
  });
  it('Zivilschutz: NINA-Meldungen unter eigener Ebene, gleiche Kennungen wie „Bevölkerungswarnungen“', async () => {
    const items = await load(byId('civil-protection'));
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) expect(i).toMatchObject({ layerId: 'civil-protection', id: expect.stringMatching(/^nina:/) });
  });
  it('Politische Ereignisse und Diplomatie aus GDELT: je Ort und Tag, nur mit zwei Artikeln', async () => {
    const pol = await load(byId('political-events'));
    expect(pol).toHaveLength(1);
    expect(pol[0]).toMatchObject({ title: 'Gaza: 2 kodierte Ereignisse', status: 'unconfirmed', props: { articles: 2, kind: 'media-coded', precision: 'city' } });
    news = [art('UN Security Council holds talks on ceasefire'), art('Wetter in Genf', { category: 'politics' })];
    const dip = await load(byId('diplomacy'));
    expect(dip.map((i) => i.title).sort()).toEqual(['Gaza: 2 kodierte Ereignisse', 'UN Security Council holds talks on ceasefire']);
  });
  it('Militärpolitische Nachrichten und Übungen trennen sich über Stichwörter', async () => {
    news = [
      art('Bundeswehr verlegt Truppen nach Litauen', { category: 'geopolitics', place: 'Vilnius', lat: 54.69, lon: 25.28 }),
      art('NATO-Manöver in der Ostsee beginnt', { category: 'geopolitics', place: 'Kiel', lat: 54.32, lon: 10.13 }),
      art('Börse in Frankfurt', { category: 'economy' }),
    ];
    expect((await load(byId('military-news'))).map((i) => i.title)).toEqual(['Bundeswehr verlegt Truppen nach Litauen']);
    expect((await load(byId('exercises'))).map((i) => i.title)).toEqual(['NATO-Manöver in der Ostsee beginnt']);
  });
  it('Verkehrsmeldungen mit „…manöver“ sind keine Übungen (echte Schlagzeile vom 18.12.2026)', async () => {
    news = [
      art('Unfall bei Lüchow: Mutter stirbt nach Ausweichmanöver - Dreijähriger überlebt', { category: 'regional', place: 'Lüchow', lat: 52.967, lon: 11.158 }),
      art('Überholmanöver auf der B5 endet im Graben', { category: 'regional', place: 'Husum', lat: 54.48, lon: 9.05 }),
      art('Großmanöver der Marine vor Rügen', { category: 'geopolitics', place: 'Rügen', lat: 54.42, lon: 13.4 }),
      art('Bundeswehr übt bei Manövern in Litauen', { category: 'geopolitics', place: 'Vilnius', lat: 54.69, lon: 25.28 }),
    ];
    expect((await load(byId('exercises'))).map((i) => i.title).sort()).toEqual(['Bundeswehr übt bei Manövern in Litauen', 'Großmanöver der Marine vor Rügen']);
  });
});

describe('Sperrseite mit HTTP 200 und leere Antwort sind Fehler, nie „keine Treffer“', () => {
  const networked = MINE.filter((l) => l.load && !['military-news', 'exercises'].includes(l.id));
  const respond = (mode: 'blocked' | 'empty') => (req: NetRequest) => {
    if (req.responseType === 'json') throw new CoreError({ code: 'invalid', message: mode, detail: mode === 'blocked' ? { excerpt: BLOCK } : { reason: 'empty' } });
    const body = mode === 'blocked' ? BLOCK : '';
    return netResponse(req.responseType === 'base64' ? btoa(body) : body);
  };
  it.each(networked.map((l) => [l.id, l] as const))('%s', async (_, layer) => {
    rpc.mockImplementation(rpcMock({ 'net.fetch': respond('blocked'), 'repo.list': (q) => (q.table === 'news_articles' ? [] : []) }));
    await expect(load(layer)).rejects.toMatchObject({ name: 'SourceError', kind: 'blocked' });
    resetCore(SOURCES); clearGdeltCache(); resetConflictCache(); resetProtestCache();
    rpc.mockImplementation(rpcMock({ 'net.fetch': respond('empty') }));
    await expect(load(layer)).rejects.toMatchObject({ name: 'SourceError', kind: 'bad_payload' });
  });
});

describe('Dubletten zwischen verwandten Ebenen (echte Laufzeit)', () => {
  let stop = () => {};
  afterEach(() => { stop(); vi.useRealTimers(); });
  const run = async (active: string[], layers: LayerDef[]) => {
    vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    register('layers', layers);
    useSettings.setState({ values: { ...DEFAULTS, 'map.layersInitialised': true, 'map.activeLayers': active }, loaded: true });
    stop = startLayerRuntime();
    await vi.advanceTimersByTimeAsync(50);
  };
  it('Sicherheitswarnungen und Reisewarnungen: das Land erscheint einmal, unter Reisewarnungen', async () => {
    await run(['travel-advisories', 'security-warnings'], MINE);
    expect(getLayer('travel-advisories')).toMatchObject({ status: 'ok', total: 1 });
    expect(getLayer('security-warnings')).toMatchObject({ status: 'empty', total: 0 });
  });
  it('Zivilschutz und NINA-Bevölkerungswarnungen: jede Meldung einmal, unter Deutschland', async () => {
    await run(['civil-warnings', 'civil-protection'], [...germany, ...MINE]);
    const civil = getLayer('civil-warnings');
    expect(civil.status).toBe('ok');
    expect(civil.total).toBeGreaterThan(0);
    expect(getLayer('civil-protection')).toMatchObject({ total: 0 });
  });
  it('Diplomatie und Nachrichten Welt: die Meldung bleibt bei Diplomatie', async () => {
    news = [art('UN Security Council holds talks on ceasefire')];
    rpc.mockImplementation(rpcMock({ 'net.fetch': (req) => (req.url.includes('gdelt') ? (() => { throw new CoreError({ code: 'network', message: 'aus' }); })() : net(req)), 'repo.list': (q) => (q.table === 'news_articles' ? news : []) }));
    await run(['news-world', 'diplomacy'], [...newsLayers, ...MINE]);
    expect(getLayer('diplomacy')).toMatchObject({ total: 1 });
    expect(getLayer('news-world')).toMatchObject({ total: 0 });
  });
});
