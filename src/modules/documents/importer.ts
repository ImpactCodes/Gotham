/**
 * Warteschlange der Importe: Prüfsumme gegen den Bestand (Duplikat vor langer Texterkennung erkennen), Lesen im Worker mit
 * Fortschritt und Abbruch, Speichern im Kern. Fehler bleiben mit ihrer Art stehen, bis der Nutzer sie schließt; „Kein
 * lesbarer Text“ bietet die lokale Texterkennung oder den Import ohne Text an.
 */
import { create } from 'zustand';
import { CoreError } from '@/core/rpc';
import { tr } from '@/core/i18n';
import { toast } from '@/core/store';
import type { Bi } from '@/core/types';
import type { ImportDocument } from '@/core/contracts';
import { DocumentError, extract, findDuplicate, importDocument, isAbort, type DocumentErrorCode, type ExtractProgress } from './logic';

/** ask_ocr: gelesen, aber Seiten ohne Text (vermutlich Scans); gespeichert wird erst nach der Entscheidung des Nutzers */
export type JobStatus = 'queued' | 'hashing' | 'reading' | 'ocr' | 'ask_ocr' | 'saving' | 'done' | 'duplicate' | 'failed' | 'cancelled';

export interface JobError { code: DocumentErrorCode | 'core'; text: Bi; canOcr: boolean; detail?: string }

export interface ImportJob {
  id: string;
  name: string; size: number;
  /** gesetzt: als neue Version dieses Dokuments speichern */
  intoDocument: { id: string; title: string } | null;
  caseId: string | null;
  ocr: boolean; allowNoText: boolean;
  status: JobStatus;
  progress: ExtractProgress | null;
  error: JobError | null;
  result: { documentId: string; version: number; chunks: number } | null;
  duplicate: { documentId: string; title: string; notice: Bi } | null;
  /** Seiten ohne lesbaren Text (1-basiert) und Gesamtzahl, bei `ask_ocr` */
  textless: { pages: number[]; total: number } | null;
  startedAt: number; endedAt: number | null;
}

/** Was für jede Fehlerart in der Liste steht. Geschützt, beschädigt und abgelehnt sind getrennt benannt. */
export function errorKind(code: JobError['code']): { label: Bi; tone: 'warn' | 'critical' | 'neutral' } {
  switch (code) {
    case 'encrypted': return { label: { de: 'Geschützt', en: 'Protected' }, tone: 'warn' };
    case 'corrupt': return { label: { de: 'Beschädigt', en: 'Damaged' }, tone: 'critical' };
    case 'no_text': case 'ocr_empty': return { label: { de: 'Kein lesbarer Text', en: 'No readable text' }, tone: 'warn' };
    case 'ocr_unavailable': return { label: { de: 'Texterkennung nicht verfügbar', en: 'Text recognition unavailable' }, tone: 'critical' };
    case 'internal': return { label: { de: 'Interner Fehler', en: 'Internal error' }, tone: 'critical' };
    case 'core': return { label: { de: 'Nicht gespeichert', en: 'Not saved' }, tone: 'critical' };
    default: return { label: { de: 'Abgelehnt', en: 'Rejected' }, tone: 'neutral' }; // unsupported, legacy_office, macros, type_mismatch, too_large, zip_bomb, empty
  }
}

export const useImports = create<{ jobs: ImportJob[] }>(() => ({ jobs: [] }));

const files = new Map<string, File>();
const controllers = new Map<string, AbortController>();
/** Gelesene Dokumente, die auf die Entscheidung zur Texterkennung warten */
const pending = new Map<string, ImportDocument>();
const uid = () => crypto.randomUUID().slice(0, 8);
const patch = (id: string, p: Partial<ImportJob>) =>
  useImports.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...p } : j)) }));
const job = (id: string) => useImports.getState().jobs.find((j) => j.id === id);

async function run(id: string) {
  const j = job(id);
  const file = files.get(id);
  if (!j || !file) return;
  const ctl = new AbortController();
  controllers.set(id, ctl);
  pending.delete(id);
  patch(id, { status: 'hashing', progress: null, error: null, duplicate: null, result: null, textless: null, startedAt: Date.now(), endedAt: null });
  try {
    // Erst die Prüfsumme: eine schon vorhandene Datei braucht keine lange Texterkennung
    if (!j.intoDocument) {
      const dup = await findDuplicate(file);
      if (ctl.signal.aborted) throw new DOMException('Abgebrochen', 'AbortError');
      if (dup) {
        patch(id, {
          status: 'duplicate', endedAt: Date.now(),
          duplicate: { ...dup, notice: { de: `Diese Datei ist bereits als „${dup.title}“ vorhanden und wurde nicht erneut importiert.`, en: `This file already exists as "${dup.title}" and was not imported again.` } },
        });
        return;
      }
    }
    const doc = await extract(file, {
      ocr: j.ocr, allowNoText: j.allowNoText, signal: ctl.signal,
      onProgress: (p) => patch(id, { progress: p, status: p.phase === 'ocr' || p.phase === 'ocr-load' ? 'ocr' : 'reading' }),
    });
    if (ctl.signal.aborted) throw new DOMException('Abgebrochen', 'AbortError');
    const textless = Array.isArray(doc.meta?.textlessPages) ? (doc.meta.textlessPages as number[]) : [];
    if (!j.ocr && textless.length) {
      pending.set(id, doc);
      patch(id, { status: 'ask_ocr', textless: { pages: textless, total: doc.pages.length }, progress: null });
      return;
    }
    await save(id, doc);
  } catch (e) {
    fail(id, e);
  } finally {
    controllers.delete(id);
  }
}

async function save(id: string, doc: ImportDocument) {
  const j = job(id);
  if (!j) return;
  patch(id, { status: 'saving' });
  const out = await importDocument({ ...doc, ...(j.intoDocument && { documentId: j.intoDocument.id }), ...(j.caseId && { caseId: j.caseId }) });
  if (out.duplicate) patch(id, { status: 'duplicate', duplicate: out.duplicate, endedAt: Date.now() });
  else patch(id, { status: 'done', result: { documentId: out.documentId, version: out.version, chunks: out.chunks }, endedAt: Date.now() });
}

function fail(id: string, e: unknown) {
  if (isAbort(e)) patch(id, { status: 'cancelled', endedAt: Date.now() });
  else if (e instanceof DocumentError) patch(id, { status: 'failed', endedAt: Date.now(), error: { code: e.code, text: e.text, canOcr: e.canOcr, detail: e.detail } });
  else {
    const text = e instanceof CoreError ? e.message : e instanceof Error ? e.message : String(e);
    patch(id, { status: 'failed', endedAt: Date.now(), error: { code: 'core', text: { de: `Der Kern hat die Datei nicht gespeichert: ${text}`, en: `The core did not store the file: ${text}` }, canOcr: false } });
  }
}

/** Nach „Seiten ohne Text“: so speichern, wie gelesen (die Seiten bleiben leer und sind in den Metadaten vermerkt). */
export async function saveWithoutOcr(id: string) {
  const doc = pending.get(id);
  if (!doc) return;
  pending.delete(id);
  patch(id, { textless: null });
  try { await save(id, doc); } catch (e) { fail(id, e); }
}

/** Legt Dateien in die Warteschlange und startet sie. Das Lesen selbst begrenzt `extract` auf zwei gleichzeitig. */
export function importFiles(list: Iterable<File>, o: { intoDocument?: { id: string; title: string } | null; caseId?: string | null } = {}): number {
  const added: ImportJob[] = [];
  for (const file of list) {
    const id = uid();
    files.set(id, file);
    added.push({
      id, name: file.name, size: file.size, intoDocument: o.intoDocument ?? null, caseId: o.caseId ?? null, ocr: false, allowNoText: false,
      status: 'queued', progress: null, error: null, result: null, duplicate: null, textless: null, startedAt: Date.now(), endedAt: null,
    });
  }
  if (!added.length) return 0;
  if (o.intoDocument && added.length > 1) {
    toast('warn', tr('Eine neue Version braucht genau eine Datei. Es wird nur die erste verwendet.', 'A new version needs exactly one file. Only the first is used.'));
    for (const extra of added.splice(1)) files.delete(extra.id);
  }
  useImports.setState((s) => ({ jobs: [...added, ...s.jobs].slice(0, 200) }));
  for (const j of added) void run(j.id);
  return added.length;
}

export function cancelImport(id: string) { controllers.get(id)?.abort(); }
export function cancelAll() { for (const c of controllers.values()) c.abort(); }

/** Erneut versuchen, auf Wunsch mit Texterkennung oder ohne Text. */
export function retryImport(id: string, o: { ocr?: boolean; allowNoText?: boolean } = {}) {
  const j = job(id);
  if (!j || controllers.has(id)) return;
  if (!files.has(id)) return void toast('warn', tr('Die Datei ist nicht mehr im Speicher. Bitte erneut auswählen.', 'The file is no longer in memory. Please choose it again.'));
  patch(id, { ocr: o.ocr ?? j.ocr, allowNoText: o.allowNoText ?? j.allowNoText, status: 'queued' });
  void run(id);
}

export function dismissImport(id: string) {
  cancelImport(id);
  files.delete(id);
  pending.delete(id);
  useImports.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) }));
}

/** Entfernt alle beendeten Einträge (fertig, Duplikat, abgebrochen); Fehler bleiben stehen, bis man sie einzeln schließt. */
export function clearFinished() {
  const keep = (j: ImportJob) => j.status === 'failed' || !['done', 'duplicate', 'cancelled'].includes(j.status);
  for (const j of useImports.getState().jobs) if (!keep(j)) files.delete(j.id);
  useImports.setState((s) => ({ jobs: s.jobs.filter(keep) }));
}

export const isRunning = (j: ImportJob) => ['queued', 'hashing', 'reading', 'ocr', 'saving'].includes(j.status);
