/** Sitzung des Hauptfensters: Tabs, Panels und schwebende Fenster je Workspace in workspaces.layout_json. */
import type { Row } from './contracts';
import { beforeClose } from './close-guard';
import { registry } from './registry-store';
import { rpc, type RpcOptions } from './rpc';
import { getSetting, setSetting } from './settings';
import { useSelection, useUi, useWindows, type FloatWin, type PanelState, type Tab } from './store';
import { keepUnsaved, sameJson, takeUnsaved } from './unsaved';

interface Layout {
  v: 1;
  tabs: Tab[]; activeTab?: string; panels: PanelState; aiOpen: boolean;
  windows: FloatWin[]; activeCaseId: string | null;
}

const SAVE_DELAY = 800;
const MAX_WINDOW_CHARS = 200_000;

let restored = false;   // ohne gelesenen Stand wird nichts überschrieben
/** Workspace, dessen Zeile es sicher gibt; für eine neue Zeile vergibt `saveSession` den Namen */
let existing: string | null = null;
let lastSaved = '';
const DEFAULT_WORKSPACE = 'default';
/** Name einer Zeile, die die Sitzung selbst anlegen muss; gleich dem, den die Hülle vergibt (`ensureWorkspace`) */
const nameFor = (id: string) => (id === DEFAULT_WORKSPACE ? 'Standard' : id);

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, max: number) => Math.min(Math.max(0, v), Math.max(0, max));

/** Prüft gespeicherte Werte einzeln: Ein beschädigter Teil darf den Start nicht verhindern. */
function parseLayout(raw: any): Layout | null {
  if (!raw || typeof raw !== 'object') return null;
  const known = (view: string) => !registry.views.size || registry.views.has(view);
  const tabs = (Array.isArray(raw.tabs) ? raw.tabs : [])
    .filter((t: any) => isStr(t?.id) && isStr(t?.view) && known(t.view))
    .map((t: any): Tab => ({ id: t.id, view: t.view, ...(isStr(t.title) ? { title: t.title } : {}) }));
  const panels = raw.panels ?? {};
  const order = Array.isArray(panels.order) ? [...new Set<string>(panels.order.filter(isStr))] : null;
  const windows = (Array.isArray(raw.windows) ? raw.windows : [])
    .filter((w: any) => isStr(w?.id) && isStr(w?.kind) && isNum(w.x) && isNum(w.y) && (!registry.windows.size || registry.windows.has(w.kind)))
    // Nach einem Monitorwechsel dürfen Fenster nicht außerhalb des sichtbaren Bereichs liegen
    .map((w: any): FloatWin => ({ ...w, x: clamp(w.x, window.innerWidth - 120), y: clamp(w.y, window.innerHeight - 80), z: isNum(w.z) ? w.z : 10 }));
  return {
    v: 1,
    tabs,
    activeTab: isStr(raw.activeTab) ? raw.activeTab : undefined,
    panels: {
      hidden: Array.isArray(panels.hidden) ? panels.hidden.filter(isStr) : [],
      maximized: null,
      sizes: Object.fromEntries(Object.entries(panels.sizes ?? {}).filter((e): e is [string, number] => isNum(e[1]) && e[1] > 0 && e[1] < 1)),
      ...(order ? { order } : {}),
      ...(panels.side === 'left' || panels.side === 'right' ? { side: panels.side } : {}),
    },
    aiOpen: raw.aiOpen === true,
    windows,
    activeCaseId: isStr(raw.activeCaseId) ? raw.activeCaseId : null,
  };
}

function snapshot(): string {
  const ui = useUi.getState();
  const windows = useWindows.getState().list.filter((w) => {
    try { return JSON.stringify(w).length <= MAX_WINDOW_CHARS; } catch { return false; } // nicht speicherbare Inhalte auslassen
  });
  const layout: Layout = {
    v: 1, tabs: ui.tabs, activeTab: ui.activeTab, panels: { ...ui.panels, maximized: null }, aiOpen: ui.aiOpen,
    windows, activeCaseId: useSelection.getState().activeCaseId,
  };
  return JSON.stringify(layout);
}

/* ── Neuladen kurz nach einer Änderung (FIX4) ─────────────────────────── */
const UNSAVED = 'session';
interface UnsavedSession { id: string; layout: string }
/** Merkt sich beim Entladen den Stand, der noch nicht sicher gespeichert ist (wartend oder unterwegs); siehe `unsaved.ts`. */
function keepUnsavedSession() {
  if (!restored) return;
  const layout = snapshot();
  keepUnsaved(UNSAVED, layout !== lastSaved ? ({ id: getSetting('workspace.active'), layout } satisfies UnsavedSession) : null);
}
/** Stand dieses Workspace vor dem Neuladen dieses Fensters, der nicht mehr gespeichert wurde; null = keiner */
function unsavedBeforeReload(id: string): unknown {
  const entry = takeUnsaved<Partial<UnsavedSession>>(UNSAVED);
  if (entry?.id !== id || typeof entry.layout !== 'string') return null;
  try {
    return JSON.parse(entry.layout);
  } catch {
    return null;
  }
}

/** Stellt den aktiven Workspace wieder her. false = kein gespeicherter Stand. Wirft, wenn der Kern nicht antwortet. */
export async function restoreSession(): Promise<boolean> {
  restored = false;
  const id = getSetting('workspace.active');
  let row = await rpc('repo.get', { table: 'workspaces', id });
  existing = row ? id : null;
  // Vor dem Neuladen geändert, aber nicht mehr gespeichert: zuerst nachtragen. Hat der Kern denselben Stand, kam der
  // Schreibvorgang beim Entladen doch an, dann wird nichts geschrieben.
  let retry = false;
  const unsaved = unsavedBeforeReload(id);
  if (unsaved != null && !sameJson(unsaved, row?.layout_json)) {
    try {
      row = await rpc('repo.upsert', { table: 'workspaces', row: { id, layout_json: unsaved, ...(row ? {} : { name: nameFor(id) }) } });
      existing = id;
    } catch (e) {
      console.error('Sitzung vor dem Neuladen nicht nachgetragen', e); // gilt trotzdem; die nächste Speicherung versucht es erneut
      row = { ...(row ?? { id }), layout_json: unsaved };
      retry = true;
    }
  }
  const layout = getSetting('general.restoreSession') ? parseLayout(row?.layout_json) : null;
  if (layout) {
    useUi.getState().restore(layout);
    useWindows.getState().restore(layout.windows);
    useSelection.getState().setCase(layout.activeCaseId);
  }
  if (!layout?.tabs.length) useUi.getState().openView(getSetting('general.startView'));
  restored = true;
  lastSaved = retry ? '' : snapshot();
  return !!layout;
}

let queue: Promise<void> = Promise.resolve();
/**
 * Sofort speichern, falls sich etwas geändert hat. `keepalive`: Die Anfrage soll das Entladen der Seite überdauern (nur im
 * Browser wirksam, siehe `rpc`).
 */
export function saveSession(opts?: RpcOptions): Promise<void> {
  queue = queue.then(async () => {
    if (!restored) return;
    const text = snapshot();
    if (text === lastSaved) return;
    const id = getSetting('workspace.active');
    try {
      const row: Row = { id, layout_json: JSON.parse(text) };
      // Die Zeile kann seit dem Lesen entstanden oder umbenannt worden sein (Hülle, anderes Fenster): einen vorhandenen Namen nie
      // überschreiben. Nur eine fehlende Zeile bekommt einen, weil die Tabelle ihn verlangt.
      if (existing !== id && !(await rpc('repo.get', { table: 'workspaces', id }))) row.name = nameFor(id);
      if (opts) await rpc('repo.upsert', { table: 'workspaces', row }, opts);
      else await rpc('repo.upsert', { table: 'workspaces', row });
      existing = id;
      lastSaved = text;
    } catch (e) {
      console.error('Sitzung nicht gespeichert', e); // die nächste Änderung versucht es erneut
    }
  });
  return queue;
}

/** Speichert Änderungen verzögert. Nur im Hauptfenster starten, nicht in abgelösten Fenstern. */
export function startAutosave(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const later = () => { clearTimeout(timer); timer = setTimeout(() => void saveSession(), SAVE_DELAY); };
  const now = (opts?: RpcOptions) => { clearTimeout(timer); void saveSession(opts); };
  // Neuladen oder Schließen: erst synchron merken, dann senden (siehe settings.ts)
  const onPageHide = () => { keepUnsavedSession(); now({ keepalive: true }); };
  const onHidden = () => { if (document.visibilityState === 'hidden') now({ keepalive: true }); };
  const offs = [
    useUi.subscribe(later),
    useWindows.subscribe(later),
    useSelection.subscribe((s, p) => { if (s.activeCaseId !== p.activeCaseId) later(); }),
  ];
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onHidden);
  // Desktop-Fenster: Die Hülle schließt das Hauptfenster erst nach diesem Speichern (close-guard.ts, FIX5)
  offs.push(beforeClose(() => { clearTimeout(timer); return saveSession(); }));
  return () => {
    offs.forEach((off) => off());
    window.removeEventListener('pagehide', onPageHide);
    document.removeEventListener('visibilitychange', onHidden);
    now();
  };
}

/** Wechselt den Workspace: aktuellen sichern, anderen laden. */
export async function switchWorkspace(id: string): Promise<void> {
  await saveSession();
  setSetting('workspace.active', id);
  useUi.getState().restore({ tabs: [{ id: 'main', view: getSetting('general.startView') }], activeTab: 'main', panels: {} });
  useWindows.getState().restore([]);
  await restoreSession();
}
