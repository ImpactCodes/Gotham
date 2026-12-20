/** Ladefunktionen und Sperrgründe der Schifffahrts-Ebenen (`src/layers/maritime.layers.ts`). */
import { useMap } from '@/core/store';
import type { Bi, GeoItem, LayerContext, RasterSpec } from '@/core/types';
import { SEAMARK_TILES } from '@/sources/maritime.source';
import { coverageFor } from './coverage';
import { loadVessels, useFeed } from './feed';
import { densityItems, portItem, portStatsItem, seaStateItem, vesselItem } from './items';
import { portIndex } from './ports';
import { categoryFilter, currentProvider, interpolationOn } from './settings';
import type { Vessel } from './types';
import { seaStates } from './weather';

export const HIDDEN_NOTE: Bi = {
  de: 'Karte nicht sichtbar: Schiffe werden nur bei sichtbarer Karte abgerufen.',
  en: 'Map not visible: ships are only requested while the map is visible.',
};

/**
 * Sperrgrund der Schiffs-Ebenen, vor jedem Laden geprüft: keine sichtbare Karte oder ein Ausschnitt ohne native Daten.
 * „Keine Abdeckung" ist damit ein eigener Zustand (blocked mit Grund), getrennt von „Abruf fehlgeschlagen" (error) und
 * „keine Treffer" (empty).
 */
export function vesselGate(): Bi | null {
  const { ready, bbox } = useMap.getState();
  if (!ready) return HIDDEN_NOTE;
  const c = coverageFor(bbox, currentProvider());
  return c.native === 'none' ? c.note : null;
}

/** Segelfahrzeuge: Typ 36, dazu Sportboote und Schiffe ohne Typ, die „in Fahrt unter Segel" melden */
export const isSailing = (v: Vessel) => v.category === 'sailing' || (v.navStatus?.code === 8 && (v.category === 'pleasure' || v.category === 'unknown'));

/** Schiffe einer Ebene; Kategorienfilter aus den Einstellungen */
export async function vesselLayer(layerId: string, ctx: Pick<LayerContext, 'signal'>, pick?: (v: Vessel) => boolean): Promise<GeoItem[]> {
  const list = await loadVessels(ctx);
  const cats = categoryFilter();
  const interpolate = interpolationOn();
  return list.filter((v) => (!pick || pick(v)) && (!cats.length || cats.includes(v.category))).map((v) => vesselItem(v, layerId, interpolate));
}

export async function densityLayer(ctx: Pick<LayerContext, 'signal' | 'zoom'>): Promise<GeoItem[]> {
  const list = await loadVessels(ctx);
  return densityItems(list, ctx.zoom, useFeed.getState().fetchedAt ?? Date.now());
}

/** Häfen weltweit (Referenzdaten, ohne Ausschnitt) */
export async function portLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const index = await portIndex(ctx.signal);
  return index.all.map((p) => portItem(p));
}

export async function portStatsLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const index = await portIndex(ctx.signal);
  return index.all.map(portStatsItem).filter((i): i is GeoItem => !!i);
}

export async function weatherLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const { states, missing } = await seaStates(ctx.signal);
  if (missing) console.warn(`Seegang: ${missing} Punkt(e) ohne Modellwert`);
  return states.map(seaStateItem).filter((i): i is GeoItem => !!i);
}

/** Seezeichen, Fahrwasser und Verkehrstrennungsgebiete aus OpenSeaMap; die Karte lädt die Kacheln selbst */
export const seamarkRaster = (): RasterSpec => ({
  tiles: [SEAMARK_TILES], tileSize: 256, minzoom: 6, maxzoom: 18, attribution: '© OpenSeaMap contributors', opacity: 1,
});
