/**
 * Zustand der KI-Oberfläche außerhalb der Komponenten. Arbeitsbereich (`ai`) und Seitenpanel (`ai`) teilen ihn: dieselbe
 * Unterhaltung, derselbe Entwurf, dieselben Kontext-Chips. Unterhaltungen, Verlauf und Senden hält die Logik (`useChat`).
 *
 * `ai:ask` aus dem Bus (über `askAi`): Frage vorbelegen, Kontext übernehmen, Panel öffnen. Gesendet wird nie automatisch;
 * mit `send: true` öffnet sich nur der Umfangsdialog.
 */
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { bus, type AiContextRef } from '@/core/bus';
import { rpc } from '@/core/rpc';
import { useSetting } from '@/core/settings';
import { useSources } from '@/core/source';
import { useSelection, useUi } from '@/core/store';
import { accessState, isMode, type AccessState, type AiMode, type Estimate, type ToolAccess } from './logic';

/** Wie die Werkzeuge in einer Frage Daten an das Modell zurückgeben dürfen; `auto` = Vorgabe der Logik */
export type ToolChoice = ToolAccess | 'auto';
export type AiTab = 'chat' | 'proposals' | 'usage';
export type TaskKind = 'extract' | 'contradictions' | 'summary';

/** Eine Frage, wie sie geschätzt und nach Bestätigung genau so gesendet wird */
export interface ChatRequest {
  convId: string | null;
  prompt: string;
  ctx: AiContextRef[];
  mode: AiMode;
  caseId: string | null;
  /** undefined: Vorgabe der Logik (eigene Inhalte oder Fall → `own`, sonst `public`) */
  toolAccess?: ToolAccess;
  /**
   * Websuche nur für diese Frage freigegeben. Wird ausschließlich im Umfangsdialog gesetzt (Schalter oder Globus-Knopf der
   * Eingabe, der den Dialog vorbelegt öffnet); nach dem Senden gilt für die nächste Frage wieder „aus“.
   */
  webSearch?: boolean;
}

/** Offener Umfangsdialog: Chatfrage (mit schon berechneter Schätzung) oder Dokumentaufgabe */
export type ScopeRequest =
  | { kind: 'chat'; req: ChatRequest; estimate?: Estimate; note?: string }
  | { kind: 'task'; task: TaskKind; documents: { id: string; label: string }[]; mode?: AiMode };

/** Ergebnis einer Zusammenfassung zur Anzeige */
export interface SummaryView { documentId: string; label: string; text: string; model: string; status: 'done' | 'cached'; createdAt: number; costUsd: number | null; priceKnown: boolean }

/** Laufende Dokumentaufgabe */
export interface RunningTask { label: string; startedAt: number; controller: AbortController }

interface AiUi {
  convId: string | null;
  draft: string;
  /** Kontext aus `ai:ask` oder von Hand hinzugefügt */
  extra: AiContextRef[];
  /** Schlüssel `kind:id` von Kontextverweisen, die der Nutzer aus der Auswahl entfernt hat */
  excluded: string[];
  mode: AiMode;
  toolChoice: ToolChoice;
  tab: AiTab;
  scope: ScopeRequest | null;
  keyDialog: boolean;
  /** Dialog für einen eigenen Preis (Modellkennung) */
  priceDialog: string | null;
  /** Zähler, damit Eingabefelder den Fokus übernehmen */
  focusTick: number;
  /** `ai:ask` mit `send`: die Eingabe öffnet den Umfangsdialog, sobald sie den Kontext kennt */
  pendingAsk: number;
  /** Umfang wird gerade ermittelt (lokal) */
  preparing: boolean;
  /** Fehler vor dem Senden, der keine Unterhaltung betrifft (z. B. Frage zu lang, Kern nicht erreichbar) */
  composeError: string | null;
  summaries: SummaryView[];
  task: RunningTask | null;
}

export const useAiUi = create<AiUi>(() => ({
  convId: null, draft: '', extra: [], excluded: [], mode: 'standard', toolChoice: 'auto', tab: 'chat', scope: null,
  keyDialog: false, priceDialog: null, focusTick: 0, pendingAsk: 0, preparing: false, composeError: null, summaries: [], task: null,
}));

export const refKey = (r: Pick<AiContextRef, 'kind' | 'id'>) => `${r.kind}:${r.id}`;

/** Neue Unterhaltung beginnen: Verlauf leer, Kontext bleibt. */
export const newConversation = () => useAiUi.setState((s) => ({ convId: null, draft: '', focusTick: s.focusTick + 1, tab: 'chat' }));
export const openConversationUi = (id: string) => useAiUi.setState({ convId: id, tab: 'chat' });
export const showKeyDialog = (on = true) => useAiUi.setState({ keyDialog: on });

/** Modus für neue Fragen: folgt der Einstellung, bis der Nutzer im Panel wählt. */
let modeTouched = false;
export const setMode = (mode: AiMode) => { modeTouched = true; useAiUi.setState({ mode }); };
export function useModeDefault() {
  const def = useSetting('ai.defaultMode');
  useEffect(() => { if (!modeTouched && isMode(def)) useAiUi.setState({ mode: def }); }, [def]);
}

/* ── Kontext ──────────────────────────────────────────────────────────── */
export interface ContextChip extends AiContextRef {
  /** Herkunft: aktiver Fall, Auswahl der Anwendung oder Übergabe aus einem Modul */
  origin: 'case' | 'selection' | 'extra';
}

/**
 * Kontext-Chips: aktiver Fall, ausgewählte Objekte, Dokumente, Meldungen, Ereignisse und Übergaben aus `askAi`.
 * Vom Nutzer entfernte Verweise bleiben weg, bis die Auswahl sich ändert.
 */
export function useContextChips(): { chips: ContextChip[]; caseId: string | null } {
  const items = useSelection((s) => s.items);
  const activeCaseId = useSelection((s) => s.activeCaseId);
  const extra = useAiUi((s) => s.extra);
  const excluded = useAiUi((s) => s.excluded);
  const [caseLabel, setCaseLabel] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setCaseLabel(null);
    if (activeCaseId) {
      rpc('repo.get', { table: 'cases', id: activeCaseId }).then(
        (c) => { if (live) setCaseLabel(c ? `${c.case_no ?? ''} ${c.title ?? ''}`.trim() : null); },
        () => { if (live) setCaseLabel(null); },
      );
    }
    return () => { live = false; };
  }, [activeCaseId]);
  return useMemo(() => {
    const out: ContextChip[] = [];
    const seen = new Set<string>(excluded);
    const add = (r: AiContextRef, origin: ContextChip['origin']) => {
      const k = refKey(r);
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ ...r, origin });
    };
    for (const r of extra) add(r, 'extra');
    if (activeCaseId) add({ kind: 'case', id: activeCaseId, label: caseLabel ?? activeCaseId }, 'case');
    for (const i of items) {
      if (i.kind === 'entity' || i.kind === 'document' || i.kind === 'article' || i.kind === 'event' || i.kind === 'case') add({ kind: i.kind, id: i.id, label: i.label }, 'selection');
      else if (i.kind === 'geoitem' && i.item) {
        add({ kind: 'geoitem', id: i.id, label: i.label, data: { title: i.item.title, summary: i.item.summary, lat: i.item.lat, lon: i.item.lon, eventTime: i.item.eventTime, sourceName: i.item.sourceName, url: i.item.url } }, 'selection');
      }
    }
    const caseId = out.find((c) => c.kind === 'case')?.id ?? null;
    return { chips: out, caseId };
  }, [items, activeCaseId, extra, excluded, caseLabel]);
}

export const removeChip = (c: ContextChip) => useAiUi.setState((s) => (c.origin === 'extra'
  ? { extra: s.extra.filter((r) => refKey(r) !== refKey(c)) }
  : { excluded: [...s.excluded, refKey(c)] }));
export const clearExcluded = () => useAiUi.setState({ excluded: [] });

/* ── Zugang ───────────────────────────────────────────────────────────── */
export interface AccessView {
  state: AccessState | 'loading' | 'error';
  /** Schlüssel hinterlegt laut `secrets.status`; null = noch nicht gelesen */
  keyPresent: boolean | null;
  /** letzte vier Zeichen des Schlüssels laut `secrets.status`, sonst null */
  hint: string | null;
  error: string | null;
  reload: () => void;
}

/** Zugang (Einstellung, Offline-Modus, Quellenschalter, Schlüssel). Liest nur den Status, nie den Schlüssel. */
export function useAccess(): AccessView {
  const enabled = useSetting('ai.enabled');
  const offline = useSetting('ai.offline');
  const source = useSources((s) => s.byId.anthropic?.enabled);
  const [state, setState] = useState<AccessView['state']>('loading');
  const [keyPresent, setKeyPresent] = useState<boolean | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    Promise.all([accessState(), rpc('secrets.status', {})]).then(
      ([a, secrets]) => {
        if (!live) return;
        const own = secrets.find((s) => s.name === 'anthropic');
        setState(a);
        setKeyPresent(!!own?.present);
        setHint(own?.present ? own.hint ?? null : null);
        setError(null);
      },
      (e) => { if (live) { setState('error'); setError(e instanceof Error ? e.message : String(e)); } },
    );
    const off = bus.on('data:changed', ({ table }) => { if (table === 'secrets' || table === 'sources' || table === '*') setTick((n) => n + 1); });
    return () => { live = false; off(); };
  }, [enabled, offline, source, tick]);
  return { state, keyPresent, hint, error, reload: () => setTick((n) => n + 1) };
}

/* ── ai:ask ───────────────────────────────────────────────────────────── */
let listening = false;
/** Einmal je Fenster: Aufträge aus anderen Modulen übernehmen. */
export function listenAsk(): void {
  if (listening) return;
  listening = true;
  bus.on('ai:ask', ({ prompt, context, send }) => {
    const ui = useUi.getState();
    // Ist der Arbeitsbereich sichtbar, bleibt die Frage dort; sonst öffnet sich das Seitenpanel
    const inView = ui.tabs.find((t) => t.id === ui.activeTab)?.view === 'ai';
    if (!inView && !ui.aiOpen) ui.set({ aiOpen: true });
    useAiUi.setState((s) => {
      const draft = prompt ?? '';
      // Neues Thema aus einem anderen Modul: neue Unterhaltung, die bisherige bleibt in der Analysehistorie
      return {
        convId: draft.trim() ? null : s.convId, draft, extra: [...(context ?? [])], excluded: [], tab: 'chat', focusTick: s.focusTick + 1,
        composeError: null, pendingAsk: send && draft.trim() ? s.pendingAsk + 1 : s.pendingAsk,
      };
    });
  });
}

