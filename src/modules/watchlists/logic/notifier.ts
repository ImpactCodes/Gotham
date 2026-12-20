/** Die eine Drosselung der App (Zustand über alle Läufe und Watchlists eines Fensters). */
import { notify } from '@/core/actions';
import { NotificationThrottle, throttleConfig } from './notify';

let instance: NotificationThrottle | null = null;

/** Gemeinsame Drosselung; meldet über `notify` (Desktop-Meldung, ohne Hülle oder Berechtigung als Hinweis in der App). */
export function watchlistNotifier(): NotificationThrottle {
  instance ??= new NotificationThrottle(throttleConfig, (n) => notify(n.title, n.body));
  return instance;
}
/** Nur für Tests: eigene Drosselung einsetzen oder zurücksetzen */
export function setWatchlistNotifier(t: NotificationThrottle | null): void { instance = t; }
