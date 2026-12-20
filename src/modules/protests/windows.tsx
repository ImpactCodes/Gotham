/**
 * Fenster `protest` (Protest-Popup nach Anforderung 12). Die Karte öffnet es für die drei Protest-Ebenen
 * (`LayerDef.inspector`) mit `{ item }`; Listen übergeben `{ groupId, group }`.
 */
import { lazy } from 'react';
import { Megaphone } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { WindowDef } from '@/core/types';

const titleOf = (props: { group?: { title?: unknown }; item?: { title?: unknown } } | null) => {
  const title = props?.group?.title ?? props?.item?.title;
  return typeof title === 'string' && title ? title : tr('Protest', 'Protest');
};

export default [
  { kind: 'protest', width: 400, height: 620, tone: 'telemetry', icon: Megaphone, title: titleOf, Component: lazy(() => import('./ProtestWindow')) },
] satisfies WindowDef[];
