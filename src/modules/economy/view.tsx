/** Ansicht ECONOMY (Anforderung 27) im Menü „Mehr“ (Entscheidung 5 des Nutzers). */
import { lazy } from 'react';
import { ChartLine } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'economy', de: 'Wirtschaft', en: 'Economy', icon: ChartLine, order: 300, group: 'intel', nav: 'more',
  layout: 'full', Main: lazy(() => import('./EconomyView')),
}] satisfies ViewDef[];
