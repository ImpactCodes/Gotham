/** Panel `document`: zuletzt geänderte Dokumente, Ablagefläche für Importe, laufende Importe. Klick öffnet DOCUMENTS. */
import './documents.css';
import { FileText, FileUp } from 'lucide-react';
import { fmtAgo, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { Button, EmptyState, ErrorState, LoadingState, useNow } from '@/ui';
import { HeaderSlot, usePanelFrame } from '@/shell/slots';
import { formatOf, FORMAT_LABEL, useDocumentList } from './data';
import { DropZone } from './ImportQueue';
import { isRunning, useImports } from './importer';
import { pickFiles } from './pick';
import { openDocument } from './state';

export default function DocumentPanel() {
  const t = useT();
  const list = useDocumentList();
  const running = useImports((s) => s.jobs.filter(isRunning).length);
  const now = useNow(60_000);
  const rows = (list.data ?? []).slice(0, 40);
  usePanelFrame({ count: list.data?.length });
  return (
    <DropZone className="dc-panel">
      <HeaderSlot><Button size="sm" variant="ghost" icon={FileUp} onClick={() => pickFiles()} shortcut="Ctrl+I">{t('Importieren', 'Import')}</Button></HeaderSlot>
      {running > 0 && <p className="dc-panel-run ui-mono">{t(`${fmtNum(running)} Import(e) laufen`, `${fmtNum(running)} import(s) running`)}</p>}
      {list.status === 'loading' && !list.data ? <LoadingState compact />
        : list.status === 'error' && !list.data ? <ErrorState compact title={t('Dokumentliste nicht lesbar', 'Document list not readable')} detail={list.error} onRetry={list.reload} />
          : !rows.length ? <EmptyState compact icon={FileText} title={t('Noch keine Dokumente', 'No documents yet')} detail={t('Dateien hierher ziehen oder Strg+I.', 'Drop files here or press Ctrl+I.')} />
            : (
              <ul className="dc-panel-list">
                {rows.map((r) => (
                  <li key={r.id}>
                    <button type="button" onClick={() => openDocument(r.id)} title={r.file_name}>
                      <span className="dc-panel-fmt ui-mono">{FORMAT_LABEL[formatOf(r)]}</span>
                      <span className="dc-panel-title">{r.title}</span>
                      <span className="ui-mono ui-faint">{r.page_count != null ? `${fmtNum(r.page_count)} S.` : ''}</span>
                      <span className="ui-mono ui-faint">{fmtAgo(r.updated_at, now)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
    </DropZone>
  );
}
