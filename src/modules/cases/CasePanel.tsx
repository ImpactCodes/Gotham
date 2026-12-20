/**
 * Panel `case` für das Dashboard: der aktive Fall in Kurzform. Zeigt, wohin „Zum Fall hinzufügen“ ablegt, was zuletzt
 * dazukam, und nimmt schnelle Notizen an. Die vollständige Akte steht in der Ansicht CASES.
 */
import './cases.css';
import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, FolderPlus, NotebookPen, SquareArrowOutUpRight } from 'lucide-react';
import { fmtAgo, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { openView, toastError } from '@/core/store';
import { HeaderSlot, usePanelFrame } from '@/shell/slots';
import { Badge, Button, EmptyState, ErrorState, IconButton, LoadingState, Select, TextInput, useNow, type Option } from '@/ui';
import { activateCase, addNote, useCaseFile, useOpenCases } from './logic';
import { openItem } from './actions';
import { CaseDialogs } from './dialogs';
import { ensureRestored, NO_LIST_FILTER, requestNewCase, setFileTab, useCaseList, type FileTab, type ListFilter } from './state';

const ALL: ListFilter = { ...NO_LIST_FILTER, scope: 'all' };

export default function CasePanel() {
  const t = useT();
  const open = useOpenCases((s) => s.open);
  const activeId = useOpenCases((s) => s.activeId);
  const all = useCaseList(ALL);
  const { status, file, error, reload } = useCaseFile(activeId);
  const now = useNow(60_000);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { void ensureRestored(); }, []);
  usePanelFrame({ count: open.length || undefined, title: file ? `${t('Fall', 'Case')} ${file.summary.caseNo}` : undefined });

  const options = useMemo<Option[]>(() => {
    const byId = new Map(all.cases.map((c) => [c.id, c]));
    return open.map((id) => ({ value: id, label: byId.get(id) ? `${byId.get(id)!.caseNo} · ${byId.get(id)!.title}` : id }));
  }, [all.cases, open]);
  const full = (tab?: FileTab) => { if (activeId && tab) setFileTab(activeId, tab); openView('cases'); };
  const saveNote = async () => {
    if (!activeId || !note.trim() || busy) return;
    setBusy(true);
    try { await addNote(activeId, { kind: 'note', body: note }); setNote(''); } catch (e) { toastError(t('Notiz nicht gespeichert', 'Note not saved'), e); } finally { setBusy(false); }
  };

  let body: React.ReactNode;
  if (!activeId) {
    body = all.status === 'error'
      ? <ErrorState compact title={t('Fälle nicht lesbar', 'Cases not readable')} detail={all.error} onRetry={all.reload} />
      : (
        <EmptyState
          compact icon={FolderOpen} title={t('Kein Fall aktiv', 'No active case')}
          detail={all.status === 'ok' ? (all.all ? t(`${all.all} Fälle vorhanden. Ein geöffneter Fall nimmt hier Ablagen aus allen Ansichten auf.`, `${all.all} cases exist. An open case receives items from all views here.`) : t('Es gibt noch keinen Fall.', 'There is no case yet.')) : undefined}
          actions={<><Button size="sm" icon={FolderOpen} onClick={() => openView('cases')}>{t('Fälle', 'Cases')}</Button><Button size="sm" variant="primary" icon={FolderPlus} onClick={() => { openView('cases'); requestNewCase(); }}>{t('Neuer Fall', 'New case')}</Button></>}
        />
      );
  } else if (status === 'loading' && !file) body = <LoadingState compact />;
  else if (status === 'missing') body = <EmptyState compact title={t('Fall nicht gefunden', 'Case not found')} />;
  else if (!file) body = <ErrorState compact title={t('Fallakte nicht lesbar', 'Case file not readable')} detail={error?.message} onRetry={reload} />;
  else {
    const c = file.summary;
    const n = file.counts;
    const stat = (tab: FileTab, label: string, value: number) => <button type="button" className="cs-stat" onClick={() => full(tab)}><b>{fmtNum(value)}</b><span>{label}</span></button>;
    return (
      <div className="cs-panel" data-case-panel={c.caseNo}>
        <HeaderSlot><IconButton size="sm" icon={SquareArrowOutUpRight} label={t('Vollständige Akte öffnen', 'Open full file')} onClick={() => full()} /></HeaderSlot>
        {options.length > 1 && <Select size="sm" label={t('Aktiver Fall', 'Active case')} options={options} value={activeId} onChange={(id) => activateCase(id)} />}
        <div className="cs-panel-head">
          <strong className="ui-truncate" title={c.title}>{c.title}</strong>
          <Badge tone={c.status === 'archived' ? 'warn' : 'accent'}>{t.bi(c.statusLabel)}</Badge>
          {c.priority !== 'normal' && <Badge tone={c.priority === 'critical' ? 'critical' : c.priority === 'high' ? 'warn' : 'neutral'}>{t.bi(c.priorityLabel)}</Badge>}
        </div>
        {c.question && <p className="cs-panel-question" title={c.question}>{c.question}</p>}
        <div className="cs-stats is-compact">
          {stat('objects', t('Objekte', 'Objects'), n.objects)}
          {stat('material', t('Material', 'Material'), n.documents + n.articles + n.events)}
          {stat('notes', t('Notizen', 'Notes'), file.notes.length)}
          {stat('hypotheses', t('Hypothesen', 'Hypotheses'), n.hypotheses)}
          {stat('claims', t('Aussagen', 'Claims'), n.claims)}
          {stat('sources', t('Quellen', 'Sources'), n.sources)}
        </div>
        <div className="cs-panel-note">
          <TextInput value={note} onChange={setNote} aria-label={t('Schnelle Notiz zum aktiven Fall', 'Quick note on the active case')} placeholder={t('Notiz zum Fall …', 'Note on the case …')} onKeyDown={(e) => { if (e.key === 'Enter') void saveNote(); }} />
          <IconButton icon={NotebookPen} variant="outline" loading={busy} disabled={!note.trim()} label={t('Notiz speichern', 'Save note')} onClick={() => void saveNote()} />
        </div>
        <div className="cs-panel-recent">
          <span className="ui-caps">{t('Zuletzt abgelegt', 'Added last')}</span>
          {!file.items.length && <p className="cs-none">{t('Noch nichts im Fall.', 'Nothing in the case yet.')}</p>}
          <ul>
            {file.items.slice(0, 8).map((i) => (
              <li key={i.id}><button type="button" onClick={() => void openItem(i)}><span className="cs-kind">{t.bi(i.kindLabel)}</span><span className="ui-truncate">{i.label}</span><span className="cs-row-time">{fmtAgo(Math.min(i.addedAt, now), now)}</span></button></li>
            ))}
          </ul>
        </div>
        <CaseDialogs />
      </div>
    );
  }
  return <div className="cs-panel">{body}<CaseDialogs /></div>;
}
