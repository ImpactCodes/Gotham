/**
 * Ansicht HOTSPOTS (Anforderung 25) im Menü „Mehr“: Weltkarte mit den Hotspot-Ebenen, rechts Liste und Erklärung.
 * Kennung außerhalb der festen Liste aus PLAN Abschnitt 2; die Navigation stellt sie hinter die festen Ansichten.
 */
import { lazy } from 'react';
import { Flame } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'hotspots', de: 'Hotspots', en: 'Hotspots', icon: Flame, order: 330, group: 'intel', nav: 'more',
  layout: 'map', Side: lazy(() => import('./HotspotSide')),
}] satisfies ViewDef[];
