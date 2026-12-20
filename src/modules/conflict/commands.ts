/** Befehle des Konfliktmonitors für die Palette. Die Funktionen werden erst beim Ausführen geladen. */
import { Flame, Megaphone, RefreshCw, Swords } from 'lucide-react';
import { openView } from '@/core/store';
import type { CommandDef } from '@/core/types';

const group = { de: 'Konfliktmonitor', en: 'Conflict monitor' };
const state = () => import('./state');

export default [
  {
    id: 'conflict.open', de: 'Konfliktmonitor öffnen', en: 'Open conflict monitor', icon: Swords, group, keywords: 'konflikte krieg ucdp lage conflicts war',
    run: async () => { (await state()).setConflictTab('list'); openView('conflict'); },
  },
  {
    id: 'conflict.hotspots', de: 'Hotspots zeigen (Aufmerksamkeit und Gefahrenlage)', en: 'Show hotspots (attention and hazard)', icon: Flame, group, keywords: 'hotspots heatmap aufmerksamkeit gefahr',
    run: async () => { (await state()).setConflictTab('hotspots'); openView('conflict'); },
  },
  {
    id: 'conflict.protests', de: 'Proteste im Konfliktmonitor zeigen', en: 'Show protests in the conflict monitor', icon: Megaphone, group, keywords: 'proteste demonstrationen streiks protests strikes',
    run: async () => { (await state()).setConflictTab('protests'); openView('conflict'); },
  },
  {
    id: 'conflict.reload', de: 'Konfliktliste neu laden', en: 'Reload conflict list', icon: RefreshCw, group, keywords: 'aktualisieren wikidata ucdp',
    run: async () => (await state()).loadConflictList(true),
  },
] satisfies CommandDef[];
