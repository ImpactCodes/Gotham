/** Fenster der Karte: das allgemeine Objektfenster für Kartenobjekte ohne eigenes Fachfenster. */
import { lazy } from 'react';
import { ScanSearch } from 'lucide-react';
import type { WindowDef } from '@/core/types';

export default [{
  kind: 'geoitem', width: 340, tone: 'telemetry', icon: ScanSearch,
  title: (props: { item?: { title?: unknown } } | null) => (typeof props?.item?.title === 'string' ? props.item.title : ''),
  Component: lazy(() => import('./GeoItemWindow')),
}] satisfies WindowDef[];
