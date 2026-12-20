/**
 * Fallakte (Anforderung 20): alle Teile eines Falls in Reitern. Belegte Aussagen, eigene Notizen, Hypothesen und
 * Einschätzungen stehen getrennt; jede Aussage zeigt Fundstelle, Zeit und Status, Unbelegtes ist als solches beschriftet.
 */
import './cases.css';
import { useState } from 'react';
import {
  Archive, ArchiveRestore, Bot, Copy, Download, FileText, Link2, MapPin, Newspaper, NotebookPen, Pencil, Plus, Search, SquareArrowOutUpRight, Trash2, TriangleAlert, Unlink, Waypoints, X,
} from 'lucide-react';
import { askAi } from '@/core/actions';
import { bus } from '@/core/bus';
import type { Row } from '@/core/contracts';
import { fmtAgo, fmtCoord, fmtDate, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { openView, toastError, useSelection } from '@/core/store';
import { Assertion, Badge, Button, confirmDialog, cx, EmptyState, ErrorState, Icon, IconButton, KeyValue, LoadingState, MenuButton, Select, Tabs, useNow, type IconType, type Option, type Provenance } from '@/ui';
import { EvidenceList, ObjectLine, openObject, originLabel } from '@/modules/objects/parts';
import {
  archive, CASE_PRIORITY, CASE_STATUS, caseActivity, HYPOTHESIS_STATUS, removeNote, updateCase, updateNote, useCaseFile,
  type ActivityEntry, type CaseClaim, type CaseFile as CaseFileData, type CaseItemView, type CasePriority, type CaseStatus,
} from './logic';
import { doArchive, doDelete, doDuplicate, doUnarchive, exportMenu, itemTarget, openItem, removeItemAsk } from './actions';
import { setFileTab, showDialog, useCasesUi, type FileTab, type NoteKind } from './state';

type T = ReturnType<typeof useT>;

/* ── Bausteine ────────────────────────────────────────────────────────── */
function Group({ title, count, icon, actions, children }: { title: string; count?: number; icon?: IconType; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="cs-group">
      <header>{icon && <Icon icon={icon} size="sm" />}<h4>{title}</h4>{count !== undefined && <span className="ui-count">{fmtNum(count)}</span>}<span className="ui-spacer" />{actions}</header>
      {children}
    </section>
  );
}
const None = ({ children }: { children: React.ReactNode }) => <p className="cs-none">{children}</p>;

function itemMeta(item: CaseItemView, t: T): string[] {
  const r = item.target;
  const out: string[] = [];
  if (item.kind === 'article' && r) { if (r.publisher) out.push(String(r.publisher)); if (r.published_at) out.push(`${t('veröffentlicht', 'published')} ${fmtDateTime(r.published_at)}`); }
  if (item.kind === 'event' && r) { out.push(registry.sources.get(r.source_id)?.name ?? String(r.source_id ?? '')); out.push(r.event_time ? `${t('Ereignis', 'event')} ${fmtDateTime(r.event_time)}` : r.published_at ? `${t('veröffentlicht', 'published')} ${fmtDateTime(r.published_at)}` : t('ohne Ereigniszeit', 'no event time')); }
  if (item.kind === 'document' && r) { if (r.file_name) out.push(String(r.file_name)); if (r.page_count) out.push(t(`${r.page_count} Seiten`, `${r.page_count} pages`)); }
  if (item.kind === 'url' && item.refId) out.push(item.refId);
  out.push(`${t('abgelegt', 'added')} ${fmtDateTime(item.addedAt)}`);
  return out.filter(Boolean);
}

function ItemRow({ caseId, item }: { caseId: string; item: CaseItemView }) {
  const t = useT();
  const target = itemTarget(item);
  return (
    <li className={cx('cs-item', item.missing && 'is-missing')} data-item={item.id}>
      <div className="cs-item-main">
        {target ? <button type="button" className="ui-link cs-item-label" onClick={() => void openItem(item)}>{item.label}</button> : <span className="cs-item-label">{item.label}</span>}
        {item.missing && <Badge tone="warn" icon={Unlink} title={t('Der verknüpfte Eintrag existiert nicht mehr. Der Verweis bleibt stehen.', 'The linked entry no longer exists. The reference stays.')}>{t('Eintrag fehlt', 'Entry missing')}</Badge>}
        <span className="cs-meta">{itemMeta(item, t).map((m, i) => <span key={i}>{m}</span>)}</span>
      </div>
      {target && <IconButton size="sm" icon={SquareArrowOutUpRight} label={target.label} onClick={() => void openItem(item)} />}
      <IconButton size="sm" icon={X} label={t(`${item.label} aus dem Fall entfernen`, `Remove ${item.label} from the case`)} onClick={() => void removeItemAsk(caseId, item)} />
    </li>
  );
}
const Items = ({ caseId, items, empty }: { caseId: string; items: CaseItemView[]; empty: string }) =>
  (items.length ? <ul className="cs-items">{items.map((i) => <ItemRow key={i.id} caseId={caseId} item={i} />)}</ul> : <None>{empty}</None>);

/* ── Übersicht ────────────────────────────────────────────────────────── */
function Overview({ file }: { file: CaseFileData }) {
  const t = useT();
  const c = file.summary;
  const n = file.counts;
  const jump = (tab: FileTab, label: string, value: number) => (
    <button key={tab + label} type="button" className="cs-stat" onClick={() => setFileTab(file.id, tab)}><b>{fmtNum(value)}</b><span>{label}</span></button>
  );
  const unsupported = file.claims.filter((x) => !x.evidence.length).length;
  return (
    <div className="cs-overview">
      {file.partial.length > 0 && (
        <div className="cs-partial" role="alert">
          <Icon icon={TriangleAlert} size="sm" />
          <div><strong>{t('Teile der Akte konnten nicht geladen werden. Die übrigen Teile sind vollständig.', 'Parts of the file could not be loaded. The other parts are complete.')}</strong>
            {file.partial.map((p, i) => <p key={i}><span className="ui-mono">{p.section}</span>: {p.message}</p>)}</div>
        </div>
      )}
      <Group title={t('Recherchefrage', 'Research question')}>
        {c.question ? <p className="cs-text ui-selectable">{c.question}</p> : <None>{t('Noch keine Recherchefrage formuliert.', 'No research question formulated yet.')}</None>}
      </Group>
      <Group title={t('Beschreibung', 'Description')}>
        {c.description ? <p className="cs-text ui-selectable">{c.description}</p> : <None>{t('Keine Beschreibung.', 'No description.')}</None>}
      </Group>
      <Group title={t('Inhalt der Akte', 'Contents of the file')}>
        <div className="cs-stats">
          {jump('objects', t('Objekte', 'Objects'), n.objects)}
          {jump('material', t('Dokumente', 'Documents'), n.documents)}
          {jump('material', t('Meldungen', 'Reports'), n.articles)}
          {jump('material', t('Ereignisse', 'Events'), n.events)}
          {jump('views', t('Kartenansichten', 'Map views'), n.mapViews)}
          {jump('views', t('Graphansichten', 'Graph views'), n.graphViews)}
          {jump('notes', t('Notizen', 'Notes'), file.notes.length)}
          {jump('hypotheses', t('Hypothesen', 'Hypotheses'), n.hypotheses)}
          {jump('claims', t('Aussagen', 'Claims'), n.claims)}
          {jump('sources', t('Quellen', 'Sources'), n.sources)}
          {jump('ai', t('KI-Unterhaltungen', 'AI conversations'), n.conversations)}
          {jump('ai', t('Berichte', 'Reports (written)'), n.reports)}
        </div>
        {(n.missing > 0 || unsupported > 0) && (
          <p className="cs-warnline">
            {n.missing > 0 && <span><Icon icon={Unlink} size="sm" />{t(`${n.missing} Verweise zeigen auf gelöschte Einträge`, `${n.missing} references point to deleted entries`)}</span>}
            {unsupported > 0 && <span><Icon icon={TriangleAlert} size="sm" />{t(`${unsupported} Aussagen ohne Fundstelle`, `${unsupported} claims without a passage`)}</span>}
          </p>
        )}
      </Group>
      <Group title={t('Stammdaten', 'Master data')}>
        <KeyValue items={[
          { label: t('Fallnummer', 'Case number'), mono: true, value: c.caseNo, copy: c.caseNo },
          { label: t('Erstellt', 'Created'), mono: true, value: fmtDateTime(c.createdAt) },
          { label: t('Geändert', 'Changed'), mono: true, value: fmtDateTime(c.updatedAt) },
          ...(c.archivedAt ? [{ label: t('Archiviert', 'Archived'), mono: true, value: fmtDateTime(c.archivedAt) }] : []),
          { label: t('Untersuchungszeitraum', 'Period under review'), mono: true, value: c.periodFrom || c.periodTo ? `${c.periodFrom ? fmtDate(c.periodFrom) : '…'} – ${c.periodTo ? fmtDate(c.periodTo) : '…'}` : null },
          { label: 'Tags', value: c.tags.length ? <span className="cs-tags">{c.tags.map((tag) => <Badge key={tag}>{tag}</Badge>)}</span> : null },
          { label: t('Interne Kennung', 'Internal id'), mono: true, value: c.id, copy: c.id },
        ]} />
        {!c.caseNoValid && <p className="cs-warnline"><span><Icon icon={TriangleAlert} size="sm" />{t('Die Fallnummer folgt nicht dem Schema GTH-JJJJ-NNNN (importierter Fall).', 'The case number does not follow the scheme GTH-YYYY-NNNN (imported case).')}</span></p>}
      </Group>
    </div>
  );
}

/* ── Objekte und Material ─────────────────────────────────────────────── */
function ObjectsTab({ file }: { file: CaseFileData }) {
  const t = useT();
  const lost = (file.byKind.entity ?? []).filter((i) => !i.target);
  const graph = () => {
    if (!registry.views.has('graph')) return;
    bus.emit('graph:open', { entityIds: file.objects.map((o) => o.ref.id), title: file.summary.caseNo });
    openView('graph');
  };
  return (
    <Group
      title={t('Verknüpfte Objekte', 'Linked objects')} count={file.counts.objects} icon={Waypoints}
      actions={<>
        {registry.views.has('graph') && file.objects.length > 0 && <Button size="sm" icon={Waypoints} onClick={graph}>{t('Im Graphen', 'In graph')}</Button>}
        <Button size="sm" icon={Plus} onClick={() => showDialog({ kind: 'object', caseId: file.id })}>{t('Objekt verknüpfen', 'Link object')}</Button>
      </>}
    >
      {!file.objects.length && !lost.length && <None>{t('Noch kein Objekt im Fall. „Objekt verknüpfen“ oder im Object Explorer „Zum Fall hinzufügen“.', 'No object in the case yet. "Link object" or "Add to case" in the Object Explorer.')}</None>}
      <ul className="cs-items" data-case-objects>
        {file.objects.map(({ item, ref }) => (
          <li key={item.id} className="cs-item" data-item={item.id}>
            <div className="cs-item-main">
              <ObjectLine object={ref} strong onOpen={() => void openObject(ref.id)} />
              <span className="cs-meta"><span>{originLabel(ref.origin, t)}</span><span>{t('abgelegt', 'added')} {fmtDateTime(item.addedAt)}</span></span>
            </div>
            <IconButton size="sm" icon={X} label={t(`${ref.name} aus dem Fall entfernen`, `Remove ${ref.name} from the case`)} onClick={() => void removeItemAsk(file.id, item)} />
          </li>
        ))}
        {lost.map((i) => <ItemRow key={i.id} caseId={file.id} item={i} />)}
      </ul>
    </Group>
  );
}

function MaterialTab({ file }: { file: CaseFileData }) {
  const t = useT();
  const linkedLocations = new Set((file.byKind.location ?? []).map((i) => i.refId));
  const ownLocations = file.locations.filter((l) => !linkedLocations.has(l.id));
  return (
    <>
      <Group title={t('Dokumente', 'Documents')} count={file.documents.length} icon={FileText}>
        <Items caseId={file.id} items={file.documents} empty={t('Kein Dokument im Fall.', 'No document in the case.')} />
      </Group>
      <Group title={t('Meldungen', 'News reports')} count={file.articles.length} icon={Newspaper}>
        <Items caseId={file.id} items={file.articles} empty={t('Keine Meldung im Fall.', 'No news report in the case.')} />
      </Group>
      <Group title={t('Ereignisse', 'Events')} count={file.events.length} icon={MapPin}>
        <Items caseId={file.id} items={file.events} empty={t('Kein Ereignis im Fall.', 'No event in the case.')} />
      </Group>
      <Group title={t('Orte und Webcams', 'Places and webcams')} count={(file.byKind.location?.length ?? 0) + ownLocations.length + (file.byKind.webcam?.length ?? 0)} icon={MapPin}>
        {!(file.byKind.location?.length || ownLocations.length || file.byKind.webcam?.length) && <None>{t('Kein Ort im Fall.', 'No place in the case.')}</None>}
        <ul className="cs-items">
          {[...(file.byKind.location ?? []), ...(file.byKind.webcam ?? [])].map((i) => <ItemRow key={i.id} caseId={file.id} item={i} />)}
          {ownLocations.map((l) => (
            <li key={l.id} className="cs-item">
              <div className="cs-item-main"><span className="cs-item-label">{l.name}</span><span className="cs-meta"><span>{t('eigener Marker des Falls', 'own marker of the case')}</span><span>{fmtCoord(l.lat, l.lon)}</span></span></div>
              <IconButton size="sm" icon={MapPin} label={t('Auf der Karte zeigen', 'Show on map')} onClick={() => { openView('map'); bus.emit('map:flyTo', { lon: l.lon, lat: l.lat, label: l.name, marker: true }); }} />
            </li>
          ))}
        </ul>
      </Group>
      <Group title={t('Verweise', 'Links')} count={file.byKind.url?.length ?? 0} icon={Link2} actions={<Button size="sm" icon={Plus} onClick={() => showDialog({ kind: 'link', caseId: file.id })}>{t('Verweis', 'Link')}</Button>}>
        <Items caseId={file.id} items={file.byKind.url ?? []} empty={t('Kein Verweis im Fall.', 'No link in the case.')} />
      </Group>
    </>
  );
}

function ViewsTab({ file }: { file: CaseFileData }) {
  const t = useT();
  const layout = (rows: Row[], onOpen?: (r: Row) => void) => rows.map((r) => (
    <li key={r.id} className="cs-item">
      <div className="cs-item-main"><span className="cs-item-label">{r.name}</span><span className="cs-meta"><span>{t('gespeichert', 'saved')} {fmtDateTime(r.updated_at)}</span></span></div>
      {onOpen && <IconButton size="sm" icon={SquareArrowOutUpRight} label={t('Ausschnitt auf der Karte anfahren', 'Go to this section on the map')} onClick={() => onOpen(r)} />}
    </li>
  ));
  const flyTo = (r: Row) => {
    const c = r.data_json?.center;
    if (!Array.isArray(c) || c.length !== 2) return;
    openView('map');
    bus.emit('map:flyTo', { lon: c[0], lat: c[1], zoom: typeof r.data_json.zoom === 'number' ? r.data_json.zoom : undefined });
  };
  return (
    <>
      <Group title={t('Kartenansichten', 'Map views')} count={file.counts.mapViews} icon={MapPin}>
        {!file.counts.mapViews && <None>{t('Keine Kartenansicht gespeichert. Auf der Karte unter „Ansichten“ mit dem Fall speichern.', 'No map view saved. Save one with the case under "Views" on the map.')}</None>}
        <ul className="cs-items">{file.mapViews.items.map((i) => <ItemRow key={i.id} caseId={file.id} item={i} />)}{layout(file.mapViews.layouts, flyTo)}</ul>
      </Group>
      <Group title={t('Graphansichten', 'Graph views')} count={file.counts.graphViews} icon={Waypoints}>
        {!file.counts.graphViews && <None>{t('Keine Graphansicht gespeichert.', 'No graph view saved.')}</None>}
        <ul className="cs-items">{file.graphViews.items.map((i) => <ItemRow key={i.id} caseId={file.id} item={i} />)}{layout(file.graphViews.layouts)}</ul>
      </Group>
      <Group title={t('Gespeicherte Suchen', 'Saved searches')} count={file.searches.length} icon={Search}>
        <Items caseId={file.id} items={file.searches} empty={t('Keine Suche abgelegt. In der globalen Suche „In den Fall“ wählen.', 'No search stored. Choose "To case" in the global search.')} />
      </Group>
    </>
  );
}

/* ── Notizen, Hypothesen, Fragen, Einschätzungen ──────────────────────── */
function NoteCard({ caseId, note, kind, state, children }: { caseId: string; note: Row; kind: NoteKind; state?: string; children?: React.ReactNode }) {
  const t = useT();
  const remove = async () => {
    if (!(await confirmDialog({ title: t('Eintrag löschen?', 'Delete entry?'), text: note.title || String(note.body ?? '').slice(0, 120), confirm: t('Löschen', 'Delete'), danger: true }))) return;
    try { await removeNote(caseId, note.id); } catch (e) { toastError(t('Nicht gelöscht', 'Not deleted'), e); }
  };
  return (
    <li className={cx('cs-note', `is-${kind}`, state && `st-${state}`)} data-note={note.id}>
      <div className="cs-note-head">
        {note.title && <strong className="ui-selectable">{note.title}</strong>}
        <span className="ui-spacer" />
        {children}
        <IconButton size="sm" icon={Pencil} label={t('Bearbeiten', 'Edit')} onClick={() => showDialog({ kind: 'note', caseId, noteKind: kind, noteId: note.id, title: note.title ?? '', body: note.body ?? '' })} />
        <IconButton size="sm" icon={Trash2} danger label={t('Löschen', 'Delete')} onClick={() => void remove()} />
      </div>
      {note.body && <p className="cs-text ui-selectable">{note.body}</p>}
      <span className="cs-meta">
        <span>{kind === 'note' ? t('eigene Notiz', 'own note') : kind === 'assessment' ? t('eigene Einschätzung, kein Beleg', 'own assessment, not evidence') : kind === 'hypothesis' ? t('Hypothese, kein Beleg', 'hypothesis, not evidence') : t('offene Frage', 'open question')}</span>
        <span>{t('angelegt', 'created')} {fmtDateTime(note.created_at)}</span>
        {note.updated_at !== note.created_at && <span>{t('geändert', 'changed')} {fmtDateTime(note.updated_at)}</span>}
      </span>
    </li>
  );
}

function NotesTab({ file }: { file: CaseFileData }) {
  const t = useT();
  return (
    <Group title={t('Notizen', 'Notes')} count={file.notes.length} icon={NotebookPen} actions={<Button size="sm" icon={Plus} onClick={() => showDialog({ kind: 'note', caseId: file.id, noteKind: 'note' })}>{t('Notiz', 'Note')}</Button>}>
      {file.notes.length ? <ul className="cs-notes">{file.notes.map((n) => <NoteCard key={n.id} caseId={file.id} note={n} kind="note" />)}</ul> : <None>{t('Noch keine Notiz.', 'No note yet.')}</None>}
    </Group>
  );
}

function HypothesesTab({ file }: { file: CaseFileData }) {
  const t = useT();
  const states: Option[] = Object.entries(HYPOTHESIS_STATUS).map(([value, label]) => ({ value, label: t.bi(label) }));
  const setStatus = (noteId: string, status: string) => void updateNote(file.id, noteId, { status }).catch((e) => toastError(t('Nicht gespeichert', 'Not saved'), e));
  const add = (noteKind: NoteKind, label: string) => <Button size="sm" icon={Plus} onClick={() => showDialog({ kind: 'note', caseId: file.id, noteKind })}>{label}</Button>;
  return (
    <>
      <Group title={t('Hypothesen', 'Hypotheses')} count={file.hypotheses.length} actions={add('hypothesis', t('Hypothese', 'Hypothesis'))}>
        {!file.hypotheses.length && <None>{t('Noch keine Hypothese. Hypothesen sind Vermutungen und stehen getrennt von belegten Aussagen.', 'No hypothesis yet. Hypotheses are assumptions and are kept apart from sourced statements.')}</None>}
        <ul className="cs-notes">
          {file.hypotheses.map((h) => (
            <NoteCard key={h.id} caseId={file.id} note={h} kind="hypothesis" state={h.status ?? 'open'}>
              <Select size="sm" className="cs-status-select" label={t('Stand der Hypothese', 'State of the hypothesis')} options={states} value={h.status ?? 'open'} onChange={(s) => setStatus(h.id, s)} />
            </NoteCard>
          ))}
        </ul>
      </Group>
      <Group title={t('Offene Fragen', 'Open questions')} count={file.questions.length} actions={add('question', t('Frage', 'Question'))}>
        {!file.questions.length && <None>{t('Keine offene Frage.', 'No open question.')}</None>}
        <ul className="cs-notes">
          {file.questions.map((q) => {
            const done = ['answered', 'closed', 'done'].includes(q.status ?? '');
            return (
              <NoteCard key={q.id} caseId={file.id} note={q} kind="question">
                <Badge tone={done ? 'accent' : 'warn'}>{done ? t('Beantwortet', 'Answered') : t('Offen', 'Open')}</Badge>
                <Button size="sm" variant="ghost" onClick={() => setStatus(q.id, done ? 'open' : 'answered')}>{done ? t('Wieder öffnen', 'Reopen') : t('Als beantwortet markieren', 'Mark as answered')}</Button>
              </NoteCard>
            );
          })}
        </ul>
      </Group>
      <Group title={t('Eigene Einschätzungen', 'Own assessments')} count={file.assessments.length} actions={add('assessment', t('Einschätzung', 'Assessment'))}>
        {!file.assessments.length && <None>{t('Keine Einschätzung. Einschätzungen sind Ihre Wertung und kein Beleg.', 'No assessment. Assessments are your judgement and not evidence.')}</None>}
        <ul className="cs-notes">{file.assessments.map((a) => <NoteCard key={a.id} caseId={file.id} note={a} kind="assessment" />)}</ul>
      </Group>
    </>
  );
}

/* ── Aussagen und Quellen ─────────────────────────────────────────────── */
function claimKind(c: CaseClaim): Provenance {
  if (c.status === 'rejected') return 'rejected';
  if (c.status === 'disputed') return 'disputed';
  if (c.origin === 'ai' && c.status !== 'supported') return 'proposed';
  return c.status === 'supported' && c.independent > 0 ? 'confirmed' : 'unconfirmed';
}

function ClaimsTab({ file }: { file: CaseFileData }) {
  const t = useT();
  const statusLabel: Record<string, string> = { open: t('offen, ungeprüft', 'open, unreviewed'), supported: t('gestützt', 'supported'), disputed: t('umstritten', 'disputed'), rejected: t('verworfen', 'rejected') };
  return (
    <Group title={t('Aussagen', 'Claims')} count={file.claims.length}>
      {!file.claims.length && <None>{t('Keine Aussage im Fall. Aussagen entstehen aus Dokumenten und Meldungen und tragen ihre Fundstellen.', 'No claim in the case. Claims arise from documents and reports and carry their passages.')}</None>}
      <div className="cs-claims">
        {file.claims.map((c) => (
          <Assertion key={c.id} kind={claimKind(c)} confidence={c.confidence}>
            <p className="cs-claim-text ui-selectable">
              {c.subject ? <ObjectLine object={c.subject} strong onOpen={() => void openObject((c.subject as { id: string }).id)} /> : <span className="ui-faint">{t('(ohne Subjekt)', '(no subject)')}</span>}
              {' '}<em>{c.predicate}</em>{' '}
              {c.value ?? (c.object ? <ObjectLine object={c.object} onOpen={() => void openObject((c.object as { id: string }).id)} /> : null)}
            </p>
            <span className="cs-meta">
              <span>Status: {statusLabel[c.status] ?? c.status}</span>
              <span>{t('Herkunft', 'Origin')}: {originLabel(c.origin, t)}</span>
              <span>{t('erfasst', 'recorded')} {fmtDateTime(c.row.created_at)}</span>
              {c.status === 'supported' && !c.independent && <span className="cs-flag">{t('als gestützt geführt, aber ohne Fundstelle', 'listed as supported, but without a passage')}</span>}
            </span>
            <EvidenceList items={c.evidence} independent={c.independent} compact />
          </Assertion>
        ))}
      </div>
    </Group>
  );
}

function SourcesTab({ file }: { file: CaseFileData }) {
  const t = useT();
  const kind: Record<string, string> = { publisher: t('Verlag, Sender', 'Publisher'), register: t('Datenquelle', 'Data source'), document: t('Dokument', 'Document'), url: t('Verweis', 'Link') };
  return (
    <Group title={t('Quellen', 'Sources')} count={file.sources.length}>
      {!file.sources.length ? <None>{t('Der Fall stützt sich noch auf keine Quelle.', 'The case does not rest on any source yet.')}</None> : (
        <>
          <p className="cs-hintline">{t('„Unabhängig“ zählt gleiche Herkunft einmal: Dieselbe Agenturmeldung in mehreren Blättern ist eine Bestätigung, nicht mehrere.', '"Independent" counts a shared origin once: the same agency report in several papers is one confirmation, not several.')}</p>
          <table className="cs-table" data-case-sources>
            <thead><tr><th>{t('Quelle', 'Source')}</th><th>{t('Art', 'Kind')}</th><th className="is-num">{t('Einträge', 'Entries')}</th><th className="is-num">{t('Unabhängig', 'Independent')}</th><th>{t('Jüngster Stand', 'Latest state')}</th><th>{t('Jüngster Abruf', 'Latest fetch')}</th><th>{t('Lizenz', 'License')}</th></tr></thead>
            <tbody>
              {file.sources.map((s) => (
                <tr key={`${s.kind}:${s.key}`}>
                  <td>{s.name}</td><td>{kind[s.kind] ?? s.kind}</td>
                  <td className="is-num">{fmtNum(s.count)}</td>
                  <td className={cx('is-num', s.independent < s.count && 'is-less')}>{fmtNum(s.independent)}</td>
                  <td className="ui-mono">{s.publishedAt ? fmtDateTime(s.publishedAt) : '–'}</td>
                  <td className="ui-mono">{s.fetchedAt ? fmtDateTime(s.fetchedAt) : '–'}</td>
                  <td>{s.license ?? '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Group>
  );
}

function AiTab({ file }: { file: CaseFileData }) {
  const t = useT();
  const c = file.summary;
  return (
    <>
      <Group
        title={t('KI-Unterhaltungen', 'AI conversations')} count={file.conversations.length} icon={Bot}
        actions={<Button size="sm" variant="ai" icon={Bot} onClick={() => askAi(t(`Fasse den Stand von Fall ${c.caseNo} zusammen und nenne offene Punkte.`, `Summarise the state of case ${c.caseNo} and name open points.`), [{ kind: 'case', id: c.id, label: `${c.caseNo} ${c.title}` }])}>{t('KI zum Fall fragen', 'Ask AI about the case')}</Button>}
      >
        {!file.conversations.length ? <None>{t('Keine KI-Unterhaltung zu diesem Fall.', 'No AI conversation on this case.')}</None> : (
          <ul className="cs-items">{file.conversations.map((r) => (
            <li key={r.id} className="cs-item"><div className="cs-item-main"><span className="cs-item-label">{r.title}</span><span className="cs-meta"><span>{r.model ?? t('Modell unbekannt', 'model unknown')}</span><span>{r.mode}</span><span>{t('zuletzt', 'last')} {fmtDateTime(r.updated_at)}</span></span></div></li>
          ))}</ul>
        )}
      </Group>
      <Group title={t('Berichte', 'Reports')} count={file.reports.length} icon={FileText}>
        {!file.reports.length ? <None>{t('Noch kein Bericht zu diesem Fall.', 'No report on this case yet.')}</None> : (
          <ul className="cs-items">{file.reports.map((r) => (
            <li key={r.id} className="cs-item"><div className="cs-item-main"><span className="cs-item-label">{r.title}</span><span className="cs-meta"><span>{t('geändert', 'changed')} {fmtDateTime(r.updated_at)}</span></span></div></li>
          ))}</ul>
        )}
      </Group>
    </>
  );
}

/* ── Aktivitätsprotokoll ──────────────────────────────────────────────── */
function ActivityTab({ file }: { file: CaseFileData }) {
  const t = useT();
  const now = useNow(60_000);
  const [older, setOlder] = useState<ActivityEntry[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'end'>('idle');
  const entries = [...file.activity, ...older.filter((o) => !file.activity.some((a) => a.id === o.id))];
  const more = async () => {
    setState('loading');
    try {
      const next = await caseActivity(file.id, { limit: 200, offset: entries.length });
      setOlder((old) => [...old, ...next]);
      setState(next.length < 200 ? 'end' : 'idle');
    } catch (e) { toastError(t('Protokoll nicht lesbar', 'Log not readable'), e); setState('idle'); }
  };
  const actor: Record<string, string> = { user: t('Nutzer', 'User'), ai: 'KI', system: 'System' };
  const action: Record<string, string> = { insert: t('angelegt', 'created'), update: t('geändert', 'changed'), delete: t('gelöscht', 'deleted'), merge: t('verschmolzen', 'merged'), unmerge: t('getrennt', 'unmerged') };
  return (
    <Group title={t('Aktivitätsprotokoll', 'Activity log')} count={entries.length}>
      {!entries.length ? <None>{t('Noch keine Aktivität protokolliert.', 'No activity logged yet.')}</None> : (
        <table className="cs-table" data-case-activity>
          <thead><tr><th>{t('Zeitpunkt', 'Time')}</th><th>{t('Wer', 'Who')}</th><th>{t('Vorgang', 'Action')}</th><th>{t('Tabelle', 'Table')}</th><th>{t('Eintrag', 'Entry')}</th></tr></thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id} className={cx(e.undone && 'is-undone')}>
                <td className="ui-mono" title={fmtAgo(e.at, now)}>{fmtDateTime(e.at)}</td>
                <td>{actor[e.actor] ?? e.actor}</td>
                <td>{action[e.action] ?? e.action}{e.undone && <> <Badge>{t('rückgängig gemacht', 'undone')}</Badge></>}</td>
                <td className="ui-mono">{e.table}</td>
                <td className="cs-cell-wide">{e.label || <span className="ui-mono ui-faint">{e.rowId}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {file.activity.length >= 200 && state !== 'end' && <Button size="sm" loading={state === 'loading'} onClick={() => void more()}>{t('Ältere Einträge laden', 'Load older entries')}</Button>}
    </Group>
  );
}

/* ── Akte ─────────────────────────────────────────────────────────────── */
export function CaseFile({ id }: { id: string }) {
  const t = useT();
  const { status, file, error, reload } = useCaseFile(id);
  const tab = useCasesUi((s) => s.tabs[id]) ?? 'overview';
  const active = useSelection((s) => s.activeCaseId) === id;

  if (status === 'loading' && !file) return <LoadingState title={t('Fallakte wird geladen', 'Loading case file')} />;
  if (status === 'missing') return <EmptyState title={t('Fall nicht gefunden', 'Case not found')} detail={t('Den Fall gibt es nicht mehr. Er wurde gelöscht oder stammt aus einer anderen Datenbank.', 'The case no longer exists. It was deleted or comes from another database.')} />;
  if (!file) return <ErrorState title={t('Fallakte nicht lesbar', 'Case file not readable')} detail={error?.message} onRetry={reload} />;

  const c = file.summary;
  const archived = c.status === 'archived';
  const n = file.counts;
  const tabs: { id: FileTab; label: string; count?: number }[] = [
    { id: 'overview', label: t('Übersicht', 'Overview') },
    { id: 'objects', label: t('Objekte', 'Objects'), count: n.objects },
    { id: 'material', label: t('Material', 'Material'), count: n.documents + n.articles + n.events + (file.byKind.url?.length ?? 0) + file.locations.length + (file.byKind.webcam?.length ?? 0) },
    { id: 'views', label: t('Ansichten', 'Views'), count: n.mapViews + n.graphViews + file.searches.length },
    { id: 'notes', label: t('Notizen', 'Notes'), count: file.notes.length },
    { id: 'hypotheses', label: t('Hypothesen', 'Hypotheses'), count: n.hypotheses + file.questions.length + file.assessments.length },
    { id: 'claims', label: t('Aussagen', 'Claims'), count: n.claims },
    { id: 'sources', label: t('Quellen', 'Sources'), count: n.sources },
    { id: 'ai', label: t('KI, Berichte', 'AI, reports'), count: n.conversations + n.reports },
    { id: 'activity', label: t('Protokoll', 'Log'), count: file.activity.length },
  ];
  const statuses: Option<CaseStatus>[] = (Object.keys(CASE_STATUS) as CaseStatus[]).map((value) => ({ value, label: t.bi(CASE_STATUS[value]) }));
  const priorities: Option<CasePriority>[] = (Object.keys(CASE_PRIORITY) as CasePriority[]).map((value) => ({ value, label: t.bi(CASE_PRIORITY[value]) }));
  const change = (patch: { status?: CaseStatus; priority?: CasePriority }) => {
    const run = patch.status === 'archived' ? archive(id) : updateCase(id, patch);
    void run.catch((e) => toastError(t('Nicht gespeichert', 'Not saved'), e));
  };

  return (
    <div className="cs-file" data-case-file={c.caseNo}>
      <header className="cs-file-head">
        <div className="cs-file-title">
          <span className="cs-no">{c.caseNo}</span>
          <h3 className="ui-selectable">{c.title}</h3>
          {active && <Badge tone="accent" title={t('„Zum Fall hinzufügen“ legt in diesem Fall ab.', '"Add to case" stores into this case.')}>{t('Aktiver Fall', 'Active case')}</Badge>}
          {archived && <Badge tone="warn" icon={Archive}>{t('Archiviert', 'Archived')}</Badge>}
          {status === 'error' && <Badge tone="critical" title={error?.message}>{t('Stand veraltet: Nachladen fehlgeschlagen', 'Stale: reload failed')}</Badge>}
        </div>
        <div className="cs-file-tools">
          <label className="cs-inline"><span>Status</span><Select size="sm" label={t('Bearbeitungsstatus', 'Status')} options={statuses} value={c.status as CaseStatus} onChange={(s) => change({ status: s })} /></label>
          <label className="cs-inline"><span>{t('Priorität', 'Priority')}</span><Select size="sm" label={t('Priorität', 'Priority')} options={priorities} value={c.priority as CasePriority} onChange={(p) => change({ priority: p })} /></label>
          <span className="ui-spacer" />
          <Button size="sm" icon={Pencil} onClick={() => showDialog({ kind: 'edit', id })}>{t('Bearbeiten', 'Edit')}</Button>
          {archived
            ? <Button size="sm" icon={ArchiveRestore} onClick={() => void doUnarchive(c)}>{t('Zurückholen', 'Bring back')}</Button>
            : <Button size="sm" icon={Archive} onClick={() => void doArchive(c)}>{t('Archivieren', 'Archive')}</Button>}
          <Button size="sm" icon={Copy} onClick={() => void doDuplicate(c)}>{t('Duplizieren', 'Duplicate')}</Button>
          <MenuButton size="sm" icon={Download} label={t('Exportieren', 'Export')} items={() => exportMenu(c)} placement="bottom-end" />
          <IconButton size="sm" icon={Trash2} danger label={t('Fall löschen', 'Delete case')} onClick={() => void doDelete(c)} />
        </div>
      </header>
      <div className="cs-file-tabs"><Tabs variant="line" label={t('Teile der Fallakte', 'Parts of the case file')} items={tabs} value={tab} onChange={(next) => setFileTab(id, next as FileTab)} panelId={`cs-${id}`} /></div>
      <div className="cs-file-body" role="tabpanel" id={`cs-${id}-${tab}`} data-tab={tab}>
        {tab === 'overview' && <Overview file={file} />}
        {tab === 'objects' && <ObjectsTab file={file} />}
        {tab === 'material' && <MaterialTab file={file} />}
        {tab === 'views' && <ViewsTab file={file} />}
        {tab === 'notes' && <NotesTab file={file} />}
        {tab === 'hypotheses' && <HypothesesTab file={file} />}
        {tab === 'claims' && <ClaimsTab file={file} />}
        {tab === 'sources' && <SourcesTab file={file} />}
        {tab === 'ai' && <AiTab file={file} />}
        {tab === 'activity' && <ActivityTab file={file} />}
      </div>
    </div>
  );
}
