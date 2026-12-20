/** Ansicht MARITIME: gemeinsame Karte mit den Schifffahrts-Ebenen oder die eingebettete VesselFinder-Karte, rechts die Seitenleiste. */
import { lazy } from 'react';
import { Ship } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'maritime', de: 'Schiffsradar', en: 'Maritime', icon: Ship, order: 70, group: 'monitor', layout: 'map', shortcut: 'view.maritime',
  Side: lazy(() => import('./MaritimeSide')), MapOverlay: lazy(() => import('./MaritimeOverlay')),
}] satisfies ViewDef[];
