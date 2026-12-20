/**
 * Adress- und Umgebungssuche: Anbieterwahl und Ausweichweg mit Kennzeichnung, Nominatim-Abstand, Namensvettern,
 * Landesgrenze, Entfernung und Radius, Ausfallarten der Overpass-Ausweichkette (429, 504, Zeitüberschreitung), Photon als
 * Teilergebnis, Datenschutzregel, Verzeichnisverweise mit Umlauten und Sonderzeichen, Einhängepunkt der Karte.
 *
 * Nominatim und Photon antworten mit den Proben; Overpass und Geoapify mit nachgebauten Antworten im dokumentierten
 * Format (keine Probe vorhanden), Namen und Adressen erfunden, Orte gerundet.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import { bus } from '@/core/bus';
import type { NetRequest, NetResponse } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { SourceError } from '@/core/source';
import { netResponse, resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import { hasGeocoder, searchPlaces } from '@/modules/map/logic/geocode';
import { destination, distance } from '@/modules/map/logic/geo';
import { useCatalog } from '@/modules/webcams/logic/catalog';
import geocodingSources from '@/sources/geocoding.source';
import poiSources from '@/sources/poi.source';
import { clearPoiCache } from './cache';
import { resetChain, useOverpassChain } from './chain';
import { resetGates } from './gate';
import {
  checkRadius, clearGeocodeCache, directoryLinks, findNamesakes, geocode, MAX_RADIUS_M, MIN_RADIUS_M, nearby, nearbyItems, providerNote, RADII,
  showAddressOnMap, type AddressHit,
} from './index';
import { mapGeocoder } from './geocode';
import services from './service';

const sample = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
const NOMINATIM = JSON.parse(sample('nominatim_search.json'));
const PHOTON = JSON.parse(sample('photon.json'));
/** echte Photon-Antwort /reverse mit include (Bielefeld, 19.12.2026), Orte für die Tests an den Kieler Mittelpunkt verschoben */
const PHOTON_POI_RAW = JSON.parse(sample('photon_reverse_poi.json'));

/* ── Testdaten ────────────────────────────────────────────────────────── */
const C = { lat: 54.3233, lon: 10.1394 };
const at = (m: number, bearing: number) => { const [lon, lat] = destination([C.lon, C.lat], m, bearing); return { lat, lon }; };
const node = (id: number, p: { lat: number; lon: number }, tags: Record<string, string>) => ({ type: 'node', id, lat: p.lat, lon: p.lon, tags });
const OVERPASS = {
  version: 0.6, osm3s: { timestamp_osm_base: '2026-12-17T20:00:00Z' },
  elements: [
    node(1, at(120, 0), { amenity: 'pharmacy', name: 'Testapotheke', opening_hours: 'Mo-Fr 08:00-18:30', 'addr:street': 'Teststraße', 'addr:housenumber': '1', 'addr:city': 'Kiel' }),
    { type: 'way', id: 2, center: at(600, 90), tags: { amenity: 'police', name: 'Testrevier' } },
    node(3, at(900, 180), { amenity: 'fire_station', name: 'Testwache' }),
    node(4, at(999.6, 270), { amenity: 'restaurant', name: 'Am Rand' }),
    node(5, at(1000.6, 270), { amenity: 'restaurant', name: 'Knapp draußen' }),
    node(6, at(200, 45), { building: 'house', name: 'Familie Muster' }),
    node(7, at(300, 45), { amenity: 'fuel', access: 'private', name: 'Betriebstankstelle' }),
  ],
};
const GEOAPIFY_PLACES = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature', geometry: { type: 'Point', coordinates: [at(150, 10).lon, at(150, 10).lat] },
    properties: {
      name: 'Geoapify-Testapotheke', lat: at(150, 10).lat, lon: at(150, 10).lon, categories: ['healthcare', 'healthcare.pharmacy'], place_id: '51ph',
      address_line2: 'Teststraße 9, 24103 Kiel', datasource: { sourcename: 'openstreetmap', raw: { osm_id: 9, osm_type: 'n', amenity: 'pharmacy' } },
    },
  }],
};
/** Zwei Orte „Buchholz" (Niedersachsen, Rheinland-Pfalz), Koordinaten gerundet, im Format der Nominatim-Probe */
const BUCHHOLZ = [
  { ...NOMINATIM[0], osm_type: 'relation', osm_id: 101, lat: '53.33', lon: '9.87', name: 'Buchholz in der Nordheide', addresstype: 'town', display_name: 'Buchholz in der Nordheide, Landkreis Harburg, Niedersachsen, Deutschland', address: { town: 'Buchholz in der Nordheide', state: 'Niedersachsen', country_code: 'de' } },
  { ...NOMINATIM[0], osm_type: 'relation', osm_id: 102, lat: '50.63', lon: '7.38', name: 'Buchholz (Westerwald)', addresstype: 'village', display_name: 'Buchholz (Westerwald), Landkreis Neuwied, Rheinland-Pfalz, Deutschland', address: { village: 'Buchholz (Westerwald)', state: 'Rheinland-Pfalz', country_code: 'de' } },
  { ...NOMINATIM[0], osm_type: 'node', osm_id: 103, lat: '47.42', lon: '9.75', name: 'Buchholz', addresstype: 'hamlet', display_name: 'Buchholz, Vorarlberg, Österreich', address: { hamlet: 'Buchholz', state: 'Vorarlberg', country_code: 'at' } },
  { ...NOMINATIM[0], osm_type: 'node', osm_id: 104, lat: '53.40', lon: '9.90', name: 'Buchholz', addresstype: 'hamlet', display_name: 'Buchholz' },
];

/* ── Nachgebildeter Kern ──────────────────────────────────────────────── */
type Net = (req: NetRequest) => NetResponse;
let routes: { nominatim?: Net; photon?: Net; geoapify?: Net; overpass?: Net } = {};
const host = (req: NetRequest) => new URL(req.url).host;
const net = (req: NetRequest): NetResponse => {
  const h = host(req);
  // Alle Overpass-Instanzen der Kette antworten über routes.overpass
  const fn = h.startsWith('nominatim') ? routes.nominatim : h.startsWith('photon') ? routes.photon : h.startsWith('api.geoapify') ? routes.geoapify
    : new URL(req.url).pathname.endsWith('/api/interpreter') ? routes.overpass : undefined;
  if (!fn) throw new CoreError({ code: 'network', message: `kein Netz für ${h}` });
  return fn(req);
};
const json = (body: unknown) => () => netResponse(body);
const fail = (code: string, status?: number, extra: Record<string, unknown> = {}) => () => { throw new CoreError({ code, message: `${code} ${status ?? ''}`, detail: { status, ...extra } }); };
const core = (h: RpcHandlers = {}) => rpc.mockImplementation(rpcMock({ 'net.fetch': net, ...h }));
const withKey = () => core({ 'secrets.status': () => [{ name: 'geoapify', present: true, hint: null, hosts: [] }] });
const fetchesTo = (prefix: string) => rpc.mock.calls.filter(([c, a]) => c === 'net.fetch' && (prefix === 'overpass' ? new URL((a as NetRequest).url).pathname.endsWith('/api/interpreter') : host(a as NetRequest).startsWith(prefix))).map(([, a]) => a as NetRequest);
const allFetches = () => rpc.mock.calls.filter(([c]) => c === 'net.fetch');

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  routes = {};
  core();
  resetCore([...geocodingSources, ...poiSources]);
  resetGates();
  resetChain();
  clearPoiCache();
  clearGeocodeCache();
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});
afterEach(() => vi.useRealTimers());

/* ── Geocoding ────────────────────────────────────────────────────────── */
describe('geocode', () => {
  it('zu kurze Eingabe: kein Abruf, eigener Zustand', async () => {
    const r = await geocode('  Ki ');
    expect(r).toMatchObject({ status: 'invalid', hits: [], provider: null });
    expect(allFetches()).toHaveLength(0);
  });
  it('ohne Schlüssel: Nominatim antwortet, Geoapify übersprungen und so benannt', async () => {
    routes.nominatim = json(NOMINATIM);
    const r = await geocode('Brandenburger Tor');
    expect(r).toMatchObject({ status: 'ok', provider: 'nominatim', fallbackFrom: null, failures: [], ambiguous: false });
    expect(r.skipped).toEqual([{ provider: 'geoapify', reason: expect.objectContaining({ de: expect.stringContaining('kein Schlüssel') }) }]);
    expect(r.hits[0]).toMatchObject({ provider: 'nominatim', name: 'Brandenburger Tor' });
    expect(fetchesTo('api.geoapify')).toHaveLength(0);
    expect(providerNote(r)).toBe('Nominatim (OpenStreetMap)');
  });
  it('mit Schlüssel fragt zuerst Geoapify', async () => {
    withKey();
    routes.geoapify = json({ results: [{ name: 'Brandenburger Tor', lat: 52.5162699, lon: 13.3777034, country_code: 'de', formatted: 'Brandenburger Tor, Berlin', place_id: 'g1' }] });
    const r = await geocode('Brandenburger Tor');
    expect(r).toMatchObject({ status: 'ok', provider: 'geoapify', fallbackFrom: null });
    expect(fetchesTo('nominatim')).toHaveLength(0);
  });
  it('Geoapify lehnt den Schlüssel ab: Nominatim springt ein, gekennzeichnet', async () => {
    withKey();
    routes.geoapify = fail('http_status', 401, { body: '{"message":"Invalid apiKey"}' });
    routes.nominatim = json(NOMINATIM);
    const r = await geocode('Brandenburger Tor');
    expect(r).toMatchObject({ status: 'ok', provider: 'nominatim', fallbackFrom: 'geoapify' });
    expect(r.failures).toEqual([expect.objectContaining({ provider: 'geoapify', kind: 'http', status: 401 })]);
    expect(providerNote(r)).toContain('Ausweichweg');
  });
  it('Nominatim ausgefallen (429): Photon springt ein; Photon fragt sonst niemand', async () => {
    routes.nominatim = fail('rate_limited', 429, { headers: { 'retry-after': '120' } });
    routes.photon = json(PHOTON);
    const r = await geocode('Berlin Mitte');
    expect(r).toMatchObject({ status: 'ok', provider: 'photon', fallbackFrom: 'nominatim' });
    expect(r.failures[0]).toMatchObject({ provider: 'nominatim', kind: 'rate_limited' });
    expect(providerNote(r)).toMatch(/^Photon \(komoot\), Ausweichweg \(Nominatim/);
    clearGeocodeCache();
    resetCore([...geocodingSources, ...poiSources]);
    resetGates();
    routes.nominatim = json([]);
    rpc.mockClear();
    expect(await geocode('Nirgendwo123')).toMatchObject({ status: 'empty', provider: 'nominatim' });
    expect(fetchesTo('photon')).toHaveLength(0);
  });
  it('alle Anbieter ausgefallen: Zustand error mit jedem Grund; die Kartensuche meldet einen Fehler, keine leere Liste', async () => {
    routes.nominatim = fail('timeout');
    routes.photon = fail('http_status', 503, { body: '' });
    const r = await geocode('Kiel Hauptbahnhof');
    expect(r.status).toBe('error');
    expect(r.failures.map((f) => [f.provider, f.kind])).toEqual([['nominatim', 'timeout'], ['photon', 'http']]);
    resetGates();
    clearGeocodeCache();
    expect(await searchPlaces('Kiel Hauptbahnhof', {})).toMatchObject({ status: 'unavailable' });
    await expect(mapGeocoder('Kiel Hauptbahnhof', {})).rejects.toBeInstanceOf(SourceError);
  });
  it('Namensvettern: Liste mit allen Orten, gekennzeichnet, keine stille Erstwahl', async () => {
    routes.nominatim = json(BUCHHOLZ.slice(0, 3));
    const r = await geocode('Buchholz');
    expect(r).toMatchObject({ status: 'ok', ambiguous: true, namesakes: ['Buchholz'] });
    expect(r.hits.map((h) => h.region)).toEqual(['Niedersachsen', 'Rheinland-Pfalz', 'Vorarlberg']);
    // Die Kartensuche bekommt ebenfalls alle drei, nicht nur den ersten
    clearGeocodeCache();
    resetGates();
    expect(await mapGeocoder('Buchholz', {})).toHaveLength(3);
  });
  it('gleiche Namen am selben Ort sind keine Namensvettern; Adressen ohne Namen vergleichen Straße und Hausnummer', () => {
    const hit = (id: string, lat: number, p: Partial<AddressHit> = { name: 'Kiel' }): AddressHit => ({ id, provider: 'nominatim', label: 'Kiel', lat, lon: 10.13, attribution: '', ...p });
    expect(findNamesakes([hit('a', 54.32), hit('b', 54.33)])).toEqual([]);
    expect(findNamesakes([hit('a', 54.32), hit('b', 53.0)])).toEqual(['Kiel']);
    expect(findNamesakes([hit('a', 54.32, { name: 'Kiel' }), hit('b', 53.0, { name: 'Kieler Bucht' })], 'Kiel')).toEqual([]);
    const street = { street: 'Hauptstraße', housenumber: '1', label: '1, Hauptstraße, Ort' };
    expect(findNamesakes([hit('a', 54.32, street), hit('b', 52.0, street)])).toEqual(['Hauptstraße 1']);
  });
  it('Land ist eine harte Grenze: fremde Länder und Treffer ohne Land fallen weg', async () => {
    routes.nominatim = json(BUCHHOLZ);
    const r = await geocode('Buchholz', { country: 'de' });
    expect(r.hits.map((h) => h.id)).toEqual(['nominatim:relation/101', 'nominatim:relation/102']);
    expect(r.filtered).toBe(2);
    expect(fetchesTo('nominatim')[0].url).toContain('countrycodes=de');
  });
  it('Region ist eine harte Grenze: kein Namensvetter aus einem anderen Bundesland (Befund N2)', async () => {
    routes.nominatim = json(BUCHHOLZ);
    const sh = await geocode('Buchholz', { country: 'DE', region: 'Schleswig-Holstein' });
    expect(sh).toMatchObject({ status: 'empty', hits: [], filtered: 4 });
    clearGeocodeCache();
    resetGates();
    const nds = await geocode('Buchholz', { country: 'DE', region: 'niedersachsen' });
    expect(nds.hits.map((h) => h.id)).toEqual(['nominatim:relation/101']);
    expect(await geocode('Buchholz', { country: 'Deutschland' })).toMatchObject({ status: 'invalid' });
  });
  it('Ausschnitt ist eine harte Grenze', async () => {
    routes.nominatim = json(BUCHHOLZ.slice(0, 2));
    const r = await geocode('Buchholz', { bbox: [8, 52.5, 11.5, 54.5] });
    expect(r.hits.map((h) => h.region)).toEqual(['Niedersachsen']);
    expect(fetchesTo('nominatim')[0].url).toContain('bounded=1');
  });
  it('Ergebnisse werden zwischengespeichert, Leerraum und Groß-/Kleinschreibung zählen nicht', async () => {
    routes.nominatim = json(NOMINATIM);
    await geocode('Brandenburger Tor');
    const again = await geocode('  brandenburger   TOR ');
    expect(again.fromCache).toBe(true);
    expect(fetchesTo('nominatim')).toHaveLength(1);
  });
  it('keine zweite Nominatim-Anfrage innerhalb einer Sekunde', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 18, 3) });
    const times: number[] = [];
    routes.nominatim = (req) => { times.push(Date.now()); return netResponse(NOMINATIM); };
    const a = geocode('Kiel Rathaus');
    const b = geocode('Lübeck Holstentor');
    await vi.advanceTimersByTimeAsync(900);
    expect(times).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(400);
    await Promise.all([a, b]);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(1000);
  });
  it('Auswahl fliegt die Karte an: Adresse mit Markierung, Gebiet eingepasst', () => {
    const fly = vi.fn();
    const fit = vi.fn();
    const offs = [bus.on('map:flyTo', fly), bus.on('map:fitBounds', fit)];
    const hit: AddressHit = { id: 'nominatim:way/1', provider: 'nominatim', label: 'Holstenstraße 1, Kiel', lat: 54.32, lon: 10.13, attribution: '' };
    showAddressOnMap(hit);
    showAddressOnMap({ ...hit, bbox: [13.08, 52.33, 13.76, 52.67] });
    offs.forEach((off) => off());
    expect(fly).toHaveBeenCalledWith(expect.objectContaining({ lat: 54.32, lon: 10.13, marker: true, zoom: 17 }));
    expect(fit).toHaveBeenCalledWith(expect.objectContaining({ bbox: [13.08, 52.33, 13.76, 52.67] }));
  });
});

describe('Einhängepunkt der Karte', () => {
  it('der Dienst meldet den Geocoder an und wieder ab; Treffer nennen den Anbieter', async () => {
    const stop = services[0].start();
    expect(hasGeocoder()).toBe(true);
    routes.nominatim = json(NOMINATIM);
    const r = await searchPlaces('Brandenburger Tor', {});
    expect(r).toMatchObject({ status: 'ok', hits: [expect.objectContaining({ id: 'nominatim:way/518071791', source: 'Nominatim (OpenStreetMap)' })] });
    stop();
    expect(hasGeocoder()).toBe(false);
  });
});

/* ── Umgebungssuche ───────────────────────────────────────────────────── */
describe('nearby', () => {
  const CATS = ['pharmacy', 'police', 'fire_station', 'restaurant', 'fuel'] as const;

  it('Radien und Grenzen', () => {
    expect(RADII).toEqual([100, 250, 500, 1000, 2000, 5000, 10_000]);
    expect(checkRadius(MIN_RADIUS_M)).toBe(50);
    expect(checkRadius(MAX_RADIUS_M)).toBe(20_000);
    expect(() => checkRadius(49)).toThrow(RangeError);
    expect(() => checkRadius(20_001)).toThrow(RangeError);
    expect(() => checkRadius(Number.NaN)).toThrow(RangeError);
  });
  it('ungültige Eingaben werfen ohne Abruf', async () => {
    await expect(nearby(C, 1000, [])).rejects.toBeInstanceOf(RangeError);
    await expect(nearby({ lat: 95, lon: 0 }, 1000, ['pharmacy'])).rejects.toBeInstanceOf(RangeError);
    expect(allFetches()).toHaveLength(0);
  });
  it('ohne Schlüssel über Overpass, gekennzeichnet; Entfernung selbst gerechnet, Radiusgrenze, Datenschutz', async () => {
    routes.overpass = json(OVERPASS);
    const r = await nearby(C, 1000, [...CATS], { retryDelayMs: 0 });
    expect(r.status).toBe('ok');
    expect(r.runs.find((x) => x.provider === 'geoapify')).toMatchObject({ status: 'skipped', failure: 'missing_secret' });
    expect(r.runs.find((x) => x.provider === 'overpass')).toMatchObject({ status: 'ok', fallbackFrom: 'geoapify', count: 4, attempts: 1, host: 'maps.mail.ru' });
    expect(r.origin).toMatchObject({ label: { de: expect.stringContaining('OpenStreetMap über maps.mail.ru (VK Maps)') }, providers: ['overpass'], partial: false, fromCache: false });
    expect(r.places.map((p) => [p.name, p.category, p.distanceM])).toEqual([
      ['Testapotheke', 'pharmacy', 120], ['Testrevier', 'police', 600], ['Testwache', 'fire_station', 900], ['Am Rand', 'restaurant', 1000],
    ]);
    expect(r.dropped).toEqual({ private: 2, outside: 1, unmatched: 0 });
    expect(r.places.some((p) => p.name === 'Familie Muster' || p.name === 'Betriebstankstelle')).toBe(false);
    expect(r.places[0]).toMatchObject({ address: 'Teststraße 1, Kiel', openingHours: 'Mo-Fr 08:00-18:30', provider: 'overpass', sourceId: 'overpass-vk', sourceName: 'OpenStreetMap (Overpass: maps.mail.ru)' });
    expect(r.counts).toEqual({ pharmacy: 1, police: 1, fire_station: 1, restaurant: 1 });
    // eigene Rechnung, nicht die des Anbieters
    expect(Math.abs(r.places[1].distanceM! - distance([C.lon, C.lat], [r.places[1].lon, r.places[1].lat]))).toBeLessThan(1);
    const query = decodeURIComponent(fetchesTo('overpass')[0].body!.slice(5));
    expect(query).toContain('(around:1000,54.3233,10.1394)');
  });
  it('mit Schlüssel: Geoapify für belegte Kategorien, Overpass nur für Feuer- und Rettungswachen', async () => {
    withKey();
    routes.geoapify = json(GEOAPIFY_PLACES);
    routes.overpass = json({ ...OVERPASS, elements: OVERPASS.elements.filter((e) => e.tags.amenity === 'fire_station') });
    const r = await nearby(C, 1000, ['pharmacy', 'fire_station', 'ambulance_station']);
    expect(r.status).toBe('ok');
    expect(r.runs.map((x) => [x.provider, x.status, x.categories])).toEqual([
      ['geoapify', 'ok', ['pharmacy']], ['overpass', 'ok', ['fire_station', 'ambulance_station']],
    ]);
    expect(r.runs[1].fallbackFrom).toBeUndefined();
    expect(r.places.map((p) => [p.name, p.provider])).toEqual([['Geoapify-Testapotheke', 'geoapify'], ['Testwache', 'overpass']]);
    const query = decodeURIComponent(fetchesTo('overpass')[0].body!.slice(5));
    expect(query).toContain('fire_station');
    expect(query).not.toContain('pharmacy');
  });
  it('Geoapify-Kontingent erschöpft (429): Overpass als Ausweichweg mit Grund', async () => {
    withKey();
    routes.geoapify = fail('rate_limited', 429, { headers: { 'retry-after': '3600' } });
    routes.overpass = json(OVERPASS);
    const r = await nearby(C, 500, ['pharmacy']);
    expect(r.runs[0]).toMatchObject({ provider: 'geoapify', status: 'error', failure: 'rate_limited' });
    expect(r.runs[0].reason?.de).toContain('429');
    expect(r.runs[1]).toMatchObject({ provider: 'overpass', status: 'ok', fallbackFrom: 'geoapify' });
    expect(r.places.map((p) => p.name)).toEqual(['Testapotheke']);
  });
  it('Overpass 504 bei allen Instanzen: jede einmal, kein Photon erreichbar, Ausfall mit eigener Art und Kette, nicht „keine Treffer"', async () => {
    routes.overpass = fail('http_status', 504, { body: '<html><head><title>504 Gateway Time-out</title></head></html>' });
    const r = await nearby(C, 1000, ['pharmacy']);
    expect(r).toMatchObject({ status: 'error', places: [], subset: [], origin: null });
    expect(r.failures).toEqual([expect.objectContaining({ provider: 'overpass', failure: 'gateway_timeout', status: 504, attempts: 4, categories: ['pharmacy'] })]);
    expect(r.failures[0].reason.de).toContain('504');
    expect(r.failures[0].tried!.map((a) => [a.host, a.status, a.failure])).toEqual([
      ['maps.mail.ru', 'error', 'gateway_timeout'], ['overpass.private.coffee', 'error', 'gateway_timeout'],
      ['ovp.dresel.systems', 'error', 'gateway_timeout'], ['overpass-api.de', 'error', 'gateway_timeout'],
    ]);
    // Kiel liegt in der Abdeckung von dresel.systems; Photon ist hier nicht erreichbar und als Lauf benannt
    expect(fetchesTo('overpass').map((q) => host(q))).toEqual(['maps.mail.ru', 'overpass.private.coffee', 'ovp.dresel.systems', 'overpass-api.de']);
    expect(r.runs.find((x) => x.provider === 'photon')).toMatchObject({ status: 'error', failure: 'offline', fallbackFrom: 'overpass' });
  });
  it('erste Instanz 504, zweite antwortet: Ergebnis mit Zahl der Abrufe, danach beginnt die Kette bei der zweiten', async () => {
    routes.overpass = (req) => (host(req) === 'maps.mail.ru' ? fail('http_status', 504, { body: '' })() : netResponse(OVERPASS));
    const r = await nearby(C, 1000, ['pharmacy']);
    expect(r.status).toBe('ok');
    expect(r.runs.find((x) => x.provider === 'overpass')).toMatchObject({ attempts: 2, host: 'overpass.private.coffee' });
    expect(r.origin?.label.de).toContain('OpenStreetMap über overpass.private.coffee (Private.coffee)');
    expect(useOverpassChain.getState().lastGood).toBe('coffee');
    await nearby(C, 500, ['pharmacy']);
    expect(fetchesTo('overpass').map((q) => host(q))).toEqual(['maps.mail.ru', 'overpass.private.coffee', 'overpass.private.coffee']);
  });
  it('Zeitüberschreitung des Servers (remark mit HTTP 200) wird benannt; eine weitere Runde nur auf Wunsch', async () => {
    routes.overpass = json({ ...OVERPASS, elements: [], remark: 'runtime error: Query timed out in "query" at line 3 after 26 seconds.' });
    const r = await nearby(C, 1000, ['pharmacy'], { overpassRetries: 1, retryDelayMs: 0 });
    expect(r.failures[0]).toMatchObject({ failure: 'server_timeout', attempts: 8 });
    expect(r.status).toBe('error');
  });
  it('Overpass 429: jede Instanz pausiert, danach kein neuer Abruf bis zum genannten Zeitpunkt', async () => {
    routes.overpass = fail('rate_limited', 429, { headers: { 'retry-after': '120' } });
    const r = await nearby(C, 1000, ['pharmacy'], { retryDelayMs: 0 });
    expect(r.failures[0]).toMatchObject({ failure: 'rate_limited', attempts: 4 });
    expect(r.failures[0].reason.de).toMatch(/Nächster Versuch ab \d\d:\d\d Uhr/);
    const again = await nearby(C, 750, ['pharmacy'], { retryDelayMs: 0 });
    expect(again.failures[0].failure).toBe('rate_limited');
    expect(again.failures[0].tried!.every((a) => a.status === 'skipped' && a.until! > Date.now())).toBe(true);
    expect(fetchesTo('overpass')).toHaveLength(4);
  });
  it('Zeitüberschreitung der Verbindung: Rückzug mit wachsendem Abstand je Instanz', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 18, 3) });
    routes.overpass = fail('timeout');
    const r = await nearby(C, 1000, ['pharmacy'], { overpassRetries: 0 });
    expect(r.failures[0]).toMatchObject({ failure: 'timeout', attempts: 4 });
    expect(useOverpassChain.getState().health.vk).toMatchObject({ failures: 1, until: Date.now() + 30_000 });
    await vi.advanceTimersByTimeAsync(31_000);
    await nearby(C, 900, ['pharmacy']);
    expect(useOverpassChain.getState().health.vk).toMatchObject({ failures: 2, until: Date.now() + 60_000 });
    expect(fetchesTo('overpass')).toHaveLength(8);
  });
  it('alle Instanzen ausgefallen: Photon als ehrliches Teilergebnis, gekennzeichnet; Pizzerien kennt Photon nicht', async () => {
    routes.overpass = fail('http_status', 502, { body: 'at capacity' });
    const dLat = C.lat - 52.0215;
    const dLon = C.lon - 8.534;
    routes.photon = json({ ...PHOTON_POI_RAW, features: PHOTON_POI_RAW.features.map((f: any) => ({ ...f, geometry: { ...f.geometry, coordinates: [f.geometry.coordinates[0] + dLon, f.geometry.coordinates[1] + dLat] } })) });
    const r = await nearby(C, 1000, ['pharmacy', 'restaurant', 'pizzeria']);
    expect(r.status).toBe('partial');
    expect(r.subset).toEqual(['pharmacy', 'restaurant']);
    expect(r.failures).toEqual([expect.objectContaining({ provider: 'overpass', failure: 'overloaded', categories: ['pizzeria'] })]);
    expect(r.places.map((p) => p.provider)).toEqual(Array(6).fill('photon'));
    expect(r.places[0]).toMatchObject({ id: 'photon:node/614127515', name: 'Wang', category: 'restaurant', sourceName: expect.stringContaining('Teilergebnis') });
    expect(r.runs.find((x) => x.provider === 'photon')).toMatchObject({ status: 'ok', count: 6, partial: true, fallbackFrom: 'overpass', host: 'photon.komoot.io' });
    expect(r.origin).toMatchObject({ providers: ['photon'], partial: true, label: { de: expect.stringContaining('Photon (komoot), Teilergebnis') } });
    const url = new URL(fetchesTo('photon')[0].url);
    expect([url.pathname, url.searchParams.get('include'), url.searchParams.get('radius')]).toEqual(['/reverse', 'osm.amenity.pharmacy,osm.healthcare.pharmacy,osm.amenity.restaurant', '1']);
  });
  it('zweite gleiche Suche innerhalb von 30 Minuten kommt aus dem Zwischenspeicher, ohne Abruf', async () => {
    routes.overpass = json(OVERPASS);
    await nearby(C, 1000, ['pharmacy']);
    const again = await nearby(C, 1000, ['pharmacy']);
    expect(fetchesTo('overpass')).toHaveLength(1);
    expect(again.runs.find((x) => x.provider === 'overpass')).toMatchObject({ status: 'ok', fromCache: true, attempts: 0 });
    expect(again.origin?.label.de).toContain('aus dem Zwischenspeicher');
  });
  it('Teilausfall: Geoapify antwortet, Overpass nicht: partial mit den fehlenden Kategorien', async () => {
    withKey();
    routes.geoapify = json(GEOAPIFY_PLACES);
    routes.overpass = fail('http_status', 502, { body: 'at capacity' });
    const r = await nearby(C, 1000, ['pharmacy', 'fire_station'], { retryDelayMs: 0 });
    expect(r.status).toBe('partial');
    expect(r.places.map((p) => p.category)).toEqual(['pharmacy']);
    expect(r.failures).toEqual([expect.objectContaining({ failure: 'overloaded', categories: ['fire_station'] })]);
  });
  it('gültige leere Antwort heißt „keine Treffer", getrennt vom Ausfall', async () => {
    routes.overpass = json({ ...OVERPASS, elements: [] });
    const r = await nearby(C, 250, ['pharmacy']);
    expect(r).toMatchObject({ status: 'empty', places: [], failures: [] });
    expect(r.runs.find((x) => x.provider === 'overpass')).toMatchObject({ status: 'empty' });
  });
  it('Kappung je Kategorie: die nächsten zuerst, der Rest gezählt', async () => {
    routes.overpass = json({ ...OVERPASS, elements: [10, 20, 30, 40].map((m, i) => node(100 + i, at(m * 10, 30), { highway: 'bus_stop' })) });
    const r = await nearby(C, 1000, ['stop'], { limitPerCategory: 2 });
    expect(r.places.map((p) => p.distanceM)).toEqual([100, 200]);
    expect(r.truncated).toEqual({ stop: 2 });
    expect(r.counts).toEqual({ stop: 4 });
  });
  it('öffentliche Webcams kommen aus dem Webcam-Modul, ohne Abruf; eigene Kameras nicht', async () => {
    const cam = useCatalog.getState().groups.base[0];
    const own = { ...cam, id: 'own-1', sourceId: 'webcams-own', name: 'Meine Kamera' };
    useCatalog.setState((s) => ({ groups: { ...s.groups, base: [...s.groups.base, own] } }));
    const r = await nearby({ lat: cam.lat, lon: cam.lon }, 100, ['webcam']);
    expect(allFetches()).toHaveLength(0);
    expect(r.status).toBe('ok');
    expect(r.places.find((p) => p.cameraId === cam.id)).toMatchObject({ id: `webcam:${cam.id}`, category: 'webcam', distanceM: 0, provider: 'webcams' });
    expect(r.places.some((p) => p.cameraId === 'own-1')).toBe(false);
  });
  it('Kartenobjekte: Kennung quelle:kennung, gleicher OSM-Datensatz per dedupeKey', async () => {
    routes.overpass = json(OVERPASS);
    const items = nearbyItems(await nearby(C, 1000, ['pharmacy']));
    expect(items[0]).toMatchObject({ id: 'overpass:node/1', dedupeKey: 'osm:node/1', sourceId: 'overpass-vk', value: 120, unit: 'm', props: { icon: 'cross' } });
  });
});

/* ── Verzeichnisse ────────────────────────────────────────────────────── */
describe('directoryLinks', () => {
  it('kodiert Umlaute, ß und Sonderzeichen vollständig und ruft nichts ab', () => {
    const links = directoryLinks('Müller & Söhne', 'Köln');
    const url = (id: string) => links.find((l) => l.id === id)!.url;
    expect(url('dastelefonbuch')).toBe('https://www.dastelefonbuch.de/Suche/M%C3%BCller%20%26%20S%C3%B6hne/K%C3%B6ln');
    expect(url('dasoertliche')).toBe('https://www.dasoertliche.de/?kw=M%C3%BCller%20%26%20S%C3%B6hne&ci=K%C3%B6ln');
    expect(url('gelbeseiten')).toBe('https://www.gelbeseiten.de/suche/M%C3%BCller%20%26%20S%C3%B6hne/K%C3%B6ln');
    expect(new URL(url('dasoertliche')).searchParams.get('kw')).toBe('Müller & Söhne');
    expect(new URL(url('northdata')).searchParams.get('query')).toBe('Müller & Söhne Köln');
    expect(rpc).not.toHaveBeenCalled();
  });
  it('Schrägstrich, Raute, Fragezeichen und Steuerzeichen brechen die Adresse nicht auf', () => {
    const links = directoryLinks('A/B #1? GmbH\n', 'Straße 5 / Süd');
    const tb = new URL(links.find((l) => l.id === 'dastelefonbuch')!.url);
    expect(tb.pathname).toBe('/Suche/A%2FB%20%231%3F%20GmbH/Stra%C3%9Fe%205%20%2F%20S%C3%BCd');
    expect(tb.hash).toBe('');
    expect(tb.search).toBe('');
    for (const l of links) expect(() => new URL(l.url), l.id).not.toThrow();
  });
  it('zerlegte Umlaute (NFD) werden vereinheitlicht', () => {
    const [tb] = directoryLinks('Mu\u0308ller', 'Ko\u0308ln');
    expect(tb.url).toBe('https://www.dastelefonbuch.de/Suche/M%C3%BCller/K%C3%B6ln');
  });
  it('ohne Ort: Telefonbücher nur nach Namen, Gelbe Seiten bundesweit', () => {
    const links = directoryLinks('Pizzeria');
    expect(links.find((l) => l.id === 'dastelefonbuch')!.url).toBe('https://www.dastelefonbuch.de/Suche/Pizzeria');
    expect(links.find((l) => l.id === 'dasoertliche')!.url).toBe('https://www.dasoertliche.de/?kw=Pizzeria');
    expect(links.find((l) => l.id === 'gelbeseiten')).toMatchObject({ url: 'https://www.gelbeseiten.de/suche/Pizzeria/bundesweit', verified: false });
  });
  it('ohne Namen nur die Formulare der Register; Telefonbücher sind als ungeprüft markiert', () => {
    expect(directoryLinks('  ', 'Kiel').map((l) => [l.id, l.mode])).toEqual([['unternehmensregister', 'form'], ['handelsregister', 'form']]);
    const links = directoryLinks('Test', 'Kiel');
    expect(links.filter((l) => l.kind === 'phonebook').every((l) => !l.verified && l.note.de.includes('nicht ab'))).toBe(true);
  });
});
