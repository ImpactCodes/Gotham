/**
 * Zustand des Konfliktmonitors außerhalb der Komponenten: gewählter Reiter und Konflikt, geladene Liste, geladene Akten
 * und die Hotspot-Berechnung. Abgerufen wird nur über die Logik des Moduls (`./logic`) und des Hotspot-Pakets.
 * Eine Akte lädt in zwei Schritten: erst ohne GDELT (schnell, alles aus dem Zwischenspeicher des Kerns), danach mit
 * der gedrosselten GDELT-Suche; bis dahin steht der Zustand „GDELT-Suche läuft“ bei den Medienmeldungen.
 */
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { askAi } from '@/core/actions';
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { isAbort } from '@/core/source';
import { openView, openWindow, toast, useMap } from '@/core/store';
import { computeHotspots, hotspotBrief, type Hotspot, type HotspotResult } from '@/modules/hotspots/logic';
import { briefParts } from './ai';
import { conflictBrief, conflictFile, conflictSignals, listConflicts, type ConflictFile, type ConflictList, type ConflictSummary, type FetchStatus } from './logic';
import { countryCenter } from './world-regions';

/* ── Oberfläche ───────────────────────────────────────────────────────── */
export type ConflictTab = 'list' | 'file' | 'hotspots' | 'protests' | 'sources';

interface ConflictUi {
  tab: ConflictTab;
  /** Kennung der offenen Akte (`wikidata:Q…` oder `ucdp:<id>`) */
  selected: string | null;
}
export const useConflictUi = create<ConflictUi>(() => ({ tab: 'list', selected: null }));

export const setConflictTab = (tab: ConflictTab) => useConflictUi.setState({ tab });

/** Öffnet die Akte in der Seitenleiste des Konfliktmonitors. */
export function openConflictFile(id: string): void {
  useConflictUi.setState({ selected: id, tab: 'file' });
  openView('conflict');
}

/** Öffnet die Akte als eigenes Fenster (z. B. aus der Karte oder neben der Liste). */
export function openConflictWindow(id: string, title?: string): void {
  openWindow('conflict', { id }, { id: `conflict:${id}`, title });
}

/** Beim ersten Öffnen je Sitzung die Weltansicht zeigen; danach bleibt der Ausschnitt, wie der Nutzer ihn stellt. */
let enteredOnce = false;
export function enterConflictView(): void {
  if (enteredOnce) return;
  enteredOnce = true;
  if (useMap.getState().zoom > 3.2) bus.emit('map:flyTo', { lon: 30, lat: 22, zoom: 2.4 });
}

/** Rückt die betroffenen Länder ins Bild (Landesmittelpunkte; kein Ereignisort, keine Markierung). */
export function showConflictOnMap(c: Pick<ConflictSummary, 'lat' | 'lon' | 'countries' | 'name'>): void {
  if (c.lat != null && c.lon != null) {
    if (!bus.has('map:flyTo')) openView('conflict');
    return bus.emit('map:flyTo', { lon: c.lon, lat: c.lat, zoom: Math.max(5, useMap.getState().zoom), label: c.name });
  }
  const points = c.countries.map(countryCenter).filter((p): p is { lat: number; lon: number } => !!p);
  if (!points.length) return void toast('info', tr('Für diesen Konflikt ist kein Ort und kein Land bekannt.', 'No place and no country is known for this conflict.'));
  if (!bus.has('map:flyTo')) openView('conflict');
  if (points.length === 1) return bus.emit('map:flyTo', { lon: points[0].lon, lat: points[0].lat, zoom: 4.5 });
  const lons = points.map((p) => p.lon), lats = points.map((p) => p.lat);
  bus.emit('map:fitBounds', { bbox: [Math.min(...lons) - 3, Math.min(...lats) - 3, Math.max(...lons) + 3, Math.max(...lats) + 3], padding: 40 });
}

/* ── Liste ────────────────────────────────────────────────────────────── */
interface ListState {
  list: ConflictList | null;
  loading: boolean;
  /** Fehler außerhalb der Quellen (z. B. Kern nicht erreichbar); Quellenfehler stehen in `list.sources` */
  error: string | null;
  at: number | null;
}
export const useConflictList = create<ListState>(() => ({ list: null, loading: false, error: null, at: null }));

let listRun: AbortController | null = null;
export async function loadConflictList(fresh = false): Promise<void> {
  if (listRun && !fresh) return;
  listRun?.abort();
  const run = new AbortController();
  listRun = run;
  useConflictList.setState({ loading: true, error: null });
  try {
    const list = await listConflicts({ signal: run.signal, fresh });
    if (listRun === run) useConflictList.setState({ list, loading: false, at: Date.now() });
  } catch (e) {
    if (!isAbort(e) && listRun === run) useConflictList.setState({ loading: false, error: e instanceof Error ? e.message : String(e) });
  } finally {
    if (listRun === run) listRun = null;
  }
}

/** Lädt die Liste beim ersten Gebrauch; danach liefert die Logik zehn Minuten lang ihren Stand. */
export function useConflicts(): ListState & { reload: () => void } {
  const s = useConflictList();
  useEffect(() => { if (!useConflictList.getState().list && !useConflictList.getState().loading) void loadConflictList(); }, []);
  return { ...s, reload: () => void loadConflictList(true) };
}

/* ── Akte ─────────────────────────────────────────────────────────────── */
export interface FileState {
  file: ConflictFile | null;
  /** erster Abruf läuft */
  loading: boolean;
  /** zweiter Schritt mit GDELT läuft */
  media: 'idle' | 'loading' | 'done' | 'failed';
  /** `conflictFile` lieferte null: Konflikt steht nicht (mehr) in der Liste */
  missing: boolean;
  error: string | null;
}
const files = new Map<string, { at: number; file: ConflictFile; media: boolean }>();
const FILE_TTL = 10 * 60_000;

export function useConflictFileData(id: string | null): FileState & { reload: () => void } {
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<FileState>({ file: null, loading: !!id, media: 'idle', missing: false, error: null });

  useEffect(() => {
    if (!id) { setState({ file: null, loading: false, media: 'idle', missing: false, error: null }); return; }
    const run = new AbortController();
    const cached = files.get(id);
    const fresh = cached && Date.now() - cached.at < FILE_TTL && version === 0 ? cached : null;
    setState({ file: fresh?.file ?? null, loading: !fresh, media: fresh?.media ? 'done' : 'idle', missing: false, error: null });
    (async () => {
      try {
        let file = fresh?.file ?? null;
        if (!file) {
          file = await conflictFile(id, { signal: run.signal, media: false });
          if (run.signal.aborted) return;
          if (!file) return setState({ file: null, loading: false, media: 'idle', missing: true, error: null });
          files.set(id, { at: Date.now(), file, media: false });
          setState({ file, loading: false, media: 'loading', missing: false, error: null });
        }
        if (fresh?.media) return;
        setState((s) => ({ ...s, media: 'loading' }));
        const full = await conflictFile(id, { signal: run.signal, media: true });
        if (run.signal.aborted) return;
        if (full) {
          files.set(id, { at: Date.now(), file: full, media: true });
          setState((s) => ({ ...s, file: full, media: 'done' }));
        } else setState((s) => ({ ...s, media: 'failed' }));
      } catch (e) {
        if (isAbort(e)) return;
        setState((s) => (s.file ? { ...s, media: 'failed' } : { file: null, loading: false, media: 'idle', missing: false, error: e instanceof Error ? e.message : String(e) }));
      }
    })();
    return () => run.abort();
  }, [id, version]);

  return { ...state, reload: () => { if (id) files.delete(id); setVersion((v) => v + 1); } };
}

/** Faktenblatt der Akte als Kontext für GOTHAM AI; die Frage verlangt getrennte Quellenperspektiven. */
export function conflictReportRequest(file: ConflictFile) {
  const parts = briefParts(`conflict-brief:${file.id}`, tr(`Konfliktakte ${file.summary.name}`, `Conflict file ${file.summary.name}`), conflictBrief(file));
  const prompt = tr(
    `Erstelle einen strukturierten Lagebericht zum Konflikt „${file.summary.name}“ auf Grundlage des beigefügten Faktenblatts. Trenne die Quellenperspektiven ausdrücklich: aktuelle Medienmeldungen, Forschungsdaten (UCDP, zeitversetzt), amtliche Angaben und Nachschlagewerke. Nenne zu jeder Aussage Quelle und Stand, kennzeichne Widersprüche, Lücken und Unsicherheiten und bleibe bei öffentlich berichteten, zusammengefassten Angaben ohne militärische Einzelheiten.`,
    `Write a structured situation report on the conflict “${file.summary.name}” based on the attached fact sheet. Keep the source perspectives explicitly apart: current media reports, research data (UCDP, delayed), official information and reference works. Give source and date for every statement, mark contradictions, gaps and uncertainties, and stay with publicly reported, aggregated information without military details.`,
  );
  return { prompt, ...parts };
}
export function askConflictReport(file: ConflictFile): void {
  const r = conflictReportRequest(file);
  askAi(r.prompt, r.refs);
}

/* ── Hotspots ─────────────────────────────────────────────────────────── */
export type HotspotRangeId = '24h' | '48h' | '7d';
export const HOTSPOT_RANGE_MS: Record<HotspotRangeId, number> = { '24h': 86_400_000, '48h': 2 * 86_400_000, '7d': 7 * 86_400_000 };

interface HotspotState {
  range: HotspotRangeId;
  result: HotspotResult | null;
  /** Quellen der Länder-Signale (UCDP, Reisewarnungen, Luftraum); ihr Ausfall schwächt nur die Gefahrenlage */
  signalSources: FetchStatus[];
  loading: boolean;
  error: string | null;
  at: number | null;
}
export const useHotspotState = create<HotspotState>(() => ({ range: '24h', result: null, signalSources: [], loading: false, error: null, at: null }));

let hotspotRun: AbortController | null = null;
export async function loadHotspots(range = useHotspotState.getState().range): Promise<void> {
  hotspotRun?.abort();
  const run = new AbortController();
  hotspotRun = run;
  useHotspotState.setState({ range, loading: true, error: null });
  try {
    const signals = await conflictSignals(run.signal).catch((e) => { if (isAbort(e)) throw e; return null; });
    const to = Date.now();
    const result = await computeHotspots({ from: to - HOTSPOT_RANGE_MS[range], to }, signals ? { signals: signals.countries } : {});
    if (hotspotRun !== run) return;
    useHotspotState.setState({
      result, loading: false, at: Date.now(),
      signalSources: signals ? signals.sources : [{ sourceId: 'conflict-signals', state: 'error', count: 0, fetchedAt: null, stale: false, message: tr('Länder-Signale nicht abrufbar', 'Country signals not available') }],
    });
  } catch (e) {
    if (!isAbort(e) && hotspotRun === run) useHotspotState.setState({ loading: false, error: e instanceof Error ? e.message : String(e) });
  }
}

/** Berechnet beim ersten Gebrauch und danach höchstens einmal je Minute neu. */
export function useHotspots(): HotspotState & { reload: (range?: HotspotRangeId) => void } {
  const s = useHotspotState();
  useEffect(() => {
    const st = useHotspotState.getState();
    if (!st.loading && (!st.at || Date.now() - st.at > 60_000)) void loadHotspots();
  }, []);
  return { ...s, reload: (range) => void loadHotspots(range) };
}

export function askHotspot(h: Hotspot, result: HotspotResult | null): void {
  const brief = hotspotBrief(h, result ?? undefined);
  const parts = briefParts(`hotspot-brief:${h.id}`, tr(`Hotspot ${h.label}`, `Hotspot ${h.label}`), JSON.stringify(brief, null, 1));
  askAi(tr(
    `Erkläre, welche Meldungen und Faktoren zur Hervorhebung von „${h.label}“ geführt haben. Trenne Medienaufmerksamkeit und tatsächliche Gefahrenlage, nenne die Quellen und weise auf die Grenzen der Berechnung hin.`,
    `Explain which reports and factors led to “${h.label}” being highlighted. Keep media attention and actual hazard apart, name the sources and point out the limits of the computation.`,
  ), parts.refs);
}

/** Rückt einen Hotspot ins Bild: Rasterfeld oder Landesmittelpunkt. */
export function showHotspotOnMap(h: Hotspot): void {
  if (!bus.has('map:flyTo')) openView('conflict');
  if (h.bbox) return bus.emit('map:fitBounds', { bbox: h.bbox, padding: 80 });
  bus.emit('map:flyTo', { lon: h.lon, lat: h.lat, zoom: 4.5 });
}
