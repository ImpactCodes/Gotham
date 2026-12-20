/**
 * Fenster des Object Explorer.
 * `entity`: die Objektakte. Props `{ id }` mit der Objekt-ID; öffnen mit
 * `openWindow('entity', { id }, { id: `entity:${id}` })`, damit es je Objekt nur ein Fenster gibt.
 */
import { lazy } from 'react';
import { Boxes } from 'lucide-react';
import { tr } from '@/core/i18n';
import type { WindowDef } from '@/core/types';

export default [
  { kind: 'entity', width: 600, height: 620, icon: Boxes, title: () => tr('Objektakte', 'Object file'), Component: lazy(() => import('./ObjectFile')) },
] satisfies WindowDef[];
