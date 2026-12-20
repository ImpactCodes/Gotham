/** Ansicht WORLD MAP. Ihre `Main`-Komponente ist die Karte, die die Hülle auch im Dashboard und in allen Kartenansichten zeigt. */
import { lazy } from 'react';
import { Map as MapIcon } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'map', de: 'Weltkarte', en: 'World Map', icon: MapIcon, order: 20, group: 'monitor', layout: 'map',
  Main: lazy(() => import('./MapSurface')), shortcut: 'view.map',
}] satisfies ViewDef[];
