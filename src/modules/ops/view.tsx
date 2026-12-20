/**
 * Ansicht OPERATIONS (Anforderung 30). Im Hauptfenster die Übersicht (Layout, Monitor, Anpassung, Start), im
 * Operations-Fenster `?window=ops:<layout>` der Vollbildmodus selbst.
 */
import { lazy } from 'react';
import { MonitorPlay } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'ops', de: 'Operations Mode', en: 'Operations', icon: MonitorPlay, order: 200, group: 'monitor',
  layout: 'full', Main: lazy(() => import('./OpsEntry')),
}] satisfies ViewDef[];
