/**
 * REPORTS (Anforderung 28, AK 25): links Fall, Optionen und gespeicherte Berichte, in der Mitte die Vorschau mit den
 * 15 Abschnitten, rechts Abschnitte ein- und ausblenden und Export in sieben Formaten. Strg+E exportiert die aktive Ansicht.
 * PDF entsteht nur in der Desktop-App (`print_pdf`); im Browser sagt die Oberfläche das und bietet HTML zum Drucken an.
 */
import './reports.css';
import { useEffect, useMemo, useState } from 'react';
import { BookText, Download, FilePlus2, FileText, FolderOpen, Lock, RefreshCw, Save, Trash2 } from 'lucide-react';
import { registerExporter } from '@/core/actions';
import { bus } from '@/core/bus';
import { fmtAgo, fmtDateTime, fmtNum } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { IN_TAURI } from '@/core/rpc';
import { useSetting } from '@/core/settings';
import { toastError, useSelection, useUi } from '@/core/store';
import { Badge, Button, Checkbox, confirmDialog, cx, EmptyState, ErrorState, Field, Kbd, LoadingState, Select, Split, Switch, TextInput, Tooltip, useNow, VirtualList, type Option } from '@/ui';
import { registry } from '@/core/registry';
import { listCases, type CaseSummary } from '@/modules/cases/logic';
import { deleteReport, FORMAT_INFO, listReports, REPORT_FORMATS, type ReportFormat, type ReportInfo, type SectionId } from './logic';
import { Preview } from './Preview';
import { build, DOCUMENT_FORMATS, exportAs, jumpTo, LOCKED, open, save, toggleSection, useReportsUi } from './state';

const TABLES = new Set(['reports', 'cases', 'case_items', '*']);

/** Fallliste; lädt neu bei Änderungen an Fällen und wenn ein gewählter Fall (z. B. der aktive) darin noch fehlt. */
function useCases(wanted: string | null): { list: CaseSummary[]; error: string | null } {
  const [list, setList] = useState<CaseSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => listCases({ archived: 'include' }).then((l) => { if (live) { setList(l); setError(null); } }, (e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    void load();
    const off = [
      bus.on('data:changed', ({ table }) => { if (table === 'cases' || table === '*') void load(); }),
      bus.on('case:changed', () => void load()),
    ];
    return () => { live = false; off.forEach((stop) => stop()); };
  }, [tick]);
  const missing = !!wanted && !list.some((c) => c.id === wanted);
  useEffect(() => { if (missing) setTick((n) => n + 1); }, [missing, wanted]);
  return { list, error };
}

function useSaved(): { status: 'loading' | 'ok' | 'error'; list: ReportInfo[]; error: string | null; reload: () => void } {
  const [state, setState] = useState<{ status: 'loading' | 'ok' | 'error'; list: ReportInfo[]; error: string | null }>({ status: 'loading', list: [], error: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => listReports().then((list) => { if (live) setState({ status: 'ok', list, error: null }); }, (e) => { if (live) setState((s) => ({ ...s, status: 'error', error: e instanceof Error ? e.message : String(e) })); });
    void load();
    const off = bus.on('data:changed', ({ table }) => { if (TABLES.has(table)) void load(); });
    return () => { live = false; off(); };
  }, [tick]);
  return { ...state, reload: () => setTick((n) => n + 1) };
}

async function remove(r: ReportInfo) {
  const ok = await confirmDialog({
    title: tr('Bericht löschen?', 'Delete report?'),
    text: tr(`„${r.title}“ wird gelöscht und aus der Akte entfernt. Bereits exportierte Dateien bleiben unberührt.`, `“${r.title}” is deleted and removed from the case. Files exported earlier are not touched.`),
    confirm: tr('Löschen', 'Delete'), danger: true,
  });
  if (!ok) return;
  try {
    await deleteReport(r.id);
    const m = useReportsUi.getState().model;
    if (m?.id === r.id) useReportsUi.setState({ model: { ...m, id: null }, savedAt: null });
  } catch (e) { toastError(tr('Nicht gelöscht', 'Not deleted'), e); }
}

/* ── Linke Spalte ─────────────────────────────────────────────────────── */
function Side() {
  const t = useT();
  const activeCaseId = useSelection((s) => s.activeCaseId);
  const caseId = useReportsUi((s) => s.caseId);
  const includeProposed = useReportsUi((s) => s.includeProposed);
  const includeAi = useReportsUi((s) => s.includeAi);
  const author = useReportsUi((s) => s.author);
  const status = useReportsUi((s) => s.status);
  const model = useReportsUi((s) => s.model);
  const defaultAuthor = useSetting('reports.author');
  const cases = useCases(caseId);
  const saved = useSaved();
  const now = useNow(60_000);
  const [onlyCase, setOnlyCase] = useState(false);
  // Aktiver Fall als Vorgabe, solange der Nutzer nichts gewählt hat
  useEffect(() => { if (!useReportsUi.getState().caseId && activeCaseId) useReportsUi.setState({ caseId: activeCaseId }); }, [activeCaseId]);
  const options = useMemo<Option[]>(() => cases.list.map((c) => ({ value: c.id, label: `${c.caseNo} ${c.title}`, description: t.bi(c.statusLabel) })), [cases.list, t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const byCase = useMemo(() => new Map(cases.list.map((c) => [c.id, c])), [cases.list]);
  const list = onlyCase && caseId ? saved.list.filter((r) => r.caseId === caseId) : saved.list;

  let savedBody: React.ReactNode;
  if (saved.status === 'error') savedBody = <ErrorState compact title={t('Berichte nicht lesbar', 'Reports not readable')} detail={saved.error ?? undefined} onRetry={saved.reload} />;
  else if (saved.status === 'loading') savedBody = <LoadingState compact />;
  else if (!list.length) savedBody = <EmptyState compact icon={BookText} title={saved.list.length ? t('Kein Bericht zu diesem Fall', 'No report for this case') : t('Noch kein Bericht gespeichert', 'No report saved yet')} />;
  else {
    savedBody = (
      <VirtualList
        className="rp-saved-list" items={list} getId={(r) => r.id} estimate={54} label={t('Gespeicherte Berichte', 'Saved reports')}
        onOpen={(r) => void open(r.id)}
        renderItem={(r) => (
          <div className={cx('rp-saved', model?.id === r.id && 'is-active')} data-report={r.id}>
            <span className="rp-saved-title">{r.title}</span>
            <span className="rp-saved-meta">
              <span className="ui-truncate">{r.caseId ? byCase.get(r.caseId)?.caseNo ?? t('Fall gelöscht', 'case deleted') : '–'}</span>
              <span className="ui-spacer" />
              <time title={fmtDateTime(r.updatedAt)}>{fmtAgo(Math.min(r.updatedAt, now), now)}</time>
              <button type="button" className="rp-saved-del" aria-label={t(`Bericht „${r.title}“ löschen`, `Delete report “${r.title}”`)} onClick={(e) => { e.stopPropagation(); void remove(r); }}><Trash2 aria-hidden /></button>
            </span>
          </div>
        )}
      />
    );
  }

  return (
    <aside className="rp-side" aria-label={t('Bericht erzeugen', 'Create report')}>
      <section className="rp-side-sec">
        <header className="rp-head"><h3>{t('Bericht erzeugen', 'Create report')}</h3></header>
        <Field label={t('Fall', 'Case')}>
          {(a) => (
            <Select
              {...a} label={t('Fall für den Bericht', 'Case for the report')} options={options} value={caseId}
              placeholder={cases.error ? t('Fälle nicht lesbar', 'Cases not readable') : cases.list.length ? t('Fall wählen', 'Choose case') : t('Noch kein Fall angelegt', 'No case created yet')}
              onChange={(v) => useReportsUi.setState({ caseId: v })} disabled={!cases.list.length}
            />
          )}
        </Field>
        <div className="rp-switches">
          <Switch checked={includeProposed} onChange={(v) => useReportsUi.setState({ includeProposed: v })} label={t('Vorgeschlagene Beziehungen aufnehmen', 'Include proposed relationships')} hint={t('gestrichelt und als „nicht bestätigt“ gekennzeichnet', 'dashed and marked “not confirmed”')} />
          <Switch checked={includeAi} onChange={(v) => useReportsUi.setState({ includeAi: v })} label={t('Ungeprüfte KI-Inhalte aufnehmen', 'Include unreviewed AI content')} hint={t('als „KI-Vorschlag, ungeprüft“ gekennzeichnet', 'marked “AI suggestion, unreviewed”')} />
        </div>
        <Field label={t('Bearbeiter auf dem Titelblatt', 'Analyst on the title page')} hint={t('leer: Einstellung „Berichte, Autor“', 'empty: setting “Reports, author”')}>
          {(a) => <TextInput {...a} value={author ?? defaultAuthor} onChange={(v) => useReportsUi.setState({ author: v })} maxLength={120} />}
        </Field>
        <Button variant="primary" icon={model && model.caseId === caseId ? RefreshCw : FilePlus2} disabled={!caseId} loading={status === 'building'} onClick={() => void build()}>
          {model && model.caseId === caseId ? t('Neu erzeugen', 'Rebuild') : t('Bericht erzeugen', 'Create report')}
        </Button>
        <p className="rp-hint">{t('Der Bericht entsteht nur aus der Akte, ohne erzeugten Fließtext. Nichts geht an GOTHAM AI.', 'The report is built only from the case file, without generated prose. Nothing is sent to GOTHAM AI.')}</p>
      </section>
      <section className="rp-side-sec is-grow">
        <header className="rp-head">
          <h3>{t('Gespeicherte Berichte', 'Saved reports')}</h3>
          <span className="rp-count">{saved.status === 'ok' ? saved.list.length : ''}</span>
          <span className="ui-spacer" />
          <Checkbox checked={onlyCase} onChange={setOnlyCase} label={t('nur dieser Fall', 'this case only')} disabled={!caseId} />
        </header>
        <div className="rp-saved-body">{savedBody}</div>
      </section>
    </aside>
  );
}

/* ── Rechte Spalte: Abschnitte und Export ─────────────────────────────── */
function Outline() {
  const t = useT();
  const model = useReportsUi((s) => s.model);
  const hidden = useReportsUi((s) => s.hidden);
  const status = useReportsUi((s) => s.status);
  if (!model) return null;
  const count = (id: SectionId) => {
    const s = model.sections.find((x) => x.id === id)!;
    return s.blocks.reduce((n, b) => n + (b.type === 'statements' ? b.items.length : b.type === 'table' ? (b.table === 'sources' ? model.sources.length : model.tables[b.table as 'chronology' | 'organizations' | 'places' | 'datasources'].length) : 0), 0);
  };
  return (
    <aside className="rp-outline" aria-label={t('Abschnitte und Export', 'Sections and export')}>
      <section className="rp-side-sec">
        <header className="rp-head"><h3>{t('Abschnitte', 'Sections')}</h3><span className="rp-count">{model.sections.length - hidden.length}/{model.sections.length}</span></header>
        <ol className="rp-toc">
          {model.sections.map((s) => {
            const locked = LOCKED.has(s.id);
            const n = count(s.id);
            return (
              <li key={s.id} className={cx(hidden.includes(s.id) && 'is-hidden', s.empty && 'is-empty')}>
                {locked ? (
                  <Tooltip content={s.id === 'title' ? t('Titelblatt gehört immer dazu', 'The title page is always included') : s.id === 'uncertainties' ? t('Unbelegte Aussagen müssen sichtbar bleiben', 'Unsourced statements must stay visible') : t('Ziel aller Fußnoten', 'Target of all footnotes')}>
                    <span className="rp-toc-lock" tabIndex={0}><Lock aria-hidden /></span>
                  </Tooltip>
                ) : (
                  <Checkbox hideLabel checked={!hidden.includes(s.id)} onChange={() => toggleSection(s.id)} label={t(`${t.bi(s.title)} im Bericht zeigen`, `Show ${t.bi(s.title)} in the report`)} />
                )}
                <button type="button" className="rp-toc-link" onClick={() => jumpTo(`rp-sec-${s.id}`)}>
                  <span className="rp-toc-n">{s.n}</span>
                  <span className="rp-toc-title">{t.bi(s.title)}</span>
                </button>
                <span className="rp-toc-count">{s.empty ? t('leer', 'empty') : n || ''}</span>
              </li>
            );
          })}
        </ol>
        <p className="rp-hint">{t('Ausblenden wirkt auf Vorschau, PDF, HTML und Markdown. JSON, CSV, GeoJSON und GraphML bleiben vollständig.', 'Hiding affects preview, PDF, HTML and Markdown. JSON, CSV, GeoJSON and GraphML stay complete.')}</p>
      </section>
      <section className="rp-side-sec">
        <header className="rp-head"><h3>{t('Export', 'Export')}</h3><span className="ui-spacer" /><Kbd keys="Ctrl+E" /></header>
        <ul className="rp-formats">
          {REPORT_FORMATS.map((f) => {
            const pdfOff = f === 'pdf' && !IN_TAURI;
            return (
              <li key={f}>
                <Button
                  size="sm" icon={f === 'pdf' ? FileText : Download} disabled={pdfOff || status === 'exporting'}
                  tooltip={pdfOff ? t('PDF entsteht nur in der Desktop-App (Druck über WebView2). Im Browser „HTML (druckfähig)“ exportieren und dort drucken.', 'PDF is only produced in the desktop app (printing via WebView2). In the browser export “HTML (printable)” and print it there.') : undefined}
                  onClick={() => void exportAs(f)}
                >
                  {t.bi(FORMAT_INFO[f])}
                </Button>
                {DOCUMENT_FORMATS.has(f) && hidden.length > 0 && <span className="rp-fmt-note">{t(`ohne ${hidden.length} Abschnitt(e)`, `without ${hidden.length} section(s)`)}</span>}
              </li>
            );
          })}
        </ul>
        {!IN_TAURI && <p className="rp-hint is-warn">{t('Im Browser gibt es keinen PDF-Druck. Die Desktop-App erzeugt das PDF aus genau diesem HTML.', 'There is no PDF printing in the browser. The desktop app produces the PDF from exactly this HTML.')}</p>}
      </section>
    </aside>
  );
}

/* ── Mitte ────────────────────────────────────────────────────────────── */
function Main() {
  const t = useT();
  const model = useReportsUi((s) => s.model);
  const status = useReportsUi((s) => s.status);
  const error = useReportsUi((s) => s.error);
  const savedAt = useReportsUi((s) => s.savedAt);
  const caseId = useReportsUi((s) => s.caseId);
  if (status === 'building' || status === 'loading') return <div className="rp-main"><LoadingState title={status === 'building' ? t('Bericht wird aus der Akte aufgebaut', 'Building the report from the case') : t('Bericht wird geladen', 'Loading report')} /></div>;
  if (error && !model) return <div className="rp-main"><ErrorState title={t('Bericht nicht erzeugt', 'Report not created')} detail={error} onRetry={caseId ? () => void build() : undefined} /></div>;
  if (!model) {
    return (
      <div className="rp-main">
        <EmptyState
          icon={BookText} title={t('Noch kein Bericht geöffnet', 'No report open yet')}
          detail={t('Links einen Fall wählen und „Bericht erzeugen“ klicken oder einen gespeicherten Bericht öffnen. Der Bericht hat 15 Abschnitte nach Anforderung 28; leere Abschnitte nennen ihren Grund.', 'Choose a case on the left and click “Create report”, or open a saved report. The report has 15 sections; empty sections state their reason.')}
          actions={caseId ? <Button variant="primary" icon={FilePlus2} onClick={() => void build()}>{t('Bericht erzeugen', 'Create report')}</Button> : undefined}
        />
      </div>
    );
  }
  const st = model.stats;
  return (
    <div className="rp-main">
      <div className="rp-bar">
        <div className="rp-bar-title">
          <span className="rp-caseno">{model.caseNo}</span>
          <strong className="ui-truncate">{model.title}</strong>
          {savedAt ? <Badge tone="accent">{t('gespeichert', 'saved')}</Badge> : <Badge tone="warn">{t('nicht gespeichert', 'not saved')}</Badge>}
        </div>
        <div className="rp-bar-stats" aria-label={t('Kennzahlen', 'Figures')}>
          <span title={t('Aussagen im Bericht', 'Statements in the report')}><b>{fmtNum(st.statements)}</b> {t('Aussagen', 'statements')}</span>
          <span className="is-ok"><b>{fmtNum(st.sourced)}</b> {t('belegt', 'sourced')}</span>
          <span className={st.unsourced ? 'is-bad' : undefined}><b>{fmtNum(st.unsourced)}</b> {t('unbelegt', 'unsourced')}</span>
          <span><b>{fmtNum(st.sources)}</b> {t('Quellen', 'sources')}</span>
          {st.contradictions > 0 && <span><b>{fmtNum(st.contradictions)}</b> {t('Widersprüche', 'contradictions')}</span>}
          {st.proposedOmitted > 0 && <span title={t('Vorgeschlagene Beziehungen, nicht aufgenommen', 'Proposed relationships, not included')}><b>{fmtNum(st.proposedOmitted)}</b> {t('Vorschläge weggelassen', 'proposals omitted')}</span>}
          {st.aiOmitted > 0 && <span title={t('Ungeprüfte KI-Inhalte, nicht aufgenommen', 'Unreviewed AI content, not included')}><b>{fmtNum(st.aiOmitted)}</b> {t('KI-Inhalte weggelassen', 'AI items omitted')}</span>}
          {st.redactions > 0 && <span className="is-warn" title={t('Zugangsdaten und lokale Pfade wurden aus den Texten entfernt', 'Credentials and local paths were removed from the texts')}><b>{fmtNum(st.redactions)}</b> {t('Ersetzungen', 'redactions')}</span>}
        </div>
        <div className="rp-bar-actions">
          <span className="rp-created">{t('erstellt', 'created')} {fmtDateTime(model.createdAt)}</span>
          <Button size="sm" variant="primary" icon={Save} loading={status === 'saving'} onClick={() => void save()}>{model.id ? t('Neue Fassung speichern', 'Save new version') : t('Speichern', 'Save')}</Button>
        </div>
      </div>
      <div className="rp-scroll"><Preview model={model} /></div>
    </div>
  );
}

export default function ReportsView() {
  const sizes = useUi((s) => s.panels.sizes);
  useEffect(() => {
    // Strg+E: Formate der aktiven Ansicht; PDF nur in der Desktop-App
    const formats = REPORT_FORMATS.filter((f) => f !== 'pdf' || IN_TAURI).map((f: ReportFormat) => ({ id: f, de: FORMAT_INFO[f].de, en: FORMAT_INFO[f].en }));
    return registerExporter('reports', { formats, run: (id) => exportAs(id as ReportFormat) });
  }, []);
  return (
    <div className="rp-view" data-reports>
      <Split
        direction="row" sizes={sizes}
        onSizes={(next) => useUi.getState().setPanels({ sizes: { ...useUi.getState().panels.sizes, ...next } })}
        items={[
          { id: 'reports/side', min: 250, share: 22, node: <Side /> },
          { id: 'reports/main', min: 480, share: 58, node: <Main /> },
          { id: 'reports/outline', min: 220, share: 20, node: <OutlineOrEmpty /> },
        ]}
      />
    </div>
  );
}

function OutlineOrEmpty() {
  const t = useT();
  const model = useReportsUi((s) => s.model);
  return model ? <Outline /> : (
    <aside className="rp-outline">
      <section className="rp-side-sec">
        <header className="rp-head"><h3>{t('Abschnitte', 'Sections')}</h3></header>
        <p className="rp-hint">{t('Nach dem Erzeugen lassen sich hier Abschnitte ein- und ausblenden und der Bericht in sieben Formaten exportieren: PDF, HTML, Markdown, JSON, CSV, GeoJSON, GraphML.', 'After creating, sections can be shown or hidden here and the report exported in seven formats: PDF, HTML, Markdown, JSON, CSV, GeoJSON, GraphML.')}</p>
        {registry.views.has('cases') && <Button size="sm" variant="ghost" icon={FolderOpen} onClick={() => useUi.getState().openView('cases')}>{t('Fälle öffnen', 'Open cases')}</Button>}
      </section>
    </aside>
  );
}
