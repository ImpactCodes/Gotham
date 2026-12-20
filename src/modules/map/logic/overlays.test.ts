import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import type { BBox, GeoItem, LayerDef } from '@/core/types';
import { circlePolygon } from './geo';
import { DEFAULTS, getCustom, useSettings } from '@/core/settings';
import { buildData, buildSpec, clusterOptions, headingOf, HEAT_KEY, heatLayerIds, iconOf, itemsInRing, layerId, layerOf, limitItems, sourceId, specKey, type OverlayOptions } from './overlays';
import { uiPalette } from './palette';
import { buildStyle, slotBefore } from './style';

const ui = uiPalette();
const WORLD: BBox = [-180, -90, 180, 90];
const opts = (p: Partial<OverlayOptions> = {}): OverlayOptions => ({ clustering: true, heat: false, opacity: 1, maxMarkers: 10_000, bbox: WORLD, ui, ...p });
const def = (p: Partial<LayerDef> = {}): LayerDef => ({
  id: 'cams', de: 'Kameras', en: 'Cameras', category: 'infrastructure', render: 'point', icon: 'camera', color: '#40f58b', sourceIds: [], refreshSec: 0,
  coverage: { de: '', en: '' }, quality: 'community', description: { de: '', en: '' }, ...p,
});
const item = (n: number, p: Partial<GeoItem> = {}): GeoItem => ({ id: `t:${n}`, layerId: 'cams', lon: 10 + n * 0.001, lat: 50, title: `Objekt ${n}`, fetchedAt: 1, sourceId: 't', sourceName: 'Test', ...p });

describe('Clustering-Parameter', () => {
  it('gruppiert Punktebenen, außer Ebene, Schalter oder Heatmap sprechen dagegen', () => {
    expect(clusterOptions(def(), opts())).toEqual({ cluster: true, clusterRadius: 46, clusterMaxZoom: 11, clusterMinPoints: 3 });
    expect(clusterOptions(def({ cluster: false }), opts()).cluster).toBe(false);          // Flugzeuge, Schiffe
    expect(clusterOptions(def(), opts({ clustering: false })).cluster).toBe(false);       // Schalter aus
    expect(clusterOptions(def(), opts({ heat: true })).cluster).toBe(false);
    expect(clusterOptions(def({ render: 'area' }), opts()).cluster).toBe(false);
    expect(clusterOptions(def({ render: 'area', cluster: true }), opts()).cluster).toBe(true); // importierte Punkte
    expect(clusterOptions(def({ render: 'heat' }), opts()).cluster).toBe(false);
  });
});

describe('Objekte → GeoJSON', () => {
  it('übernimmt Farbe nach Status, Drehung, Favorit und Schätzung', () => {
    const d = buildData(def(), [
      item(1, { color: '#479dff', props: { favorite: true } }),
      item(2, { props: { heading: 271.5, estimated: true, icon: 'plane-wide' } }),
      item(3, { severity: 4, props: { track: 90 } }),
    ], opts());
    expect(d.points.map((f) => f.properties)).toMatchObject([
      { id: 't:1', lid: 'cams', icon: 'gi-camera', color: '#479dff', fav: true, rot: 0, sev: 0, halo: ui.overlay },
      { id: 't:2', icon: 'gi-plane-wide', color: '#40f58b', rot: 271.5, est: true },
      { id: 't:3', sev: 4, halo: ui.sev[4], rot: 90 },
    ]);
    expect(d.points[1].properties).not.toHaveProperty('fav');
    expect(d.points[2].properties!.size).toBeGreaterThan(d.points[0].properties!.size);
    expect(d).toMatchObject({ drawn: 3, truncated: false, shapes: [] });
    expect(d.points[0].id).toBe('t:1'); // Kennung auf der obersten Ebene: nötig für updateData
  });
  it('löst Token-Farben der Ebene auf', () => {
    expect(buildData(def({ color: 'var(--cat-nature)' }), [item(1)], opts()).points[0].properties!.color).toBe('#b9cf57');
    expect(buildData(def({ color: '--accent' }), [item(1)], opts()).points[0].properties!.color).toBe('#4ddb98');
  });
  it('beschriftet mit Messwert oder gekürztem Titel, aber nur bei Ebenen mit Beschriftung', () => {
    const labelled = buildData(def({ label: true }), [item(1, { value: 12.34, unit: '°C' }), item(2, { title: 'x'.repeat(60) }), item(3, { value: 1013.2, unit: 'hPa' })], opts());
    expect(labelled.points.map((f) => f.properties!.label)).toEqual(['12.3 °C', `${'x'.repeat(40)}…`, '1013 hPa']);
    expect(buildData(def(), [item(1)], opts()).points[0].properties).not.toHaveProperty('label');
  });
  it('zeichnet Flächen und Linien als Geometrie, Punktebenen zusätzlich mit Symbol', () => {
    const poly: GeoJSON.Polygon = { type: 'Polygon', coordinates: [[[9, 53], [11, 53], [11, 54], [9, 53]]] };
    const area = buildData(def({ render: 'area' }), [item(1, { geometry: poly }), item(2)], opts());
    expect(area.shapes).toHaveLength(1);
    expect(area.shapes[0]).toMatchObject({ id: 't:1', geometry: poly, properties: { id: 't:1', lid: 'cams' } });
    expect(area.points.map((f) => f.properties!.id)).toEqual(['t:2']);              // ohne Geometrie bleibt es ein Punkt
    const labelled = buildData(def({ render: 'area', label: true }), [item(1, { geometry: poly })], opts());
    expect(labelled.points[0].properties).toMatchObject({ icon: '', label: 'Objekt 1' }); // nur Name, kein Symbol
    const point = buildData(def(), [item(1, { geometry: poly })], opts());
    expect(point.shapes).toHaveLength(1);
    expect(point.points[0].properties!.icon).toBe('gi-camera');
  });
  it('nutzt den angezeigten Ort bewegter Objekte', () => {
    const d = buildData(def(), [item(1), item(2)], opts(), (id) => (id === 't:1' ? [1, 2] : undefined));
    expect(d.points.map((f) => f.geometry.coordinates)).toEqual([[1, 2], [10.002, 50]]);
  });
  it('gewichtet die Heatmap nach Messwert', () => {
    const d = buildData(def({ render: 'heat' }), [item(1, { value: 50 }), item(2, { value: 5 }), item(3)], opts());
    expect(d.points.map((f) => f.properties!.w)).toEqual([1, 0.1, 0.05]);
    expect(buildData(def(), [item(1, { value: 50 })], opts()).points[0].properties).not.toHaveProperty('w');
  });
  it('kappt bei zu vielen Objekten und bevorzugt den Ausschnitt', () => {
    const items = Array.from({ length: 10_000 }, (_, n) => item(n, { lon: n < 9000 ? -100 : 10, lat: 50, severity: n === 9999 ? 4 : 0 }));
    const all = buildData(def(), items, opts());
    expect(all).toMatchObject({ drawn: 10_000, truncated: false });
    expect(all.points).toHaveLength(10_000);
    const capped = limitItems(items, 500, [5, 45, 15, 55]);
    expect(capped.truncated).toBe(true);
    expect(capped.items).toHaveLength(500);
    expect(capped.items.every((i) => i.lon === 10)).toBe(true);
    expect(capped.items[0].id).toBe('t:9999'); // höchster Schweregrad zuerst
    const mixed = limitItems(items, 2000, [5, 45, 15, 55]).items;
    expect(mixed.filter((i) => i.lon === 10)).toHaveLength(1000); // alle im Ausschnitt, der Rest füllt auf
    expect(limitItems(items, 500, [170, 0, -170, 60]).items).toHaveLength(500); // Ausschnitt über den Datumswechsel
  });
  it('überspringt Objekte ohne gültigen Ort', () => {
    expect(buildData(def(), [item(1, { lat: NaN }), item(2)], opts()).points).toHaveLength(1);
  });
  it('liest Symbol und Kurs', () => {
    expect(iconOf(item(1), def())).toBe('camera');
    expect(iconOf(item(1, { props: { icon: 'helicopter' } }), def())).toBe('helicopter');
    expect(iconOf(item(1, { props: { icon: 'unbekannt' } }), def({ icon: undefined }))).toBe('dot');
    expect(headingOf(item(1, { props: { heading: '90' } }))).toBe(0); // nur Zahlen zählen
  });
});

describe('Ebenenaufbau', () => {
  /** Hängt die Ebenen wie die Engine in einen Stil ein und prüft ihn gegen die Spezifikation. */
  const valid = (d: LayerDef, o = opts(), raster?: Parameters<typeof buildSpec>[2]) => {
    const spec = buildSpec(d, o, raster);
    const { style } = buildStyle({ mode: 'tactical', disabled: new Set(['openfreemap']) });
    for (const s of spec.sources) style.sources[s.id] = s.spec;
    for (const l of spec.layers) style.layers.splice(style.layers.findIndex((x) => x.id === slotBefore(l.slot)) >>> 0, 0, l.spec);
    expect(validateStyleMin(style as never).map((e) => e.message)).toEqual([]);
    return spec;
  };
  const parts = (s: ReturnType<typeof buildSpec>) => s.layers.map((l) => l.spec.id.split(':').pop());

  it('Punktebene mit Gruppen, Symbolen, Favoritenstern und Kennzeichen für Schätzungen', () => {
    const s = valid(def({ label: true }));
    expect(parts(s)).toEqual(['fill', 'line', 'cluster', 'count', 'est', 'pt', 'fav']);
    expect(s.sources.find((x) => x.id === sourceId('cams', 'p'))!.spec).toMatchObject({ cluster: true, clusterRadius: 46, clusterMaxZoom: 11 });
    expect(s.hit).toEqual(['L:cams:fill', 'L:cams:line', 'L:cams:cluster', 'L:cams:pt']);
    const pt = s.layers.find((l) => l.spec.id === layerId('cams', 'pt'))!.spec as any;
    expect(pt.layout['icon-rotate']).toEqual(['get', 'rot']);
    expect(pt.layout['icon-allow-overlap']).toBe(true); // nichts verschwindet wegen Überlappung: Zähler und Karte stimmen überein
    expect(pt.paint['icon-color']).toEqual(['get', 'color']);
    const fav = s.layers.find((l) => l.spec.id === layerId('cams', 'fav'))!.spec as any;
    expect(fav.layout['icon-image']).toBe('gi-star');
    expect(fav.paint['icon-color']).toBe(ui.favorite);
  });
  it('bewegliche Ebene ohne Gruppen', () => {
    const s = valid(def({ cluster: false }));
    expect(parts(s)).toEqual(['fill', 'line', 'est', 'pt', 'fav']);
    expect(s.sources.find((x) => x.id === sourceId('cams', 'p'))!.spec).not.toHaveProperty('cluster');
  });
  it('Heatmap als Ebenenart und als Schalter einer Punktebene', () => {
    expect(parts(valid(def({ render: 'heat' })))).toEqual(['fill', 'line', 'heat', 'hit']);
    const toggled = valid(def(), opts({ heat: true }));
    expect(parts(toggled)).toEqual(['fill', 'line', 'heat', 'hit']);
    expect(toggled.hit).toContain('L:cams:hit');
  });
  it('Flächenebene', () => {
    expect(parts(valid(def({ render: 'area' })))).toEqual(['fill', 'line', 'est', 'pt', 'fav']);
  });
  it('Rasterebene mit den Angaben der Quelle', () => {
    const raster = { tiles: ['https://tilecache.rainviewer.com/v2/radar/1/256/{z}/{x}/{y}/2/1_1.png'], tileSize: 256, maxzoom: 7, attribution: 'RainViewer', opacity: 0.7 };
    const s = valid(def({ render: 'raster' }), opts({ opacity: 0.5 }), raster);
    expect(s.sources[0].spec).toMatchObject({ type: 'raster', tiles: raster.tiles, maxzoom: 7 });
    expect((s.layers[0].spec as any).paint['raster-opacity']).toBeCloseTo(0.35, 6);
    expect(s.layers[0].slot).toBe('slot-raster');
    expect(buildSpec(def({ render: 'raster' }), opts()).layers).toEqual([]); // ohne Kacheln nichts zeichnen
  });
  it('legt nur an, was die Daten brauchen', () => {
    const none = { shapes: false, est: false, fav: false };
    const s = buildSpec(def(), opts(), undefined, none);
    expect(parts(s)).toEqual(['cluster', 'count', 'pt']);
    expect(s.sources.map((x) => x.id)).toEqual(['L:cams:p']);
    expect(s.hit).toEqual(['L:cams:cluster', 'L:cams:pt']);
    expect(parts(buildSpec(def({ cluster: false }), opts(), undefined, { ...none, est: true }))).toEqual(['est', 'pt']);
    expect(specKey(def(), opts(), undefined, none)).not.toBe(specKey(def(), opts(), undefined, { ...none, fav: true }));
  });
  it('eigene Darstellung bleibt dem Modul überlassen', () => {
    expect(buildSpec(def({ render: 'custom' }), opts())).toEqual({ sources: [], layers: [], hit: [] });
  });
  it('erkennt, wann Ebenen neu angelegt werden müssen', () => {
    const k = specKey(def(), opts());
    expect(specKey(def(), opts({ bbox: [0, 0, 1, 1], maxMarkers: 5 }))).toBe(k); // nur Daten ändern sich
    expect(specKey(def(), opts({ clustering: false }))).not.toBe(k);
    expect(specKey(def(), opts({ heat: true }))).not.toBe(k);
    expect(specKey(def(), opts({ opacity: 0.5 }))).not.toBe(k);
  });
  it('ordnet MapLibre-Kennungen der Datenebene zu', () => {
    expect(layerOf('L:webcams-finland:pt')).toBe('webcams-finland');
    expect(layerOf(sourceId('a:b', 'p'))).toBe('a:b');
    expect(layerOf('omt-water')).toBeNull();
  });
});

describe('Radiusauswahl', () => {
  it('findet Objekte im Kreis', () => {
    const ring = circlePolygon([10, 50], 5000).coordinates[0] as [number, number][];
    const hits = itemsInRing([item(1, { lon: 10.01, lat: 50.01 }), item(2, { lon: 11, lat: 50 }), item(3, { lon: 10, lat: 50.04 })], ring);
    expect(hits.map((i) => i.id)).toEqual(['t:1', 't:3']);
  });
});

describe('Heatmap-Einstellung „map.heatLayers“', () => {
  const NONE: string[] = [];
  /** liest wie die Engine: freier Schlüssel mit leerer Liste als Rückfall */
  const read = () => heatLayerIds(getCustom<unknown>(HEAT_KEY, NONE));
  const withValues = (values: Record<string, unknown>, fn: () => void) => {
    const before = useSettings.getState().values;
    useSettings.setState({ values: values as never });
    try { fn(); } finally { useSettings.setState({ values: before }); }
  };
  const without = () => { const v: Record<string, unknown> = { ...DEFAULTS }; delete v[HEAT_KEY]; return v; };

  it('liest dasselbe, ob der Schlüssel einen Standardwert hat oder nicht', () => {
    expect(HEAT_KEY).toBe('map.heatLayers');
    let a: string[] = ['x'], b: string[] = ['y'];
    withValues(without(), () => { a = read(); });
    withValues({ ...without(), [HEAT_KEY]: [] }, () => { b = read(); });
    expect(a).toEqual([]);
    expect(b).toEqual([]);
    for (const stored of [['dev-heat'], ['a', 'b']]) {
      withValues({ ...without(), [HEAT_KEY]: stored }, () => expect(read()).toEqual(stored));
      withValues({ ...DEFAULTS, [HEAT_KEY]: stored }, () => expect(read()).toEqual(stored));
    }
  });
  it('gibt eine saubere Liste unverändert zurück (gleiche Referenz, kein endloses Neuzeichnen)', () => {
    const clean = ['a', 'b'];
    expect(heatLayerIds(clean)).toBe(clean);
    expect(heatLayerIds(NONE)).toBe(NONE);
  });
  it('macht aus fehlenden oder beschädigten Werten eine Liste von Kennungen', () => {
    for (const bad of [undefined, null, 'dev-heat', 7, true, { a: 1 }]) expect(heatLayerIds(bad)).toEqual([]);
    expect(heatLayerIds(['a', 3, null, '', 'b', 'a', { id: 'c' }])).toEqual(['a', 'b']);
  });
});
