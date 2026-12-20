import { lazy } from 'react';
import { LayoutGrid, Video } from 'lucide-react';
import type { PanelDef } from '@/core/types';

export default [
  { id: 'webcams', de: 'Live-Webcams', en: 'Live Webcams', icon: Video, Component: lazy(() => import('./WebcamsPanel')), minHeight: 130 },
  { id: 'camera-wall', de: 'Kamerawand', en: 'Camera Wall', icon: LayoutGrid, Component: lazy(() => import('./WallPanel')), minHeight: 180 },
] satisfies PanelDef[];
