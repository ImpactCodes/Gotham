/**
 * Dienst `ops.watch`: Im Hauptfenster verfolgt er das Operations-Fenster und stellt den Stand vor dem Start wieder her, wenn es
 * ohne Beenden schließt oder die App während des Operations Mode beendet wurde. Im Operations-Fenster antwortet er dem
 * Hauptfenster schon, während die Oberfläche noch startet. In anderen abgelösten Fenstern tut er nichts.
 */
import type { ServiceDef } from '@/core/types';
import { watchOps } from './link';

export default [{ id: 'ops.watch', leaderOnly: false, start: watchOps }] satisfies ServiceDef[];
