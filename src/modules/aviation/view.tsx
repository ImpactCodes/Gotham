/** Ansicht AIR TRAFFIC: gemeinsame Karte mit den Luftfahrt-Ebenen, rechts die Seitenleiste des Flugradars. */
import { lazy } from 'react';
import { Plane } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'aviation', de: 'Flugradar', en: 'Air Traffic', icon: Plane, order: 60, group: 'monitor', layout: 'map', shortcut: 'view.aviation',
  Side: lazy(() => import('./AviationSide')), MapOverlay: lazy(() => import('./AviationOverlay')),
}] satisfies ViewDef[];
