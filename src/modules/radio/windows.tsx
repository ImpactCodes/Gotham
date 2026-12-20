/**
 * Fenster `radio` (Weltradio). Öffnet die Karte beim Klick auf einen Sender der Ebene `radio-stations` (`LayerDef.inspector`)
 * mit dem Kartenobjekt `{ item }`; das Panel öffnet es ebenso.
 */
import { lazy } from 'react';
import { RadioTower } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { WindowDef } from '@/core/types';

export default [
  {
    kind: 'radio', width: 340, icon: RadioTower, Component: lazy(() => import('./RadioWindow')),
    title: (props) => {
      const title = (props as { item?: { title?: unknown } } | null)?.item?.title;
      return typeof title === 'string' && title ? title : tr('Weltradio', 'World radio');
    },
  },
] satisfies WindowDef[];
