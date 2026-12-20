/** Panel des Schiffsradars für das Dashboard: Häfen im Kartenausschnitt (IMF PortWatch). */
import { lazy } from 'react';
import { Anchor } from 'lucide-react';
import type { PanelDef } from '@/core/types';

export default [
  { id: 'ports', de: 'Häfen', en: 'Ports', icon: Anchor, Component: lazy(() => import('./PortsPanel')), minHeight: 140 },
] satisfies PanelDef[];
