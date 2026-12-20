/** Ansicht CASES (Anforderung 05.2 und 20). */
import { lazy } from 'react';
import { FolderOpen } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'cases', de: 'Fälle', en: 'Cases', icon: FolderOpen, order: 130, group: 'intel',
  layout: 'full', Main: lazy(() => import('./CasesView')),
}] satisfies ViewDef[];
