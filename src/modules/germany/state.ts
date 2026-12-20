/**
 * Zustand der Deutschland-Ansicht: gewähltes Gebiet (gespeichert in den Einstellungen der Oberfläche), Reiter und die
 * Ebenen, die die Ansicht beim Öffnen einschaltet. Abrufe laufen über die Kartenebenen und die Logik der Module.
 */
import { create } from 'zustand';
import { bus } from '@/core/bus';
import { inBBox } from '@/core/layer-runtime';
import { getCustom, setCustom, useCustom } from '@/core/settings';
import { openView, useMap } from '@/core/store';
import { isRegionId, regionById, type Region, type RegionId } from './regions';

export type GermanyTab = 'lage' | 'verkehr' | 'news' | 'protests' | 'hotspots' | 'media';
export const useGermanyUi = create<{ tab: GermanyTab }>(() => ({ tab: 'lage' }));
export const setGermanyTab = (tab: GermanyTab) => useGermanyUi.setState({ tab });

const REGION_KEY = 'germany.region';
export const getRegion = (): Region => regionById(getCustom<string>(REGION_KEY, 'de'));
export function useRegion(): Region {
  const id = useCustom<string>(REGION_KEY, 'de');
  return regionById(isRegionId(id) ? id : 'de');
}

/** Gebiet wählen und die Karte dorthin bewegen. */
export function setRegion(id: RegionId, fly = true): void {
  setCustom(REGION_KEY, id);
  if (fly) flyToRegion(regionById(id));
}
export function flyToRegion(r: Region): void {
  bus.emit('map:fitBounds', { bbox: r.bbox, padding: r.id === 'de' || r.id === 'north' ? 24 : 48 });
}

/** Ansicht öffnen und ein Gebiet zeigen (Befehle, Palette). */
export function openGermany(id?: RegionId, tab?: GermanyTab): void {
  if (tab) setGermanyTab(tab);
  openView('germany');
  if (id) setRegion(id);
}

/**
 * Beim Öffnen der Ansicht die Karte auf das gewählte Gebiet stellen, außer die Kartenmitte liegt schon darin und der
 * Ausschnitt ist nicht viel größer (dann hat der Nutzer ihn bewusst so gewählt).
 */
export function enterGermanyView(): void {
  const r = getRegion();
  const { center, zoom } = useMap.getState();
  const inside = inBBox(r.bbox, center[0], center[1]);
  const minZoom = r.id === 'de' ? 4.5 : r.id === 'north' || r.id === 'sh' ? 6 : 9;
  if (inside && zoom >= minZoom - 0.5) return;
  flyToRegion(r);
}

/** Ebenen, die die Ansicht beim Öffnen selbst einschaltet (und beim Verlassen wieder aus, wenn unberührt) */
export const GERMANY_AUTO_LAYERS = ['dwd-warnings', 'flood-warnings-de', 'civil-warnings', 'news-police', 'de-traffic', 'de-rail'] as const;
