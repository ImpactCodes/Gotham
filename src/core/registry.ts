/**
 * Sammelt alle Definitionen per Dateiname ein. Komponenten darin kommen über React.lazy, damit der Start klein bleibt.
 * Definitionsdateien dürfen auf Modulebene nichts ausführen (keine Abrufe, keine Abos).
 */
import { whenLeader } from './leader';
import { register, registry, type RegistryKind } from './registry-store';

export { registry } from './registry-store';
export type { ServiceDef } from './types';

const files: [RegistryKind, Record<string, { default?: unknown }>][] = [
  ['layers', import.meta.glob('/src/layers/*.layers.ts', { eager: true })],
  ['sources', import.meta.glob('/src/sources/*.source.ts', { eager: true })],
  ['views', import.meta.glob('/src/modules/*/view.tsx', { eager: true })],
  ['panels', import.meta.glob('/src/modules/*/panels.tsx', { eager: true })],
  ['windows', import.meta.glob('/src/modules/*/windows.tsx', { eager: true })],
  ['commands', import.meta.glob('/src/modules/*/commands.ts', { eager: true })],
  ['services', import.meta.glob('/src/modules/*/logic/service.ts', { eager: true })],
];

function collect(kind: RegistryKind, path: string, mod: { default?: unknown }): boolean {
  let defs: unknown;
  // In einem Importkreis ist der Export beim ersten Zugriff noch nicht ausgewertet
  try { defs = mod.default; } catch { return false; }
  if (defs === undefined) return false;
  register(kind, defs as never, path);
  return true;
}

for (const [kind, mods] of files) {
  for (const [path, mod] of Object.entries(mods)) {
    if (!collect(kind, path, mod)) queueMicrotask(() => { if (!collect(kind, path, mod)) register(kind, null as never, path); });
  }
}

/** Startet alle Hintergrunddienste; ein defekter Dienst hält die anderen nicht auf. Rückgabe stoppt sie. */
export function startServices(): () => void {
  const stops: (() => void)[] = [];
  for (const service of registry.services.values()) {
    if (service.leaderOnly) { stops.push(whenLeader(() => service.start())); continue; }
    try { stops.push(service.start()); } catch (e) { console.error(`Dienst ${service.id} nicht gestartet`, e); }
  }
  return () => stops.forEach((stop) => stop());
}
