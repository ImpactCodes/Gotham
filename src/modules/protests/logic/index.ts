/**
 * Öffentliche Logik des Protest-Monitors (Anforderung 12, Abnahmekriterium 13). Komponenten importieren nur von hier.
 *
 *   const o = await groupProtests({ from: Date.now() - 86_400_000, to: Date.now() + 7 * 86_400_000 });
 *   o.groups      // Gruppen nach Tag, Ort und Thema, neueste zuerst
 *   o.sources     // Zustand je Quelle: ok | empty (keine Treffer) | error (Abruf fehlgeschlagen) | blocked | missing_secret | disabled | skipped
 *   o.totals      // Gruppen, Einträge, Artikel, Veranstaltungen, je Status, ohne Kartenpunkt
 *
 * Protest-Fenster (Popup, Megafon-Symbol): Ein Kartenobjekt der Ebenen `protest-reports`, `demo-announcements` oder
 * `strikes` trägt in `props` bereits alles für das Popup: `groupId`, `statusLabel`, `statusReason`, `entries` (Anzahl der
 * Einträge), `events` ({ count, exact, basis }), `articleCount`, `reportedArticles` (Schätzung GDELT), `origins`,
 * `precision`, `official` und `group` (Gruppe ohne Rohzeilen, mit bis zu 25 Artikeln). Vollständig mit Einträgen:
 * `await protestGroup(props.groupId)`. Für GOTHAM AI: `protestBrief(group)` (nur Fakten mit Quellen, kein Fließtext).
 *
 * Felder je Gruppe (`ProtestGroup`): Land und Region (`countryName`, `region`, `area.label`), Datum und Uhrzeit
 * (`start`, `end`, `day`), Kurzbeschreibung (`title`), Bestätigungsstatus (`status`, `statusReason`, `STATUS_LABEL`),
 * zugehörige Artikel (`articles`), letzte Aktualisierung (`updatedAt`), Quellen (`sources` mit Lizenz und Art).
 * Artikelzahl (`articleCount`) und Zahl der Veranstaltungen (`events.count`) sind getrennt; amtliche Zahlen sind
 * `events.exact`, aus Medien geschätzte nicht.
 *
 * Teilnehmer werden nie identifiziert: Kein Eintrag enthält Personennamen aus den Quelldaten.
 */
export type { ArticleRef, PlacePrecision, ProtestGroup, ProtestOverview, ProtestRange, ProtestRecord, ProtestStatus, RecordOrigin } from './types';
export { STATUS_LABEL } from './types';
export { KIND_LABEL, ACTOR_TYPE_LABEL, protestKind, protestPurpose, type ProtestFamily, type ProtestKind } from './gdelt';
export { groupProtests, protestGroup, cachedGroup, announceDays, layerOf, groupItem, PROTEST_LAYERS, type ProtestLayerId } from './load';
export { groupRecords } from './group';
export { countOrigins, publisherKey } from './origins';
export { protestBrief } from './brief';
export { KIND_LABEL as DATA_KIND_LABEL, type FetchStatus, type SourceRef } from '@/modules/conflict/logic/shared';
