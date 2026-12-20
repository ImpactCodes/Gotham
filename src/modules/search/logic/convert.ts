/** Suchergebnisse als Tabelle, Karte, Graph und Zeitleiste öffnen (Anforderung 17). */
import { showOnMap } from '@/core/actions';
import { bus } from '@/core/bus';
import type { Row, SearchHit } from '@/core/contracts';
import { toCsv } from '@/core/export';
import { tr } from '@/core/i18n';
import type { Bi, GeoItem } from '@/core/types';
import type { PlacedEntry, TimelineEntry } from '@/modules/timeline/logic/model';
import { DATE_LABEL, KIND_LABEL } from './run';
import { plainSnippet } from './syntax';

/** Ebenenkennung der Ergebnispunkte auf der Karte */
export const SEARCH_LAYER_ID = 'search-results';

const located = (h: SearchHit) => typeof h.lat === 'number' && typeof h.lon === 'number' && Number.isFinite(h.lat) && Number.isFinite(h.lon);

/**
 * Treffer mit Koordinaten als Kartenobjekte. `withoutPlace` zählt die übrigen: Sie fehlen auf der Karte, nicht in den Treffern.
 * Ereignisse behalten ihre Kennung, damit die Karte sie als dasselbe Objekt wie in der Ebene erkennt.
 */
export function toGeoItems(hits: SearchHit[], now = Date.now()): { items: GeoItem[]; withoutPlace: number } {
  const items = hits.filter(located).map((h): GeoItem => ({
    id: h.kind === 'event' ? h.refId : `search:${h.kind}:${h.refId}`,
    layerId: SEARCH_LAYER_ID,
    lat: h.lat as number, lon: h.lon as number,
    title: h.title,
    summary: plainSnippet(h.snippet ?? '') || undefined,
    category: h.kind,
    // nur echte Ereignis- und Veröffentlichungszeiten; „geändert am“ ist keine Zeit des Geschehens
    eventTime: h.atKind === 'event' && h.at != null ? h.at : undefined,
    publishedAt: h.atKind === 'published' && h.at != null ? h.at : undefined,
    fetchedAt: now,
    country: h.country ?? undefined, region: h.place ?? undefined,
    sourceId: h.kind === 'event' && h.source ? h.source : 'gotham-search',
    sourceName: h.source ?? tr('GOTHAM-Suche', 'GOTHAM search'),
    props: { kind: h.kind, refId: h.refId, type: h.type, matchedIn: h.matchedIn, suggestion: h.fuzzy, at: h.at, atKind: h.atKind },
  }));
  return { items, withoutPlace: hits.length - items.length };
}

/** Zeigt die Treffer auf der Karte. Liefert, wie viele einen Ort haben und wie viele nicht. */
export function openOnMap(hits: SearchHit[], title?: string): { shown: number; withoutPlace: number } {
  const { items, withoutPlace } = toGeoItems(hits);
  showOnMap(items, title ?? tr('Suchergebnisse', 'Search results'));
  return { shown: items.length, withoutPlace };
}

/** Objekte unter den Treffern als Startknoten des Graphen. `other` zählt Treffer, die keine Objekte sind. */
export function toGraphInput(hits: SearchHit[]): { entityIds: string[]; other: number } {
  const entityIds = [...new Set(hits.filter((h) => h.kind === 'entity').map((h) => h.refId))];
  return { entityIds, other: hits.filter((h) => h.kind !== 'entity').length };
}

/** Öffnet die Objekte der Treffer im Graphen. false = kein Objekt unter den Treffern. */
export function openAsGraph(hits: SearchHit[], title?: string): boolean {
  const { entityIds } = toGraphInput(hits);
  if (!entityIds.length) return false;
  bus.emit('graph:open', { entityIds, expand: false, title });
  return true;
}

export interface TimelineInput {
  /** Einträge mit Ereignis- oder Veröffentlichungszeit */
  entries: PlacedEntry[];
  /** Ereignisse und Nachrichten ohne solche Zeit (z. B. nur Abrufzeit bekannt): eigene Liste, nicht auf der Achse */
  undated: TimelineEntry[];
  /** Treffer anderer Art (Objekte, Dokumente, Fälle …): Ihr Datum ist eine Bearbeitungszeit und gehört nicht auf die Achse */
  other: number;
  range: { from: number; to: number } | null;
}

/** Ereignisse und Nachrichten unter den Treffern als Einträge der Zeitleiste (`TimelineEntry` aus dem Timeline-Modul). */
export function toTimelineInput(hits: SearchHit[]): TimelineInput {
  const entries: PlacedEntry[] = [];
  const undated: TimelineEntry[] = [];
  let other = 0;
  for (const h of hits) {
    if (h.kind !== 'event' && h.kind !== 'article') { other++; continue; }
    const eventTime = h.atKind === 'event' ? h.at : null;
    const publishedAt = h.atKind === 'published' ? h.at : null;
    const at = eventTime ?? publishedAt;
    const entry: TimelineEntry = {
      id: `${h.kind}:${h.refId}`, kind: h.kind, refId: h.refId, title: h.title,
      lane: `search:${h.kind}`,
      at, basis: eventTime != null ? 'event' : publishedAt != null ? 'published' : null,
      until: null, eventTime, publishedAt,
      // „zuerst abgerufen“ ist eine Abrufzeit und bestimmt keine Position
      fetchedAt: h.atKind === 'seen' ? h.at : null,
      severity: 0, url: null, country: h.country, lat: h.lat, lon: h.lon,
      originKey: null, inCase: false, row: h as unknown as Row,
    };
    if (entry.at != null && entry.basis != null) entries.push(entry as PlacedEntry);
    else undated.push(entry);
  }
  entries.sort((a, b) => a.at - b.at);
  const range = entries.length ? { from: entries[0].at, to: entries[entries.length - 1].at + 1 } : null;
  return { entries, undated, other, range };
}

export interface TableColumn { id: string; label: Bi }
export const TABLE_COLUMNS: TableColumn[] = [
  { id: 'title', label: { de: 'Titel', en: 'Title' } },
  { id: 'kind', label: { de: 'Art', en: 'Kind' } },
  { id: 'type', label: { de: 'Typ', en: 'Type' } },
  { id: 'source', label: { de: 'Quelle', en: 'Source' } },
  { id: 'country', label: { de: 'Land', en: 'Country' } },
  { id: 'place', label: { de: 'Ort', en: 'Place' } },
  { id: 'at', label: { de: 'Datum', en: 'Date' } },
  { id: 'atKind', label: { de: 'Bedeutung des Datums', en: 'Meaning of the date' } },
  { id: 'match', label: { de: 'Fundart', en: 'Match' } },
  { id: 'snippet', label: { de: 'Fundstelle', en: 'Passage' } },
  { id: 'lat', label: { de: 'Breite', en: 'Latitude' } },
  { id: 'lon', label: { de: 'Länge', en: 'Longitude' } },
  { id: 'refId', label: { de: 'Kennung', en: 'Id' } },
];

/** Wie der Treffer zustande kam, als Text für Tabelle und Export */
export const matchLabel = (h: SearchHit): Bi =>
  h.fuzzy ? { de: 'Vorschlag (unscharf)', en: 'Suggestion (fuzzy)' }
    : h.matchedIn === 'ai' ? { de: 'KI-Text', en: 'AI text' }
      : { de: 'Originaltext', en: 'Original text' };

/** Treffer als Tabellenzeilen; Vorschläge und KI-Treffer bleiben in der Spalte „Fundart“ erkennbar. */
export function toTable(hits: SearchHit[]): { columns: TableColumn[]; rows: Row[] } {
  const rows = hits.map((h): Row => ({
    title: h.title, kind: tr(KIND_LABEL[h.kind]?.de ?? h.kind, KIND_LABEL[h.kind]?.en ?? h.kind), type: h.type, source: h.source, country: h.country, place: h.place,
    at: h.at == null ? null : new Date(h.at).toISOString(),
    atKind: h.atKind ? tr(DATE_LABEL[h.atKind].de, DATE_LABEL[h.atKind].en) : null,
    match: tr(matchLabel(h).de, matchLabel(h).en),
    snippet: plainSnippet(h.snippet ?? ''), lat: h.lat, lon: h.lon, refId: h.refId,
  }));
  return { columns: TABLE_COLUMNS, rows };
}

/** CSV der Treffer mit Kopfzeile in der Sprache der Oberfläche */
export function tableCsv(hits: SearchHit[]): string {
  const { columns, rows } = toTable(hits);
  const head = (c: TableColumn) => tr(c.label.de, c.label.en);
  return toCsv(rows.map((r) => Object.fromEntries(columns.map((c) => [head(c), r[c.id]]))), { columns: columns.map(head) });
}
