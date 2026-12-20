import { beforeEach, describe, expect, it, vi } from 'vitest';

const core = vi.hoisted(() => ({ calls: [] as { cmd: string; args: any }[], rows: {} as Record<string, any[]> }));
vi.mock('@/core/rpc', async (original) => ({
  ...(await original<typeof import('@/core/rpc')>()),
  rpc: async (cmd: string, args: any) => {
    core.calls.push({ cmd, args });
    if (cmd === 'repo.upsert') return { id: args.row.id ?? 'neu-1', created_at: 100, updated_at: 200, favorite: 0, visible: 1, ...args.row };
    if (cmd === 'repo.list') return core.rows[args.table] ?? [];
    if (cmd === 'repo.delete') return { deleted: 1 };
    throw new Error(`rpc ${cmd} im Test nicht vorgesehen`);
  },
}));

import { bus } from '@/core/bus';
import ownLayers from '@/layers/own.layers';
import { resultOf } from './draw';
import {
  deleteLocation, GEOJSON_MAX_FEATURES, importGeoJson, importItems, listViews, loadCaseItems, loadImportItems, locationIdOf, locationItem, OWN_LAYER_IDS, OWN_LAYERS, OWN_TABLES,
  parseGeoJson, saveDrawing, saveLocation, saveView, toLocation, toView,
} from './own';
import services from './service';

beforeEach(() => { core.calls.length = 0; core.rows = {}; });
const row = (p: Record<string, unknown> = {}) => ({ id: 'l1', name: 'Hafen Kiel', kind: 'place', lat: 54.32, lon: 10.14, favorite: 1, note: 'Fähranleger', created_at: 1, updated_at: 2, ...p });

describe('Orte, Markierungen, Notizen', () => {
  it('liest eine Zeile und macht daraus ein Kartenobjekt mit Favoritenkennzeichen', () => {
    const item = locationItem(toLocation(row()));
    expect(item).toMatchObject({
      id: 'location:l1', layerId: OWN_LAYERS.places, lat: 54.32, lon: 10.14, title: 'Hafen Kiel', summary: 'Fähranleger', sourceId: 'local',
      props: { locationId: 'l1', favorite: true, icon: 'star', kind: 'place' },
    });
    expect(locationIdOf(item)).toBe('l1');
    expect(locationItem(toLocation(row({ kind: 'note' }))).layerId).toBe(OWN_LAYERS.notes);
    expect(locationItem(toLocation(row({ kind: 'unbekannt' }))).layerId).toBe(OWN_LAYERS.markers);
    expect(locationItem(toLocation(row({ geometry_json: { type: 'Point', coordinates: [1, 2] } }))).geometry).toBeUndefined();
  });
  it('speichert über den Kern und meldet die Änderung', async () => {
    const seen: string[] = [];
    const off = bus.on('data:changed', (e) => seen.push(e.table));
    const saved = await saveLocation({ name: '  Treffpunkt ', kind: 'marker', lat: 52.5, lon: 13.4, note: '', favorite: true });
    off();
    expect(core.calls[0]).toEqual({ cmd: 'repo.upsert', args: { table: 'locations', row: { name: 'Treffpunkt', kind: 'marker', lat: 52.5, lon: 13.4, note: null, favorite: 1 } } });
    expect(saved).toMatchObject({ id: 'neu-1', name: 'Treffpunkt', favorite: true });
    expect(seen).toEqual(['locations']);
  });
  it('lehnt leere Namen und ungültige Koordinaten ab, ohne den Kern zu rufen', async () => {
    await expect(saveLocation({ name: ' ', kind: 'marker', lat: 1, lon: 1 })).rejects.toThrow('Namen');
    await expect(saveLocation({ name: 'x', kind: 'marker', lat: 91, lon: 1 })).rejects.toThrow('Koordinaten');
    expect(core.calls).toEqual([]);
  });
  it('speichert Zeichnungen: Punkt als Markierung, Fläche und Kreis als Region mit Geometrie', async () => {
    await saveDrawing(resultOf('point', [[10, 54]])!, { name: 'P' });
    await saveDrawing(resultOf('polygon', [[10, 54], [11, 54], [11, 55]])!, { name: 'F', color: '#f00' });
    await saveDrawing(resultOf('circle', [[10, 54], [10.1, 54]])!, { name: 'K' });
    await saveDrawing(resultOf('line', [[10, 54], [12, 54]])!, { name: 'L', kind: 'note' });
    const rows = core.calls.map((c) => c.args.row);
    expect(rows[0]).toMatchObject({ kind: 'marker', lon: 10, lat: 54, geometry_json: null });
    expect(rows[1]).toMatchObject({ kind: 'region', color: '#f00', geometry_json: { type: 'Polygon' } });
    expect(rows[2]).toMatchObject({ kind: 'region', lon: 10, lat: 54 });
    expect(rows[2].geometry_json.coordinates[0]).toHaveLength(65);
    expect(rows[3]).toMatchObject({ kind: 'note', geometry_json: { type: 'LineString' } });
    expect(rows[3].lon).toBeCloseTo(11, 2); // Bezugspunkt in der Streckenmitte
  });
  it('löscht über den Kern', async () => {
    await deleteLocation('l1');
    expect(core.calls[0]).toEqual({ cmd: 'repo.delete', args: { table: 'locations', id: 'l1', group: undefined } });
  });
});

describe('eigene Ebenen (07.8)', () => {
  it('stellt die sechs Ebenen als zeitlose eigene Daten bereit', () => {
    expect(ownLayers.map((l) => l.id)).toEqual(['own-markers', 'own-cases', 'own-places', 'own-geojson', 'own-regions', 'own-notes']);
    for (const l of ownLayers) expect(l).toMatchObject({ category: 'own', timeless: true, refreshSec: 0, sourceIds: [] });
    expect(OWN_LAYER_IDS.sort()).toEqual(ownLayers.map((l) => l.id).sort());
  });
  it('lädt Orte je Art aus der Datenbank', async () => {
    core.rows.locations = [row({ kind: 'note' }), row({ id: 'kaputt', lat: null })];
    const items = await ownLayers.find((l) => l.id === 'own-notes')!.load!();
    expect(core.calls[0].args).toMatchObject({ table: 'locations', where: [['kind', '=', 'note']] });
    expect(items.map((i) => i.id)).toEqual(['location:l1']);
  });
  it('zeigt verortete Inhalte offener Fälle', async () => {
    core.rows.cases = [{ id: 'c1', case_no: 'GTH-2026-0001', title: 'Hafen' }];
    core.rows.locations = [row({ case_id: 'c1' }), row({ id: 'l2', case_id: 'archiviert' })];
    core.rows.case_items = [
      { id: 'i1', case_id: 'c1', kind: 'event', label: 'Erdbeben', ref_id: 'usgs:1', added_at: 5, payload_json: { lat: 38, lon: 23, sourceName: 'USGS' } },
      { id: 'i2', case_id: 'c1', kind: 'event', label: 'ohne Ort', added_at: 5, payload_json: { title: 'x' } },
    ];
    const items = await loadCaseItems();
    expect(items.map((i) => i.id)).toEqual(['case-location:l1', 'case-item:i1']);
    expect(items[0]).toMatchObject({ layerId: 'own-cases', groupKey: 'c1', props: { caseNo: 'GTH-2026-0001' } });
    expect(items[0].summary).toContain('GTH-2026-0001 Hafen');
    expect(items[1]).toMatchObject({ lat: 38, lon: 23, title: 'Erdbeben', props: { refId: 'usgs:1', origin: 'USGS' } });
    expect(core.calls.find((c) => c.args.table === 'cases')!.args.where).toEqual([['archived_at', 'isnull']]);
  });
  it('lädt nach einer Änderung nur die betroffenen Ebenen neu', async () => {
    vi.useFakeTimers();
    const refreshed: (string | undefined)[] = [];
    const off = bus.on('layers:refresh', (e) => refreshed.push(e.layerId));
    const stop = services[0].start();
    bus.emit('data:changed', { table: 'map_layers' });
    bus.emit('data:changed', { table: 'map_layers' });
    bus.emit('data:changed', { table: 'news_articles' });
    vi.advanceTimersByTime(200);
    expect(refreshed).toEqual(['own-geojson']); // zwei Änderungen, ein Abruf
    bus.emit('data:changed', { table: '*' });
    vi.advanceTimersByTime(200);
    expect(refreshed.slice(1).sort()).toEqual([...OWN_LAYER_IDS].sort());
    stop();
    bus.emit('data:changed', { table: 'locations' });
    vi.advanceTimersByTime(200);
    expect(refreshed).toHaveLength(1 + OWN_LAYER_IDS.length);
    expect(OWN_TABLES.locations).toContain('own-cases');
    off();
    vi.useRealTimers();
  });
});

describe('GeoJSON-Import', () => {
  const point = (lon: unknown, lat: unknown, properties: unknown = { name: 'A' }) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [lon, lat] } });
  it('nimmt FeatureCollection, einzelnes Feature und reine Geometrie', () => {
    expect(parseGeoJson(JSON.stringify({ type: 'FeatureCollection', features: [point(10, 54), point(11, 55)] }))).toMatchObject({ features: 2, skipped: 0 });
    expect(parseGeoJson(JSON.stringify(point(10, 54))).features).toBe(1);
    expect(parseGeoJson('\uFEFF{"type":"LineString","coordinates":[[10,54],[11,55]]}').collection.features[0].geometry.type).toBe('LineString');
  });
  it('überspringt Objekte mit unbrauchbaren Koordinaten und zählt sie', () => {
    const parsed = parseGeoJson(JSON.stringify({ type: 'FeatureCollection', features: [point(10, 54), point(3_500_000, 5_900_000), point('a', 1), { type: 'Feature', geometry: null, properties: {} }, point(11, 55, [1])] }));
    expect(parsed).toMatchObject({ features: 2, skipped: 3 });
    expect(parsed.collection.features[1].properties).toEqual({}); // unbrauchbare Eigenschaften werden geleert
  });
  it('wirft mit klarem Grund bei unlesbaren, leeren und zu großen Dateien', () => {
    expect(() => parseGeoJson('<html>')).toThrow('kein gültiges JSON');
    expect(() => parseGeoJson('{"type":"Topology"}')).toThrow('kein GeoJSON');
    expect(() => parseGeoJson('{"type":"FeatureCollection","features":[]}')).toThrow('keine Objekte');
    expect(() => parseGeoJson(JSON.stringify({ type: 'FeatureCollection', features: [point(3_500_000, 5_900_000)] }))).toThrow('WGS84'); // projizierte Koordinaten
    expect(() => parseGeoJson(JSON.stringify({ type: 'FeatureCollection', features: Array.from({ length: GEOJSON_MAX_FEATURES + 1 }, () => point(1, 1)) }))).toThrow('mehr als');
  });
  it('speichert die geprüfte Datei und baut daraus Kartenobjekte', async () => {
    const saved = await importGeoJson('Hafenanlagen.geojson', JSON.stringify({ type: 'FeatureCollection', features: [
      point(10, 54, { Name: 'Kai 1', description: 'Nordseite' }), point(999, 54),
      { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[9, 53], [11, 53], [11, 55], [9, 53]]] } },
    ] }), '#3cc4d4');
    expect(saved).toMatchObject({ name: 'Hafenanlagen', featureCount: 2, skipped: 1, visible: true, color: '#3cc4d4' });
    const stored = core.calls[0].args.row;
    expect(stored).toMatchObject({ feature_count: 2, visible: 1, style_json: { color: '#3cc4d4' } });
    const items = importItems({ id: 'm1', created_at: 9, ...stored });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ id: 'geojson:m1:0', layerId: 'own-geojson', title: 'Kai 1', summary: 'Nordseite', lon: 10, lat: 54, color: '#3cc4d4', sourceName: 'Hafenanlagen' });
    expect(items[0].geometry).toBeUndefined();
    expect(items[1]).toMatchObject({ title: 'Hafenanlagen #2', lon: 10, lat: 54, geometry: { type: 'Polygon' } });
  });
  it('lädt nur sichtbare Dateien', async () => {
    await loadImportItems();
    expect(core.calls[0].args).toMatchObject({ table: 'map_layers', where: [['visible', '=', 1]] });
  });
});

describe('gespeicherte Kartenausschnitte', () => {
  const data = { center: [10.4, 51.2] as [number, number], zoom: 4.7, bearing: 12, pitch: 30, mode: 'satellite' as const, globe: true, layers: ['own-markers'] };
  it('speichert und liest einen Ausschnitt', async () => {
    const v = await saveView(' Norddeutschland ', data, { caseId: 'c1' });
    expect(core.calls[0].args).toEqual({ table: 'map_layouts', row: { name: 'Norddeutschland', case_id: 'c1', data_json: data } });
    expect(v).toMatchObject({ id: 'neu-1', name: 'Norddeutschland', caseId: 'c1', data });
    await expect(saveView(' ', data)).rejects.toThrow('Namen');
  });
  it('verwirft beschädigte Einträge und ergänzt fehlende Werte', async () => {
    expect(toView({ id: 'a', name: 'x', data_json: { center: [200, 0], zoom: 3 } })).toBeNull();
    expect(toView({ id: 'a', name: 'x', data_json: null })).toBeNull();
    expect(toView({ id: 'a', name: 'x', data_json: { center: [10, 50], zoom: 6, layers: ['a', 5] } })!.data).toEqual({ center: [10, 50], zoom: 6, bearing: 0, pitch: 0, mode: undefined, globe: undefined, buildings: undefined, layers: ['a'] });
    core.rows.map_layouts = [{ id: 'a', name: 'gut', data_json: data }, { id: 'b', name: 'kaputt', data_json: {} }];
    expect((await listViews()).map((v) => v.name)).toEqual(['gut']);
  });
});
