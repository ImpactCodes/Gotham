/**
 * Integrationslauf der Adresslogik gegen den echten Rust-Kern über eine eigene Dev-Brücke mit eigenem Datenordner (der Lauf
 * benutzt Rückgängig/Wiederholen; auf der gemeinsamen Datenbank träfe das fremde Änderungen). Ohne beide Schalter übersprungen:
 *
 *   GOTHAM_IT_BRIDGE=http://127.0.0.1:1580 GOTHAM_IT_OWN=1 npx vitest run src/modules/address/logic/integration.test.ts
 *
 * Prüft: gespeicherte Adressen (Ablage in `locations`, Mustersuche im JSON, Dublette, Löschen und Rückgängig), Übernahme von
 * 1.005 Orten in einen neuen Fall (Obergrenze, Laufzeit, Fundstellen, eine Änderungsgruppe), ein Rückgängig-Schritt für die
 * ganze Übernahme samt Fall, Wiederholen, erneute Übernahme mit Wiederverwendung. Alle Einträge liegen mitten im Atlantik,
 * tragen eine Zufallsmarke und werden am Ende zurückgenommen; Quellendatensätze (nicht im Protokoll) werden gelöscht.
 * Treffer und Orte sind nachgebaut, es gibt keinen Abruf bei einem Anbieter.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ bridge: process.env.GOTHAM_IT_BRIDGE ?? '', own: process.env.GOTHAM_IT_OWN === '1' }));

vi.mock('@/core/rpc', async (original) => {
  const real = await original<typeof import('@/core/rpc')>();
  const rpc = async (cmd: string, args: unknown) => {
    let res: Response;
    try {
      res = await fetch(`${env.bridge}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:1420' }, body: JSON.stringify({ cmd, args }) });
    } catch {
      throw new real.CoreError({ code: 'network', message: `Brücke ${env.bridge} nicht erreichbar` });
    }
    const data = await res.json();
    if (!data.ok) throw new real.CoreError(data.error);
    return data.result;
  };
  return { ...real, rpc };
});

import type { Row } from '@/core/contracts';
import { db } from '@/core/db';
import { rpc } from '@/core/rpc';
import { DEFAULTS, useSettings } from '@/core/settings';
import { addressToCase, OSM_ATTRIBUTION, removeSavedAddress, saveAddress, type AddressHit, type NearbyResult, type Place } from './index';
import { listSaved } from './saved';

useSettings.setState({ values: { ...DEFAULTS, 'general.language': 'de' }, loaded: true });

const mark = Math.random().toString(36).slice(2, 8);
const base = 9_000_000_000 + Math.floor(Math.random() * 1_000_000) * 2000;
const lat0 = 0.5 + Math.random() * 0.4;
const lon0 = -30.5 - Math.random() * 0.4;
const at = Date.now() - 777;

const hit = (p: Partial<AddressHit> = {}): AddressHit => ({
  id: `nominatim:way/${base}`, provider: 'nominatim', label: `IT ${mark} Teststraße 1, 99999 Prüfort`, lat: lat0, lon: lon0, kind: 'house',
  street: `IT ${mark} Teststraße`, housenumber: '1', postcode: '99999', city: 'Prüfort', osm: { type: 'way', id: base }, attribution: OSM_ATTRIBUTION, fetchedAt: at, ...p,
});
const place = (n: number): Place => ({
  id: `overpass:node/${base + n}`, osmKey: `osm:node/${base + n}`, name: `IT ${mark} Ort ${n}`, category: n % 2 ? 'pharmacy' : 'police',
  lat: lat0 + n * 1e-5, lon: lon0, distanceM: null, address: n % 3 ? null : `IT ${mark} Weg ${n}`, openingHours: n % 5 ? null : 'Mo-Fr 08:00-18:00',
  website: null, phone: null, email: null, operator: null, cuisine: null, provider: 'overpass', sourceId: 'overpass-vk',
  sourceName: 'OpenStreetMap über maps.mail.ru (VK Maps)', attribution: OSM_ATTRIBUTION, fetchedAt: at, stale: false, osmUrl: `https://www.openstreetmap.org/node/${base + n}`,
});
const result = (places: Place[]): NearbyResult => ({
  status: 'ok', center: { lat: lat0, lon: lon0 }, radiusM: 2000, categories: ['pharmacy', 'police'], places, counts: {}, truncated: {}, runs: [], failures: [],
  subset: [], origin: null, dropped: { private: 0, outside: 0, unmatched: 0 }, fetchedAt: at, stale: false,
});
const lastAuditId = async () => ((await db.list('audit_logs', { orderBy: [{ col: 'id', desc: true }], limit: 1 }))[0]?.id as number | undefined) ?? 0;
const count = (table: 'entities' | 'relationships' | 'case_items' | 'notes' | 'cases', where: [string, '=' | 'like' | 'in', unknown][]) => db.count(table, where);

describe.skipIf(!env.bridge || !env.own)('Adresslogik gegen den echten Kern', () => {
  afterAll(async () => {
    await rpc('repo.delete_where', { table: 'source_records', where: [['native_id', 'like', `%@${new Date(at).toISOString()}`]] });
  });

  it('gespeicherte Adressen: Ablage, Dublette, Löschen und Rückgängig', async () => {
    const a = await saveAddress(hit(), { label: `IT ${mark} Objekt`, note: 'Notiz', search: { radiusM: 500, categories: ['police'] } });
    expect((await listSaved()).find((s) => s.id === a.id)).toMatchObject({ label: `IT ${mark} Objekt`, note: 'Notiz', search: { radiusM: 500, categories: ['police'] }, provider: 'nominatim' });
    const b = await saveAddress(hit({ id: 'geoapify:it', provider: 'geoapify', osm: undefined, lat: lat0 + 3e-5, label: `IT ${mark} Teststraße 1, 99999 Prüfort, Atlantik` }));
    expect(b.id).toBe(a.id);
    const row = await db.get('locations', a.id);
    expect(row).toMatchObject({ kind: 'place', favorite: 1 });
    expect(row!.geometry_json).toMatchObject({ type: 'Point', gotham: { origin: 'address-search', hit: { provider: 'geoapify' } } });
    await removeSavedAddress(a.id);
    expect(await db.get('locations', a.id)).toBeNull();
    expect(await rpc('audit.undo', {})).not.toBeNull();
    expect((await listSaved()).find((s) => s.id === a.id)).toMatchObject({ label: `IT ${mark} Objekt`, note: 'Notiz' });
    await removeSavedAddress(a.id);
  });

  it('Übernahme von 1.005 Orten in einen neuen Fall: Obergrenze, eine Änderungsgruppe, ein Rückgängig-Schritt, Wiederholen', async () => {
    const places = Array.from({ length: 1005 }, (_, i) => place(1005 - i));
    const before = await lastAuditId();
    const progress: number[] = [];
    const t0 = performance.now();
    const r = await addressToCase({ target: { newCase: { title: `IT ${mark} Übernahme` } }, hit: hit(), nearby: { result: result(places), places, radiusM: 2000, categories: ['pharmacy', 'police'] } }, (d) => progress.push(d));
    const ms = Math.round(performance.now() - t0);
    console.log(`addressToCase 1.005 Orte (1.000 übernommen) gegen den echten Kern: ${ms} ms`);
    expect(r).toMatchObject({ created: 1001, reused: 0, linked: 1001 });
    expect(r.skipped).toEqual([expect.objectContaining({ count: 5 })]);
    expect(progress.at(-1)).toBe(1001);

    expect(await count('entities', [['name', 'like', `IT ${mark} Ort %`]])).toBe(1000);
    expect(await count('relationships', [['to_id', '=', r.addressObjectId], ['type', '=', 'near']])).toBe(1000);
    expect(await count('case_items', [['case_id', '=', r.caseId]])).toBe(1001);
    expect(await count('notes', [['case_id', '=', r.caseId]])).toBe(1);
    const apo = (await db.list('entities', { where: [['name', '=', `IT ${mark} Ort 5`]], limit: 1 }))[0];
    const props = await db.list('entity_properties', { where: [['entity_id', '=', apo.id]], limit: 50 });
    expect(Object.fromEntries(props.map((p: Row) => [p.key, p.value]))).toEqual({ name: `IT ${mark} Ort 5`, category: 'Apotheke', opening_hours: 'Mo-Fr 08:00-18:00' });
    const ev = await db.list('evidence', { where: [['entity_id', '=', apo.id]], limit: 5 });
    expect(ev).toHaveLength(1);
    expect(await db.get('source_records', ev[0].source_record_id)).toMatchObject({ source_id: 'overpass-vk', fetched_at: at, url: `https://www.openstreetmap.org/node/${base + 5}` });

    // alles seit der Anlage des Falls in einer Gruppe des Nutzers
    const log = await db.list('audit_logs', { where: [['id', '>', before]], limit: 50_000 });
    const groups = new Set(log.map((e: Row) => e.group_id));
    console.log(`Protokolleinträge der Übernahme: ${log.length}, Gruppen: ${groups.size}`);
    expect(groups.size).toBe(1);
    expect(log.some((e: Row) => e.table_name === 'cases' && e.action === 'insert')).toBe(true);

    const t1 = performance.now();
    expect(await rpc('audit.undo', {})).not.toBeNull();
    console.log(`Rückgängig der ganzen Übernahme: ${Math.round(performance.now() - t1)} ms`);
    expect(await db.get('cases', r.caseId)).toBeNull();
    expect(await db.get('entities', r.addressObjectId)).toBeNull();
    expect(await count('entities', [['name', 'like', `IT ${mark} Ort %`]])).toBe(0);
    expect(await count('relationships', [['to_id', '=', r.addressObjectId]])).toBe(0);
    expect(await count('case_items', [['case_id', '=', r.caseId]])).toBe(0);
    expect(await count('notes', [['case_id', '=', r.caseId]])).toBe(0);

    expect(await rpc('audit.redo', {})).not.toBeNull();
    expect(await db.get('cases', r.caseId)).not.toBeNull();
    expect(await count('entities', [['name', 'like', `IT ${mark} Ort %`]])).toBe(1000);
    expect(await count('case_items', [['case_id', '=', r.caseId]])).toBe(1001);

    // zweite Übernahme in denselben Fall: alles wiederverwendet, nichts doppelt
    const again = await addressToCase({ target: { caseId: r.caseId }, hit: hit(), nearby: { result: result(places.slice(-10)), places: places.slice(-10), radiusM: 2000, categories: ['pharmacy'] } });
    expect(again).toMatchObject({ created: 0, reused: 11, linked: 0, addressObjectId: r.addressObjectId });
    expect(await count('relationships', [['to_id', '=', r.addressObjectId], ['type', '=', 'near']])).toBe(1000);

    // aufräumen: zweite Übernahme (nur Notiz) und die erste samt Fall
    expect(await rpc('audit.undo', {})).not.toBeNull();
    expect(await rpc('audit.undo', {})).not.toBeNull();
    expect(await db.get('cases', r.caseId)).toBeNull();
    expect(await count('entities', [['name', 'like', `IT ${mark} %`]])).toBe(0);
  }, 120_000);
});
