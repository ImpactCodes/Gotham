/** Ansicht ADDRESS (Anforderung 16) in der Hauptleiste direkt nach GLOBAL SEARCH (Wunsch des Nutzers, U18): Weltkarte links, Suche rechts. */
import { lazy } from 'react';
import { MapPinned } from 'lucide-react';
import type { ViewDef } from '@/core/types';

export default [{
  id: 'address', de: 'Adresse und Umgebung', en: 'Address and nearby', icon: MapPinned, order: 310, group: 'intel',
  layout: 'map', Side: lazy(() => import('./AddressSide')),
}] satisfies ViewDef[];
