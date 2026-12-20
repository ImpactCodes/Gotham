/** Zustand der Nachrichtenoberfläche: Pause der Laufbänder, Newsroom-Auswahl, Feedzustände je Bereich. */
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { tr } from '@/core/i18n';
import { useLeader } from '@/core/leader';
import { useSetting } from '@/core/settings';
import { failLabel, loadSources, useSources, type FailKind } from '@/core/source';
import { allFeeds, useFeedStates, type NewsFeed, type NewsScope } from './logic';

/* ── Laufbänder ───────────────────────────────────────────────────────── */
export const useTicker = create<{ paused: Record<NewsScope, boolean> }>(() => ({ paused: { DE: false, WORLD: false } }));
export const setTickerPaused = (scope: NewsScope, on: boolean) => useTicker.setState((s) => ({ paused: { ...s.paused, [scope]: on } }));
/** Hält beide an oder lässt beide laufen; liefert den neuen Zustand. */
export function toggleTickers(): boolean {
  const { paused } = useTicker.getState();
  const on = !(paused.DE && paused.WORLD);
  useTicker.setState({ paused: { DE: on, WORLD: on } });
  return on;
}
export const TICKER_SPEEDS = [
  { value: 30, de: 'Langsam', en: 'Slow' },
  { value: 60, de: 'Normal', en: 'Normal' },
  { value: 100, de: 'Schnell', en: 'Fast' },
  { value: 160, de: 'Sehr schnell', en: 'Very fast' },
] as const;

/* ── Newsroom ─────────────────────────────────────────────────────────── */
export type NewsroomTab = 'live' | 'archive' | 'feeds';
interface NewsroomState {
  tab: NewsroomTab;
  /** Kennung der gewählten Meldung oder Gruppe */
  selected: string | null;
  /** Fortschritt von „Feeds neu laden“ */
  reload: { done: number; total: number } | null;
}
export const useNewsroom = create<NewsroomState>(() => ({ tab: 'live', selected: null, reload: null }));
export const selectReport = (id: string | null) => useNewsroom.setState({ selected: id });

/* ── Feedzustände ─────────────────────────────────────────────────────── */
export type FeedStatus = 'ok' | 'empty' | 'error' | 'stale' | 'pending' | 'disabled';
export interface FeedHealthRow {
  feed: NewsFeed;
  status: FeedStatus;
  /** Zeitpunkt des letzten Abrufs oder Fehlers */
  at: number | null;
  /** Einträge im Feed beim letzten Abruf */
  count: number | null;
  kind: FailKind | 'storage' | null;
  message: string | null;
  /** false: Der Zustand gilt für den Anbieter insgesamt, nicht für diesen einen Feed (anderes Fenster ruft ab) */
  perFeed: boolean;
}
/**
 * pending: noch kein Abruf abgeschlossen · live: Abrufe gelingen · degraded: ein Teil scheitert ·
 * down: kein Feed erreichbar · off: alle Feeds abgeschaltet
 */
export type HealthPhase = 'pending' | 'live' | 'degraded' | 'down' | 'off';
export interface FeedHealth {
  rows: FeedHealthRow[];
  phase: HealthPhase;
  total: number; active: number;
  ok: number; empty: number; error: number; stale: number; pending: number; disabled: number;
  /** letzter gelungener Abruf */
  lastOkAt: number | null;
  /** häufigste Fehlerarten, absteigend */
  kinds: { kind: FailKind | 'storage'; count: number }[];
}

export const kindLabel = (kind: FailKind | 'storage' | null) =>
  kind == null ? tr('Unbekannter Fehler', 'Unknown error') : kind === 'storage' ? tr('Speichern fehlgeschlagen', 'Saving failed') : failLabel(kind);

export const statusLabel = (s: FeedStatus) => ({
  ok: tr('Abruf ok', 'Fetched'), empty: tr('Leer', 'Empty'), error: tr('Fehler', 'Failed'),
  stale: tr('Zwischenspeicher', 'Cached copy'), pending: tr('Ausstehend', 'Pending'), disabled: tr('Abgeschaltet', 'Disabled'),
})[s];

export const statusExplain = (s: FeedStatus) => ({
  ok: tr('Der letzte Abruf ist gelungen und hat Meldungen geliefert.', 'The last request succeeded and returned articles.'),
  empty: tr('Der letzte Abruf ist gelungen, der Feed enthält derzeit keine Meldungen.', 'The last request succeeded, the feed has no articles at present.'),
  error: tr('Der letzte Abruf ist gescheitert. Ältere Meldungen bleiben erhalten.', 'The last request failed. Older articles are kept.'),
  stale: tr('Der letzte Abruf ist gescheitert, gezeigt wird die letzte gespeicherte Antwort.', 'The last request failed, the last stored answer is shown.'),
  pending: tr('Seit dem Start wurde dieser Feed noch nicht abgerufen.', 'This feed has not been fetched since start.'),
  disabled: tr('Der Feed oder sein Anbieter ist abgeschaltet.', 'The feed or its provider is disabled.'),
})[s];

/** Kurzer Satz zu den Fehlerarten: „139 Abrufe fehlgeschlagen: 120 × Vom Anbieter gesperrt, 19 × Zeitüberschreitung“ */
export function failureSummary(h: FeedHealth): string {
  const failed = h.error + h.stale;
  if (!failed) return '';
  const kinds = h.kinds.slice(0, 3).map((k) => `${k.count} × ${kindLabel(k.kind)}`).join(', ');
  return tr(`${failed} von ${h.active} Feeds nicht erreichbar`, `${failed} of ${h.active} feeds unreachable`) + (kinds ? `: ${kinds}` : '');
}

/** Ein Anbieter gilt in nicht führenden Fenstern als erreichbar, wenn sein letzter gelungener Abruf höchstens so lange vor dem letzten Fehler liegt. */
const PROVIDER_OK_MS = 30 * 60_000;
const SOURCE_REFRESH_MS = 60_000;
let watchers = 0;
let watchTimer: ReturnType<typeof setInterval> | undefined;

/** Nicht führende Fenster rufen nicht selbst ab und erfahren den Stand der Anbieter nur aus der Datenbank: regelmäßig neu lesen. */
function useSourceRefresh(active: boolean) {
  useEffect(() => {
    if (!active) return;
    if (watchers++ === 0) watchTimer = setInterval(() => { if (!document.hidden) loadSources().catch(() => { /* der nächste Versuch folgt */ }); }, SOURCE_REFRESH_MS);
    return () => { if (--watchers === 0) clearInterval(watchTimer); };
  }, [active]);
}

/**
 * Zustand aller Feeds eines Bereichs. Im führenden Fenster je Feed (`useFeedStates`), in anderen Fenstern je Anbieter
 * aus der Quellenverwaltung, weil nur das führende Fenster abruft.
 */
export function useFeedHealth(scope?: NewsScope): FeedHealth {
  const states = useFeedStates((s) => s.byId);
  const sources = useSources((s) => s.byId);
  const disabledFeeds = useSetting('news.disabledFeeds');
  const custom = useSetting('news.customFeeds');
  const leader = useLeader((s) => s.leader);
  useSourceRefresh(!leader);

  return useMemo(() => {
    const off = new Set(disabledFeeds);
    const rows: FeedHealthRow[] = [];
    const tally = { ok: 0, empty: 0, error: 0, stale: 0, pending: 0, disabled: 0 };
    const kinds = new Map<FailKind | 'storage', number>();
    let lastOkAt: number | null = null;
    for (const feed of allFeeds()) {
      if (scope && feed.scope !== scope) continue;
      const source = sources[feed.source];
      const st = states[feed.id];
      let row: FeedHealthRow;
      if (off.has(feed.id) || source?.enabled === false) {
        row = { feed, status: 'disabled', at: st?.at ?? null, count: null, kind: null, message: null, perFeed: true };
      } else if (st) {
        const status: FeedStatus = st.status === 'error' ? 'error' : st.stale ? 'stale' : st.status;
        row = { feed, status, at: st.at, count: st.count ?? null, kind: st.error?.kind ?? null, message: st.error?.message ?? null, perFeed: true };
      } else if (!leader && source?.lastOkAt && (source.lastErrAt ?? 0) - source.lastOkAt <= PROVIDER_OK_MS) {
        // Ein Anbieter mit mehreren Feeds hat oft beides: gelungene und gescheiterte Abrufe kurz nacheinander
        row = { feed, status: source.lastStale ? 'stale' : 'ok', at: source.lastOkAt, count: null, kind: null, message: null, perFeed: false };
      } else if (!leader && source?.lastErrAt) {
        row = { feed, status: 'error', at: source.lastErrAt, count: null, kind: source.lastKind, message: source.lastError, perFeed: false };
      } else {
        row = { feed, status: 'pending', at: null, count: null, kind: null, message: null, perFeed: true };
      }
      rows.push(row);
      tally[row.status] += 1;
      if ((row.status === 'ok' || row.status === 'empty') && row.at != null && row.at > (lastOkAt ?? 0)) lastOkAt = row.at;
      if (row.status === 'error') kinds.set(row.kind ?? 'http', (kinds.get(row.kind ?? 'http') ?? 0) + 1);
    }
    const active = rows.length - tally.disabled;
    const good = tally.ok + tally.empty;
    const bad = tally.error + tally.stale;
    const phase: HealthPhase = !active ? 'off' : good ? (bad ? 'degraded' : 'live') : tally.pending ? 'pending' : 'down';
    return {
      rows, phase, total: rows.length, active, ...tally, lastOkAt,
      kinds: [...kinds].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count),
    };
    // `custom` gehört dazu: allFeeds() liest die eigenen Feeds aus den Einstellungen
  }, [states, sources, disabledFeeds, custom, leader, scope]);
}
