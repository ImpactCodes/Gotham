/**
 * Übernahme in Fallakten: neuer und bestehender Fall, Objekte mit Fundstellen, Beziehung „in der Nähe von“, keine erfundenen
 * Angaben, Dubletten, Obergrenze, ein Rückgängig-Schritt, Abbruch ohne Reste, Fortschritt, Zuordnung der gespeicherten
 * Adresse. Kern nachgebildet samt Änderungsprotokoll (`test-core.ts`); Treffer und Orte sind nachgebaut, keine echten Antworten.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { Row } from '@/core/contracts';
import { CoreError } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { resetCore, rpcMock, type RpcHandlers } from '@/core/testing';
import { CaseInputError } from '@/modules/cases/logic';
import {
  addressToCase, AddressToCaseError, MAX_CASE_PLACES, OSM_ATTRIBUTION, saveAddress, type AddressHit, type NearbyResult, type Place, type PoiCategory,
} from './index';
import { auditCore, type AuditCore } from './test-core';

const NOW = 1_800_000_000_000;
const HIT_AT = NOW - 120_000;
const NEAR_AT = NOW - 60_000;
let db: AuditCore;
const core = (seed: Record<string, Row[]> = {}, extra: RpcHandlers = {}) => {
  db = auditCore(seed);
  rpc.mockImplementation(rpcMock({ ...db.handlers, ...extra }));
  return db;
};
const rows = (table: string, where: (r: Row) => boolean = () => true) => db.rows(table).filter(where);
const undo = () => rpc('audit.undo', {});

const hit = (p: Partial<AddressHit> = {}): AddressHit => ({
  id: 'nominatim:way/100', provider: 'nominatim', label: '1, Holstenstraße, Altstadt, Kiel, 24103, Deutschland', lat: 54.3233, lon: 10.1394,
  kind: 'house', country: 'DE', city: 'Kiel', postcode: '24103', street: 'Holstenstraße', housenumber: '1', osm: { type: 'way', id: 100 },
  attribution: OSM_ATTRIBUTION, fetchedAt: HIT_AT, ...p,
});
/** Ort n liegt n × 1,1 m nördlich der Adresse */
const place = (n: number, p: Partial<Place> = {}): Place => ({
  id: `overpass:node/${n}`, osmKey: `osm:node/${n}`, name: `Apotheke ${n}`, category: 'pharmacy', lat: 54.3233 + n * 1e-5, lon: 10.1394, distanceM: n,
  address: null, openingHours: null, website: null, phone: null, email: null, operator: null, cuisine: null, provider: 'overpass',
  sourceId: 'overpass-vk', sourceName: 'OpenStreetMap über maps.mail.ru (VK Maps)', attribution: OSM_ATTRIBUTION, fetchedAt: NEAR_AT, stale: false,
  osmUrl: `https://www.openstreetmap.org/node/${n}`, ...p,
});
const result = (places: Place[], p: Partial<NearbyResult> = {}): NearbyResult => ({
  status: 'ok', center: { lat: 54.3233, lon: 10.1394 }, radiusM: 1000, categories: ['pharmacy', 'police'], places, counts: {}, truncated: {}, runs: [],
  failures: [], subset: [], dropped: { private: 0, outside: 0, unmatched: 0 }, fetchedAt: NEAR_AT, stale: false,
  origin: { label: { de: 'OpenStreetMap über maps.mail.ru (VK Maps)', en: 'OpenStreetMap via maps.mail.ru (VK Maps)' }, providers: ['overpass'], hosts: ['maps.mail.ru'], partial: false, fromCache: false, dataAt: NOW - 3_600_000 },
  ...p,
});
const nearby = (places: Place[], p: { result?: Partial<NearbyResult>; shown?: Place[]; text?: string; categories?: PoiCategory[] } = {}) => ({
  result: result(places, p.result), places: p.shown ?? places, radiusM: 1000, categories: p.categories ?? ['pharmacy', 'police'], ...(p.text ? { text: p.text } : {}),
});
const kase = (id: string): Row => ({ id, case_no: 'GTH-2026-0001', title: 'Hafen', status: 'open', priority: 'normal', tags_json: [], created_at: NOW, updated_at: NOW, archived_at: null });
const propsOf = (entityId: string) => Object.fromEntries(rows('entity_properties', (p) => p.entity_id === entityId).map((p) => [p.key, p.value]));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  resetCore([]);
  useSettings.setState({ values: { ...DEFAULTS, 'general.language': 'de' }, loaded: true });
});

describe('Übernahme in einen neuen Fall', () => {
  it('legt Fall, Adresse, Orte, Beziehungen, Fundstellen, Fallobjekte und Notiz an', async () => {
    core();
    const places = [
      place(2, { name: 'Holsten-Apotheke', address: 'Holstenstraße 3, 24103 Kiel', openingHours: 'Mo-Fr 08:00-18:30', website: 'https://example.org/apotheke', phone: '+49 431 000000' }),
      place(5, { id: 'overpass:way/9', osmKey: 'osm:way/9', name: 'Polizeirevier Altstadt', category: 'police', operator: 'Landespolizei Schleswig-Holstein', osmUrl: 'https://www.openstreetmap.org/way/9' }),
    ];
    const r = await addressToCase({ target: { newCase: { title: '  Holstenstraße  ' } }, hit: hit(), nearby: nearby(places, { text: 'apo' }), note: 'Vor Ort prüfen' });

    expect(r).toMatchObject({ caseTitle: 'Holstenstraße', created: 3, reused: 0, linked: 3, skipped: [] });
    expect(rows('cases')).toHaveLength(1);
    expect(r.caseId).toBe(rows('cases')[0].id);

    // Adresse
    const address = db.rows('entities').find((e) => e.id === r.addressObjectId)!;
    expect(address).toMatchObject({ type: 'place', name: '1, Holstenstraße, Altstadt, Kiel, 24103, Deutschland', country: 'DE', lat: 54.3233, lon: 10.1394, origin: 'import', external_ids_json: { osm: 'way/100' } });
    expect(propsOf(address.id)).toEqual({
      address: '1, Holstenstraße, Altstadt, Kiel, 24103, Deutschland', street: 'Holstenstraße', housenumber: '1', postcode: '24103', city: 'Kiel', place_type: 'house',
    });

    // Orte
    const apo = db.rows('entities').find((e) => e.external_ids_json?.osm === 'node/2')!;
    const pol = db.rows('entities').find((e) => e.external_ids_json?.osm === 'way/9')!;
    expect(apo).toMatchObject({ type: 'place', name: 'Holsten-Apotheke', origin: 'import', country: null });
    expect(apo.lat).toBeCloseTo(54.32332, 8);
    expect(propsOf(apo.id)).toEqual({
      name: 'Holsten-Apotheke', category: 'Apotheke', address: 'Holstenstraße 3, 24103 Kiel', opening_hours: 'Mo-Fr 08:00-18:30', website: 'https://example.org/apotheke', phone: '+49 431 000000',
    });
    expect(propsOf(pol.id)).toEqual({ name: 'Polizeirevier Altstadt', category: 'Polizeiwache', operator: 'Landespolizei Schleswig-Holstein' });
    expect(rows('entity_properties').every((p) => p.origin === 'import' && typeof p.source_record_id === 'string')).toBe(true);

    // Beziehungen Ort → Adresse mit Entfernung
    const rels = rows('relationships');
    expect(rels).toHaveLength(2);
    expect(rels.find((x) => x.from_id === apo.id)).toMatchObject({ to_id: address.id, type: 'near', label: 'in der Nähe von (2 m)', status: 'confirmed', origin: 'import' });
    expect(rels.find((x) => x.from_id === pol.id)!.rationale).toMatch(/^Entfernung 6 m \(Großkreis zwischen den Koordinaten von OpenStreetMap über maps\.mail\.ru \(VK Maps\) und Nominatim/);

    // Fallobjekte und Notiz
    expect(rows('case_items').map((i) => [i.kind, i.ref_id]).sort()).toEqual([['entity', address.id], ['entity', apo.id], ['entity', pol.id]].sort());
    const note = rows('notes')[0];
    expect(note).toMatchObject({ case_id: r.caseId, kind: 'note', entity_id: address.id, title: 'Umkreissuche übernommen: 1, Holstenstraße, Altstadt, Kiel, 24103, Deutschland' });
    expect(note.body).toContain('Adresse: 1, Holstenstraße, Altstadt, Kiel, 24103, Deutschland');
    expect(note.body).toContain('Geocoder: Nominatim (OpenStreetMap), abgerufen');
    expect(note.body).toContain('Radius 1000 m; Kategorien: Apotheken, Polizeiwachen; Suchtext „apo“');
    expect(note.body).toContain('Anbieter: OpenStreetMap über maps.mail.ru (VK Maps) (maps.mail.ru)');
    expect(note.body).toContain('Orte: 2 gefunden; übernommen 2 (2 neu, 0 vorhanden)');
    expect(note.body).toContain('Notiz: Vor Ort prüfen');
    expect(note.body).not.toContain('Teilergebnis');
  });

  it('hinterlegt je Objekt und Beziehung eine Fundstelle mit Anbieter, Abrufzeit und Namensnennung', async () => {
    core();
    const r = await addressToCase({ target: { newCase: { title: 'Fundstellen' } }, hit: hit(), nearby: nearby([place(1), place(2)]) });
    const records = new Map(rows('source_records').map((x) => [x.id, x]));
    for (const e of rows('entities')) {
      const ev = rows('evidence', (x) => x.entity_id === e.id);
      expect(ev).toHaveLength(1);
      expect(records.has(ev[0].source_record_id)).toBe(true);
    }
    const geo = records.get(rows('evidence', (x) => x.entity_id === r.addressObjectId)[0].source_record_id)!;
    expect(geo).toMatchObject({ source_id: 'nominatim', fetched_at: HIT_AT, url: 'https://www.openstreetmap.org/way/100', origin_key: 'osm:way/100', published_at: null });
    expect(geo.raw_json).toMatchObject({ attribution: OSM_ATTRIBUTION, fetchedAtKnown: true, hit: { id: 'nominatim:way/100' } });
    const poi = rows('source_records', (x) => x.source_id === 'overpass-vk' && x.native_id.startsWith('node/1@'))[0];
    expect(poi).toMatchObject({ fetched_at: NEAR_AT, url: 'https://www.openstreetmap.org/node/1', origin_key: 'osm:node/1', title: 'Apotheke 1' });
    expect(poi.raw_json).toMatchObject({ attribution: OSM_ATTRIBUTION, provider: 'OpenStreetMap über maps.mail.ru (VK Maps)', search: { radiusM: 1000, at: NEAR_AT } });
    for (const rel of rows('relationships')) {
      const ev = rows('evidence', (x) => x.relationship_id === rel.id);
      expect(ev).toHaveLength(1);
      expect(records.get(ev[0].source_record_id)).toBeTruthy();
    }
    // Quellendatensätze schreibt das System: nicht im Änderungsprotokoll, wie bei Registerimporten
    expect(db.writes.filter((w) => w.table === 'source_records').every((w) => w.actor === 'system')).toBe(true);
  });

  it('erfindet nichts: fehlende Angaben der Quelle fehlen auch am Objekt', async () => {
    core();
    const unnamed = place(3, { name: null, osmUrl: null });
    const photon = place(4, { id: 'photon:54.3,10.1', osmKey: null, provider: 'photon', sourceId: 'photon', name: 'Kiosk', category: 'supermarket', osmUrl: null });
    const r = await addressToCase({
      target: { newCase: { title: 'Nichts erfinden' } },
      hit: hit({ country: undefined, kind: undefined, street: undefined, housenumber: undefined, postcode: undefined, city: undefined, osm: undefined, id: 'nominatim:12345', fetchedAt: undefined }),
      nearby: nearby([unnamed, photon]),
    });
    const address = rows('entities', (e) => e.id === r.addressObjectId)[0];
    expect(address).toMatchObject({ country: null, external_ids_json: {} }); // Nominatims interne place_id ist keine dauerhafte Kennung
    expect(propsOf(address.id)).toEqual({ address: '1, Holstenstraße, Altstadt, Kiel, 24103, Deutschland' });
    const geo = rows('source_records', (x) => x.source_id === 'nominatim')[0];
    expect(geo.raw_json.fetchedAtKnown).toBe(false);
    expect(rows('notes')[0].body).toContain('Abrufzeit unbekannt');
    const u = rows('entities', (e) => e.lat === unnamed.lat)[0];
    expect(u.name).toBe('Apotheke (ohne Namen)');
    expect(propsOf(u.id)).toEqual({ category: 'Apotheke' }); // keine Bezeichnung „laut Quelle“, keine Öffnungszeiten, keine Website
    const k = rows('entities', (e) => e.name === 'Kiosk')[0];
    expect(k.external_ids_json).toEqual({}); // Photon ohne OSM-Kennung: Koordinaten sind keine Kennung
    expect(rows('evidence', (x) => x.entity_id === u.id)[0].url).toBeNull();
  });

  it('meldet einen Teilergebnis-Lauf in der Notiz und nennt Filter und Kappung', async () => {
    core();
    const all = [place(1), place(2), place(3)];
    await addressToCase({
      target: { newCase: { title: 'Teil' } }, hit: hit(), nearby: nearby(all, {
        shown: [all[0]],
        result: {
          status: 'partial', truncated: { pharmacy: 12 }, subset: ['police'],
          failures: [{ provider: 'overpass', categories: ['police'], failure: 'gateway_timeout', reason: { de: 'Zeitüberschreitung beim Server', en: 'Server timeout' } }],
        },
      }),
    });
    const body = rows('notes')[0].body as string;
    expect(body).toContain('Teilergebnis: ja – Polizeiwachen: Zeitüberschreitung beim Server; nur Teilergebnis (Photon): Polizeiwachen; gekappt: Apotheken +12');
    expect(body).toContain('Orte: 3 gefunden, davon 1 in der gefilterten Liste; übernommen 1');
    expect(rows('entities')).toHaveLength(2);
  });

  it('prüft die Eingabe, bevor etwas geschrieben wird', async () => {
    core();
    await expect(addressToCase({ target: { newCase: { title: '  ' } }, hit: hit() })).rejects.toBeInstanceOf(AddressToCaseError);
    await expect(addressToCase({ target: { newCase: { title: 'x'.repeat(301) } }, hit: hit() })).rejects.toBeInstanceOf(CaseInputError);
    await expect(addressToCase({ target: { newCase: { title: 'A' } }, hit: hit({ lat: 200 }) })).rejects.toMatchObject({ field: 'hit' });
    await expect(addressToCase({ target: { caseId: 'fehlt' }, hit: hit() })).rejects.toMatchObject({ field: 'caseId' });
    expect(db.rows('cases')).toHaveLength(0);
    expect(db.rows('entities')).toHaveLength(0);
  });
});

describe('Bestehender Fall und Dubletten', () => {
  it('legt in einen bestehenden Fall ab; was schon darin steht, kommt nicht doppelt', async () => {
    core({ cases: [kase('c1')] });
    const first = await addressToCase({ target: { caseId: 'c1' }, hit: hit(), nearby: nearby([place(1), place(2)]) });
    expect(first).toMatchObject({ caseId: 'c1', caseTitle: 'Hafen', created: 3, reused: 0, linked: 3 });
    const again = await addressToCase({ target: { caseId: 'c1' }, hit: hit(), nearby: nearby([place(1), place(2), place(3)]) });
    expect(again).toMatchObject({ created: 1, reused: 3, linked: 1, addressObjectId: first.addressObjectId });
    expect(rows('entities')).toHaveLength(4);
    expect(rows('relationships')).toHaveLength(3); // keine zweite Beziehung für 1 und 2
    expect(rows('case_items', (i) => i.case_id === 'c1')).toHaveLength(4);
    expect(rows('notes')).toHaveLength(2);
    expect(rows('cases')).toHaveLength(1);
  });

  it('verwendet Objekte mit derselben Kennung wieder und verändert sie nicht', async () => {
    const own = { id: 'e-apo', type: 'company', name: 'Apotheke (eigene Akte)', lat: null, lon: null, external_ids_json: { osm: 'node/2' }, origin: 'manual', aliases_json: [], merged_into: null, created_at: NOW, updated_at: NOW };
    const cam = { id: 'e-cam', type: 'place', name: 'Kamera Hafen', lat: 54.32, lon: 10.14, external_ids_json: { webcam: 'kiel-hafen' }, origin: 'manual', aliases_json: [], merged_into: null, created_at: NOW, updated_at: NOW };
    core({ cases: [kase('c1')], entities: [own, cam] });
    const webcam = place(7, { id: 'webcam:kiel-hafen', osmKey: null, provider: 'webcams', sourceId: 'webcams', cameraId: 'kiel-hafen', category: 'webcam', name: 'Hafenkamera', osmUrl: null });
    const r = await addressToCase({ target: { caseId: 'c1' }, hit: hit(), nearby: nearby([place(1), place(2), webcam]) });
    expect(r).toMatchObject({ created: 2, reused: 2, linked: 4 });
    expect(rows('entities', (e) => e.id === 'e-apo')[0]).toEqual(own);
    expect(db.writes.some((w) => w.table === 'entities' && (w.row?.id === 'e-apo' || w.row?.id === 'e-cam'))).toBe(false);
    expect(rows('entity_properties', (p) => p.entity_id === 'e-apo' || p.entity_id === 'e-cam')).toHaveLength(0);
    expect(rows('relationships', (x) => x.from_id === 'e-apo' || x.from_id === 'e-cam')).toHaveLength(2);
    expect(rows('case_items').map((i) => i.ref_id)).toEqual(expect.arrayContaining(['e-apo', 'e-cam']));
  });

  it('erkennt die Adresse wieder: gleiche Kennung oder ≤ 15 m mit gleicher Anschrift, auch von einem anderen Geocoder', async () => {
    core({ cases: [kase('c1')] });
    const a = await addressToCase({ target: { caseId: 'c1' }, hit: hit() });
    const geo = hit({ id: 'geoapify:51abc', provider: 'geoapify', osm: undefined, label: 'Holstenstraße 1, 24103 Kiel, Germany', lat: 54.32334, lon: 10.13945 });
    const b = await addressToCase({ target: { caseId: 'c1' }, hit: geo });
    expect(b).toMatchObject({ addressObjectId: a.addressObjectId, created: 0, reused: 1, linked: 0 });
    // anderes Haus nebenan: eigenes Objekt
    const c = await addressToCase({ target: { caseId: 'c1' }, hit: hit({ id: 'nominatim:way/101', osm: { type: 'way', id: 101 }, housenumber: '3', label: '3, Holstenstraße, Altstadt, Kiel, 24103, Deutschland', lat: 54.32335 }) });
    expect(c.addressObjectId).not.toBe(a.addressObjectId);
  });

  it('überspringt einen Ort, der die Adresse selbst ist, und doppelte Einträge der Liste', async () => {
    core();
    const self = place(0, { id: 'overpass:way/100', osmKey: 'osm:way/100', name: 'Haus Holstenstraße 1' });
    const viaGeoapify = place(1, { id: 'geoapify:p1', provider: 'geoapify', sourceId: 'geoapify', osmKey: 'osm:node/1' });
    const r = await addressToCase({ target: { newCase: { title: 'Doppelt' } }, hit: hit(), nearby: nearby([self, place(1), viaGeoapify, place(1)]) });
    expect(r.created).toBe(2);
    expect(r.skipped).toEqual(expect.arrayContaining([
      { reason: 'ist die gesuchte Adresse selbst', count: 1 },
      { reason: 'doppelt in der Liste (gleiche Kennung oder dasselbe Objekt)', count: 2 },
    ]));
  });
});

describe('Obergrenze, Fortschritt und Leistung', () => {
  it(`übernimmt höchstens ${MAX_CASE_PLACES} Orte, die nächsten zuerst, in wenigen großen Schreibaufrufen`, async () => {
    core();
    const many = Array.from({ length: MAX_CASE_PLACES + 5 }, (_, i) => place(MAX_CASE_PLACES + 5 - i)); // weiteste zuerst
    const progress: [number, number][] = [];
    const started = performance.now();
    const r = await addressToCase({ target: { newCase: { title: 'Viele' } }, hit: hit(), nearby: nearby(many) }, (d, t) => progress.push([d, t]));
    const ms = performance.now() - started;
    expect(r.created).toBe(MAX_CASE_PLACES + 1);
    expect(r.skipped).toEqual([{ reason: `Obergrenze von ${MAX_CASE_PLACES} Orten je Übernahme; die ${MAX_CASE_PLACES} nächsten wurden übernommen`, count: 5 }]);
    const osm = new Set(rows('entities').map((e) => e.external_ids_json?.osm));
    expect(osm.has(`node/${MAX_CASE_PLACES}`)).toBe(true);
    expect(osm.has(`node/${MAX_CASE_PLACES + 1}`)).toBe(false);
    expect(progress[0]).toEqual([0, MAX_CASE_PLACES + 1]);
    expect(progress.at(-1)).toEqual([MAX_CASE_PLACES + 1, MAX_CASE_PLACES + 1]);
    expect(progress.map((p) => p[0])).toEqual([...progress.map((p) => p[0])].sort((a, b) => a - b));
    const calls = rpc.mock.calls.filter(([c]) => c === 'repo.upsert_many').length;
    expect(calls).toBeLessThanOrEqual(40);
    expect(rows('notes')[0].body).toContain(`Nicht übernommen: 5 – Obergrenze`);
    expect(ms).toBeLessThan(10_000);
  });
});

describe('Rückgängig und Abbruch', () => {
  it('ein Strg+Z nimmt die ganze Übernahme in einen neuen Fall zurück, Wiederholen bringt sie wieder', async () => {
    core();
    await addressToCase({ target: { newCase: { title: 'Rückgängig' } }, hit: hit(), nearby: nearby([place(1), place(2), place(3)]), note: 'n' });
    expect(db.userGroups()).toHaveLength(1);
    expect(await undo()).not.toBeNull();
    for (const t of ['cases', 'entities', 'entity_properties', 'relationships', 'evidence', 'case_items', 'notes']) expect(rows(t), t).toHaveLength(0);
    expect(await undo()).toBeNull();
    expect(await rpc('audit.redo', {})).not.toBeNull();
    expect(rows('cases')).toHaveLength(1);
    expect(rows('entities')).toHaveLength(4);
    expect(rows('relationships')).toHaveLength(3);
  });

  it('bei einem bestehenden Fall bleibt der Fall; die Zuordnung der gespeicherten Adresse geht mit zurück', async () => {
    core({ cases: [kase('c1')] });
    const s = await saveAddress(hit(), { label: 'Objekt A' });
    await addressToCase({ target: { caseId: 'c1' }, hit: hit(), nearby: nearby([place(1)]) });
    expect(rows('locations', (l) => l.id === s.id)[0].case_id).toBe('c1');
    // die Bezeichnung des Nutzers wird Zweitname des Adressobjekts
    expect(rows('entities', (e) => e.type === 'place' && e.external_ids_json?.osm === 'way/100')[0].aliases_json).toEqual(['Objekt A']);
    await undo();
    expect(rows('cases')).toHaveLength(1);
    expect(rows('entities')).toHaveLength(0);
    expect(rows('case_items')).toHaveLength(0);
    expect(rows('locations', (l) => l.id === s.id)[0].case_id ?? null).toBeNull();
    // das Speichern selbst ist ein eigener, früherer Schritt
    expect(rows('locations')).toHaveLength(1);
  });

  it('eine gespeicherte Adresse eines anderen Falls wird als Ort verknüpft, nicht umgehängt', async () => {
    core({ cases: [kase('c1'), { ...kase('c2'), case_no: 'GTH-2026-0002' }] });
    await saveAddress(hit());
    await addressToCase({ target: { caseId: 'c1' }, hit: hit() });
    await addressToCase({ target: { caseId: 'c2' }, hit: hit() });
    expect(rows('locations')[0].case_id).toBe('c1');
    expect(rows('case_items', (i) => i.case_id === 'c2' && i.kind === 'location')).toHaveLength(1);
  });

  it('fällt der Kern mitten im Schreiben aus, bleibt nichts zurück und die Meldung sagt es', async () => {
    core({}, {});
    const upsertMany = db.handlers['repo.upsert_many']!;
    rpc.mockImplementation(rpcMock({
      ...db.handlers,
      'repo.upsert_many': (a) => {
        if (a.table === 'relationships') throw new CoreError({ code: 'db', message: 'disk I/O error' });
        return upsertMany(a);
      },
    }));
    const err = await addressToCase({ target: { newCase: { title: 'Abbruch' } }, hit: hit(), nearby: nearby([place(1), place(2)]) }).catch((e) => e);
    expect(err).toBeInstanceOf(AddressToCaseError);
    expect(err.message).toMatch(/disk I\/O error.*wieder entfernt/);
    for (const t of ['cases', 'entities', 'entity_properties', 'evidence', 'case_items', 'notes']) expect(rows(t), t).toHaveLength(0);
  });

  it('ohne Umkreissuche: nur die Adresse und die Notiz', async () => {
    core({ cases: [kase('c1')] });
    const progress: number[] = [];
    const r = await addressToCase({ target: { caseId: 'c1' }, hit: hit() }, (d) => progress.push(d));
    expect(r).toMatchObject({ created: 1, reused: 0, linked: 1, skipped: [] });
    expect(progress).toEqual([0, 1]);
    expect(rows('notes')[0]).toMatchObject({ title: 'Adresse übernommen: 1, Holstenstraße, Altstadt, Kiel, 24103, Deutschland' });
    expect(rows('notes')[0].body).toContain('Ohne Umkreissuche übernommen.');
  });
});
