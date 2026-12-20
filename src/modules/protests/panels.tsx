/** Panel `protests`: Proteste, Demonstrationen und Streiks. Erscheint im Dashboard erst, wenn es über „Bereiche“ eingeblendet wird. */
import { lazy } from 'react';
import { Megaphone } from 'lucide-react';
import type { PanelDef } from '@/core/types';

export default [
  { id: 'protests', de: 'Proteste', en: 'Protests', icon: Megaphone, Component: lazy(() => import('./ProtestPanel')), minHeight: 160 },
] satisfies PanelDef[];
