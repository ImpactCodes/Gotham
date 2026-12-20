/** Ansicht GRAPH (Anforderung 05.2 und 18), Strg+G. Bus `graph:open` lädt Objekte hinein. */
import { lazy } from 'react';
import { Waypoints } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'graph', de: 'Graph', en: 'Graph', icon: Waypoints, order: 110, group: 'intel',
  layout: 'full', Main: lazy(() => import('./GraphView')), shortcut: 'view.graph',
}] satisfies ViewDef[];
