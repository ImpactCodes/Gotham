/**
 * Ebenen aus 07.7 dieses Pakets über die echte Laufzeit: Dubletten zwischen Verkehrsstörungen und Baustellen,
 * Zustand `zoom` unterhalb der Zoomstufe ohne Abruf, Ausfall der Overpass-Ausweichkette als Fehler mit Grund, Photon als
 * gekennzeichnetes Teilergebnis, Kachelspeicher bei Kartenbewegung, Teilausfall, Sperrgrund ohne Anbieter. Overpass- und
 * Geoapify-Antworten sind nachgebaut; Photon im Format der echten Probe `photon_reverse_poi.json`.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest, NetResponse } from '@/core/contracts';
import { getLayer, startLayerRuntime } from '@/core/layer-runtime';
import { register } from '@/core/registry-store';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { loadSources } from '@/core/source';
import { useMap } from '@/core/store';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import type { BBox } from '@/core/types';
import { clearPoiCache } from '@/modules/address/logic/cache';
import { resetChain } from '@/modules/address/logic/chain';
import { POI_LAYER_BUDGET_MS, usePoiLayerStatus } from '@/modules/address/logic/layers';
import { searchPois } from '@/modules/address/logic/poi';
import { isIconName } from '@/modules/map/logic/icons';
import geocoding from '@/sources/geocoding.source';
import poi from '@/sources/poi.source';
import traffic from '@/sources/traffic-de.source';
import layers from './germany-public.layers';

const sample = (f: string) => JSON.parse(readFileSync(`docs/research/samples/${f}`, 'utf8'));
const CLOSURE = sample('autobahn_A1_closure.json');
const WARNING = sample('autobahn_A1_warning.json');
const ROADWORKS = { roadworks: [...CLOSURE.closure, { ...CLOSURE.closure[0], identifier: 'nur-baustelle-1', future: false }] };
const KIEL: BBox = [10.12, 54.31, 10.16, 54.33];
const OVERPASS_ANSWER = {
  version: 0.6, elements: [
    { type: 'node', id: 11, lat: 54.32, lon: 10.13, tags: { amenity: 'police', name: 'Testrevier' } },
    { type: 'node', id: 12, lat: 54.321, lon: 10.14, tags: { amenity: 'fire_station', name: 'Testwache' } },
  ],
};

let routes: Record<string, (req: NetRequest) => NetResponse> = {};
const net = (req: NetRequest): NetResponse => {
  const url = new URL(req.url);
  const route = Object.entries(routes).find(([k]) => `${url.host}${url.pathname}`.includes(k));
  if (!route) throw new CoreError({ code: 'network', message: `kein Netz für ${url.host}` });
  return route[1](req);
};
const json = (b: unknown) => () => netResponse(b);
const fail = (code: string, status?: number) => () => { throw new CoreError({ code, message: code, detail: { status, body: '' } }); };
const core = (h: RpcHandlers = {}) => rpc.mockImplementation(rpcMock({ 'net.fetch': net, ...h }));
const fetchesTo = (part: string) => rpc.mock.calls.filter(([c, a]) => c === 'net.fetch' && (a as NetRequest).url.includes(part));
const byId = (id: string) => layers.find((l) => l.id === id)!;
/** Pfad aller Overpass-Instanzen der Kette (maps.mail.ru, overpass.private.coffee, ovp.dresel.systems, overpass-api.de) */
const OVERPASS = 'api/interpreter';
const PHOTON_POI = JSON.parse(readFileSync('docs/research/samples/photon_reverse_poi.json', 'utf8'));

let stop = () => {};
async function run(active: string[], view: { bbox?: BBox; zoom?: number } = {}) {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 18, 3) });
  useMap.setState({ bbox: view.bbox ?? KIEL, zoom: view.zoom ?? 16, ready: true, preset: '24h', playhead: null });
  register('layers', layers);
  useSettings.setState({ values: { ...DEFAULTS, 'map.layersInitialised': true, 'map.activeLayers': active }, loaded: true });
  stop = startLayerRuntime();
  await vi.advanceTimersByTimeAsync(50);
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  routes = {
    'verkehr.autobahn.de/o/autobahn/A1/services/closure': json(CLOSURE),
    'verkehr.autobahn.de/o/autobahn/A1/services/warning': json(WARNING),
    'verkehr.autobahn.de/o/autobahn/A1/services/roadworks': json(ROADWORKS),
    'verkehr.autobahn.de/o/autobahn/': json({ roads: ['A1'] }),
  };
  core();
  resetCore([...traffic, ...poi, ...geocoding]);
  usePoiLayerStatus.setState({}, true);
  resetChain();
  clearPoiCache();
});
afterEach(() => { stop(); stop = () => {}; vi.useRealTimers(); });

describe('Definitionen', () => {
  it('fünf Ebenen aus 07.7, beschrieben, mit Abdeckung und gültigem Symbol', () => {
    expect(layers.map((l) => l.id)).toEqual(['de-traffic', 'de-roadworks', 'de-rail', 'de-facilities', 'de-business']);
    for (const l of layers) {
      expect(l.category, l.id).toBe('germany');
      expect(l.coverage.de && l.description.de && l.description.en, l.id).toBeTruthy();
      expect(isIconName(l.icon), l.id).toBe(true);
      expect(l.attribution, l.id).toBeTruthy();
    }
    expect(byId('de-facilities')).toMatchObject({ minZoom: 13, bboxDependent: true, timeless: true });
    expect(byId('de-business')).toMatchObject({ minZoom: 15, bboxDependent: true });
    expect(byId('de-facilities').attribution).toContain('© OpenStreetMap-Mitwirkende, ODbL 1.0');
    expect(byId('de-roadworks').relatedTo).toEqual(['de-traffic']);
    expect(byId('de-rail')).toMatchObject({ quality: 'media', inspector: 'article' });
  });
});

describe('Verkehr', () => {
  it('Baustelle mit Sperrung erscheint nur einmal, unter Verkehrsstörungen', async () => {
    await run(['de-traffic', 'de-roadworks']);
    const t = getLayer('de-traffic');
    const r = getLayer('de-roadworks');
    expect(t).toMatchObject({ status: 'ok', total: 4 });
    expect(r).toMatchObject({ status: 'ok', total: 1 });
    expect(r.items.map((i) => i.id)).toEqual(['autobahn:nur-baustelle-1']);
    const ids = [...t.items, ...r.items].map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('Ausfall der Autobahn-API ist ein Fehler, keine leere Ebene', async () => {
    routes['verkehr.autobahn.de/o/autobahn/'] = fail('http_status', 503);
    await run(['de-traffic']);
    expect(getLayer('de-traffic')).toMatchObject({ status: 'error' });
  });
});

describe('Einrichtungen und Gewerbe', () => {
  it('unterhalb der Zoomstufe: Zustand zoom, kein Abruf', async () => {
    routes[OVERPASS] = json(OVERPASS_ANSWER);
    await run(['de-facilities', 'de-business'], { zoom: 12 });
    expect(getLayer('de-facilities').status).toBe('zoom');
    expect(getLayer('de-business').status).toBe('zoom');
    expect(fetchesTo('/interpreter')).toHaveLength(0);
  });
  it('ohne Schlüssel über Overpass im Ausschnitt, gerundet; Kennung quelle:kennung', async () => {
    routes[OVERPASS] = json(OVERPASS_ANSWER);
    await run(['de-facilities'], { zoom: 14 });
    const s = getLayer('de-facilities');
    expect(s).toMatchObject({ status: 'ok', total: 2 });
    expect(s.items.map((i) => i.id).sort()).toEqual(['overpass:node/11', 'overpass:node/12']);
    const query = decodeURIComponent((fetchesTo('/interpreter')[0][1] as NetRequest).body!.slice(5));
    // Ausschnitt auf 0,01° gerundet, dann auf Kacheln von 0,02° erweitert
    expect(query).toContain('(54.3,10.12,54.34,10.16)');
    expect(new URL((fetchesTo('/interpreter')[0][1] as NetRequest).url).host).toBe('maps.mail.ru');
    const st = usePoiLayerStatus.getState()['de-facilities'];
    expect(st.runs.map((r) => [r.provider, r.status])).toEqual([['geoapify', 'skipped'], ['overpass', 'ok']]);
    expect(st).toMatchObject({ partial: false, origin: { label: { de: 'OpenStreetMap über maps.mail.ru (VK Maps)' }, providers: ['overpass'], hosts: ['maps.mail.ru'] } });
  });
  it('alle Overpass-Instanzen und Photon ausgefallen: Fehler mit benannter Ursache und Kette, nicht „keine Treffer"', async () => {
    routes[OVERPASS] = fail('http_status', 504);
    await run(['de-facilities'], { zoom: 14 });
    const s = getLayer('de-facilities');
    expect(s.status).toBe('error');
    expect(s.error?.message).toContain('504');
    expect(s.error?.message).toContain('Ausweichkette: maps.mail.ru: HTTP 504; overpass.private.coffee: HTTP 504; ovp.dresel.systems: HTTP 504; overpass-api.de: HTTP 504');
    expect(s.error?.message).toContain('Photon');
    // jede Instanz genau einmal; die Ebene wiederholt nicht selbst, das macht der Planer mit Abstand
    expect(fetchesTo('/interpreter')).toHaveLength(4);
    expect(fetchesTo('photon.komoot.io')).toHaveLength(1);
  });
  it('alle Overpass-Instanzen ausgefallen, Photon antwortet: Ebene zeigt das Teilergebnis und sagt woher', async () => {
    routes[OVERPASS] = fail('http_status', 502);
    // echte Photon-Antwort (Bielefeld), Orte in den Kieler Ausschnitt verschoben
    routes['photon.komoot.io/reverse'] = json({ ...PHOTON_POI, features: PHOTON_POI.features.map((f: any, i: number) => ({ ...f, properties: { ...f.properties, osm_value: 'police' }, geometry: { type: 'Point', coordinates: [10.13 + i * 0.001, 54.32] } })) });
    await run(['de-facilities'], { zoom: 14 });
    const s = getLayer('de-facilities');
    expect(s).toMatchObject({ status: 'ok', total: 6 });
    expect(s.items[0]).toMatchObject({ id: 'photon:node/614127515', sourceId: 'photon', sourceName: 'Photon (komoot), Teilergebnis' });
    const st = usePoiLayerStatus.getState()['de-facilities'];
    expect(st).toMatchObject({ partial: true, origin: { providers: ['photon'], partial: true, label: { de: expect.stringContaining('Photon (komoot), Teilergebnis') } } });
    expect(st.subset).toEqual(['police', 'fire_station', 'ambulance_station', 'hospital', 'pharmacy', 'train_station']);
    const url = new URL((fetchesTo('photon.komoot.io')[0][1] as NetRequest).url);
    expect(url.searchParams.get('include')).toContain('osm.amenity.police');
  });
  it('kleine Kartenbewegung ohne neuen Abruf; beim Verschieben wird nur der neue Randstreifen gefragt', async () => {
    routes[OVERPASS] = json(OVERPASS_ANSWER);
    await run(['de-business'], { zoom: 16 });
    expect(getLayer('de-business').status).toBe('empty');
    expect(fetchesTo('/interpreter')).toHaveLength(1);
    // innerhalb derselben Kacheln: Zwischenspeicher
    useMap.setState({ bbox: [10.121, 54.311, 10.159, 54.329] });
    await vi.advanceTimersByTimeAsync(6000);
    expect(fetchesTo('/interpreter')).toHaveLength(1);
    // eine Kachel nach Osten: nur der Streifen 10.16 bis 10.18
    useMap.setState({ bbox: [10.125, 54.31, 10.165, 54.33] });
    await vi.advanceTimersByTimeAsync(6000);
    expect(fetchesTo('/interpreter')).toHaveLength(2);
    expect(decodeURIComponent((fetchesTo('/interpreter')[1][1] as NetRequest).body!.slice(5))).toContain('(54.3,10.16,54.34,10.18)');
  });
  it('Teilausfall mit Schlüssel: Geoapify-Ergebnisse bleiben, der Ausfall steht im Status', async () => {
    core({ 'secrets.status': () => [{ name: 'geoapify', present: true, hint: null, hosts: [] }] });
    routes['api.geoapify.com'] = json({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'Testrevier G', lat: 54.32, lon: 10.13, categories: ['service.police'], place_id: 'g1' } }] });
    routes[OVERPASS] = fail('rate_limited', 429);
    await run(['de-facilities'], { zoom: 14 });
    expect(getLayer('de-facilities')).toMatchObject({ status: 'ok', total: 1 });
    expect(usePoiLayerStatus.getState()['de-facilities']).toMatchObject({ partial: true, failures: [expect.objectContaining({ failure: 'rate_limited', categories: ['fire_station', 'ambulance_station'] })] });
  });
  it('ohne nutzbaren Anbieter gesperrt mit Grund', async () => {
    const off = ['overpass', 'overpass-vk', 'overpass-coffee', 'overpass-dresel', 'photon'].map((id) => ({ id, enabled: 0 }));
    core({ 'repo.list': ({ table }) => (table === 'sources' ? off : []) });
    await loadSources();
    await run(['de-facilities'], { zoom: 14 });
    expect(getLayer('de-facilities')).toMatchObject({ status: 'blocked', note: { de: expect.stringContaining('Alle Overpass-Instanzen und Photon sind abgeschaltet') } });
    expect(fetchesTo('/interpreter')).toHaveLength(0);
  });
  it('zu großer Ausschnitt wird nicht abgefragt', async () => {
    routes[OVERPASS] = json(OVERPASS_ANSWER);
    await expect(byId('de-facilities').load!({ bbox: [5.5, 47.2, 15.5, 55.1], zoom: 14, from: 0, to: 1, live: true, signal: new AbortController().signal }))
      .rejects.toMatchObject({ message: expect.stringContaining('hineinzoomen') });
    expect(fetchesTo('/interpreter')).toHaveLength(0);
  });
});

describe('Festes Zeitlimit je Ladung (U15: „Öffentliche Einrichtungen“ über 200 s „lädt“)', () => {
  /** Der Kern antwortet nicht (Abruf wartet z. B. im Takt des Hosts, bevor seine Zeitgrenze beginnt) */
  const hang = () => new Promise<NetResponse>(() => {}) as unknown as NetResponse;
  const photonPolice = () => json({ ...PHOTON_POI, features: PHOTON_POI.features.map((f: any, i: number) => ({ ...f, properties: { ...f.properties, osm_value: 'police' }, geometry: { type: 'Point', coordinates: [10.13 + i * 0.001, 54.32] } })) });

  it('hängende Overpass-Abfrage: nach dem Zeitlimit Photon als Teilergebnis, Overpass mit Grund „Zeitüberschreitung“', async () => {
    routes[OVERPASS] = hang;
    routes['photon.komoot.io/reverse'] = photonPolice();
    await run(['de-facilities'], { zoom: 14 });
    await vi.advanceTimersByTimeAsync(POI_LAYER_BUDGET_MS);
    const s = getLayer('de-facilities');
    expect(s).toMatchObject({ status: 'ok', total: 6 });
    const st = usePoiLayerStatus.getState()['de-facilities'];
    expect(st.partial).toBe(true);
    expect(st.runs.find((r) => r.provider === 'overpass')).toMatchObject({ status: 'error', failure: 'timeout' });
    expect(st.runs.find((r) => r.provider === 'photon')).toMatchObject({ status: 'ok' });
  });
  it('hängt auch Photon: ehrlicher Fehler „Zeitüberschreitung“, nicht endlos „lädt“', async () => {
    routes[OVERPASS] = hang;
    routes['photon.komoot.io/reverse'] = hang;
    await run(['de-facilities'], { zoom: 14 });
    await vi.advanceTimersByTimeAsync(POI_LAYER_BUDGET_MS);
    const s = getLayer('de-facilities');
    expect(s.status).toBe('error');
    expect(s.error).toMatchObject({ kind: 'timeout' });
    expect(s.error?.message).toMatch(/Zeit/);
  });
  it('wartet nicht ohne Ende auf eine hängende Abfrage eines anderen Aufrufers (Umgebungssuche, andere Ebene)', async () => {
    routes[OVERPASS] = hang;
    routes['photon.komoot.io/reverse'] = photonPolice();
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 18, 3) });
    // die Umgebungssuche hält den einzigen Overpass-Platz
    void searchPois({ kind: 'circle', lat: 54.32, lon: 10.14, radiusM: 500 }, ['restaurant']).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    const settled = vi.fn();
    byId('de-facilities').load!({ bbox: KIEL, zoom: 14, from: 0, to: 1, live: true, signal: new AbortController().signal }).then(settled, settled);
    await vi.advanceTimersByTimeAsync(POI_LAYER_BUDGET_MS);
    expect(settled).toHaveBeenCalled();
  });
});
