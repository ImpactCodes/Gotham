/**
 * Start der Anwendung in der Reihenfolge aus docs/ARCHITECTURE.md. Jeder Schritt ist eine echte Initialisierung,
 * der Splash zeigt genau diese Liste. Es gibt keine Wartezeiten: Ist ein Schritt fertig, beginnt der nächste.
 */
import { create } from 'zustand';
import { fmtBytes } from '@/core/format';
import { startDiscordPresence } from '@/core/discord';
import { tr } from '@/core/i18n';
import { startLayerRuntime } from '@/core/layer-runtime';
import { registry, startServices } from '@/core/registry';
import { restoreSession, startAutosave } from '@/core/session';
import { getSetting, useSettings } from '@/core/settings';
import { ACTIONS, bindShortcuts, onAction } from '@/core/shortcuts';
import { loadSources, useSources } from '@/core/source';
import { toast, useUi } from '@/core/store';
import type { Bi } from '@/core/types';
import { loadAiStatus, onCoreBack, pingCore, startHealth, useAi, watchAiStatus } from './health';
import { loadMonitors } from './layout';
import { ACTION_VIEW, startView } from './nav-model';
import { activeWorkspaceName, ensureWorkspace, loadWorkspaces, useWorkspaces } from './workspaces';

export type StepId = 'database' | 'sources' | 'workspace' | 'geo' | 'modules' | 'ai' | 'ready';
export type StepStatus = 'pending' | 'running' | 'done' | 'warn' | 'failed' | 'skipped';
export interface BootStep { id: StepId; label: string; status: StepStatus; detail: Bi | null; error: string | null; ms: number | null }

interface StepDef {
  id: StepId;
  /** Wortlaut aus Anforderung 03.4 */
  label: string;
  needs: StepId[];
  run(): Promise<StepResult> | StepResult;
}
interface StepResult extends Bi { warn?: boolean }

interface BootState {
  mode: 'main' | 'detached';
  /** failed: Mindestens ein Schritt fehlt, der Splash wartet auf eine Entscheidung. */
  phase: 'idle' | 'starting' | 'failed' | 'ready';
  steps: BootStep[];
  /** Die App läuft, obwohl Schritte fehlen (ohne Kern). */
  degraded: boolean;
  splash: boolean;
  /** Die Oberfläche darf erscheinen: Start vollständig oder bewusst ohne Kern fortgesetzt. Bleibt danach gesetzt. */
  entered: boolean;
}

/* ── Schritte ─────────────────────────────────────────────────────────── */
let stopAutosave: (() => void) | null = null;
let stopDiscord: (() => void) | null = null;
let servicesStarted = false;
let actionsBound = false;

/** Kürzel, deren Zielansicht in diesem Build fehlt, tun nichts, statt einen Tab auf eine unbekannte Ansicht zu stellen. */
function bindShellActions() {
  if (actionsBound) return;
  actionsBound = true;
  if (useBoot.getState().mode === 'detached') {
    // Ein abgelöstes Fenster hat weder Tabs noch Palette: Diese Kürzel bleiben dort ohne Wirkung
    for (const action of [...Object.keys(ACTION_VIEW), 'ai.open', 'tab.new', 'palette.open']) onAction(action, () => undefined);
    return;
  }
  const claimed = (action: string) => [...registry.commands.values()].some((c) => c.shortcut === action);
  for (const [action, view] of Object.entries(ACTION_VIEW)) {
    onAction(action, () => (registry.views.has(view) || claimed(action) ? false : undefined));
  }
  onAction('ai.open', () => (registry.panels.has('ai') || registry.views.has('ai') || claimed('ai.open') ? false : undefined));
  onAction('tab.new', () => { useUi.getState().addTab(startView()); });
}

const count = (n: number, de: [string, string], en: [string, string]): Bi => ({ de: `${n} ${n === 1 ? de[0] : de[1]}`, en: `${n} ${n === 1 ? en[0] : en[1]}` });
const join = (...parts: Bi[]): Bi => ({ de: parts.map((p) => p.de).join(' · '), en: parts.map((p) => p.en).join(' · ') });

const DATABASE: StepDef = {
  id: 'database', label: 'Loading Local Database', needs: [],
  async run() {
    const info = await pingCore();
    await useSettings.getState().load();
    const kind = info.runtime === 'tauri' ? 'Desktop' : 'Dev-Core';
    return { de: `${kind} ${info.appVersion} · Schema ${info.schemaVersion} · ${fmtBytes(info.dbSizeBytes)}`, en: `${kind} ${info.appVersion} · schema ${info.schemaVersion} · ${fmtBytes(info.dbSizeBytes)}` };
  },
};
const SOURCES: StepDef = {
  id: 'sources', label: 'Connecting Data Sources', needs: ['database'],
  async run() {
    await loadSources();
    const states = Object.values(useSources.getState().byId);
    const enabled = states.filter((s) => s.enabled).length;
    const noKey = states.filter((s) => s.enabled && s.missingSecrets.length).length;
    return {
      de: `${enabled} von ${registry.sources.size} Quellen aktiv${noKey ? `, ${noKey} ohne Schlüssel` : ''}`,
      en: `${enabled} of ${registry.sources.size} sources active${noKey ? `, ${noKey} without key` : ''}`,
    };
  },
};
const WORKSPACE: StepDef = {
  id: 'workspace', label: 'Initializing Workspace', needs: ['database'],
  async run() {
    await ensureWorkspace();
    const restored = await restoreSession();
    stopAutosave ??= startAutosave();
    stopDiscord ??= startDiscordPresence(); // nur Hauptfenster; öffnet Discord erst nach dem Einschalten
    await loadWorkspaces();
    const name = activeWorkspaceName(useWorkspaces.getState().list, getSetting('workspace.active'));
    const tabs = useUi.getState().tabs.length;
    return restored
      ? join({ de: `„${name}“ wiederhergestellt`, en: `“${name}” restored` }, count(tabs, ['Tab', 'Tabs'], ['tab', 'tabs']))
      : { de: `„${name}“ · neue Sitzung`, en: `“${name}” · new session` };
  },
};
const GEO: StepDef = {
  id: 'geo', label: 'Initializing Geographic Engine', needs: ['database', 'sources'],
  run() {
    startLayerRuntime();
    const active = getSetting('map.activeLayers').filter((id) => registry.layers.has(id)).length;
    return { de: `${registry.layers.size} Ebenen registriert, ${active} aktiv`, en: `${registry.layers.size} layers registered, ${active} active` };
  },
};
const MODULES: StepDef = {
  id: 'modules', label: 'Loading Intelligence Modules', needs: ['database'],
  run() {
    if (!servicesStarted) { servicesStarted = true; startServices(); }
    const parts = [
      count(registry.views.size, ['Ansicht', 'Ansichten'], ['view', 'views']),
      count(registry.panels.size, ['Panel', 'Panels'], ['panel', 'panels']),
      count(registry.services.size, ['Dienst', 'Dienste'], ['service', 'services']),
    ];
    const problems = registry.problems.length;
    if (problems) parts.push(count(problems, ['Registrierungsfehler', 'Registrierungsfehler'], ['registration error', 'registration errors']));
    return { ...join(...parts), warn: problems > 0 };
  },
};
const AI: StepDef = {
  id: 'ai', label: 'Initializing AI Services', needs: ['database'],
  async run() {
    await loadAiStatus();
    watchAiStatus();
    if (!getSetting('ai.enabled')) return { de: 'deaktiviert', en: 'disabled' };
    if (!useAi.getState().keyPresent) return { de: 'kein API-Schlüssel hinterlegt', en: 'no API key stored' };
    const model = getSetting(`ai.model.${getSetting('ai.defaultMode')}`);
    return { de: `Schlüssel vorhanden · ${model || 'kein Modell gewählt'}`, en: `key present · ${model || 'no model selected'}` };
  },
};
const READY: StepDef = {
  id: 'ready', label: 'Workspace Ready', needs: [],
  run() {
    bindShellActions();
    bindShortcuts();
    void loadMonitors();
    return count(ACTIONS.length, ['Tastenkürzel aktiv', 'Tastenkürzel aktiv'], ['shortcut active', 'shortcuts active']);
  },
};

const PLAN: Record<BootState['mode'], (withLayers: boolean) => StepDef[]> = {
  main: () => [DATABASE, SOURCES, WORKSPACE, GEO, MODULES, AI, READY],
  // Abgelöste Fenster: ohne Sitzung und Autosave, Ebenen nur mit Karte
  detached: (withLayers) => [DATABASE, SOURCES, ...(withLayers ? [GEO] : []), MODULES, READY],
};

/* ── Ablauf ───────────────────────────────────────────────────────────── */
const fresh = (defs: StepDef[]): BootStep[] => defs.map((d) => ({ id: d.id, label: d.label, status: 'pending', detail: null, error: null, ms: null }));

export const useBoot = create<BootState>(() => ({ mode: 'main', phase: 'idle', steps: [], degraded: false, splash: true, entered: false }));

let plan: StepDef[] = [];
const finished = new Set<StepId>();
let running: Promise<void> | null = null;
/** Der Nutzer hat den Splash trotz Fehlern verlassen; er erscheint dann nicht erneut. */
let acknowledged = false;

const patch = (id: StepId, p: Partial<BootStep>) => useBoot.setState((s) => ({ steps: s.steps.map((x) => (x.id === id ? { ...x, ...p } : x)) }));

async function run(): Promise<void> {
  useBoot.setState({ phase: 'starting' });
  for (const def of plan) {
    if (finished.has(def.id)) continue;
    // „Workspace Ready“ gilt erst, wenn alles davor steht
    const needs = def.id === 'ready' ? plan.filter((d) => d.id !== 'ready').map((d) => d.id) : def.needs;
    if (needs.some((n) => !finished.has(n))) { patch(def.id, { status: 'skipped', error: null, ms: null }); continue; }
    patch(def.id, { status: 'running', error: null });
    const t0 = performance.now();
    try {
      const result = await def.run();
      finished.add(def.id);
      patch(def.id, { status: result.warn ? 'warn' : 'done', detail: { de: result.de, en: result.en }, ms: Math.round(performance.now() - t0) });
    } catch (e) {
      console.error(`Start: ${def.label}`, e);
      patch(def.id, { status: 'failed', error: e instanceof Error ? e.message : String(e), ms: Math.round(performance.now() - t0) });
    }
  }
  const incomplete = plan.some((d) => !finished.has(d.id));
  const open = !incomplete || acknowledged;
  useBoot.setState((s) => ({ phase: open ? 'ready' : 'failed', degraded: incomplete, splash: !open, entered: s.entered || open }));
}

/** Startet die Anwendung. Mehrfacher Aufruf ist wirkungslos. */
export function startBoot(mode: BootState['mode'] = 'main', withLayers = true): Promise<void> {
  if (running) return running;
  plan = PLAN[mode](withLayers);
  useBoot.setState({ mode, steps: fresh(plan) });
  startHealth();
  onCoreBack(() => {
    if (!useBoot.getState().degraded) return;
    void retryBoot().then(() => { if (!useBoot.getState().degraded) toast('ok', tr('Kern wieder erreichbar. Einstellungen und Sitzung wurden geladen.', 'Core is reachable again. Settings and session have been loaded.')); });
  });
  running = run();
  return running;
}

/** Wiederholt nur die Schritte, die noch fehlen. */
export function retryBoot(): Promise<void> {
  running = (running ?? Promise.resolve()).then(run);
  return running;
}

/** Arbeitet ohne die fehlgeschlagenen Schritte weiter. Sobald der Kern antwortet, werden sie nachgeholt. */
export function continueWithoutCore() {
  acknowledged = true;
  if (!finished.has('ready')) { bindShellActions(); bindShortcuts(); }
  useBoot.setState({ phase: 'ready', splash: false, entered: true });
}

export const bootProgress = (steps: BootStep[]) => (steps.length ? steps.filter((s) => s.status === 'done' || s.status === 'warn').length / steps.length : 0);
