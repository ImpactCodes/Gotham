/**
 * Aktionen des Graphen für Menüs, Werkzeugleiste, Kürzel und Bus: Laden, Search Around, verwandte Objekte, Fundstellen,
 * kürzeste Verbindung, Layout, Gruppierung, Ansichten speichern und laden, Export. Inhalte ändern sich nur über die Logik;
 * die Ansicht (Lage, Fixierung, Ausblenden, Gruppierung) hat eigenes Undo/Redo.
 */
import { addToCase, askAi, openExternal, showOnMap } from '@/core/actions';
import { db } from '@/core/db';
import { saveBytes, saveText } from '@/core/export';
import { tr } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { openView, openWindow, toast, toastError } from '@/core/store';
import type { GeoItem } from '@/core/types';
import { tokenColor } from '@/ui';
import {
  clusters, deleteGraphView, entityEvidence, filterGraph, GraphView, groupNodes, loadAround, loadCaseGraph, loadGraphView,
  objectTypeLabel, OBJECT_TYPES, relatedDocuments, RELATED_TYPES, relationshipEvidence, saveGraphView, searchAround, showPath, toGraphML, toSvg,
  type AroundOptions, type EvidenceRef, type Grouping, type LayoutKind, type MergeResult,
} from './logic';
import { bump, emptyView, graphOf, quietly, useGraphUi } from './state';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const label = (id: string) => { const g = graphOf(); return g.hasNode(id) ? g.getNodeAttribute(id, 'label') : id; };

async function busy<T>(text: string, run: () => Promise<T>): Promise<T | null> {
  useGraphUi.setState({ busy: text, error: null });
  try { return await run(); } catch (e) {
    useGraphUi.setState({ error: `${text}: ${message(e)}` });
    toastError(text, e);
    return null;
  } finally { useGraphUi.setState({ busy: null }); }
}

/** Ergebnis einer Abfrage ehrlich melden: gekürzt, ausgeblendete Treffer, Beziehungen ohne geladene Enden. */
function report(r: MergeResult, what: string) {
  const parts: string[] = [tr(`${what}: ${r.addedNodes.length} Objekte und ${r.addedEdges.length} Beziehungen neu`, `${what}: ${r.addedNodes.length} objects and ${r.addedEdges.length} relationships added`)];
  if (r.truncated) parts.push(tr(`gekürzt, ${r.omitted} Nachbarn ausgelassen (Höchstzahl ${useGraphUi.getState().limit})`, `truncated, ${r.omitted} neighbours left out (limit ${useGraphUi.getState().limit})`));
  if (r.hiddenHits.length) parts.push(tr(`${r.hiddenHits.length} Treffer bleiben ausgeblendet`, `${r.hiddenHits.length} hits stay hidden`));
  if (r.danglingEdges) parts.push(tr(`${r.danglingEdges} Beziehungen führen zu nicht geladenen Objekten`, `${r.danglingEdges} relationships lead to objects not loaded`));
  useGraphUi.setState({ notice: parts.join(' · ') });
  if (!r.addedNodes.length && !r.addedEdges.length) toast('info', tr(`${what}: nichts Neues gefunden.`, `${what}: nothing new found.`));
}

/** Neue Objekte ordnen: nur die neuen bewegen sich, vorhandene bleiben stehen. */
async function placeNew(ids: string[]) {
  const { view } = useGraphUi.getState();
  if (!ids.length || view.graph.order < 3) return;
  try { await view.layout('force', { only: ids, visible: filterGraph(view.graph, useGraphUi.getState().filter) }); } catch { /* Positionen aus dem Zusammenführen bleiben */ }
}

/** Bus `graph:open`: Objekte laden. Mit `expand` samt direkten Nachbarn. Ein leerer Graph wird ersetzt, sonst wird ergänzt. */
export async function openEntities(ids: string[], o: { expand?: boolean; title?: string; replace?: boolean } = {}) {
  const unique = [...new Set(ids)].filter(Boolean);
  if (!unique.length) return;
  const { view, limit, includeProposed } = useGraphUi.getState();
  await busy(tr('Objekte werden geladen', 'Loading objects'), async () => {
    if (o.replace || !view.graph.order) {
      const graph = await loadAround(unique, { depth: o.expand ? 1 : 0, limit, includeProposed });
      const next = new GraphView(graph);
      useGraphUi.setState({ view: next, title: o.title ?? null, selected: unique.filter((id) => graph.hasNode(id)).slice(0, 1), edge: null, path: null, groups: [], clusterInfo: null, saved: null, inspect: null });
      if (graph.order > 2) await next.layout('force', {});
      useGraphUi.setState({ notice: graph.getAttribute('truncated') ? tr(`Ergebnis gekürzt (Höchstzahl ${limit} Objekte, ${graph.getAttribute('omitted') ?? 0} ausgelassen).`, `Result truncated (limit ${limit} objects, ${graph.getAttribute('omitted') ?? 0} left out).`) : null });
    } else {
      const r = await quietly(() => searchAround(view.graph, unique, { depth: o.expand ? 1 : 0, limit, includeProposed }));
      report(r, tr('Hinzugefügt', 'Added'));
      await placeNew(r.addedNodes);
      useGraphUi.setState({ selected: unique.filter((id) => view.graph.hasNode(id)).slice(0, 1), edge: null });
    }
    bump();
  });
}

export async function loadCase(caseId: string, title?: string) {
  await busy(tr('Fall wird geladen', 'Loading case'), async () => {
    const graph = await loadCaseGraph(caseId);
    const next = new GraphView(graph);
    useGraphUi.setState({ view: next, title: title ?? null, selected: [], edge: null, path: null, groups: [], clusterInfo: null, saved: null, inspect: null, notice: null });
    if (graph.order > 2) await next.layout('force', {});
    if (!graph.order) toast('info', tr('Der Fall enthält noch keine Objekte.', 'The case contains no objects yet.'));
    bump();
  });
}

export function clearGraph() {
  useGraphUi.getState().view.cancelLayout();
  useGraphUi.setState({ view: emptyView(), title: null, selected: [], edge: null, path: null, groups: [], clusterInfo: null, saved: null, inspect: null, notice: null, error: null });
  bump();
}

/** Search Around mit Einstellungen (Tiefe, Objekt- und Beziehungstypen, Zeitpunkt). */
export async function around(ids: string[], o: AroundOptions & { what?: string } = {}) {
  const { view, limit, includeProposed } = useGraphUi.getState();
  await busy(o.what ?? 'Search Around', async () => {
    const r = await quietly(() => searchAround(view.graph, ids, { limit, includeProposed, ...o }));
    report(r, o.what ?? 'Search Around');
    await placeNew(r.addedNodes);
    bump();
  });
}

export const RELATED: Record<'organizations' | 'events' | 'locations', { de: string; en: string; types: string[] }> = {
  organizations: { de: 'Verwandte Organisationen', en: 'Related Organizations', types: RELATED_TYPES.organizations },
  events: { de: 'Verwandte Ereignisse', en: 'Related Events', types: RELATED_TYPES.events },
  locations: { de: 'Verwandte Orte', en: 'Related Locations', types: RELATED_TYPES.locations },
};
export const related = (id: string, kind: keyof typeof RELATED) => around([id], { depth: 1, entityTypes: RELATED[kind].types, what: tr(RELATED[kind].de, RELATED[kind].en) });

export async function showSources(nodeId: string) {
  useGraphUi.setState({ inspect: { kind: 'sources', nodeId, status: 'loading' }, selected: [nodeId], edge: null });
  try { useGraphUi.setState({ inspect: { kind: 'sources', nodeId, status: 'ok', list: await entityEvidence(nodeId) } }); } catch (e) {
    useGraphUi.setState({ inspect: { kind: 'sources', nodeId, status: 'error', error: message(e) } });
  }
}
export async function showDocuments(nodeId: string) {
  useGraphUi.setState({ inspect: { kind: 'documents', nodeId, status: 'loading' }, selected: [nodeId], edge: null });
  try { useGraphUi.setState({ inspect: { kind: 'documents', nodeId, status: 'ok', rows: await relatedDocuments(nodeId) } }); } catch (e) {
    useGraphUi.setState({ inspect: { kind: 'documents', nodeId, status: 'error', error: message(e) } });
  }
}

export function openObjectFile(id: string) {
  if (!registry.windows.has('entity')) return void toast('info', tr('Die Objektakte ist in diesem Build nicht enthalten.', 'The object file is not part of this build.'));
  openWindow('entity', { id }, { id: `entity:${id}` });
}

export async function nodesToCase(ids: string[]) {
  for (const id of ids) if (!(await addToCase({ kind: 'entity', id, label: label(id) }))) return;
}

export function nodesOnMap(ids: string[]) {
  const g = graphOf();
  const now = Date.now();
  const items = ids.filter((id) => g.hasNode(id)).map((id) => g.getNodeAttributes(id)).filter((a) => a.lat != null && a.lon != null).map((a): GeoItem => ({
    id: `entity:${a.row.id}`, layerId: 'graph', lat: a.lat!, lon: a.lon!, title: a.label, category: a.entityType, country: a.country ?? undefined,
    fetchedAt: now, sourceId: 'gotham-objects', sourceName: tr('Graph', 'Graph'), props: { kind: 'entity', refId: a.row.id },
  }));
  if (!items.length) return void toast('info', tr('Keines der gewählten Objekte hat Koordinaten.', 'None of the selected objects has coordinates.'));
  showOnMap(items, tr('Graph', 'Graph'));
}

export async function compareNodes(ids: string[]) {
  if (ids.length < 2) return void toast('info', tr('Zum Vergleichen mindestens zwei Objekte wählen (Strg+Klick).', 'Select at least two objects to compare (Ctrl+click).'));
  if (!registry.views.has('objects')) return void toast('info', tr('Der Object Explorer ist in diesem Build nicht enthalten.', 'The Object Explorer is not part of this build.'));
  openView('objects');
  (await import('@/modules/objects/actions')).compareObjects(ids);
}

export function askAbout(ids: string[]) {
  const names = ids.map(label);
  askAi(
    ids.length === 1 ? tr(`Was ist über „${names[0]}“ und seine Beziehungen belegt?`, `What is documented about "${names[0]}" and its relationships?`)
      : tr(`Wie hängen ${names.map((n) => `„${n}“`).join(', ')} zusammen? Nenne die Belege.`, `How are ${names.map((n) => `"${n}"`).join(', ')} connected? Cite the evidence.`),
    ids.map((id) => ({ kind: 'entity' as const, id, label: label(id) })),
  );
}

/** Kürzeste Verbindung zwischen zwei Objekten, Ergebnis in die Ansicht einfügen und markieren. */
export async function shortest(from: string, to: string) {
  const { view, includeProposed } = useGraphUi.getState();
  const fromLabel = label(from), toLabel = label(to);
  await busy(tr('Kürzeste Verbindung wird gesucht', 'Searching shortest connection'), async () => {
    const r = await quietly(() => showPath(view.graph, from, to, { includeProposed, maxDepth: 8 }));
    useGraphUi.setState({ path: { ...r, from, to, fromLabel, toLabel }, edge: null });
    await placeNew(r.merge.addedNodes);
    bump();
  });
}

/* ── Fundstelle einer Beziehung ─────────────────────────────────────── */
export function openEvidence(e: EvidenceRef) {
  if (e.kind === 'document' && e.documentId) return openWindow('evidence', { documentId: e.documentId, version: e.version, page: e.page, startChar: e.startChar, endChar: e.endChar });
  if (e.kind === 'article' && e.articleId && registry.windows.has('article')) return openWindow('article', { id: e.articleId }, { id: `article:${e.articleId}` });
  if (e.url) return void openExternal(e.url);
  toast('info', tr('Für diese Fundstelle ist nur das Zitat gespeichert.', 'Only the quote is stored for this passage.'));
}

/**
 * Klick auf eine Beziehung: Die erste Fundstelle (bevorzugt im Dokument) öffnet sich sofort, der Inspektor zeigt alle.
 * Ohne Fundstelle steht dort ausdrücklich „nicht belegt“.
 */
export async function clickEdge(id: string) {
  useGraphUi.setState({ edge: id, selected: [], inspect: null });
  try {
    const list = await relationshipEvidence(id);
    const usable = list.items.filter((e) => !e.missing && e.kind !== 'none');
    const first = usable.find((e) => e.kind === 'document') ?? usable.find((e) => e.kind === 'article');
    if (first) openEvidence(first);
  } catch { /* der Inspektor zeigt den Fehler beim eigenen Laden */ }
}

export async function reviewEdge(id: string, status: 'confirmed' | 'rejected') {
  try {
    await db.save('relationships', { id, status });
    const g = graphOf();
    if (status === 'rejected') { if (g.hasEdge(id)) g.dropEdge(id); useGraphUi.setState({ edge: null }); }
    else if (g.hasEdge(id)) g.mergeEdgeAttributes(id, { status, proposed: false });
    toast('ok', status === 'confirmed' ? tr('Beziehung nach Prüfung übernommen', 'Relationship accepted after review') : tr('Vorschlag verworfen; er kommt nicht wieder', 'Proposal rejected; it will not come back'));
    bump();
  } catch (e) { toastError(tr('Nicht gespeichert', 'Not saved'), e); }
}

/* ── Layout und Gruppen ─────────────────────────────────────────────── */
export async function runLayout(kind: LayoutKind) {
  const { view, filter, keepManual, selected, groups } = useGraphUi.getState();
  if (!view.graph.order) return;
  try {
    const ok = await view.layout(kind, { visible: filterGraph(view.graph, filter), ignoreManual: !keepManual, root: selected[0], groups: kind === 'grid' ? groups : undefined });
    if (ok) bump();
  } catch (e) { toastError(tr('Layout fehlgeschlagen', 'Layout failed'), e); }
}

export async function applyGrouping(grouping: Grouping, record = true) {
  const { view, filter } = useGraphUi.getState();
  if (record) view.setGrouping(grouping);
  if (grouping.by === 'none' || !view.graph.order) { useGraphUi.setState({ groups: [], clusterInfo: null }); return; }
  await busy(tr('Gruppen werden gebildet', 'Building groups'), async () => {
    const visible = filterGraph(view.graph, filter);
    const groups = await groupNodes(view.graph, grouping, { visible });
    let clusterInfo = null;
    if (grouping.by === 'cluster') { const c = await clusters(view.graph, { visible }); clusterInfo = { count: c.count, modularity: c.modularity }; }
    useGraphUi.setState({ groups, clusterInfo });
  });
}

/* ── Ansichten ──────────────────────────────────────────────────────── */
export async function saveView(name: string, o: { asNew?: boolean; caseId?: string | null } = {}) {
  const { view, filter, saved } = useGraphUi.getState();
  return busy(tr('Ansicht wird gespeichert', 'Saving view'), async () => {
    const info = await saveGraphView(view, { id: o.asNew ? undefined : saved?.id, name, filter, caseId: o.caseId });
    useGraphUi.setState({ saved: { id: info.id, name: info.name }, title: info.name });
    toast('ok', tr(`Ansicht gespeichert: ${info.name}`, `View saved: ${info.name}`));
    return info;
  });
}

export async function openView_(id: string) {
  await busy(tr('Ansicht wird geladen', 'Loading view'), async () => {
    const r = await loadGraphView(id);
    useGraphUi.setState({ view: r.view, filter: r.filter, title: r.name, saved: { id: r.id, name: r.name }, selected: [], edge: null, path: null, inspect: null, groups: [], clusterInfo: null });
    const notes: string[] = [];
    if (r.missing.length) notes.push(tr(`${r.missing.length} gespeicherte Objekte gibt es nicht mehr`, `${r.missing.length} saved objects no longer exist`));
    if (r.merged.size) notes.push(tr(`${r.merged.size} Objekte wurden inzwischen zusammengeführt`, `${r.merged.size} objects have been merged since`));
    useGraphUi.setState({ notice: notes.length ? notes.join(' · ') : null });
    await applyGrouping(r.view.grouping, false);
    bump();
  });
}

export async function removeView(id: string) {
  try {
    await deleteGraphView(id);
    if (useGraphUi.getState().saved?.id === id) useGraphUi.setState({ saved: null });
    toast('ok', tr('Ansicht gelöscht', 'View deleted'));
  } catch (e) { toastError(tr('Nicht gelöscht', 'Not deleted'), e); }
}

/* ── Export ─────────────────────────────────────────────────────────── */
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const baseName = () => `${useGraphUi.getState().title ?? tr('graph', 'graph')}-${stamp()}`;

export async function exportGraphML() {
  const { view, filter, title } = useGraphUi.getState();
  await saveText(`${baseName()}.graphml`, toGraphML(view.graph, { visible: filterGraph(view.graph, filter), title: title ?? undefined, at: Date.now() }));
}
export async function exportSvg() {
  const { view, filter, title } = useGraphUi.getState();
  const typeColors = Object.fromEntries(Object.keys(OBJECT_TYPES).map((t) => [t, tokenColor(typeToken(t))]));
  await saveText(`${baseName()}.svg`, toSvg(view.graph, {
    visible: filterGraph(view.graph, filter), title: title ?? undefined, at: Date.now(),
    theme: { background: tokenColor('--bg'), text: tokenColor('--text'), muted: tokenColor('--text-2'), edge: tokenColor('--text-3'), proposed: tokenColor('--ai'), typeColors },
  }));
}

/** PNG aus dem WebGL-Bild: Hintergrund, Graph, Titelzeile und Legende. `capture` liefert das gerenderte Bild. */
export async function exportPng(capture: () => Promise<HTMLCanvasElement | null>) {
  const shot = await capture();
  if (!shot) return void toast('warn', tr('Das Bild des Graphen ließ sich nicht lesen.', 'The graph image could not be read.'));
  const { view, title } = useGraphUi.getState();
  const head = 34;
  const out = document.createElement('canvas');
  out.width = shot.width;
  out.height = shot.height + head * (shot.width / Math.max(1, shot.clientWidth || shot.width));
  const ctx = out.getContext('2d')!;
  const k = out.height / (shot.height + head);
  ctx.fillStyle = tokenColor('--bg');
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(shot, 0, head * k);
  ctx.fillStyle = tokenColor('--text');
  ctx.font = `600 ${14 * k}px Inter, "Segoe UI", sans-serif`;
  const proposed = view.graph.filterEdges((_, e) => e.proposed).length;
  const line = `${title ?? tr('Beziehungsgraph', 'Relationship graph')} · ${view.graph.order} ${tr('Objekte', 'objects')}, ${view.graph.size} ${tr('Beziehungen', 'relationships')} (${proposed} ${tr('unbestätigt, gestrichelt', 'unconfirmed, dashed')}) · ${new Date().toLocaleString()}`;
  ctx.fillText(line, 12 * k, 22 * k);
  const blob: Blob | null = await new Promise((r) => out.toBlob(r, 'image/png'));
  if (!blob) return void toast('warn', tr('PNG konnte nicht erzeugt werden.', 'PNG could not be created.'));
  await saveBytes(`${baseName()}.png`, new Uint8Array(await blob.arrayBuffer()));
}

/* ── Farben ─────────────────────────────────────────────────────────── */
const TYPE_TOKEN: Record<string, string> = {
  organization: '--type-organization', company: '--type-company', authority: '--type-authority', official: '--type-person',
  country: '--type-country', place: '--type-location', event: '--type-event', publication: '--type-publication', project: '--type-project',
  contract: '--type-contract', program: '--type-programme', article: '--type-article', source: '--type-source', custom: '--type-custom',
};
export const typeToken = (type: string) => TYPE_TOKEN[type] ?? '--type-custom';
export const typeName = (type: string) => { const b = objectTypeLabel(type); return tr(b.de, b.en); };

/** Objekte nach Namen suchen (zum Hinzufügen). */
export async function findEntities(text: string) {
  const q = text.trim();
  if (q.length < 2) return [];
  return db.list('entities', { where: [['name', 'like', `%${q}%`], ['merged_into', 'isnull']], orderBy: [{ col: 'name' }], limit: 30 });
}

/** Dokumente, die das Objekt belegen, öffnen */
export function openDocument(row: { id: string }) {
  void import('@/modules/documents/state').then((m) => m.openDocument(row.id));
}

