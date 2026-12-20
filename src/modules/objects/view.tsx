/** Ansicht OBJECT EXPLORER (Anforderung 05.2, 19 und 22). */
import { lazy } from 'react';
import { Boxes } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'objects', de: 'Object Explorer', en: 'Object Explorer', icon: Boxes, order: 100, group: 'intel',
  layout: 'full', Main: lazy(() => import('./ObjectsView')),
}] satisfies ViewDef[];
