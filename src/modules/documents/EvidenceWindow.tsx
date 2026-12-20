/**
 * Fenster `evidence`: öffnet eine Fundstelle genau dort, wo sie steht: Dokument, Version, Seite und Zeichenbereich.
 * Props: `{ documentId, version?, page?, startChar?, endChar? }` (fehlende Version = aktuelle). Akten, Suche und
 * GOTHAM AI öffnen ihre Belege hierüber.
 */
import './documents.css';
import { useEffect, useMemo, useState } from 'react';
import { Copy, ExternalLink, FileClock, TriangleAlert } from 'lucide-react';
import { fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { toast, toastError, useWindows } from '@/core/store';
import { Badge, Button, CopyButton, EmptyState, ErrorState, Icon, LoadingState, Tooltip } from '@/ui';
import { pageLabel } from './logic';
import { FORMAT_LABEL, formatOfVersion, metaOf, shortHash, useAnnotations, useDocument, usePages } from './data';
import { PageView } from './PageView';
import { openDocument } from './state';

export interface EvidenceProps {
  documentId: string;
  version?: number | null;
  page?: number | null;
  startChar?: number | null;
  endChar?: number | null;
}

let seq = 0;

export default function EvidenceWindow({ windowId, props }: { windowId: string; props: EvidenceProps }) {
  const t = useT();
  const p = props ?? ({} as EvidenceProps);
  const doc = useDocument(p.documentId ?? null);
  const row = doc.data?.row ?? null;
  const versions = doc.data?.versions ?? [];
  const wanted = p.version ?? row?.current_version ?? null;
  const versionRow = versions.find((v) => v.version === wanted) ?? null;
  const versionMissing = !!row && p.version != null && !versionRow && doc.status === 'ok';
  const version = versionMissing ? row!.current_version : wanted;
  const pages = usePages(row ? row.id : null, version);
  const annotations = useAnnotations(row ? row.id : null, version);
  const startPage = p.page && p.page > 0 ? p.page : 1;
  const [page, setPage] = useState(startPage);
  const key = `${p.documentId}@${p.version ?? ''}:${p.page ?? ''}:${p.startChar ?? ''}-${p.endChar ?? ''}`;
  const target = useMemo(() => (
    versionMissing ? null : { page: startPage, start: p.startChar ?? null, end: p.endChar ?? null, seq: ++seq, label: t('Fundstelle', 'Passage') }
  ), [key, versionMissing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setPage(startPage), [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (row) useWindows.getState().update(windowId, { title: `${t('Fundstelle', 'Passage')} · ${row.title}` });
  }, [row?.title, windowId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!p.documentId) return <ErrorState compact title={t('Keine Fundstelle angegeben', 'No passage given')} />;
  if (doc.status === 'loading' && !doc.data) return <LoadingState title={t('Fundstelle wird geladen', 'Loading passage')} />;
  if (doc.status === 'missing') {
    return <EmptyState icon={TriangleAlert} title={t('Dokument gelöscht', 'Document deleted')} detail={t('Die Fundstelle verweist auf ein Dokument, das es nicht mehr gibt. Der Beleg bleibt in der Akte als „Eintrag gelöscht“ stehen.', 'The passage refers to a document that no longer exists. The evidence remains in the file as "entry deleted".')} />;
  }
  if (doc.status === 'error' && !doc.data) return <ErrorState title={t('Dokument nicht lesbar', 'Document not readable')} detail={doc.error} onRetry={doc.reload} />;
  if (!row || version == null) return null;

  const pageText = pages.data?.find((x) => x.page === startPage)?.text ?? null;
  const hasRange = p.startChar != null && p.endChar != null && p.endChar > p.startChar;
  const quote = hasRange && pageText != null && p.endChar! <= pageText.length ? pageText.slice(p.startChar!, p.endChar!) : null;
  const pageMissing = pages.data && !pages.data.some((x) => x.page === startPage);
  const fileName = versionRow?.file_name ?? row.file_name;
  const meta = metaOf(row, versionRow);
  const format = formatOfVersion(row, fileName);
  const copy = async () => {
    if (!quote) return;
    const ref = `${quote}\n— ${row.title}, ${t('Version', 'version')} ${version}, ${t.bi(pageLabel(meta, startPage))}`;
    try { await navigator.clipboard.writeText(ref); toast('ok', t('Zitat mit Fundstelle kopiert', 'Quote with passage copied')); } catch (e) { toastError(t('Nicht kopiert', 'Not copied'), e); }
  };

  return (
    <div className="dc-evidence">
      <header className="dc-ev-head">
        <div className="dc-ev-line">
          <Badge>{FORMAT_LABEL[format]}</Badge>
          <strong className="dc-ev-title ui-selectable" title={row.title}>{row.title}</strong>
        </div>
        <div className="dc-ev-line ui-mono ui-dim">
          <span>{t('Version', 'Version')} {version}{version === row.current_version ? ` (${t('aktuell', 'current')})` : ''}</span>
          <span>{t.bi(pageLabel(meta, startPage))}</span>
          {hasRange && <span>{t('Zeichen', 'chars')} {fmtNum(p.startChar!)}–{fmtNum(p.endChar!)}</span>}
          <span title={t('Import dieser Version', 'Import of this version')}>{t('importiert', 'imported')} {fmtDateTime(versionRow?.created_at ?? row.created_at)}</span>
          <Tooltip content={`SHA-256 ${versionRow?.sha256 ?? row.sha256}`}><span tabIndex={0}>{shortHash(versionRow?.sha256 ?? row.sha256)}</span></Tooltip>
          <CopyButton value={versionRow?.sha256 ?? row.sha256} label={t('Prüfsumme kopieren', 'Copy checksum')} />
        </div>
        {version !== row.current_version && <p className="dc-note is-warn"><Icon icon={FileClock} size="sm" />{t(`Die Fundstelle gehört zu Version ${version}. Aktuell ist Version ${row.current_version}; der Text kann sich dort geändert haben.`, `The passage belongs to version ${version}. The current version is ${row.current_version}; the text may have changed there.`)}</p>}
        {versionMissing && <p className="dc-note is-warn"><Icon icon={TriangleAlert} size="sm" />{t(`Version ${p.version} gibt es nicht mehr. Gezeigt wird die aktuelle Version ${row.current_version}; die Stelle ist deshalb nicht markiert.`, `Version ${p.version} no longer exists. The current version ${row.current_version} is shown; the passage is therefore not highlighted.`)}</p>}
        {pageMissing && <p className="dc-note is-warn"><Icon icon={TriangleAlert} size="sm" />{t(`Seite ${startPage} gibt es in dieser Version nicht.`, `Page ${startPage} does not exist in this version.`)}</p>}
        {quote && <blockquote className="dc-ev-quote ui-selectable">{quote}</blockquote>}
        <div className="dc-ev-tools">
          {quote && <Button size="sm" icon={Copy} onClick={() => void copy()}>{t('Zitat kopieren', 'Copy quote')}</Button>}
          <Button size="sm" icon={ExternalLink} onClick={() => openDocument(row.id, { version: version === row.current_version ? null : version, page: startPage, start: p.startChar ?? null, end: p.endChar ?? null })}>{t('In DOCUMENTS öffnen', 'Open in DOCUMENTS')}</Button>
        </div>
      </header>
      <div className="dc-ev-body">
        {pages.status === 'error' ? <ErrorState compact title={t('Seitentext nicht lesbar', 'Page text not readable')} detail={pages.error} onRetry={pages.reload} />
          : !pages.data ? <LoadingState compact title={t('Seite wird geladen', 'Loading page')} />
            : <PageView row={row} version={version} fileName={fileName} meta={meta} pages={pages.data} page={page} onPage={setPage} annotations={annotations.data ?? []} target={target} compact />}
      </div>
    </div>
  );
}
