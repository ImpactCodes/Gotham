/**
 * Akte eines Dokuments: Kopf mit Metadaten, Prüfsumme und Aktionen; Reiter Vorschau, Markierungen, Versionen, Vergleich,
 * Metadaten und KI. Alle Texte aus dem Dokument werden als Text gesetzt.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Copy, Download, FileClock, FilePlus2, FileText, FolderPlus, GitCompareArrows, Languages, MoreHorizontal, Pencil, Sparkles, Trash2, TriangleAlert } from 'lucide-react';
import { addToCase } from '@/core/actions';
import { db } from '@/core/db';
import { saveBytes } from '@/core/export';
import { fmtBytes, fmtDate, fmtDateTime, fmtNum } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { openWindow, toast, toastError, useSelection } from '@/core/store';
import {
  Badge, Button, confirmDialog, CopyButton, cx, EmptyState, ErrorState, Icon, IconButton, KeyValue, LoadingState, MenuButton, Select, Tabs, TextArea, Tooltip,
} from '@/ui';
import { ACCEPTED_EXTENSIONS, pageLabel, removeAnnotation, updateAnnotation, type Annotation, type DocumentMeta } from './logic';
import { AiPane, askAbout, rememberAi, translate } from './AiPane';
import { AiTaskDialog, TASK_TEXT, type DocTask } from './AiTask';
import { Compare } from './Compare';
import { forget, formatOf, FORMAT_LABEL, loadFile, metaOf, shortHash, STATUS_LABEL, useAnnotations, useDocument, usePages, type DocRow, type VersionRow } from './data';
import { importFiles } from './importer';
import { MARK_COLORS, PageView, safeColor } from './PageView';
import { useDocsUi, type DocTab } from './state';

export async function saveOriginal(row: DocRow, version: number) {
  try {
    const f = await loadFile(row.id, version);
    await saveBytes(f.fileName, f.bytes);
  } catch (e) { toastError(tr('Original nicht gespeichert', 'Original not saved'), e); }
}

export async function deleteDocument(row: DocRow): Promise<boolean> {
  const ok = await confirmDialog({
    title: tr('Dokument löschen?', 'Delete document?'), danger: true, confirm: tr('Löschen', 'Delete'),
    text: tr(`„${row.title}“ wird mit allen Versionen, Seitentexten und Markierungen gelöscht. Fundstellen in Akten, die darauf verweisen, zeigen danach „Eintrag gelöscht“.`,
      `"${row.title}" is deleted with all versions, page texts and highlights. Passages in files that refer to it then show "entry deleted".`),
  });
  if (!ok) return false;
  try {
    await db.remove('documents', row.id);
    forget(row.id);
    if (useDocsUi.getState().activeId === row.id) useDocsUi.setState({ activeId: null, target: null });
    toast('ok', tr(`Gelöscht: ${row.title}`, `Deleted: ${row.title}`));
    return true;
  } catch (e) {
    toastError(tr('Nicht gelöscht', 'Not deleted'), e);
    return false;
  }
}

/* ── Markierungen ─────────────────────────────────────────────────────── */
function AnnotationItem({ a, meta, onJump }: { a: Annotation; meta: Partial<DocumentMeta>; onJump: () => void }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState(a.note ?? '');
  const save = async () => {
    try { await updateAnnotation(a.id, { note: note.trim() || null }); setEditing(false); } catch (e) { toastError(t('Anmerkung nicht gespeichert', 'Note not saved'), e); }
  };
  const remove = async () => {
    if (!(await confirmDialog({ title: t('Markierung löschen?', 'Delete highlight?'), text: a.quote.length > 160 ? `${a.quote.slice(0, 160)} …` : a.quote, confirm: t('Löschen', 'Delete'), danger: true }))) return;
    try { await removeAnnotation(a.id); toast('ok', t('Markierung gelöscht', 'Highlight deleted')); } catch (e) { toastError(t('Nicht gelöscht', 'Not deleted'), e); }
  };
  return (
    <li className="dc-ann" style={{ '--mk': safeColor(a.color) } as React.CSSProperties}>
      <div className="dc-ann-head">
        <button type="button" className="ui-link ui-mono" onClick={onJump}>{t.bi(pageLabel(meta, a.page))}</button>
        <span className="ui-mono ui-faint">{t('Zeichen', 'chars')} {fmtNum(a.start_char)}–{fmtNum(a.end_char)}</span>
        <span className="ui-faint">{fmtDateTime(a.created_at)}</span>
        <span className="ui-spacer" />
        <div className="dc-colors is-small" role="radiogroup" aria-label={t('Farbe', 'Colour')}>
          {MARK_COLORS.map((c) => (
            <button key={c.value} type="button" role="radio" aria-checked={safeColor(a.color) === c.value} aria-label={t(c.de, c.en)} title={t(c.de, c.en)}
              className={cx('dc-color', safeColor(a.color) === c.value && 'is-on')} style={{ '--mk': c.value } as React.CSSProperties}
              onClick={() => void updateAnnotation(a.id, { color: c.value }).catch((e) => toastError(t('Farbe nicht gespeichert', 'Colour not saved'), e))} />
          ))}
        </div>
        <IconButton size="sm" icon={Pencil} label={t('Anmerkung bearbeiten', 'Edit note')} onClick={() => setEditing((v) => !v)} />
        <IconButton size="sm" icon={Trash2} danger label={t('Markierung löschen', 'Delete highlight')} onClick={() => void remove()} />
      </div>
      <blockquote className="ui-selectable">{a.quote}</blockquote>
      {editing ? (
        <form className="dc-ann-edit" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <TextArea value={note} onChange={setNote} rows={2} aria-label={t('Anmerkung', 'Note')} autoFocus />
          <div><Button size="sm" variant="ghost" onClick={() => { setNote(a.note ?? ''); setEditing(false); }}>{t('Abbrechen', 'Cancel')}</Button><Button size="sm" variant="primary" type="submit">{t('Speichern', 'Save')}</Button></div>
        </form>
      ) : a.note ? <p className="dc-ann-note ui-selectable">{a.note}</p> : null}
    </li>
  );
}

/* ── Versionen ────────────────────────────────────────────────────────── */
function Versions({ row, versions, shown, onShow, onCompare }: { row: DocRow; versions: VersionRow[]; shown: number; onShow: (v: number) => void; onCompare: (a: number, b: number) => void }) {
  const t = useT();
  return (
    <table className="dc-table">
      <thead>
        <tr><th>{t('Version', 'Version')}</th><th>{t('Datei', 'File')}</th><th className="is-num">{t('Größe', 'Size')}</th><th className="is-num">{t('Seiten', 'Pages')}</th><th className="is-num">{t('Zeichen', 'Chars')}</th><th>SHA-256</th><th>{t('Importiert', 'Imported')}</th><th /></tr>
      </thead>
      <tbody>
        {versions.map((v, i) => {
          const prev = versions[i + 1];
          return (
            <tr key={v.id} className={cx(v.version === shown && 'is-on')}>
              <td className="ui-mono">v{v.version}{v.version === row.current_version && <Badge tone="accent">{t('aktuell', 'current')}</Badge>}</td>
              <td className="dc-td-file" title={v.file_name}>{v.file_name}{v.note && <div className="ui-faint">{v.note}</div>}</td>
              <td className="is-num ui-mono">{fmtBytes(v.size)}</td>
              <td className="is-num ui-mono">{v.page_count != null ? fmtNum(v.page_count) : '–'}</td>
              <td className="is-num ui-mono">{fmtNum(v.text_len)}</td>
              <td className="ui-mono"><Tooltip content={v.sha256}><span tabIndex={0}>{shortHash(v.sha256)}</span></Tooltip><CopyButton value={v.sha256} label={t('Prüfsumme kopieren', 'Copy checksum')} /></td>
              <td className="ui-mono">{fmtDateTime(v.created_at)}</td>
              <td className="dc-td-actions">
                <Button size="sm" variant="ghost" disabled={v.version === shown} onClick={() => onShow(v.version)}>{t('Anzeigen', 'Show')}</Button>
                {prev && <Button size="sm" variant="ghost" icon={GitCompareArrows} onClick={() => onCompare(prev.version, v.version)}>{t(`mit v${prev.version}`, `with v${prev.version}`)}</Button>}
                <IconButton size="sm" icon={Download} label={t('Original dieser Version speichern', 'Save original of this version')} onClick={() => void saveOriginal(row, v.version)} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/* ── Metadaten ────────────────────────────────────────────────────────── */
function Metadata({ row, version }: { row: DocRow; version: VersionRow | null }) {
  const t = useT();
  const m = metaOf(row, version);
  const format = formatOf(row);
  const unit: Record<string, string> = { page: t('Seiten', 'pages'), sheet: t('Blätter', 'sheets'), lines: t('Zeilenabschnitte', 'line sections'), features: t('Objektabschnitte', 'feature sections'), document: t('ein Abschnitt', 'one section'), image: t('Bild', 'image') };
  return (
    <div className="dc-meta">
      <KeyValue items={[
        { label: t('Titel', 'Title'), value: row.title },
        { label: t('Datei', 'File'), value: version?.file_name ?? row.file_name, mono: true },
        { label: t('Format', 'Format'), value: `${FORMAT_LABEL[format]} · ${row.mime}` },
        { label: t('Größe', 'Size'), value: fmtBytes(version?.size ?? row.size), mono: true },
        { label: 'SHA-256', value: version?.sha256 ?? row.sha256, mono: true, copy: version?.sha256 ?? row.sha256 },
        { label: t('Seiten', 'Pages'), value: row.page_count != null ? `${fmtNum(version?.page_count ?? row.page_count)} ${unit[m.pageUnit ?? 'page'] ?? m.pageUnit}` : null },
        { label: t('Textlänge', 'Text length'), value: version ? `${fmtNum(version.text_len)} ${t('Zeichen', 'characters')}` : null, mono: true },
        { label: t('Sprache', 'Language'), value: row.lang },
        { label: t('Status', 'Status'), value: t.bi(STATUS_LABEL[row.status] ?? { de: row.status, en: row.status }) },
        { label: t('Version', 'Version'), value: `${version ? `v${version.version}` : ''} · ${t('aktuell', 'current')} v${row.current_version}`, mono: true },
        { label: t('Importiert', 'Imported'), value: fmtDateTime(version?.created_at ?? row.created_at), mono: true },
        { label: t('Geändert', 'Changed'), value: fmtDateTime(row.updated_at), mono: true },
      ]} />
      <h4 className="ui-caps">{t('Aus der Datei gelesen', 'Read from the file')}</h4>
      <KeyValue items={[
        { label: t('Titel im Dokument', 'Title in document'), value: m.title },
        { label: t('Autor', 'Author'), value: m.author },
        { label: t('Erstellt (laut Datei)', 'Created (per file)'), value: m.createdAt ? fmtDateTime(Date.parse(m.createdAt)) : null, mono: true },
        { label: t('Geändert (laut Datei)', 'Modified (per file)'), value: m.modifiedAt ? fmtDateTime(Date.parse(m.modifiedAt)) : null, mono: true },
        { label: t('Erzeugt mit', 'Produced with'), value: m.producer },
        { label: t('Originalname', 'Original name'), value: m.originalFileName, mono: true },
        { label: t('Zeichenkodierung', 'Encoding'), value: m.encoding, mono: true },
        { label: t('Trennzeichen', 'Delimiter'), value: m.delimiter != null ? JSON.stringify(m.delimiter) : null, mono: true },
        { label: t('Spalten', 'Columns'), value: m.columns?.length ? m.columns.join(', ') : null },
        { label: t('Zeilen', 'Rows'), value: m.rows != null ? fmtNum(m.rows) : null, mono: true },
        { label: t('Geo-Objekte', 'Features'), value: m.featureCount != null ? `${fmtNum(m.featureCount)}${m.geometryTypes?.length ? ` · ${m.geometryTypes.join(', ')}` : ''}` : null },
        { label: t('Ausdehnung', 'Extent'), value: m.bbox?.length ? m.bbox.map((n) => n.toFixed(4)).join(', ') : null, mono: true },
        { label: t('Bildgröße', 'Image size'), value: m.width && m.height ? `${m.width} × ${m.height} px` : null, mono: true },
        { label: t('Ausgeblendete Blätter', 'Hidden sheets'), value: m.hiddenSheets?.length ? m.hiddenSheets.join(', ') : null },
        { label: t('Texterkennung', 'Text recognition'), value: m.ocr ? t(`${m.ocr.pages.length} Seite(n), Sprachen ${m.ocr.languages}, Konfidenz ${m.ocr.pages.map((p) => `S.${p.page}: ${Math.round(p.confidence)} %`).join(', ')}`, `${m.ocr.pages.length} page(s), languages ${m.ocr.languages}, confidence ${m.ocr.pages.map((p) => `p.${p.page}: ${Math.round(p.confidence)} %`).join(', ')}`) : null },
        { label: t('Seiten ohne Text', 'Pages without text'), value: m.textlessPages?.length ? m.textlessPages.join(', ') : null, mono: true },
      ].filter((i) => i.value != null && i.value !== '')} />
      {!!m.warnings?.length && (
        <>
          <h4 className="ui-caps">{t('Hinweise beim Import', 'Import notes')}</h4>
          <ul className="dc-warnings">{m.warnings.map((w, i) => <li key={i}><Icon icon={TriangleAlert} size="sm" />{t(w.de, w.en)}</li>)}</ul>
        </>
      )}
    </div>
  );
}

/* ── Akte ─────────────────────────────────────────────────────────────── */
export function DocumentFile({ id, documents }: { id: string; documents: DocRow[] }) {
  const t = useT();
  const doc = useDocument(id);
  const ui = useDocsUi();
  const row = doc.data?.row ?? null;
  const versions = useMemo(() => doc.data?.versions ?? [], [doc.data]);
  const version = ui.version ?? row?.current_version ?? null;
  const versionRow = versions.find((v) => v.version === version) ?? null;
  const pages = usePages(row ? id : null, version);
  const annotations = useAnnotations(row ? id : null, version);
  const [task, setTask] = useState<DocTask | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const activeCase = useSelection((s) => s.activeCaseId);

  // Seite in den gültigen Bereich holen, wenn eine andere Version weniger Seiten hat
  useEffect(() => {
    const n = pages.data?.length ?? 0;
    if (n && ui.page > n) useDocsUi.setState({ page: n });
  }, [pages.data, ui.page]);
  // Vergleich ohne Auswahl: Vorgänger links, aktuelle Version rechts
  useEffect(() => {
    if (ui.tab !== 'compare' || !row || ui.compare.a || ui.compare.b) return;
    useDocsUi.setState({ compare: { a: versions.length > 1 ? { documentId: row.id, version: versions[1].version } : null, b: { documentId: row.id, version: row.current_version } } });
  }, [ui.tab, row, versions, ui.compare.a, ui.compare.b]);

  if (doc.status === 'loading' && !doc.data) return <LoadingState title={t('Dokument wird geladen', 'Loading document')} />;
  if (doc.status === 'missing') return <EmptyState icon={FileText} title={t('Dokument nicht gefunden', 'Document not found')} detail={t('Es wurde gelöscht oder nie importiert.', 'It was deleted or never imported.')} />;
  if (doc.status === 'error' && !doc.data) return <ErrorState title={t('Dokument nicht lesbar', 'Document not readable')} detail={doc.error} onRetry={doc.reload} />;
  if (!row || version == null) return null;

  const format = formatOf(row);
  const target = ui.target && ui.target.documentId === id && (ui.target.version == null || ui.target.version === version) ? { page: ui.target.page, start: ui.target.start, end: ui.target.end, seq: ui.target.seq } : null;
  const setTab = (tab: DocTab) => useDocsUi.setState({ tab });
  const jump = (a: Annotation) => useDocsUi.setState({ tab: 'preview', page: a.page, target: { documentId: id, version, page: a.page, start: a.start_char, end: a.end_char, seq: Date.now() } });
  const versionOptions = versions.map((v) => ({ value: String(v.version), label: `v${v.version}${v.version === row.current_version ? ` · ${t('aktuell', 'current')}` : ''} · ${fmtDate(v.created_at)}` }));
  const annList = annotations.data ?? [];
  const old = version !== row.current_version;

  const tabs = [
    { id: 'preview', label: t('Vorschau', 'Preview') },
    { id: 'annotations', label: t('Markierungen', 'Highlights'), count: annList.length },
    { id: 'versions', label: t('Versionen', 'Versions'), count: versions.length },
    { id: 'compare', label: t('Vergleich', 'Compare') },
    { id: 'meta', label: t('Metadaten', 'Metadata') },
    { id: 'ai', label: t('KI', 'AI') },
  ];

  return (
    <div className="dc-file">
      <header className="dc-file-head">
        <div className="dc-file-title">
          <Badge>{FORMAT_LABEL[format]}</Badge>
          <h3 className="ui-selectable" title={row.title}>{row.title}</h3>
          {row.status !== 'indexed' && <Badge tone="warn">{t.bi(STATUS_LABEL[row.status] ?? { de: row.status, en: row.status })}</Badge>}
          {old && <Badge tone="warn" icon={FileClock}>{t(`ältere Version v${version}`, `older version v${version}`)}</Badge>}
        </div>
        <div className="dc-file-meta">
          <span className="ui-mono" title={versionRow?.file_name ?? row.file_name}>{versionRow?.file_name ?? row.file_name}</span>
          <span className="ui-mono">{fmtBytes(versionRow?.size ?? row.size)}</span>
          <span className="ui-mono">{t(`${fmtNum(pages.data?.length ?? versionRow?.page_count ?? row.page_count ?? 0)} Seiten`, `${fmtNum(pages.data?.length ?? versionRow?.page_count ?? row.page_count ?? 0)} pages`)}</span>
          <span className="ui-mono" title={t('Importzeitpunkt dieser Version', 'Import time of this version')}>{t('importiert', 'imported')} {fmtDateTime(versionRow?.created_at ?? row.created_at)}</span>
          <Tooltip content={`SHA-256 ${versionRow?.sha256 ?? row.sha256}`}><span className="ui-mono" tabIndex={0}>SHA-256 {shortHash(versionRow?.sha256 ?? row.sha256)}</span></Tooltip>
          <CopyButton value={versionRow?.sha256 ?? row.sha256} label={t('Prüfsumme kopieren', 'Copy checksum')} />
        </div>
        <div className="dc-file-tools">
          <Select size="sm" className="dc-version" label={t('Version', 'Version')} options={versionOptions} value={String(version)} onChange={(v) => useDocsUi.setState({ version: Number(v) === row.current_version ? null : Number(v), target: null })} />
          <Button size="sm" icon={FilePlus2} onClick={() => picker.current?.click()} tooltip={t('Geänderte Fassung derselben Datei als neue Version importieren', 'Import a changed copy of the same file as a new version')}>{t('Neue Version', 'New version')}</Button>
          <input
            ref={picker} type="file" hidden accept={ACCEPTED_EXTENSIONS.join(',')}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { importFiles([f], { intoDocument: { id: row.id, title: row.title } }); useDocsUi.setState({ queueOpen: true }); } }}
          />
          <Button size="sm" icon={FolderPlus} onClick={() => void addToCase({ kind: 'document', id: row.id, label: row.title })} tooltip={activeCase ? undefined : t('Kein Fall aktiv', 'No case active')}>{t('In den Fall', 'Add to case')}</Button>
          <Button size="sm" icon={Download} onClick={() => void saveOriginal(row, version)}>{t('Original', 'Original')}</Button>
          <MenuButton size="sm" variant="ghost" icon={Sparkles} label="GOTHAM AI" items={[
            { label: t(TASK_TEXT.summary.de, TASK_TEXT.summary.en), icon: TASK_TEXT.summary.icon, run: () => setTask('summary') },
            { label: t(TASK_TEXT.extract.de, TASK_TEXT.extract.en), icon: TASK_TEXT.extract.icon, run: () => setTask('extract') },
            { label: t('Widersprüche prüfen …', 'Check contradictions …'), icon: TASK_TEXT.contradictions.icon, run: () => setTab('ai') },
            { separator: true },
            { label: t('Ins Deutsche übersetzen', 'Translate into German'), icon: Languages, run: () => translate(row, version, 'de') },
            { label: t('Ins Englische übersetzen', 'Translate into English'), icon: Languages, run: () => translate(row, version, 'en') },
            { label: t('GOTHAM AI fragen', 'Ask GOTHAM AI'), icon: Bot, run: () => askAbout(row) },
          ]} />
          <MenuButton size="sm" variant="ghost" iconOnly icon={MoreHorizontal} label={t('Weitere Aktionen', 'More actions')} items={[
            { label: t('Fundstellenfenster öffnen', 'Open passage window'), icon: FileText, run: () => openWindow('evidence', { documentId: row.id, version, page: ui.page }) },
            { label: t('Mit anderer Fassung vergleichen', 'Compare with another version'), icon: GitCompareArrows, run: () => useDocsUi.setState({ tab: 'compare', compare: { a: { documentId: row.id, version: versions.find((v) => v.version < version)?.version ?? version }, b: { documentId: row.id, version } } }) },
            { label: t('Prüfsumme kopieren', 'Copy checksum'), icon: Copy, run: () => void navigator.clipboard.writeText(versionRow?.sha256 ?? row.sha256) },
            { separator: true },
            { label: t('Dokument löschen …', 'Delete document …'), icon: Trash2, danger: true, run: () => void deleteDocument(row) },
          ]} />
        </div>
      </header>
      <div className="dc-file-tabs"><Tabs items={tabs} value={ui.tab} onChange={(v) => setTab(v as DocTab)} label={t('Bereiche des Dokuments', 'Document sections')} /></div>
      <div className={cx('dc-file-body', ui.tab === 'preview' && 'is-flush', ui.tab === 'compare' && 'is-flush')}>
        {ui.tab === 'preview' && (
          pages.status === 'error' ? <ErrorState title={t('Seitentext nicht lesbar', 'Page text not readable')} detail={pages.error} onRetry={pages.reload} />
            : !pages.data ? <LoadingState title={t('Seiten werden geladen', 'Loading pages')} />
              : <PageView row={row} version={version} fileName={versionRow?.file_name ?? row.file_name} meta={metaOf(row, versionRow)} pages={pages.data} page={ui.page} onPage={(p) => useDocsUi.setState({ page: p })} annotations={annList} target={target} />
        )}
        {ui.tab === 'annotations' && (
          annotations.status === 'error' ? <ErrorState title={t('Markierungen nicht lesbar', 'Highlights not readable')} detail={annotations.error} onRetry={annotations.reload} />
            : !annList.length ? <EmptyState title={t('Keine Markierungen in dieser Version', 'No highlights in this version')} detail={t('Text in der Vorschau auswählen und „Markieren“ wählen. Markierungen gehören zu genau einer Version.', 'Select text in the preview and choose "Highlight". Highlights belong to exactly one version.')} />
              : <ul className="dc-anns">{annList.map((a) => <AnnotationItem key={a.id} a={a} meta={metaOf(row, versionRow)} onJump={() => jump(a)} />)}</ul>
        )}
        {ui.tab === 'versions' && (
          <Versions
            row={row} versions={versions} shown={version} onShow={(v) => useDocsUi.setState({ version: v === row.current_version ? null : v, tab: 'preview', page: 1, target: null })}
            onCompare={(a, b) => useDocsUi.setState({ tab: 'compare', compare: { a: { documentId: row.id, version: a }, b: { documentId: row.id, version: b } } })}
          />
        )}
        {ui.tab === 'compare' && <Compare documents={documents} initial={ui.compare} onSides={(a, b) => useDocsUi.setState({ compare: { a, b } })} />}
        {ui.tab === 'meta' && <Metadata row={row} version={versionRow} />}
        {ui.tab === 'ai' && <AiPane row={row} version={version} others={documents} />}
      </div>
      {task && <AiTaskDialog task={task} docs={[{ documentId: row.id, version, title: row.title }]} onClose={() => setTask(null)} onResult={(r) => { rememberAi([row.id], r); setTab('ai'); }} />}
    </div>
  );
}
