/** Panel `document`: zuletzt geänderte Dokumente und Ablagefläche; über „Bereiche“ ins Dashboard holen. */
import { lazy } from 'react';
import { FileText } from 'lucide-react';
import type { PanelDef } from '@/core/types';

export default [
  { id: 'document', de: 'Dokumente', en: 'Documents', icon: FileText, Component: lazy(() => import('./DocumentPanel')), minHeight: 140 },
] satisfies PanelDef[];
