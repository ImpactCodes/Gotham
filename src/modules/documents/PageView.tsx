/**
 * Eine Seite eines Dokuments mit Blätterleiste, Darstellungswahl, Zoom und Markieren. Gemeinsam für die Ansicht DOCUMENTS
 * und das Fundstellenfenster `evidence`.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Copy, FileImage, FileText, Highlighter, Maximize, Minus, Plus } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { toast, toastError } from '@/core/store';
import { Button, cx, EmptyState, Field, IconButton, Popover, Segmented, TextArea } from '@/ui';
import { annotate, pageLabel, type Annotation, type DocumentFormat, type DocumentMeta } from './logic';
import { formatOfVersion, type DocRow, type PageText } from './data';
import { ImageView, monoFormat, PdfPage, previewKind, safeColor, TextView, type Mark, type TextSelection, type Zoom } from './Preview';

/** Farben für Markierungen (Palette 04.1). Gespeichert wird der Farbwert, wie ihn die Tabelle vorsieht. */
export const MARK_COLORS: { value: string; de: string; en: string }[] = [
  { value: '#F2A93B', de: 'Gelb', en: 'Yellow' },
  { value: '#479DFF', de: 'Blau', en: 'Blue' },
  { value: '#4DDB98', de: 'Grün', en: 'Green' },
  { value: '#EF4444', de: 'Rot', en: 'Red' },
];

export interface PageTarget { page: number; start: number | null; end: number | null; seq: number; label?: string }

function AnnotateForm({ selection, onSave, onCancel }: { selection: TextSelection; onSave: (note: string, color: string) => Promise<void>; onCancel: () => void }) {
  const t = useT();
  const [note, setNote] = useState('');
  const [color, setColor] = useState(MARK_COLORS[0].value);
  const [busy, setBusy] = useState(false);
  return (
    <form className="dc-annotate" onSubmit={(e) => { e.preventDefault(); setBusy(true); void onSave(note, color).finally(() => setBusy(false)); }}>
      <strong className="ui-caps">{t('Markierung setzen', 'Add highlight')}</strong>
      <blockquote className="dc-quote">{selection.quote.length > 280 ? `${selection.quote.slice(0, 280)} …` : selection.quote}</blockquote>
      <Field label={t('Anmerkung (optional)', 'Note (optional)')}>{(p) => <TextArea {...p} value={note} onChange={setNote} rows={3} data-autofocus="" />}</Field>
      <div className="dc-colors" role="radiogroup" aria-label={t('Farbe', 'Colour')}>
        {MARK_COLORS.map((c) => (
          <button
            key={c.value} type="button" role="radio" aria-checked={color === c.value} aria-label={t(c.de, c.en)} title={t(c.de, c.en)}
            className={cx('dc-color', color === c.value && 'is-on')} style={{ '--mk': c.value } as React.CSSProperties} onClick={() => setColor(c.value)}
          />
        ))}
      </div>
      <div className="dc-annotate-foot">
        <Button size="sm" variant="ghost" onClick={onCancel}>{t('Abbrechen', 'Cancel')}</Button>
        <Button size="sm" variant="primary" type="submit" icon={Highlighter} loading={busy}>{t('Markieren', 'Highlight')}</Button>
      </div>
    </form>
  );
}

export function PageView({ row, version, fileName, meta: versionMeta, pages, page, onPage, annotations, target, readOnly, compact }: {
  row: DocRow; version: number;
  /** Metadaten dieser Fassung (siehe `metaOf`) */
  meta?: Partial<DocumentMeta>;
  /** Dateiname dieser Fassung, bestimmt das Vorschauformat */
  fileName: string;
  pages: PageText[];
  page: number;
  onPage: (page: number) => void;
  annotations: Annotation[];
  target: PageTarget | null;
  /** keine neuen Markierungen (z. B. gelöschtes Dokument) */
  readOnly?: boolean;
  compact?: boolean;
}) {
  const t = useT();
  const meta = versionMeta ?? row.meta_json ?? {};
  const format: DocumentFormat = useMemo(() => formatOfVersion(row, fileName), [row, fileName]);
  const kind = previewKind(format);
  const [mode, setMode] = useState<'page' | 'text'>('page');
  const [zoom, setZoom] = useState<Zoom>('fit');
  const [mismatch, setMismatch] = useState(false);
  const [selection, setSelection] = useState<TextSelection | null>(null);
  const [annotating, setAnnotating] = useState(false);
  const total = pages.length;
  const current = pages.find((p) => p.page === page) ?? null;
  const text = current?.text ?? '';
  const ocr = meta.ocr?.pages?.find((p) => p.page === page)?.confidence ?? null;

  useEffect(() => { setSelection(null); setAnnotating(false); }, [page, version, row.id]);
  // Fundstellen auf Seiten aus der Texterkennung stehen nur im Text
  useEffect(() => { if (target && kind === 'pdf' && ocr != null) setMode('text'); }, [target, kind, ocr]);

  const marks = useMemo<Mark[]>(() => {
    const out: Mark[] = annotations.filter((a) => a.page === page).map((a) => ({
      id: a.id, start: a.start_char, end: a.end_char, kind: 'annotation', color: a.color, title: a.note ? `${t('Anmerkung', 'Note')}: ${a.note}` : t('Markierung', 'Highlight'),
    }));
    if (target && target.page === page && target.start != null && target.end != null && target.end > target.start) {
      out.push({ id: 'target', start: target.start, end: target.end, kind: 'target', title: target.label ?? t('Fundstelle', 'Passage') });
    }
    return out;
  }, [annotations, page, target, t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const scrollKey = target && target.page === page ? target.seq : null;
  const targetOutside = target && target.page === page && target.start != null && target.end != null && (target.end > text.length || target.start < 0);

  const onMismatch = useCallback((m: boolean) => setMismatch(m), []);
  const go = (n: number) => { if (n >= 1 && n <= total) onPage(n); };
  const save = async (note: string, color: string) => {
    if (!selection) return;
    try {
      await annotate({ documentId: row.id, version, page, start: selection.start, end: selection.end, note, color, pageText: text });
      toast('ok', t('Markierung gespeichert', 'Highlight saved'));
      setAnnotating(false);
      setSelection(null);
      window.getSelection()?.removeAllRanges();
    } catch (e) { toastError(t('Markierung nicht gespeichert', 'Highlight not saved'), e); }
  };
  const copy = async () => {
    if (!selection) return;
    try { await navigator.clipboard.writeText(selection.quote); toast('ok', t('Zitat kopiert', 'Quote copied')); } catch (e) { toastError(t('Nicht kopiert', 'Not copied'), e); }
  };

  const label = t.bi(pageLabel(meta, page));
  const sheets = meta.pageUnit === 'sheet' && total > 1 && total <= 40;
  const showText = kind === 'text' || mode === 'text';
  const textView = (
    <TextView
      text={text} marks={marks} onSelect={readOnly ? undefined : setSelection} mono={monoFormat(format)} scrollKey={scrollKey}
      label={text ? `${t('Text', 'Text')} · ${label}` : t('Diese Seite enthält keinen gespeicherten Text.', 'This page has no stored text.')}
    />
  );

  return (
    <div className={cx('dc-pageview', compact && 'is-compact')}>
      <div className="dc-pagebar" role="toolbar" aria-label={t('Seite', 'Page')}>
        {sheets ? (
          <div className="dc-sheets" role="tablist" aria-label={t('Blätter', 'Sheets')}>
            {pages.map((p) => (
              <button key={p.page} type="button" role="tab" aria-selected={p.page === page} className={cx('dc-sheet', p.page === page && 'is-on')} onClick={() => onPage(p.page)}>
                {meta.pageLabels?.[p.page - 1] ?? p.page}{meta.hiddenSheets?.includes(meta.pageLabels?.[p.page - 1] ?? '') && <span className="ui-faint"> ({t('ausgeblendet', 'hidden')})</span>}
              </button>
            ))}
          </div>
        ) : (
          <>
            <IconButton size="sm" icon={ChevronLeft} label={t('Vorige Seite', 'Previous page')} disabled={page <= 1} onClick={() => go(page - 1)} />
            <label className="dc-pagein">
              <span className="ui-sr">{t('Seite', 'Page')}</span>
              <input
                className="ui-input is-mono" type="number" min={1} max={Math.max(1, total)} value={page}
                onChange={(e) => { const n = Number(e.target.value); if (Number.isInteger(n)) go(n); }}
              />
              <span className="ui-faint">/ {fmtNum(total)}</span>
            </label>
            <IconButton size="sm" icon={ChevronRight} label={t('Nächste Seite', 'Next page')} disabled={page >= total} onClick={() => go(page + 1)} />
            <span className="dc-pagelabel" title={label}>{label}</span>
          </>
        )}
        <span className="ui-spacer" />
        {kind !== 'text' && (
          <Segmented
            size="sm" label={t('Darstellung', 'Display')} value={mode} onChange={setMode}
            options={[{ value: 'page', label: kind === 'pdf' ? t('Seite', 'Page') : t('Bild', 'Image'), icon: kind === 'pdf' ? FileText : FileImage }, { value: 'text', label: t('Text', 'Text'), icon: FileText }]}
          />
        )}
        {kind === 'pdf' && mode === 'page' && (
          <>
            <IconButton size="sm" icon={Minus} label={t('Verkleinern', 'Zoom out')} onClick={() => setZoom((z) => Math.max(0.4, Math.round(((z === 'fit' ? 1 : z) - 0.2) * 10) / 10))} />
            <Button size="sm" variant="ghost" icon={Maximize} active={zoom === 'fit'} onClick={() => setZoom('fit')} tooltip={t('Seitenbreite', 'Fit width')}>{zoom === 'fit' ? t('Breite', 'Fit') : `${Math.round(zoom * 100)} %`}</Button>
            <IconButton size="sm" icon={Plus} label={t('Vergrößern', 'Zoom in')} onClick={() => setZoom((z) => Math.min(4, Math.round(((z === 'fit' ? 1 : z) + 0.2) * 10) / 10))} />
          </>
        )}
        {!readOnly && (
          <Button
            size="sm" icon={Highlighter} disabled={!selection} onClick={() => setAnnotating(true)}
            tooltip={selection ? t('Ausgewählten Text markieren', 'Highlight the selected text') : t('Zuerst Text auf der Seite auswählen', 'Select text on the page first')}
          >{t('Markieren', 'Highlight')}</Button>
        )}
        <IconButton size="sm" icon={Copy} label={t('Auswahl als Zitat kopieren', 'Copy selection as quote')} disabled={!selection} onClick={() => void copy()} />
      </div>
      {targetOutside && <p className="dc-note is-warn">{t('Der Zeichenbereich der Fundstelle liegt außerhalb des gespeicherten Seitentexts. Die Seite ist geöffnet, die Stelle konnte nicht markiert werden.', 'The character range of the passage lies outside the stored page text. The page is open, the passage could not be highlighted.')}</p>}
      <div className={cx('dc-pagebody', kind === 'pdf' && mode === 'page' && 'is-pdf')}>
        {!total && <EmptyState compact title={t('Keine Seiten gespeichert', 'No pages stored')} detail={t('Für diese Fassung liegt kein Text vor.', 'There is no text for this version.')} />}
        {total > 0 && kind === 'pdf' && mode === 'page' && (
          <>
            <PdfPage
              docKey={`${row.id}@${version}`} documentId={row.id} version={version} page={page} storedText={current?.text ?? null}
              marks={marks} zoom={zoom} onSelect={readOnly ? undefined : setSelection} scrollKey={mismatch ? null : scrollKey} onMismatch={onMismatch} ocrPage={ocr}
            />
            {mismatch && <div className="dc-under"><h4 className="ui-caps">{t('Gespeicherter Text dieser Seite', 'Stored text of this page')}</h4>{textView}</div>}
          </>
        )}
        {total > 0 && kind === 'image' && mode === 'page' && (
          <div className="dc-imagewrap">
            <ImageView documentId={row.id} version={version} label={row.title} />
            <div className="dc-under">
              <h4 className="ui-caps">{ocr != null || meta.ocr ? t('Erkannter Text (lokale Texterkennung)', 'Recognised text (local text recognition)') : t('Gespeicherter Text', 'Stored text')}</h4>
              {textView}
            </div>
          </div>
        )}
        {total > 0 && showText && textView}
      </div>
      {annotating && selection && (
        <Popover anchor={() => selection.rect} onClose={() => setAnnotating(false)} placement="bottom-start" label={t('Markierung setzen', 'Add highlight')}>
          <AnnotateForm selection={selection} onSave={save} onCancel={() => setAnnotating(false)} />
        </Popover>
      )}
    </div>
  );
}

export { safeColor };
