/** Panel `address`: Adress- und Umgebungssuche im Dashboard, über „Bereiche“ dazuholen. */
import { lazy } from 'react';
import { MapPinned } from 'lucide-react';
import type { PanelDef } from '@/core/types';

export default [
  { id: 'address', de: 'Adresse und Umgebung', en: 'Address and nearby', icon: MapPinned, Component: lazy(() => import('./AddressPanel')), minHeight: 200 },
] satisfies PanelDef[];
