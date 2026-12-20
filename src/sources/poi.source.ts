/**
 * Einrichtungen und Gewerbe (Anforderung 16 und 07.7, Bericht C 5.3, 5.4): OpenStreetMap über eine Ausweichkette öffentlicher
 * Overpass-Instanzen ohne Schlüssel, Geoapify Places mit Schlüssel (Quelle `geoapify` in `geocoding.source.ts`) und Photon
 * (komoot) als ehrliches Teilergebnis, wenn keine Overpass-Instanz antwortet.
 *
 * Instanzen und Nutzungsregeln laut OSM-Wiki, „Public Overpass API instances" (gelesen am 19.12.2026,
 * https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances). Reihenfolge nach Nutzungsregel:
 * Wer die Nutzung in Apps ausdrücklich erlaubt, kommt zuerst; der Hauptserver von FOSSGIS rät von Apps ab, die OSM-Daten
 * nur anzeigen, und steht deshalb zuletzt. Jede Instanz ist eine eigene Quelle: eigener Verbindungstest, eigenes
 * Kontingent, eigene Pause nach HTTP 429, im Quellenmanager einzeln abschaltbar. Die Kette selbst steht in
 * `modules/address/logic/chain.ts`; der Kern wiederholt POST-Anfragen nicht.
 */
import { tr } from '@/core/i18n';
import { fetchSource, type SourceResult } from '@/core/source';
import type { BBox, Bi, SourceDef } from '@/core/types';
import { parseGeoapifyPlaces, parseOverpass, parsePhotonPlaces, type GeoapifyFeature, type OsmElement, type PhotonFeature } from '@/modules/address/logic/parse';

export interface OverpassInstance {
  /** Kennung in der Kette */
  id: string;
  /** Quelle im Quellenmanager */
  sourceId: string;
  url: string;
  host: string;
  operator: string;
  /** Nur Daten in diesem Gebiet [West, Süd, Ost, Nord]; Abfragen außerhalb gehen nicht an diese Instanz */
  coverage?: BBox;
  /** Datenstand laut Betreiber */
  freshness: Bi;
  /** Nutzungsregel laut OSM-Wiki (19.12.2026) */
  policy: Bi;
}

/**
 * Deutschland mit Nachbarländern. Alle liegen im Europa-Auszug der Geofabrik, den dresel.systems lädt; Russland
 * (auch Kaliningrad, ab 19,6° Ost) liegt dort nicht und bleibt bewusst außerhalb, damit es keine falschen „keine Treffer" gibt.
 */
const CENTRAL_EUROPE: BBox = [2.5, 45.5, 19.0, 56.0];

/** In dieser Reihenfolge fragt die Kette, beginnend bei der Instanz, die zuletzt geantwortet hat. */
export const OVERPASS_INSTANCES: readonly OverpassInstance[] = [
  {
    id: 'vk', sourceId: 'overpass-vk', url: 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', host: 'maps.mail.ru', operator: 'VK Maps',
    freshness: { de: 'minutenaktuell', en: 'updated every minute' },
    // Wiki: „Feel free to use our services in any project. There are currently no requests limitations and we will try to keep
    // this approach in the future." Das Wiki nennt maps.vk.com; diese Adresse lieferte am 19.12.2026 nach 0,8 s HTTP 504,
    // maps.mail.ru (dieselbe Instanz von VK Maps) dieselbe Abfrage in 7,8 s.
    policy: { de: 'Nutzung in jedem Projekt erlaubt, derzeit ohne Abrufgrenze.', en: 'Use in any project allowed, currently without request limits.' },
  },
  {
    id: 'coffee', sourceId: 'overpass-coffee', url: 'https://overpass.private.coffee/api/interpreter', host: 'overpass.private.coffee', operator: 'Private.coffee',
    freshness: { de: 'minutenaktuell', en: 'updated every minute' },
    // Wiki: „Previously known as overpass.kumi.systems. Feel free to use our service in any project, there is no rate limit in
    // place. Please notify us in advance if you intend to use our service in a large scale project."
    policy: { de: 'Nutzung in jedem Projekt erlaubt, ohne Abrufgrenze; große Projekte bitte vorher melden (früher overpass.kumi.systems).', en: 'Use in any project allowed, no rate limit; announce large-scale projects first (formerly overpass.kumi.systems).' },
  },
  {
    id: 'dresel', sourceId: 'overpass-dresel', url: 'https://ovp.dresel.systems/api/interpreter', host: 'ovp.dresel.systems', operator: 'dresel.systems',
    coverage: CENTRAL_EUROPE,
    freshness: { de: 'täglich aus dem Europa-Auszug der Geofabrik (Stand meist vom Vortag)', en: 'daily from the Geofabrik Europe extract (usually the previous day)' },
    // Wiki: „Free to use, no API key. Limit of 4 parallel queries per IP address … Please send a User-Agent or Referer that
    // identifies your app." Der Kern sendet „GothamWorkspace/1.0 (private desktop client)", die Kette fragt nie parallel.
    policy: { de: 'Frei ohne Schlüssel, höchstens 4 gleichzeitige Abfragen je IP-Adresse, Kennung der App im User-Agent; nur Europa.', en: 'Free without key, at most 4 parallel queries per IP address, app identified in the User-Agent; Europe only.' },
  },
  {
    id: 'fossgis', sourceId: 'overpass', url: 'https://overpass-api.de/api/interpreter', host: 'overpass-api.de', operator: 'FOSSGIS e.V.',
    freshness: { de: 'minutenaktuell', en: 'updated every minute' },
    // Wiki: „Usage in websites and apps that only use OpenStreetMap data … is strongly discouraged." FOSSGIS-Nutzungsbedingungen:
    // gültiger User-Agent der App, höchstens zwei Verbindungen, kein massenhaftes Herunterladen, gewerblich nur unwesentlich.
    // Antwort bei Überlast (19.12.2026): HTTP 502 „at capacity … Retry your request using exponential backoff".
    policy: { de: 'Für die OSM-Gemeinschaft; von Apps, die OSM-Daten nur anzeigen, rät der Betreiber ab. Deshalb nur als letzte Overpass-Instanz, mit Rückzug nach 502/429.', en: 'For the OSM community; the operator discourages apps that only display OSM data. Therefore only the last Overpass instance, backing off after 502/429.' },
  },
];

export const overpassInstance = (id: string): OverpassInstance | undefined => OVERPASS_INSTANCES.find((i) => i.id === id);

export interface OverpassFetchOptions {
  /** Standard: erste Instanz der Liste */
  instance?: OverpassInstance;
  signal?: AbortSignal;
  /** Standard 30 min */
  cacheTtlSec?: number;
  /** Standard 25 s: langsame Instanzen brauchen für kleine Abfragen bis zu 15 s */
  timeoutMs?: number;
  /** false in der Kette: ein alter Stand darf die nächste Instanz nicht verdecken */
  staleIfError?: boolean;
}

/** Overpass-Abfrage per POST (`data=`) an eine Instanz. Wirft `SourceError`; HTML mit HTTP 200 ist ein Fehler, nie „keine Treffer". */
export async function fetchOverpass(query: string, o: OverpassFetchOptions = {}): Promise<SourceResult<{ elements: OsmElement[]; osmBase?: string }>> {
  const inst = o.instance ?? OVERPASS_INSTANCES[0];
  return fetchSource(inst.sourceId, {
    url: inst.url, method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body: `data=${encodeURIComponent(query)}`,
    expect: 'json', signal: o.signal, cacheTtlSec: o.cacheTtlSec ?? 1800, retries: 0, timeoutMs: o.timeoutMs ?? 25_000,
    ...(o.staleIfError != null ? { staleIfError: o.staleIfError } : {}),
    validate: (b) => parseOverpass(b),
  });
}

export type GeoapifyFilter = { circle: { lat: number; lon: number; radiusM: number } } | { rect: BBox };

const coord = (v: number) => (Math.round(v * 1e6) / 1e6).toString();

/** Geoapify Places: Kategorien im Kreis oder Rechteck, nach Nähe gewichtet. Höchstens 500 je Abruf. */
export async function fetchGeoapifyPlaces(categories: string[], filter: GeoapifyFilter, o: { limit?: number; lang?: 'de' | 'en'; signal?: AbortSignal; cacheTtlSec?: number } = {}):
  Promise<SourceResult<GeoapifyFeature[]>> {
  const where = 'circle' in filter
    ? `filter=circle:${coord(filter.circle.lon)},${coord(filter.circle.lat)},${Math.round(filter.circle.radiusM)}&bias=proximity:${coord(filter.circle.lon)},${coord(filter.circle.lat)}`
    : `filter=rect:${filter.rect.map(coord).join(',')}`;
  const limit = Math.max(1, Math.min(500, o.limit ?? 500));
  return fetchSource('geoapify', {
    url: `${GEOAPIFY_PLACES}?categories=${categories.map(encodeURIComponent).join(',')}&${where}&limit=${limit}&lang=${o.lang ?? 'de'}&apiKey={{secret:geoapify}}`,
    expect: 'json', signal: o.signal, cacheTtlSec: o.cacheTtlSec ?? 3600, retries: 1, timeoutMs: 20_000,
    validate: (b) => parseGeoapifyPlaces(b),
  });
}

const GEOAPIFY_PLACES = 'https://api.geoapify.com/v2/places';
const PHOTON = 'https://photon.komoot.io';
/** Photon gibt höchstens 50 Treffer je Abruf zurück (gemessen 19.12.2026: limit=500 liefert 50). */
export const PHOTON_MAX_RESULTS = 50;

/**
 * Photon: die nächsten Objekte der Kategorien um einen Punkt (`/reverse` mit `include` und `radius`, nach Entfernung sortiert).
 * Nur Teilergebnis: höchstens 50 je Abruf, nur Hauptmerkmal, Name und Anschrift. Die öffentliche Instanz ist laut komoot für
 * „very occasional searches" gedacht; deshalb nur nach Ausfall aller Overpass-Instanzen und mit Zwischenspeicher.
 */
export async function fetchPhotonPlaces(include: string[], center: { lat: number; lon: number }, radiusKm: number,
  o: { lang?: 'de' | 'en'; signal?: AbortSignal; cacheTtlSec?: number } = {}): Promise<SourceResult<PhotonFeature[]>> {
  const r = Math.max(0.05, Math.min(50, radiusKm));
  const params = [
    `lat=${coord(center.lat)}`, `lon=${coord(center.lon)}`, `radius=${Math.round(r * 1000) / 1000}`,
    `include=${include.map(encodeURIComponent).join(',')}`, `limit=${PHOTON_MAX_RESULTS}`, `lang=${o.lang ?? 'de'}`,
  ];
  return fetchSource('photon', {
    url: `${PHOTON}/reverse?${params.join('&')}`, expect: 'json', signal: o.signal,
    cacheTtlSec: o.cacheTtlSec ?? 1800, retries: 0, timeoutMs: 12_000, staleIfError: false,
    validate: (b) => parsePhotonPlaces(b),
  });
}

/* ── Definitionen ─────────────────────────────────────────────────────── */
/** Kleinste sinnvolle Abfrage: Rathäuser im Umkreis von 300 m um das Rote Rathaus in Berlin */
const TEST_QUERY = '[out:json][timeout:15][maxsize:16777216];nwr["amenity"="townhall"](around:300,52.5185,13.4081);out tags center 5;';

function overpassSource(inst: OverpassInstance, name: string): SourceDef {
  return {
    id: inst.sourceId, name, publisher: `${inst.operator} (${inst.host})`, category: 'geo', access: 'free',
    purpose: {
      de: 'Einrichtungen und Gewerbe aus OpenStreetMap ohne Schlüssel: Umgebungssuche und Ebenen „Öffentliche Einrichtungen" und „Restaurants und Gewerbe", als Teil der Overpass-Ausweichkette',
      en: 'Facilities and businesses from OpenStreetMap without key: nearby search and layers "Public facilities" and "Restaurants and businesses", as part of the Overpass fallback chain',
    },
    homepage: inst.url.replace(/api\/interpreter$/, ''), docsUrl: 'https://wiki.openstreetmap.org/wiki/Overpass_API',
    termsUrl: inst.id === 'fossgis' ? 'https://www.fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen/' : 'https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances',
    license: 'ODbL 1.0 (OpenStreetMap)', attribution: '© OpenStreetMap-Mitwirkende, ODbL 1.0',
    accessNote: {
      de: `${inst.policy.de} Daten ${inst.freshness.de}. GOTHAM fragt höchstens eine Overpass-Abfrage zugleich, nur ab der Zoomstufe der Ebene, speichert Ergebnisse 30 Minuten je Kachel und zieht sich nach HTTP 429, 502, 504, Zeitüberschreitung oder Fehlerseite (auch mit HTTP 200) mit wachsendem Abstand zurück; dann springt die nächste Instanz ein.`,
      en: `${inst.policy.en} Data ${inst.freshness.en}. GOTHAM runs at most one Overpass query at a time, only from the layer's zoom level, caches results for 30 minutes per tile and backs off with growing intervals after HTTP 429, 502, 504, timeouts or error pages (also with HTTP 200); the next instance then steps in.`,
    },
    intervalSec: 86_400, minIntervalSec: 5, timeoutMs: 25_000, dailyQuota: 1000,
    async test() {
      const { data } = await fetchOverpass(TEST_QUERY, { instance: inst, cacheTtlSec: 0, timeoutMs: 25_000 });
      return { ok: true, count: data.elements.length, message: tr(`${data.elements.length} Objekte (Rathäuser um das Rote Rathaus) über ${inst.host}`, `${data.elements.length} objects (town halls around Rotes Rathaus) via ${inst.host}`) };
    },
  };
}

const byId = (id: string) => OVERPASS_INSTANCES.find((i) => i.id === id)!;

export default [
  overpassSource(byId('fossgis'), 'Overpass API (FOSSGIS)'),
  overpassSource(byId('vk'), 'Overpass API (VK Maps)'),
  overpassSource(byId('coffee'), 'Overpass API (Private.coffee)'),
  overpassSource(byId('dresel'), 'Overpass API (dresel.systems, Europa)'),
] satisfies SourceDef[];
