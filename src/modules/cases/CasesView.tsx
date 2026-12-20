/**
 * CASES (Anforderung 20): links die Fallliste, rechts die geöffneten Fälle als Reiter mit ihrer Akte. Der gewählte Reiter
 * ist der aktive Fall (`useSelection.activeCaseId`), in den „Zum Fall hinzufügen“ aus allen Ansichten ablegt.
 */
import './cases.css';
import { useEffect, useMemo, useRef } from 'react';
import { Archive, FolderOpen, FolderPlus, Upload } from 'lucide-react';
import { registerExporter } from '@/core/actions';
import { fmtAgo, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { onAction } from '@/core/shortcuts';
import { openMenu, toast, useUi } from '@/core/store';
import { Badge, Button, cx, EmptyState, ErrorState, LoadingState, MultiSelect, SearchField, Segmented, Select, Split, Tabs, useNow, VirtualList, type Option } from '@/ui';
import { activateCase, CASE_PRIORITY, CASE_STATUS, closeCase, MAX_OPEN_CASES, openCase, useOpenCases, type CaseSummary } from './logic';
import { caseMenu, doExport, type ExportKind } from './actions';
import { CaseFile } from './CaseFile';
import { CaseDialogs } from './dialogs';
import { ensureRestored, NO_LIST_FILTER, requestNewCase, showDialog, useCaseList, useCasesUi, type ListFilter } from './state';

const PRIORITY_TONE: Record<string, 'neutral' | 'info' | 'warn' | 'critical'> = { low: 'neutral', normal: 'info', high: 'warn', critical: 'critical' };

function CaseRow({ c, open, active, now }: { c: CaseSummary; open: boolean; active: boolean; now: number }) {
  const t = useT();
  return (
    <div className={cx('cs-row', active && 'is-active', open && 'is-open', c.status === 'archived' && 'is-archived')} data-case={c.caseNo}>
      <div className="cs-row-head">
        <span className="cs-no">{c.caseNo}</span>
        <Badge tone={c.status === 'archived' ? 'warn' : c.status === 'closed' ? 'neutral' : 'accent'}>{t.bi(c.statusLabel)}</Badge>
        {c.priority !== 'normal' && <Badge tone={PRIORITY_TONE[c.priority] ?? 'neutral'}>{t.bi(c.priorityLabel)}</Badge>}
        <span className="ui-spacer" />
        <span className="cs-row-time" title={t('zuletzt geändert', 'last changed')}>{fmtAgo(Math.min(c.updatedAt, now), now)}</span>
      </div>
      <strong className="cs-row-title">{c.title}</strong>
      {c.question && <p className="cs-row-question">{c.question}</p>}
      {(c.tags.length > 0 || open) && (
        <div className="cs-row-tags">
          {open && <span className="cs-open-mark">{active ? t('aktiv', 'active') : t('geöffnet', 'open')}</span>}
          {c.tags.slice(0, 6).map((tag) => <span key={tag}>{tag}</span>)}
        </div>
      )}
    </div>
  );
}

function CaseList() {
  const t = useT();
  const filter = useCasesUi((s) => s.filter);
  const focusTick = useCasesUi((s) => s.focusTick);
  const open = useOpenCases((s) => s.open);
  const activeId = useOpenCases((s) => s.activeId);
  const list = useCaseList(filter);
  const now = useNow(60_000);
  const field = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<ListFilter>) => useCasesUi.setState((s) => ({ filter: { ...s.filter, ...patch } }));
  useEffect(() => { if (focusTick) { field.current?.focus(); field.current?.select(); } }, [focusTick]);

  const priorities = useMemo<Option[]>(() => Object.entries(CASE_PRIORITY).map(([value, label]) => ({ value, label: t.bi(label) })), [t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const statuses = useMemo<Option[]>(() => Object.entries(CASE_STATUS).filter(([v]) => v !== 'archived').map(([value, label]) => ({ value, label: t.bi(label) })), [t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const sorts: Option<ListFilter['sort']>[] = [
    { value: 'updated', label: t('zuletzt geändert', 'last changed') }, { value: 'created', label: t('zuletzt angelegt', 'last created') },
    { value: 'caseNo', label: t('Fallnummer', 'Case number') }, { value: 'priority', label: t('Priorität', 'Priority') }, { value: 'title', label: t('Titel', 'Title') },
  ];
  const narrowed = JSON.stringify(filter) !== JSON.stringify(NO_LIST_FILTER);

  let body: React.ReactNode;
  if (list.status === 'error') body = <ErrorState title={t('Fälle nicht lesbar', 'Cases not readable')} detail={list.error} onRetry={list.reload} />;
  else if (list.status === 'loading') body = <LoadingState />;
  else if (!list.cases.length) {
    body = !list.all
      ? <EmptyState icon={FolderPlus} title={t('Noch kein Fall angelegt', 'No case created yet')} detail={t('Ein Fall bündelt Objekte, Dokumente, Meldungen, Notizen und Hypothesen zu einer Recherchefrage.', 'A case bundles objects, documents, reports, notes and hypotheses around a research question.')} actions={<Button variant="primary" icon={FolderPlus} shortcut="Ctrl+N" onClick={requestNewCase}>{t('Fall anlegen', 'Create case')}</Button>} />
      : <EmptyState title={filter.scope === 'archive' && !filter.text && !filter.priority.length ? t('Das Archiv ist leer', 'The archive is empty') : t('Kein Fall passt zu den Filtern', 'No case matches the filters')} actions={narrowed ? <Button onClick={() => useCasesUi.setState({ filter: NO_LIST_FILTER })}>{t('Filter zurücksetzen', 'Reset filters')}</Button> : undefined} />;
  } else {
    body = (
      <VirtualList
        className="cs-list" items={list.cases} getId={(c) => c.id} estimate={78} label={t('Fälle', 'Cases')}
        onOpen={(c) => openCase(c.id)} onContextMenu={(c, e) => openMenu(e, caseMenu(c))}
        renderItem={(c) => <CaseRow c={c} open={open.includes(c.id)} active={c.id === activeId} now={now} />}
      />
    );
  }
  return (
    <section className="cs-side" aria-label={t('Fallliste', 'Case list')}>
      <div className="cs-side-bar">
        <Button variant="primary" icon={FolderPlus} shortcut="Ctrl+N" onClick={requestNewCase}>{t('Neuer Fall', 'New case')}</Button>
        <Button icon={Upload} onClick={() => showDialog({ kind: 'restore' })} tooltip={t('Fall aus einem Fallarchiv oder einer Sicherung wiederherstellen', 'Restore a case from a case archive or backup')}>{t('Wiederherstellen', 'Restore')}</Button>
      </div>
      <div className="cs-side-filters">
        <SearchField inputRef={field} value={filter.text} onChange={(text) => set({ text })} label={t('Fälle filtern: Titel, Fallnummer, Frage', 'Filter cases: title, case number, question')} placeholder={t('Titel, Fallnummer, Frage', 'Title, case number, question')} shortcut="Ctrl+F" />
        <Segmented<ListFilter['scope']>
          size="sm" label={t('Bestand', 'Scope')} value={filter.scope} onChange={(scope) => set({ scope })}
          options={[{ value: 'current', label: t('Laufend', 'Current') }, { value: 'archive', label: t('Archiv', 'Archive'), icon: Archive }, { value: 'all', label: t('Alle', 'All') }]}
        />
        <div className="cs-side-selects">
          <MultiSelect size="sm" label={t('Status', 'Status')} placeholder={t('Jeder Status', 'Any status')} options={statuses} value={filter.status} onChange={(status) => set({ status })} />
          <MultiSelect size="sm" label={t('Priorität', 'Priority')} placeholder={t('Jede Priorität', 'Any priority')} options={priorities} value={filter.priority} onChange={(priority) => set({ priority })} />
          <Select size="sm" label={t('Sortierung', 'Sort')} options={sorts} value={filter.sort} onChange={(sort) => set({ sort })} />
        </div>
      </div>
      <div className="cs-side-body">{body}</div>
      <footer className="cs-side-foot" role="status">
        {list.status === 'ok' && <span><b>{fmtNum(list.cases.length)}</b> {t('gezeigt', 'shown')} · {fmtNum(list.all)} {t('Fälle insgesamt', 'cases in total')}</span>}
        <span className="ui-spacer" />
        <span>{t(`${open.length} von höchstens ${MAX_OPEN_CASES} geöffnet`, `${open.length} of at most ${MAX_OPEN_CASES} open`)}</span>
      </footer>
    </section>
  );
}

function OpenCases() {
  const t = useT();
  const open = useOpenCases((s) => s.open);
  const activeId = useOpenCases((s) => s.activeId);
  // Titel der Reiter aus der vollständigen Liste, damit auch archivierte Fälle ihren Namen zeigen
  const all = useCaseList(ALL_FILTER);
  const byId = useMemo(() => new Map(all.cases.map((c) => [c.id, c])), [all.cases]);
  if (!open.length) {
    return (
      <div className="cs-main">
        <EmptyState
          icon={FolderOpen} title={t('Kein Fall geöffnet', 'No case open')}
          detail={t('Ein Klick in der Liste öffnet einen Fall. Mehrere Fälle bleiben nebeneinander als Reiter offen; der gewählte ist der aktive Fall.', 'Click a case in the list to open it. Several cases stay open side by side as tabs; the selected one is the active case.')}
          actions={<Button variant="primary" icon={FolderPlus} shortcut="Ctrl+N" onClick={requestNewCase}>{t('Fall anlegen', 'Create case')}</Button>}
        />
      </div>
    );
  }
  const items = open.map((id) => ({ id, label: byId.get(id)?.caseNo ?? '…', closable: true }));
  const current = activeId && open.includes(activeId) ? activeId : null;
  return (
    <div className="cs-main">
      <div className="cs-open-tabs">
        <Tabs
          variant="line" label={t('Geöffnete Fälle', 'Open cases')} items={items} value={current ?? ''} onChange={(id) => activateCase(id)} onClose={(id) => closeCase(id)}
          onItemContextMenu={(id, e) => { const c = byId.get(id); if (c) openMenu(e, caseMenu(c)); }}
        />
      </div>
      <div className="cs-main-body">
        {current ? <CaseFile key={current} id={current} /> : <EmptyState title={t('Kein Fall aktiv', 'No active case')} detail={t('Einen der geöffneten Fälle wählen.', 'Choose one of the open cases.')} />}
      </div>
    </div>
  );
}
const ALL_FILTER: ListFilter = { ...NO_LIST_FILTER, scope: 'all' };

const EXPORTS: { id: ExportKind; de: string; en: string }[] = [
  { id: 'archive', de: 'Fallarchiv (ohne Originaldateien)', en: 'Case archive (without original files)' },
  { id: 'backup', de: 'Vollständige Sicherung', en: 'Full backup' },
  { id: 'markdown', de: 'Übersicht als Markdown', en: 'Overview as Markdown' },
  { id: 'json', de: 'Übersicht als JSON', en: 'Overview as JSON' },
];

export default function CasesView() {
  const t = useT();
  const sizes = useUi((s) => s.panels.sizes);
  useEffect(() => {
    void ensureRestored();
    const off = [
      onAction('search.open', () => useCasesUi.setState((s) => ({ focusTick: s.focusTick + 1 }))),
      registerExporter('cases', {
        formats: EXPORTS,
        run: async (format) => {
          const id = useOpenCases.getState().activeId;
          const { listCases } = await import('./logic');
          const c = id ? (await listCases({ archived: 'include' })).find((x) => x.id === id) : null;
          if (!c) return void toast('info', t('Kein Fall aktiv. Bitte zuerst einen Fall öffnen.', 'No active case. Please open a case first.'));
          await doExport(c, format as ExportKind);
        },
      }),
    ];
    return () => off.forEach((stop) => stop());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="cs-view" data-cases>
      <Split
        direction="row" sizes={sizes}
        onSizes={(next) => useUi.getState().setPanels({ sizes: { ...useUi.getState().panels.sizes, ...next } })}
        items={[
          { id: 'cases/list', min: 280, share: 27, node: <CaseList /> },
          { id: 'cases/file', min: 520, share: 73, node: <OpenCases /> },
        ]}
      />
      <CaseDialogs />
    </div>
  );
}
