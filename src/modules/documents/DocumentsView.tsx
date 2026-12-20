/**
 * DOCUMENTS (Anforderung 21): Liste mit Suche, Filtern, Metadaten, Prüfsumme und Versionen; Volltextsuche über alle
 * indexierten Abschnitte; Akte des gewählten Dokuments mit Vorschau, Markierungen, Versionen, Vergleich und KI.
 * Import per Drag-and-drop oder Dateiauswahl (Strg+I) mit Fortschritt und Abbruch.
 */
import './documents.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileSearch, FileText, FileUp, FolderInput, Trash2, TriangleAlert, X } from 'lucide-react';
import { registerExporter } from '@/core/actions';
import { fmtBytes, fmtNum } from '@/core/format';
import { rpc } from '@/core/rpc';
import { useT } from '@/core/i18n';
import { onAction } from '@/core/shortcuts';
import { openWindow, useSelection, useUi } from '@/core/store';
import type { ChunkHit } from '@/core/contracts';
import { Badge, Button, cx, DataTable, EmptyState, ErrorState, Icon, IconButton, LoadingState, SearchField, Split, Switch, Tooltip, VirtualList, type DataColumn, type DataTableHandle } from '@/ui';
import { ACCEPTED_EXTENSIONS, pageLabel } from './logic';
import { formatOf, FORMAT_LABEL, LIST_LIMIT, shortHash, STATUS_LABEL, useDocumentList, type DocRow } from './data';
import { DocumentFile, deleteDocument } from './DocumentFile';
import { DropZone, ImportQueue } from './ImportQueue';
import { useImports } from './importer';
import { ACCEPT, pickFiles } from './pick';
import { selectDocument, useDocsUi } from './state';
import { tableExportRows } from './table-export';

if (import.meta.env.DEV && ACCEPTED_EXTENSIONS.join(',') !== ACCEPT) console.warn('documents/pick.ts: Endungsliste weicht von ACCEPTED_EXTENSIONS ab');

/* ── Volltext ─────────────────────────────────────────────────────────── */
const termsOf = (q: string) => q.replace(/["()]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !/^(AND|OR|NOT)$/.test(w)).map((w) => w.replace(/\*$/, '').toLowerCase());

/** Fundstelle im Abschnitt: erstes Vorkommen eines Suchworts, sonst der ganze Abschnitt. */
function locate(hit: ChunkHit, terms: string[]): { start: number; end: number } {
  const low = hit.text.toLowerCase();
  for (const term of terms) {
    const i = low.indexOf(term);
    if (i >= 0) return { start: hit.startChar + i, end: hit.startChar + i + term.length };
  }
  return { start: hit.startChar, end: hit.endChar };
}

/** Ausschnitt um das erste Suchwort, Treffer als <mark> (Text, kein HTML). */
function Snippet({ text, terms }: { text: string; terms: string[] }) {
  const low = text.toLowerCase();
  const first = Math.min(...terms.map((w) => { const i = low.indexOf(w); return i < 0 ? Infinity : i; }));
  const from = Number.isFinite(first) ? Math.max(0, first - 120) : 0;
  const part = text.slice(from, from + 320);
  const re = terms.length ? new RegExp(`(${terms.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi') : null;
  const pieces = re ? part.split(re) : [part];
  return (
    <p className="dc-hit-snippet">
      {from > 0 && '… '}
      {pieces.map((p, i) => (re && i % 2 === 1 ? <mark key={i}>{p}</mark> : <span key={i}>{p}</span>))}
      {from + 320 < text.length && ' …'}
    </p>
  );
}

function FulltextResults({ query, hits, documents, onClose }: { query: string; hits: ChunkHit[]; documents: Map<string, DocRow>; onClose: () => void }) {
  const t = useT();
  const terms = useMemo(() => termsOf(query), [query]);
  const docs = new Set(hits.map((h) => h.documentId)).size;
  return (
    <div className="dc-hits">
      <header className="dc-hits-head">
        <Icon icon={FileSearch} size="sm" />
        <span>{t(`${fmtNum(hits.length)} Abschnitte in ${fmtNum(docs)} Dokumenten für „${query}“`, `${fmtNum(hits.length)} passages in ${fmtNum(docs)} documents for "${query}"`)}</span>
        <span className="ui-spacer" />
        <IconButton size="sm" icon={X} label={t('Volltextsuche schließen', 'Close full-text search')} onClick={onClose} />
      </header>
      {!hits.length ? <EmptyState compact title={t('Keine Treffer', 'No hits')} detail={t('Kein indexierter Abschnitt enthält diese Wörter.', 'No indexed passage contains these words.')} /> : (
        <VirtualList
          items={hits} getId={(h) => h.id} label={t('Volltexttreffer', 'Full-text hits')} estimate={84}
          onOpen={(h) => { const r = locate(h, terms); selectDocument(h.documentId, { version: h.version, page: h.page, start: r.start, end: r.end }); }}
          renderItem={(h) => {
            const d = documents.get(h.documentId);
            return (
              <div className="dc-hit">
                <div className="dc-hit-head">
                  <strong className="ui-truncate">{h.documentTitle}</strong>
                  <span className="ui-mono ui-dim">{t.bi(pageLabel(d?.meta_json, h.page))} · v{h.version}</span>
                  <Tooltip content={t('BM25-Wert des Abschnitts', 'BM25 score of the passage')}><span className="ui-mono ui-faint" tabIndex={0}>{h.score.toFixed(2)}</span></Tooltip>
                  <span className="ui-spacer" />
                  <button
                    type="button" className="ui-link" onClick={(e) => { e.stopPropagation(); const r = locate(h, terms); openWindow('evidence', { documentId: h.documentId, version: h.version, page: h.page, startChar: r.start, endChar: r.end }); }}
                  >{t('Fenster', 'Window')}</button>
                </div>
                <Snippet text={h.text} terms={terms} />
              </div>
            );
          }}
        />
      )}
    </div>
  );
}

/* ── Liste ────────────────────────────────────────────────────────────── */
function useColumns(): DataColumn<DocRow>[] {
  const t = useT();
  return useMemo(() => [
    {
      id: 'title', header: t('Titel', 'Title'), value: (r) => r.title, grow: true, minWidth: 160, hideable: false,
      cell: (r) => <span className="dc-cell-title" title={`${r.title}\n${r.file_name}`}>{r.status !== 'indexed' && <Icon icon={TriangleAlert} size="sm" className="dc-cell-warn" />}{r.title}</span>,
    },
    { id: 'file', header: t('Datei', 'File'), value: (r) => r.file_name, width: 160, mono: true, hidden: true },
    { id: 'format', header: t('Format', 'Format'), type: 'enum', value: (r) => FORMAT_LABEL[formatOf(r)], width: 92 },
    { id: 'pages', header: t('Seiten', 'Pages'), type: 'number', value: (r) => r.page_count ?? null, width: 78, mono: true, align: 'end' },
    { id: 'size', header: t('Größe', 'Size'), type: 'number', value: (r) => r.size, format: (v: number) => fmtBytes(v), width: 84, mono: true, align: 'end', hidden: true },
    { id: 'version', header: t('Version', 'Version'), type: 'number', value: (r) => r.current_version, format: (v: number) => `v${v}`, width: 84, mono: true, align: 'end', hidden: true },
    { id: 'status', header: t('Status', 'Status'), type: 'enum', value: (r) => t.bi(STATUS_LABEL[r.status] ?? { de: r.status, en: r.status }), width: 96, hidden: true },
    { id: 'updated', header: t('Geändert', 'Changed'), type: 'time', value: (r) => r.updated_at, width: 150 },
    { id: 'created', header: t('Importiert', 'Imported'), type: 'time', value: (r) => r.created_at, width: 130, hidden: true },
    { id: 'sha', header: 'SHA-256', value: (r) => r.sha256, format: (v: string) => shortHash(v), width: 150, mono: true, hidden: true },
    { id: 'lang', header: t('Sprache', 'Language'), type: 'enum', value: (r) => r.lang ?? '', width: 80, hidden: true },
    { id: 'author', header: t('Autor', 'Author'), value: (r) => r.meta_json?.author ?? '', width: 140, hidden: true },
  ], [t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
}

export default function DocumentsView() {
  const t = useT();
  const list = useDocumentList();
  const ui = useDocsUi();
  const jobs = useImports((s) => s.jobs.length);
  const activeCase = useSelection((s) => s.activeCaseId);
  const sizes = useUi((s) => s.panels.sizes);
  const columns = useColumns();
  const table = useRef<DataTableHandle<DocRow>>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(ui.fulltext);
  const [hits, setHits] = useState<{ query: string; status: 'loading' | 'ok' | 'error'; hits: ChunkHit[]; error?: string } | null>(null);
  const [intoCase, setIntoCase] = useState(false);
  const rows = list.data ?? [];
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

  useEffect(() => onAction('search.open', () => { search.current?.focus(); search.current?.select(); }), []);
  useEffect(() => { if (ui.focusTick) search.current?.focus(); }, [ui.focusTick]);
  useEffect(() => registerExporter('documents', {
    formats: [{ id: 'csv', de: 'Dokumentliste als CSV', en: 'Document list as CSV' }],
    run: () => tableExportRows(table.current?.rows() ?? rows),
  }), [rows]);
  // Erstes Dokument wählen, wenn keins gewählt ist
  useEffect(() => {
    if (!ui.activeId && rows.length) useDocsUi.setState({ activeId: rows[0].id, version: null, page: 1 });
    if (ui.activeId && list.status === 'ok' && !byId.has(ui.activeId) && !rows.length) useDocsUi.setState({ activeId: null });
  }, [ui.activeId, rows, byId, list.status]);

  const runFulltext = (q: string) => {
    const text = q.trim();
    useDocsUi.setState({ fulltext: text });
    if (!text) { setHits(null); return; }
    setHits({ query: text, status: 'loading', hits: [] });
    rpc('docs.search_chunks', { text, limit: 200 }).then(
      (h) => setHits((cur) => (cur?.query === text ? { query: text, status: 'ok', hits: h } : cur)),
      (e) => setHits((cur) => (cur?.query === text ? { query: text, status: 'error', hits: [], error: e instanceof Error ? e.message : String(e) } : cur)),
    );
  };

  const empty = list.status === 'ok' && !rows.length;
  const left = (
    <div className="dc-left">
      <div className="dc-list">
        {hits ? (
          hits.status === 'loading' ? <LoadingState compact title={t('Volltextsuche läuft', 'Full-text search running')} />
            : hits.status === 'error' ? <ErrorState compact title={t('Volltextsuche fehlgeschlagen', 'Full-text search failed')} detail={hits.error} onRetry={() => runFulltext(hits.query)} />
              : <FulltextResults query={hits.query} hits={hits.hits} documents={byId} onClose={() => { setHits(null); setQuery(''); useDocsUi.setState({ fulltext: '' }); }} />
        ) : list.status === 'error' && !list.data ? (
          <ErrorState title={t('Dokumentliste nicht lesbar', 'Document list not readable')} detail={list.error} onRetry={list.reload} />
        ) : empty ? (
          <EmptyState
            icon={FileText} title={t('Noch keine Dokumente', 'No documents yet')}
            detail={t('Dateien hierher ziehen oder über „Importieren“ auswählen. Gelesen wird lokal; nichts verlässt das Gerät.', 'Drag files here or choose them via "Import". Reading happens locally; nothing leaves the device.')}
            actions={<Button variant="primary" icon={FileUp} onClick={() => pickFiles({ intoCase })} shortcut="Ctrl+I">{t('Importieren', 'Import')}</Button>}
          />
        ) : (
          <DataTable
            ref={table} data={rows} columns={columns} getId={(r) => r.id} label={t('Dokumente', 'Documents')}
            loading={list.status === 'loading' && !list.data} error={list.status === 'error' ? list.error : null} onRetry={list.reload}
            onActive={(r) => { if (r.id !== useDocsUi.getState().activeId) selectDocument(r.id); }}
            onOpen={(r) => selectDocument(r.id)}
            rowTone={(r) => (r.status === 'indexed' ? null : 'var(--warn)')}
            rowMenu={(r) => [
              { label: t('Öffnen', 'Open'), run: () => selectDocument(r.id) },
              { label: t('Im Fundstellenfenster öffnen', 'Open in passage window'), run: () => openWindow('evidence', { documentId: r.id }) },
              { separator: true },
              { label: t('Löschen …', 'Delete …'), icon: Trash2, danger: true, run: () => void deleteDocument(r) },
            ]}
            emptyText={t('Kein Dokument passt zu Suche und Filter.', 'No document matches search and filter.')}
            footer={<span className="dc-foot">{t(`${fmtNum(rows.length)} Dokumente`, `${fmtNum(rows.length)} documents`)}{rows.length >= LIST_LIMIT && <span className="dc-flag"> · {t(`nur die ${fmtNum(LIST_LIMIT)} zuletzt geänderten geladen`, `only the ${fmtNum(LIST_LIMIT)} most recently changed loaded`)}</span>}</span>}
          />
        )}
      </div>
      {jobs > 0 && <ImportQueue />}
    </div>
  );

  return (
    <DropZone className="dc-view" caseId={intoCase ? activeCase : null} onDropped={(n) => { if (n) useDocsUi.setState({ queueOpen: true }); }}>
      <div className="dc-toolbar" role="toolbar" aria-label={t('Dokumente', 'Documents')}>
        <span className="dc-view-title ui-caps">{t('Dokumente', 'Documents')}</span>
        <Badge>{fmtNum(rows.length)}</Badge>
        <Button size="sm" variant="primary" icon={FileUp} onClick={() => pickFiles({ intoCase })} shortcut="Ctrl+I">{t('Importieren', 'Import')}</Button>
        {activeCase && (
          <Tooltip content={t('Neue Importe zusätzlich in den aktiven Fall legen', 'Also put new imports into the active case')}>
            <span className="dc-intocase"><Icon icon={FolderInput} size="sm" /><Switch checked={intoCase} onChange={setIntoCase} label={t('in den aktiven Fall', 'into active case')} /></span>
          </Tooltip>
        )}
        <span className="ui-spacer" />
        <form className="dc-fulltext" onSubmit={(e) => { e.preventDefault(); runFulltext(query); }}>
          <SearchField
            inputRef={search} value={query} onChange={setQuery} onSubmit={() => runFulltext(query)} shortcut="Ctrl+F"
            label={t('Volltextsuche in allen Dokumenten', 'Full-text search in all documents')} placeholder={t('Volltext in allen Dokumenten …', 'Full text in all documents …')}
            loading={hits?.status === 'loading'}
          />
        </form>
      </div>
      <div className="dc-main">
        <Split
          direction="row" sizes={{ list: sizes['documents/list'] ?? 0.38, file: sizes['documents/file'] ?? 0.62 }}
          onSizes={(s) => useUi.getState().setPanels({ sizes: { ...useUi.getState().panels.sizes, 'documents/list': s.list, 'documents/file': s.file } })}
          items={[
            { id: 'list', min: 300, share: 0.38, node: left },
            {
              id: 'file', min: 420, share: 0.62,
              node: (
                <div className={cx('dc-right')}>
                  {ui.activeId ? <DocumentFile key={ui.activeId} id={ui.activeId} documents={rows} /> : (
                    <EmptyState icon={FileText} title={empty ? t('Noch nichts zu zeigen', 'Nothing to show yet') : t('Dokument wählen', 'Choose a document')} detail={empty ? t('Nach dem ersten Import erscheint das Dokument hier mit Vorschau, Markierungen und Versionen.', 'After the first import the document appears here with preview, highlights and versions.') : t('Links ein Dokument anklicken oder per Pfeiltasten wählen.', 'Click a document on the left or choose it with the arrow keys.')} />
                  )}
                </div>
              ),
            },
          ]}
        />
      </div>
    </DropZone>
  );
}
