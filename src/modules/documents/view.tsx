/** Ansicht DOCUMENTS (Anforderung 05.2 und 21). */
import { lazy } from 'react';
import { FileText } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'documents', de: 'Dokumente', en: 'Documents', icon: FileText, order: 140, group: 'intel',
  layout: 'full', Main: lazy(() => import('./DocumentsView')),
}] satisfies ViewDef[];
