/** Was man mit Treffern tun kann: öffnen, auf die Karte, in den Graphen, in den Fall, exportieren. */
import { Bot, Copy, FolderPlus, MapPin, SquareArrowOutUpRight, Waypoints } from 'lucide-react';
import { addToCase, askAi, showOnMap, type CaseItemKind } from '@/core/actions';
import { db } from '@/core/db';
import { saveText } from '@/core/export';
import { tr } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { openView, openWindow, toast, toastError, useSelection, type MenuItem } from '@/core/store';
import { openCase, saveView } from '@/modules/cases/logic';
import { MAX_PAGE_SIZE, openAsGraph, openOnMap, plainSnippet, runSearch, tableCsv, toGeoItems, type SearchHitView, type SearchRequest } from './logic';
import { toRequest, useSearch } from './state';

/** Wohin „Öffnen“ bei diesem Treffer führt; null = es gibt dafür in diesem Build keine Ansicht */
export function openTarget(hit: SearchHitView): { label: string; run: () => void | Promise<void> } | null {
  const located = hit.lat != null && hit.lon != null;
  switch (hit.kind) {
    case 'entity':
      return registry.windows.has('entity') ? { label: tr('Objektakte öffnen', 'Open object file'), run: () => void openWindow('entity', { id: hit.refId }, { id: `entity:${hit.refId}` }) } : null;
    case 'case':
      return { label: tr('Fall öffnen', 'Open case'), run: () => { openCase(hit.refId); openView('cases'); } };
    case 'article':
      return registry.windows.has('article') ? { label: tr('Meldung öffnen', 'Open report'), run: () => void openWindow('article', { id: hit.refId }, { id: `article:${hit.refId}` }) } : null;
    case 'note':
      return {
        label: tr('Zugehörige Akte öffnen', 'Open the file it belongs to'),
        run: async () => {
          const note = await db.get('notes', hit.refId);
          if (note?.case_id) { openCase(note.case_id); openView('cases'); }
          else if (note?.entity_id && registry.windows.has('entity')) openWindow('entity', { id: note.entity_id }, { id: `entity:${note.entity_id}` });
          else toast('info', tr('Die Notiz gehört zu keinem Fall und keinem Objekt.', 'The note belongs to neither a case nor an object.'));
        },
      };
    case 'event':
    case 'location':
      return located ? { label: tr('Auf der Karte zeigen', 'Show on map'), run: () => void showHitsOnMap([hit]) } : null;
    default:
      return null;
  }
}

export async function openHit(hit: SearchHitView): Promise<void> {
  const target = openTarget(hit);
  if (!target) return void toast('info', tr('Für diese Art von Eintrag gibt es in diesem Build noch keine eigene Ansicht. Die Angaben stehen rechts.', 'This build has no dedicated view for this kind of entry yet. The details are shown on the right.'));
  try { await target.run(); } catch (e) { toastError(target.label, e); }
}

const CASE_KIND: Partial<Record<SearchHitView['kind'], CaseItemKind>> = { entity: 'entity', document: 'document', article: 'article', event: 'event', location: 'location', report: 'report' };

/** Legt Treffer im aktiven Fall ab. Fälle und Notizen lassen sich nicht in einen Fall legen. */
export async function addHitsToCase(hits: SearchHitView[]): Promise<void> {
  for (const h of hits) {
    const kind = CASE_KIND[h.kind];
    if (!kind) { toast('info', tr(`„${h.title}“ ist ein ${h.kindLabel.de} und kann nicht in einen Fall gelegt werden.`, `"${h.title}" is a ${h.kindLabel.en} and cannot be put into a case.`)); continue; }
    if (!(await addToCase({ kind, id: h.refId, label: h.title }))) return;
  }
}

export function showHitsOnMap(hits: SearchHitView[], title?: string): void {
  if (!toGeoItems(hits).items.length) return void toast('info', tr('Keiner dieser Treffer hat Koordinaten.', 'None of these hits has coordinates.'));
  const { shown, withoutPlace } = openOnMap(hits, title);
  if (!registry.views.has('map')) return;
  toast('ok', withoutPlace
    ? tr(`${shown} Treffer auf der Karte, ${withoutPlace} ohne Ort nicht dargestellt`, `${shown} hits on the map, ${withoutPlace} without a place not shown`)
    : tr(`${shown} Treffer auf der Karte`, `${shown} hits on the map`));
}

export function showHitsInGraph(hits: SearchHitView[], title?: string): void {
  if (!registry.views.has('graph')) return void toast('info', tr('Die Graphansicht ist in diesem Build noch nicht enthalten.', 'The graph view is not part of this build yet.'));
  if (!openAsGraph(hits, title)) return void toast('info', tr('Unter den Treffern ist kein Objekt. Der Graph zeigt nur Objekte und ihre Beziehungen.', 'There is no object among the hits. The graph shows objects and their relationships only.'));
  openView('graph');
}

/** Bis zu 500 exakte Treffer der laufenden Abfrage, ohne Eintrag in die Suchhistorie */
export async function loadAllHits(): Promise<{ hits: SearchHitView[]; total: number } | null> {
  const { outcome } = useSearch.getState();
  if (!outcome || (outcome.state !== 'ok' && outcome.state !== 'empty')) return null;
  if (outcome.total <= outcome.exact.length && outcome.page === 0) return { hits: outcome.exact, total: outcome.total };
  const all = await runSearch({ ...outcome.request, page: 0, pageSize: MAX_PAGE_SIZE, fuzzy: false, record: false }, { countAi: false });
  if (all.state === 'error') throw new Error(all.error.message);
  if (all.state !== 'ok' && all.state !== 'empty') return null;
  return { hits: all.exact, total: all.total };
}

const capped = (n: number, total: number) => (total > n ? tr(` (die ersten ${n} von ${total})`, ` (the first ${n} of ${total})`) : '');

export async function openAllOnMap(): Promise<void> {
  try {
    const all = await loadAllHits();
    if (all) showHitsOnMap(all.hits, `${tr('Suche', 'Search')}: ${useSearch.getState().outcome?.request.text ?? ''}${capped(all.hits.length, all.total)}`);
  } catch (e) { toastError(tr('Suche fehlgeschlagen', 'Search failed'), e); }
}
export async function openAllInGraph(): Promise<void> {
  try {
    const all = await loadAllHits();
    if (all) showHitsInGraph(all.hits, `${tr('Suche', 'Search')}: ${useSearch.getState().outcome?.request.text ?? ''}`);
  } catch (e) { toastError(tr('Suche fehlgeschlagen', 'Search failed'), e); }
}

/** Export der Ansicht (Strg+E): exakte Treffer der Abfrage als CSV, höchstens 500. */
export async function exportHits(): Promise<void> {
  const all = await loadAllHits();
  if (!all?.hits.length) return void toast('info', tr('Es gibt keine Treffer zum Exportieren.', 'There are no hits to export.'));
  await saveText(`suche-${new Date().toISOString().slice(0, 10)}.csv`, tableCsv(all.hits));
  toast('ok', tr(`${all.hits.length} Treffer exportiert${capped(all.hits.length, all.total)}`, `${all.hits.length} hits exported${capped(all.hits.length, all.total)}`));
}

/** Legt die laufende Abfrage als Suchansicht im aktiven Fall ab. */
export async function saveSearchToCase(): Promise<void> {
  const { text, filters } = useSearch.getState();
  const caseId = useSelection.getState().activeCaseId;
  if (!caseId) return void toast('info', tr('Kein Fall aktiv. Bitte zuerst einen Fall öffnen.', 'No active case. Please open a case first.'), { label: tr('Fälle öffnen', 'Open cases'), run: () => openView('cases') });
  const request: SearchRequest = toRequest(text, filters);
  try {
    const r = await saveView(caseId, 'search', text.trim() || tr('Suche nur mit Filtern', 'Search with filters only'), request);
    toast(r.status === 'added' ? 'ok' : 'info', r.status === 'added' ? tr('Suche im Fall abgelegt', 'Search stored in the case') : tr('Diese Suche liegt schon im Fall', 'This search is already part of the case'));
  } catch (e) { toastError(tr('Nicht abgelegt', 'Not stored'), e); }
}

export async function copyText(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); toast('ok', tr('Kopiert', 'Copied')); } catch { toast('error', tr('Kopieren nicht möglich', 'Copy failed')); }
}

export function hitMenu(hit: SearchHitView): MenuItem[] {
  const target = openTarget(hit);
  return [
    { label: target?.label ?? tr('Öffnen', 'Open'), icon: SquareArrowOutUpRight, disabled: !target, run: () => void openHit(hit) },
    { label: tr('Auf der Karte zeigen', 'Show on map'), icon: MapPin, disabled: hit.lat == null || hit.lon == null, run: () => showHitsOnMap([hit]) },
    { label: tr('Im Graphen öffnen', 'Open in graph'), icon: Waypoints, disabled: hit.kind !== 'entity', run: () => showHitsInGraph([hit], hit.title) },
    { separator: true },
    { label: tr('Zum aktiven Fall hinzufügen', 'Add to active case'), icon: FolderPlus, disabled: !CASE_KIND[hit.kind], run: () => void addHitsToCase([hit]) },
    {
      label: tr('GOTHAM AI dazu fragen', 'Ask GOTHAM AI about it'), icon: Bot, disabled: !['entity', 'document', 'article', 'event', 'case', 'report'].includes(hit.kind),
      run: () => askAi(tr(`Was ist über „${hit.title}“ bekannt?`, `What is known about "${hit.title}"?`), [{ kind: hit.kind as 'entity', id: hit.refId, label: hit.title }]),
    },
    { separator: true },
    { label: tr('Titel kopieren', 'Copy title'), icon: Copy, run: () => void copyText(hit.title) },
    { label: tr('Fundstelle kopieren', 'Copy passage'), icon: Copy, disabled: !hit.snippet, run: () => void copyText(plainSnippet(hit.snippet ?? '')) },
  ];
}
