/**
 * Laden der Protest-Einträge aus allen Quellen, Gruppierung für einen Zeitraum und die Ladefunktionen der drei
 * Protest-Ebenen. Jede Quelle scheitert für sich; ihr Zustand steht in `sources` („Abruf fehlgeschlagen“ getrennt von
 * „keine Treffer“). Zeiträume vor dem Lesefenster der Quellen kommen aus dem lokalen Verlauf (`events`).
 */
import { db } from '@/core/db';
import type { Row } from '@/core/contracts';
import { countryToIso2 } from '@/core/parse';
import { getCustom } from '@/core/settings';
import { rpc } from '@/core/rpc';
import { isAbort } from '@/core/source';
import type { GeoItem, LayerContext, Severity } from '@/core/types';
import { fetchBerlinAssemblies } from '@/sources/assemblies.source';
import { fetchAcled } from '@/sources/conflict.source';
import { fetchGdeltGkg, gdeltLagNote, gdeltWindow, gdeltWindowHours } from '@/sources/gdelt.source';
import { failedStatus, okStatus, retireLater, skippedStatus, statusError, type FetchStatus, type Retirement } from '@/modules/conflict/logic/shared';
import { feedById, type ArticleRow } from '@/modules/news/logic';
import { groupRecords } from './group';
import { acledRecord, berlinRecord, gdeltRecord, gkgRecord, newsRecord } from './records';
import { STATUS_LABEL, type ProtestGroup, type ProtestOverview, type ProtestRange, type ProtestRecord, type ProtestStatus } from './types';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Tage im Voraus, für die angemeldete Versammlungen gezeigt werden (Einstellung `protests.announceDays`) */
export const announceDays = () => Math.min(60, Math.max(1, Math.round(getCustom<number>('protests.announceDays', 14))));
/** Wie weit Nachrichtenmeldungen zurückreichen (Stunden) */
const NEWS_HOURS = 48;

export interface LoadedRecords {
  records: ProtestRecord[];
  sources: FetchStatus[];
  /** Kennungen der aktuellen amtlichen Liste, wenn sie frisch und vollständig ankam; sonst null */
  officialIds: Set<string> | null;
  fetchedAt: number;
  stale: boolean;
}

const overlaps = (r: ProtestRecord, range: ProtestRange) => {
  const start = r.start ?? r.publishedAt ?? r.fetchedAt;
  const end = r.end ?? start;
  return start <= range.to && end >= range.from;
};

/** Liest alle Quellen für den Zeitraum. Wirft nie wegen einer einzelnen Quelle, nur bei Abbruch. */
export async function loadRecords(range: ProtestRange, opts: { signal?: AbortSignal; now?: number } = {}): Promise<LoadedRecords> {
  const now = opts.now ?? Date.now();
  const { signal } = opts;
  const records: ProtestRecord[] = [];
  const sources: FetchStatus[] = [];
  let officialIds: Set<string> | null = null;
  let stale = false;
  const times: number[] = [];

  const guard = async (sourceId: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (e) {
      if (isAbort(e)) throw e;
      sources.push(failedStatus(sourceId, e));
    }
  };

  const tasks: Promise<void>[] = [];
  // Amtliche Liste: heute und die nächsten Tage
  if (range.to >= now - DAY) {
    tasks.push(guard('berlin-versammlungen', async () => {
      const r = await fetchBerlinAssemblies(signal);
      const list = r.data.items.map((a) => berlinRecord(a, r.fetchedAt)).filter((x) => overlaps(x, range));
      records.push(...list);
      if (!r.stale && r.data.complete) officialIds = new Set(r.data.items.map((a) => `berlin-versammlungen:${a.id}`));
      stale ||= r.stale;
      times.push(r.fetchedAt);
      sources.push(okStatus('berlin-versammlungen', list.length, r.fetchedAt, r.stale, r.data.complete ? null : 'Liste unvollständig'));
    }));
  } else sources.push(skippedStatus('berlin-versammlungen', 'Zeitraum vor der amtlichen Liste; Verlauf aus der lokalen Datenbank'));

  // GDELT-Export: die letzten Stunden
  const hours = gdeltWindowHours();
  if (range.to >= now - hours * HOUR) {
    tasks.push(guard('gdelt-events', async () => {
      const w = await gdeltWindow(hours, signal);
      const list = w.rows.filter((row) => row.root === '14').map((row) => gdeltRecord(row, w.fetchedAt)).filter((x): x is ProtestRecord => !!x && (x.publishedAt ?? 0) >= range.from && (x.publishedAt ?? 0) <= range.to);
      records.push(...list);
      stale ||= w.stale;
      times.push(w.fetchedAt);
      const notes = [
        gdeltLagNote(w) ?? '', w.missing.length ? `${w.missing.length} Datei(en) fehlen beim Anbieter` : '', w.failed.length ? `${w.failed.length} Datei(en) nicht abrufbar` : '',
        w.oldDated ? `${w.oldDated} alte Meldungen übersprungen` : '',
      ].filter(Boolean);
      sources.push(okStatus('gdelt-events', list.length, w.fetchedAt, w.stale, notes.join('; ') || null));
    }));
  } else sources.push(skippedStatus('gdelt-events', 'Zeitraum vor dem Lesefenster des Exports; Verlauf aus der lokalen Datenbank'));

  // Nachrichten aus der lokalen Datenbank (vom Nachrichtendienst gesammelt)
  tasks.push(guard('news', async () => {
    const rows = await db.list<ArticleRow>('news_articles', {
      where: [['published_at', '>=', range.from], ['published_at', '<=', range.to]],
      orderBy: [{ col: 'published_at', desc: true }], limit: 5000,
    });
    const list = rows.map((a) => newsRecord(a, feedById(a.feed_id))).filter((x): x is ProtestRecord => !!x);
    records.push(...list);
    sources.push(okStatus('news', list.length, now));
  }));

  // ACLED nur mit Zugang; abgeschaltet oder ohne Schlüssel meldet fetchSource den Grund, ohne abzurufen
  tasks.push(guard('acled', async () => {
    const r = await fetchAcled([['event_type', 'Protests']], { from: range.from, to: Math.min(range.to, now), signal });
    const list = r.data.map((e) => acledRecord(e, r.fetchedAt)).filter((x): x is ProtestRecord => !!x);
    records.push(...list);
    sources.push(okStatus('acled', list.length, r.fetchedAt, r.stale));
  }));

  // GKG (Altbestand) nur, wenn eingeschaltet
  tasks.push(guard('gdelt-gkg', async () => {
    const r = await fetchGdeltGkg('protest', signal);
    const countryOf = (place: string) => countryToIso2(place.split(',').at(-1)?.trim() ?? '');
    const list = r.data.map((p) => gkgRecord(p, r.fetchedAt, countryOf)).filter((x) => overlaps(x, range));
    records.push(...list);
    sources.push(okStatus('gdelt-gkg', list.length, r.fetchedAt, r.stale));
  }));

  await Promise.all(tasks);
  return { records, sources, officialIds, fetchedAt: times.length ? Math.min(...times) : now, stale };
}

/* ── Verlauf ──────────────────────────────────────────────────────────── */
export const PROTEST_LAYERS = ['protest-reports', 'demo-announcements', 'strikes'] as const;
export type ProtestLayerId = (typeof PROTEST_LAYERS)[number];

/** Gruppe aus einem gespeicherten Kartenobjekt; ohne Einträge, mit dem Stand der letzten Speicherung */
export function historicGroup(row: Row): ProtestGroup | null {
  const p = (row.props_json ?? {}) as Record<string, any>;
  const g = p.group as Omit<ProtestGroup, 'records'> | undefined;
  if (!g || typeof g.id !== 'string') return null;
  const status = (row.status && row.status in STATUS_LABEL ? row.status : g.status) as ProtestStatus;
  const retired = p.retired as { reason?: ProtestGroup['statusReason'] } | undefined;
  return { ...g, status, statusReason: retired?.reason ?? g.statusReason, records: [], historic: true };
}

/* ── Gruppen für einen Zeitraum ───────────────────────────────────────── */
const known = new Map<string, ProtestGroup>();
/** Zuletzt berechnete Gruppe zu einer Kennung (für das Protest-Fenster) */
export const cachedGroup = (id: string) => known.get(id) ?? null;
const remember = (groups: ProtestGroup[]) => {
  for (const g of groups) known.set(g.id, g);
  while (known.size > 5000) known.delete(known.keys().next().value!);
};

export function overview(range: ProtestRange, groups: ProtestGroup[], sources: FetchStatus[], now: number): ProtestOverview {
  const byStatus = Object.fromEntries(Object.keys(STATUS_LABEL).map((s) => [s, 0])) as Record<ProtestStatus, number>;
  for (const g of groups) byStatus[g.status]++;
  return {
    range, groups, sources, generatedAt: now,
    totals: {
      groups: groups.length, entries: groups.reduce((n, g) => n + g.entries, 0), articles: groups.reduce((n, g) => n + g.articleCount, 0),
      events: groups.reduce((n, g) => n + g.events.count, 0), byStatus, notPlaced: groups.filter((g) => g.lat == null).length,
    },
  };
}

/**
 * Proteste, Demonstrationen und Streiks im Zeitraum, gruppiert nach Tag, Ort und Thema. Aktuelle Daten kommen aus den
 * Quellen, ältere aus dem lokalen Verlauf der Protest-Ebenen (`historic: true`). Wirft nur bei Abbruch.
 */
export async function groupProtests(range: ProtestRange, opts: { signal?: AbortSignal; now?: number } = {}): Promise<ProtestOverview> {
  const now = opts.now ?? Date.now();
  const [loaded, stored] = await Promise.all([
    loadRecords(range, opts),
    rpc('events.query', { layerIds: [...PROTEST_LAYERS], from: range.from, to: range.to, limit: 20_000 }).then(
      (rows) => ({ rows, error: null as unknown }),
      (error: unknown) => ({ rows: [] as Row[], error }),
    ),
  ]);
  const live = groupRecords(loaded.records, now);
  remember(live);
  const ids = new Set(live.map((g) => g.id));
  const history = stored.rows.map(historicGroup).filter((g): g is ProtestGroup => !!g && !ids.has(g.id));
  const sources = [...loaded.sources, stored.error ? failedStatus('events', stored.error) : okStatus('events', history.length, now)];
  const groups = [...live, ...history].sort((a, b) => (b.start ?? b.updatedAt) - (a.start ?? a.updatedAt));
  return overview(range, groups, sources, now);
}

/** Eine Gruppe nach Kennung: aus dem letzten Stand, sonst neu für ihren Tag berechnet; null, wenn es sie nicht mehr gibt. */
export async function protestGroup(id: string, opts: { signal?: AbortSignal } = {}): Promise<ProtestGroup | null> {
  const hit = known.get(id);
  if (hit) return hit;
  const day = /^protest:(\d{4}-\d{2}-\d{2})\|/.exec(id)?.[1];
  if (!day) return null;
  const start = Date.parse(`${day}T00:00:00Z`) - 2 * HOUR;
  const { groups } = await groupProtests({ from: start, to: start + DAY + 4 * HOUR }, opts);
  return groups.find((g) => g.id === id) ?? null;
}

/* ── Ebenen ───────────────────────────────────────────────────────────── */
const SEVERITY: Record<ProtestStatus, Severity> = { registered: 1, announced: 1, unconfirmed: 1, confirmed: 2, cancelled: 0, ended: 0 };

export function layerOf(g: ProtestGroup): ProtestLayerId {
  const official = g.records.some((r) => r.origin === 'official') || (g.historic && g.events.exact);
  if (official) return 'demo-announcements';
  if (g.family === 'strike') return 'strikes';
  return g.status === 'announced' ? 'demo-announcements' : 'protest-reports';
}

/** Kartenobjekt einer Gruppe; ohne Punkt (nur Land bekannt) kein Objekt. Gespeichert wird die Gruppe ohne Rohzeilen. */
export function groupItem(g: ProtestGroup, layerId: string, fetchedAt: number): GeoItem | null {
  if (g.lat == null || g.lon == null || g.precision === 'country') return null;
  const official = g.records.some((r) => r.origin === 'official');
  const { records: _records, ...summary } = g;
  const lead = g.sources[0];
  return {
    id: g.id, layerId, lat: g.lat, lon: g.lon, title: g.title,
    summary: `${STATUS_LABEL[g.status].de} · ${g.entries} ${g.entries === 1 ? 'Eintrag' : 'Einträge'} · ${g.articleCount} Artikel · ${g.events.exact ? '' : 'geschätzt '}${g.events.count} Veranstaltung${g.events.count === 1 ? '' : 'en'}`,
    severity: g.kinds.includes('riot') && (g.status === 'confirmed' || g.status === 'unconfirmed') ? 3 : SEVERITY[g.status],
    status: g.status, category: g.family === 'strike' ? 'strike' : official ? 'assembly' : g.kinds[0],
    // Ereigniszeit nur, wo sie bekannt ist (Anzeige). Medien nennen den Tag; die Karte filtert dort nach der Meldung.
    eventTime: official || g.events.exact ? g.start ?? undefined : undefined, publishedAt: g.firstReportedAt ?? undefined, fetchedAt,
    country: g.country ?? undefined, region: g.region ?? g.area.label, url: g.articles[0]?.url ?? (official ? g.records[0]?.url ?? undefined : undefined),
    sourceId: lead?.id ?? 'gdelt-events', sourceName: g.sources.map((s) => s.name).join(', '), groupKey: g.key,
    props: {
      groupId: g.id, statusLabel: STATUS_LABEL[g.status], statusReason: g.statusReason, entries: g.entries, events: g.events, articleCount: g.articleCount,
      reportedArticles: g.reportedArticles, origins: g.origins, checkableOrigins: g.checkableOrigins, precision: g.precision, official,
      end: g.end, recordIds: g.records.filter((r) => r.origin === 'official').map((r) => r.id),
      group: { ...summary, articles: summary.articles.slice(0, 25) },
    },
  };
}

interface Shared { key: string; at: number; promise: Promise<{ loaded: LoadedRecords; groups: ProtestGroup[] }> }
let shared: Shared | null = null;
/** Für Tests */
export const resetProtestCache = () => { shared = null; known.clear(); };

/** Gemeinsamer Stand der drei Ebenen: Ein Abruf je Minute reicht für alle */
function liveGroups(now: number) {
  const range = { from: now - NEWS_HOURS * HOUR, to: now + announceDays() * DAY };
  const key = `${Math.floor(range.from / 60_000)}|${announceDays()}|${gdeltWindowHours()}`;
  if (!shared || shared.key !== key || now - shared.at > 60_000) {
    const promise = loadRecords(range, { now }).then((loaded) => {
      const groups = groupRecords(loaded.records, now);
      remember(groups);
      return { loaded, groups };
    });
    shared = { key, at: now, promise };
    promise.catch(() => { if (shared?.promise === promise) shared = null; });
  }
  return shared.promise;
}

const abortable = <T>(p: Promise<T>, signal: AbortSignal): Promise<T> => new Promise((resolve, reject) => {
  const stop = () => reject(new DOMException('Aborted', 'AbortError'));
  if (signal.aborted) return stop();
  signal.addEventListener('abort', stop, { once: true });
  p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
});

const ended = (de: string, en: string): Retirement => ({ status: 'ended', reason: { de, en } });

/**
 * Ladefunktion einer Protest-Ebene. Ist eine beteiligte Quelle ausgefallen und hat keine andere etwas geliefert, wirft sie
 * den Fehler (Ebene „Fehler“ statt „keine Treffer“); sonst zeigt sie, was ankam. Verschwundene Anzeigen und vorbeigegangene
 * bestätigte Ereignisse erhalten im Verlauf einen Endzustand (Befund N6).
 */
export async function protestLayer(layerId: ProtestLayerId, ctx: Pick<LayerContext, 'signal'>, now = Date.now()): Promise<GeoItem[]> {
  const { loaded, groups } = await abortable(liveGroups(now), ctx.signal);
  const relevant: Record<ProtestLayerId, string[]> = {
    'demo-announcements': ['berlin-versammlungen', 'news'], 'protest-reports': ['gdelt-events', 'news', 'acled', 'gdelt-gkg'], strikes: ['gdelt-events', 'news'],
  };
  const statuses = loaded.sources.filter((s) => relevant[layerId].includes(s.sourceId) && s.state !== 'skipped' && s.state !== 'disabled');
  const failures = statuses.filter((s) => s.state === 'error' || s.state === 'blocked' || s.state === 'missing_secret');
  // Fehlgeschlagen und sonst nichts erhalten: „Abruf fehlgeschlagen“, nicht „keine Treffer“
  if (failures.length && !statuses.some((s) => s.state === 'ok')) throw statusError(failures[0]);
  const items = groups.filter((g) => layerOf(g) === layerId).map((g) => groupItem(g, layerId, loaded.fetchedAt)).filter((i): i is GeoItem => !!i);
  if (!loaded.stale) {
    const keep = new Set(items.map((i) => i.id));
    const officialIds = loaded.officialIds;
    retireLater(layerId, keep, { from: now - 7 * DAY, to: now + 60 * DAY }, (row, at) => {
      const p = (row.props_json ?? {}) as Record<string, any>;
      const end = typeof p.end === 'number' ? p.end : null;
      if (p.official) {
        if (!officialIds) return null; // Liste nicht frisch oder unvollständig: nichts schließen
        if (Array.isArray(p.recordIds) && p.recordIds.some((id: string) => officialIds.has(id))) return null; // Eintrag steht noch in der Liste
        return end != null && end < at
          ? ended('Angemeldeter Zeitraum vorbei; nicht mehr in der amtlichen Liste.', 'Registered period over; no longer in the official list.')
          : { status: 'cancelled', reason: { de: 'Vor dem Termin aus der amtlichen Liste entfernt (abgesagt oder zurückgezogen).', en: 'Removed from the official list before the date (cancelled or withdrawn).' } };
      }
      if (row.status === 'confirmed' && end != null && end < at) return ended('Bestätigtes Ereignis, Tag vorbei.', 'Confirmed event, day over.');
      return null;
    }, now);
  }
  return items;
}
