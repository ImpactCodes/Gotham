/** Fenster `about`: Info-Dialog über jeder Ansicht (Anforderung 03.3). */
import { lazy } from 'react';
import { Info } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { WindowDef } from '@/core/types';

export default [{
  kind: 'about', width: 660, height: 640, icon: Info, title: () => tr('Über Palantir GOTHAM', 'About Palantir GOTHAM'),
  Component: lazy(() => import('./AboutWindow')),
}] satisfies WindowDef[];
