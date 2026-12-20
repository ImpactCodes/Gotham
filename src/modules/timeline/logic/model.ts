import type { Row } from '@/core/contracts';

/** Woher die Position auf der Zeitachse stammt. Die Abrufzeit ist nie eine Position: Sie sagt nicht, wann etwas geschah. */
export type TimeBasis = 'event' | 'published';
export type EntryKind = 'event' | 'article' | 'claim' | 'relationship' | 'case_item';

export interface TimelineEntry {
  /** `${kind}:${refId}` */
  id: string; kind: EntryKind; refId: string;
  title: string;
  /** Spur, z. B. `layer:seismic`, `news:politics`, `case:relationship` */
  lane: string;
  /** Position auf der Achse; null = keine Ereignis- oder Veröffentlichungszeit bekannt */
  at: number | null;
  basis: TimeBasis | null;
  /** Ende eines Gültigkeitszeitraums */
  until: number | null;
  eventTime: number | null; publishedAt: number | null; fetchedAt: number | null;
  severity: number;
  url: string | null; country: string | null; lat: number | null; lon: number | null;
  /** gleiche Herkunft = gleicher Schlüssel (syndizierte Meldungen) */
  originKey: string | null;
  inCase: boolean;
  row: Row;
}
export type PlacedEntry = TimelineEntry & { at: number; basis: TimeBasis };

/** Verdichteter Eintrag einer Spur. `count` = 1: einzelner Eintrag am genauen Zeitpunkt. */
export interface Mark {
  from: number; to: number; at: number;
  count: number;
  /** Anzahl ohne gleichlautende Meldungen derselben Herkunft */
  independent: number;
  severity: number;
  entries: PlacedEntry[];
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function entry(kind: EntryKind, refId: string, title: string, lane: string, row: Row, times: {
  eventTime?: unknown; publishedAt?: unknown; fetchedAt?: unknown; until?: unknown;
}): TimelineEntry {
  const eventTime = num(times.eventTime);
  const publishedAt = num(times.publishedAt);
  return {
    id: `${kind}:${refId}`, kind, refId, title, lane, row,
    at: eventTime ?? publishedAt,
    basis: eventTime != null ? 'event' : publishedAt != null ? 'published' : null,
    until: num(times.until),
    eventTime, publishedAt, fetchedAt: num(times.fetchedAt),
    severity: num(row.severity) ?? 0,
    url: row.url ?? null, country: row.country ?? null, lat: num(row.lat), lon: num(row.lon),
    originKey: row.cluster_id ?? row.group_key ?? null,
    inCase: false,
  };
}

export const eventEntry = (r: Row) =>
  entry('event', r.id, r.title, `layer:${r.layer_id}`, r, { eventTime: r.event_time, publishedAt: r.published_at, fetchedAt: r.fetched_at });
export const articleEntry = (r: Row) =>
  entry('article', r.id, r.title, `news:${r.category}`, r, { publishedAt: r.published_at, fetchedAt: r.fetched_at });
export const claimEntry = (r: Row) =>
  entry('claim', r.id, [r.predicate, r.value].filter(Boolean).join(': '), 'case:claim', r, { eventTime: r.valid_from ?? r.valid_to, until: r.valid_to });
export const relationEntry = (r: Row, title: string) =>
  entry('relationship', r.id, title, 'case:relationship', r, { eventTime: r.valid_from ?? r.valid_to, until: r.valid_to });
/** Fallobjekt ohne eigene Zeit. Das Hinzufügen zum Fall ist kein Ereigniszeitpunkt. */
export const caseItemEntry = (r: Row) => entry('case_item', r.id, r.label, `case:${r.kind}`, r, {});

export const isPlaced = (e: TimelineEntry): e is PlacedEntry => e.at != null;

/** Fasst Einträge in `bins` gleich breite Abschnitte zusammen. Beim Zoomen mit dem neuen Ausschnitt erneut aufrufen. */
export function condense(entries: PlacedEntry[], from: number, to: number, bins: number): Mark[] {
  const count = Math.max(1, Math.floor(bins));
  const width = (to - from) / count;
  if (!(width > 0)) return [];
  const byBin = new Map<number, PlacedEntry[]>();
  for (const e of entries) {
    if (e.at < from || e.at >= to) continue;
    const bin = Math.min(count - 1, Math.floor((e.at - from) / width));
    const list = byBin.get(bin);
    if (list) list.push(e);
    else byBin.set(bin, [e]);
  }
  return [...byBin].sort(([a], [b]) => a - b).map(([bin, list]) => {
    list.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
    const start = from + bin * width;
    return {
      from: start, to: start + width, at: list.length === 1 ? list[0].at : start + width / 2,
      count: list.length,
      independent: new Set(list.map((e) => e.originKey ?? e.id)).size,
      severity: Math.max(...list.map((e) => e.severity)),
      entries: list,
    };
  });
}
