/** Ansicht DATA SOURCES (Anforderung 05.2 und 29): Quellenmanager. */
import { lazy } from 'react';
import { PlugZap } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'sources', de: 'Datenquellen', en: 'Data sources', icon: PlugZap, order: 180, group: 'system',
  layout: 'full', Main: lazy(() => import('./SourcesView')),
}] satisfies ViewDef[];
