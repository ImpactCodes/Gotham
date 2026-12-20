import { readFileSync } from 'node:fs';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import type { StyleSpecification } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import { BASEMAP_PROVIDERS } from '@/sources/basemaps.source';
import {
  adoptRemoteStyle, basemapAvailability, BUILDINGS_LAYER, buildStyle, LAND_COVER_LAYER, MAP_MODES, MODE_PROVIDERS, NE_GEOMETRY_LAYERS, NE_LABEL_LAYERS, providerFor,
  slotBefore, SLOTS, type StyleOptions,
} from './style';

const sample = (f: string) => JSON.parse(readFileSync(`docs/research/samples/${f}`, 'utf8'));
const errors = (style: StyleSpecification) => validateStyleMin(style as never).map((e) => e.message);
const ids = (style: StyleSpecification) => style.layers.map((l) => l.id);
const remoteUrls = (style: StyleSpecification) => JSON.stringify(style).match(/https?:\/\/[^"'\\]+/g) ?? [];

/** Jede Kombination aus Modus, Globus und Gebäuden */
const combos: StyleOptions[] = MAP_MODES.flatMap((mode) => [false, true].flatMap((globe) => [false, true].map((buildings) => ({ mode, globe, buildings }))));

describe('Stilaufbau je Modus', () => {
  it.each(combos)('$mode (Globus $globe, Gebäude $buildings) ist ein gültiger Stil', (o) => {
    const b = buildStyle(o);
    expect(errors(b.style)).toEqual([]);
    expect(b.style.projection).toEqual({ type: o.globe ? 'globe' : 'mercator' });
    expect(ids(b.style).includes(BUILDINGS_LAYER)).toBe(!!o.buildings);
    expect(new Set(ids(b.style)).size).toBe(b.style.layers.length); // keine doppelten Kennungen
  });

  it('enthält in jedem Modus die lokale Grundkarte und die Ankerebenen in fester Reihenfolge', () => {
    for (const mode of MAP_MODES) {
      const list = ids(buildStyle({ mode }).style);
      expect(list[0]).toBe('bg');
      for (const id of [...NE_GEOMETRY_LAYERS, ...NE_LABEL_LAYERS, LAND_COVER_LAYER, 'graticule']) expect(list, `${mode}: ${id}`).toContain(id);
      expect(list.slice(-SLOTS.length)).toEqual([...SLOTS]);
      expect(list.indexOf('ne-land')).toBeLessThan(list.indexOf('ne-country-label'));
    }
    expect(slotBefore('slot-point')).toBe('slot-draw');
    expect(slotBefore('slot-top')).toBeUndefined();
  });

  it('zeichnet Tactical Dark ohne jede Netzadresse, wenn die Verfeinerung abgeschaltet ist', () => {
    const b = buildStyle({ mode: 'tactical', disabled: new Set(['openfreemap']) });
    expect(remoteUrls(b.style)).toEqual([]);
    expect(b.style.glyphs).toBeUndefined();   // Schrift kommt aus font-faces
    expect(b.style.sprite).toBeUndefined();
    expect(b.providers).toEqual([]);
    expect(Object.values(b.style.sources).every((s) => s.type === 'geojson')).toBe(true);
    expect((b.style as any)['font-faces'].Inter.length).toBeGreaterThan(0);
    expect(basemapAvailability(b, {})).toEqual({ status: 'ok', providerId: null });
  });

  it('braucht für Tactical Dark auch mit Verfeinerung nur OpenFreeMap und hängt nicht davon ab', () => {
    const b = buildStyle({ mode: 'tactical' });
    expect(b.primary).toBeNull();
    expect(b.providers).toEqual([{ id: 'openfreemap', sourceIds: ['ofm'] }]);
    expect(remoteUrls(b.style)).toEqual(['https://tiles.openfreemap.org/planet']);
    expect(b.refines).toBe('openfreemap');
    expect(basemapAvailability(b, { openfreemap: { status: 'error', error: 'HTTP 403' } })).toEqual({ status: 'ok', providerId: null });
  });

  it('ordnet jedem Modus die geprüften Anbieter zu', () => {
    const used = (mode: StyleOptions['mode'], providers?: StyleOptions['providers']) => buildStyle({ mode, providers }).providers.map((p) => p.id);
    expect(used('streets')).toEqual(['openfreemap']);
    expect(used('standard')).toEqual(['openfreemap']);
    expect(used('satellite')).toEqual(['eox-s2cloudless', 'openfreemap']);
    expect(used('terrain')).toEqual(['openfreemap', 'aws-terrarium']);
    expect(used('terrain', { terrain: 'mapterhorn' })).toEqual(['openfreemap', 'mapterhorn']);
    expect(used('topographic')).toEqual(['topplus-open']);
    expect(used('topographic', { topographic: 'opentopomap' })).toEqual(['opentopomap']);
    expect(used('topographic', { topographic: 'gibt-es-nicht' })).toEqual(['topplus-open']); // Unbekanntes fällt auf den Standard zurück
    for (const list of Object.values(MODE_PROVIDERS)) for (const id of list) expect(BASEMAP_PROVIDERS).toHaveProperty(id);
    expect(providerFor('tactical')).toBeNull();
  });

  it('nennt die Pflichtangaben der beteiligten Anbieter', () => {
    const b = buildStyle({ mode: 'satellite' });
    expect(b.attribution).toEqual(['Natural Earth (gemeinfrei)', 'Ortsdaten: GeoNames (CC BY 4.0), bearbeitet', BASEMAP_PROVIDERS['eox-s2cloudless'].attribution, BASEMAP_PROVIDERS.openfreemap.attribution]);
    expect(buildStyle({ mode: 'topographic' }).attribution.at(-1)).toMatch(/GeoBasis-DE \/ BKG \(\d{4}\) dl-de\/by-2-0/);
  });

  it('richtet Gelände mit Schummerung und eigener Höhenquelle ein', () => {
    const { style } = buildStyle({ mode: 'terrain' });
    expect(style.terrain).toEqual({ source: 'dem', exaggeration: 1.3 });
    expect(style.sources.dem).toMatchObject({ type: 'raster-dem', encoding: 'terrarium', tileSize: 256, maxzoom: 15 });
    expect(style.sources['dem-hs']).toEqual(style.sources.dem);
    expect(ids(style)).toContain('bm-hillshade');
    expect(buildStyle({ mode: 'tactical' }).style.terrain).toBeUndefined();
  });

  it('schaltet Beschriftung, Gradnetz und Sprache', () => {
    const vis = (o: Partial<StyleOptions>, id: string) => (buildStyle({ mode: 'tactical', ...o }).style.layers.find((l) => l.id === id) as any).layout.visibility;
    expect(vis({}, 'ne-country-label')).toBe('visible');
    expect(vis({ labels: false }, 'ne-country-label')).toBe('none');
    expect(vis({ labels: false }, 'ne-city-label')).toBe('none');
    expect(vis({ graticule: false }, 'graticule')).toBe('none');
    expect(buildStyle({ mode: 'streets', labels: false }).style.layers.some((l) => l.id.startsWith('omt-place'))).toBe(false);
    const field = (lang: 'de' | 'en') => (buildStyle({ mode: 'tactical', lang }).style.layers.find((l) => l.id === 'ne-country-label') as any).layout['text-field'];
    expect(field('de')).toEqual(['get', 'de']);
    expect(field('en')).toEqual(['get', 'en']);
    expect(JSON.stringify(buildStyle({ mode: 'streets', lang: 'en' }).style)).toContain('name:en');
  });

  it('verwendet nur Ebenen und Felder, die OpenFreeMap laut TileJSON liefert', () => {
    const tilejson = sample('openfreemap_planet_tilejson.json');
    const fields = new Map<string, Set<string>>(tilejson.vector_layers.map((l: any) => [l.id, new Set(Object.keys(l.fields))]));
    const getters = (v: unknown, out: string[] = []): string[] => {
      if (Array.isArray(v)) { if (v[0] === 'get' && typeof v[1] === 'string') out.push(v[1]); v.forEach((x) => getters(x, out)); } else if (v && typeof v === 'object') Object.values(v).forEach((x) => getters(x, out));
      return out;
    };
    let checked = 0;
    for (const o of combos) {
      for (const l of buildStyle(o).style.layers as any[]) {
        if (l.source !== 'ofm') continue;
        expect(fields.has(l['source-layer']), `${l.id}: Ebene ${l['source-layer']}`).toBe(true);
        for (const f of getters([l.filter, l.layout, l.paint])) expect(fields.get(l['source-layer'])!.has(f), `${l.id}: Feld ${f}`).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe('abgeschaltete und fehlende Anbieter', () => {
  it('lässt einen abgeschalteten Anbieter weg und nennt ihn', () => {
    const b = buildStyle({ mode: 'satellite', disabled: new Set(['eox-s2cloudless']) });
    expect(b.primary).toBeNull();
    expect(b.disabled).toEqual(['eox-s2cloudless']);
    expect(b.style.sources['bm-raster']).toBeUndefined();
    expect(errors(b.style)).toEqual([]);
    const a = basemapAvailability(b, {});
    expect(a.status).toBe('fallback');
    expect(a.reason!.de).toContain('deaktiviert');
    expect(a.providerId).toBe('eox-s2cloudless');
  });
  it('meldet Laden, Erfolg und Ausfall mit Grund', () => {
    const b = buildStyle({ mode: 'topographic' });
    expect(basemapAvailability(b, {}).status).toBe('loading');
    expect(basemapAvailability(b, { 'topplus-open': { status: 'loading' } }).status).toBe('loading');
    expect(basemapAvailability(b, { 'topplus-open': { status: 'ok' } })).toEqual({ status: 'ok', providerId: 'topplus-open' });
    const failed = basemapAvailability(b, { 'topplus-open': { status: 'error', error: 'HTTP 403' } });
    expect(failed.status).toBe('fallback');
    expect(failed.reason!.de).toBe('TopPlusOpen (BKG) ist nicht erreichbar (HTTP 403). Angezeigt wird die lokale Grundkarte.');
    expect(basemapAvailability(b, { 'topplus-open': { status: 'error' } }, false).reason!.en).toContain('No network connection');
  });
  it('lässt nicht erreichbare Vektorkacheln weg, außer der Modus hängt von ihnen ab', () => {
    const unreachable = new Set(['openfreemap']);
    const tactical = buildStyle({ mode: 'tactical', buildings: true, unreachable });
    expect(tactical.providers).toEqual([]);
    expect(tactical.skipped).toEqual(['openfreemap']);
    expect(tactical.disabled).toEqual([]);
    expect(remoteUrls(tactical.style)).toEqual([]);
    expect(ids(tactical.style)).not.toContain(BUILDINGS_LAYER);
    expect(buildStyle({ mode: 'satellite', unreachable }).providers.map((p) => p.id)).toEqual(['eox-s2cloudless']);
    const streets = buildStyle({ mode: 'streets', unreachable });
    expect(streets.providers.map((p) => p.id)).toEqual(['openfreemap']); // erneuter Versuch, weil der Nutzer den Modus gewählt hat
    expect(streets.skipped).toEqual([]);
    expect(errors(tactical.style)).toEqual([]);
  });
  it('zeigt 3D-Gebäude nur mit OpenFreeMap', () => {
    expect(ids(buildStyle({ mode: 'topographic', buildings: true }).style)).toContain(BUILDINGS_LAYER);
    const off = buildStyle({ mode: 'topographic', buildings: true, disabled: new Set(['openfreemap']) });
    expect(ids(off.style)).not.toContain(BUILDINGS_LAYER);
    expect(off.disabled).toEqual(['openfreemap']);
  });
});

describe('Stil eines Anbieters übernehmen (basemap.de)', () => {
  const url = 'https://sgx.geodatenzentrum.de/gdz_basemapde_vektor/styles/bm_web_col.json';
  const remote: StyleSpecification = {
    version: 8, glyphs: '../fonts/v2/{fontstack}/{range}.pbf', sprite: '../sprites/v2/bm_web_col_sprite',
    sources: { smarttiles_de: { type: 'vector', url: '../tiles/v2/bm_web_de_3857/bm_web_de_3857.json' }, abs: { type: 'vector', tiles: ['https://example.org/{z}/{x}/{y}.pbf'] } },
    layers: [
      { id: 'Hintergrund', type: 'background', paint: { 'background-color': '#fff' } },
      { id: 'Wasser', type: 'fill', source: 'smarttiles_de', 'source-layer': 'Gewaesserflaeche', paint: { 'fill-color': '#9cf' } },
      { id: 'Name', type: 'symbol', source: 'abs', 'source-layer': 'Name', layout: { 'text-field': ['get', 'name'], 'text-font': ['Liberation Sans Regular'] } },
    ],
  };
  it('setzt Präfixe, löst relative Adressen auf und lässt die Hintergrundfläche weg', () => {
    const a = adoptRemoteStyle(remote, url);
    expect(Object.keys(a.sources)).toEqual(['bm:smarttiles_de', 'bm:abs']);
    expect((a.sources['bm:smarttiles_de'] as any).url).toBe('https://sgx.geodatenzentrum.de/gdz_basemapde_vektor/tiles/v2/bm_web_de_3857/bm_web_de_3857.json');
    expect((a.sources['bm:abs'] as any).tiles).toEqual(['https://example.org/{z}/{x}/{y}.pbf']);
    expect(a.layers.map((l) => l.id)).toEqual(['bm:Wasser', 'bm:Name']);
    expect((a.layers[0] as any).source).toBe('bm:smarttiles_de');
    expect(a.glyphs).toBe('https://sgx.geodatenzentrum.de/gdz_basemapde_vektor/fonts/v2/{fontstack}/{range}.pbf');
    expect(a.sprite).toBe('https://sgx.geodatenzentrum.de/gdz_basemapde_vektor/sprites/v2/bm_web_col_sprite');
    expect(() => adoptRemoteStyle({} as never, url)).toThrow();
  });
  it('baut die Standardkarte mit basemap.de über der lokalen Grundkarte', () => {
    const o: StyleOptions = { mode: 'standard', providers: { standard: 'basemapde' } };
    const waiting = buildStyle(o);
    expect(waiting.primary).toBe('basemapde');
    expect(waiting.providers).toEqual([{ id: 'basemapde', sourceIds: [] }]); // Stil noch nicht geladen: nur die lokale Karte
    expect(errors(waiting.style)).toEqual([]);
    const b = buildStyle({ ...o, remote: { providerId: 'basemapde', url, style: remote } });
    expect(errors(b.style)).toEqual([]);
    expect(b.providers).toEqual([{ id: 'basemapde', sourceIds: ['bm:smarttiles_de', 'bm:abs'] }]);
    const list = ids(b.style);
    expect(list.indexOf('ne-land')).toBeLessThan(list.indexOf('bm:Wasser'));
    expect(list.indexOf('bm:Name')).toBeLessThan(list.indexOf('slot-raster'));
    expect(b.style.glyphs).toContain('/fonts/v2/');
    expect(b.attribution.at(-1)).toContain('basemap.de / BKG');
  });
});
