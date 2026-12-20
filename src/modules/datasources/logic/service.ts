/**
 * Aufbewahrungsfristen. Ohne diesen Dienst wachsen gespeicherte Flug- und Schiffspositionen, Ereignisse, Meldungen,
 * Abrufprotokoll und Suchverlauf unbegrenzt. Läuft nur im führenden Fenster, sofort nach dem Start und dann alle sechs
 * Stunden, auch bei minimiertem Fenster. Was gelöscht wird, entscheidet der Kern (`maintenance.prune`): Meldungen und
 * Ereignisse in einem Fall oder als Fundstelle bleiben.
 *
 * Danach entfernt der Dienst Rohdatensätze aus GLEIF und Wikidata sowie aus Übernahmen der Adresssuche (Nominatim, Photon,
 * Geoapify, Overpass, Webcams; FIX7), auf die nichts mehr zeigt und die auch kein Rückgängig,
 * Wiederholen oder Entflechten mehr braucht (`objects/logic/import.ts`, `pruneSourceRecords`).
 *
 * Fristen: `aviation.retentionHours` und `maritime.retentionHours` (begrenzt durch die Frist des Anbieters in den
 * Verlaufsmodulen), `privacy.eventsDays`, `privacy.newsDays`, `privacy.logDays` (Abrufprotokoll und Suchverlauf).
 */
import { bus } from '@/core/bus';
import { rpc } from '@/core/rpc';
import { registerJob } from '@/core/scheduler';
import { getSetting, useSettings } from '@/core/settings';
import type { ServiceDef } from '@/core/types';
import { retentionHours as aviationRetention } from '@/modules/aviation/logic/track';
import { retentionHours as maritimeRetention } from '@/modules/maritime/logic/track';
import { pruneSourceRecords } from '@/modules/objects/logic/import';

export const PRUNE_INTERVAL_SEC = 6 * 3600;

/**
 * Speicherdauer 0 heißt „nichts aufheben“ (die Verlaufsmodule speichern dann nichts). Der Kern lässt eine Tabelle bei 0
 * unberührt; eine Minute löscht stattdessen alles, was älter ist.
 */
const NOTHING_KEPT_HOURS = 1 / 60;
const hours = (h: number) => (Number.isFinite(h) && h > 0 ? h : NOTHING_KEPT_HOURS);
/** Wie der Feeddienst (`news/logic/service.ts`): mindestens ein Tag */
const days = (d: unknown) => Math.max(1, Number.isFinite(Number(d)) ? Number(d) : 1);

export function pruneArgs() {
  return {
    aviationHours: hours(Math.max(aviationRetention('adsblol'), aviationRetention('opensky'))),
    maritimeHours: hours(maritimeRetention('digitraffic')),
    eventsDays: days(getSetting('privacy.eventsDays')),
    newsDays: days(getSetting('privacy.newsDays')),
    logDays: days(getSetting('privacy.logDays')),
  };
}

/** Tabellen, deren Inhalt Ansichten zeigen; `http_cache` gehört nicht dazu */
const VISIBLE = new Set(['aviation_records', 'maritime_records', 'events', 'news_articles', 'source_log', 'search_history']);

/**
 * Löscht nach den aktuellen Fristen, räumt verwaiste Rohdatensätze auf und meldet, aus welchen Tabellen etwas
 * verschwand (`source_records` nur, wenn etwas entfernt wurde). Scheitert das Aufräumen, gelten die Fristen trotzdem.
 */
export async function pruneNow(): Promise<Record<string, number>> {
  const { deleted } = await rpc('maintenance.prune', pruneArgs());
  for (const [table, n] of Object.entries(deleted)) if (n > 0 && VISIBLE.has(table)) bus.emit('data:changed', { table });
  try {
    const records = await pruneSourceRecords();
    if (records > 0) return { ...deleted, source_records: (deleted.source_records ?? 0) + records };
  } catch (e) {
    console.error('Wartung: verwaiste Rohdatensätze nicht aufgeräumt', e);
  }
  return deleted;
}

const services: ServiceDef[] = [{
  id: 'datasources-retention',
  leaderOnly: true,
  start: () => registerJob({
    id: 'maintenance:prune',
    intervalSec: () => PRUNE_INTERVAL_SEC,
    // vor dem Laden gälten die Standardfristen und könnten länger Gewünschtes löschen
    when: () => useSettings.getState().loaded,
    background: true,
    run: pruneNow,
  }),
}];
export default services;
