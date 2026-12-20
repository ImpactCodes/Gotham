/** Panel des Flugradars für das Dashboard: aggregierte Statistik des Kartenausschnitts und Tagesbudget. */
import { lazy } from 'react';
import { BarChart3 } from 'lucide-react';
import type { PanelDef } from '@/core/types';

export default [
  { id: 'aviation-stats', de: 'Luftverkehr', en: 'Air traffic', icon: BarChart3, Component: lazy(() => import('./StatsPanel')), minHeight: 140 },
] satisfies PanelDef[];
