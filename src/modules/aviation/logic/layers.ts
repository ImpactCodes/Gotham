/** Ladefunktionen und Sperrgründe der Luftfahrt-Ebenen (`src/layers/aviation.layers.ts`). */
import { getSetting } from '@/core/settings';
import { useMap } from '@/core/store';
import type { BBox, Bi, GeoItem, LayerContext } from '@/core/types';
import { fetchFaaStatus, fetchMetarsIn } from '@/sources/aviation.source';
import { areaFor } from './area';
import { militaryAirfields } from './airbases';
import { airportIndex, airportsIn, faaAirport, isMajorAirport } from './airports';
import { currentProvider } from './budget';
import { insideArea, loadTraffic, useFeed } from './feed';
import { aircraftItem, airportItem, densityItems, faaItem, metarItem, militaryAirfieldItem } from './items';
import { loadMilitary } from './military';
import { matchesType } from './search';
import type { Aircraft, FaaEntry } from './types';

export const HIDDEN_NOTE: Bi = {
  de: 'Karte nicht sichtbar: Flugzeuge werden nur bei sichtbarer Karte abgerufen, um das Tageskontingent zu schonen.',
  en: 'Map not visible: aircraft are only requested while the map is visible, to save the daily quota.',
};

/**
 * Sperrgrund der Flugzeug-Ebenen, vor jedem Laden geprüft: keine sichtbare Karte oder ein Ausschnitt, den ein Abruf nicht
 * abdeckt. Beides kostet dann kein Kontingent. Das verbrauchte Kontingent meldet `fetchSource` als Fehlerart `quota`.
 */
export function trafficGate(): Bi | null {
  const { ready, bbox } = useMap.getState();
  if (!ready) return HIDDEN_NOTE;
  return areaFor(currentProvider(), bbox).note;
}

/**
 * Sperrgrund der Ebene „Militärluftfahrt": nur die unsichtbare Karte. Der Ausschnitt spielt keine Rolle, der Abruf ist weltweit.
 */
export function militaryGate(): Bi | null {
  return useMap.getState().ready ? null : HIDDEN_NOTE;
}

/** Boden- und Typfilter aus den Einstellungen, dann Kartenobjekte */
function aircraftItems(list: Aircraft[], layerId: string, pick?: (a: Aircraft) => boolean): GeoItem[] {
  const showGround = getSetting('aviation.showGround');
  const types = getSetting('aviation.typeFilter');
  const interpolate = getSetting('aviation.interpolate');
  return list
    .filter((a) => (showGround || !a.onGround) && (!pick || pick(a)) && matchesType(a, types))
    .map((a) => aircraftItem(a, layerId, interpolate));
}

/** Flugzeuge einer Ebene; Boden- und Typfilter aus den Einstellungen */
export async function trafficLayer(layerId: string, ctx: Pick<LayerContext, 'bbox' | 'signal'>, pick?: (a: Aircraft) => boolean): Promise<GeoItem[]> {
  return aircraftItems(await loadTraffic(ctx), layerId, pick);
}

/**
 * Drohnen (UAV) im Ausschnitt aus dem Bereichsabruf, ohne eigenen Abruf: zivile aus dem Bestand, militärische aus dem
 * militärischen Teil derselben Antwort. Militärische Drohnen außerhalb des Ausschnitts zeigt „Militärluftfahrt".
 */
export async function droneLayer(ctx: Pick<LayerContext, 'bbox' | 'signal'>): Promise<GeoItem[]> {
  const civil = await loadTraffic(ctx);
  const { military, area } = useFeed.getState();
  const mil = military.filter((a) => a.uav && a.lat != null && a.lon != null && (!area || insideArea(area, a.lat, a.lon)));
  return aircraftItems([...civil.filter((a) => a.uav), ...mil], 'aviation-drones');
}

/** Militärluftfahrt weltweit (`/v2/mil`, eigenes Intervall) zusammen mit den militärischen Zielen des Bereichsabrufs */
export async function militaryLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  return aircraftItems(await loadMilitary(ctx), 'aviation-military');
}

/** Militärflugplätze weltweit, nur wo Wikidata und OurAirports übereinstimmen (`airbases.ts`) */
export async function militaryAirfieldLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const index = await militaryAirfields(ctx.signal);
  return index.airfields.map((m) => militaryAirfieldItem(m, index.fetchedAt));
}

/** Dichte aus allen Flugzeugen derselben Antwort, auch den militärisch gekennzeichneten */
export async function densityLayer(ctx: Pick<LayerContext, 'bbox' | 'signal' | 'zoom'>): Promise<GeoItem[]> {
  const list = await loadTraffic(ctx);
  const { provider, fetchedAt, military } = useFeed.getState();
  return densityItems([...list, ...military], ctx.zoom, provider, fetchedAt ?? Date.now());
}

/** Flughäfen weltweit (ohne Ausschnitt), Flugplätze nur im Ausschnitt mit Rand */
export async function airportLayer(layerId: string, ctx: Pick<LayerContext, 'bbox' | 'signal'>, major: boolean): Promise<GeoItem[]> {
  const index = await airportIndex(ctx.signal);
  const list = major ? index.all.filter(isMajorAirport) : airportsIn(index, pad(ctx.bbox, 0.2), (a) => !isMajorAirport(a));
  return list.map((a) => airportItem(a, layerId, index.fetchedAt));
}

function pad([w, s, e, n]: BBox, k: number): BBox {
  const dx = ((e >= w ? e - w : e - w + 360) * k) / 2;
  const dy = ((n - s) * k) / 2;
  return [w - dx, Math.max(-90, s - dy), e + dx, Math.min(90, n + dy)];
}

/** METAR aller Stationen im Ausschnitt, nach außen auf 0,5° gerundet (gleiche Ausschnitte treffen den Cache) */
export async function metarLayer(ctx: Pick<LayerContext, 'bbox' | 'signal'>): Promise<GeoItem[]> {
  const [w, s, e, n] = ctx.bbox;
  const out = (v: number, up: boolean) => (up ? Math.ceil(v * 2) / 2 : Math.floor(v * 2) / 2);
  const lat = (v: number, up: boolean) => Math.max(-90, Math.min(90, out(v, up)));
  const lon = (v: number, up: boolean) => Math.max(-180, Math.min(180, out(v, up)));
  // Über die Datumsgrenze: zwei Rechtecke
  const boxes: [number, number, number, number][] = e >= w
    ? [[lon(w, false), lat(s, false), lon(e, true), lat(n, true)]]
    : [[lon(w, false), lat(s, false), 180, lat(n, true)], [-180, lat(s, false), lon(e, true), lat(n, true)]];
  const results = await Promise.all(boxes.map((b) => fetchMetarsIn(b, ctx.signal)));
  return results.flatMap((r) => r.data.map((m) => metarItem(m, r.fetchedAt)).filter((i): i is GeoItem => !!i));
}

/** FAA-Meldungen der gewählten Arten am Ort des Flughafens */
export async function faaLayer(layerId: string, ctx: Pick<LayerContext, 'signal'>, kinds: FaaEntry['kind'][]): Promise<GeoItem[]> {
  const [{ data, fetchedAt }, index] = await Promise.all([fetchFaaStatus(ctx.signal), airportIndex(ctx.signal)]);
  const seen = new Map<string, number>();
  const items: GeoItem[] = [];
  const unknown: string[] = [];
  for (const e of data.entries) {
    if (!kinds.includes(e.kind)) continue;
    const ap = faaAirport(index, e.arpt);
    if (!ap) { unknown.push(e.arpt); continue; }
    const key = `${e.kind}:${e.arpt}:${e.direction ?? ''}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    items.push(faaItem(e, ap, layerId, fetchedAt, data.updatedAt, n));
  }
  if (unknown.length) console.warn(`FAA: ${unknown.length} Meldung(en) ohne bekannten Flughafen (${[...new Set(unknown)].join(', ')})`);
  return items;
}
