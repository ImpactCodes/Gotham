/** Panel `case`: der aktive Fall im Dashboard. Über „Bereiche“ in die rechte Spalte holen. */
import { lazy } from 'react';
import { FolderOpen } from 'lucide-react';
import type { PanelDef } from '@/core/types';

export default [
  { id: 'case', de: 'Aktiver Fall', en: 'Active Case', icon: FolderOpen, Component: lazy(() => import('./CasePanel')), minHeight: 150 },
] satisfies PanelDef[];
