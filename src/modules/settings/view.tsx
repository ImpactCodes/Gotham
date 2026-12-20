/** Ansicht SETTINGS (Anforderung 05.2 und 36). */
import { lazy } from 'react';
import { Settings } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'settings', de: 'Einstellungen', en: 'Settings', icon: Settings, order: 190, group: 'system',
  layout: 'full', Main: lazy(() => import('./SettingsView')),
}] satisfies ViewDef[];
