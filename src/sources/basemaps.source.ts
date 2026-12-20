/**
 * Kartenanbieter der Grundkarte (Anforderung 06). Nur Anbieter aus `docs/research/C-nature-germany.md`, Abschnitt 6.
 * Kacheln, Stile und Schriften lädt der Webview selbst (CSP); die Verbindungstests hier laufen über den Kern (`hosts.json`).
 * Die taktische Grundkarte braucht keinen dieser Anbieter: Sie kommt aus lokal gebündelten Daten (Natural Earth, GeoNames).
 */
import { tr } from '@/core/i18n';
import { fetchSource } from '@/core/source';
import type { BBox, SourceDef } from '@/core/types';

export interface BasemapProvider {
  /** zugleich Kennung der Quelle im Quellenmanager */
  id: string;
  name: string;
  /** vector: OpenMapTiles-Schema · raster: Bildkacheln · dem: Höhenkacheln · style: fertiger Stil des Anbieters */
  kind: 'vector' | 'raster' | 'dem' | 'style';
  /** TileJSON-Adresse (MapLibre liest sie selbst; der Kachelpfad kann sich ändern) */
  tilejson?: string;
  tiles?: string[];
  styleUrl?: string;
  tileSize?: number;
  minzoom?: number;
  maxzoom?: number;
  bounds?: BBox;
  encoding?: 'terrarium';
  /** Pflichtangabe des Anbieters, als reiner Text */
  attribution: string;
  license: string;
  /** Hosts, die der Webview für diesen Anbieter erreichen muss (CSP `connect-src`, `img-src`) */
  hosts: string[];
}

const YEAR = new Date().getFullYear();
const BKG = 'https://sgx.geodatenzentrum.de';

export const BASEMAP_PROVIDERS = {
  openfreemap: {
    id: 'openfreemap', name: 'OpenFreeMap', kind: 'vector', tilejson: 'https://tiles.openfreemap.org/planet', maxzoom: 14,
    attribution: 'OpenFreeMap © OpenMapTiles, Daten von OpenStreetMap', license: 'ODbL (OpenStreetMap), CC BY 4.0 (OpenMapTiles-Schema)',
    hosts: ['tiles.openfreemap.org'],
  },
  basemapde: {
    id: 'basemapde', name: 'basemap.de Web Vektor', kind: 'style', styleUrl: `${BKG}/gdz_basemapde_vektor/styles/bm_web_col.json`,
    tilejson: `${BKG}/gdz_basemapde_vektor/tiles/v2/bm_web_de_3857/bm_web_de_3857.json`, maxzoom: 15, bounds: [5.8, 47.2, 15.1, 55.1],
    attribution: `© ${YEAR} basemap.de / BKG, Datenquellen: © GeoBasis-DE`, license: 'dl-de/by-2-0', hosts: ['sgx.geodatenzentrum.de'],
  },
  'eox-s2cloudless': {
    id: 'eox-s2cloudless', name: 'Sentinel-2 cloudless (EOX)', kind: 'raster', tileSize: 256, maxzoom: 14,
    tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/{z}/{y}/{x}.jpg'],
    // Pflichtangabe für den Jahrgang 2025 wörtlich laut https://cloudless.eox.at/license-non-commercial (gelesen am 18.12.2026)
    attribution: 'EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2025)',
    license: 'CC BY-NC-SA 4.0 (Jahrgänge 2018–2025, nur nicht kommerziell)', hosts: ['tiles.maps.eox.at'],
  },
  'aws-terrarium': {
    id: 'aws-terrarium', name: 'Terrain Tiles (AWS Open Data)', kind: 'dem', tileSize: 256, maxzoom: 15, encoding: 'terrarium',
    tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
    attribution: 'Terrain Tiles on AWS (Mapzen; Quellen u. a. USGS, NASA SRTM – registry.opendata.aws/terrain-tiles)',
    license: 'Offene Daten, Quellenliste des Anbieters', hosts: ['s3.amazonaws.com'],
  },
  mapterhorn: {
    // Die TileJSON nennt keine größte Zoomstufe; 12 ist eine vorsichtige Obergrenze, darüber vergrößert MapLibre die Kacheln.
    id: 'mapterhorn', name: 'Mapterhorn', kind: 'dem', tileSize: 512, maxzoom: 12, encoding: 'terrarium',
    tilejson: 'https://tiles.mapterhorn.com/tilejson.json', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'],
    attribution: '© Mapterhorn (mapterhorn.com/attribution)', license: 'Frei mit Quellenangabe', hosts: ['tiles.mapterhorn.com'],
  },
  'topplus-open': {
    id: 'topplus-open', name: 'TopPlusOpen (BKG)', kind: 'raster', tileSize: 256, maxzoom: 18,
    tiles: [`${BKG}/wmts_topplus_open/tile/1.0.0/web/default/WEBMERCATOR/{z}/{y}/{x}.png`],
    attribution: `© GeoBasis-DE / BKG (${YEAR}) dl-de/by-2-0`, license: 'dl-de/by-2-0', hosts: ['sgx.geodatenzentrum.de'],
  },
  opentopomap: {
    id: 'opentopomap', name: 'OpenTopoMap', kind: 'raster', tileSize: 256, maxzoom: 17, tiles: ['https://tile.opentopomap.org/{z}/{x}/{y}.png'],
    attribution: 'Kartendaten: © OpenStreetMap-Mitwirkende, SRTM | Kartendarstellung: © OpenTopoMap (CC-BY-SA)',
    license: 'CC BY-SA 3.0 (Darstellung), ODbL (Daten)', hosts: ['tile.opentopomap.org'],
  },
} as const satisfies Record<string, BasemapProvider>;

export type BasemapProviderId = keyof typeof BASEMAP_PROVIDERS;
export const basemapProvider = (id: string): BasemapProvider | undefined => (BASEMAP_PROVIDERS as Record<string, BasemapProvider>)[id];

/** Namen der Ebenen des OpenMapTiles-Schemas, die der eigene Stil verwendet. Der Verbindungstest prüft, ob der Anbieter sie liefert. */
export const OMT_LAYERS = ['water', 'waterway', 'landcover', 'landuse', 'park', 'boundary', 'aeroway', 'transportation', 'transportation_name', 'building', 'place', 'water_name'] as const;

/* ── Prüfung der Antworten ────────────────────────────────────────────── */
/** Kachelvorlagen einer TileJSON; wirft bei falschem Aufbau. `layers`: Vektorebenen, die vorhanden sein müssen. */
export function parseTileJson(body: any, layers: readonly string[] = []): { tiles: string[]; maxzoom?: number; attribution?: string } {
  const tiles = body?.tiles;
  if (!Array.isArray(tiles) || !tiles.length || tiles.some((t) => typeof t !== 'string' || !/\{z\}.*\{x\}.*\{y\}|\{z\}.*\{y\}.*\{x\}/.test(t))) {
    throw new Error(tr('TileJSON ohne Kachelvorlage', 'TileJSON without tile template'));
  }
  if (layers.length) {
    const have = new Set((Array.isArray(body.vector_layers) ? body.vector_layers : []).map((l: any) => l?.id));
    const missing = layers.filter((l) => !have.has(l));
    if (missing.length) throw new Error(tr(`Ebenen fehlen: ${missing.join(', ')}`, `Layers missing: ${missing.join(', ')}`));
  }
  return { tiles, maxzoom: typeof body.maxzoom === 'number' ? body.maxzoom : undefined, attribution: typeof body.attribution === 'string' ? body.attribution : undefined };
}

/** Erkennt PNG, JPEG und WebP am Dateianfang; wirft bei allem anderen (zum Beispiel einer Fehlerseite). */
export function imageKind(bytes: Uint8Array): 'png' | 'jpeg' | 'webp' {
  const at = (i: number) => bytes[i];
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'png';
  if (at(0) === 0xff && at(1) === 0xd8) return 'jpeg';
  if (at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45) return 'webp';
  throw new Error(tr('keine Bildkachel', 'not an image tile'));
}

/** Probekachel über Mitteleuropa (Zoom 5, Spalte 17, Zeile 10) */
const sampleTile = (template: string) => template.replace('{z}', '5').replace('{x}', '17').replace('{y}', '10');

const ok = (de: string, en: string, count?: number) => ({ ok: true, message: tr(de, en), count });

async function testTileJson(p: BasemapProvider, layers: readonly string[] = []) {
  const { data } = await fetchSource(p.id, { url: p.tilejson!, expect: 'json', cacheTtlSec: 3600, validate: (b) => parseTileJson(b, layers) });
  return ok(`TileJSON gelesen, ${data.tiles.length} Kachelvorlage(n)`, `TileJSON read, ${data.tiles.length} tile template(s)`, data.tiles.length);
}
async function testTile(p: BasemapProvider) {
  const { data } = await fetchSource(p.id, { url: sampleTile(p.tiles![0]), expect: 'bytes', cacheTtlSec: 3600, maxBytes: 4_000_000, validate: (b: Uint8Array) => ({ kind: imageKind(b), size: b.length }) });
  return ok(`Probekachel geladen (${data.kind}, ${data.size} Bytes)`, `Sample tile loaded (${data.kind}, ${data.size} bytes)`, 1);
}

const P = BASEMAP_PROVIDERS;
const base = { category: 'geo', access: 'free', intervalSec: 86_400, minIntervalSec: 60 } as const;
const def = (p: BasemapProvider) => ({ ...base, id: p.id, name: p.name, license: p.license, attribution: p.attribution });

export default [
  {
    ...def(P.openfreemap), publisher: 'OpenFreeMap', homepage: 'https://openfreemap.org/', docsUrl: 'https://openfreemap.org/quick_start/',
    purpose: { de: 'Vektorkacheln für Straßenkarte, Standardkarte, Beschriftung und 3D-Gebäude', en: 'Vector tiles for street map, standard map, labels and 3D buildings' },
    accessNote: { de: 'Ohne Schlüssel, faire Nutzung. Der Kachelpfad wechselt mit jedem Datenstand und wird aus der TileJSON gelesen.', en: 'No key, fair use. The tile path changes with each data release and is read from the TileJSON.' },
    test: () => testTileJson(P.openfreemap, OMT_LAYERS),
  },
  {
    ...def(P.basemapde), publisher: 'Bundesamt für Kartographie und Geodäsie', homepage: 'https://basemap.de/', termsUrl: 'https://www.govdata.de/dl-de/by-2-0',
    purpose: { de: 'Amtliche Vektorkarte für Deutschland (Standardkarte, wahlweise)', en: 'Official vector map of Germany (standard map, optional)' },
    accessNote: { de: 'Deckt nur Deutschland ab; außerhalb bleibt die lokale Grundkarte sichtbar.', en: 'Covers Germany only; the local base map stays visible elsewhere.' },
    test: () => testTileJson(P.basemapde),
  },
  {
    ...def(P['eox-s2cloudless']), publisher: 'EOX IT Services GmbH', homepage: 'https://cloudless.eox.at/', termsUrl: 'https://cloudless.eox.at/license-non-commercial',
    purpose: { de: 'Wolkenfreies Satellitenmosaik (Sentinel-2)', en: 'Cloudless satellite mosaic (Sentinel-2)' },
    accessNote: {
      de: 'Jahresmosaik 2025, kein aktuelles Bild. Lizenz laut EOX (gelesen 18.12.2026): Jahrgänge 2018–2025 unter CC BY-NC-SA 4.0, frei für nicht kommerzielle Zwecke einschließlich privater Nutzung, mit sichtbarer Quellenangabe in der Karte. Kommerzielle Nutzung nur mit Lizenz von EOX. Weitergegebene Bilder (z. B. Kartenexport) stehen wegen „ShareAlike" unter derselben Lizenz.',
      en: 'Yearly mosaic 2025, not a current image. Licence per EOX (read 18 Dec 2026): years 2018–2025 under CC BY-NC-SA 4.0, free for non-commercial purposes including personal use, with visible attribution in the map. Commercial use only with an EOX licence. Shared images (e.g. map export) fall under the same licence because of ShareAlike.',
    },
    test: () => testTile(P['eox-s2cloudless']),
  },
  {
    ...def(P['aws-terrarium']), publisher: 'Mapzen / Amazon Web Services Open Data', homepage: 'https://registry.opendata.aws/terrain-tiles/',
    purpose: { de: 'Höhendaten für Geländeschummerung und 3D-Gelände', en: 'Elevation data for hillshading and 3D terrain' },
    test: () => testTile(P['aws-terrarium']),
  },
  {
    ...def(P.mapterhorn), publisher: 'Mapterhorn', homepage: 'https://mapterhorn.com/', termsUrl: 'https://mapterhorn.com/attribution',
    purpose: { de: 'Höhendaten für Gelände (wahlweise)', en: 'Elevation data for terrain (optional)' },
    test: () => testTileJson(P.mapterhorn),
  },
  {
    ...def(P['topplus-open']), publisher: 'Bundesamt für Kartographie und Geodäsie', homepage: 'https://gdz.bkg.bund.de/index.php/default/wmts-topplusopen-wmts-topplus-open.html',
    termsUrl: 'https://www.govdata.de/dl-de/by-2-0',
    purpose: { de: 'Topographische Karte, Schwerpunkt Deutschland und Europa', en: 'Topographic map, focus on Germany and Europe' },
    test: () => testTile(P['topplus-open']),
  },
  {
    ...def(P.opentopomap), publisher: 'OpenTopoMap', homepage: 'https://opentopomap.org/', defaultEnabled: false,
    purpose: { de: 'Topographische Karte weltweit (wahlweise)', en: 'Topographic map worldwide (optional)' },
    accessNote: { de: 'Nur für leichte Nutzung, kein Massenabruf. Deshalb nicht voreingestellt.', en: 'Light use only, no bulk loading. Therefore not the default.' },
    test: () => testTile(P.opentopomap),
  },
] satisfies SourceDef[];
