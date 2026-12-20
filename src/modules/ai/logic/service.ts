/**
 * Meldet GOTHAM AI als Bearbeiter für KI-Briefings der Watchlists an (`setBriefingHandler`, Paket L-ANA). Der Start sendet
 * nichts. Die Watchlist ruft den Bearbeiter nur, wenn der Nutzer kostenpflichtige Hintergrundanalysen (`ai.background`) und
 * das Briefing der Watchlist eingeschaltet hat. Auch dann gilt:
 *  - Mit `ai.confirmBeforeSend` (Standard) wird nichts gesendet: GOTHAM AI öffnet sich mit der vorbereiteten Frage, gesendet
 *    wird erst nach Bestätigung im Panel.
 *  - Sonst geht die Frage im Modus FAST ohne Werkzeuge hinaus, nur mit dem Inhalt der Alarme (öffentliche Meldungen), und
 *    nur, wenn Zugang und Budget es zulassen.
 */
import { askAi } from '@/core/actions';
import { getSetting } from '@/core/settings';
import type { ServiceDef } from '@/core/types';
import { setBriefingHandler, type BriefingHandler } from '@/modules/watchlists/logic/briefing';
import { estimate, send } from './chat';

export const briefingHandler: BriefingHandler = async ({ prompt, context }) => {
  if (!getSetting('ai.enabled') || !getSetting('ai.background')) return;
  if (getSetting('ai.confirmBeforeSend')) return askAi(prompt, context);
  const request = { prompt, ctx: context, mode: 'fast' as const, toolAccess: 'none' as const, background: true };
  const est = await estimate(request);
  if (est.blocked) {
    console.warn('KI-Briefing nicht gesendet:', est.blocked.kind, est.blocked.message);
    return;
  }
  // Eigene Inhalte gehen im Hintergrund nie hinaus: dann nur vorbereiten
  if (est.ownContent) return askAi(prompt, context);
  const r = await send({ ...request, confirm: est.scopeHash });
  if (r.status === 'error') console.warn('KI-Briefing fehlgeschlagen:', r.error.kind, r.error.message);
};

const services: ServiceDef[] = [{
  id: 'ai-briefing',
  leaderOnly: false,
  start() {
    setBriefingHandler(briefingHandler);
    return () => setBriefingHandler(null);
  },
}];
export default services;
