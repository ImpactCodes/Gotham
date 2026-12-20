/** Ansicht GOTHAM AI (Anforderung 05.2 und 23.3): eigener Arbeitsbereich. */
import { lazy } from 'react';
import { BrainCircuit } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'ai', de: 'GOTHAM AI', en: 'GOTHAM AI', icon: BrainCircuit, order: 160, group: 'intel',
  layout: 'full', Main: lazy(() => import('./AiView')),
}] satisfies ViewDef[];
