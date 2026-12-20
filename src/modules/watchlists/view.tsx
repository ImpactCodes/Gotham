/** Ansicht WATCHLISTS (Anforderung 24) im Menü „Mehr“. */
import { lazy } from 'react';
import { ListChecks } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'watchlists', de: 'Watchlists', en: 'Watchlists', icon: ListChecks, order: 320, group: 'intel', nav: 'more',
  layout: 'full', Main: lazy(() => import('./WatchlistsView')),
}] satisfies ViewDef[];
