/**
 * Overpass-Instanzen, Photon als Teilergebnis und Geoapify Places: Ausfallarten (Sperrseite mit HTTP 200, Fehlerseite der
 * Datenbank, Laufzeitfehler, 429, 502, 504, Zeitüberschreitung), leere Antwort, fehlender Schlüssel.
 *
 * Overpass und Photon gegen echte Antworten vom 19.12.2026 (`docs/research/samples/overpass_bielefeld_poi.json` von
 * ovp.dresel.systems, `overpass_db_error_200.html` von overpass.private.coffee, `overpass_502_at_capacity.txt` von
 * overpass-api.de, `photon_reverse_poi.json`). Geoapify weiter nachgebaut (kein Schlüssel), mit erfundenen Namen unter example.org.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { NetRequest } from '@/core/contracts';
import { pausedUntil } from '@/core/quota';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { testSource } from '@/core/source';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import { clearPoiCache } from '@/modules/address/logic/cache';
import { resetChain } from '@/modules/address/logic/chain';
import { buildOverpassQuery, runOverpass } from '@/modules/address/logic/overpass';
import { geoapifyPlace, osmPlace, parseGeoapifyPlaces, parseOverpass, parsePhotonPlaces, photonPlace } from '@/modules/address/logic/parse';
import geocoding from './geocoding.source';
import poi, { fetchGeoapifyPlaces, fetchOverpass, fetchPhotonPlaces, OVERPASS_INSTANCES, overpassInstance } from './poi.source';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
/** echte Antwort `out tags center` (ovp.dresel.systems, Bielefeld Altstadt, gekürzt auf 7 Objekte) */
const OVERPASS_OK = JSON.parse(sample('overpass_bielefeld_poi.json'));
/** echte Fehlerseite mit HTTP 200 (overpass.private.coffee, Datenbank nicht verfügbar) */
const OVERPASS_DB_ERROR = sample('overpass_db_error_200.html');
/** echter Text der 502-Antwort von overpass-api.de */
const OVERPASS_502 = sample('overpass_502_at_capacity.txt');
const PHOTON_POI = JSON.parse(sample('photon_reverse_poi.json'));
const OVERPASS_REMARK = { ...OVERPASS_OK, elements: [], remark: 'runtime error: Query timed out in "query" at line 3 after 26 seconds.' };
const BLOCK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div id="cf-chl">x</div></body></html>';

/** Geoapify Places im dokumentierten Format; der zweite Treffer ist ein Wohnhaus mit Personennamen */
const GEOAPIFY_PLACES = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature', geometry: { type: 'Point', coordinates: [10.1405, 54.3235] },
      properties: {
        name: 'Testpizzeria', country_code: 'de', city: 'Kiel', postcode: '24103', street: 'Teststraße', housenumber: '2', lon: 10.1405, lat: 54.3235,
        address_line1: 'Testpizzeria', address_line2: 'Teststraße 2, 24103 Kiel, Deutschland', categories: ['catering', 'catering.restaurant', 'catering.restaurant.pizza'],
        opening_hours: 'Mo-Su 11:00-22:00', website: 'https://pizzeria.example.org', contact: { phone: '+49 431 0000001' }, distance: 80, place_id: '51pizza',
        datasource: { sourcename: 'openstreetmap', license: 'Open Database Licence', raw: { osm_id: 3003, osm_type: 'n', amenity: 'restaurant', cuisine: 'pizza', name: 'Testpizzeria', 'contact:mobile': '+49 170 0000000' } },
      },
    },
    {
      type: 'Feature', geometry: { type: 'Point', coordinates: [10.141, 54.324] },
      properties: {
        name: 'Familie Muster', lon: 10.141, lat: 54.324, categories: ['building', 'building.residential'], place_id: '51house',
        datasource: { sourcename: 'openstreetmap', raw: { osm_id: 4004, osm_type: 'w', building: 'house', name: 'Familie Muster' } },
      },
    },
  ],
};

const core = (h: RpcHandlers) => rpc.mockImplementation(rpcMock(h));
const fetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch').map(([, a]) => a as NetRequest);
const present = (...names: string[]) => ({ 'secrets.status': () => names.map((name) => ({ name, present: true, hint: null, hosts: [] })) });
const fail = (code: string, status?: number, extra: Record<string, unknown> = {}) => () => {
  throw new CoreError({ code, message: `${code} ${status ?? ''}`, detail: { status, ...extra } });
};
const META = { fetchedAt: 1, stale: false };
const QUERY = '[out:json][timeout:20];nwr["amenity"="pharmacy"](around:500,52.0215,8.534);out tags center 100;';
const VK = overpassInstance('vk')!;
const FOSSGIS = overpassInstance('fossgis')!;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core({});
  resetCore([...poi, ...geocoding]);
  resetChain();
  clearPoiCache();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('Definition', () => {
  it('vier Overpass-Instanzen als eigene Quellen, frei, ODbL, mit Nutzungsregel, Kontingent und Mindestabstand', () => {
    expect(OVERPASS_INSTANCES.map((i) => [i.id, i.host])).toEqual([
      ['vk', 'maps.mail.ru'], ['coffee', 'overpass.private.coffee'], ['dresel', 'ovp.dresel.systems'], ['fossgis', 'overpass-api.de'],
    ]);
    expect(poi.map((d) => d.id).sort()).toEqual(['overpass', 'overpass-coffee', 'overpass-dresel', 'overpass-vk']);
    for (const d of poi) {
      expect(d, d.id).toMatchObject({ access: 'free', dailyQuota: 1000, minIntervalSec: 5, attribution: '© OpenStreetMap-Mitwirkende, ODbL 1.0' });
      expect(d.accessNote?.de, d.id).toContain('429');
    }
    // Der Hauptserver rät von reinen Anzeige-Apps ab: letzte Instanz, Nutzungsbedingungen von FOSSGIS verlinkt
    expect(poi.find((d) => d.id === 'overpass')).toMatchObject({ termsUrl: expect.stringContaining('fossgis.de') });
    expect(FOSSGIS.policy.de).toContain('rät der Betreiber ab');
    // Regionale Instanz nur für Mitteleuropa (Europa-Auszug ohne Russland)
    expect(overpassInstance('dresel')!.coverage).toEqual([2.5, 45.5, 19.0, 56.0]);
  });
});

describe('Overpass', () => {
  it('fragt per POST mit data= an die gewählte Instanz und liest Knoten und Wege (Mittelpunkt)', async () => {
    core({ 'net.fetch': () => netResponse(JSON.parse(JSON.stringify(OVERPASS_OK))) });
    const { data } = await fetchOverpass(QUERY, { instance: FOSSGIS });
    expect(data.elements).toHaveLength(7);
    expect(data.elements.find((e) => e.type === 'way' && e.id === 68883200)).toMatchObject({ lat: expect.closeTo(52.02, 1), tags: { shop: 'supermarket' } });
    expect(data.osmBase).toBe('2026-12-17T21:20:51Z');
    const [req] = fetches();
    expect(req).toMatchObject({ url: 'https://overpass-api.de/api/interpreter', method: 'POST', retries: 0, cacheTtlSec: 1800, timeoutMs: 25_000, sourceId: 'overpass' });
    expect(decodeURIComponent(req.body!.slice(5))).toBe(QUERY);
    await fetchOverpass(QUERY, { staleIfError: false });
    expect(fetches()[1]).toMatchObject({ url: VK.url, sourceId: 'overpass-vk', staleIfError: false });
  });
  it('leere Elementliste heißt keine Treffer', async () => {
    core({ 'net.fetch': () => netResponse({ ...OVERPASS_OK, elements: [] }) });
    expect((await fetchOverpass(QUERY)).data.elements).toEqual([]);
  });
  it('baut eine schlanke Abfrage je Kategorie mit Umkreis oder Rechteck, Obergrenze und kleinen Server-Grenzen', () => {
    const around = buildOverpassQuery(['pharmacy', 'stop'], { around: { lat: 54.3233, lon: 10.1394, radiusM: 1000 } });
    expect(around.startsWith('[out:json][timeout:20][maxsize:67108864];')).toBe(true);
    expect(around).toContain('nwr["amenity"="pharmacy"](around:1000,54.3233,10.1394);');
    expect(around).toContain('node["highway"="bus_stop"](around:1000,54.3233,10.1394);');
    expect(around.endsWith('out tags center 2000;')).toBe(true);
    expect(buildOverpassQuery(['police'], { bbox: [10.1, 54.3, 10.2, 54.35] }, { limit: 300 })).toContain('nwr["amenity"="police"](54.3,10.1,54.35,10.2);\n);\nout tags center 300;');
    expect(() => buildOverpassQuery(['webcam'], { bbox: [10.1, 54.3, 10.2, 54.35] })).toThrow();
  });
  it('Pizzerien entfallen als eigene Auswahl, wenn Restaurants und Imbisse ohnehin gewählt sind', () => {
    const all = buildOverpassQuery(['restaurant', 'pizzeria', 'fast_food'], { bbox: [8.52, 52.0, 8.56, 52.04] });
    expect(all).not.toContain('cuisine');
    expect(buildOverpassQuery(['restaurant', 'pizzeria'], { bbox: [8.52, 52.0, 8.56, 52.04] })).toContain('["cuisine"~"pizza",i]');
  });

  // Alle Instanzen antworten gleich; ohne Gebiet fragt die Kette VK, Private.coffee und FOSSGIS (dresel nur mit Gebiet in Mitteleuropa)
  const failureOf = async (net: RpcHandlers['net.fetch']) => {
    resetChain();
    core({ 'net.fetch': net });
    return runOverpass(QUERY, { retries: 0 }).then(() => null, (e) => ({ failure: e.failure, kind: e.kind, status: e.status, attempts: e.attempts }));
  };
  it('Sperrseite mit HTTP 200: blocked', async () => {
    expect(await failureOf(() => netResponse(BLOCK))).toMatchObject({ failure: 'blocked', kind: 'blocked', attempts: 3 });
    expect(await failureOf(fail('blocked', 200))).toMatchObject({ failure: 'blocked' });
  });
  it('Fehlerseite der Datenbank mit HTTP 200 (echte Seite von private.coffee): eigene Art „unavailable", nie keine Treffer', async () => {
    expect(await failureOf(() => netResponse(OVERPASS_DB_ERROR))).toMatchObject({ failure: 'unavailable', kind: 'bad_payload' });
    expect(await failureOf(fail('invalid', 200, { reason: 'html', excerpt: OVERPASS_DB_ERROR.slice(0, 300) }))).toMatchObject({ failure: 'unavailable' });
  });
  it('Laufzeitfehler im JSON (remark) mit HTTP 200: Zeitüberschreitung des Servers', async () => {
    expect(await failureOf(() => netResponse(OVERPASS_REMARK))).toMatchObject({ failure: 'server_timeout', kind: 'timeout' });
    expect(() => parseOverpass({ ...OVERPASS_OK, remark: 'runtime error: Query run out of memory using about 2048 MB of RAM.' })).toThrow(expect.objectContaining({ failure: 'overloaded' }));
  });
  it('429, 504, 502 (echter Text), 406 und Zeitüberschreitung sind getrennte Zustände', async () => {
    expect(await failureOf(fail('rate_limited', 429, { headers: { 'retry-after': '60' } }))).toMatchObject({ failure: 'rate_limited', kind: 'rate_limited' });
    expect(pausedUntil('overpass-vk')).toBeGreaterThan(Date.now());
    resetCore([...poi, ...geocoding]);
    expect(await failureOf(fail('http_status', 504, { body: '<html><head><title>504 Gateway Time-out</title></head></html>' }))).toMatchObject({ failure: 'gateway_timeout', status: 504 });
    expect(await failureOf(fail('http_status', 502, { body: OVERPASS_502 }))).toMatchObject({ failure: 'overloaded', status: 502 });
    expect(await failureOf(fail('http_status', 406, { body: '' }))).toMatchObject({ failure: 'rejected' });
    expect(await failureOf(fail('timeout'))).toMatchObject({ failure: 'timeout', kind: 'timeout' });
    expect(await failureOf(fail('network'))).toMatchObject({ failure: 'offline' });
  });
  it('leere Antwort ist unbrauchbar', async () => {
    expect(await failureOf(() => netResponse(''))).toMatchObject({ kind: 'bad_payload' });
    expect(await failureOf(fail('invalid', 200, { reason: 'empty' }))).toMatchObject({ kind: 'bad_payload' });
  });
  it('fremde Struktur ist unbrauchbar', () => {
    expect(() => parseOverpass({ foo: 1 })).toThrow();
    expect(() => parseOverpass(null)).toThrow();
  });
  it('Verbindungstest je Instanz fragt klein und frisch bei genau dieser Instanz', async () => {
    core({ 'net.fetch': () => netResponse({ ...OVERPASS_OK, elements: OVERPASS_OK.elements.slice(0, 2) }) });
    expect(await testSource('overpass-dresel')).toMatchObject({ ok: true, count: 2, message: expect.stringContaining('ovp.dresel.systems') });
    expect(await testSource('overpass')).toMatchObject({ ok: true });
    expect(fetches().map((f) => [new URL(f.url).host, f.cacheTtlSec])).toEqual([['ovp.dresel.systems', 0], ['overpass-api.de', 0]]);
  });
});

describe('OSM-Objekte und Datenschutz', () => {
  const wanted = ['pharmacy', 'police', 'restaurant', 'fuel', 'pizzeria', 'supermarket'] as const;
  const el = (tags: Record<string, string>, id = 1) => ({ type: 'node' as const, id, lat: 54.32, lon: 10.14, tags });
  it('übernimmt Name, Kategorie, Adresse, Öffnungszeiten, Website und nennt die Instanz', () => {
    const elements = parseOverpass(OVERPASS_OK).elements;
    const market = osmPlace(elements.find((e) => e.id === 68883200)!, [...wanted], { ...META, sourceId: 'overpass-dresel', sourceName: 'OpenStreetMap (Overpass: ovp.dresel.systems)' });
    expect(market).toMatchObject({ place: {
      id: 'overpass:way/68883200', osmKey: 'osm:way/68883200', name: 'Netto Marken-Discount', category: 'supermarket', address: 'Heeper Straße 80, 33607 Bielefeld',
      openingHours: 'Mo-Sa 07:00-21:00', provider: 'overpass', sourceId: 'overpass-dresel', sourceName: 'OpenStreetMap (Overpass: ovp.dresel.systems)',
      osmUrl: 'https://www.openstreetmap.org/way/68883200', attribution: '© OpenStreetMap-Mitwirkende, ODbL 1.0',
    } });
    // Küche „pizza;indian" zählt als Pizzeria
    expect(osmPlace(elements.find((e) => e.id === 441554162)!, [...wanted], META)).toMatchObject({ place: { category: 'pizzeria', sourceId: 'overpass' } });
  });
  it('private Einträge werden nicht übernommen', () => {
    expect(osmPlace(el({ building: 'house', name: 'Familie Muster' }), [...wanted], META)).toEqual({ dropped: 'private' });
    expect(osmPlace(el({ amenity: 'fuel', access: 'private', name: 'Betriebstankstelle' }), [...wanted], META)).toEqual({ dropped: 'private' });
    expect(osmPlace(el({ name: 'Gartenhaus' }), [...wanted], META)).toEqual({ dropped: 'unmatched' });
    // Gewerbe im Wohnhaus bleibt Gewerbe; Mobilnummern werden nie übernommen
    const shop = osmPlace(el({ building: 'house', amenity: 'restaurant', name: 'Testgaststätte', 'contact:mobile': '+49 170 0000000' }), [...wanted], META);
    expect(shop).toMatchObject({ place: { name: 'Testgaststätte', phone: null } });
  });
  it('Websites nur als http(s), unbrauchbare Kontaktangaben fallen weg', () => {
    const r = osmPlace(el({ amenity: 'restaurant', website: 'javascript:alert(1)', email: 'kein-mail', phone: 'bitte anrufen' }), [...wanted], META);
    expect(r).toMatchObject({ place: { website: null, email: null, phone: null } });
  });
});

describe('Photon (Teilergebnis)', () => {
  it('fragt die nächsten Objekte mit include, Umkreis und Höchstzahl 50, ohne alten Stand als Ersatz', async () => {
    core({ 'net.fetch': () => netResponse(PHOTON_POI) });
    const { data } = await fetchPhotonPlaces(['osm.amenity.restaurant', 'osm.amenity.pharmacy'], { lat: 52.0215, lon: 8.534 }, 1);
    expect(data).toHaveLength(6);
    const [req] = fetches();
    const url = new URL(req.url);
    expect([url.host, url.pathname]).toEqual(['photon.komoot.io', '/reverse']);
    expect(Object.fromEntries(url.searchParams)).toEqual({ lat: '52.0215', lon: '8.534', radius: '1', include: 'osm.amenity.restaurant,osm.amenity.pharmacy', limit: '50', lang: 'de' });
    expect(req).toMatchObject({ sourceId: 'photon', retries: 0, staleIfError: false });
  });
  it('Treffer als Ort mit Kennung photon:typ/id, Anschrift, gleichem OSM-Schlüssel wie Overpass und Kennzeichnung', () => {
    const [first] = parsePhotonPlaces(PHOTON_POI);
    expect(photonPlace(first, ['restaurant', 'pharmacy'], META)).toMatchObject({ place: {
      id: 'photon:node/614127515', osmKey: 'osm:node/614127515', name: 'Wang', category: 'restaurant', address: 'Niederwall 12, 33602 Bielefeld',
      provider: 'photon', sourceId: 'photon', sourceName: expect.stringContaining('Teilergebnis'), openingHours: null,
      attribution: 'Photon (komoot) · © OpenStreetMap-Mitwirkende, ODbL 1.0', osmUrl: 'https://www.openstreetmap.org/node/614127515',
    } });
    // Photon kennt keine Küche: ohne Restaurants keine Zuordnung zu Pizzerien
    expect(photonPlace(first, ['pizzeria'], META)).toEqual({ dropped: 'unmatched' });
    expect(() => parsePhotonPlaces({ results: [] })).toThrow();
  });
});

describe('Geoapify Places', () => {
  it('ohne Schlüssel kein Abruf', async () => {
    await expect(fetchGeoapifyPlaces(['healthcare.pharmacy'], { circle: { lat: 54.32, lon: 10.14, radiusM: 500 } })).rejects.toMatchObject({ kind: 'missing_secret' });
    expect(fetches()).toHaveLength(0);
  });
  it('mit Schlüssel: Kreis, Nähe, Höchstzahl und Platzhalter in der Abfrage', async () => {
    core({ ...present('geoapify'), 'net.fetch': () => netResponse(GEOAPIFY_PLACES) });
    const { data } = await fetchGeoapifyPlaces(['catering.restaurant'], { circle: { lat: 54.3233, lon: 10.1394, radiusM: 500 } });
    expect(data).toHaveLength(2);
    const url = new URL(fetches()[0].url);
    expect([url.host, url.pathname]).toEqual(['api.geoapify.com', '/v2/places']);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      categories: 'catering.restaurant', filter: 'circle:10.1394,54.3233,500', bias: 'proximity:10.1394,54.3233', limit: '500', apiKey: '{{secret:geoapify}}',
    });
  });
  it('ordnet über die Kategorie zu und lässt Wohnhäuser mit Personennamen weg', () => {
    const [pizza, house] = parseGeoapifyPlaces(GEOAPIFY_PLACES);
    expect(geoapifyPlace(pizza, ['pizzeria', 'restaurant'], META)).toMatchObject({ place: {
      id: 'geoapify:51pizza', osmKey: 'osm:node/3003', category: 'pizzeria', name: 'Testpizzeria', address: 'Teststraße 2, 24103 Kiel, Deutschland',
      website: 'https://pizzeria.example.org/', phone: '+49 431 0000001', openingHours: 'Mo-Su 11:00-22:00', provider: 'geoapify',
    } });
    expect(geoapifyPlace(pizza, ['restaurant'], META)).toMatchObject({ place: { category: 'restaurant' } });
    expect(geoapifyPlace(house, ['pizzeria', 'restaurant', 'hotel'], META)).toEqual({ dropped: 'private' });
  });
  it('fremde Struktur ist unbrauchbar', () => {
    expect(() => parseGeoapifyPlaces({ results: [] })).toThrow();
    expect(parseGeoapifyPlaces({ type: 'FeatureCollection', features: [] })).toEqual([]);
  });
});
