/**
 * Stellt beim Start die geöffneten Fälle und den aktiven Fall wieder her. Ohne diesen Dienst geschah das erst beim Öffnen von
 * CASES, OBJECTS, SEARCH oder des Fall-Panels; bis dahin meldete „Zum Fall“ auf der Karte „Kein Fall aktiv“ (U6, Wunsch 3).
 * Läuft in jedem Fenster, weil jedes Fenster seinen eigenen Zustand hat; der Abruf ist eine kleine Datenbankabfrage.
 */
import type { ServiceDef } from '@/core/types';
import { restoreOpenCases } from './open';

const services: ServiceDef[] = [{
  id: 'cases-restore',
  leaderOnly: false,
  start() {
    restoreOpenCases().catch((e) => console.error('Offene Fälle nicht wiederhergestellt', e));
    return () => {};
  },
}];
export default services;
