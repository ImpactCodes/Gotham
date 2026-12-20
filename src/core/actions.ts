/** Aktionen, die Menüs, Command Palette, Kürzel und KI gemeinsam nutzen. */
import { getCurrentWindow } from '@tauri-apps/api/window';
import { bus, type AiContextRef } from './bus';
import { db } from './db';
import { tr } from './i18n';
import { registry } from './registry-store';
import { CoreError, IN_TAURI, rpc, shellCall } from './rpc';
import { getSetting } from './settings';
import { activeView, openMenu, openView, toast, toastError, useMap, useSelection, useUi } from './store';
import type { BBox, Bi, GeoItem } from './types';

/** Öffnet Links im Standardbrowser. Andere Protokolle als http(s), mailto und tel werden abgelehnt. */
export async function openExternal(url: string): Promise<void> {
  let target: URL;
  try { target = new URL(url); } catch { return void toast('error', tr('Ungültiger Link', 'Invalid link')); }
  if (!['https:', 'http:', 'mailto:', 'tel:'].includes(target.protocol)) {
    return void toast('error', tr('Dieser Linktyp ist nicht erlaubt.', 'This link type is not allowed.'));
  }
  if (!IN_TAURI) return void window.open(target.href, '_blank', 'noopener,noreferrer');
  try {
    await rpc('system.open_external', { url: target.href });
  } catch (e) {
    toastError(tr('Link nicht geöffnet', 'Link not opened'), e);
  }
}

/** Hebt Objekte hervor und rückt sie ins Bild. Ohne sichtbare Karte wechselt die Ansicht zur Weltkarte. */
export function showOnMap(items: GeoItem[], title?: string): void {
  const placed = items.filter((i) => Number.isFinite(i.lat) && Number.isFinite(i.lon));
  if (!placed.length) return void toast('info', tr('Keine Koordinaten vorhanden', 'No coordinates available'));
  if (!bus.has('map:highlight')) openView('map');
  bus.emit('map:highlight', { items: placed, title });
  if (placed.length === 1) {
    const [{ lon, lat, title: label }] = placed;
    return bus.emit('map:flyTo', { lon, lat, zoom: Math.max(9, useMap.getState().zoom), label });
  }
  const bbox = placed.reduce<BBox>(
    ([w, s, e, n], i) => [Math.min(w, i.lon), Math.min(s, i.lat), Math.max(e, i.lon), Math.max(n, i.lat)],
    [180, 90, -180, -90],
  );
  bus.emit('map:fitBounds', { bbox, padding: 60 });
}

export type CaseItemKind =
  | 'entity' | 'document' | 'article' | 'event' | 'location' | 'map_view' | 'graph_view' | 'search' | 'webcam' | 'conversation' | 'report' | 'url';
export interface CaseRef { kind: CaseItemKind | 'geoitem'; id?: string; label: string; data?: unknown }

/** Legt etwas im angegebenen oder aktiven Fall ab. false = nicht abgelegt, der Grund wurde gemeldet. */
export async function addToCase(ref: CaseRef, caseId = useSelection.getState().activeCaseId ?? undefined): Promise<boolean> {
  if (!caseId) {
    // Den Knopf gibt es nur, wenn die Ansicht in diesem Build vorhanden ist
    const cases = !registry.views.size || registry.views.has('cases');
    toast('info', tr('Kein Fall aktiv. Bitte zuerst einen Fall öffnen.', 'No active case. Please open a case first.'),
      cases ? { label: tr('Fälle öffnen', 'Open cases'), run: () => openView('cases') } : undefined);
    return false;
  }
  try {
    // Kartenobjekte werden samt Inhalt abgelegt, weil nicht jede Ebene ihren Verlauf speichert
    const kind = ref.kind === 'geoitem' ? 'event' : ref.kind;
    await db.save('case_items', { case_id: caseId, kind, ref_id: ref.id ?? null, label: ref.label, payload_json: ref.data ?? null });
    bus.emit('case:changed', { caseId });
    toast('ok', tr(`Zum Fall hinzugefügt: ${ref.label}`, `Added to case: ${ref.label}`));
    return true;
  } catch (e) {
    if (e instanceof CoreError && e.code === 'conflict') toast('info', tr('Bereits in diesem Fall enthalten', 'Already part of this case'));
    else toastError(tr('Nicht hinzugefügt', 'Not added'), e);
    return false;
  }
}

/**
 * Gibt es GOTHAM AI in diesem Build? Ein registriertes Panel oder eine Ansicht genügt, auch wenn das Modul noch lädt (`ai:ask`
 * wartet darauf). Ohne jede registrierte Ansicht (Start vor den Modulen, Tests) wird nicht abgelehnt.
 */
const aiPresent = () => !registry.views.size || registry.panels.has('ai') || registry.views.has('ai') || bus.has('ai:ask');

/** Öffnet das KI-Panel mit einer vorbereiteten Frage. Gesendet wird erst nach Bestätigung im Panel. */
export function askAi(prompt: string, ctx?: AiContextRef[]): void {
  if (!getSetting('ai.enabled')) {
    return void toast('info', tr('GOTHAM AI ist in den Einstellungen deaktiviert.', 'GOTHAM AI is disabled in settings.'));
  }
  // Ohne KI-Bereich bliebe der Auftrag 30 s liegen und verfiele still
  if (!aiPresent()) return void toast('info', tr('GOTHAM AI ist in diesem Build nicht enthalten.', 'GOTHAM AI is not part of this build.'));
  useUi.getState().set({ aiOpen: true });
  bus.emit('ai:ask', { prompt, context: ctx });
}

/** Desktop-Meldung; ohne Berechtigung oder Hülle als Hinweis in der App. */
export async function notify(title: string, body: string): Promise<void> {
  const inApp = () => void toast('info', body ? `${title}: ${body}` : title);
  if (!getSetting('notifications.desktop')) return inApp();
  try {
    if (IN_TAURI) await shellCall('notify', { title, body });
    else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification(title, { body });
    else inApp();
  } catch (e) {
    console.error('Desktop-Meldung fehlgeschlagen', e);
    inApp();
  }
}

/* ── Export der aktuellen Ansicht ─────────────────────────────────────── */
export interface ExportFormat extends Bi { id: string }
export interface Exporter { formats: ExportFormat[]; run(formatId: string): void | Promise<void> }
const exporters = new Map<string, Exporter>();

/** Meldet den Export einer Ansicht für Ctrl+E an. Rückgabe meldet ihn ab (useEffect). */
export function registerExporter(viewId: string, exporter: Exporter): () => void {
  exporters.set(viewId, exporter);
  return () => { if (exporters.get(viewId) === exporter) exporters.delete(viewId); };
}

/** Exportiert die aktive Ansicht; bei mehreren Formaten erscheint eine Auswahl. */
export function exportActiveView(formatId?: string): void {
  const exporter = exporters.get(activeView(useUi.getState()));
  if (!exporter?.formats.length) return void toast('info', tr('Diese Ansicht hat nichts zu exportieren.', 'This view has nothing to export.'));
  const run = async (id: string) => {
    try { await exporter.run(id); } catch (e) { toastError(tr('Export fehlgeschlagen', 'Export failed'), e); }
  };
  const single = formatId ?? (exporter.formats.length === 1 ? exporter.formats[0].id : null);
  if (single) return void run(single);
  openMenu({ clientX: window.innerWidth / 2 - 100, clientY: 90 }, exporter.formats.map((f) => ({ label: tr(f.de, f.en), run: () => void run(f.id) })));
}

/* ── Rückgängig, Vollbild, Befehle ────────────────────────────────────── */
async function step(cmd: 'audit.undo' | 'audit.redo', done: string, nothing: string): Promise<void> {
  try {
    const result = await rpc(cmd, {});
    if (!result) return void toast('info', nothing);
    bus.emit('data:changed', { table: '*' });
    toast('ok', `${done}: ${result.label}`);
  } catch (e) {
    toastError(done, e);
  }
}
export const undo = () => step('audit.undo', tr('Rückgängig', 'Undo'), tr('Nichts rückgängig zu machen', 'Nothing to undo'));
export const redo = () => step('audit.redo', tr('Wiederholen', 'Redo'), tr('Nichts zu wiederholen', 'Nothing to redo'));

export async function toggleFullscreen(): Promise<void> {
  try {
    if (IN_TAURI) {
      const win = getCurrentWindow();
      await win.setFullscreen(!(await win.isFullscreen()));
    } else if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch (e) {
    toastError(tr('Vollbild nicht möglich', 'Fullscreen not possible'), e);
  }
}

/** Führt einen registrierten Befehl aus und meldet Fehler. false = unbekannter Befehl */
export function runCommand(id: string): boolean {
  const command = registry.commands.get(id);
  if (!command) return false;
  void (async () => {
    try { await command.run(); } catch (e) { toastError(tr(command.de, command.en), e); }
  })();
  return true;
}
