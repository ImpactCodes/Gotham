/** Einstellungen des Flugradars, die sofort auf die Karte wirken. Neu gezeichnet wird aus dem vorhandenen Stand, ohne Abruf. */
import { bus } from '@/core/bus';
import { setSetting } from '@/core/settings';
import { MILITARY_LAYER } from './budget';
import { TRAFFIC_LAYERS } from './feed';

/** Alle Ebenen mit Flugzeugen: die des Bereichsabrufs und „Militärluftfahrt" */
export const AIRCRAFT_LAYERS: readonly string[] = [...TRAFFIC_LAYERS, MILITARY_LAYER];

const redraw = () => { for (const layerId of AIRCRAFT_LAYERS) bus.emit('layers:refresh', { layerId }); };

/** Typfilter für Karte und Listen: Klassen (`narrow`, `helicopter` …) oder ICAO-Musterkennungen; leer = alle */
export function setTypeFilter(types: string[]): void {
  setSetting('aviation.typeFilter', [...new Set(types.map((t) => t.trim()).filter(Boolean))]);
  redraw();
}
export function setShowGround(on: boolean): void {
  setSetting('aviation.showGround', on);
  redraw();
}
/** Positionen zwischen Abrufen weiterrechnen (geschätzte Positionen werden gekennzeichnet) */
export function setInterpolate(on: boolean): void {
  setSetting('aviation.interpolate', on);
  redraw();
}
