/** Fenster `poi`: Angaben eines Orts aus der Umgebungssuche. Öffnen: `openWindow('poi', { place }, { id: 'poi' })`. */
import { lazy } from 'react';
import { MapPin } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { WindowDef } from '@/core/types';

export default [
  {
    kind: 'poi', width: 400, icon: MapPin, Component: lazy(() => import('./PoiWindow')),
    title: (props) => {
      const p = props as { place?: { name?: string | null }; item?: { title?: string } } | null;
      return p?.place?.name || p?.item?.title || tr('Ort', 'Place');
    },
  },
] satisfies WindowDef[];
