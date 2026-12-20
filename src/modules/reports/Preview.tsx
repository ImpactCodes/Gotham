/**
 * Vorschau eines Berichts mit den 15 Abschnitten aus Anforderung 28. Alles aus der Akte erscheint als Text (React escaped),
 * Abbildungen als Bild aus einem SVG-Blob (keine Skripte, keine Nachladungen). Belegte Aussagen tragen Fußnoten ins
 * Quellenverzeichnis; unbelegte sind rot markiert und stehen zusätzlich unter „Unsicherheiten“. Vorschläge und KI-Inhalte
 * sind gestrichelt gekennzeichnet.
 */
import { memo, useEffect, useRef, useState } from 'react';
import { EyeOff, ExternalLink, FileSearch } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtDate, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry';
import { openWindow } from '@/core/store';
import { Button, cx, Icon, LoadingState } from '@/ui';
import {
  BASIS_LABEL, FLAG_LABEL, graphSvg, locator, mapSvg, TIME_BASIS_LABEL,
  type Block, type Flag, type ReportModel, type Section, type SourceEntry, type Statement,
} from './logic';
import { jumpTo, LOCKED, useReportsUi } from './state';

/** Begrenzung je Tabelle in der Vorschau; der Export enthält immer alle Zeilen */
const PREVIEW_ROWS = 300;
const SOURCE_KIND: Record<string, { de: string; en: string }> = {
  document: { de: 'Dokument', en: 'Document' }, news: { de: 'Nachrichtenquelle', en: 'News source' }, dataset: { de: 'Datenquelle', en: 'Dataset' },
  web: { de: 'Weblink', en: 'Web link' }, register: { de: 'Register', en: 'Register' },
};

/* ── Kennzeichen ──────────────────────────────────────────────────────── */
function Marks({ basis, flags }: { basis?: Statement['basis']; flags?: Flag[] }) {
  const t = useT();
  const out: React.ReactNode[] = [];
  if (basis === 'unsourced') out.push(<span key="b" className="rp-mk is-unsourced">{t.bi(BASIS_LABEL.unsourced)}</span>);
  if (basis === 'assessment' || basis === 'hypothesis') out.push(<span key="b" className={cx('rp-mk', `is-${basis}`)}>{t.bi(BASIS_LABEL[basis])}</span>);
  for (const f of flags ?? []) out.push(<span key={f} className={cx('rp-mk', `is-${f}`)}>{t.bi(FLAG_LABEL[f])}</span>);
  return out.length ? <>{out}</> : null;
}

function Refs({ refs }: { refs: number[] }) {
  const t = useT();
  if (!refs.length) return null;
  return (
    <sup className="rp-fn">
      {refs.map((n, i) => (
        <button key={n} type="button" onClick={() => jumpTo(`rp-src-${n}`)} title={t(`Quelle ${n} im Quellenverzeichnis`, `Source ${n} in the list of sources`)}>
          {n}{i < refs.length - 1 ? ',' : ''}
        </button>
      ))}
    </sup>
  );
}

const StatementItem = ({ s }: { s: Statement }) => {
  const t = useT();
  const proposed = s.flags.some((f) => f === 'ai' || f === 'proposed' || f === 'ai_accepted');
  return (
    <li className={cx('rp-st', `b-${s.basis}`, proposed && 'is-dashed')}>
      <span className="rp-st-text">{s.text}</span>
      <Refs refs={s.refs} /> <Marks basis={s.basis} flags={s.flags} />
      {s.detail && <span className="rp-detail">{s.detail}</span>}
      {s.basis === 'sourced' && s.independent != null && s.independent > 1 && <span className="rp-detail">{t(`${s.independent} unabhängige Herkünfte`, `${s.independent} independent origins`)}</span>}
    </li>
  );
};

/* ── Abbildungen ──────────────────────────────────────────────────────── */
function Figure({ model, b }: { model: ReportModel; b: Extract<Block, { type: 'figure' }> }) {
  const t = useT();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    (async () => {
      const svg = b.figure === 'graph' ? graphSvg(model.graph, model.title, model.createdAt) : await mapSvg(model.tables.places);
      if (!live) return;
      if (!svg) { setFailed(t('Keine Abbildung', 'No figure')); return; }
      made = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      setUrl(made);
    })().catch((e) => { if (live) setFailed(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [model, b.figure]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <figure className={cx('rp-fig', `is-${b.figure}`)}>
      <div className="rp-fig-img">
        {url ? <img src={url} alt={t.bi(b.title)} /> : failed ? <p className="rp-empty">{failed}</p> : <LoadingState compact />}
      </div>
      <figcaption><strong>{t.bi(b.title)}.</strong> {t.bi(b.caption)}</figcaption>
    </figure>
  );
}

/* ── Tabellen ─────────────────────────────────────────────────────────── */
function Limited<T>({ rows, render }: { rows: T[]; render: (r: T, i: number) => React.ReactNode }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, PREVIEW_ROWS);
  return (
    <>
      {shown.map(render)}
      {rows.length > shown.length && (
        <tr><td colSpan={9} className="rp-more"><Button size="sm" variant="ghost" onClick={() => setAll(true)}>{t(`Alle ${fmtNum(rows.length)} Zeilen anzeigen (der Export enthält immer alle)`, `Show all ${fmtNum(rows.length)} rows (the export always contains all)`)}</Button></td></tr>
      )}
    </>
  );
}

const when = (at: number | null, basis: string, undated: string) => (at == null ? undated : ['valid_from', 'valid_to', 'document'].includes(basis) ? fmtDate(at) : fmtDateTime(at));

function openSource(s: SourceEntry) {
  if (s.kind === 'document' && s.documentId && registry.windows.has('ai-passage')) {
    openWindow('ai-passage', {
      documentId: s.documentId, documentTitle: s.title, version: s.version, page: s.page, startChar: s.startChar, endChar: s.endChar,
      quote: s.quote ?? '', verified: true, problem: null, n: s.n, origin: 'evidence',
    }, { id: `ai-passage:src:${s.documentId}@${s.version ?? ''}:${s.page ?? ''}:${s.startChar ?? ''}:${s.n}` });
  }
}

function Table({ model, b }: { model: ReportModel; b: Extract<Block, { type: 'table' }> }) {
  const t = useT();
  const tb = model.tables;
  const undated = t('ohne Datum', 'undated');
  switch (b.table) {
    case 'chronology':
      return (
        <table className="rp-table">
          <thead><tr><th>{t('Datum', 'Date')}</th><th>{t('Art des Datums', 'Date type')}</th><th>{t('Eintrag', 'Entry')}</th><th>{t('Ort', 'Place')}</th><th>{t('Belege', 'Sources')}</th></tr></thead>
          <tbody><Limited rows={tb.chronology} render={(c) => (
            <tr key={c.id}>
              <td className="ui-mono rp-nowrap">{when(c.at, c.basis, undated)}</td>
              <td>{t.bi(TIME_BASIS_LABEL[c.basis])}</td>
              <td>{c.title} <Marks flags={c.flags} /></td>
              <td>{c.place ?? ''}</td>
              <td>{c.refs.length ? <Refs refs={c.refs} /> : <span className="rp-mk is-unsourced">{t.bi(BASIS_LABEL.unsourced)}</span>}</td>
            </tr>
          )} /></tbody>
        </table>
      );
    case 'organizations':
      return (
        <table className="rp-table">
          <thead><tr><th>{t('Name', 'Name')}</th><th>{t('Art', 'Type')}</th><th>{t('Land', 'Country')}</th><th>{t('Kennungen', 'Identifiers')}</th><th>{t('Herkunft', 'Origin')}</th><th>{t('Belege', 'Sources')}</th></tr></thead>
          <tbody><Limited rows={tb.organizations} render={(o) => (
            <tr key={o.id}>
              <td><strong>{o.name}</strong>{o.aliases.length > 0 && <span className="rp-detail">{o.aliases.join(', ')}</span>} <Marks flags={o.flags} /></td>
              <td>{o.typeLabel}</td><td>{o.country ?? ''}</td>
              <td className="ui-mono">{Object.entries(o.externalIds).map(([k, v]) => `${k}: ${v}`).join(', ')}</td>
              <td>{o.origin}</td><td>{o.refs.length ? <Refs refs={o.refs} /> : '–'}</td>
            </tr>
          )} /></tbody>
        </table>
      );
    case 'places':
      return (
        <table className="rp-table">
          <thead><tr><th>{t('Nr.', 'No.')}</th><th>{t('Name', 'Name')}</th><th>{t('Koordinaten', 'Coordinates')}</th><th>{t('Hinweis', 'Note')}</th><th>{t('Belege', 'Sources')}</th></tr></thead>
          <tbody><Limited rows={tb.places} render={(p, i) => (
            <tr key={p.id}>
              <td className="ui-mono">{i + 1}</td><td>{p.name} <Marks flags={p.flags} /></td>
              <td className="ui-mono rp-nowrap">{p.lat.toFixed(4)}, {p.lon.toFixed(4)}</td><td>{p.note ?? ''}</td><td>{p.refs.length ? <Refs refs={p.refs} /> : '–'}</td>
            </tr>
          )} /></tbody>
        </table>
      );
    case 'datasources':
      return (
        <table className="rp-table">
          <thead><tr><th>{t('Art', 'Type')}</th><th>{t('Quelle', 'Source')}</th><th>{t('Angaben', 'Details')}</th><th className="is-num">{t('Anzahl', 'Count')}</th><th>{t('Lizenz', 'Licence')}</th></tr></thead>
          <tbody><Limited rows={tb.datasources} render={(d, i) => (
            <tr key={i}><td>{t.bi(SOURCE_KIND[d.kind] ?? { de: d.kind, en: d.kind })}</td><td>{d.name}</td><td>{d.detail}</td><td className="is-num ui-mono">{fmtNum(d.count)}</td><td>{d.license ?? ''}</td></tr>
          )} /></tbody>
        </table>
      );
    case 'sources':
      return (
        <ol className="rp-sources">
          {model.sources.map((s) => (
            <li key={s.n} id={`rp-src-${s.n}`} className={cx(s.missing && 'is-missing')}>
              <span className="rp-src-n">{s.n}</span>
              <div className="rp-src-main">
                <span className="rp-src-loc">{locator({ ...s, url: null }, t.locale === 'en-GB' ? 'en' : 'de')}</span>
                {s.quote && <blockquote>{s.quote}</blockquote>}
                <span className="rp-src-actions">
                  {s.kind === 'document' && s.documentId && registry.windows.has('ai-passage') && !s.missing && (
                    <Button size="sm" variant="ghost" icon={FileSearch} onClick={() => openSource(s)}>{t('Fundstelle öffnen', 'Open location')}</Button>
                  )}
                  {s.url && <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => void openExternal(s.url!)} tooltip={s.url}>{t('Original öffnen', 'Open original')}</Button>}
                </span>
              </div>
            </li>
          ))}
        </ol>
      );
  }
}

/* ── Blöcke und Abschnitte ────────────────────────────────────────────── */
function BlockView({ model, b }: { model: ReportModel; b: Block }) {
  const t = useT();
  switch (b.type) {
    case 'text':
      return (
        <div className="rp-text">
          {(b.label || b.flags?.length || b.basis === 'assessment') && <div className="rp-label">{b.label ? t.bi(b.label) : null} <Marks basis={b.basis === 'assessment' ? 'assessment' : undefined} flags={b.flags} /></div>}
          <p>{b.text}</p>
        </div>
      );
    case 'facts':
      return <table className="rp-facts"><tbody>{b.rows.map((r, i) => <tr key={i}><th>{t.bi(r.label)}</th><td>{r.value}</td></tr>)}</tbody></table>;
    case 'statements':
      return (
        <>
          {b.title && <h4 className="rp-h4">{t.bi(b.title)}</h4>}
          <ul className="rp-statements">{b.items.map((s) => <StatementItem key={s.id} s={s} />)}</ul>
        </>
      );
    case 'table':
      return <>{b.title && <h4 className="rp-h4">{t.bi(b.title)}</h4>}<div className="rp-table-wrap"><Table model={model} b={b} /></div></>;
    case 'figure':
      return <Figure model={model} b={b} />;
    case 'note':
      return <p className="rp-note">{t.bi(b.text)}</p>;
  }
}

const SectionView = memo(function SectionView({ model, s, hidden }: { model: ReportModel; s: Section; hidden: boolean }) {
  const t = useT();
  if (hidden) {
    return (
      <section className="rp-sec is-hidden" id={`rp-sec-${s.id}`} aria-label={t.bi(s.title)}>
        <h3><span className="rp-sec-n">{s.n}</span>{t.bi(s.title)}<span className="rp-hidden-note"><Icon icon={EyeOff} size="sm" />{t('ausgeblendet, fehlt in PDF, HTML und Markdown', 'hidden, omitted from PDF, HTML and Markdown')}</span></h3>
      </section>
    );
  }
  return (
    <section className={cx('rp-sec', `is-${s.id}`)} id={`rp-sec-${s.id}`}>
      <h3><span className="rp-sec-n">{s.n}</span>{t.bi(s.title)}{LOCKED.has(s.id) && s.id !== 'title' && <span className="rp-locked">{t('immer enthalten', 'always included')}</span>}</h3>
      {s.empty && <p className="rp-empty">{t.bi(s.empty)}</p>}
      {s.blocks.map((b, i) => <BlockView key={i} model={model} b={b} />)}
    </section>
  );
});

export function Preview({ model }: { model: ReportModel }) {
  const t = useT();
  const hidden = useReportsUi((s) => s.hidden);
  const jump = useReportsUi((s) => s.jump);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!jump) return;
    const el = root.current?.querySelector<HTMLElement>(`#${CSS.escape(jump.id)}`);
    if (!el) return;
    el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    el.classList.add('is-flash');
    const tm = setTimeout(() => el.classList.remove('is-flash'), 1400);
    return () => clearTimeout(tm);
  }, [jump]);
  const cover = model.sections.find((s) => s.id === 'title');
  return (
    <div className="rp-paper" ref={root}>
      <header className="rp-cover" id="rp-sec-title">
        <span className="rp-kicker">{t('Recherchebericht', 'Research report')}</span>
        <h2>{model.title}</h2>
        <span className="rp-caseno">{model.caseNo}</span>
        {cover?.blocks.map((b, i) => <BlockView key={i} model={model} b={b} />)}
        <p className="rp-legend">
          <span className="rp-mk is-unsourced">{t.bi(BASIS_LABEL.unsourced)}</span>
          <span className="rp-mk is-assessment">{t.bi(BASIS_LABEL.assessment)}</span>
          <span className="rp-mk is-ai">{t.bi(FLAG_LABEL.ai)}</span>
          <span className="rp-mk is-ai_accepted">{t.bi(FLAG_LABEL.ai_accepted)}</span>
          <span className="rp-mk is-proposed">{t.bi(FLAG_LABEL.proposed)}</span>
          <span className="rp-mk is-single_source">{t.bi(FLAG_LABEL.single_source)}</span>
          <span className="rp-legend-text">{t('Hochgestellte Zahlen führen ins Quellenverzeichnis (Abschnitt 15). Aussagen ohne Beleg sind als „unbelegt“ markiert und unter „Unsicherheiten“ gesammelt.', 'Superscript numbers lead to the list of sources (section 15). Statements without evidence are marked “unsourced” and collected under “Uncertainties”.')}</span>
        </p>
      </header>
      {model.sections.filter((s) => s.id !== 'title').map((s) => <SectionView key={s.id} model={model} s={s} hidden={hidden.includes(s.id)} />)}
    </div>
  );
}
