/** Ansicht DEUTSCHLAND (Anforderung 05.2, 07.7, Layout GERMANY aus 30): Deutschlandkarte mit den deutschen Ebenen, rechts Lage, Verkehr, Nachrichten, Medien. */
import { lazy } from 'react';
import { Flag } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'germany', de: 'Deutschland', en: 'Germany', icon: Flag, order: 10, group: 'monitor', layout: 'map',
  Side: lazy(() => import('./GermanySide')),
  onEnter: () => { void import('./state').then((m) => m.enterGermanyView()); },
}] satisfies ViewDef[];
