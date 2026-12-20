/** Befehle der Hotspots für die Palette. */
import { Flame, Layers } from 'lucide-react';
import { tr } from '@/core/i18n';
import { getSetting } from '@/core/settings';
import { openView, toast } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Hotspots', en: 'Hotspots' };

export default [
  {
    id: 'hotspots.open', de: 'Hotspots öffnen (Medienaufmerksamkeit und Gefahrenlage)', en: 'Open hotspots (media attention and hazard level)', icon: Flame, group,
    keywords: 'hotspot brennpunkt lage aufmerksamkeit nachrichtenaktivität gefahr warnung heatmap region',
    run: () => openView('hotspots'),
  },
  {
    id: 'hotspots.heat', de: 'Hotspots: Heatmap auf der Karte ein- oder ausschalten', en: 'Hotspots: switch heatmap on the map on or off', icon: Layers, group, keywords: 'heatmap hotspot ebene',
    run: async () => {
      const s = await import('./state');
      const on = !getSetting('map.activeLayers').includes(s.HEAT_LAYER);
      s.setMapLayer(s.HEAT_LAYER, on);
      toast('info', on ? tr('Hotspot-Heatmap eingeschaltet', 'Hotspot heatmap switched on') : tr('Hotspot-Heatmap ausgeschaltet', 'Hotspot heatmap switched off'));
    },
  },
] satisfies CommandDef[];
