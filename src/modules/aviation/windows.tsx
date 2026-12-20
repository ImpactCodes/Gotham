/**
 * Fenster `aircraft` (Aircraft Inspector). Öffnen: `openWindow('aircraft', { hex })` oder mit dem Kartenobjekt `{ item }`;
 * die Karte tut das für alle Flugzeug-Ebenen (`LayerDef.inspector`).
 */
import { lazy } from 'react';
import { Plane } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { WindowDef } from '@/core/types';
import { getAircraft } from './logic';
import { displayName, hexOf } from './state';

export default [
  {
    kind: 'aircraft', width: 340, height: 560, tone: 'telemetry', icon: Plane, Component: lazy(() => import('./AircraftWindow')),
    title: (props) => {
      const hex = hexOf(props);
      const live = hex ? getAircraft(hex) : null;
      const title = (props as { item?: { title?: unknown } } | null)?.item?.title;
      return live ? displayName(live) : typeof title === 'string' && title ? title : hex ? hex.toUpperCase() : tr('Flugzeug', 'Aircraft');
    },
  },
] satisfies WindowDef[];
