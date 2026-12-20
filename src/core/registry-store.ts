/**
 * Ablage der Registrierungen ohne eigene Modulimporte. Kernbausteine lesen hier, damit Adapter und Ebenen
 * den Kern importieren können, ohne einen Importkreis mit `registry.ts` zu bilden.
 */
import type { CommandDef, LayerCategory, LayerDef, PanelDef, ServiceDef, SourceDef, ViewDef, WindowDef } from './types';

export interface RegistryMaps {
  layers: LayerDef; sources: SourceDef; views: ViewDef; panels: PanelDef; windows: WindowDef; commands: CommandDef; services: ServiceDef;
}
export type RegistryKind = keyof RegistryMaps;

const maps: { [K in RegistryKind]: Map<string, RegistryMaps[K]> } = {
  layers: new Map(), sources: new Map(), views: new Map(), panels: new Map(), windows: new Map(), commands: new Map(), services: new Map(),
};
const problems: string[] = [];

export const registry: { readonly [K in RegistryKind]: ReadonlyMap<string, RegistryMaps[K]> } & { readonly problems: readonly string[] } = { ...maps, problems };

const CATEGORY_ORDER: LayerCategory[] = ['geopolitics', 'security', 'aviation', 'maritime', 'nature', 'infrastructure', 'germany', 'own'];
const sortKey: { [K in RegistryKind]?: (d: RegistryMaps[K]) => number } = {
  layers: (d) => CATEGORY_ORDER.indexOf(d.category) * 1000 + (d.order ?? 500),
  views: (d) => d.order,
};

function report(text: string) {
  problems.push(text);
  console.error(`Registrierung: ${text}`);
}

/** Trägt Definitionen ein. Ungültige oder doppelte Einträge werden gemeldet und übersprungen, alle anderen bleiben nutzbar. */
export function register<K extends RegistryKind>(kind: K, defs: readonly RegistryMaps[K][], origin = 'direkt'): void {
  if (!Array.isArray(defs)) return report(`${origin}: Default-Export ist keine Liste (${kind})`);
  const map = maps[kind] as Map<string, RegistryMaps[K]>;
  for (const def of defs) {
    const id = def && (kind === 'windows' ? (def as WindowDef).kind : (def as { id?: string }).id);
    if (!id) report(`${origin}: Eintrag ohne Kennung (${kind})`);
    else if (map.has(id)) { if (map.get(id) !== def) report(`${origin}: Kennung „${id}" ist doppelt (${kind})`); }
    else map.set(id, def);
  }
  const key = sortKey[kind];
  if (!key) return;
  const sorted = [...map].sort((a, b) => key(a[1]) - key(b[1]));
  map.clear();
  for (const [id, def] of sorted) map.set(id, def);
}

/** Nur für Tests. */
export function clearRegistry() {
  for (const map of Object.values(maps)) map.clear();
  problems.length = 0;
}
