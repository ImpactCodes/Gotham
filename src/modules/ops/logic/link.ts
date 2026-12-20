/**
 * Verbindung zwischen Hauptfenster und Operations-Fenster (BroadcastChannel `gotham-ops`), Start auf einem Monitor,
 * Wächter im Hauptfenster.
 *
 * Desktop: `list_monitors`, dann `open_view_window` mit `ops:<layout>` auf dem gewählten Monitor; das Fenster schaltet sich
 * selbst ins Vollbild (`set_fullscreen`). Browser: ein neues Fenster ohne Monitorwahl; Vollbild nur nach einem Klick darin.
 */
import { create } from 'zustand';
import { tr } from '@/core/i18n';
import { IN_TAURI, shellCall } from '@/core/rpc';
import { flushSettings, isOpsWindowTarget, setSetting } from '@/core/settings';
import { toast, useUi } from '@/core/store';
import { isOpsLayoutId, LAYOUTS, type OpsLayoutId } from './layouts';
import { beginSession, getSession, restoreSession, setSessionLayout } from './session';

/* ── Fenster ──────────────────────────────────────────────────────────── */
/** `?window=` dieses Fensters; null im Hauptfenster */
export const WINDOW_PARAM: string | null = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('window');
/** wie im Kern (`@/core/settings`), der dort Ebenen, Ausschnitt und Vorgaben fensterlokal macht */
export const isOpsTarget = (target: string | null): boolean => isOpsWindowTarget(target);
/** Läuft dieser Code im Operations-Fenster? */
export const IN_OPS_WINDOW = isOpsTarget(WINDOW_PARAM);
/** Layout aus `ops:<layout>`; unbekannt oder fehlend: null */
export function layoutFromTarget(target: string | null): OpsLayoutId | null {
  if (!isOpsTarget(target)) return null;
  const id = target!.slice(4);
  return isOpsLayoutId(id) ? id : null;
}
export const opsTarget = (layout: OpsLayoutId) => `ops:${layout}`;

/* ── Nachrichten ──────────────────────────────────────────────────────── */
export interface StateMessage {
  t: 'state';
  layout: OpsLayoutId;
  since: number;
  /** Monitor, auf den sich das Fenster selbst gesetzt hat; null = wie gestartet */
  monitor: number | null;
  fullscreen: boolean;
  /** Fenster startet noch, die Oberfläche steht noch nicht */
  booting: boolean;
}
export type OpsMessage =
  | { t: 'who' }
  | StateMessage
  | { t: 'switch'; layout: OpsLayoutId }
  | { t: 'leave' }
  | { t: 'bye'; left: boolean };

let channel: BroadcastChannel | null | undefined;
function opsChannel(): BroadcastChannel | null {
  if (channel === undefined) channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('gotham-ops');
  return channel;
}
export const postOps = (m: OpsMessage) => { try { opsChannel()?.postMessage(m); } catch (e) { console.error('Operations Mode: Nachricht nicht gesendet', e); } };

const isMessage = (m: unknown): m is OpsMessage => !!m && typeof m === 'object' && typeof (m as { t?: unknown }).t === 'string';
function listen(fn: (m: OpsMessage) => void): () => void {
  const ch = opsChannel();
  if (!ch) return () => undefined;
  const handler = (e: MessageEvent) => { if (isMessage(e.data)) fn(e.data); };
  ch.addEventListener('message', handler);
  return () => ch.removeEventListener('message', handler);
}

/* ── Operations-Fenster ───────────────────────────────────────────────── */
/** Die Oberfläche des Operations-Fensters meldet sich hier an, sobald sie steht. */
export interface OpsScreenLink { state(): StateMessage; switchTo(layout: OpsLayoutId): void; leave(): void }
let attached: OpsScreenLink | null = null;
/** Aufträge, die eintreffen, bevor die Oberfläche steht */
let pending: { layout: OpsLayoutId | null; leave: boolean } = { layout: null, leave: false };
let windowLinked = false;

/** Im Operations-Fenster: auf Nachrichten antworten, auch während es noch startet. Mehrfacher Aufruf ist wirkungslos. */
export function linkOpsWindow(): void {
  if (windowLinked || !IN_OPS_WINDOW) return;
  windowLinked = true;
  listen((m) => {
    if (m.t === 'who') postOps(attached?.state() ?? bootState());
    else if (m.t === 'switch' && isOpsLayoutId(m.layout)) {
      if (attached) attached.switchTo(m.layout);
      else { pending.layout = m.layout; setSessionLayout(m.layout); }
    } else if (m.t === 'leave') {
      if (attached) attached.leave(); else pending.leave = true;
    }
  });
}
function bootState(): StateMessage {
  const layout = pending.layout ?? getSession()?.layout ?? layoutFromTarget(WINDOW_PARAM) ?? 'germany';
  return { t: 'state', layout, since: Date.now(), monitor: null, fullscreen: false, booting: true };
}
export function attachScreen(link: OpsScreenLink): () => void {
  linkOpsWindow();
  attached = link;
  return () => { if (attached === link) attached = null; };
}
/** Was vor dem Aufbau angefordert wurde (einmalig) */
export function takePending(): { layout: OpsLayoutId | null; leave: boolean } {
  const p = pending;
  pending = { layout: null, leave: false };
  return p;
}

/* ── Hauptfenster ─────────────────────────────────────────────────────── */
export interface RunningOps { layout: OpsLayoutId; since: number; monitor: number | null; fullscreen: boolean; booting: boolean }
interface LinkState {
  /** Ein Operations-Fenster hat sich gemeldet */
  running: RunningOps | null;
  /** Gerade gestartet, aber noch ohne Meldung */
  starting: { layout: OpsLayoutId; at: number; monitor: number | null } | null;
}
export const useOpsLink = create<LinkState>(() => ({ running: null, starting: null }));
const STARTING_MS = 15_000;

/** Monitor laut Desktop-Hülle (`list_monitors`) */
export interface OpsMonitor { index: number; name: string | null; x: number; y: number; width: number; height: number; scaleFactor: number; primary: boolean }

/** Monitore der Desktop-App; null im Browser (dort gibt es keine Monitorwahl) */
export async function listMonitors(): Promise<OpsMonitor[] | null> {
  if (!IN_TAURI) return null;
  const list = await shellCall<OpsMonitor[]>('list_monitors');
  return Array.isArray(list) ? list : [];
}
/** Gewählter Monitor; ohne Wahl der erste Nebenmonitor, sonst der Hauptmonitor */
export function pickMonitor(list: readonly OpsMonitor[], wanted: number | null): OpsMonitor | null {
  if (!list.length) return null;
  const chosen = wanted == null ? undefined : list.find((m) => m.index === wanted);
  return chosen ?? list.find((m) => !m.primary) ?? list.find((m) => m.primary) ?? list[0];
}
export const logicalSize = (m: OpsMonitor) => ({ width: Math.round(m.width / (m.scaleFactor || 1)), height: Math.round(m.height / (m.scaleFactor || 1)) });

/** Fragt, ob ein Operations-Fenster läuft; Antwort innerhalb von `ms` oder null */
function ask(ms: number): Promise<RunningOps | null> {
  return new Promise((resolve) => {
    const off = listen((m) => { if (m.t === 'state') { off(); clearTimeout(timer); resolve(toRunning(m)); } });
    const timer = setTimeout(() => { off(); resolve(null); }, ms);
    postOps({ t: 'who' });
  });
}
const toRunning = (m: StateMessage): RunningOps => ({ layout: m.layout, since: m.since, monitor: m.monitor, fullscreen: m.fullscreen, booting: m.booting });

/**
 * Startet den Operations Mode mit einem Layout. Läuft er schon, wechselt das laufende Fenster das Layout (kein zweites Fenster).
 * Wirft, wenn das Fenster nicht entsteht (Browser blockiert, Hülle lehnt ab).
 */
export async function startOps(layout: OpsLayoutId, o: { monitor?: number | null } = {}): Promise<'started' | 'switched'> {
  setSetting('ops.layout', layout);
  const st = useOpsLink.getState();
  const fresh = st.starting && Date.now() - st.starting.at < STARTING_MS ? st.starting : null;
  const running = st.running ?? (await ask(450));
  if (running || fresh) {
    setSessionLayout(layout);
    postOps({ t: 'switch', layout });
    if (running) useOpsLink.setState({ running: { ...running, layout } });
    return 'switched';
  }
  // Rest einer abgebrochenen Sitzung zuerst zurücknehmen, dann den heutigen Stand festhalten
  if (getSession()) await restoreSession();
  beginSession(layout);
  await flushSettings();
  const def = LAYOUTS[layout];
  const title = `Operations Mode · ${def.label} – Palantir GOTHAM`;
  let monitor: number | null = null;
  if (IN_TAURI) {
    const m = pickMonitor((await listMonitors()) ?? [], o.monitor ?? null);
    const size = m ? logicalSize(m) : { width: 1600, height: 900 };
    monitor = m?.index ?? null;
    await shellCall('open_view_window', { view: opsTarget(layout), title, width: size.width, height: size.height, monitor });
  } else {
    const w = window.open(`/?window=${encodeURIComponent(opsTarget(layout))}`, 'gotham-ops', `popup=yes,left=0,top=0,width=${window.screen.availWidth},height=${window.screen.availHeight}`);
    if (!w) {
      await restoreSession();
      throw new Error(tr('Der Browser hat das neue Fenster blockiert. Bitte Pop-ups für diese Seite erlauben.', 'The browser blocked the new window. Please allow pop-ups for this page.'));
    }
  }
  useOpsLink.setState({ starting: { layout, at: Date.now(), monitor } });
  return 'started';
}

/** Beendet das laufende Operations-Fenster; es stellt den vorherigen Stand selbst wieder her. */
export function stopOps(): void {
  postOps({ t: 'leave' });
}

let watching = false;
/**
 * Wächter im Hauptfenster (Dienst `ops.watch`): verfolgt das Operations-Fenster und stellt den vorherigen Stand wieder her,
 * wenn es ohne Verlassen schließt oder die App während des Operations Mode beendet wurde.
 */
export function watchOps(): () => void {
  if (WINDOW_PARAM) {
    // Operations-Fenster: früh antworten können, auch bevor die Oberfläche steht
    if (IN_OPS_WINDOW) linkOpsWindow();
    return () => undefined;
  }
  if (watching) return () => undefined;
  watching = true;
  let recoverTimer: ReturnType<typeof setTimeout> | undefined;
  const recover = async (closed: boolean) => {
    if (useOpsLink.getState().running) return;
    const starting = useOpsLink.getState().starting;
    if (starting && Date.now() - starting.at < STARTING_MS) return;
    try {
      if (await restoreSession()) {
        toast('info', closed
          ? tr('Das Operations-Fenster wurde geschlossen. Ebenen, Kartenausschnitt und Panel-Vorgaben sind wie vor dem Start.', 'The operations window was closed. Layers, map view and panel settings are as before the start.')
          : tr('Der Operations Mode lief beim letzten Beenden noch. Der Stand davor ist wiederhergestellt.', 'Operations mode was still running when the app last closed. The previous state has been restored.'));
      }
    } catch (e) {
      console.error('Operations Mode: Stand nicht wiederhergestellt', e);
    }
  };
  const off = listen((m) => {
    if (m.t === 'state') {
      clearTimeout(recoverTimer);
      const starting = useOpsLink.getState().starting;
      useOpsLink.setState({ running: { ...toRunning(m), monitor: m.monitor ?? starting?.monitor ?? useOpsLink.getState().running?.monitor ?? null }, starting: null });
      useUi.getState().set({ opsMode: m.layout });
    } else if (m.t === 'bye') {
      useOpsLink.setState({ running: null, starting: null });
      useUi.getState().set({ opsMode: null });
      clearTimeout(recoverTimer);
      if (m.left) toast('ok', tr('Operations Mode beendet. Der vorherige Stand ist wiederhergestellt.', 'Operations mode ended. The previous state has been restored.'));
      // Neu geladenes Fenster meldet sich gleich wieder; bleibt es still, war es geschlossen
      else recoverTimer = setTimeout(() => void recover(true), 4000);
    }
  });
  // Nach einem Neustart: Läuft keines mehr, ist die Sitzung ein Rest
  recoverTimer = setTimeout(() => { if (getSession()) void recover(false); }, 3500);
  postOps({ t: 'who' });
  return () => { off(); clearTimeout(recoverTimer); watching = false; };
}
