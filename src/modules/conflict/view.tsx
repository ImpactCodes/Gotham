/** Ansicht CONFLICT MONITOR (Anforderung 13): gemeinsame Karte mit Konfliktebenen, rechts Liste, Akte, Hotspots, Proteste. */
import { lazy } from 'react';
import { Swords } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'conflict', de: 'Konfliktmonitor', en: 'Conflict Monitor', icon: Swords, order: 80, group: 'monitor', layout: 'map',
  Side: lazy(() => import('./ConflictSide')), MapOverlay: lazy(() => import('./ConflictOverlay')),
  onEnter: () => { void import('./state').then((m) => m.enterConflictView()); },
}] satisfies ViewDef[];
