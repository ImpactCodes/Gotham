/**
 * Fenster `ai-passage`: die Fundstelle eines Zitats im lokalen Dokument. Zeigt Dokument, Fassung, Seite und Zeichenbereich
 * und die ganze gespeicherte Seite mit markierter Textstelle. Unbelegte Zitate zeigen den Grund und die Angabe des Modells,
 * aber keine Markierung, weil es keine geprüfte Stelle gibt.
 */
import { useEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, FileText, MessageSquareQuote } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { rpc } from '@/core/rpc';
import { openWindow } from '@/core/store';
import { Badge, Button, EmptyState, ErrorState, Icon, KeyValue, LoadingState } from '@/ui';
import type { PassageProps } from './actions';
import { problemText } from './present';
import './ai.css';

interface Loaded { title: string; fileName: string | null; current: number | null; text: string | null; pages: number }

export default function PassageWindow({ props }: { windowId: string; props: PassageProps }) {
  const t = useT();
  const p = props;
  const [state, setState] = useState<{ status: 'loading' | 'ok' | 'error' | 'missing'; data?: Loaded; error?: string }>({ status: 'loading' });
  const mark = useRef<HTMLElement>(null);
  useEffect(() => {
    let live = true;
    if (!p.documentId) { setState({ status: 'missing' }); return; }
    setState({ status: 'loading' });
    (async () => {
      const doc = await rpc('repo.get', { table: 'documents', id: p.documentId! });
      if (!doc) return { status: 'missing' as const };
      const pages = await rpc('docs.pages', { documentId: p.documentId!, ...(p.version != null ? { version: p.version } : {}) });
      const page = p.page != null ? pages.find((x) => x.page === p.page) : null;
      return {
        status: 'ok' as const,
        data: { title: String(doc.title ?? doc.file_name ?? p.documentId), fileName: doc.file_name ?? null, current: doc.current_version ?? null, text: page?.text ?? null, pages: pages.length },
      };
    })().then((r) => { if (live) setState(r); }, (e) => { if (live) setState({ status: 'error', error: e instanceof Error ? e.message : String(e) }); });
    return () => { live = false; };
  }, [p.documentId, p.version, p.page]);
  useEffect(() => { mark.current?.scrollIntoView({ block: 'center' }); }, [state.status]);

  const evidence = p.origin === 'evidence';
  const head = evidence ? (
    <div className="ai-passage-state is-evidence" role="status">
      <Icon icon={FileText} />
      <div>
        <strong>{t('Fundstelle aus der Akte', 'Evidence from the case file')}</strong>
        <p>{t('Gespeicherter Beleg; die Markierung zeigt die erfasste Textstelle im gespeicherten Seitentext.', 'Stored evidence; the highlight shows the recorded passage in the stored page text.')}</p>
      </div>
      {p.n != null && <Badge tone="info">{t('Quelle', 'Source')} {p.n}</Badge>}
    </div>
  ) : (
    <div className={p.verified ? 'ai-passage-state is-ok' : 'ai-passage-state is-unverified'} role="status">
      <Icon icon={p.verified ? CircleCheck : CircleAlert} />
      <div>
        <strong>{p.verified ? t('Belegt: steht wörtlich an dieser Stelle', 'Verified: appears verbatim at this location') : t('Unbelegt', 'Unverified')}</strong>
        {!p.verified && <p>{problemText(p.problem)}</p>}
      </div>
      {p.n != null && <Badge tone={p.verified ? 'accent' : 'warn'}>{t('Verweis', 'Ref')} {p.n}</Badge>}
    </div>
  );

  if (state.status === 'loading') return <div className="ai-passage">{head}<LoadingState compact /></div>;
  if (state.status === 'error') return <div className="ai-passage">{head}<ErrorState compact title={t('Dokument nicht lesbar', 'Document not readable')} detail={state.error} /></div>;
  if (state.status === 'missing' || !state.data) {
    return (
      <div className="ai-passage">
        {head}
        <EmptyState compact icon={FileText} title={t('Kein lokales Dokument zu diesem Zitat', 'No local document for this citation')} detail={t('Das Dokument wurde gelöscht oder das Modell hat eine unbekannte Quelle genannt.', 'The document was deleted or the model named an unknown source.')} />
        <Quote label={t('Angabe des Modells', 'Model\'s quote')} text={p.quote} />
      </div>
    );
  }
  const d = state.data;
  const text = d.text;
  // Belege aus der Akte ohne Zeichenbereich: Zitat im Seitentext suchen (nur wörtlich), sonst ohne Markierung
  let range: [number, number] | null = null;
  if (text != null && p.startChar != null && p.endChar != null && p.endChar <= text.length && p.startChar < p.endChar && (p.verified || evidence)) range = [p.startChar, p.endChar];
  else if (evidence && text != null && p.quote.trim().length >= 8) {
    const at = text.indexOf(p.quote.trim());
    if (at >= 0) range = [at, at + p.quote.trim().length];
  }
  const hasRange = range != null;
  return (
    <div className="ai-passage">
      {head}
      <KeyValue items={[
        { label: t('Dokument', 'Document'), value: d.title },
        ...(d.fileName ? [{ label: t('Datei', 'File'), value: d.fileName, mono: true }] : []),
        { label: t('Fassung', 'Version'), mono: true, value: p.version != null ? `${p.version}${d.current != null && d.current !== p.version ? t(` (aktuell ${d.current})`, ` (current ${d.current})`) : ''}` : null },
        { label: t('Seite', 'Page'), mono: true, value: p.page != null ? `${p.page} / ${d.pages}` : null },
        { label: t('Zeichen', 'Characters'), mono: true, value: p.startChar != null && p.endChar != null ? `${fmtNum(p.startChar)}–${fmtNum(p.endChar)}` : null },
      ]} />
      {!p.verified && !evidence && <Quote label={t('Angabe des Modells (nicht im gespeicherten Text gefunden)', 'Model\'s quote (not found in the stored text)')} text={p.quote} />}
      {evidence && !hasRange && p.quote && <Quote label={t('Erfasstes Zitat (so nicht im gespeicherten Seitentext gefunden)', 'Recorded quote (not found as such in the stored page text)')} text={p.quote} />}
      {text == null ? (
        <EmptyState compact title={t('Seite ohne gespeicherten Text', 'Page without stored text')} />
      ) : (
        <div className="ai-passage-page" tabIndex={0} aria-label={t('Seitentext', 'Page text')}>
          {range ? (
            <>
              {text.slice(0, range[0])}
              <mark ref={mark} className="ai-passage-mark">{text.slice(range[0], range[1])}</mark>
              {text.slice(range[1])}
            </>
          ) : text}
        </div>
      )}
      {registry.windows.has('evidence') && p.documentId && (
        <div className="ai-passage-foot">
          <Button size="sm" icon={FileText} onClick={() => openWindow('evidence', { documentId: p.documentId, version: p.version, page: p.page, startChar: p.startChar, endChar: p.endChar })}>{t('Im Dokumentmodul öffnen', 'Open in documents')}</Button>
        </div>
      )}
    </div>
  );
}

function Quote({ label, text }: { label: string; text: string }) {
  if (!text) return null;
  return (
    <figure className="ai-passage-quote">
      <figcaption><Icon icon={MessageSquareQuote} size="sm" />{label}</figcaption>
      <blockquote>{text}</blockquote>
    </figure>
  );
}
