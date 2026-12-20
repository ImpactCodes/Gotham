/**
 * Kategorien der Umgebungssuche (Anforderung 16) mit den Merkmalen von OpenStreetMap und Geoapify.
 *
 * OSM-Merkmale folgen dem OSM-Wiki. Die Geoapify-Kategorien stammen aus der Dokumentation und sind nicht live geprüft
 * (kein Schlüssel); bei Feuer- und Rettungswachen ist keine Geoapify-Kategorie belegt, sie kommen immer über Overpass.
 * Photon-Kategorien (`osm.<Schlüssel>.<Wert>`, Filter `include`) laut Photon-Dokumentation; live geprüft am 19.12.2026 für
 * Restaurants, Imbisse, Supermärkte, Tankstellen, Hotels, Werkstätten und Apotheken. Photon kennt keine Küche: Pizzerien
 * gibt es dort nicht als eigene Kategorie.
 */
import { tr } from '@/core/i18n';
import type { Bi, LayerIcon } from '@/core/types';
import type { PoiCategory } from './types';

export type Tags = Record<string, string | undefined>;

export interface PoiCategoryDef extends Bi {
  id: PoiCategory;
  /** public: öffentliche Einrichtung · business: Gewerbe · transport: Verkehrsknoten · media: Kameras */
  kind: 'public' | 'business' | 'transport' | 'media';
  icon: LayerIcon;
  /** Overpass-Auswahl je Zeile, ohne Ortsfilter */
  osm: string[];
  /** Geoapify-Kategorien; null = nicht über Geoapify */
  geoapify: string[] | null;
  /** Photon-Kategorien für den Filter `include`; null = nicht über Photon */
  photon: string[] | null;
  /** Diese Overpass-Auswahl ist überflüssig, wenn alle hier genannten Kategorien ebenfalls gewählt sind */
  coveredBy?: PoiCategory[];
  /** Gehört ein OSM-Objekt mit diesen Merkmalen zur Kategorie? */
  match(tags: Tags): boolean;
}

const has = (v: string | undefined, ...values: string[]) => !!v && values.includes(v.trim().toLowerCase());
const listHas = (v: string | undefined, value: string) => !!v && v.toLowerCase().split(/[;,]/).some((x) => x.trim() === value);

/** In dieser Reihenfolge wird zugeordnet: genauere Kategorien zuerst (Pizzeria vor Restaurant). */
export const POI_CATEGORIES: readonly PoiCategoryDef[] = [
  {
    id: 'pizzeria', de: 'Pizzerien', en: 'Pizzerias', kind: 'business', icon: 'dot',
    osm: ['nwr["amenity"~"^(restaurant|fast_food)$"]["cuisine"~"pizza",i]'],
    geoapify: ['catering.restaurant.pizza', 'catering.fast_food.pizza'], photon: null, coveredBy: ['restaurant', 'fast_food'],
    match: (t) => has(t.amenity, 'restaurant', 'fast_food') && listHas(t.cuisine, 'pizza'),
  },
  {
    id: 'restaurant', de: 'Restaurants', en: 'Restaurants', kind: 'business', icon: 'dot',
    osm: ['nwr["amenity"="restaurant"]'], geoapify: ['catering.restaurant'], photon: ['osm.amenity.restaurant'],
    match: (t) => has(t.amenity, 'restaurant'),
  },
  {
    id: 'fast_food', de: 'Imbisse', en: 'Fast food', kind: 'business', icon: 'dot',
    osm: ['nwr["amenity"="fast_food"]'], geoapify: ['catering.fast_food'], photon: ['osm.amenity.fast_food'],
    match: (t) => has(t.amenity, 'fast_food'),
  },
  {
    id: 'supermarket', de: 'Supermärkte', en: 'Supermarkets', kind: 'business', icon: 'square',
    osm: ['nwr["shop"="supermarket"]'], geoapify: ['commercial.supermarket'], photon: ['osm.shop.supermarket'],
    match: (t) => has(t.shop, 'supermarket'),
  },
  {
    id: 'fuel', de: 'Tankstellen', en: 'Fuel stations', kind: 'business', icon: 'square',
    osm: ['nwr["amenity"="fuel"]'], geoapify: ['service.vehicle.fuel'], photon: ['osm.amenity.fuel'],
    match: (t) => has(t.amenity, 'fuel'),
  },
  {
    id: 'hotel', de: 'Hotels', en: 'Hotels', kind: 'business', icon: 'building',
    osm: ['nwr["tourism"~"^(hotel|motel)$"]'], geoapify: ['accommodation.hotel', 'accommodation.motel'], photon: ['osm.tourism.hotel', 'osm.tourism.motel'],
    match: (t) => has(t.tourism, 'hotel', 'motel'),
  },
  {
    id: 'hospital', de: 'Krankenhäuser', en: 'Hospitals', kind: 'public', icon: 'cross',
    osm: ['nwr["amenity"="hospital"]', 'nwr["healthcare"="hospital"]'], geoapify: ['healthcare.hospital'], photon: ['osm.amenity.hospital', 'osm.healthcare.hospital'],
    match: (t) => has(t.amenity, 'hospital') || has(t.healthcare, 'hospital'),
  },
  {
    id: 'pharmacy', de: 'Apotheken', en: 'Pharmacies', kind: 'public', icon: 'cross',
    osm: ['nwr["amenity"="pharmacy"]'], geoapify: ['healthcare.pharmacy'], photon: ['osm.amenity.pharmacy', 'osm.healthcare.pharmacy'],
    match: (t) => has(t.amenity, 'pharmacy') || has(t.healthcare, 'pharmacy'),
  },
  {
    id: 'police', de: 'Polizeiwachen', en: 'Police stations', kind: 'public', icon: 'shield',
    osm: ['nwr["amenity"="police"]'], geoapify: ['service.police'], photon: ['osm.amenity.police'],
    match: (t) => has(t.amenity, 'police'),
  },
  {
    id: 'fire_station', de: 'Feuerwehrwachen', en: 'Fire stations', kind: 'public', icon: 'flame',
    osm: ['nwr["amenity"="fire_station"]'], geoapify: null, photon: ['osm.amenity.fire_station'],
    match: (t) => has(t.amenity, 'fire_station'),
  },
  {
    id: 'ambulance_station', de: 'Rettungswachen', en: 'Ambulance stations', kind: 'public', icon: 'cross',
    osm: ['nwr["emergency"="ambulance_station"]'], geoapify: null, photon: ['osm.emergency.ambulance_station'],
    match: (t) => has(t.emergency, 'ambulance_station'),
  },
  {
    id: 'train_station', de: 'Bahnhöfe', en: 'Railway stations', kind: 'transport', icon: 'train',
    osm: ['nwr["railway"~"^(station|halt)$"]'], geoapify: ['public_transport.train'], photon: ['osm.railway.station', 'osm.railway.halt'],
    match: (t) => has(t.railway, 'station', 'halt'),
  },
  {
    id: 'stop', de: 'Haltestellen', en: 'Stops', kind: 'transport', icon: 'dot',
    osm: ['node["highway"="bus_stop"]', 'node["railway"="tram_stop"]'], geoapify: ['public_transport.bus', 'public_transport.tram'], photon: ['osm.highway.bus_stop', 'osm.railway.tram_stop'],
    match: (t) => has(t.highway, 'bus_stop') || has(t.railway, 'tram_stop'),
  },
  {
    id: 'car_repair', de: 'Werkstätten', en: 'Car repair', kind: 'business', icon: 'square',
    osm: ['nwr["shop"="car_repair"]'], geoapify: ['service.vehicle.repair.car'], photon: ['osm.shop.car_repair'],
    match: (t) => has(t.shop, 'car_repair'),
  },
  {
    id: 'webcam', de: 'Öffentliche Webcams', en: 'Public webcams', kind: 'media', icon: 'camera',
    osm: [], geoapify: null, photon: null, match: () => false,
  },
];

const BY_ID = new Map(POI_CATEGORIES.map((c) => [c.id, c]));
export const ALL_CATEGORIES: PoiCategory[] = POI_CATEGORIES.map((c) => c.id);
export const categoryDef = (id: PoiCategory): PoiCategoryDef => BY_ID.get(id)!;
export const isPoiCategory = (v: unknown): v is PoiCategory => typeof v === 'string' && BY_ID.has(v as PoiCategory);
export const categoryLabel = (id: PoiCategory): string => { const c = BY_ID.get(id); return c ? tr(c.de, c.en) : id; };

/** Kategorien der Ebene „Öffentliche Einrichtungen" und „Restaurants und Gewerbe" */
export const PUBLIC_FACILITIES: PoiCategory[] = ['police', 'fire_station', 'ambulance_station', 'hospital', 'pharmacy', 'train_station'];
export const BUSINESSES: PoiCategory[] = ['restaurant', 'pizzeria', 'fast_food', 'supermarket', 'fuel', 'hotel', 'car_repair'];

/** Erste gewählte Kategorie in Vorrangreihenfolge, deren OSM-Merkmale passen; sonst null. */
export function classifyTags(tags: Tags, wanted: readonly PoiCategory[]): PoiCategory | null {
  for (const c of POI_CATEGORIES) if (wanted.includes(c.id) && c.match(tags)) return c.id;
  return null;
}

/** Zuordnung über die Geoapify-Kategorien eines Treffers (Präfixe zählen: catering.restaurant deckt catering.restaurant.pizza). */
export function classifyGeoapify(categories: readonly string[], wanted: readonly PoiCategory[]): PoiCategory | null {
  for (const c of POI_CATEGORIES) {
    if (!wanted.includes(c.id) || !c.geoapify) continue;
    if (c.geoapify.some((m) => categories.some((x) => x === m || x.startsWith(`${m}.`)))) return c.id;
  }
  return null;
}

/** Photon-Filter (`include`) der gewählten Kategorien; `unsupported` hat bei Photon keine Entsprechung (Pizzerien, Webcams). */
export function photonCategories(cats: readonly PoiCategory[]): { include: string[]; covered: PoiCategory[]; unsupported: PoiCategory[] } {
  const unique = [...new Set(cats)].filter(isPoiCategory);
  const covered = unique.filter((c) => categoryDef(c).photon?.length);
  return {
    include: [...new Set(covered.flatMap((c) => categoryDef(c).photon ?? []))],
    covered,
    unsupported: unique.filter((c) => !covered.includes(c)),
  };
}

/** Teilt gewählte Kategorien nach Anbieter: was Geoapify kann und was nur Overpass liefert. Webcams kommen aus dem Webcam-Modul. */
export function splitCategories(cats: readonly PoiCategory[]): { geoapify: PoiCategory[]; overpassOnly: PoiCategory[]; webcams: boolean } {
  const unique = [...new Set(cats)].filter(isPoiCategory);
  return {
    geoapify: unique.filter((c) => c !== 'webcam' && categoryDef(c).geoapify),
    overpassOnly: unique.filter((c) => c !== 'webcam' && !categoryDef(c).geoapify),
    webcams: unique.includes('webcam'),
  };
}
