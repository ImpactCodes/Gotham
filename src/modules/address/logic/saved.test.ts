/**
 * Gespeicherte Adressen: Speichern in `locations`, Dubletten (≤ 15 m und gleiche Anschrift), Umbenennen, Notiz, gespeicherte
 * Umkreissuche, Löschen mit Rückgängig, Liste als Hook. Kern nachgebildet samt Änderungsprotokoll (`test-core.ts`).
 */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import { bus } from '@/core/bus';
import type { Row } from '@/core/contracts';
import { DEFAULTS, useSettings } from '@/core/settings';
import { resetCore, rpcMock } from '@/core/testing';
import {
  findSaved, removeSavedAddress, saveAddress, SavedAddressError, savedToHit, updateSavedAddress, useSavedAddresses, type AddressHit, type SavedAddress,
} from './index';
import { auditCore, type AuditCore } from './test-core';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = 1_800_000_000_000;
let db: AuditCore;
const core = (seed: Record<string, Row[]> = {}) => {
  db = auditCore(seed);
  rpc.mockImplementation(rpcMock(db.handlers));
  return db;
};
const undo = () => rpc('audit.undo', {});

/** Nachgebaute Treffer (Felder wie `parseNominatim`/`parseGeoapifyGeocode` sie liefern), keine echten Antworten */
const nominatim = (p: Partial<AddressHit> = {}): AddressHit => ({
  id: 'nominatim:way/100', provider: 'nominatim', label: '1, Holstenstraße, Altstadt, Kiel, 24103, Deutschland', lat: 54.3233, lon: 10.1394,
  kind: 'house', country: 'DE', city: 'Kiel', postcode: '24103', street: 'Holstenstraße', housenumber: '1', osm: { type: 'way', id: 100 },
  attribution: '© OpenStreetMap-Mitwirkende, ODbL 1.0', fetchedAt: NOW - 60_000, ...p,
});
const geoapify = (p: Partial<AddressHit> = {}): AddressHit => ({
  id: 'geoapify:51abc', provider: 'geoapify', label: 'Holstenstraße 1, 24103 Kiel, Germany', lat: 54.32334, lon: 10.13945, kind: 'building',
  country: 'DE', city: 'Kiel', postcode: '24103', street: 'Holstenstraße', housenumber: '1', attribution: 'Powered by Geoapify', fetchedAt: NOW, ...p,
});
const savedRows = () => db.rows('locations');

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  resetCore([]);
  useSettings.setState({ values: { ...DEFAULTS, 'general.language': 'de' }, loaded: true });
});

describe('Speichern', () => {
  it('legt einen gespeicherten Ort mit Herkunft, Treffer und Suche an', async () => {
    core();
    const s = await saveAddress(nominatim(), { note: '  Zugang über den Hof ', search: { radiusM: 1000, categories: ['pharmacy', 'police', 'unsinn' as never], text: ' Notdienst ' } });
    expect(s).toMatchObject({
      label: 'Holstenstraße 1, Kiel', address: '1, Holstenstraße, Altstadt, Kiel, 24103, Deutschland', lat: 54.3233, lon: 10.1394, note: 'Zugang über den Hof',
      caseId: null, provider: 'nominatim', search: { radiusM: 1000, categories: ['pharmacy', 'police'], text: 'Notdienst' },
    });
    expect(savedRows()).toHaveLength(1);
    const row = savedRows()[0];
    expect(row).toMatchObject({ kind: 'place', favorite: 1, name: 'Holstenstraße 1, Kiel', note: 'Zugang über den Hof' });
    expect(row.geometry_json).toMatchObject({ type: 'Point', coordinates: [10.1394, 54.3233], gotham: { origin: 'address-search', hit: { id: 'nominatim:way/100' } } });
    // ein Schritt im Protokoll
    expect(db.rows('audit_logs').filter((e) => e.table_name === 'locations' && e.action === 'insert')).toHaveLength(1);
  });

  it('nimmt den Namen des Anbieters als Bezeichnung, sonst Straße und Ort, und prüft die Eingabe', async () => {
    core();
    expect((await saveAddress(nominatim({ id: 'nominatim:node/7', name: 'Rathaus Kiel', osm: { type: 'node', id: 7 }, lat: 54.32, lon: 10.12 }))).label).toBe('Rathaus Kiel');
    await expect(saveAddress(nominatim({ lat: Number.NaN }))).rejects.toBeInstanceOf(SavedAddressError);
    await expect(saveAddress(nominatim(), { label: '   ' })).rejects.toMatchObject({ field: 'label' });
    await expect(saveAddress(nominatim(), { search: { radiusM: 5, categories: ['pharmacy'] } })).rejects.toMatchObject({ field: 'search' });
    expect(savedRows()).toHaveLength(1);
  });

  it('dieselbe Adresse noch einmal: vorhandener Eintrag wird aktualisiert, auch von einem anderen Anbieter wenige Meter daneben', async () => {
    core();
    const a = await saveAddress(nominatim(), { label: 'Büro Kiel', note: 'erste Notiz' });
    db.now += 1000;
    const b = await saveAddress(nominatim({ fetchedAt: NOW + 5000 }));
    expect(b.id).toBe(a.id);
    expect(b).toMatchObject({ label: 'Büro Kiel', note: 'erste Notiz' });
    // Geoapify, 5 m daneben, andere Schreibweise der Anzeige, gleiche Straße/Hausnummer/PLZ
    const c = await saveAddress(geoapify(), { search: { radiusM: 500, categories: ['police'] } });
    expect(c.id).toBe(a.id);
    expect(c).toMatchObject({ label: 'Büro Kiel', address: 'Holstenstraße 1, 24103 Kiel, Germany', provider: 'geoapify', search: { radiusM: 500 } });
    expect(savedRows()).toHaveLength(1);
  });

  it('verschiedene Orte bleiben getrennt: anderer Name im selben Haus, andere Hausnummer, mehr als 15 m', async () => {
    core();
    await saveAddress(nominatim({ id: 'nominatim:node/1', osm: { type: 'node', id: 1 }, name: 'Apotheke am Markt' }));
    await saveAddress(nominatim({ id: 'nominatim:node/2', osm: { type: 'node', id: 2 }, name: 'Bäckerei Schmidt' }));
    await saveAddress(geoapify({ id: 'geoapify:x2', housenumber: '3', label: 'Holstenstraße 3, 24103 Kiel, Germany' }));
    await saveAddress(nominatim({ id: 'nominatim:way/101', osm: { type: 'way', id: 101 }, lat: 54.3236 })); // rund 33 m nördlich
    expect(savedRows()).toHaveLength(4);
  });

  it('zwei schnelle Klicks legen nur einen Eintrag an', async () => {
    core();
    const [a, b] = await Promise.all([saveAddress(nominatim()), saveAddress(nominatim())]);
    expect(a.id).toBe(b.id);
    expect(savedRows()).toHaveLength(1);
  });

  it('findSaved und savedToHit: der gespeicherte Treffer kommt mit gespeicherter Stelle zurück', async () => {
    core();
    const s = await saveAddress(nominatim(), { label: 'Treffpunkt' });
    expect(findSaved(nominatim(), [s])?.id).toBe(s.id);
    expect(findSaved(geoapify(), [s])?.id).toBe(s.id);
    expect(findSaved(nominatim({ id: 'nominatim:way/9', osm: { type: 'way', id: 9 }, lat: 54.4 }), [s])).toBeUndefined();
    const hit = savedToHit(s);
    expect(hit).toMatchObject({ id: 'nominatim:way/100', provider: 'nominatim', lat: 54.3233, lon: 10.1394, attribution: '© OpenStreetMap-Mitwirkende, ODbL 1.0' });
    // die Bezeichnung des Nutzers wird nicht zum Namen des Anbieters
    expect(hit.name).toBeUndefined();
    expect(findSaved(hit, [s])?.id).toBe(s.id);
  });
});

describe('Ändern und Löschen', () => {
  it('benennt um, setzt und entfernt Notiz und Suche', async () => {
    core();
    const s = await saveAddress(nominatim(), { search: { radiusM: 1000, categories: ['pharmacy'] } });
    const r1 = await updateSavedAddress(s.id, { label: '  Objekt   A ', note: 'Hinterhof' });
    expect(r1).toMatchObject({ label: 'Objekt A', note: 'Hinterhof', search: { radiusM: 1000, categories: ['pharmacy'] } });
    const r2 = await updateSavedAddress(s.id, { note: '', search: { radiusM: 2000, categories: [] } });
    expect(r2.note).toBeUndefined();
    expect(r2.search).toBeUndefined();
    expect(savedRows()[0].geometry_json.gotham.hit.id).toBe('nominatim:way/100');
    await expect(updateSavedAddress(s.id, { label: '' })).rejects.toMatchObject({ field: 'label' });
    await expect(updateSavedAddress('gibt-es-nicht', { label: 'x' })).rejects.toBeInstanceOf(SavedAddressError);
  });

  it('löscht protokolliert; Rückgängig stellt die Adresse samt Notiz und Suche wieder her', async () => {
    core();
    const s = await saveAddress(nominatim(), { label: 'Objekt B', note: 'wichtig', search: { radiusM: 250, categories: ['police'] } });
    await removeSavedAddress(s.id);
    expect(savedRows()).toHaveLength(0);
    expect(await undo()).not.toBeNull();
    expect(savedRows()).toHaveLength(1);
    const back = await updateSavedAddress(s.id, {});
    expect(back).toMatchObject({ id: s.id, label: 'Objekt B', note: 'wichtig', search: { radiusM: 250, categories: ['police'] } });
    // ein zweites Löschen derselben Kennung ist harmlos
    await removeSavedAddress(s.id);
    await removeSavedAddress(s.id);
    expect(savedRows()).toHaveLength(0);
  });

  it('andere Orte der Tabelle werden nicht als gespeicherte Adresse geführt und nicht gelöscht', async () => {
    core({ locations: [{ id: 'm1', name: 'Eigene Markierung', kind: 'marker', lat: 54.3, lon: 10.1, favorite: 0, created_at: NOW, updated_at: NOW }] });
    await expect(removeSavedAddress('m1')).rejects.toBeInstanceOf(SavedAddressError);
    await expect(updateSavedAddress('m1', { label: 'x' })).rejects.toBeInstanceOf(SavedAddressError);
    expect(savedRows()).toHaveLength(1);
  });
});

describe('useSavedAddresses', () => {
  function renderHook<T>(hook: () => T) {
    const result = { current: undefined as T };
    const Probe = () => { result.current = hook(); return null; };
    const root = createRoot(document.createElement('div'));
    act(() => root.render(createElement(Probe)));
    return { result, unmount: () => act(() => root.unmount()) };
  }
  const settle = (ms = 120) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

  it('lädt, folgt Speichern, Löschen und Rückgängig und zeigt Ladefehler neben der letzten Liste', async () => {
    core({ locations: [{ id: 'm1', name: 'Markierung', kind: 'marker', lat: 54.3, lon: 10.1, favorite: 0, created_at: NOW, updated_at: NOW }] });
    const { result, unmount } = renderHook(() => useSavedAddresses());
    await settle();
    expect(result.current.status).toBe('ok');
    expect(result.current.items).toEqual([]);
    let s!: SavedAddress;
    await act(async () => { s = await saveAddress(nominatim(), { label: 'A' }); });
    await settle();
    expect(result.current.items.map((x) => x.label)).toEqual(['A']);
    await act(async () => { await removeSavedAddress(s.id); });
    await settle();
    expect(result.current.items).toEqual([]);
    // wie `undo` aus @/core/actions: Rückgängig im Kern, danach `data:changed` für alle Tabellen
    await act(async () => { await undo(); bus.emit('data:changed', { table: '*' }); });
    await settle();
    expect(result.current.items.map((x) => x.id)).toEqual([s.id]);
    rpc.mockImplementation(async () => { throw new Error('Kern nicht erreichbar'); });
    act(() => result.current.reload());
    await settle();
    expect(result.current).toMatchObject({ status: 'error', error: 'Kern nicht erreichbar' });
    expect(result.current.items).toHaveLength(1);
    unmount();
  });
});
