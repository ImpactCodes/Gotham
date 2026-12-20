/**
 * Zustand der Protest-Oberfläche: geladene Übersichten je Zeitraum (Panel, Konfliktmonitor und Deutschland-Ansicht
 * teilen sie), Filter, Öffnen des Protest-Fensters und Übergabe an GOTHAM AI. Abgerufen wird nur über die Logik.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import { addToCase, askAi, showOnMap } from '@/core/actions';
import { tr } from '@/core/i18n';
import { isAbort } from '@/core/source';
import { openWindow, toast } from '@/core/store';
import type { GeoItem } from '@/core/types';
import { briefParts } from '@/modules/conflict/ai';
import { announceDays, groupProtests, protestBrief, STATUS_LABEL, type ProtestGroup, type ProtestOverview, type ProtestStatus } from './logic';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/* ── Zeiträume ────────────────────────────────────────────────────────── */
export type ProtestRangeId = 'now' | 'week';
/** `now`: wie die Kartenebenen (48 Stunden zurück, angemeldete Termine voraus) · `week`: sieben Tage zurück, ältere aus dem Verlauf */
export function rangeOf(id: ProtestRangeId, now = Date.now()) {
  return { from: now - (id === 'now' ? 48 * HOUR : 7 * DAY), to: now + announceDays() * DAY };
}

interface Loaded { overview: ProtestOverview | null; loading: boolean; error: string | null; at: number | null }
interface ProtestData { byRange: Record<ProtestRangeId, Loaded> }
const EMPTY: Loaded = { overview: null, loading: false, error: null, at: null };
export const useProtestData = create<ProtestData>(() => ({ byRange: { now: EMPTY, week: EMPTY } }));

const runs = new Map<ProtestRangeId, AbortController>();
export async function loadProtests(id: ProtestRangeId): Promise<void> {
  runs.get(id)?.abort();
  const run = new AbortController();
  runs.set(id, run);
  const set = (p: Partial<Loaded>) => useProtestData.setState((s) => ({ byRange: { ...s.byRange, [id]: { ...s.byRange[id], ...p } } }));
  set({ loading: true, error: null });
  try {
    const overview = await groupProtests(rangeOf(id), { signal: run.signal });
    if (runs.get(id) === run) set({ overview, loading: false, at: Date.now() });
  } catch (e) {
    if (!isAbort(e) && runs.get(id) === run) set({ loading: false, error: e instanceof Error ? e.message : String(e) });
  } finally {
    if (runs.get(id) === run) runs.delete(id);
  }
}

const REFRESH_MS = 5 * 60_000;
/** Lädt beim ersten Gebrauch, danach alle fünf Minuten, solange eine Liste sichtbar ist. */
export function useProtests(id: ProtestRangeId): Loaded & { reload: () => void } {
  const state = useProtestData((s) => s.byRange[id]);
  useEffect(() => {
    const due = () => { const s = useProtestData.getState().byRange[id]; return !s.loading && (!s.at || Date.now() - s.at > REFRESH_MS / 2); };
    if (due()) void loadProtests(id);
    const timer = setInterval(() => { if (due()) void loadProtests(id); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [id]);
  return { ...state, reload: () => void loadProtests(id) };
}

/* ── Filter (bleiben erhalten, solange die App läuft) ─────────────────── */
export type KindFilter = 'all' | 'protest' | 'strike' | 'official';
interface Filters { range: ProtestRangeId; statuses: ProtestStatus[]; kind: KindFilter; text: string }
export const useProtestFilters = create<Filters>(() => ({ range: 'now', statuses: [], kind: 'all', text: '' }));

/* ── Fenster und Aktionen ─────────────────────────────────────────────── */
/** Kartenobjekt einer Gruppe (für Karte und Akte); ohne Punkt null */
export function protestItem(g: ProtestGroup): GeoItem | null {
  if (g.lat == null || g.lon == null || g.precision === 'country') return null;
  const { records: _records, ...summary } = g;
  return {
    id: g.id, layerId: g.records.some((r) => r.origin === 'official') ? 'demo-announcements' : g.family === 'strike' ? 'strikes' : 'protest-reports',
    lat: g.lat, lon: g.lon, title: g.title, status: g.status, fetchedAt: g.updatedAt, country: g.country ?? undefined, region: g.region ?? g.area.label,
    url: g.articles[0]?.url, sourceId: g.sources[0]?.id ?? 'gdelt-events', sourceName: g.sources.map((s) => s.name).join(', '),
    props: { groupId: g.id, statusLabel: STATUS_LABEL[g.status], group: { ...summary, articles: summary.articles.slice(0, 25) } },
  };
}

/** Öffnet das Protest-Fenster; dieselbe Gruppe teilt sich ein Fenster mit dem Klick auf der Karte. */
export function openProtest(g: ProtestGroup): void {
  const { records: _records, ...summary } = g;
  openWindow('protest', { groupId: g.id, group: { ...summary, records: [] } }, { id: `geo:${g.id}`, title: g.title });
}

export function showProtestOnMap(g: ProtestGroup): void {
  const item = protestItem(g);
  if (!item) return void toast('info', tr('Für diese Gruppe ist nur das Land bekannt; sie hat keinen Kartenpunkt.', 'Only the country is known for this group; it has no map point.'));
  showOnMap([item], g.title);
}
export const canShowOnMap = (g: ProtestGroup) => g.lat != null && g.lon != null && g.precision !== 'country';

export function protestToCase(g: ProtestGroup): void {
  const { records: _records, ...summary } = g;
  void addToCase({ kind: 'geoitem', id: g.id, label: tr(`Protest: ${g.title}`, `Protest: ${g.title}`), data: { type: 'protest', ...summary, articles: summary.articles.slice(0, 25) } });
}

export function askProtest(g: ProtestGroup): void {
  const parts = briefParts(`protest-brief:${g.id}`, tr(`Protestgruppe ${g.area.label}`, `Protest group ${g.area.label}`), protestBrief(g));
  askAi(tr(
    `Ordne diese öffentlich gemeldete Protest- oder Streikgruppe ein: „${g.title}“. Was ist amtlich oder unabhängig bestätigt, was nur gemeldet? Trenne die Zahl der Artikel von der Zahl der Veranstaltungen und nenne keine Teilnehmenden.`,
    `Assess this publicly reported protest or strike group: “${g.title}”. What is officially or independently confirmed, what is only reported? Keep the number of articles apart from the number of events and do not name participants.`,
  ), parts.refs);
}
