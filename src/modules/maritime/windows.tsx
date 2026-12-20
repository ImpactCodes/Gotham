/**
 * Fenster `vessel` (Vessel Inspector). Öffnen: `openWindow('vessel', { mmsi })` oder mit dem Kartenobjekt `{ item }`;
 * die Karte tut das für alle Schiffs-Ebenen (`LayerDef.inspector`).
 */
import { lazy } from 'react';
import { Ship } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { WindowDef } from '@/core/types';
import { getVessel } from './logic';
import { displayName, mmsiOf } from './state';

export default [
  {
    kind: 'vessel', width: 340, height: 560, tone: 'telemetry', icon: Ship, Component: lazy(() => import('./VesselWindow')),
    title: (props) => {
      const mmsi = mmsiOf(props);
      const live = mmsi ? getVessel(mmsi) : null;
      const title = (props as { item?: { title?: unknown } } | null)?.item?.title;
      return live ? displayName(live) : typeof title === 'string' && title ? title : mmsi ? `MMSI ${mmsi}` : tr('Schiff', 'Vessel');
    },
  },
] satisfies WindowDef[];
