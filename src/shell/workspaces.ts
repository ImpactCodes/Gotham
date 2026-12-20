/** Workspaces = gespeicherte Arbeitslayouts (Tabs, Panels, Fenster, Splitter) in der Tabelle `workspaces`. */
import { create } from 'zustand';
import { tr } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { saveSession, switchWorkspace } from '@/core/session';
import { getSetting } from '@/core/settings';
import { toast, toastError } from '@/core/store';
import { arrangementKey, copyArrangement } from './layout';

export interface WorkspaceRow { id: string; name: string; updatedAt: number | null }
export const DEFAULT_WORKSPACE = 'default';
const DEFAULT_NAME = 'Standard';

export const useWorkspaces = create<{ list: WorkspaceRow[]; loaded: boolean }>(() => ({ list: [{ id: DEFAULT_WORKSPACE, name: DEFAULT_NAME, updatedAt: null }], loaded: false }));

/** Liest die Liste. Der aktive Workspace steht auch dann darin, wenn er noch nie gespeichert wurde. */
export async function loadWorkspaces(): Promise<void> {
  const rows = await rpc('repo.list', { table: 'workspaces', orderBy: [{ col: 'created_at' }], limit: 500 });
  const list: WorkspaceRow[] = rows.map((r) => ({ id: String(r.id), name: String(r.name ?? r.id), updatedAt: r.updated_at ?? null }));
  const active = getSetting('workspace.active');
  if (!list.some((w) => w.id === active)) list.unshift({ id: active, name: active === DEFAULT_WORKSPACE ? DEFAULT_NAME : active, updatedAt: null });
  useWorkspaces.setState({ list, loaded: true });
}

/**
 * Legt die Zeile des aktiven Workspace an, falls sie fehlt. Muss vor `restoreSession()` laufen: Die Sitzung vergibt sonst
 * beim ersten Speichern selbst den Namen „Standard“ und überschriebe damit eine frühere Umbenennung.
 */
export async function ensureWorkspace(): Promise<void> {
  const id = getSetting('workspace.active');
  if (await rpc('repo.get', { table: 'workspaces', id })) return;
  await rpc('repo.upsert', { table: 'workspaces', row: { id, name: id === DEFAULT_WORKSPACE ? DEFAULT_NAME : id }, actor: 'system' });
}

export const activeWorkspaceName = (list: WorkspaceRow[], id: string) => list.find((w) => w.id === id)?.name ?? (id === DEFAULT_WORKSPACE ? DEFAULT_NAME : id);

async function guarded(what: string, fn: () => Promise<void>) {
  try { await fn(); } catch (e) { toastError(what, e); }
}

export const openWorkspace = (id: string) => guarded(tr('Workspace nicht geöffnet', 'Workspace not opened'), async () => {
  if (id === getSetting('workspace.active')) return;
  await switchWorkspace(id);
  await loadWorkspaces();
});

/** Legt einen Workspace an und wechselt dorthin. `copy`: mit dem aktuellen Layout, sonst mit der Standardanordnung. */
export const createWorkspace = (name: string, copy: boolean) => guarded(tr('Workspace nicht angelegt', 'Workspace not created'), async () => {
  const from = getSetting('workspace.active');
  await saveSession();
  const current = copy ? await rpc('repo.get', { table: 'workspaces', id: from }) : null;
  const row = await rpc('repo.upsert', { table: 'workspaces', row: { name, layout_json: current?.layout_json ?? null } });
  if (copy) copyArrangement(from, String(row.id));
  await switchWorkspace(String(row.id));
  await loadWorkspaces();
  toast('ok', tr(`Workspace „${name}“ angelegt`, `Workspace “${name}” created`));
});

export const renameWorkspace = (id: string, name: string) => guarded(tr('Workspace nicht umbenannt', 'Workspace not renamed'), async () => {
  await rpc('repo.upsert', { table: 'workspaces', row: { id, name } });
  await loadWorkspaces();
});

/** Löscht einen Workspace. Der letzte bleibt bestehen; ist er aktiv, wird vorher gewechselt. */
export const deleteWorkspace = (id: string) => guarded(tr('Workspace nicht gelöscht', 'Workspace not deleted'), async () => {
  const { list } = useWorkspaces.getState();
  const other = list.find((w) => w.id !== id);
  if (!other) return;
  if (id === getSetting('workspace.active')) await switchWorkspace(other.id);
  await rpc('repo.delete', { table: 'workspaces', id });
  await rpc('settings.delete', { key: arrangementKey(id) }).catch(() => {});
  await loadWorkspaces();
});
