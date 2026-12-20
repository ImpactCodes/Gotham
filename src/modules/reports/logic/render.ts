/**
 * Ausgabe des Berichtsmodells in sieben Formaten (Anforderung 28): PDF, HTML, Markdown, JSON, CSV, GeoJSON, GraphML.
 *
 * - HTML ist eigenständig und druckfähig: A4 über `@page`, Seitenzahlen in den Seitenrändern, keine Skripte, keine externen
 *   Bezüge (Schriften aus dem System, Abbildungen als Inline-SVG), Content-Security-Policy ohne Skripte. Jeder Text aus der
 *   Akte ist escaped; das Dokument ist zugleich wohlgeformtes XML.
 * - PDF druckt dieses HTML über `savePdf` (Desktop: `print_pdf`, ohne Netz, Skripte und IPC). Im Browser gibt es dort keinen
 *   PDF-Weg; `savePdf` meldet das selbst.
 * - Markdown mit Fußnoten `[^n]`, JSON vollständig und über `parseReportModel` wieder einlesbar, CSV als drei Tabellen
 *   (Chronologie, Quellen, Organisationen), GeoJSON mit den Orten, GraphML über `toGraphML` der Graph-Logik.
 */
import { safeFileName, saveText, savePdf, toCsv } from '@/core/export';
import { fmtDate, fmtDateTime } from '@/core/format';
import { getSetting } from '@/core/settings';
import type { Bi } from '@/core/types';
import { buildGraph, toGraphML } from '@/modules/graph/logic';
import { graphSvg, KIND_NAME, mapSvg } from './figures';
import {
  BASIS_LABEL, FLAG_LABEL, FORMAT_INFO, REPORT_FORMAT, REPORT_VERSION, SECTION_ORDER, TIME_BASIS_LABEL,
  type Block, type Flag, type ReportFormat, type ReportModel, type Section, type SourceEntry, type Statement,
} from './types';

export interface RenderedFile {
  name: string;
  mime: string;
  text: string;
  /** true: `text` ist HTML, das über `savePdf` als PDF gedruckt wird */
  printToPdf?: boolean;
}
export interface Rendered { format: ReportFormat; files: RenderedFile[] }
export interface RenderOptions { lang?: 'de' | 'en' }

export const REPORT_FORMATS: ReportFormat[] = ['pdf', 'html', 'markdown', 'json', 'csv', 'geojson', 'graphml'];

/** Dateiname ohne Endung: Aktenzeichen und Titel */
export const baseName = (m: ReportModel) => safeFileName(`${m.caseNo} ${m.title}`).slice(0, 120);

export async function render(model: ReportModel, format: ReportFormat, opts: RenderOptions = {}): Promise<Rendered> {
  const lang = opts.lang ?? (getSetting('general.language') === 'en' ? 'en' : 'de');
  const base = baseName(model);
  const file = (text: string, ext = FORMAT_INFO[format].ext, mime = FORMAT_INFO[format].mime, suffix = ''): RenderedFile =>
    ({ name: `${base}${suffix}.${ext}`, mime, text });
  switch (format) {
    case 'html': return { format, files: [file(await toHtml(model, lang))] };
    case 'pdf': return { format, files: [{ name: `${base}.pdf`, mime: 'application/pdf', text: await toHtml(model, lang), printToPdf: true }] };
    case 'markdown': return { format, files: [file(toMarkdown(model, lang))] };
    case 'json': return { format, files: [file(toJson(model))] };
    case 'csv': return { format, files: toCsvFiles(model, lang).map((t) => file(t.text, 'csv', 'text/csv', `-${t.suffix}`)) };
    case 'geojson': return { format, files: [file(toGeoJson(model))] };
    case 'graphml': return { format, files: [file(toGraphMLText(model))] };
    default: throw new Error(`Unbekanntes Berichtsformat: ${String(format)}`);
  }
}

/** Rendert und speichert im Exportordner. Liefert die Pfade; null-Einträge sind gemeldete Fehler. */
export async function exportReport(model: ReportModel, format: ReportFormat, opts: RenderOptions = {}): Promise<(string | null)[]> {
  const out = await render(model, format, opts);
  const paths: (string | null)[] = [];
  for (const f of out.files) paths.push(f.printToPdf ? await savePdf(f.text, f.name) : await saveText(f.name, f.text));
  return paths;
}

/* ── gemeinsame Hilfen ─────────────────────────────────────────────────── */
type Lang = 'de' | 'en';
const pick = (b: Bi, lang: Lang) => (lang === 'en' ? b.en : b.de);
const dateTime = (t: number | null) => (t == null ? '–' : fmtDateTime(t));
const date = (t: number | null) => (t == null ? '–' : fmtDate(t));
/** Gültigkeiten und Dokumentdaten sind Tage, keine Uhrzeiten */
const when = (c: { at: number | null; basis: string }, lang: Lang) =>
  c.at == null ? (lang === 'de' ? 'ohne Datum' : 'undated') : ['valid_from', 'valid_to', 'document'].includes(c.basis) ? date(c.at) : dateTime(c.at);

/** Fundstelle als Klartext, ohne Markup */
export function locator(s: SourceEntry, lang: Lang = 'de'): string {
  const de = lang === 'de';
  const parts: string[] = [];
  const kind = {
    document: de ? 'Dokument' : 'Document', article: de ? 'Meldung' : 'Article', event: de ? 'Ereignis' : 'Event',
    record: de ? 'Registereintrag' : 'Register entry', url: de ? 'Webseite' : 'Web page', none: de ? 'Beleg' : 'Evidence',
  }[s.kind];
  parts.push(`${kind} „${s.title}“`);
  if (s.publisher) parts.push(s.publisher);
  if (s.fileName) parts.push(`${de ? 'Datei' : 'File'} ${s.fileName}`);
  if (s.version != null && s.kind === 'document') parts.push(`${de ? 'Version' : 'version'} ${s.version}`);
  if (s.page != null) parts.push(`${de ? 'Seite' : 'page'} ${s.page}`);
  if (s.startChar != null && s.endChar != null) parts.push(`${de ? 'Zeichen' : 'chars'} ${s.startChar}–${s.endChar}`);
  if (s.publishedAt != null) parts.push(`${de ? 'veröffentlicht' : 'published'} ${dateTime(s.publishedAt)}`);
  if (s.url) parts.push(s.url);
  if (s.fetchedAt != null) parts.push(`${de ? 'abgerufen' : 'retrieved'} ${dateTime(s.fetchedAt)}`);
  else if (s.importedAt != null) parts.push(`${de ? 'importiert' : 'imported'} ${dateTime(s.importedAt)}`);
  else if (s.kind === 'url') parts.push(de ? `Abrufzeit nicht erfasst${s.recordedAt != null ? `, Beleg erfasst ${dateTime(s.recordedAt)}` : ''}` : `retrieval time not recorded${s.recordedAt != null ? `, evidence recorded ${dateTime(s.recordedAt)}` : ''}`);
  if (s.license) parts.push(`${de ? 'Lizenz' : 'Licence'}: ${s.license}`);
  if (s.missing) parts.push(de ? 'FUNDSTELLE GELÖSCHT' : 'SOURCE DELETED');
  return parts.join(', ');
}

const flagText = (flags: Flag[], lang: Lang) => flags.map((f) => pick(FLAG_LABEL[f], lang));

/* ── HTML ─────────────────────────────────────────────────────────────── */
/** In XML 1.0 unzulässige Zeichen entfernen, dann die fünf Sonderzeichen ersetzen */
export function escapeHtml(text: unknown): string {
  return String(text ?? '')
    .replace(/[^\t\n\r\u{20}-\u{d7ff}\u{e000}-\u{fffd}\u{10000}-\u{10ffff}]/gu, '')
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
/** Für CSS-Zeichenketten in `@page`: nur unbedenkliche Zeichen */
const cssString = (s: string) => `"${s.replace(/[^\p{L}\p{N} .,:·/()–-]/gu, '')}"`;
const paragraphs = (text: string) => text.split(/\n\s*\n/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`).join('');
const safeHref = (url: string | null) => (url && /^https?:\/\//i.test(url) ? url : null);

function fnHtml(refs: number[]): string {
  if (!refs.length) return '';
  return `<sup class="fn">${refs.map((n) => `<a href="#q${n}">${n}</a>`).join(',')}</sup>`;
}
function marks(st: { basis?: Statement['basis']; flags?: Flag[] }, lang: Lang): string {
  const out: string[] = [];
  if (st.basis === 'unsourced') out.push(`<span class="mk mk-unsourced">${escapeHtml(pick(BASIS_LABEL.unsourced, lang))}</span>`);
  if (st.basis === 'assessment') out.push(`<span class="mk mk-assessment">${escapeHtml(pick(BASIS_LABEL.assessment, lang))}</span>`);
  if (st.basis === 'hypothesis') out.push(`<span class="mk mk-hypothesis">${escapeHtml(pick(BASIS_LABEL.hypothesis, lang))}</span>`);
  for (const f of st.flags ?? []) out.push(`<span class="mk mk-${f}">${escapeHtml(pick(FLAG_LABEL[f], lang))}</span>`);
  return out.join(' ');
}

function statementHtml(st: Statement, lang: Lang): string {
  const cls = ['st', `b-${st.basis}`, ...st.flags.map((f) => `f-${f}`)].join(' ');
  const detail = st.detail ? `<span class="detail">${escapeHtml(st.detail)}</span>` : '';
  const indep = st.basis === 'sourced' && st.independent != null && st.independent > 1
    ? `<span class="detail">${escapeHtml(lang === 'de' ? `${st.independent} unabhängige Herkünfte` : `${st.independent} independent origins`)}</span>` : '';
  return `<li class="${cls}"><span class="txt">${escapeHtml(st.text)}</span>${fnHtml(st.refs)} ${marks(st, lang)}${detail}${indep}</li>`;
}

function tableHtml(model: ReportModel, id: Extract<Block, { type: 'table' }>['table'], lang: Lang): string {
  const de = lang === 'de';
  const t = model.tables;
  const head = (cols: string[]) => `<thead><tr>${cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead>`;
  const row = (cells: string[]) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
  switch (id) {
    case 'chronology':
      return `<table class="grid chrono">${head(de ? ['Datum', 'Art des Datums', 'Eintrag', 'Ort', 'Belege'] : ['Date', 'Date type', 'Entry', 'Place', 'Sources'])}<tbody>${t.chronology.map((c) => row([
        escapeHtml(when(c, lang)), escapeHtml(pick(TIME_BASIS_LABEL[c.basis], lang)),
        `${escapeHtml(c.title)} ${marks({ flags: c.flags }, lang)}`, escapeHtml(c.place ?? ''), fnHtml(c.refs) || `<span class="mk mk-unsourced">${escapeHtml(pick(BASIS_LABEL.unsourced, lang))}</span>`,
      ])).join('')}</tbody></table>`;
    case 'organizations':
      return `<table class="grid">${head(de ? ['Name', 'Art', 'Land', 'Kennungen', 'Herkunft', 'Belege'] : ['Name', 'Type', 'Country', 'Identifiers', 'Origin', 'Sources'])}<tbody>${t.organizations.map((o) => row([
        `<strong>${escapeHtml(o.name)}</strong>${o.aliases.length ? `<br/><span class="detail">${escapeHtml(o.aliases.join(', '))}</span>` : ''} ${marks({ flags: o.flags }, lang)}`,
        escapeHtml(o.typeLabel), escapeHtml(o.country ?? ''), escapeHtml(Object.entries(o.externalIds).map(([k, v]) => `${k}: ${v}`).join(', ')),
        escapeHtml(o.origin), fnHtml(o.refs) || '–',
      ])).join('')}</tbody></table>`;
    case 'places':
      return `<table class="grid">${head(de ? ['Nr.', 'Name', 'Art', 'Koordinaten', 'Hinweis', 'Belege'] : ['No.', 'Name', 'Type', 'Coordinates', 'Note', 'Sources'])}<tbody>${t.places.map((p, i) => row([
        String(i + 1), `${escapeHtml(p.name)} ${marks({ flags: p.flags }, lang)}`, escapeHtml(KIND_NAME[p.kind]), escapeHtml(`${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`),
        escapeHtml(p.note ?? ''), fnHtml(p.refs) || '–',
      ])).join('')}</tbody></table>`;
    case 'datasources':
      return `<table class="grid">${head(de ? ['Art', 'Quelle', 'Angaben', 'Anzahl', 'Lizenz'] : ['Type', 'Source', 'Details', 'Count', 'Licence'])}<tbody>${t.datasources.map((d) => row([
        escapeHtml(DATASOURCE_KIND[d.kind][lang]), escapeHtml(d.name), escapeHtml(d.detail), String(d.count), escapeHtml(d.license ?? ''),
      ])).join('')}</tbody></table>`;
    case 'sources':
      return `<ol class="sources">${model.sources.map((s) => {
        const href = safeHref(s.url);
        const text = escapeHtml(locator({ ...s, url: null }, lang));
        const link = href ? ` <a class="url" href="${escapeHtml(href)}">${escapeHtml(href)}</a>` : '';
        const quote = s.quote ? `<blockquote>${escapeHtml(s.quote)}</blockquote>` : '';
        return `<li id="q${s.n}" value="${s.n}"${s.missing ? ' class="missing"' : ''}>${text}${link}${quote}</li>`;
      }).join('')}</ol>`;
  }
}

const DATASOURCE_KIND: Record<ReportModel['tables']['datasources'][number]['kind'], Bi> = {
  document: { de: 'Dokument', en: 'Document' }, news: { de: 'Nachrichtenquelle', en: 'News source' }, dataset: { de: 'Datenquelle', en: 'Dataset' },
  web: { de: 'Weblink', en: 'Web link' }, register: { de: 'Register', en: 'Register' },
};

async function blockHtml(model: ReportModel, b: Block, lang: Lang): Promise<string> {
  switch (b.type) {
    case 'text': return `<div class="text">${b.label ? `<div class="label">${escapeHtml(pick(b.label, lang))} ${marks({ flags: b.flags }, lang)}</div>` : marks({ flags: b.flags }, lang)}${paragraphs(b.text)}</div>`;
    case 'facts': return `<table class="facts"><tbody>${b.rows.map((r) => `<tr><th>${escapeHtml(pick(r.label, lang))}</th><td>${escapeHtml(r.value)}</td></tr>`).join('')}</tbody></table>`;
    case 'statements': return `${b.title ? `<h3>${escapeHtml(pick(b.title, lang))}</h3>` : ''}<ul class="statements">${b.items.map((s) => statementHtml(s, lang)).join('')}</ul>`;
    case 'table': return `${b.title ? `<h3>${escapeHtml(pick(b.title, lang))}</h3>` : ''}${tableHtml(model, b.table, lang)}`;
    case 'note': return `<p class="note">${escapeHtml(pick(b.text, lang))}</p>`;
    case 'figure': {
      const svg = b.figure === 'graph' ? graphSvg(model.graph, model.title, model.createdAt) : await mapSvg(model.tables.places);
      return `<figure class="fig fig-${b.figure}"><div class="svg">${svg}</div><figcaption><strong>${escapeHtml(pick(b.title, lang))}.</strong> ${escapeHtml(pick(b.caption, lang))}</figcaption></figure>`;
    }
  }
}

async function sectionHtml(model: ReportModel, s: Section, lang: Lang): Promise<string> {
  if (s.id === 'title') return '';
  const body = (await Promise.all(s.blocks.map((b) => blockHtml(model, b, lang)))).join('');
  const empty = s.empty ? `<p class="empty">${escapeHtml(pick(s.empty, lang))}</p>` : '';
  return `<section class="sec sec-${s.id}" id="s${s.n}"><h2><span class="no">${s.n}</span>${escapeHtml(pick(s.title, lang))}</h2>${empty}${body}</section>`;
}

const CSS = (model: ReportModel) => `
@page { size: A4; margin: 20mm 17mm 20mm 17mm;
  @top-left { content: "Palantir GOTHAM · Recherchebericht"; font: 7.5pt 'Segoe UI', Arial, sans-serif; color: #6b757e; }
  @top-right { content: ${cssString(model.caseNo)}; font: 7.5pt 'Segoe UI', Arial, sans-serif; color: #6b757e; }
  @bottom-left { content: ${cssString(`Erstellt ${date(model.createdAt)}`)}; font: 7.5pt 'Segoe UI', Arial, sans-serif; color: #6b757e; }
  @bottom-right { content: "Seite " counter(page) " von " counter(pages); font: 7.5pt 'Segoe UI', Arial, sans-serif; color: #6b757e; } }
@page :first { @top-left { content: none; } @top-right { content: none; } }
html { background: #fff; }
body { margin: 0 auto; max-width: 180mm; padding: 0; color: #14181c; font: 9.5pt/1.45 'Segoe UI', 'Inter', Arial, sans-serif; }
@media screen { body { padding: 12mm 10mm; } }
h1 { font-size: 22pt; line-height: 1.15; margin: 0 0 4mm; font-weight: 600; }
h2 { font-size: 13pt; margin: 9mm 0 3mm; padding-bottom: 1.5mm; border-bottom: 1.2pt solid #1d9a5f; break-after: avoid; page-break-after: avoid; }
h2 .no { display: inline-block; min-width: 8mm; color: #1d9a5f; }
h3 { font-size: 10.5pt; margin: 5mm 0 2mm; break-after: avoid; page-break-after: avoid; }
p { margin: 0 0 2mm; }
.cover { min-height: 230mm; display: flex; flex-direction: column; break-after: page; page-break-after: always; }
.cover .kicker { font-size: 9pt; letter-spacing: 0.12em; text-transform: uppercase; color: #1d9a5f; font-weight: 600; margin: 30mm 0 6mm; }
.cover .case { font: 11pt 'Cascadia Mono', Consolas, monospace; color: #3d4852; margin-bottom: 12mm; }
.cover .legend { margin-top: auto; font-size: 8pt; color: #3d4852; border-top: 0.6pt solid #c8d0d6; padding-top: 3mm; }
.cover .legend .mk { margin-right: 1.5mm; }
.toc { break-after: page; page-break-after: always; }
.toc ol { padding-left: 6mm; columns: 1; }
.toc li { margin: 1mm 0; }
.toc a { color: #14181c; text-decoration: none; }
table { border-collapse: collapse; width: 100%; margin: 2mm 0 4mm; font-size: 8.5pt; }
thead { display: table-header-group; }
tr { break-inside: avoid; page-break-inside: avoid; }
th, td { text-align: left; vertical-align: top; padding: 1.4mm 2mm; border-bottom: 0.5pt solid #d5dbe0; }
.grid th { background: #f1f4f6; font-weight: 600; }
.facts th { width: 42mm; color: #3d4852; font-weight: 600; }
.chrono td:first-child { white-space: nowrap; }
ul.statements { list-style: none; padding: 0; margin: 0 0 3mm; }
ul.statements li { padding: 1.6mm 0 1.6mm 3mm; border-left: 1.4pt solid #1d9a5f; margin-bottom: 1.6mm; break-inside: avoid; page-break-inside: avoid; }
ul.statements li.b-unsourced { border-left-color: #c0392b; }
ul.statements li.b-assessment, ul.statements li.b-user { border-left-color: #1f6fd1; }
ul.statements li.b-hypothesis, ul.statements li.b-question { border-left-color: #c77d10; }
ul.statements li.f-ai, ul.statements li.f-proposed, ul.statements li.f-ai_accepted { border-left-style: dashed; border-left-color: #7c3aed; }
.detail { display: block; color: #59636c; font-size: 8pt; margin-top: 0.6mm; }
.mk { display: inline-block; font-size: 7pt; line-height: 1.3; padding: 0 1.2mm; border: 0.5pt solid #8a949c; border-radius: 2px; color: #3d4852; vertical-align: 1px; white-space: nowrap; }
.mk-unsourced { border-color: #c0392b; color: #a3271a; font-weight: 600; }
.mk-ai, .mk-ai_accepted, .mk-proposed { border: 0.6pt dashed #7c3aed; color: #5b21b6; }
.mk-disputed, .mk-missing_source, .mk-confirmed_unsourced { border-color: #c77d10; color: #8a5300; }
sup.fn { font-size: 6.5pt; margin-left: 0.4mm; }
sup.fn a { color: #1f6fd1; text-decoration: none; }
.note { color: #59636c; font-size: 8.5pt; font-style: italic; }
.empty { color: #59636c; font-style: italic; padding: 2mm 3mm; background: #f6f8f9; border-radius: 2px; }
.text .label { font-weight: 600; margin-bottom: 1mm; }
figure { margin: 3mm 0 5mm; break-inside: avoid; page-break-inside: avoid; }
figure .svg svg { width: 100%; height: auto; max-height: 200mm; border: 0.5pt solid #d5dbe0; }
figcaption { font-size: 8pt; color: #3d4852; margin-top: 1.5mm; }
.sec-bibliography { break-before: page; page-break-before: always; }
ol.sources { padding-left: 8mm; font-size: 8.5pt; }
ol.sources li { margin-bottom: 2mm; break-inside: avoid; page-break-inside: avoid; }
ol.sources li.missing { color: #8a5300; }
ol.sources a.url { color: #1f6fd1; word-break: break-all; }
blockquote { margin: 1mm 0 0; padding-left: 3mm; border-left: 1pt solid #c8d0d6; color: #3d4852; font-style: italic; }
`;

export async function toHtml(model: ReportModel, lang: Lang = 'de'): Promise<string> {
  const de = lang === 'de';
  const cover = model.sections.find((s) => s.id === 'title')!;
  const facts = cover.blocks.find((b) => b.type === 'facts');
  const legend = (['unsourced', 'assessment'] as const).map((b) => `<span class="mk mk-${b}">${escapeHtml(pick(BASIS_LABEL[b], lang))}</span>`)
    .concat((['ai', 'ai_accepted', 'proposed', 'single_source'] as Flag[]).map((f) => `<span class="mk mk-${f}">${escapeHtml(pick(FLAG_LABEL[f], lang))}</span>`)).join(' ');
  const body = (await Promise.all(model.sections.map((s) => sectionHtml(model, s, lang)))).join('\n');
  const toc = model.sections.filter((s) => s.id !== 'title').map((s) => `<li value="${s.n}"><a href="#s${s.n}">${escapeHtml(pick(s.title, lang))}</a>${s.empty ? ` <span class="note">(${de ? 'ohne Inhalt' : 'empty'})</span>` : ''}</li>`).join('');
  return [
    '<!DOCTYPE html>',
    `<html xmlns="http://www.w3.org/1999/xhtml" lang="${lang}">`,
    '<head>',
    '<meta charset="utf-8"/>',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"/>`,
    '<meta name="viewport" content="width=device-width, initial-scale=1"/>',
    '<meta name="generator" content="Palantir GOTHAM"/>',
    `<title>${escapeHtml(`${model.caseNo} – ${model.title}`)}</title>`,
    `<style>${CSS(model)}</style>`,
    '</head>',
    '<body>',
    `<section class="cover" id="s1"><div class="kicker">${de ? 'Recherchebericht' : 'Research report'}</div><h1>${escapeHtml(model.title)}</h1><div class="case">${escapeHtml(model.caseNo)}</div>`,
    facts ? await blockHtml(model, facts, lang) : '',
    `<div class="legend"><p><strong>${de ? 'Kennzeichnung' : 'Markers'}:</strong> ${legend}</p><p>${escapeHtml(de
      ? 'Hochgestellte Zahlen verweisen auf das Quellenverzeichnis (Abschnitt 15) mit Dokument und Seite bzw. Adresse und Abrufzeit. Aussagen ohne Beleg sind als „unbelegt“ markiert und unter „Unsicherheiten“ gesammelt. Vorgeschlagene Beziehungen und KI-Inhalte sind gestrichelt gekennzeichnet.'
      : 'Superscript numbers refer to the list of sources (section 15) with document and page or address and retrieval time. Statements without evidence are marked “unsourced” and collected under “Uncertainties”. Proposed relationships and AI content are marked with a dashed line.')}</p>`
      + `<p>${escapeHtml(de ? `Erstellt mit Palantir GOTHAM am ${dateTime(model.createdAt)} aus dem Stand der Akte vom ${dateTime(model.caseUpdatedAt)}.` : `Created with Palantir GOTHAM on ${dateTime(model.createdAt)} from the case as of ${dateTime(model.caseUpdatedAt)}.`)}</p></div></section>`,
    `<nav class="toc"><h2>${de ? 'Inhalt' : 'Contents'}</h2><ol>${toc}</ol></nav>`,
    body,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/* ── Markdown ─────────────────────────────────────────────────────────── */
/** Markdown-Sonderzeichen und Markup entschärfen; Zeilenumbrüche bleiben */
export const escapeMd = (s: string) => s
  .replace(/[\\`*_{}[\]()#+!|~>]/g, '\\$&')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/^(\s*)(\d+)\./gm, '$1$2\\.')
  .replace(/^(\s*)-/gm, '$1\\-');
const mdFn = (refs: number[]) => refs.map((n) => `[^${n}]`).join('');
const mdMarks = (st: { basis?: Statement['basis']; flags?: Flag[] }, lang: Lang) => {
  const out: string[] = [];
  if (st.basis === 'unsourced') out.push(`**[${pick(BASIS_LABEL.unsourced, lang)}]**`);
  if (st.basis === 'assessment' || st.basis === 'hypothesis') out.push(`*[${pick(BASIS_LABEL[st.basis], lang)}]*`);
  for (const f of st.flags ?? []) out.push(`*[${pick(FLAG_LABEL[f], lang)}]*`);
  return out.join(' ');
};
const mdCell = (s: string) => escapeMd(s).replace(/\n/g, ' ');

export function toMarkdown(model: ReportModel, lang: Lang = 'de'): string {
  const de = lang === 'de';
  const lines: string[] = [];
  lines.push(`# ${escapeMd(model.title)}`, '', `**${de ? 'Recherchebericht' : 'Research report'}** · ${escapeMd(model.caseNo)} · ${de ? 'erstellt' : 'created'} ${dateTime(model.createdAt)}`, '');
  lines.push(`> ${de
    ? 'Hochgestellte Fußnoten verweisen auf das Quellenverzeichnis. „unbelegt“ = ohne Beleg (siehe Unsicherheiten); KI-Inhalte und vorgeschlagene Beziehungen sind gekennzeichnet.'
    : 'Footnotes refer to the list of sources. “unsourced” = without evidence (see uncertainties); AI content and proposed relationships are marked.'}`, '');
  lines.push(`## ${de ? 'Inhalt' : 'Contents'}`, '', ...model.sections.map((s) => `${s.n}. ${escapeMd(pick(s.title, lang))}${s.empty ? ` *(${de ? 'ohne Inhalt' : 'empty'})*` : ''}`), '');
  for (const s of model.sections) {
    lines.push(`## ${s.n} ${escapeMd(pick(s.title, lang))}`, '');
    if (s.empty) lines.push(`*${escapeMd(pick(s.empty, lang))}*`, '');
    for (const b of s.blocks) lines.push(...mdBlock(model, b, lang), '');
  }
  // Fußnotendefinitionen am Ende (Abschnitt 15 enthält die Liste)
  for (const src of model.sources) {
    lines.push(`[^${src.n}]: ${escapeMd(locator(src, lang))}${src.quote ? ` – „${escapeMd(src.quote)}“` : ''}`);
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
}

function mdBlock(model: ReportModel, b: Block, lang: Lang): string[] {
  const de = lang === 'de';
  const t = model.tables;
  const table = (head: string[], rows: string[][]) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)];
  switch (b.type) {
    case 'text': return [...(b.label ? [`**${escapeMd(pick(b.label, lang))}** ${mdMarks({ flags: b.flags }, lang)}`.trim(), ''] : []), escapeMd(b.text)];
    case 'facts': return table([de ? 'Feld' : 'Field', de ? 'Wert' : 'Value'], b.rows.map((r) => [mdCell(pick(r.label, lang)), mdCell(r.value)]));
    case 'note': return [`*${escapeMd(pick(b.text, lang))}*`];
    case 'figure': return [`*${escapeMd(pick(b.title, lang))}: ${escapeMd(pick(b.caption, lang))} ${de ? '(Abbildung nur in HTML und PDF; Daten in GeoJSON bzw. GraphML)' : '(figure in HTML and PDF only; data in GeoJSON or GraphML)'}*`];
    case 'statements': return [
      ...(b.title ? [`### ${escapeMd(pick(b.title, lang))}`, ''] : []),
      ...b.items.map((st) => `- ${escapeMd(st.text)}${mdFn(st.refs)} ${mdMarks(st, lang)}${st.detail ? ` – ${escapeMd(st.detail)}` : ''}`.trimEnd()),
    ];
    case 'table':
      switch (b.table) {
        case 'chronology': return table(de ? ['Datum', 'Art des Datums', 'Eintrag', 'Ort', 'Belege'] : ['Date', 'Date type', 'Entry', 'Place', 'Sources'],
          t.chronology.map((c) => [when(c, lang), pick(TIME_BASIS_LABEL[c.basis], lang), `${mdCell(c.title)} ${mdMarks({ flags: c.flags }, lang)}`.trim(), mdCell(c.place ?? ''), mdFn(c.refs) || `**[${pick(BASIS_LABEL.unsourced, lang)}]**`]));
        case 'organizations': return table(de ? ['Name', 'Art', 'Land', 'Kennungen', 'Belege'] : ['Name', 'Type', 'Country', 'Identifiers', 'Sources'],
          t.organizations.map((o) => [`${mdCell(o.name)} ${mdMarks({ flags: o.flags }, lang)}`.trim(), mdCell(o.typeLabel), mdCell(o.country ?? ''), mdCell(Object.entries(o.externalIds).map(([k, v]) => `${k}: ${v}`).join(', ')), mdFn(o.refs) || '–']));
        case 'places': return table(de ? ['Nr.', 'Name', 'Art', 'Koordinaten', 'Belege'] : ['No.', 'Name', 'Type', 'Coordinates', 'Sources'],
          t.places.map((p, i) => [String(i + 1), mdCell(p.name), KIND_NAME[p.kind], `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`, mdFn(p.refs) || '–']));
        case 'datasources': return table(de ? ['Art', 'Quelle', 'Angaben', 'Anzahl', 'Lizenz'] : ['Type', 'Source', 'Details', 'Count', 'Licence'],
          t.datasources.map((d) => [DATASOURCE_KIND[d.kind][lang], mdCell(d.name), mdCell(d.detail), String(d.count), mdCell(d.license ?? '')]));
        case 'sources': return model.sources.map((s) => `${s.n}. ${escapeMd(locator(s, lang))}${s.quote ? ` – „${escapeMd(s.quote)}“` : ''}`);
      }
  }
}

/* ── JSON ─────────────────────────────────────────────────────────────── */
export const toJson = (model: ReportModel) => `${JSON.stringify(model, null, 2)}\n`;

export class ReportFormatError extends Error {
  constructor(message: string) { super(message); this.name = 'ReportFormatError'; }
}

/** Liest einen als JSON exportierten Bericht wieder ein und prüft den Aufbau. */
export function parseReportModel(input: string | unknown): ReportModel {
  let data: any;
  try { data = typeof input === 'string' ? JSON.parse(input) : input; } catch (e) {
    throw new ReportFormatError(`Kein gültiges JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!data || typeof data !== 'object') throw new ReportFormatError('Kein Berichtsobjekt');
  if (data.format !== REPORT_FORMAT) throw new ReportFormatError(`Unbekanntes Format „${String(data.format)}“`);
  if (data.version !== REPORT_VERSION) throw new ReportFormatError(`Nicht unterstützte Version ${String(data.version)}`);
  if (!Array.isArray(data.sections) || data.sections.length !== SECTION_ORDER.length || data.sections.some((s: any, i: number) => s?.id !== SECTION_ORDER[i])) {
    throw new ReportFormatError('Abschnitte fehlen oder stehen in falscher Reihenfolge');
  }
  if (!Array.isArray(data.sources) || data.sources.some((s: any, i: number) => s?.n !== i + 1)) throw new ReportFormatError('Quellenverzeichnis ungültig');
  const t = data.tables;
  if (!t || !['chronology', 'organizations', 'places', 'datasources'].every((k) => Array.isArray(t[k]))) throw new ReportFormatError('Tabellen fehlen');
  if (!data.graph || !Array.isArray(data.graph.nodes) || !Array.isArray(data.graph.edges)) throw new ReportFormatError('Graph fehlt');
  const max = data.sources.length;
  const badRef = (refs: unknown) => !Array.isArray(refs) || refs.some((n) => !Number.isInteger(n) || n < 1 || n > max);
  for (const s of data.sections) {
    for (const b of s.blocks ?? []) if (b?.type === 'statements' && b.items.some((st: any) => typeof st?.text !== 'string' || badRef(st.refs))) {
      throw new ReportFormatError(`Abschnitt ${s.n}: Aussage mit ungültigem Quellenverweis`);
    }
  }
  return data as ReportModel;
}

/* ── CSV ──────────────────────────────────────────────────────────────── */
function toCsvFiles(model: ReportModel, lang: Lang): { suffix: string; text: string }[] {
  const de = lang === 'de';
  const refs = (r: number[]) => r.join(', ');
  const iso = (t: number | null) => (t == null ? '' : new Date(t).toISOString());
  return [
    { suffix: de ? 'chronologie' : 'chronology', text: toCsv(model.tables.chronology.map((c) => ({
      datum: iso(c.at), art_des_datums: pick(TIME_BASIS_LABEL[c.basis], lang), art: c.kind, eintrag: c.title, ort: c.place ?? '',
      belege: refs(c.refs), kennzeichen: flagText(c.flags, lang).join('; '),
    })), { columns: ['datum', 'art_des_datums', 'art', 'eintrag', 'ort', 'belege', 'kennzeichen'] }) },
    { suffix: de ? 'quellen' : 'sources', text: toCsv(model.sources.map((s) => ({
      nr: s.n, art: s.kind, titel: s.title, herausgeber: s.publisher ?? '', datei: s.fileName ?? '', version: s.version ?? '', seite: s.page ?? '',
      zeichen_von: s.startChar ?? '', zeichen_bis: s.endChar ?? '', zitat: s.quote ?? '', adresse: s.url ?? '', veroeffentlicht: iso(s.publishedAt),
      abgerufen: iso(s.fetchedAt), importiert: iso(s.importedAt), herkunft: s.origin ?? '', lizenz: s.license ?? '', geloescht: s.missing ? 'ja' : 'nein',
    })), { columns: ['nr', 'art', 'titel', 'herausgeber', 'datei', 'version', 'seite', 'zeichen_von', 'zeichen_bis', 'zitat', 'adresse', 'veroeffentlicht', 'abgerufen', 'importiert', 'herkunft', 'lizenz', 'geloescht'] }) },
    { suffix: de ? 'organisationen' : 'organisations', text: toCsv(model.tables.organizations.map((o) => ({
      name: o.name, art: o.typeLabel, land: o.country ?? '', beschreibung: o.description ?? '', aliase: o.aliases.join('; '),
      kennungen: Object.entries(o.externalIds).map(([k, v]) => `${k}=${v}`).join('; '), herkunft: o.origin, belege: refs(o.refs), kennzeichen: flagText(o.flags, lang).join('; '),
    })), { columns: ['name', 'art', 'land', 'beschreibung', 'aliase', 'kennungen', 'herkunft', 'belege', 'kennzeichen'] }) },
  ];
}

/* ── GeoJSON ──────────────────────────────────────────────────────────── */
export function toGeoJson(model: ReportModel): string {
  const title = (n: number) => model.sources[n - 1]?.title ?? '';
  const features: GeoJSON.Feature[] = model.tables.places.map((p, i) => ({
    type: 'Feature', id: p.id,
    geometry: { type: 'Point', coordinates: [Math.round(p.lon * 1e6) / 1e6, Math.round(p.lat * 1e6) / 1e6] },
    properties: {
      nr: i + 1, name: p.name, kind: p.kind, kindLabel: KIND_NAME[p.kind], time: p.at == null ? null : new Date(p.at).toISOString(), note: p.note,
      sources: p.refs, sourceTitles: p.refs.map((n) => `[${n}] ${title(n)}`), flags: p.flags,
    },
  }));
  return `${JSON.stringify({
    type: 'FeatureCollection', name: `${model.caseNo} ${model.title}`,
    report: { caseNo: model.caseNo, title: model.title, createdAt: new Date(model.createdAt).toISOString() },
    features,
  }, null, 2)}\n`;
}

/* ── GraphML ──────────────────────────────────────────────────────────── */
export function toGraphMLText(model: ReportModel): string {
  const graph = buildGraph({ nodes: model.graph.nodes, edges: model.graph.edges, truncated: model.graph.truncated });
  return toGraphML(graph, { title: `${model.caseNo} ${model.title}`, at: model.createdAt });
}
