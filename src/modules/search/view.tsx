/** Ansicht GLOBAL SEARCH (Anforderung 05.2 und 17). */
import { lazy } from 'react';
import { Search } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'search', de: 'Globale Suche', en: 'Global Search', icon: Search, order: 90, group: 'intel',
  layout: 'full', Main: lazy(() => import('./SearchView')), shortcut: 'search.global',
}] satisfies ViewDef[];
