/**
 * Verwaiste Rohdatensätze der Adresssuche (ADDR1 offen, FIX7): Die reguläre Wartung räumt außer GLEIF und Wikidata auch
 * Quellendatensätze aus Nominatim, Photon, Geoapify, Overpass (alle Instanzen) und Webcams auf, mit denselben Schutzregeln:
 * nie, solange etwas darauf zeigt oder Rückgängig, Wiederholen oder ein offenes Entflechten eine Angabe mit Verweis darauf
 * zurückbringen kann. Kern samt Änderungsprotokoll nachgebildet (`address/logic/test-core.ts`); Treffer und Orte nachgebaut.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { Row } from '@/core/contracts';
import { DEFAULTS, useSettings } from '@/core/settings';
import { resetCore, rpcMock } from '@/core/testing';
import { addressToCase, OSM_ATTRIBUTION, type AddressHit, type NearbyResult, type Place } from '@/modules/address/logic';
import { auditCore, type AuditCore } from '@/modules/address/logic/test-core';
import { pruneNow } from '@/modules/datasources/logic/service';
import { pruneOrphanRecords } from './index';

const NOW = 1_800_000_000_000;
let db: AuditCore;
const core = (seed: Record<string, Row[]> = {}) => {
  db = auditCore(seed);
  rpc.mockImplementation(rpcMock({ ...db.handlers, 'maintenance.prune': () => ({ deleted: { events: 0 } }) }));
  return db;
};
const records = () => db.rows('source_records').map((r) => r.id as string).sort();
const record = (id: string, sourceId: string, p: Row = {}): Row => ({ id, source_id: sourceId, native_id: id.slice(sourceId.length + 1), fetched_at: 1, ...p });

const hit: AddressHit = {
  id: 'nominatim:way/100', provider: 'nominatim', label: '1, Holstenstraße, Altstadt, Kiel, 24103, Deutschland', lat: 54.3233, lon: 10.1394,
  kind: 'house', country: 'DE', city: 'Kiel', postcode: '24103', street: 'Holstenstraße', housenumber: '1', osm: { type: 'way', id: 100 },
  attribution: OSM_ATTRIBUTION, fetchedAt: NOW - 120_000,
};
const place = (n: number, p: Partial<Place>): Place => ({
  id: `overpass:node/${n}`, osmKey: `osm:node/${n}`, name: `Ort ${n}`, category: 'pharmacy', lat: 54.3233 + n * 1e-5, lon: 10.1394, distanceM: n,
  address: null, openingHours: null, website: null, phone: null, email: null, operator: null, cuisine: null, provider: 'overpass',
  sourceId: 'overpass-vk', sourceName: 'OpenStreetMap über maps.mail.ru (VK Maps)', attribution: OSM_ATTRIBUTION, fetchedAt: NOW - 60_000, stale: false,
  osmUrl: `https://www.openstreetmap.org/node/${n}`, ...p,
});
/** je Anbieter der Umgebungssuche ein Ort */
const PLACES: Place[] = [
  place(1, {}),
  place(2, { id: 'overpass:node/2', osmKey: 'osm:node/2', sourceId: 'overpass-coffee', sourceName: 'OpenStreetMap über Private.coffee' }),
  place(3, { id: 'photon:node/3', osmKey: null, provider: 'photon', sourceId: 'photon', sourceName: 'Photon (komoot)', osmUrl: null }),
  place(4, { id: 'geoapify:abc4', osmKey: null, provider: 'geoapify', sourceId: 'geoapify', sourceName: 'Geoapify Places', osmUrl: null }),
  place(5, { id: 'webcam:windy-1500000005', osmKey: null, category: 'webcam', provider: 'webcams', sourceId: 'windy', sourceName: 'Windy Webcams', osmUrl: null, cameraId: 'windy-1500000005' }),
];
const nearby = (places: Place[]) => {
  const result: NearbyResult = {
    status: 'ok', center: { lat: hit.lat, lon: hit.lon }, radiusM: 500, categories: ['pharmacy', 'webcam'], places, counts: {}, truncated: {}, runs: [],
    failures: [], subset: [], dropped: { private: 0, outside: 0, unmatched: 0 }, fetchedAt: NOW - 60_000, stale: false,
    origin: { label: { de: 'OpenStreetMap', en: 'OpenStreetMap' }, providers: ['overpass', 'photon', 'geoapify', 'webcams'], hosts: ['maps.mail.ru'], partial: false, fromCache: false, dataAt: NOW - 3_600_000 },
  };
  return { result, places, radiusM: 500, categories: ['pharmacy', 'webcam'] as Place['category'][] };
};
/** Eine neue Änderung des Nutzers verwirft den Wiederholen-Stapel (Kern: `undone` 1 → 2) */
const userChange = () => rpc('repo.upsert', { table: 'notes', row: { id: 'n-later', body: 'später', case_id: null, entity_id: null } });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  resetCore([]);
  useSettings.setState({ values: { ...DEFAULTS, 'general.language': 'de' }, loaded: true });
});

describe('Wartung: verwaiste Rohdatensätze der Adresssuche (FIX7)', () => {
  it('räumt nach Rückgängig und verworfenem Wiederholen alle Datensätze einer Übernahme auf, vorher keinen', async () => {
    core({
      // ein Register-Datensatz, auf den ein anderes Objekt zeigt, und einer einer Quelle, die die Wartung nicht kennt
      entities: [{ id: 'siemens', type: 'company', name: 'Siemens AG', origin: 'import' }],
      entity_properties: [{ id: 'p-lei', entity_id: 'siemens', key: 'lei', value: 'X', source_record_id: 'gleif:X@v1', origin: 'import' }],
      source_records: [record('gleif:X@v1', 'gleif'), record('gdelt:abc', 'gdelt')],
    });
    await addressToCase({ target: { newCase: { title: 'Holstenstraße' } }, hit, nearby: nearby(PLACES) });
    const fromAddress = records().filter((id) => !['gleif:X@v1', 'gdelt:abc'].includes(id));
    // Adresse (Nominatim) und je Ort einer: Overpass (zwei Instanzen), Photon, Geoapify, Webcam
    expect(fromAddress.map((id) => id.slice(0, id.indexOf(':'))).sort()).toEqual(['geoapify', 'nominatim', 'overpass-coffee', 'overpass-vk', 'photon', 'windy']);

    // in Gebrauch: nichts zu tun
    expect(await pruneNow()).toEqual({ events: 0 });
    expect(records()).toHaveLength(8);
    // rückgängig gemacht, Wiederholen möglich: bleiben
    expect(await rpc('audit.undo', {})).not.toBeNull();
    expect(db.rows('entities').map((e) => e.id)).toEqual(['siemens']);
    expect(await pruneNow()).toEqual({ events: 0 });
    expect(records()).toHaveLength(8);
    // Wiederholen bringt alles samt Verweisen zurück
    expect(await rpc('audit.redo', {})).not.toBeNull();
    expect(db.rows('entity_properties').filter((p) => p.source_record_id === fromAddress[0]).length).toBeGreaterThan(0);
    await rpc('audit.undo', {});
    // eine neue Änderung verwirft Wiederholen: jetzt kann nichts mehr auf die Datensätze zeigen
    await userChange();
    expect(await pruneNow()).toEqual({ events: 0, source_records: 6 });
    expect(records()).toEqual(['gdelt:abc', 'gleif:X@v1']);
  });

  it('je Herkunft: ein offenes Entflechten oder ein rückgängig machbarer Schritt hält den Datensatz, sonst geht er', async () => {
    const orphans = [
      record('overpass:node/7@t', 'overpass'), record('overpass-vk:node/8@t', 'overpass-vk'), record('photon:node/9@t', 'photon'),
      record('geoapify:p10@t', 'geoapify'), record('nominatim:way/11@t', 'nominatim'),
      record('foto-webcam:husum@t', 'foto-webcam', { origin_key: 'webcam:fw-husum' }),
    ];
    core({ source_records: [...orphans, record('overpassive:x', 'overpassive'), record('windy:x@t', 'windy', { origin_key: 'windy:x' })] });
    const ref = (id: string) => ({ id: `p-${id}`, entity_id: 'gone', key: 'name', value: 'x', source_record_id: id });
    // Entflechten offen: Schnappschuss nennt den Overpass-Datensatz; Protokoll: gelöschte Eigenschaft (Rückgängig möglich)
    db.rows('merge_log').push({ id: 'm1', winner_id: 'a', loser_id: 'gone', snapshot_json: { entity_properties: [ref('overpass:node/7@t')] }, at: 1, undone_at: null });
    db.rows('audit_logs').push(
      { id: 1, actor: 'user', action: 'delete', table_name: 'entity_properties', row_id: 'p1', group_id: 'g1', before_json: ref('foto-webcam:husum@t'), after_json: null, undone: 0 },
      { id: 2, actor: 'user', action: 'insert', table_name: 'evidence', row_id: 'e1', group_id: 'g2', before_json: null, after_json: { __cascade: [{ id: 'e1', source_record_id: 'photon:node/9@t' }] }, undone: 1 },
    );
    expect(await pruneOrphanRecords('overpass')).toBe(1);
    expect(await pruneOrphanRecords('webcams')).toBe(0);
    expect(await pruneOrphanRecords('photon')).toBe(0);
    expect(await pruneOrphanRecords('geoapify')).toBe(1);
    expect(await pruneOrphanRecords('nominatim')).toBe(1);
    expect(records()).toEqual(['foto-webcam:husum@t', 'overpass:node/7@t', 'overpassive:x', 'photon:node/9@t', 'windy:x@t']);
    // Entflechten zurückgenommen, Schritte verworfen: auch diese gehen; fremde Quellen bleiben
    db.rows('merge_log')[0].undone_at = 2;
    for (const a of db.rows('audit_logs')) a.undone = 2;
    expect(await pruneOrphanRecords('overpass')).toBe(1);
    expect(await pruneOrphanRecords('webcams')).toBe(1);
    expect(await pruneOrphanRecords('photon')).toBe(1);
    expect(records()).toEqual(['overpassive:x', 'windy:x@t']);
  });

  it('erkennt Verweise auch, wenn die Kennung nicht mit der Quelle beginnt (z. B. aus einem Fallimport)', async () => {
    core({ source_records: [record('imported-1', 'photon', { native_id: 'node/1@t' }), record('odd"id', 'photon', { native_id: 'node/2@t' })] });
    db.rows('audit_logs').push({ id: 1, actor: 'user', action: 'insert', table_name: 'entity_properties', row_id: 'p1', group_id: 'g', before_json: null, after_json: { id: 'p1', source_record_id: 'imported-1' }, undone: 1 });
    // der eine wird noch gebraucht, der andere lässt sich im Protokoll nicht sicher suchen: beide bleiben
    expect(await pruneOrphanRecords('photon')).toBe(0);
    db.rows('audit_logs')[0].undone = 2;
    expect(await pruneOrphanRecords('photon')).toBe(1);
    expect(records()).toEqual(['odd"id']);
  });

  it('prüft große Bestände in Runden: viele verwaiste und benutzte Datensätze, jeder richtig entschieden', async () => {
    const all = Array.from({ length: 1_203 }, (_, i) => record(`overpass-vk:node/${i}@t`, 'overpass-vk'));
    const used = all.filter((_, i) => i % 7 === 0);
    core({
      source_records: all,
      entity_properties: used.map((r, i) => ({ id: `p${i}`, entity_id: 'e', key: 'name', value: 'x', source_record_id: r.id })),
      evidence: [{ id: 'ev', entity_id: 'e', source_record_id: 'overpass-vk:node/1@t' }],
    });
    expect(await pruneOrphanRecords('overpass')).toBe(all.length - used.length - 1);
    expect(records()).toEqual([...used.map((r) => r.id as string), 'overpass-vk:node/1@t'].sort());
    // Liste, Verweisprüfung und Protokollsuche in Runden statt je Datensatz
    const reads = rpc.mock.calls.filter(([c]) => c === 'repo.list' || c === 'repo.count').length;
    expect(reads).toBeLessThan(40);
  });
});
