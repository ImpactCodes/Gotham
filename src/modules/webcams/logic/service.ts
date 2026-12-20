/** Prüft YouTube-Kameras beim Start und danach alle sechs Stunden. Weitere Fenster lesen aus dem Cache des Kerns. */
import { registerJob } from '@/core/scheduler';
import type { ServiceDef } from '@/core/types';
import { checkYoutubeCameras } from './check';

const services: ServiceDef[] = [{
  id: 'webcams-youtube-check',
  leaderOnly: false,
  start: () => registerJob({ id: 'webcams:youtube-check', sourceId: 'youtube', intervalSec: () => 6 * 3600, run: checkYoutubeCameras }),
}];
export default services;
