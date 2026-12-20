/**
 * Öffentliche Logik der Watchlists (Anforderung 24) für U10. Komponenten importieren nur von hier.
 *
 *   const wl = await createFromTemplate('storms-north-de');       // eine der acht Vorlagen (`WATCHLIST_TEMPLATES`), keine ist von selbst aktiv
 *   const wl2 = await saveWatchlist({ name, include, exclude, regions, sources, windowHours, intervalSec, priority, notify, aiBriefing, enabled });
 *   const run = await runWatchlist(wl.id);                        // { diff: { new, changed, removed, duplicates }, alerts, matched, scanned, truncated }
 *   const alerts = await listAlerts({ watchlistId: wl.id, unread: true });
 *   explain(alerts[0]).lines                                      // welches Stichwort wo, welche Meldung/Quelle, Region, warum nicht ausgeschlossen, was neu ist
 *   await requestBriefing(wl);                                    // optionales KI-Briefing: öffnet GOTHAM AI, gesendet wird erst nach Bestätigung
 *
 * Schreibweise der Bedingungen: siehe `Watchlist` in `types.ts` (Stichwörter mit `*`, `"Wortfolge"`, `A + B`; Regionen `DE`, `DE-SH`,
 * `bbox:W,S,O,N`, Vorauswahl `REGION_PRESETS`; Quellen `kind:`, `feed:`, `source:`, `publisher:`, `layer:`, `category:`, `severity:`).
 * `validateWatchlist(input)` liefert lesbare Fehler; `saveWatchlist` wirft `WatchlistInvalid` mit `problems`.
 * Der Hintergrunddienst (`service.ts`) läuft nur im führenden Fenster und nutzt das Intervall jeder Watchlist.
 * Benachrichtigungen sind gedrosselt (`notify.ts`): Sammelmeldung ab mehr als 3 Treffern eines Laufs, höchstens 6 je Stunde,
 * Ruhezeit `watchlists.quietHours`; abschaltbar global (`notifications.watchlists`) und je Watchlist (`notify`).
 */
export type {
  AlertExplanation, AlertRow, ChangeKind, KeywordHit, RegionHit, RunResult, StoryRef, StoryState, Watchlist, WatchlistInput, WatchPriority, WatchState,
} from './types';
export { PRIORITIES, PRIORITY_LABEL } from './types';
export { runWatchlist, MAX_ARTICLES, MAX_EVENTS, INDEPENDENT_STEPS, type RunOptions } from './run';
export { explain, parseExplanation, type Explained } from './explain';
export {
  saveWatchlist, listWatchlists, getWatchlist, deleteWatchlist, listAlerts, countUnread, markRead, validateWatchlist, WatchlistInvalid,
  MIN_INTERVAL_SEC, MAX_WINDOW_HOURS, type AlertQuery,
} from './store';
export { WATCHLIST_TEMPLATES, templateById, createFromTemplate, type WatchlistTemplate } from './templates';
export { STATES, REGION_PRESETS, parseRegion, type RegionSpec } from './regions';
export { parseTerm, termProblems } from './match';
export { parseSources } from './filters';
export { NotificationThrottle, inQuietHours, throttleConfig, THROTTLE_DEFAULTS, type QuietHours, type ThrottleConfig } from './notify';
export { watchlistNotifier } from './notifier';
export { requestBriefing, briefingPrompt, setBriefingHandler, type BriefingHandler } from './briefing';
