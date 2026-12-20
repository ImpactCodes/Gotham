import { lazy } from 'react';
import { Cctv } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [
  { id: 'cameras', de: 'Live-Kameras', en: 'Live Cameras', icon: Cctv, order: 30, group: 'monitor', layout: 'full', Main: lazy(() => import('./CamerasView')), shortcut: 'view.cameras' },
] satisfies ViewDef[];
