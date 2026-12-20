/**
 * Vorschlagsprüfung (`ai_proposals`, Anforderung 23.5 und 23.6): jeder Vorschlag mit Fundstelle und Begründung, einzeln
 * übernehmen oder verwerfen; nichts wird automatisch übernommen. Widersprüche zeigen beide Textstellen nebeneinander.
 * Darüber die Dokumentaufgaben (Extraktion, Widersprüche, Zusammenfassung), die neue Vorschläge erzeugen; jede braucht die
 * Bestätigung ihres Umfangs.
 */
import { useEffect, useMemo, useState } from 'react';
import { Check, CircleAlert, CircleCheck, ClipboardCheck, FileSearch, FileStack, FileText, Globe, LoaderCircle, ScanText, CircleStop, X } from 'lucide-react';
import { bus } from '@/core/bus';
import { fmtAgo, fmtDateTime, fmtNum } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { toast, toastError, useSelection } from '@/core/store';
import { Badge, Button, cx, Dialog, EmptyState, ErrorState, Icon, LoadingState, MultiSelect, Segmented, Select, Switch, useNow, VirtualList, type Option } from '@/ui';
import {
  acceptProposal, ASPECT_LABEL, extractionAvailable, listProposals, rejectProposal, type Candidate, type Decision, type ProposalKind, type ProposalStatus, type ProposalView,
} from './logic';
import { openPassage, TASK_LABEL } from './actions';
import { AiMark } from './parts';
import { CATEGORY_LABEL, problemText, proposalKindLabel, proposalStatusLabel, relationLabel } from './present';
import { useAiUi, type TaskKind } from './state';
import { WebEvidenceBlock } from './web';

interface DocRow { id: string; title: string; version: number | null; pages: number | null }

function useDocuments(): { docs: DocRow[]; byId: Map<string, DocRow>; error: string | null } {
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => rpc('repo.list', { table: 'documents', orderBy: [{ col: 'updated_at', desc: true }], limit: 1000 }).then(
      (rows) => { if (live) { setDocs(rows.map((r) => ({ id: r.id, title: String(r.title ?? r.file_name ?? r.id), version: r.current_version ?? null, pages: r.page_count ?? null }))); setError(null); } },
      (e) => { if (live) setError(e instanceof Error ? e.message : String(e)); },
    );
    void load();
    const off = bus.on('data:changed', ({ table }) => { if (table === 'documents' || table === '*') void load(); });
    return () => { live = false; off(); };
  }, []);
  return { docs, byId: useMemo(() => new Map(docs.map((d) => [d.id, d])), [docs]), error };
}

interface Filter { status: ProposalStatus | 'all'; kind: ProposalKind | 'all'; caseOnly: boolean }

function useProposalList(f: Filter, caseId: string | null) {
  const [state, setState] = useState<{ status: 'loading' | 'ok' | 'error'; list: ProposalView[]; error: string | null }>({ status: 'loading', list: [], error: null });
  const [tick, setTick] = useState(0);
  const key = JSON.stringify([f, caseId]);
  useEffect(() => {
    let live = true;
    const load = () => listProposals({ status: f.status === 'all' ? undefined : f.status, kind: f.kind === 'all' ? undefined : f.kind, caseId: f.caseOnly && caseId ? caseId : undefined, limit: 5000 }).then(
      (list) => { if (live) setState({ status: 'ok', list, error: null }); },
      (e) => { if (live) setState((s) => ({ ...s, status: 'error', error: e instanceof Error ? e.message : String(e) })); },
    );
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = bus.on('data:changed', ({ table }) => { if (table === 'ai_proposals' || table === '*') { clearTimeout(timer); timer = setTimeout(() => void load(), 120); } });
    return () => { live = false; clearTimeout(timer); off(); };
  }, [key, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, reload: () => setTick((n) => n + 1) };
}

/* ── Fundstellen ──────────────────────────────────────────────────────── */
interface Side { documentId: string | null; documentTitle?: string | null; version: number | null; page: number | null; startChar: number | null; endChar: number | null; quote: string; verified: boolean; problem: string | null }

function Evidence({ side, docTitle, label }: { side: Side; docTitle: string | null; label?: string }) {
  const t = useT();
  return (
    <div className={cx('ai-ev', side.verified ? 'is-ok' : 'is-unverified')}>
      <div className="ai-ev-head">
        {label && <span className="ai-ev-label">{label}</span>}
        <Icon icon={side.verified ? CircleCheck : CircleAlert} size="sm" />
        <b>{side.verified ? t('belegt', 'verified') : t('unbelegt', 'unverified')}</b>
        <span className="ai-ev-doc"><Icon icon={FileText} size="sm" />{docTitle ?? side.documentTitle ?? t('unbekanntes Dokument', 'unknown document')}</span>
        {side.version != null && <span className="ui-mono">v{side.version}</span>}
        {side.page != null && <span className="ui-mono">{t('S.', 'p.')} {side.page}</span>}
        {side.startChar != null && side.endChar != null && <span className="ui-mono">{fmtNum(side.startChar)}–{fmtNum(side.endChar)}</span>}
        <span className="ui-spacer" />
        <Button size="sm" variant="ghost" icon={FileSearch} disabled={!side.documentId} onClick={() => openPassage({ ...side, documentTitle: docTitle ?? side.documentTitle ?? null })}>{t('Fundstelle', 'Location')}</Button>
      </div>
      <blockquote className="ai-ev-quote">{side.quote || t('(kein Zitat)', '(no quote)')}</blockquote>
      {!side.verified && <p className="ai-ev-problem">{problemText(side.problem)}</p>}
    </div>
  );
}

/* ── Ein Vorschlag ────────────────────────────────────────────────────── */
function ProposalCard({ p, docs, now, onDecide }: { p: ProposalView; docs: Map<string, DocRow>; now: number; onDecide: (p: ProposalView, accept: boolean) => void }) {
  const t = useT();
  const pl = p.payload;
  const category = pl.category ? (CATEGORY_LABEL[pl.category] ? t.bi(CATEGORY_LABEL[pl.category]) : String(pl.category)) : null;
  const docTitle = (id: string | null | undefined) => (id ? docs.get(id)?.title ?? null : null);
  const isContra = p.kind === 'contradiction';
  const fromWeb = p.origin === 'web' && !!p.web;
  const single: Side = {
    documentId: p.location?.documentId ?? p.documentId, version: p.location?.version ?? null, page: p.location?.page ?? p.page, startChar: p.location?.startChar ?? null,
    endChar: p.location?.endChar ?? null, quote: p.quote ?? '', verified: p.verified, problem: pl.problem ?? null,
  };
  const relation = String(pl.relation ?? pl.type ?? 'related_to');
  return (
    <article className={cx('ai-prop', `is-${p.status}`, fromWeb ? 'is-web' : p.verified ? 'is-verified' : 'is-unverified')} data-proposal={p.id}>
      <header className="ai-prop-head">
        <Badge tone="ai">{proposalKindLabel(p.kind)}</Badge>
        {category && !isContra && <span className="ai-prop-cat">{category}</span>}
        {isContra && pl.aspect && <span className="ai-prop-cat">{ASPECT_LABEL[pl.aspect as keyof typeof ASPECT_LABEL] ? t.bi(ASPECT_LABEL[pl.aspect as keyof typeof ASPECT_LABEL]) : String(pl.aspect)}</span>}
        <strong className="ai-prop-title">{isContra ? pl.summary ?? p.label : pl.name ?? p.label}</strong>
        {pl.value && !isContra && !fromWeb && <span className="ai-prop-value ui-mono">{String(pl.value)}</span>}
        <span className="ui-spacer" />
        {fromWeb
          ? <Badge tone="info" icon={Globe} title={t('Aus der Websuche übernommen; der Wortlaut ist nicht gegen ein lokales Dokument geprüft. Beleg ist die URL.', 'Taken from web search; the wording is not checked against a local document. The URL is the evidence.')}>{t('Webquelle, nicht lokal geprüft', 'web source, not checked locally')}</Badge>
          : <Badge tone={p.verified ? 'accent' : 'warn'} icon={p.verified ? CircleCheck : CircleAlert} title={p.verified ? t('Zitat steht wörtlich im gespeicherten Dokument', 'Quote appears verbatim in the stored document') : problemText(pl.problem)}>{p.verified ? t('belegt', 'verified') : t('unbelegt', 'unverified')}</Badge>}
        <time className="ai-prop-time" title={fmtDateTime(p.createdAt)}>{fmtAgo(Math.min(p.createdAt, now), now)}</time>
      </header>
      {/* Der Titel ist bei langen Aussagen gekürzt: dann steht der volle Wortlaut darunter */}
      {fromWeb && (p.kind === 'fact' || p.kind === 'event') && pl.value && String(pl.value) !== String(pl.name ?? p.label) && <p className="ai-prop-statement">{String(pl.value)}</p>}
      {p.kind === 'relationship' && (pl.from || pl.fromName) && (
        <p className="ai-prop-rel"><b>{pl.fromName ?? pl.from}</b> <span className="ui-mono" title={relation}>{relationLabel(relation)}</span> <b>{pl.toName ?? pl.to}</b></p>
      )}
      {fromWeb ? (
        <WebEvidenceBlock web={p.web!} />
      ) : isContra && pl.a && pl.b ? (
        <div className="ai-prop-sides">
          <Evidence side={pl.a as Side} docTitle={docTitle(pl.a.documentId)} label="A" />
          <Evidence side={pl.b as Side} docTitle={docTitle(pl.b.documentId)} label="B" />
        </div>
      ) : (
        <Evidence side={single} docTitle={docTitle(single.documentId)} />
      )}
      {p.rationale && (
        <div className="ai-prop-why">
          <span className="ai-prop-why-label">{t('Begründung', 'Rationale')}</span>
          {/* Webvorschläge legt der Nutzer selbst an: ihre Begründung ist kein KI-Text */}
          {!fromWeb && <AiMark />}
          <p>{p.rationale}</p>
        </div>
      )}
      <footer className="ai-prop-foot">
        {p.status === 'pending' ? (
          <>
            <Button size="sm" variant="primary" icon={Check} onClick={() => onDecide(p, true)}>{t('Übernehmen', 'Accept')}</Button>
            <Button size="sm" icon={X} onClick={() => onDecide(p, false)}>{t('Verwerfen', 'Reject')}</Button>
            {fromWeb
              ? <span className="ai-note">{t('Wird mit der Webadresse als Beleg übernommen (nicht lokal geprüft).', 'Will be accepted with the web address as evidence (not checked locally).')}</span>
              : !p.verified && <span className="ai-note is-warn">{t('Wird ohne Fundstelle übernommen und als unbelegt geführt.', 'Will be accepted without evidence and kept as unverified.')}</span>}
          </>
        ) : (
          <span className={cx('ai-prop-decided', `is-${p.status}`)}>{proposalStatusLabel(p.status)}{p.decidedAt ? ` · ${fmtDateTime(p.decidedAt)}` : ''}</span>
        )}
      </footer>
    </article>
  );
}

/* ── Rückfrage bei gleichnamigen Objekten oder fehlenden Enden ────────── */
type Pending = { p: ProposalView; decision: Extract<Decision, { status: 'needs_decision' }> };

function DecisionDialog({ pending, onClose }: { pending: Pending; onClose: () => void }) {
  const t = useT();
  const { p, decision } = pending;
  const [pick, setPick] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const opt = (c: Candidate): Option => ({ value: c.id, label: c.name, description: `${c.type}${c.country ? ` · ${c.country}` : ''}` });
  const run = async (choice: Parameters<typeof acceptProposal>[1]) => {
    setBusy(true);
    try { report(await acceptProposal(p.id, choice), p.kind); onClose(); } catch (e) { toastError(t('Nicht übernommen', 'Not accepted'), e); } finally { setBusy(false); }
  };
  const dup = decision.reason === 'possible_duplicate';
  const ready = dup ? !!pick.entity : decision.candidates.every((c) => !!pick[c.field]);
  return (
    <Dialog
      title={dup ? t('Gleichnamige Objekte vorhanden', 'Objects with the same name exist') : t('Enden der Beziehung wählen', 'Choose the ends of the relationship')}
      size="md" onClose={onClose}
      description={dup
        ? t('Die Fundstelle an ein vorhandenes Objekt hängen oder bewusst ein neues anlegen.', 'Attach the evidence to an existing object or deliberately create a new one.')
        : t('Die Beziehung braucht vorhandene Objekte an beiden Enden. Ohne passende Objekte zuerst im Object Explorer anlegen.', 'The relationship needs existing objects at both ends. Without matching objects, create them in the Object Explorer first.')}
      footer={
        <>
          {dup && <Button disabled={busy} onClick={() => void run({ createNew: true })}>{t('Trotzdem neu anlegen', 'Create new anyway')}</Button>}
          <span className="ui-spacer" />
          <Button onClick={onClose}>{t('Abbrechen', 'Cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={!ready} onClick={() => void run(dup ? { entityId: pick.entity } : { fromId: pick.from, toId: pick.to })}>{t('Übernehmen', 'Accept')}</Button>
        </>
      }
    >
      <div className="ai-form">
        {decision.candidates.map((c) => (
          <div key={c.field} className="ai-decide-row">
            <span className="ai-ev-label">{c.field === 'entity' ? t('Objekt', 'Object') : c.field === 'from' ? t('Von', 'From') : t('Nach', 'To')}</span>
            <b>{c.name || '–'}</b>
            {c.options.length
              ? <Select size="sm" label={t(`Objekt für „${c.name}“`, `Object for “${c.name}”`)} options={c.options.map(opt)} value={pick[c.field] ?? null} onChange={(v) => setPick((s) => ({ ...s, [c.field]: v }))} />
              : <span className="ai-note is-warn">{t('Kein gleichnamiges Objekt gefunden.', 'No object with this name found.')}</span>}
          </div>
        ))}
      </div>
    </Dialog>
  );
}

function report(d: Decision, kind?: ProposalKind) {
  switch (d.status) {
    case 'accepted':
      if (kind === 'contradiction') {
        toast(d.unsupported ? 'warn' : 'ok', d.unsupported
          ? tr('Widerspruch übernommen; mindestens eine Seite ist unbelegt und bleibt so gekennzeichnet.', 'Contradiction accepted; at least one side is unverified and stays marked as such.')
          : tr('Widerspruch als geprüft übernommen; er erscheint im Bericht unter „Widersprüche“.', 'Contradiction accepted as reviewed; it appears in the report under “Contradictions”.'));
        break;
      }
      if (d.webSource) {
        toast('ok', tr(`Mit Webadresse als Beleg übernommen (${d.created.length} ${d.created.length === 1 ? 'Eintrag' : 'Einträge'} angelegt, nicht lokal geprüft).`, `Accepted with the web address as evidence (${d.created.length} ${d.created.length === 1 ? 'entry' : 'entries'} created, not checked locally).`));
        break;
      }
      toast(d.unsupported ? 'warn' : 'ok', d.unsupported
        ? tr('Übernommen, aber ohne geprüfte Fundstelle: im Bestand als unbelegt geführt.', 'Accepted, but without verified evidence: kept as unverified.')
        : tr(`Übernommen mit Fundstelle (${d.created.length} ${d.created.length === 1 ? 'Eintrag' : 'Einträge'} angelegt).`, `Accepted with evidence (${d.created.length} ${d.created.length === 1 ? 'entry' : 'entries'} created).`));
      break;
    case 'rejected': toast('ok', tr('Verworfen.', 'Rejected.')); break;
    case 'already_decided': toast('info', tr('Schon entschieden.', 'Already decided.')); break;
    case 'not_found': toast('error', tr('Vorschlag nicht mehr vorhanden.', 'Proposal no longer exists.')); break;
    case 'invalid': toast('error', d.message); break;
    case 'needs_decision': break;
  }
}

/* ── Dokumentaufgaben ─────────────────────────────────────────────────── */
function TaskBar({ docs }: { docs: DocRow[] }) {
  const t = useT();
  const selection = useSelection((s) => s.items);
  const task = useAiUi((s) => s.task);
  const summaries = useAiUi((s) => s.summaries);
  const preselected = useMemo(() => selection.filter((i) => i.kind === 'document').map((i) => i.id), [selection]);
  const [picked, setPicked] = useState<string[]>(preselected);
  useEffect(() => { if (preselected.length) setPicked(preselected); }, [preselected]);
  const now = useNow(1000);
  const options = useMemo<Option[]>(() => docs.map((d) => ({ value: d.id, label: d.title, description: `v${d.version ?? '?'}${d.pages ? ` · ${d.pages} S.` : ''}` })), [docs]);
  const chosen = picked.filter((id) => docs.some((d) => d.id === id));
  const open = (kind: TaskKind) => useAiUi.setState({ scope: { kind: 'task', task: kind, documents: chosen.map((id) => ({ id, label: docs.find((d) => d.id === id)?.title ?? id })) } });
  const available = extractionAvailable();
  const off = !available ? t('GOTHAM AI ist aus oder im Offline-Modus.', 'GOTHAM AI is off or in offline mode.') : undefined;
  return (
    <section className="ai-tasks" aria-label={t('Dokumentaufgaben', 'Document tasks')}>
      <div className="ai-tasks-row">
        <span className="ai-scope-h">{t('Dokumente', 'Documents')}</span>
        <MultiSelect size="sm" label={t('Dokumente für die Aufgabe', 'Documents for the task')} placeholder={docs.length ? t('Dokumente wählen', 'Choose documents') : t('Keine Dokumente importiert', 'No documents imported')} options={options} value={chosen} onChange={setPicked} disabled={!docs.length} />
        <Button size="sm" variant="ai" icon={ScanText} disabled={!chosen.length || !!task || !available} tooltip={off ?? t('Eine Anfrage je Dokument, Ergebnisse nur als Vorschläge', 'One request per document, results only as proposals')} onClick={() => open('extract')}>{t.bi(TASK_LABEL.extract)}</Button>
        <Button size="sm" variant="ai" icon={FileStack} disabled={chosen.length < 2 || !!task || !available} tooltip={off ?? t('Mindestens zwei Dokumente', 'At least two documents')} onClick={() => open('contradictions')}>{t.bi(TASK_LABEL.contradictions)}</Button>
        <Button size="sm" variant="ai" icon={FileSearch} disabled={!chosen.length || !!task || !available} tooltip={off ?? t('Unveränderte Dokumente werden nicht erneut gesendet', 'Unchanged documents are not sent again')} onClick={() => open('summary')}>{t.bi(TASK_LABEL.summary)}</Button>
      </div>
      {task && (
        <div className="ai-tasks-run" role="status">
          <Icon icon={LoaderCircle} size="sm" className="ui-spin" />
          <span>{task.label} · {Math.round((now - task.startedAt) / 1000)} s</span>
          <Button size="sm" icon={CircleStop} onClick={() => task.controller.abort()}>{t('Abbrechen', 'Cancel')}</Button>
        </div>
      )}
      {summaries.length > 0 && (
        <ul className="ai-summaries">
          {summaries.map((s) => (
            <li key={s.documentId} className="ai-summary">
              <header><AiMark label={t('KI-Zusammenfassung', 'AI summary')} /><b className="ui-truncate">{s.label}</b><span className="ui-faint ui-mono">{s.model.replace(/^claude-/, '')} · {s.status === 'cached' ? t('vorhanden, nichts gesendet', 'existing, nothing sent') : fmtDateTime(s.createdAt)}</span></header>
              <p>{s.text}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ── Reiter ───────────────────────────────────────────────────────────── */
export default function Proposals() {
  const t = useT();
  const caseId = useSelection((s) => s.activeCaseId);
  const [filter, setFilter] = useState<Filter>({ status: 'pending', kind: 'all', caseOnly: false });
  const list = useProposalList(filter, caseId);
  const { docs, byId, error: docError } = useDocuments();
  const [pending, setPending] = useState<Pending | null>(null);
  const now = useNow(60_000);
  const decide = async (p: ProposalView, accept: boolean) => {
    try {
      const d = accept ? await acceptProposal(p.id) : await rejectProposal(p.id);
      if (d.status === 'needs_decision') setPending({ p, decision: d });
      else report(d, p.kind);
    } catch (e) { toastError(accept ? t('Nicht übernommen', 'Not accepted') : t('Nicht verworfen', 'Not rejected'), e); }
  };
  const kinds: Option<ProposalKind | 'all'>[] = [
    { value: 'all', label: t('Alle Arten', 'All kinds') },
    ...(['entity', 'relationship', 'event', 'fact', 'contradiction'] as ProposalKind[]).map((k) => ({ value: k, label: proposalKindLabel(k) })),
  ];

  let body: React.ReactNode;
  if (list.status === 'error') body = <ErrorState title={t('Vorschläge nicht lesbar', 'Proposals not readable')} detail={list.error ?? undefined} onRetry={list.reload} />;
  else if (list.status === 'loading') body = <LoadingState />;
  else if (!list.list.length) {
    body = (
      <EmptyState
        icon={ClipboardCheck}
        title={filter.status === 'pending' ? t('Keine offenen Vorschläge', 'No pending proposals') : t('Keine Vorschläge für diese Filter', 'No proposals for these filters')}
        detail={t('Vorschläge entstehen aus der Extraktion und Widerspruchsprüfung von Dokumenten, aus Werkzeugaufrufen der KI oder aus Webquellen einer Antwort („Als Vorschlag übernehmen“). Nichts davon gelangt ohne deine Übernahme in den Bestand.', 'Proposals come from document extraction and contradiction checks, from AI tool calls or from web sources of an answer (“Use as proposal”). None of it enters the data without your acceptance.')}
      />
    );
  } else {
    body = (
      <VirtualList
        className="ai-prop-list" items={list.list} getId={(p) => p.id} estimate={190} label={t('Vorschläge', 'Proposals')}
        renderItem={(p) => <ProposalCard p={p} docs={byId} now={now} onDecide={(x, a) => void decide(x, a)} />}
      />
    );
  }

  return (
    <div className="ai-proposals">
      <TaskBar docs={docs} />
      {docError && <p className="ai-note is-warn">{t('Dokumentliste nicht lesbar', 'Document list not readable')}: {docError}</p>}
      <div className="ai-prop-filters">
        <Segmented<Filter['status']>
          size="sm" label={t('Status', 'Status')} value={filter.status} onChange={(status) => setFilter((f) => ({ ...f, status }))}
          options={[{ value: 'pending', label: t('Offen', 'Pending') }, { value: 'accepted', label: t('Übernommen', 'Accepted') }, { value: 'rejected', label: t('Verworfen', 'Rejected') }, { value: 'all', label: t('Alle', 'All') }]}
        />
        <Select size="sm" label={t('Art', 'Kind')} options={kinds} value={filter.kind} onChange={(kind) => setFilter((f) => ({ ...f, kind }))} />
        <Switch checked={filter.caseOnly && !!caseId} disabled={!caseId} onChange={(caseOnly) => setFilter((f) => ({ ...f, caseOnly }))} label={t('Nur aktiver Fall', 'Active case only')} />
        <span className="ui-spacer" />
        {list.status === 'ok' && <span className="ai-note">{fmtNum(list.list.length)} {t('Einträge', 'entries')}</span>}
      </div>
      <div className="ai-prop-body">{body}</div>
      {pending && <DecisionDialog pending={pending} onClose={() => setPending(null)} />}
    </div>
  );
}
