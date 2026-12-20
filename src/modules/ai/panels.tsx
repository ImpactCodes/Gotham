/** Panel `ai`: jederzeit erreichbarer Seitenbereich (Strg+Umschalt+A), reagiert auf `ai:ask`. */
import { lazy } from 'react';
import { BrainCircuit } from 'lucide-react';
import type { PanelDef } from '@/core/types';

export default [
  { id: 'ai', de: 'GOTHAM AI', en: 'GOTHAM AI', icon: BrainCircuit, Component: lazy(() => import('./AiPanel')), minHeight: 240 },
] satisfies PanelDef[];
