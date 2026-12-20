/** Ansicht NEWSROOM (Anforderung 05.2 und 11). */
import { lazy } from 'react';
import { Newspaper } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'news', de: 'Newsroom', en: 'Newsroom', icon: Newspaper, order: 70, group: 'monitor',
  layout: 'full', Main: lazy(() => import('./Newsroom')),
}] satisfies ViewDef[];
