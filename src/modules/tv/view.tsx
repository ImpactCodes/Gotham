import { lazy } from 'react';
import { Tv } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [
  { id: 'tv', de: 'Live-TV', en: 'Live TV', icon: Tv, order: 40, group: 'monitor', layout: 'full', Main: lazy(() => import('./TvView')), shortcut: 'view.tv' },
] satisfies ViewDef[];
