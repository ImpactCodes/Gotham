/**
 * `Main` der Ansicht `ops`. Im Operations-Fenster (`?window=ops:<layout>`) das Vollbild, sonst die Übersicht mit Start,
 * Monitorwahl und Anpassung der Layouts. Beide Teile laden erst bei Bedarf.
 */
import { lazy } from 'react';
import { IN_OPS_WINDOW } from './logic';

const OpsScreen = lazy(() => import('./OpsScreen'));
const Launcher = lazy(() => import('./Launcher'));

export default function OpsEntry() {
  return IN_OPS_WINDOW ? <OpsScreen /> : <Launcher />;
}
