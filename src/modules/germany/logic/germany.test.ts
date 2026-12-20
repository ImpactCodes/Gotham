/**
 * Deutschland-Logik: Autobahn-Abrufe je Straße (begrenzt parallel, Teilausfälle, Dubletten), Verkehrskennzahlen,
 * Bahnmeldungen aus Nachrichten, Zusammenfassung für die Deutschland-Ansicht und Zuordnung 07.7 → Ebenen.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest, NetResponse } from '@/core/contracts';
import type { LayerState } from '@/core/layer-runtime';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import type { GeoItem, LayerDef } from '@/core/types';
import publicLayers from '@/layers/germany-public.layers';
import hazardLayers from '@/layers/germany-hazards.layers';
import newsLayers from '@/layers/news.layers';
import webcamLayers from '@/layers/webcams.layers';
import sources from '@/sources/traffic-de.source';
import weatherSources from '@/sources/weather.source';
import type { ArticleRow } from '@/modules/news/logic/types';
import { trafficItem } from './parse';
import { railLayer } from './rail';
import {
  GERMANY_TOPICS, germanySummary, isRailDisruption, loadDwdWarnapp, loadDwdWarnList, loadRailNews, loadTrafficEvents, RAIL_AVAILABILITY, trafficStats,
  useAutobahnStatus,
} from './index';
import { trafficLayer } from './traffic';

const sample = (f: string) => JSON.parse(readFileSync(`docs/research/samples/${f}`, 'utf8'));
const WARNING = sample('autobahn_A1_warning.json');
const CLOSURE = sample('autobahn_A1_closure.json');
/** Baustellenprobe fehlt; die Sperrungen der Probe sind Baustellen und dienen umbenannt als Baustellenliste derselben Vorgänge */
const ROADWORKS = { roadworks: [...CLOSURE.closure, { ...CLOSURE.closure[0], identifier: 'nur-baustelle-1', isBlocked: 'false', future: false }] };

type Body = unknown | ((req: NetRequest) => NetResponse);
let answers: Record<string, Body> = {};
const net = (req: NetRequest): NetResponse => {
  const path = new URL(req.url).pathname.replace('/o/autobahn/', '');
  const a = answers[path || 'roads'];
  if (a === undefined) return netResponse({ [path.split('/').pop()!]: [] });
  return typeof a === 'function' ? (a as (r: NetRequest) => NetResponse)(req) : netResponse(a);
};
const fail = (code: string, status?: number) => () => { throw new CoreError({ code, message: `${code} ${status ?? ''}`, detail: { status, body: '' } }); };
const core = (h: RpcHandlers = {}) => rpc.mockImplementation(rpcMock({ 'net.fetch': net, ...h }));
const fetchCount = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').length;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  answers = { roads: { roads: ['A1', 'A7', 'A23'] }, 'A1/services/warning': WARNING, 'A1/services/closure': CLOSURE, 'A1/services/roadworks': ROADWORKS };
  core();
  resetCore(sources);
  useAutobahnStatus.setState({}, true);
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Autobahn: Abruf aller Straßen', () => {
  it('fragt je Straße und Dienst einmal, höchstens vier gleichzeitig', async () => {
    let open = 0, peak = 0;
    answers.roads = { roads: Array.from({ length: 12 }, (_, i) => `A${i + 1}`) };
    core({ 'net.fetch': async (req) => { open++; peak = Math.max(peak, open); await new Promise((r) => setTimeout(r, 5)); open--; return net(req); } });
    const { events, status } = await loadTrafficEvents(['warning', 'closure']);
    expect(fetchCount()).toBe(1 + 12 * 2);
    expect(peak).toBeLessThanOrEqual(4);
    expect(events).toHaveLength(4);
    expect(status).toMatchObject({ roads: 12, requests: 24, failed: [] });
  });
  it('Sperrung schlägt Baustelle bei gleicher Kennung', async () => {
    const { events } = await loadTrafficEvents(['closure', 'roadworks']);
    const byId = Object.fromEntries(events.map((e) => [e.id, e.kind]));
    expect(byId[CLOSURE.closure[0].identifier]).toBe('closure');
    expect(byId['nur-baustelle-1']).toBe('roadworks');
    expect(events).toHaveLength(3);
  });
  it('Teilausfall: Rest bleibt, die Lücke steht im Status', async () => {
    answers['A7/services/warning'] = fail('http_status', 503);
    const items = await trafficLayer('de-traffic', ['warning'], { signal: new AbortController().signal });
    expect(items).toHaveLength(2);
    expect(useAutobahnStatus.getState()['de-traffic']).toMatchObject({ roads: 3, requests: 3, failed: [{ road: 'A7', kind: 'warning', failKind: 'http' }] });
  });
  it('mehr als die Hälfte ausgefallen: Abruf fehlgeschlagen mit Zahl und Grund', async () => {
    answers['A7/services/warning'] = fail('timeout');
    answers['A23/services/warning'] = fail('timeout');
    await expect(loadTrafficEvents(['warning'])).rejects.toMatchObject({ kind: 'timeout', message: expect.stringContaining('2 von 3') });
  });
  it('alles ausgefallen: Fehlerart des Anbieters, keine leere Liste', async () => {
    answers = { roads: { roads: ['A1'] }, 'A1/services/warning': fail('rate_limited', 429) };
    await expect(loadTrafficEvents(['warning'])).rejects.toMatchObject({ kind: 'rate_limited' });
    resetCore(sources); // 429 pausiert die Quelle; der nächste Fall beginnt frisch
    answers = { roads: fail('blocked', 200) };
    await expect(loadTrafficEvents(['warning'])).rejects.toMatchObject({ kind: 'blocked' });
  });
  it('keine Meldungen ist ein gültiges Ergebnis', async () => {
    answers = { roads: { roads: ['A7'] } };
    expect((await loadTrafficEvents(['warning', 'closure'])).events).toEqual([]);
  });
  it('Abbruch bricht alle Abrufe ab', async () => {
    const c = new AbortController();
    c.abort();
    await expect(loadTrafficEvents(['warning'], c.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('Verkehrskennzahlen', () => {
  it('zählt Arten, Sperrungen, Staus, Straßen und längsten Zeitverlust', async () => {
    const { events } = await loadTrafficEvents(['warning', 'closure', 'roadworks']);
    const items: GeoItem[] = events.map((e) => trafficItem(e, 'x'));
    items.push({ ...items[0], id: 'other', sourceId: 'news-x' }); // fremde Objekte zählen nicht
    const s = trafficStats([...items, items[0]]);
    expect(s).toMatchObject({ total: 5, warnings: 2, closures: 2, roadworks: 1, future: 2, jams: 1, blocked: 0 });
    expect(s.byRoad).toEqual([{ road: 'A1', count: 5 }]);
    expect(s.longestDelays).toEqual([{ id: `autobahn:${WARNING.warning[0].identifier}`, road: 'A1', title: 'A1 | Gevelsberg - Wuppertal-Nord', delayMin: 7 }]);
  });
});

describe('Bahnverkehrsmeldungen', () => {
  it('erkennt Bahnstörungen, nicht Autobahn, „im Zuge" oder Zugspitze', () => {
    for (const t of [
      'Bahnstreik: GDL legt Fernverkehr lahm', 'S-Bahn Hamburg: Störung auf der S1', 'Zugausfälle nach Oberleitungsschaden bei Hannover',
      'Strecke Hamburg–Kiel gesperrt, Schienenersatzverkehr eingerichtet', 'Hauptbahnhof Köln nach Bombenfund evakuiert', 'ICE entgleist bei Fulda',
    ]) expect(isRailDisruption(t), t).toBe(true);
    for (const t of [
      'Unfall auf der Autobahn: A7 Richtung Norden gesperrt', 'Im Zuge der Ermittlungen wurde die Straße gesperrt', 'Neuer Bahnhofsvorplatz feierlich eröffnet',
      'Zugspitze: Seilbahn wegen Sturm eingestellt', 'Landtag beschließt Haushalt',
    ]) expect(isRailDisruption(t), t).toBe(false);
  });
  const row = (id: string, title: string, lat: number | null, cluster: string | null = null): ArticleRow => ({
    id, feed_id: 'ndr-sh', publisher: 'NDR', title, summary: null, url: `https://www.ndr.de/${id}`, published_at: Date.now() - 3_600_000,
    fetched_at: Date.now(), scope: 'DE', category: 'schleswig-holstein', lang: 'de', region: 'Schleswig-Holstein', country: 'DE',
    lat, lon: lat == null ? null : 10.13, place: lat == null ? null : 'Kiel', priority: 0, cluster_id: cluster, agency: null,
  });
  const ROWS = [
    row('a1', 'Kiel: Weichenstörung – Regionalbahn fällt aus', 54.32, 'c1'),
    row('a2', 'Weichenstörung in Kiel: Züge fallen aus', 54.32, 'c1'),
    row('b1', 'Kiel: Neue Fahrradstraße eröffnet', 54.32),
    row('d1', 'Bahnstreik trifft ganz Schleswig-Holstein', null),
  ];
  it('Ebene: nur Meldungen mit sicherem Ort, eine Markierung je Ereignis, Kennung wie in den Nachrichtenebenen', async () => {
    const seen: unknown[] = [];
    core({ 'repo.list': (q) => { seen.push(q); return q.table === 'news_articles' ? ROWS.filter((r) => !(q.where ?? []).some(([c, op]) => c === 'lat' && op === 'notnull') || r.lat != null) : []; } });
    const items = await railLayer('de-rail', { from: 0 });
    expect(items.map((i) => [i.id, i.props?.articles])).toEqual([['news:c1', 2]]);
    expect(items[0]).toMatchObject({ layerId: 'de-rail', category: 'rail', props: { icon: 'train', media: true } });
    expect(JSON.stringify(seen[0])).toContain('"scope","=","DE"');
    const list = await loadRailNews();
    expect(list.map((c) => c.id).sort()).toEqual(['c1', 'd1']);
  });
  it('amtliche Bahnmeldungen sind ehrlich als nicht verfügbar begründet', () => {
    expect(RAIL_AVAILABILITY).toMatchObject({ official: 'unavailable', newsLayer: 'de-rail' });
    expect(RAIL_AVAILABILITY.reason.de).toContain('DB API Marketplace');
  });
});

describe('Deutschland-Ansicht', () => {
  const ALL: LayerDef[] = [...publicLayers, ...hazardLayers, ...newsLayers, ...webcamLayers];
  it('jedes Thema aus 07.7 hat genau eine vorhandene Ebene', () => {
    expect(GERMANY_TOPICS.map((t) => t.de)).toEqual([
      'Polizeipressemitteilungen', 'Feuerwehrberichte', 'DWD-Warnungen', 'Hochwasserwarnungen', 'PEGELONLINE-Messstellen', 'Regionale Nachrichten',
      'Verkehrsstörungen', 'Öffentliche Baustellen', 'Bahnverkehrsmeldungen', 'Öffentliche Einrichtungen', 'Restaurants und Gewerbe', 'Öffentliche Webcams',
    ]);
    for (const t of GERMANY_TOPICS) expect(ALL.some((l) => l.id === t.layerId), t.layerId).toBe(true);
  });
  it('fasst Zustände zusammen; Polizei und Feuerwehr getrennt gezählt', () => {
    const item = (id: string, category: string, lon = 10.1): GeoItem => ({ id, layerId: 'news-police', lat: 54.3, lon, title: id, category, fetchedAt: 1, sourceId: 's', sourceName: 's' });
    const states: Record<string, LayerState> = {
      'news-police': { status: 'ok', items: [item('p1', 'police'), item('p2', 'police', 13), item('f1', 'fire')], total: 3, visible: 2, stale: false, historic: false, fetchedAt: 5 },
      'de-traffic': { status: 'error', items: [], total: 0, visible: 0, stale: true, historic: false, error: Object.assign(new Error('Abruf fehlgeschlagen'), { kind: 'http' }) as never },
      'de-facilities': { status: 'zoom', items: [], total: 0, visible: 0, stale: false, historic: false, note: { de: 'Zum Laden hineinzoomen.', en: 'Zoom in to load.' } },
    };
    const s = germanySummary(states, {}, {}, [9, 53, 11, 55]);
    const topic = (id: string) => s.topics.find((t) => t.id === id)!;
    expect(topic('police')).toMatchObject({ status: 'ok', total: 2, visible: 1, fetchedAt: 5 });
    expect(topic('fire')).toMatchObject({ total: 1, visible: 1 });
    expect(topic('traffic')).toMatchObject({ status: 'error', error: 'Abruf fehlgeschlagen', stale: true });
    expect(topic('facilities')).toMatchObject({ status: 'zoom', note: { de: 'Zum Laden hineinzoomen.' } });
    expect(topic('dwd')).toMatchObject({ status: 'off', total: 0 });
    expect(s).toMatchObject({ active: 3, failed: 1, rail: RAIL_AVAILABILITY });
  });
  it('Einrichtungen und Gewerbe nennen, woher die Objekte gerade stammen; nicht bei Zoomsperre', () => {
    const origin = (de: string, partial: boolean) => ({ label: { de, en: de }, providers: [], hosts: [], partial, fromCache: false, dataAt: null });
    const poi = {
      'de-business': { at: 1, runs: [], failures: [], subset: ['restaurant' as const], partial: true, origin: origin('Photon (komoot), Teilergebnis: höchstens 50 nächste Objekte je Abruf, nur Name und Anschrift', true) },
      'de-facilities': { at: 1, runs: [], failures: [], subset: [], partial: false, origin: origin('OpenStreetMap über maps.mail.ru (VK Maps)', false) },
    };
    const states: Record<string, LayerState> = {
      'de-business': { status: 'ok', items: [], total: 12, visible: 12, stale: false, historic: false, fetchedAt: 5 },
      'de-facilities': { status: 'zoom', items: [], total: 0, visible: 0, stale: false, historic: false },
    };
    const s = germanySummary(states, {}, poi);
    expect(s.topics.find((t) => t.id === 'business')).toMatchObject({ partial: true, origin: { de: expect.stringContaining('Photon (komoot), Teilergebnis') } });
    expect(s.topics.find((t) => t.id === 'facilities')).toMatchObject({ partial: false, origin: null });
    expect(s.topics.find((t) => t.id === 'traffic')).toMatchObject({ origin: null, partial: false });
  });
});

describe('DWD-Warnliste mit Vorabinformationen (Wunsch 3 aus U12)', () => {
  /** Aufbau wie `dwd_warnings_json_head.txt` (echte Antwort, gekürzt); Einträge daraus übernommen, die Vorabinformation ist eine Testeingabe */
  const head = readFileSync('docs/research/samples/dwd_warnings_json_head.txt', 'utf8');
  const nebel = JSON.parse(/"103401000":\[(\{.*?\})\]/.exec(head)![1]);
  const body = (extra: Record<string, unknown> = {}) => `warnWetter.loadWarnings(${JSON.stringify({
    time: 1797541085000,
    warnings: {
      103401000: [nebel],
      101001000: [{ state: 'Schleswig-Holstein', stateShort: 'SH', level: 3, start: 1797550000000, end: 1797560000000, regionName: 'Stadt Flensburg', event: 'STURMBÖEN', headline: 'Amtliche WARNUNG vor STURMBÖEN' }],
    },
    vorabInformation: {
      101002000: [{ state: 'Schleswig-Holstein', stateShort: 'SH', level: 1, start: 1797600000000, end: 1797650000000, regionName: 'Stadt Kiel', event: 'VORABINFORMATION UNWETTER', headline: 'Vorabinformation UNWETTER vor ORKANBÖEN' }],
    },
    ...extra,
  })});`;
  it('liefert Warnungen und Vorabinformationen getrennt, mit Abrufzeit; Filter nach Land über Name oder DWD-Kürzel', async () => {
    resetCore([...sources, ...weatherSources]);
    core({ 'net.fetch': () => netResponse(body(), { fetchedAt: 1797541200000 }) });
    const all = await loadDwdWarnList();
    expect(all).toMatchObject({ time: 1797541085000, fetchedAt: 1797541200000, stale: false });
    expect(all.warnings.map((w) => [w.region, w.level, w.stateShort])).toEqual([['Stadt Flensburg', 3, 'SH'], ['Stadt Delmenhorst', 2, 'NS']]);
    expect(all.advance).toEqual([expect.objectContaining({ region: 'Stadt Kiel', advance: true, event: 'VORABINFORMATION UNWETTER' })]);
    const sh = await loadDwdWarnList({ states: ['SH'] });
    expect([sh.warnings.length, sh.advance.length]).toEqual([1, 1]);
    expect((await loadDwdWarnList({ states: ['niedersachsen'] })).warnings.map((w) => w.region)).toEqual(['Stadt Delmenhorst']);
    expect((await loadDwdWarnapp()).warnings).toHaveLength(3);
  });
  it('Sperrseite ist ein Fehler, keine leere Liste', async () => {
    resetCore([...sources, ...weatherSources]);
    core({ 'net.fetch': () => netResponse('<!DOCTYPE html><html><head><title>Access Denied</title></head><body></body></html>') });
    await expect(loadDwdWarnList()).rejects.toMatchObject({ kind: 'blocked' });
  });
});
