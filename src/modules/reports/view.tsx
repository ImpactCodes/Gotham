/** Ansicht REPORTS (Anforderung 05.2 und 28): Berichtsgenerator. */
import { lazy } from 'react';
import { BookText } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'reports', de: 'Berichte', en: 'Reports', icon: BookText, order: 170, group: 'intel',
  layout: 'full', Main: lazy(() => import('./ReportsView')),
}] satisfies ViewDef[];
