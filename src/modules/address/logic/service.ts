/** Meldet die Adresssuche als Geocoder der Kartensuche an (Einhängepunkt aus L-MAP). Ruft selbst nichts ab. */
import type { ServiceDef } from '@/core/types';
import { registerGeocoder } from '@/modules/map/logic/geocode';
import { mapGeocoder } from './geocode';

export default [
  {
    id: 'address-geocoder',
    leaderOnly: false, // jedes Fenster mit Karte braucht die Ortssuche
    start: () => registerGeocoder(mapGeocoder),
  },
] satisfies ServiceDef[];
