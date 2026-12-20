/**
 * Fenster `conflict` (Konfliktakte). Öffnen: `openWindow('conflict', { id })` mit `wikidata:Q…` oder `ucdp:<id>`; die Karte
 * öffnet es für die Ebene „Konfliktzonen“ (`LayerDef.inspector`) mit `{ item }`.
 */
import { lazy } from 'react';
import { Swords } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { WindowDef } from '@/core/types';

export default [
  {
    kind: 'conflict', width: 560, height: 680, icon: Swords, Component: lazy(() => import('./ConflictWindow')),
    title: (props: { item?: { title?: unknown } } | null) => (typeof props?.item?.title === 'string' && props.item.title ? props.item.title : tr('Konfliktakte', 'Conflict file')),
  },
] satisfies WindowDef[];
