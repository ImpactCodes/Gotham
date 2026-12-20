/** Aktionen an Objekten mit Rückmeldung an den Nutzer: Fall, Karte, Graph, Löschen, Trennen, Export. */
import { Bot, Copy, FolderPlus, GitCompareArrows, MapPin, Merge, Pencil, SquareArrowOutUpRight, Trash2, Waypoints } from 'lucide-react';
import { addToCase, askAi, showOnMap } from '@/core/actions';
import { bus } from '@/core/bus';
import { saveText, toCsv } from '@/core/export';
import { tr } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { openView, toast, toastError, type MenuItem } from '@/core/store';
import type { GeoItem } from '@/core/types';
import { confirmDialog } from '@/ui';
import { deleteObject, MAX_COMPARE, tableExport, unmergeObjects, type ObjectColumn, type ObjectTableRow } from './logic';
import { openObject } from './parts';
import { showObjectDialog } from './state';

export interface ObjectLike { id: string; name: string; lat?: number | null; lon?: number | null; type?: string; country?: string | null }

export async function objectsToCase(objects: ObjectLike[]): Promise<void> {
  for (const o of objects) if (!(await addToCase({ kind: 'entity', id: o.id, label: o.name }))) return;
}

export function objectsOnMap(objects: ObjectLike[]): void {
  const now = Date.now();
  const items = objects.filter((o) => o.lat != null && o.lon != null).map((o): GeoItem => ({
    id: `entity:${o.id}`, layerId: 'objects', lat: o.lat as number, lon: o.lon as number, title: o.name, category: o.type, country: o.country ?? undefined,
    fetchedAt: now, sourceId: 'gotham-objects', sourceName: tr('Object Explorer', 'Object Explorer'), props: { kind: 'entity', refId: o.id },
  }));
  if (!items.length) return void toast('info', tr('Keines der gewählten Objekte hat Koordinaten.', 'None of the selected objects has coordinates.'));
  showOnMap(items, tr('Objekte', 'Objects'));
  if (items.length < objects.length) toast('info', tr(`${objects.length - items.length} Objekte ohne Koordinaten sind nicht auf der Karte.`, `${objects.length - items.length} objects without coordinates are not on the map.`));
}

export function objectsInGraph(objects: ObjectLike[]): void {
  if (!registry.views.has('graph')) return void toast('info', tr('Die Graphansicht ist in diesem Build noch nicht enthalten.', 'The graph view is not part of this build yet.'));
  bus.emit('graph:open', { entityIds: objects.map((o) => o.id), expand: objects.length === 1, title: objects.length === 1 ? objects[0].name : undefined });
  openView('graph');
}

export function compareObjects(ids: string[]): void {
  const unique = [...new Set(ids)];
  if (unique.length < 2) return void toast('info', tr('Zum Vergleichen mindestens zwei Objekte auswählen.', 'Select at least two objects to compare.'));
  if (unique.length > MAX_COMPARE) toast('info', tr(`Verglichen werden die ersten ${MAX_COMPARE} der ${unique.length} gewählten Objekte.`, `The first ${MAX_COMPARE} of the ${unique.length} selected objects are compared.`));
  showObjectDialog({ kind: 'compare', ids: unique.slice(0, MAX_COMPARE) });
}

export async function deleteObjectsAsk(objects: ObjectLike[]): Promise<boolean> {
  if (!objects.length) return false;
  const one = objects.length === 1;
  const ok = await confirmDialog({
    title: one ? tr(`„${objects[0].name}“ löschen?`, `Delete "${objects[0].name}"?`) : tr(`${objects.length} Objekte löschen?`, `Delete ${objects.length} objects?`),
    text: tr('Gelöscht werden die Objekte samt Eigenschaften und Beziehungen. Rückgängig über Strg+Z.', 'The objects are deleted with their properties and relationships. Undo with Ctrl+Z.'),
    confirm: tr('Löschen', 'Delete'), danger: true,
  });
  if (!ok) return false;
  const group = crypto.randomUUID();
  let done = 0;
  try {
    for (const o of objects) { await deleteObject(o.id, group); done++; }
    toast('ok', one ? tr(`„${objects[0].name}“ gelöscht`, `"${objects[0].name}" deleted`) : tr(`${done} Objekte gelöscht`, `${done} objects deleted`));
    return true;
  } catch (e) {
    toastError(tr(`Nach ${done} von ${objects.length} abgebrochen`, `Stopped after ${done} of ${objects.length}`), e);
    return done > 0;
  }
}

/** Trennt eine Verschmelzung und sagt, was daraus wurde. */
export async function doUnmerge(mergeId: string): Promise<boolean> {
  try {
    const r = await unmergeObjects(mergeId);
    if (r.status === 'unmerged') { toast('ok', tr('Verschmelzung getrennt. Beide Objekte bestehen wieder für sich; spätere Bearbeitungen bleiben erhalten.', 'Merge undone. Both objects exist separately again; later edits are kept.')); return true; }
    if (r.status === 'blocked_by_later') toast('warn', tr(r.message.de, r.message.en));
    else if (r.status === 'already_undone') toast('info', tr('Diese Verschmelzung ist bereits getrennt.', 'This merge has already been undone.'));
    else toast('error', tr('Die Verschmelzung gibt es nicht mehr.', 'The merge no longer exists.'));
    return false;
  } catch (e) { toastError(tr('Trennen fehlgeschlagen', 'Unmerge failed'), e); return false; }
}

export async function exportObjects(rows: ObjectTableRow[], columns: ObjectColumn[], total: number | null): Promise<void> {
  if (!rows.length) return void toast('info', tr('Es gibt keine Objekte zum Exportieren.', 'There are no objects to export.'));
  const label = (c: ObjectColumn) => tr(c.label.de, c.label.en);
  await saveText(`objekte-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(tableExport(rows, columns, label), { columns: columns.map(label) }));
  toast('ok', total != null && total > rows.length
    ? tr(`${rows.length} geladene von ${total} Objekten exportiert`, `${rows.length} loaded of ${total} objects exported`)
    : tr(`${rows.length} Objekte exportiert`, `${rows.length} objects exported`));
}

export async function copyText(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); toast('ok', tr('Kopiert', 'Copied')); } catch { toast('error', tr('Kopieren nicht möglich', 'Copy failed')); }
}

/** Kontextmenü einer Tabellenzeile; `rows` ist die Auswahl, falls die Zeile dazugehört. */
export function objectMenu(row: ObjectTableRow, rows: ObjectTableRow[]): MenuItem[] {
  const many = rows.length > 1;
  return [
    { label: tr('Objektakte in eigenem Fenster', 'Object file in its own window'), icon: SquareArrowOutUpRight, run: () => void openObject(row.id) },
    { label: tr('Bearbeiten', 'Edit'), icon: Pencil, disabled: many, run: () => showObjectDialog({ kind: 'edit', id: row.id }) },
    { separator: true },
    { label: many ? tr(`${rows.length} Objekte vergleichen`, `Compare ${rows.length} objects`) : tr('Vergleichen (mindestens zwei auswählen)', 'Compare (select at least two)'), icon: GitCompareArrows, disabled: rows.length < 2, run: () => compareObjects(rows.map((r) => r.id)) },
    { label: tr('Verschmelzen … (genau zwei auswählen)', 'Merge … (select exactly two)'), icon: Merge, disabled: rows.length !== 2, run: () => showObjectDialog({ kind: 'merge', winnerId: rows[0].id, loserId: rows[1].id }) },
    { separator: true },
    { label: tr('Zum aktiven Fall hinzufügen', 'Add to active case'), icon: FolderPlus, run: () => void objectsToCase(rows) },
    { label: tr('Auf der Karte zeigen', 'Show on map'), icon: MapPin, disabled: !rows.some((r) => r.lat != null && r.lon != null), run: () => objectsOnMap(rows) },
    { label: tr('Im Graphen öffnen', 'Open in graph'), icon: Waypoints, run: () => objectsInGraph(rows) },
    { label: tr('GOTHAM AI dazu fragen', 'Ask GOTHAM AI about it'), icon: Bot, disabled: many, run: () => askAi(tr(`Was ist über „${row.name}“ bekannt?`, `What is known about "${row.name}"?`), [{ kind: 'entity', id: row.id, label: row.name }]) },
    { separator: true },
    { label: tr('Objekt-ID kopieren', 'Copy object id'), icon: Copy, disabled: many, run: () => void copyText(row.id) },
    { label: many ? tr(`${rows.length} Objekte löschen`, `Delete ${rows.length} objects`) : tr('Löschen', 'Delete'), icon: Trash2, danger: true, run: () => void deleteObjectsAsk(rows) },
  ];
}
