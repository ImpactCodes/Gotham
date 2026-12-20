/**
 * Kartenebenen, die eine Ansicht beim Öffnen selbst einschaltet und beim Verlassen wieder ausschaltet (wie das Flugradar).
 * Ausgeschaltet wird nur, was die Ansicht selbst eingeschaltet hat und was der Nutzer seitdem nicht angefasst hat:
 * Schaltet er eine solche Ebene aus, gehört sie nicht mehr der Ansicht und bleibt danach so, wie er sie stellt.
 * Abschaltbar über eine freie Einstellung je Ansicht (`<scope>.autoLayers`).
 */
import { useEffect } from 'react';
import { setLayer } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { getCustom, getSetting, setCustom, useCustom, useSettings } from '@/core/settings';

const owned = new Map<string, Set<string>>();

export const autoLayersKey = (scope: string) => `${scope}.autoLayers`;
export const useAutoLayersEnabled = (scope: string) => useCustom<boolean>(autoLayersKey(scope), true);
export const setAutoLayersEnabled = (scope: string, on: boolean) => setCustom(autoLayersKey(scope), on);

/** Ebenen, die gerade von dieser Ansicht eingeschaltet sind (für Hinweise in der Oberfläche) */
export const autoOwned = (scope: string): ReadonlySet<string> => owned.get(scope) ?? new Set();

export function useAutoLayers(scope: string, ids: readonly string[]): void {
  const key = ids.join(',');
  useEffect(() => {
    if (!getCustom<boolean>(autoLayersKey(scope), true)) return;
    const active = getSetting('map.activeLayers');
    const mine = new Set(key.split(',').filter((id) => id && registry.layers.has(id) && !active.includes(id)));
    for (const id of mine) setLayer(id, true);
    owned.set(scope, mine);
    // Schaltet der Nutzer eine dieser Ebenen aus, gehört sie nicht mehr der Ansicht
    const stop = useSettings.subscribe((s, prev) => {
      const now = s.values['map.activeLayers'];
      if (now === prev.values['map.activeLayers']) return;
      for (const id of [...mine]) if (!now.includes(id)) mine.delete(id);
    });
    return () => {
      stop();
      if (owned.get(scope) === mine) owned.delete(scope);
      for (const id of mine) setLayer(id, false);
    };
  }, [scope, key]);
}
