/** Ansicht TIMELINE (Anforderung 05.2 und 26). Bus `timeline:open` setzt Zeitraum und Hervorhebung. */
import { lazy } from 'react';
import { ChartGantt } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'timeline', de: 'Zeitleiste', en: 'Timeline', icon: ChartGantt, order: 120, group: 'intel',
  layout: 'full', Main: lazy(() => import('./TimelineView')),
}] satisfies ViewDef[];
