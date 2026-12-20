/**
 * Baut den MapLibre-Stil je Kartenmodus. Reine Funktionen: keine Karte, kein Netz.
 *
 * Aufbau jedes Stils, von unten nach oben:
 *   1. lokale Grundkarte (Natural Earth, immer vorhanden, braucht kein Netz)
 *   2. Kacheln des gewählten Anbieters (können fehlen oder ausfallen, die lokale Karte bleibt darunter sichtbar)
 *   3. lokale Beschriftung
 *   4. Ankerebenen (`SLOTS`), vor denen die Engine Datenebenen, Auswahl und Zeichnungen einhängt
 */
import type { LayerSpecification, SourceSpecification, StyleSpecification } from 'maplibre-gl';
import type { MapMode } from '@/core/settings';
import { BASEMAP_PROVIDERS, basemapProvider, type BasemapProvider } from '@/sources/basemaps.source';
import { FONT_FACES, FONT_TEXT, type FontFaces } from './fonts';
import { CITY_ZOOM, COUNTRY_ZOOM, EMPTY } from './localdata';
import { STANDARD_LIGHT, STREETS_DARK, tacticalPalette, type BasePalette } from './palette';

export const MAP_MODES: MapMode[] = ['tactical', 'streets', 'standard', 'satellite', 'terrain', 'topographic'];

/** Wählbare Anbieter je Modus, der erste ist der Standard. Leere Liste: der Modus braucht keinen Anbieter. */
export const MODE_PROVIDERS: Record<MapMode, string[]> = {
  tactical: [],
  streets: ['openfreemap'],
  standard: ['openfreemap', 'basemapde'],
  satellite: ['eox-s2cloudless'],
  terrain: ['aws-terrarium', 'mapterhorn'],
  topographic: ['topplus-open', 'opentopomap'],
};
/** Vektorkacheln, die mehrere Modi zusätzlich nutzen: Verfeinerung, Beschriftung, 3D-Gebäude */
export const DETAIL_PROVIDER = 'openfreemap';

/** Ankerebenen in Zeichenreihenfolge. Datenebenen werden mit `map.addLayer(layer, NEXT_SLOT[slot])` eingehängt. */
export const SLOTS = ['slot-raster', 'slot-area', 'slot-heat', 'slot-point', 'slot-draw', 'slot-top'] as const;
export type Slot = (typeof SLOTS)[number];
/** Kennung der Ankerebene, vor der eine Ebene des Slots liegen muss (undefined = ganz oben) */
export const slotBefore = (slot: Slot): string | undefined => SLOTS[SLOTS.indexOf(slot) + 1];

/** Ab dieser Zoomstufe ersetzen Vektorkacheln die lokalen Umrisse, sobald der Anbieter antwortet */
export const REFINE_ZOOM = 5;
export const NE_GEOMETRY_LAYERS = ['ne-land', 'ne-coast', 'ne-border'] as const;
export const NE_LABEL_LAYERS = ['ne-country-label', 'ne-city-label'] as const;
export const LAND_COVER_LAYER = 'bg-land';
export const GRATICULE_LAYER = 'graticule';
export const BUILDINGS_LAYER = 'bm-buildings-3d';
export const BUILDINGS_MIN_ZOOM = 14;
const OFM = 'ofm';

export interface LocalSources {
  land: GeoJSON.GeoJSON; borders: GeoJSON.GeoJSON; coast: GeoJSON.GeoJSON;
  countries: GeoJSON.GeoJSON; cities: GeoJSON.GeoJSON; graticule: GeoJSON.GeoJSON;
}
export const NO_LOCAL: LocalSources = { land: EMPTY, borders: EMPTY, coast: EMPTY, countries: EMPTY, cities: EMPTY, graticule: EMPTY };

export interface StyleOptions {
  mode: MapMode;
  globe?: boolean;
  buildings?: boolean;
  labels?: boolean;
  graticule?: boolean;
  lang?: 'de' | 'en';
  /** Wahl des Nutzers je Modus (`map.providers`); Unbekanntes fällt auf den Standard zurück */
  providers?: Partial<Record<MapMode, string>>;
  /** Anbieter, die im Quellenmanager abgeschaltet sind */
  disabled?: ReadonlySet<string>;
  /** Anbieter, die gerade nicht antworten: Sie bleiben nur im Stil, wenn der Modus von ihnen abhängt (Verfeinerung und Gebäude entfallen) */
  unreachable?: ReadonlySet<string>;
  local?: LocalSources;
  fonts?: FontFaces;
  /** Taktische Palette; Standard: aus den Design-Tokens */
  palette?: BasePalette;
  /** Bereits geladener Stil eines Anbieters der Art `style` (basemap.de) */
  remote?: { providerId: string; url: string; style: StyleSpecification } | null;
}

export interface BuiltStyle {
  style: StyleSpecification;
  mode: MapMode;
  /** Anbieter, von dem der Modus abhängt; null = keiner (taktische Karte) oder abgeschaltet */
  primary: string | null;
  /** alle Online-Anbieter im Stil, mit Quellenkennungen in MapLibre */
  providers: { id: string; sourceIds: string[] }[];
  /** Anbieter, der abgeschaltet ist und deshalb fehlt */
  disabled: string[];
  /** Anbieter, die als nicht erreichbar gemeldet sind und deshalb fehlen */
  skipped: string[];
  /** Antwortet dieser Anbieter, werden die lokalen Umrisse ab `REFINE_ZOOM` ausgeblendet */
  refines: string | null;
  /** Antwortet dieser Anbieter, entfällt die lokale Beschriftung (seine Karte bringt eigene mit) */
  labelsFrom: string | null;
  /** Pflichtangaben: lokale Daten zuerst, dann die Anbieter */
  attribution: string[];
  palette: BasePalette;
}

export const LOCAL_ATTRIBUTION = ['Natural Earth (gemeinfrei)', 'Ortsdaten: GeoNames (CC BY 4.0), bearbeitet'];

/** Gewählter Anbieter eines Modus */
export function providerFor(mode: MapMode, chosen?: Partial<Record<MapMode, string>>): BasemapProvider | null {
  const allowed = MODE_PROVIDERS[mode];
  const id = chosen?.[mode] && allowed.includes(chosen[mode]!) ? chosen[mode]! : allowed[0];
  return id ? basemapProvider(id) ?? null : null;
}

const name = (lang: 'de' | 'en') => ['coalesce', ['get', `name:${lang}`], ['get', 'name:latin'], ['get', 'name']] as any;
const zoomWidth = (...stops: number[]) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops] as any;

interface LabelStyle { color: string; minor: string; halo: string }
const text = (l: LabelStyle, size: any, extra: Record<string, unknown> = {}, minor = false) => ({
  layout: { 'text-font': [FONT_TEXT], 'text-size': size, 'text-max-width': 8, 'text-padding': 3, ...extra },
  paint: { 'text-color': minor ? l.minor : l.color, 'text-halo-color': l.halo, 'text-halo-width': 1.2 },
});

/** Lokale Grundkarte: Wasser, Land, Küsten, Grenzen, Gradnetz */
function localBase(p: BasePalette, o: { graticule: boolean }): LayerSpecification[] {
  return [
    { id: 'bg', type: 'background', paint: { 'background-color': p.water } },
    { id: 'ne-land', type: 'fill', source: 'ne-land', paint: { 'fill-color': p.land, 'fill-antialias': false } },
    // deckt die lokalen Umrisse ab, sobald Vektorkacheln Wasser und Land genauer liefern (Engine schaltet die Sichtbarkeit)
    { id: LAND_COVER_LAYER, type: 'background', minzoom: REFINE_ZOOM, layout: { visibility: 'none' }, paint: { 'background-color': p.land } },
    { id: GRATICULE_LAYER, type: 'line', source: 'graticule', layout: { visibility: o.graticule ? 'visible' : 'none' },
      paint: { 'line-color': p.graticule, 'line-width': ['case', ['get', 'major'], 0.9, 0.5] as any, 'line-opacity': 0.9 } },
    { id: 'ne-coast', type: 'line', source: 'ne-coast', paint: { 'line-color': p.border, 'line-width': zoomWidth(1, 0.5, 6, 1), 'line-opacity': 0.9 } },
    { id: 'ne-border', type: 'line', source: 'ne-borders', paint: { 'line-color': p.border, 'line-width': zoomWidth(1, 0.4, 6, 1.1) } },
  ];
}

function localLabels(l: LabelStyle, o: { labels: boolean; lang: 'de' | 'en' }): LayerSpecification[] {
  const visibility = o.labels ? 'visible' : 'none';
  const country = text(l, ['interpolate', ['linear'], ['zoom'], 1, 10, 5, 13.5] as any, { 'text-transform': 'uppercase', 'text-letter-spacing': 0.08, 'symbol-sort-key': ['get', 'sk'], visibility });
  const city = text(l, ['interpolate', ['linear'], ['zoom'], 3, ['match', ['get', 'r'], 0, 12, 10.5], 9, ['match', ['get', 'r'], [0, 1], 15, [2, 3], 13.5, 11.5]] as any,
    { 'symbol-sort-key': ['get', 'sk'], 'text-anchor': 'top', 'text-offset': [0, 0.25], visibility }, true);
  return [
    {
      id: 'ne-city-label', type: 'symbol', source: 'ne-cities', minzoom: CITY_ZOOM[0],
      filter: ['<=', ['get', 'r'], ['step', ['zoom'], 0, CITY_ZOOM[1], 1, CITY_ZOOM[2], 2, CITY_ZOOM[3], 3, CITY_ZOOM[4], 4, CITY_ZOOM[5], 5, CITY_ZOOM[6], 6]] as any,
      layout: { ...city.layout, 'text-field': ['get', o.lang] as any }, paint: { ...city.paint, 'text-color': ['case', ['get', 'cap'], l.color, l.minor] as any },
    },
    {
      id: 'ne-country-label', type: 'symbol', source: 'ne-countries', maxzoom: 7.5,
      filter: ['<=', ['get', 'r'], ['step', ['zoom'], 0, COUNTRY_ZOOM[1], 1, COUNTRY_ZOOM[2], 2, COUNTRY_ZOOM[3], 3, COUNTRY_ZOOM[4], 4]] as any,
      layout: { ...country.layout, 'text-field': ['get', o.lang] as any }, paint: country.paint,
    },
  ];
}

type OmtDetail = 'lines' | 'full' | 'labels';
/** Ebenen auf dem OpenMapTiles-Schema (Quelle `ofm`). `lines`: taktische Verfeinerung · `full`: Straßenkarte · `labels`: nur Grenzen und Namen */
export function omtLayers(p: BasePalette, o: { detail: OmtDetail; labels: boolean; lang: 'de' | 'en'; label?: LabelStyle }): LayerSpecification[] {
  const l = o.label ?? { color: p.label, minor: p.labelMinor, halo: p.halo };
  const full = o.detail === 'full';
  const geo = o.detail !== 'labels';
  const src = (layer: string) => ({ source: OFM, 'source-layer': layer });
  const cls = (...c: string[]) => ['match', ['get', 'class'], c, true, false] as any;
  const road = (id: string, classes: string[], minzoom: number, color: string, width: any): LayerSpecification => ({
    id, type: 'line', ...src('transportation'), minzoom, filter: ['all', ['==', ['geometry-type'], 'LineString'], cls(...classes)] as any,
    layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': width },
  });
  const land = [['!=', ['get', 'maritime'], 1], ['!=', ['get', 'disputed'], 1]] as any[];
  const layers: (LayerSpecification | false)[] = [
    full && { id: 'omt-wood', type: 'fill', ...src('landcover'), minzoom: 6, filter: ['==', ['get', 'class'], 'wood'], paint: { 'fill-color': p.wood, 'fill-opacity': 0.7 } },
    full && { id: 'omt-urban', type: 'fill', ...src('landuse'), minzoom: 7, filter: cls('residential', 'commercial', 'industrial', 'retail'), paint: { 'fill-color': p.urban } },
    full && { id: 'omt-park', type: 'fill', ...src('park'), minzoom: 7, paint: { 'fill-color': p.park, 'fill-opacity': 0.8 } },
    geo && { id: 'omt-water', type: 'fill', ...src('water'), filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'fill-color': p.water } },
    geo && { id: 'omt-waterway', type: 'line', ...src('waterway'), minzoom: 8, filter: cls('river', 'canal'), paint: { 'line-color': full ? p.water : p.waterLine, 'line-width': zoomWidth(8, 0.6, 14, 2.4) } },
    full && { id: 'omt-aeroway', type: 'line', ...src('aeroway'), minzoom: 11, filter: ['all', ['==', ['geometry-type'], 'LineString'], cls('runway', 'taxiway')] as any, paint: { 'line-color': p.road, 'line-width': zoomWidth(11, 1, 16, 12) } },
    full && { id: 'omt-building', type: 'fill', ...src('building'), minzoom: 13, paint: { 'fill-color': p.building, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0.5, 15, 1] as any } },
    full && road('omt-road-minor', ['minor', 'service'], 12, p.road, zoomWidth(12, 0.5, 16, 4, 19, 12)),
    geo && road('omt-road-mid', ['secondary', 'tertiary'], full ? 8 : 10, p.road, zoomWidth(8, 0.4, 13, 1.8, 18, 11)),
    full && road('omt-road-major-casing', ['motorway', 'trunk', 'primary'], 7, p.roadCasing, zoomWidth(7, 1.6, 13, 4.6, 18, 17)),
    geo && road('omt-road-major', ['motorway', 'trunk', 'primary'], 5, full ? p.roadMajor : p.road, zoomWidth(5, 0.5, 10, 1.4, 13, 3, 18, 14)),
    geo && { id: 'omt-rail', type: 'line', ...src('transportation'), minzoom: full ? 8 : 10, filter: ['all', ['==', ['geometry-type'], 'LineString'], cls('rail')] as any, paint: { 'line-color': p.rail, 'line-width': zoomWidth(8, 0.5, 15, 1.6), 'line-dasharray': [4, 2] } },
    { id: 'omt-boundary-4', type: 'line', ...src('boundary'), minzoom: 4, filter: ['all', ['==', ['get', 'admin_level'], 4], ...land] as any, paint: { 'line-color': p.borderSoft, 'line-width': zoomWidth(4, 0.5, 10, 1.3), 'line-dasharray': [3, 2] } },
    { id: 'omt-boundary-2', type: 'line', ...src('boundary'), minzoom: REFINE_ZOOM, filter: ['all', ['==', ['get', 'admin_level'], 2], ...land] as any, paint: { 'line-color': p.border, 'line-width': zoomWidth(5, 1, 10, 1.8) } },
  ];
  if (o.labels) {
    const place = (id: string, classes: string[], minzoom: number, size: any, extra: Record<string, unknown> = {}, minor = false, filter?: any): LayerSpecification => {
      const t = text(l, size, { 'text-field': name(o.lang), ...extra }, minor);
      return { id, type: 'symbol', ...src('place'), minzoom, filter: filter ? ['all', cls(...classes), filter] : cls(...classes), layout: t.layout as any, paint: t.paint };
    };
    const water = text(l, 11, { 'text-field': name(o.lang), 'text-letter-spacing': 0.1 }, true);
    const street = text(l, 10.5, { 'text-field': name(o.lang), 'symbol-placement': 'line', 'text-max-angle': 30 }, true);
    layers.push(
      { id: 'omt-water-name', type: 'symbol', ...src('water_name'), minzoom: 2, filter: ['==', ['geometry-type'], 'Point'], layout: water.layout as any, paint: water.paint },
      full && { id: 'omt-road-name', type: 'symbol', ...src('transportation_name'), minzoom: 13, filter: ['==', ['geometry-type'], 'LineString'], layout: street.layout as any, paint: street.paint },
      place('omt-place-small', ['village', 'suburb', 'quarter', 'neighbourhood', 'hamlet'], 11, 11, {}, true),
      place('omt-place-town', ['town'], 8, ['interpolate', ['linear'], ['zoom'], 8, 11, 14, 14] as any),
      place('omt-place-city', ['city'], 3, ['interpolate', ['linear'], ['zoom'], 4, 11.5, 10, 15.5] as any, { 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99] }, false,
        ['<=', ['coalesce', ['get', 'rank'], 99], ['step', ['zoom'], 2, 4, 4, 5, 6, 6, 9, 7, 99]]),
      { ...place('omt-place-state', ['state', 'province'], 4, 10.5, { 'text-transform': 'uppercase', 'text-letter-spacing': 0.1 }, true), maxzoom: 8 },
      { ...place('omt-place-country', ['country'], 1, ['interpolate', ['linear'], ['zoom'], 1, 10, 5, 13.5] as any, { 'text-transform': 'uppercase', 'text-letter-spacing': 0.08, 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99] }), maxzoom: 7.5 },
    );
  }
  return layers.filter((x): x is LayerSpecification => !!x);
}

/** Stil eines Anbieters einfügen: Kennungen bekommen ein Präfix, relative Adressen werden absolut, Hintergrundflächen entfallen. */
export function adoptRemoteStyle(remote: StyleSpecification, url: string, prefix = 'bm:'): Pick<StyleSpecification, 'sources' | 'layers' | 'glyphs' | 'sprite'> {
  if (!remote || typeof remote !== 'object' || !Array.isArray(remote.layers) || typeof remote.sources !== 'object' || !remote.sources) {
    throw new Error('Stil des Anbieters ohne Ebenen oder Quellen');
  }
  const abs = (u: string) => { try { return decodeURI(new URL(u, url).href); } catch { return u; } };
  const sources: Record<string, SourceSpecification> = {};
  for (const [id, s] of Object.entries(remote.sources)) {
    const copy: any = { ...s };
    if (typeof copy.url === 'string') copy.url = abs(copy.url);
    if (Array.isArray(copy.tiles)) copy.tiles = copy.tiles.map(abs);
    if (typeof copy.data === 'string') copy.data = abs(copy.data);
    sources[prefix + id] = copy;
  }
  const layers = remote.layers.filter((l) => l.type !== 'background').map((l) => {
    const copy: any = { ...l, id: prefix + l.id };
    if (typeof copy.source === 'string') copy.source = prefix + copy.source;
    return copy as LayerSpecification;
  });
  const sprite = typeof remote.sprite === 'string' ? abs(remote.sprite)
    : Array.isArray(remote.sprite) ? remote.sprite.map((s) => ({ ...s, url: abs(s.url) })) : undefined;
  return { sources, layers, glyphs: typeof remote.glyphs === 'string' ? abs(remote.glyphs) : undefined, sprite };
}

const rasterSource = (p: BasemapProvider): SourceSpecification => ({
  type: 'raster', tiles: p.tiles!, tileSize: p.tileSize ?? 256, ...(p.minzoom != null ? { minzoom: p.minzoom } : {}), ...(p.maxzoom != null ? { maxzoom: p.maxzoom } : {}),
  ...(p.bounds ? { bounds: p.bounds } : {}),
});
const demSource = (p: BasemapProvider): SourceSpecification => ({
  type: 'raster-dem', tiles: p.tiles!, tileSize: p.tileSize ?? 256, maxzoom: p.maxzoom ?? 12, encoding: p.encoding ?? 'terrarium',
});

/** Vollständiger Stil für Modus und Schalter. Wirft nicht: Fehlendes wird weggelassen und in `disabled` genannt. */
export function buildStyle(o: StyleOptions): BuiltStyle {
  const lang = o.lang ?? 'de';
  const labels = o.labels ?? true;
  const local = o.local ?? NO_LOCAL;
  const off = o.disabled ?? new Set<string>();
  const tactical = o.palette ?? tacticalPalette();
  const palette = o.mode === 'streets' ? { ...STREETS_DARK, bg: tactical.bg } : o.mode === 'standard' ? { ...STANDARD_LIGHT, bg: tactical.bg } : tactical;
  const label: LabelStyle = { color: palette.label, minor: palette.labelMinor, halo: palette.halo };

  const wanted = providerFor(o.mode, o.providers);
  const disabled: string[] = [];
  const usable = (p: BasemapProvider | null | undefined): p is BasemapProvider => {
    if (!p) return false;
    if (off.has(p.id)) { if (!disabled.includes(p.id)) disabled.push(p.id); return false; }
    return true;
  };
  const primary = usable(wanted) ? wanted : null;
  const detail = BASEMAP_PROVIDERS[DETAIL_PROVIDER];

  const sources: Record<string, SourceSpecification> = {
    'ne-land': { type: 'geojson', data: local.land, tolerance: 0.3 },
    'ne-borders': { type: 'geojson', data: local.borders, tolerance: 0.3 },
    'ne-coast': { type: 'geojson', data: local.coast, tolerance: 0.3 },
    'ne-countries': { type: 'geojson', data: local.countries },
    'ne-cities': { type: 'geojson', data: local.cities },
    graticule: { type: 'geojson', data: local.graticule },
  };
  const providers: BuiltStyle['providers'] = [];
  const use = (p: BasemapProvider, sourceIds: string[]) => {
    const hit = providers.find((x) => x.id === p.id);
    if (hit) hit.sourceIds.push(...sourceIds.filter((s) => !hit.sourceIds.includes(s)));
    else providers.push({ id: p.id, sourceIds });
  };
  const skipped: string[] = [];
  /** `needed`: Der Modus hängt von den Vektorkacheln ab; dann werden sie auch nach einem Ausfall erneut angefragt. */
  const addOfm = (needed = false) => {
    if (!usable(detail)) return false;
    if (!needed && o.unreachable?.has(detail.id) && !sources[OFM]) { if (!skipped.includes(detail.id)) skipped.push(detail.id); return false; }
    sources[OFM] ??= { type: 'vector', url: detail.tilejson! };
    use(detail, [OFM]);
    return true;
  };

  const middle: LayerSpecification[] = [];
  let refines: string | null = null;
  let labelsFrom: string | null = null;
  let terrain: StyleSpecification['terrain'];
  let glyphs: string | undefined;
  let sprite: StyleSpecification['sprite'];

  switch (o.mode) {
    case 'tactical':
      if (addOfm()) { middle.push(...omtLayers(palette, { detail: 'lines', labels, lang })); refines = labelsFrom = detail.id; }
      break;
    case 'streets':
      if (primary && addOfm(true)) { middle.push(...omtLayers(palette, { detail: 'full', labels, lang })); refines = labelsFrom = detail.id; }
      break;
    case 'standard':
      if (primary?.kind === 'style') {
        if (o.remote && o.remote.providerId === primary.id) {
          const adopted = adoptRemoteStyle(o.remote.style, o.remote.url);
          Object.assign(sources, adopted.sources);
          middle.push(...adopted.layers);
          glyphs = adopted.glyphs;
          sprite = adopted.sprite;
          use(primary, Object.keys(adopted.sources));
        } else use(primary, []);
      } else if (primary && addOfm(true)) { middle.push(...omtLayers(palette, { detail: 'full', labels, lang })); refines = labelsFrom = detail.id; }
      break;
    case 'satellite': {
      if (primary) {
        sources['bm-raster'] = rasterSource(primary);
        middle.push({ id: 'bm-raster', type: 'raster', source: 'bm-raster', paint: { 'raster-fade-duration': 150 } });
        use(primary, ['bm-raster']);
      }
      const onImage: LabelStyle = { color: '#ffffff', minor: '#e3e8ec', halo: 'rgba(0,0,0,0.85)' };
      if (primary && addOfm()) { middle.push(...omtLayers({ ...palette, border: '#ffffff', borderSoft: 'rgba(255,255,255,0.6)' }, { detail: 'labels', labels, lang, label: onImage })); labelsFrom = detail.id; }
      if (primary) Object.assign(label, onImage);
      break;
    }
    case 'terrain':
      if (addOfm()) { middle.push(...omtLayers(palette, { detail: 'lines', labels, lang })); refines = labelsFrom = detail.id; }
      if (primary) {
        sources.dem = demSource(primary);
        sources['dem-hs'] = demSource(primary); // eigene Quelle für die Schummerung, wie von MapLibre empfohlen
        const at = middle.findIndex((l) => l.id === 'omt-waterway');
        middle.splice(at < 0 ? 0 : at, 0, {
          id: 'bm-hillshade', type: 'hillshade', source: 'dem-hs',
          paint: { 'hillshade-shadow-color': palette.hillShadow, 'hillshade-highlight-color': palette.hillHighlight, 'hillshade-accent-color': palette.hillShadow, 'hillshade-exaggeration': 0.6 },
        });
        terrain = { source: 'dem', exaggeration: 1.3 };
        use(primary, ['dem', 'dem-hs']);
      }
      break;
    case 'topographic':
      if (primary) {
        sources['bm-raster'] = rasterSource(primary);
        middle.push({ id: 'bm-raster', type: 'raster', source: 'bm-raster', paint: { 'raster-fade-duration': 150 } });
        use(primary, ['bm-raster']);
        labelsFrom = primary.id; // die Rasterkarte ist bereits beschriftet
      }
      break;
  }

  if (o.buildings && addOfm()) {
    middle.push({
      id: BUILDINGS_LAYER, type: 'fill-extrusion', source: OFM, 'source-layer': 'building', minzoom: BUILDINGS_MIN_ZOOM,
      filter: ['!=', ['get', 'hide_3d'], true],
      paint: {
        'fill-extrusion-color': palette.building3d, 'fill-extrusion-opacity': 0.88,
        'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 6], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
      },
    });
  }

  const slots: LayerSpecification[] = SLOTS.map((id) => ({ id, type: 'background', layout: { visibility: 'none' }, paint: { 'background-opacity': 0 } }));
  const style: StyleSpecification = {
    version: 8,
    name: `gotham-${o.mode}`,
    projection: { type: o.globe ? 'globe' : 'mercator' },
    sources,
    layers: [...localBase(palette, { graticule: o.graticule ?? true }), ...middle, ...localLabels(label, { labels, lang }), ...slots],
    ...(terrain ? { terrain } : {}),
    ...(glyphs ? { glyphs } : {}),
    ...(sprite ? { sprite } : {}),
    ...({ 'font-faces': o.fonts ?? FONT_FACES } as object),
  };

  const attribution = [...LOCAL_ATTRIBUTION, ...providers.map((p) => basemapProvider(p.id)!.attribution)];
  return { style, mode: o.mode, primary: primary?.id ?? null, providers, disabled, skipped, refines, labelsFrom, attribution, palette };
}

/* ── Verfügbarkeit ────────────────────────────────────────────────────── */
export type ProviderStatus = 'loading' | 'ok' | 'error';
export interface ProviderState { status: ProviderStatus; error?: string }

export interface BasemapAvailability {
  /** ok: der Modus wird wie gewählt gezeichnet · loading: Kacheln des Anbieters stehen noch aus · fallback: nur die lokale Grundkarte */
  status: 'ok' | 'loading' | 'fallback';
  /** Anbieter, von dem der Modus abhängt */
  providerId: string | null;
  /** Grund für `fallback`, zweisprachig */
  reason?: { de: string; en: string };
}

/** Leitet aus Stil und Zustand der Anbieter ab, ob der Modus verfügbar ist. Die Karte selbst bleibt in jedem Fall bedienbar. */
export function basemapAvailability(built: Pick<BuiltStyle, 'mode' | 'primary' | 'disabled'>, states: Record<string, ProviderState | undefined>, online = true): BasemapAvailability {
  const wanted = providerFor(built.mode, undefined);
  if (!MODE_PROVIDERS[built.mode].length) return { status: 'ok', providerId: null };
  if (!built.primary) {
    const id = built.disabled[0] ?? wanted?.id ?? null;
    const label = (id && basemapProvider(id)?.name) || id || '';
    return {
      status: 'fallback', providerId: id,
      reason: { de: `${label} ist im Quellenmanager deaktiviert. Angezeigt wird die lokale Grundkarte.`, en: `${label} is disabled in the source manager. Showing the local base map.` },
    };
  }
  const label = basemapProvider(built.primary)?.name ?? built.primary;
  const state = states[built.primary];
  if (state?.status === 'ok') return { status: 'ok', providerId: built.primary };
  if (state?.status === 'error') {
    const why = online ? state.error ?? '' : '';
    return {
      status: 'fallback', providerId: built.primary,
      reason: online
        ? { de: `${label} ist nicht erreichbar${why ? ` (${why})` : ''}. Angezeigt wird die lokale Grundkarte.`, en: `${label} cannot be reached${why ? ` (${why})` : ''}. Showing the local base map.` }
        : { de: `Keine Netzverbindung: ${label} lässt sich nicht laden. Angezeigt wird die lokale Grundkarte.`, en: `No network connection: ${label} cannot be loaded. Showing the local base map.` },
    };
  }
  return { status: 'loading', providerId: built.primary };
}
