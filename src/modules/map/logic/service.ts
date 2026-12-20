/** Hintergrunddienst der Karte: lädt die eigenen Ebenen neu, sobald sich ihre Tabellen ändern (auch aus anderen Fenstern). */
import { bus } from '@/core/bus';
import type { ServiceDef } from '@/core/types';
import { OWN_LAYER_IDS, OWN_TABLES } from './own';

export default [
  {
    id: 'own-layers-sync',
    leaderOnly: false, // jedes Fenster hat seine eigene Ebenen-Laufzeit
    start() {
      const pending = new Set<string>();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const flush = () => {
        timer = undefined;
        for (const layerId of pending) bus.emit('layers:refresh', { layerId });
        pending.clear();
      };
      const off = bus.on('data:changed', ({ table }) => {
        const layers = table === '*' ? OWN_LAYER_IDS : OWN_TABLES[table];
        if (!layers) return;
        layers.forEach((id) => pending.add(id));
        timer ??= setTimeout(flush, 150); // mehrere Änderungen in Folge ergeben einen Abruf
      });
      return () => { off(); clearTimeout(timer); pending.clear(); };
    },
  },
] satisfies ServiceDef[];
