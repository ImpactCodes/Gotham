import { lazy } from 'react';
import { Tv } from 'lucide-react';
import type { PanelDef } from '@/core/types';

export default [
  { id: 'live-tv', de: 'Live-TV', en: 'Live TV', icon: Tv, Component: lazy(() => import('./TvPanel')), minHeight: 150 },
] satisfies PanelDef[];
