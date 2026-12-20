/** Aktionen an Fällen und Fallobjekten mit Rückmeldung an den Nutzer. Fehler werden gemeldet, nie verschluckt. */
import { Archive, ArchiveRestore, Copy, Download, FileDown, FolderOpen, HardDriveDownload, Pencil, Trash2 } from 'lucide-react';
import { openExternal, showOnMap } from '@/core/actions';
import { bus } from '@/core/bus';
import { saveText } from '@/core/export';
import { fmtBytes } from '@/core/format';
import { tr } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { openView, openWindow, toast, toastError, type MenuItem } from '@/core/store';
import type { GeoItem } from '@/core/types';
import { confirmDialog } from '@/ui';
import { openObject } from '@/modules/objects/parts';
import {
  archive, backupCase, caseJson, caseMarkdown, closeCase, deleteCase, duplicate, exportCase, loadCase, openCase, removeItem, unarchive,
  type CaseItemView, type CaseSummary,
} from './logic';
import { showDialog } from './state';

export async function doArchive(c: CaseSummary): Promise<void> {
  try {
    await archive(c.id);
    toast('ok', tr(`${c.caseNo} archiviert. Der Fall bleibt vollständig erhalten und durchsuchbar.`, `${c.caseNo} archived. The case stays complete and searchable.`), { label: tr('Zurückholen', 'Bring back'), run: () => void doUnarchive(c) });
  } catch (e) { toastError(tr('Nicht archiviert', 'Not archived'), e); }
}

export async function doUnarchive(c: CaseSummary): Promise<void> {
  try {
    const row = await unarchive(c.id);
    toast('ok', tr(`${c.caseNo} aus dem Archiv geholt (Status: ${row.status})`, `${c.caseNo} taken out of the archive (status: ${row.status})`));
  } catch (e) { toastError(tr('Nicht zurückgeholt', 'Not brought back'), e); }
}

export async function doDuplicate(c: CaseSummary): Promise<void> {
  try {
    const r = await duplicate(c.id);
    openCase(r.case.id);
    const extra = [
      r.copied.claims && tr(`${r.copied.claims} Aussagen mit ${r.copied.evidence} Fundstellen`, `${r.copied.claims} claims with ${r.copied.evidence} passages`),
      r.copied.mapLayouts + r.copied.graphLayouts > 0 && tr(`${r.copied.mapLayouts + r.copied.graphLayouts} Ansichten`, `${r.copied.mapLayouts + r.copied.graphLayouts} views`),
      r.copied.locations && tr(`${r.copied.locations} Orte`, `${r.copied.locations} places`),
    ].filter(Boolean).join(', ');
    const left = r.notCopied.conversations + r.notCopied.reports;
    toast('ok', tr(
      `Kopie angelegt: ${r.case.case_no}${extra ? ` (zusätzlich ${extra})` : ''}.${left ? ` Nicht kopiert: ${r.notCopied.conversations} KI-Unterhaltungen, ${r.notCopied.reports} Berichte.` : ''}`,
      `Copy created: ${r.case.case_no}${extra ? ` (plus ${extra})` : ''}.${left ? ` Not copied: ${r.notCopied.conversations} AI conversations, ${r.notCopied.reports} reports.` : ''}`,
    ));
  } catch (e) { toastError(tr('Nicht dupliziert', 'Not duplicated'), e); }
}

export type ExportKind = 'archive' | 'backup' | 'markdown' | 'json';

export async function doExport(c: CaseSummary, kind: ExportKind): Promise<void> {
  try {
    if (kind === 'archive' || kind === 'backup') {
      const a = kind === 'backup' ? await backupCase(c.id) : await exportCase(c.id, { includeDocuments: false });
      toast('ok', tr(
        `${kind === 'backup' ? 'Sicherung' : 'Fallarchiv'} gespeichert: ${a.path ?? a.fileName} (${fmtBytes(a.size)}${a.includesDocuments ? ', mit Originaldateien' : ', ohne Originaldateien'})`,
        `${kind === 'backup' ? 'Backup' : 'Case archive'} saved: ${a.path ?? a.fileName} (${fmtBytes(a.size)}${a.includesDocuments ? ', with original files' : ', without original files'})`,
      ));
      return;
    }
    const file = await loadCase(c.id);
    if (!file) return void toast('error', tr('Den Fall gibt es nicht mehr.', 'The case no longer exists.'));
    const name = `${c.caseNo}-${kind === 'markdown' ? 'uebersicht.md' : 'uebersicht.json'}`;
    await saveText(name, kind === 'markdown' ? caseMarkdown(file) : caseJson(file));
    toast('ok', tr(`Übersicht exportiert: ${name}`, `Overview exported: ${name}`));
  } catch (e) { toastError(tr('Export fehlgeschlagen', 'Export failed'), e); }
}

export async function doDelete(c: CaseSummary): Promise<void> {
  const ok = await confirmDialog({
    title: tr(`Fall ${c.caseNo} löschen?`, `Delete case ${c.caseNo}?`),
    text: tr(`„${c.title}“ wird samt Fallobjekten, Notizen, Hypothesen, Aussagen und gespeicherten Ansichten gelöscht. Verknüpfte Objekte, Dokumente und Meldungen selbst bleiben. Rückgängig über Strg+Z. Zum Aufbewahren stattdessen archivieren.`,
      `"${c.title}" is deleted with its case items, notes, hypotheses, claims and saved views. Linked objects, documents and reports themselves remain. Undo with Ctrl+Z. To keep it, archive it instead.`),
    confirm: tr('Fall löschen', 'Delete case'), danger: true,
  });
  if (!ok) return;
  try {
    await deleteCase(c.id);
    closeCase(c.id);
    toast('ok', tr(`${c.caseNo} gelöscht`, `${c.caseNo} deleted`));
  } catch (e) { toastError(tr('Nicht gelöscht', 'Not deleted'), e); }
}

export const exportMenu = (c: CaseSummary): MenuItem[] => [
  { label: tr('Fallarchiv (.gcase.zip, ohne Originaldateien)', 'Case archive (.gcase.zip, without original files)'), icon: Download, run: () => void doExport(c, 'archive') },
  { label: tr('Vollständige Sicherung (mit Originaldateien)', 'Full backup (with original files)'), icon: HardDriveDownload, run: () => void doExport(c, 'backup') },
  { separator: true },
  { label: tr('Übersicht als Markdown', 'Overview as Markdown'), icon: FileDown, run: () => void doExport(c, 'markdown') },
  { label: tr('Übersicht als JSON', 'Overview as JSON'), icon: FileDown, run: () => void doExport(c, 'json') },
];

export function caseMenu(c: CaseSummary): MenuItem[] {
  const archived = c.status === 'archived';
  return [
    { label: tr('Öffnen', 'Open'), icon: FolderOpen, run: () => openCase(c.id) },
    { label: tr('Bearbeiten', 'Edit'), icon: Pencil, run: () => showDialog({ kind: 'edit', id: c.id }) },
    { separator: true },
    archived
      ? { label: tr('Aus dem Archiv zurückholen', 'Bring back from archive'), icon: ArchiveRestore, run: () => void doUnarchive(c) }
      : { label: tr('Archivieren', 'Archive'), icon: Archive, run: () => void doArchive(c) },
    { label: tr('Duplizieren', 'Duplicate'), icon: Copy, run: () => void doDuplicate(c) },
    { label: tr('Exportieren', 'Export'), icon: Download, items: exportMenu(c) },
    { separator: true },
    { label: tr('Löschen', 'Delete'), icon: Trash2, danger: true, run: () => void doDelete(c) },
  ];
}

const isPoint = (v: unknown): v is { lat: number; lon: number } =>
  !!v && typeof v === 'object' && Number.isFinite((v as { lat?: unknown }).lat) && Number.isFinite((v as { lon?: unknown }).lon);

/** Kartenobjekt aus einem Fallobjekt: der mit abgelegte Inhalt, sonst der verknüpfte Eintrag. */
function geoOf(item: CaseItemView): GeoItem | null {
  const p = item.payload;
  const row = item.target;
  const at = isPoint(p) ? p : isPoint(row) ? row : null;
  if (!at) return null;
  const src = (isPoint(p) ? p : row) as Record<string, unknown>;
  return {
    id: item.refId ?? `case-item:${item.id}`, layerId: typeof src.layerId === 'string' ? src.layerId : 'case-items', lat: at.lat, lon: at.lon, title: item.label,
    fetchedAt: typeof src.fetchedAt === 'number' ? src.fetchedAt : item.addedAt,
    sourceId: typeof src.sourceId === 'string' ? src.sourceId : typeof src.source_id === 'string' ? src.source_id : 'gotham-case',
    sourceName: typeof src.sourceName === 'string' ? src.sourceName : tr('Fallakte', 'Case file'),
  };
}

/** Wohin „Öffnen“ bei einem Fallobjekt führt; null = dafür gibt es in diesem Build keine Ansicht. */
export function itemTarget(item: CaseItemView): { label: string; run: () => void | Promise<void> } | null {
  const onMap = (g: GeoItem) => ({ label: tr('Auf der Karte zeigen', 'Show on map'), run: () => showOnMap([g], item.label) });
  switch (item.kind) {
    case 'entity': return item.refId && !item.missing ? { label: tr('Objektakte öffnen', 'Open object file'), run: () => void openObject(item.refId as string) } : null;
    case 'article': return item.refId && !item.missing && registry.windows.has('article') ? { label: tr('Meldung öffnen', 'Open report'), run: () => void openWindow('article', { id: item.refId }, { id: `article:${item.refId}` }) } : null;
    case 'url': return item.refId ? { label: tr('Im Browser öffnen', 'Open in browser'), run: () => void openExternal(item.refId as string) } : null;
    case 'search': {
      const req = item.payload as { text?: unknown } | null;
      if (typeof req?.text !== 'string') return null;
      return {
        label: tr('Suche erneut ausführen', 'Run search again'),
        run: async () => {
          // gleiche Abfrage samt Filtern; der Bus `search:open` kennt nur den Text
          const s = await import('@/modules/search/state');
          openView('search');
          await s.searchFor(req.text as string, s.toFilters(req as never));
        },
      };
    }
    case 'map_view': {
      const v = item.payload as { center?: unknown; zoom?: unknown } | null;
      const c = Array.isArray(v?.center) && v.center.length === 2 && v.center.every((n) => Number.isFinite(n)) ? (v.center as [number, number]) : null;
      return c ? { label: tr('Ausschnitt auf der Karte anfahren', 'Go to this section on the map'), run: () => { openView('map'); bus.emit('map:flyTo', { lon: c[0], lat: c[1], zoom: typeof v?.zoom === 'number' ? v.zoom : undefined }); } } : null;
    }
    case 'event': case 'location': case 'webcam': { const g = geoOf(item); return g ? onMap(g) : null; }
    default: return null;
  }
}

export async function openItem(item: CaseItemView): Promise<void> {
  const target = itemTarget(item);
  if (!target) {
    return void toast('info', item.missing
      ? tr('Der verknüpfte Eintrag existiert nicht mehr. Der Verweis bleibt in der Akte stehen.', 'The linked entry no longer exists. The reference stays in the file.')
      : tr('Für diese Art von Eintrag gibt es in diesem Build noch keine eigene Ansicht.', 'This build has no dedicated view for this kind of entry yet.'));
  }
  try { await target.run(); } catch (e) { toastError(target.label, e); }
}

export async function removeItemAsk(caseId: string, item: CaseItemView): Promise<void> {
  const ok = await confirmDialog({
    title: tr('Aus dem Fall entfernen?', 'Remove from the case?'),
    text: tr(`„${item.label}“ wird nur aus diesem Fall genommen. Der Eintrag selbst bleibt erhalten.`, `"${item.label}" is only taken out of this case. The entry itself remains.`),
    confirm: tr('Entfernen', 'Remove'),
  });
  if (!ok) return;
  try { await removeItem(caseId, item.id); } catch (e) { toastError(tr('Nicht entfernt', 'Not removed'), e); }
}
