/** Befehle der Proteste für die Palette. */
import { Megaphone, RefreshCw } from 'lucide-react';
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { getSetting, setSetting } from '@/core/settings';
import { openView, toast } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Proteste', en: 'Protests' };
const LAYERS = ['protest-reports', 'demo-announcements', 'strikes'];

export default [
  {
    id: 'protests.panel', de: 'Panel „Proteste“ im Dashboard zeigen', en: 'Show the “Protests” panel in the dashboard', icon: Megaphone, group,
    keywords: 'proteste demonstrationen streiks versammlungen protests panel',
    run: () => { openView('global'); bus.emit('panel:focus', { panelId: 'protests' }); },
  },
  {
    id: 'protests.layers', de: 'Protest-Ebenen der Karte ein- oder ausschalten', en: 'Switch protest map layers on or off', icon: Megaphone, group,
    keywords: 'proteste karte ebenen demonstrationen streiks',
    run: () => {
      const active = getSetting('map.activeLayers');
      const on = !LAYERS.every((id) => active.includes(id));
      setSetting('map.activeLayers', on ? [...new Set([...active, ...LAYERS])] : active.filter((id) => !LAYERS.includes(id)));
      toast('info', on ? tr('Protest-Ebenen eingeschaltet', 'Protest layers switched on') : tr('Protest-Ebenen ausgeschaltet', 'Protest layers switched off'));
    },
  },
  {
    id: 'protests.reload', de: 'Proteste neu laden', en: 'Reload protests', icon: RefreshCw, group, keywords: 'aktualisieren gdelt versammlungen',
    run: async () => { const s = await import('./state'); await s.loadProtests(s.useProtestFilters.getState().range); },
  },
] satisfies CommandDef[];
