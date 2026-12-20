/** Panel `radio` (Weltradio) für Dashboard und Ansichtsauswahl. */
import { lazy } from 'react';
import { RadioTower } from 'lucide-react';
import type { PanelDef } from '@/core/types';

export default [
  { id: 'radio', de: 'Weltradio', en: 'World radio', icon: RadioTower, Component: lazy(() => import('./RadioPanel')), minHeight: 170 },
] satisfies PanelDef[];
