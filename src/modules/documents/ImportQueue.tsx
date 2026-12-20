/**
 * Importliste mit Fortschritt, Abbruch und klaren Meldungen: geschützt, beschädigt, abgelehnt, Duplikat, kein lesbarer Text
 * (mit Angebot der lokalen Texterkennung). Dazu die Ablagefläche für Drag-and-drop.
 */
import { useState, type ReactNode } from 'react';
import { Ban, CircleCheck, Copy, FileUp, LoaderCircle, RotateCcw, ScanText, TriangleAlert, X } from 'lucide-react';
import { fmtBytes, fmtNum } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { Badge, Button, cx, Icon, IconButton, Tooltip } from '@/ui';
import { cancelAll, cancelImport, clearFinished, dismissImport, errorKind, importFiles, isRunning, retryImport, saveWithoutOcr, useImports, type ImportJob } from './importer';
import { selectDocument } from './state';
import { pageRanges } from './AiTask';

function phaseText(j: ImportJob): string {
  const p = j.progress;
  switch (j.status) {
    case 'queued': return tr('Wartet', 'Waiting');
    case 'hashing': return tr('Prüfsumme gegen den Bestand', 'Checksum against the store');
    case 'saving': return tr('Wird gespeichert und indexiert', 'Saving and indexing');
    case 'ocr':
      if (p?.phase === 'ocr-load') return tr('Texterkennung wird geladen (lokal)', 'Loading text recognition (local)');
      return p && p.total ? tr(`Texterkennung Seite ${p.done + 1} von ${p.total}`, `Text recognition page ${p.done + 1} of ${p.total}`) : tr('Texterkennung', 'Text recognition');
    case 'reading':
      if (p?.phase === 'read' || p?.phase === 'queued') return tr('Datei wird gelesen', 'Reading file');
      return p && p.total ? tr(`Text wird gelesen: ${fmtNum(p.done)} von ${fmtNum(p.total)}`, `Reading text: ${fmtNum(p.done)} of ${fmtNum(p.total)}`) : tr('Text wird gelesen', 'Reading text');
    default: return '';
  }
}

function JobRow({ j }: { j: ImportJob }) {
  const t = useT();
  const running = isRunning(j);
  const p = j.progress;
  const share = p && p.total ? Math.min(1, p.done / p.total) : null;
  const kind = j.error ? errorKind(j.error.code) : null;
  let body: ReactNode = null;
  let tone = 'is-run';
  if (running) {
    body = (
      <>
        <span className="dc-job-phase">{phaseText(j)}</span>
        <span className={cx('dc-job-bar', share == null && 'is-indeterminate')} role="progressbar" aria-label={phaseText(j)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={share == null ? undefined : Math.round(share * 100)}>
          <i style={share == null ? undefined : { width: `${share * 100}%` }} />
        </span>
      </>
    );
  } else if (j.status === 'done' && j.result) {
    tone = 'is-ok';
    body = (
      <span className="dc-job-msg">
        <Icon icon={CircleCheck} size="sm" />{j.intoDocument ? t(`Als Version ${j.result.version} gespeichert`, `Saved as version ${j.result.version}`) : t('Importiert', 'Imported')} · {t(`${fmtNum(j.result.chunks)} ${j.result.chunks === 1 ? 'Abschnitt' : 'Abschnitte'} indexiert`, `${fmtNum(j.result.chunks)} ${j.result.chunks === 1 ? 'passage' : 'passages'} indexed`)}
        <button type="button" className="ui-link" onClick={() => selectDocument(j.result!.documentId, { version: j.result!.version })}>{t('Öffnen', 'Open')}</button>
      </span>
    );
  } else if (j.status === 'duplicate' && j.duplicate) {
    tone = 'is-info';
    body = (
      <span className="dc-job-msg">
        <Icon icon={Copy} size="sm" />{t.bi(j.duplicate.notice)}
        <button type="button" className="ui-link" onClick={() => selectDocument(j.duplicate!.documentId)}>{t('Vorhandenes öffnen', 'Open existing')}</button>
      </span>
    );
  } else if (j.status === 'ask_ocr' && j.textless) {
    tone = 'is-warn';
    body = (
      <div className="dc-job-ask">
        <span className="dc-job-msg"><Icon icon={ScanText} size="sm" />{t(`${j.textless.pages.length} von ${j.textless.total} Seiten ohne lesbaren Text (vermutlich eingescannt): Seiten ${pageRanges(j.textless.pages)}.`, `${j.textless.pages.length} of ${j.textless.total} pages without readable text (probably scanned): pages ${pageRanges(j.textless.pages)}.`)}</span>
        <div className="dc-job-actions">
          <Button size="sm" variant="primary" icon={ScanText} onClick={() => retryImport(j.id, { ocr: true })} tooltip={t('Lokal mit Tesseract, ohne Netz. Kann je Seite einige Sekunden dauern.', 'Locally with Tesseract, no network. May take a few seconds per page.')}>{t('Mit Texterkennung lesen', 'Read with text recognition')}</Button>
          <Button size="sm" onClick={() => void saveWithoutOcr(j.id)}>{t('Ohne Texterkennung speichern', 'Save without text recognition')}</Button>
        </div>
      </div>
    );
  } else if (j.status === 'failed' && j.error && kind) {
    tone = kind.tone === 'critical' ? 'is-error' : 'is-warn';
    body = (
      <div className="dc-job-ask">
        <span className="dc-job-msg">
          <Badge tone={kind.tone}>{t.bi(kind.label)}</Badge>
          {j.error.detail ? <Tooltip content={j.error.detail}><span tabIndex={0}>{t.bi(j.error.text)}</span></Tooltip> : <span>{t.bi(j.error.text)}</span>}
        </span>
        <div className="dc-job-actions">
          {j.error.canOcr && <Button size="sm" variant="primary" icon={ScanText} onClick={() => retryImport(j.id, { ocr: true })}>{t('Mit Texterkennung lesen', 'Read with text recognition')}</Button>}
          {(j.error.code === 'no_text' || j.error.code === 'ocr_empty') && <Button size="sm" onClick={() => retryImport(j.id, { allowNoText: true, ocr: false })}>{t('Ohne Text importieren', 'Import without text')}</Button>}
          {(j.error.code === 'core' || j.error.code === 'internal' || j.error.code === 'ocr_unavailable') && <Button size="sm" icon={RotateCcw} onClick={() => retryImport(j.id)}>{t('Erneut versuchen', 'Retry')}</Button>}
        </div>
      </div>
    );
  } else if (j.status === 'cancelled') {
    tone = 'is-muted';
    body = (
      <span className="dc-job-msg"><Icon icon={Ban} size="sm" />{t('Abgebrochen', 'Cancelled')}<button type="button" className="ui-link" onClick={() => retryImport(j.id)}>{t('Erneut starten', 'Start again')}</button></span>
    );
  }
  return (
    <li className={cx('dc-job', tone)}>
      <div className="dc-job-head">
        {running ? <Icon icon={LoaderCircle} size="sm" className="ui-spin" /> : j.status === 'failed' ? <Icon icon={TriangleAlert} size="sm" /> : <Icon icon={FileUp} size="sm" />}
        <span className="dc-job-name" title={j.name}>{j.name}</span>
        <span className="ui-mono ui-faint">{fmtBytes(j.size)}</span>
        {j.intoDocument && <Badge>{t('neue Version', 'new version')}</Badge>}
        {j.caseId && <Badge tone="info">{t('in den Fall', 'into case')}</Badge>}
        <span className="ui-spacer" />
        {running
          ? <Button size="sm" variant="ghost" onClick={() => cancelImport(j.id)}>{t('Abbrechen', 'Cancel')}</Button>
          : <IconButton size="sm" icon={X} label={t('Aus der Liste entfernen', 'Remove from list')} onClick={() => dismissImport(j.id)} />}
      </div>
      {body}
    </li>
  );
}

export function ImportQueue() {
  const t = useT();
  const jobs = useImports((s) => s.jobs);
  if (!jobs.length) return null;
  const running = jobs.filter(isRunning).length;
  const failed = jobs.filter((j) => j.status === 'failed').length;
  return (
    <section className="dc-queue" aria-label={t('Importe', 'Imports')}>
      <header className="dc-queue-head">
        <span className="ui-caps">{t('Importe', 'Imports')}</span>
        <span className="ui-mono ui-dim">{t(`${fmtNum(jobs.length)} · ${fmtNum(running)} laufend · ${fmtNum(failed)} mit Fehler`, `${fmtNum(jobs.length)} · ${fmtNum(running)} running · ${fmtNum(failed)} failed`)}</span>
        <span className="ui-spacer" />
        {running > 0 && <Button size="sm" variant="ghost" onClick={cancelAll}>{t('Alle abbrechen', 'Cancel all')}</Button>}
        <Button size="sm" variant="ghost" onClick={clearFinished} disabled={jobs.every((j) => isRunning(j) || j.status === 'failed' || j.status === 'ask_ocr')}>{t('Erledigte entfernen', 'Clear finished')}</Button>
      </header>
      <ul className="dc-jobs">{jobs.map((j) => <JobRow key={j.id} j={j} />)}</ul>
    </section>
  );
}

const hasFiles = (e: React.DragEvent) => [...e.dataTransfer.types].includes('Files');

/** Fläche, auf der man Dateien ablegen kann. Zeigt beim Ziehen eine Markierung. */
export function DropZone({ children, caseId, className, onDropped }: { children: ReactNode; caseId?: string | null; className?: string; onDropped?: (n: number) => void }) {
  const t = useT();
  const [over, setOver] = useState(0);
  return (
    <div
      className={cx('dc-drop', over > 0 && 'is-over', className)}
      onDragEnter={(e) => { if (hasFiles(e)) { e.preventDefault(); setOver((n) => n + 1); } }}
      onDragLeave={(e) => { if (hasFiles(e)) setOver((n) => Math.max(0, n - 1)); }}
      onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(0);
        const n = importFiles([...e.dataTransfer.files], { caseId });
        onDropped?.(n);
      }}
    >
      {children}
      {over > 0 && (
        <div className="dc-drop-hint" aria-hidden>
          <Icon icon={FileUp} size="xl" />
          <strong>{t('Dateien hier ablegen', 'Drop files here')}</strong>
          <span>{t('PDF, DOCX, XLSX, TXT, Markdown, CSV, JSON, GeoJSON, Bilder', 'PDF, DOCX, XLSX, TXT, Markdown, CSV, JSON, GeoJSON, images')}</span>
        </div>
      )}
    </div>
  );
}
