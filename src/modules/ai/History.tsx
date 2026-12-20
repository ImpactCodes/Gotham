/**
 * Analysehistorie (Anforderung 23.3): gespeicherte Unterhaltungen, neueste zuerst, filterbar nach Titel und aktivem Fall.
 * Öffnen, umbenennen, löschen. Gelöschte Unterhaltungen behalten ihren Verbrauch in `ai_usage` (Kostennachweis).
 */
import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, History as HistoryIcon, MessageSquarePlus, Pencil, Trash2 } from 'lucide-react';
import { bus } from '@/core/bus';
import { fmtAgo, fmtDateTime } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { openMenu, toastError, useSelection, type MenuItem } from '@/core/store';
import { Badge, Button, confirmDialog, cx, Dialog, EmptyState, ErrorState, Field, LoadingState, MenuButton, SearchField, Segmented, TextInput, useNow, VirtualList } from '@/ui';
import { deleteConversation, listConversations, renameConversation, type ConversationInfo } from './logic';
import { newConversation, openConversationUi, useAiUi } from './state';

const TABLES = new Set(['ai_conversations', 'ai_messages', '*']);

export interface ConversationList { status: 'loading' | 'ok' | 'error'; list: ConversationInfo[]; error: string | null; reload: () => void }

/** Unterhaltungen, optional nur die eines Falls; hält sich nach Änderungen aktuell. */
export function useConversations(caseId: string | null): ConversationList {
  const [state, setState] = useState<Omit<ConversationList, 'reload'>>({ status: 'loading', list: [], error: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => listConversations(caseId ? { caseId, limit: 500 } : { limit: 500 }).then(
      (list) => { if (live) setState({ status: 'ok', list, error: null }); },
      (e) => { if (live) setState((s) => ({ ...s, status: 'error', error: e instanceof Error ? e.message : String(e) })); },
    );
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = bus.on('data:changed', ({ table }) => { if (TABLES.has(table)) { clearTimeout(timer); timer = setTimeout(() => void load(), 150); } });
    return () => { live = false; clearTimeout(timer); off(); };
  }, [caseId, tick]);
  return { ...state, reload: () => setTick((n) => n + 1) };
}

export function conversationMenu(c: ConversationInfo, rename: (c: ConversationInfo) => void): MenuItem[] {
  return [
    { label: tr('Öffnen', 'Open'), run: () => openConversationUi(c.id) },
    { label: tr('Umbenennen', 'Rename'), icon: Pencil, run: () => rename(c) },
    { separator: true },
    { label: tr('Löschen', 'Delete'), icon: Trash2, danger: true, run: () => void removeConversation(c) },
  ];
}

async function removeConversation(c: ConversationInfo) {
  const ok = await confirmDialog({
    title: tr('Unterhaltung löschen?', 'Delete conversation?'),
    text: tr(`„${c.title}“ wird mit dem ganzen Verlauf gelöscht. Der verbuchte Verbrauch bleibt als Kostennachweis erhalten.`, `“${c.title}” is deleted with its whole history. The recorded usage is kept as proof of cost.`),
    confirm: tr('Löschen', 'Delete'), danger: true,
  });
  if (!ok) return;
  try {
    await deleteConversation(c.id);
    if (useAiUi.getState().convId === c.id) newConversation();
  } catch (e) { toastError(tr('Nicht gelöscht', 'Not deleted'), e); }
}

const MODE_SHORT: Record<string, string> = { fast: 'FAST', standard: 'STD', deep: 'DEEP' };

function Row({ c, active, now }: { c: ConversationInfo; active: boolean; now: number }) {
  const t = useT();
  return (
    <div className={cx('ai-hist-row', active && 'is-active')} data-conv={c.id}>
      <span className="ai-hist-title">{c.title}</span>
      <span className="ai-hist-meta">
        <span className="ai-hist-mode">{MODE_SHORT[c.mode] ?? c.mode}</span>
        {c.model && <span className="ui-truncate">{c.model.replace(/^claude-/, '')}</span>}
        {c.caseId && <Badge tone="neutral" icon={FolderOpen}>{t('Fall', 'Case')}</Badge>}
        <span className="ui-spacer" />
        <time title={fmtDateTime(c.updatedAt)}>{fmtAgo(Math.min(c.updatedAt, now), now)}</time>
      </span>
    </div>
  );
}

/** Spalte im Arbeitsbereich */
export function HistoryColumn() {
  const t = useT();
  const activeCaseId = useSelection((s) => s.activeCaseId);
  const [scope, setScope] = useState<'all' | 'case'>('all');
  const [text, setText] = useState('');
  const [renaming, setRenaming] = useState<ConversationInfo | null>(null);
  const convId = useAiUi((s) => s.convId);
  const conv = useConversations(scope === 'case' ? activeCaseId : null);
  const now = useNow(60_000);
  const shown = useMemo(() => {
    const q = text.trim().toLowerCase();
    return q ? conv.list.filter((c) => c.title.toLowerCase().includes(q)) : conv.list;
  }, [conv.list, text]);

  let body: React.ReactNode;
  if (conv.status === 'error') body = <ErrorState compact title={t('Verlauf nicht lesbar', 'History not readable')} detail={conv.error ?? undefined} onRetry={conv.reload} />;
  else if (conv.status === 'loading') body = <LoadingState compact />;
  else if (!shown.length) {
    body = <EmptyState compact icon={HistoryIcon} title={conv.list.length ? t('Keine passende Unterhaltung', 'No matching conversation') : scope === 'case' ? t('Keine Unterhaltung zu diesem Fall', 'No conversation for this case') : t('Noch keine Unterhaltung', 'No conversation yet')} />;
  } else {
    body = (
      <VirtualList
        className="ai-hist-list" items={shown} getId={(c) => c.id} estimate={52} label={t('Analysehistorie', 'Analysis history')}
        onOpen={(c) => openConversationUi(c.id)} onContextMenu={(c, e) => openMenu(e, conversationMenu(c, setRenaming))}
        renderItem={(c) => <Row c={c} active={c.id === convId} now={now} />}
      />
    );
  }
  return (
    <section className="ai-hist" aria-label={t('Analysehistorie', 'Analysis history')}>
      <header className="ai-col-head">
        <h3>{t('Analysehistorie', 'Analysis history')}</h3>
        <span className="ai-col-count">{conv.status === 'ok' ? conv.list.length : ''}</span>
        <span className="ui-spacer" />
        <Button size="sm" variant="ai" icon={MessageSquarePlus} onClick={newConversation}>{t('Neu', 'New')}</Button>
      </header>
      <div className="ai-hist-filters">
        <SearchField value={text} onChange={setText} label={t('Unterhaltungen filtern', 'Filter conversations')} placeholder={t('Titel filtern', 'Filter titles')} />
        <Segmented<'all' | 'case'>
          size="sm" label={t('Bereich', 'Scope')} value={scope} onChange={setScope}
          options={[{ value: 'all', label: t('Alle', 'All') }, { value: 'case', label: t('Aktiver Fall', 'Active case'), disabled: !activeCaseId, title: activeCaseId ? undefined : t('Kein Fall aktiv', 'No active case') }]}
        />
      </div>
      <div className="ai-hist-body">{body}</div>
      {renaming && <RenameDialog c={renaming} onClose={() => setRenaming(null)} />}
    </section>
  );
}

/** Kompakte Auswahl im Seitenpanel */
export function HistoryMenu() {
  const t = useT();
  const [renaming, setRenaming] = useState<ConversationInfo | null>(null);
  const conv = useConversations(null);
  const items = (): MenuItem[] => {
    if (conv.status === 'error') return [{ label: t('Verlauf nicht lesbar', 'History not readable'), disabled: true }];
    if (!conv.list.length) return [{ label: t('Noch keine Unterhaltung', 'No conversation yet'), disabled: true }];
    return conv.list.slice(0, 15).map((c) => ({ label: c.title, checked: c.id === useAiUi.getState().convId, items: conversationMenu(c, setRenaming) }));
  };
  return (
    <>
      <MenuButton iconOnly size="sm" icon={HistoryIcon} label={t('Analysehistorie', 'Analysis history')} items={items} placement="bottom-end" />
      {renaming && <RenameDialog c={renaming} onClose={() => setRenaming(null)} />}
    </>
  );
}

function RenameDialog({ c, onClose }: { c: ConversationInfo; onClose: () => void }) {
  const t = useT();
  const [title, setTitle] = useState(c.title);
  const save = async () => {
    try { await renameConversation(c.id, title); onClose(); } catch (e) { toastError(t('Nicht umbenannt', 'Not renamed'), e); }
  };
  return (
    <Dialog
      title={t('Unterhaltung umbenennen', 'Rename conversation')} size="sm" onClose={onClose}
      footer={<><Button onClick={onClose}>{t('Abbrechen', 'Cancel')}</Button><Button variant="primary" disabled={!title.trim()} onClick={() => void save()}>{t('Speichern', 'Save')}</Button></>}
    >
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label={t('Titel', 'Title')}>{(a) => <TextInput {...a} value={title} onChange={setTitle} maxLength={120} data-autofocus="" />}</Field>
      </form>
    </Dialog>
  );
}
