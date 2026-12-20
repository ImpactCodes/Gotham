/**
 * Exportieren, Sichern und Wiederherstellen eines Falls. Die Sicherung ist das Fallarchiv des Kerns (`*.gcase.zip` mit
 * `manifest.json`, auf Wunsch samt Originaldateien der Dokumente). Beim Wiederherstellen entsteht ein Fall mit neuen
 * Kennungen, wo die alten schon vergeben sind; nichts Vorhandenes wird überschrieben.
 */
import { bus } from '@/core/bus';
import type { Row } from '@/core/contracts';
import { tr } from '@/core/i18n';
import { CoreError, rpc } from '@/core/rpc';
import { fmtDateTime } from '@/core/format';
import { CASE_ITEM_KINDS, HYPOTHESIS_STATUS } from './cases';
import type { CaseFile } from './file';

export interface CaseArchive {
  fileName: string;
  /** Größe des Archivs in Byte */
  size: number;
  includesDocuments: boolean;
  /** Pfad im Exportordner; null, wenn nicht gespeichert wurde */
  path: string | null;
  dataBase64: string;
}

const base64Size = (b64: string) => Math.max(0, Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0));

/**
 * Exportiert den Fall als Archiv. `save: true` (Standard) schreibt es in den Exportordner des Nutzers und liefert den Pfad.
 * Wirft bei Fehlern des Kerns (Fall nicht gefunden, Datenträger voll).
 */
export async function exportCase(caseId: string, opts: { includeDocuments?: boolean; save?: boolean } = {}): Promise<CaseArchive> {
  const includeDocuments = opts.includeDocuments ?? true;
  const { fileName, dataBase64 } = await rpc('cases.export', { caseId, includeDocuments });
  const path = opts.save ?? true ? (await rpc('export.save', { fileName, dataBase64 })).path : null;
  return { fileName, size: base64Size(dataBase64), includesDocuments: includeDocuments, path, dataBase64 };
}

/** Sichert einen Fall vollständig (mit Originaldateien) in den Exportordner. */
export const backupCase = (caseId: string) => exportCase(caseId, { includeDocuments: true, save: true });

export type RestoreResult =
  | { status: 'restored'; case: Row; /** Die Fallnummer des Archivs war vergeben; der Fall bekam eine neue. */ renumbered: boolean }
  | { status: 'invalid'; message: string };

async function toBase64(data: string | Uint8Array | Blob): Promise<string> {
  if (typeof data === 'string') return data.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * Stellt einen Fall aus einem Archiv wieder her (Datei, Bytes oder Base64). Ein unbrauchbares Archiv ist der Zustand
 * `invalid`; es wird dann nichts angelegt. Andere Fehler des Kerns werden geworfen.
 */
export async function restoreCase(data: string | Uint8Array | Blob, expectedCaseNo?: string): Promise<RestoreResult> {
  const dataBase64 = await toBase64(data);
  // ZIP beginnt mit „PK“: alles andere braucht den Kern gar nicht erst zu erreichen
  if (!dataBase64.startsWith('UEs')) return { status: 'invalid', message: tr('Die Datei ist kein Fallarchiv (kein ZIP).', 'The file is not a case archive (not a ZIP).') };
  try {
    const row = await rpc('cases.import', { dataBase64 });
    bus.emit('data:changed', { table: '*' });
    return { status: 'restored', case: row, renumbered: expectedCaseNo != null && row.case_no !== expectedCaseNo };
  } catch (e) {
    if (e instanceof CoreError && (e.code === 'invalid' || e.code === 'io')) return { status: 'invalid', message: e.message };
    throw e;
  }
}

/* ── Lesbare Ausgaben der Fallakte ────────────────────────────────────── */
/** Fallakte als JSON-Text (ohne Rohzeilen der Datenbank), für die Weitergabe an andere Werkzeuge */
export function caseJson(file: CaseFile): string {
  return JSON.stringify({
    format: 'gotham-case-overview', version: 1, exportedAt: new Date().toISOString(),
    case: file.summary,
    items: file.items.map((i) => ({ kind: i.kind, label: i.label, refId: i.refId, addedAt: new Date(i.addedAt).toISOString(), missing: i.missing })),
    notes: [...file.notes, ...file.hypotheses, ...file.questions, ...file.assessments].map((n) => ({ kind: n.kind, title: n.title, body: n.body, status: n.status })),
    claims: file.claims.map((c) => ({
      subject: c.subject?.name ?? null, predicate: c.predicate, value: c.value, object: c.object?.name ?? null, status: c.status, origin: c.origin,
      independentSources: c.independent,
      evidence: c.evidence.map((e) => ({ kind: e.kind, title: e.title, page: e.page, quote: e.quote, url: e.url, publisher: e.publisher })),
    })),
    sources: file.sources,
  }, null, 2);
}

const md = (s: unknown) => String(s ?? '').replace(/\r?\n/g, ' ').replace(/([\\`*_{}[\]<>|])/g, '\\$1').trim();

/** Übersicht der Fallakte als Markdown. Texte aus Quellen werden maskiert, damit sie keine Formatierung einschleusen. */
export function caseMarkdown(file: CaseFile): string {
  const c = file.summary;
  const lines: string[] = [
    `# ${md(c.caseNo)} · ${md(c.title)}`, '',
    `- ${tr('Status', 'Status')}: ${tr(c.statusLabel.de, c.statusLabel.en)}`,
    `- ${tr('Priorität', 'Priority')}: ${tr(c.priorityLabel.de, c.priorityLabel.en)}`,
    `- ${tr('Angelegt', 'Created')}: ${fmtDateTime(c.createdAt)} · ${tr('geändert', 'changed')}: ${fmtDateTime(c.updatedAt)}`,
  ];
  if (c.tags.length) lines.push(`- Tags: ${c.tags.map(md).join(', ')}`);
  if (c.question) lines.push('', `## ${tr('Recherchefrage', 'Research question')}`, '', md(c.question));
  if (c.description) lines.push('', `## ${tr('Beschreibung', 'Description')}`, '', md(c.description));
  const section = (title: string, rows: string[]) => { if (rows.length) lines.push('', `## ${title}`, '', ...rows); };
  section(tr('Fallobjekte', 'Case items'), file.items.map((i) => `- ${tr(CASE_ITEM_KINDS[i.kind as keyof typeof CASE_ITEM_KINDS]?.de ?? i.kind, CASE_ITEM_KINDS[i.kind as keyof typeof CASE_ITEM_KINDS]?.en ?? i.kind)}: ${md(i.label)}${i.missing ? tr(' (Eintrag fehlt)', ' (entry missing)') : ''}`));
  section(tr('Hypothesen', 'Hypotheses'), file.hypotheses.map((h) => `- [${tr(HYPOTHESIS_STATUS[h.status]?.de ?? h.status ?? '–', HYPOTHESIS_STATUS[h.status]?.en ?? h.status ?? '–')}] ${md(h.title ?? h.body)}`));
  section(tr('Offene Fragen', 'Open questions'), file.questions.map((q) => `- ${md(q.title ?? q.body)}`));
  section(tr('Aussagen', 'Claims'), file.claims.map((cl) =>
    `- ${md([cl.subject?.name, cl.predicate, cl.value ?? cl.object?.name].filter(Boolean).join(' '))} · ${md(cl.status)} · ${cl.independent} ${tr('unabhängige Fundstelle(n)', 'independent passage(s)')}`));
  section(tr('Quellen', 'Sources'), file.sources.map((s) =>
    `- ${md(s.name)}: ${s.count} ${tr('Einträge', 'entries')}, ${s.independent} ${tr('unabhängig', 'independent')}${s.license ? ` · ${md(s.license)}` : ''}`));
  return `${lines.join('\n')}\n`;
}
