/**
 * Abläufe der KI-Oberfläche: Frage schätzen, Umfang bestätigen lassen, senden; Dokumentaufgaben (Extraktion, Widersprüche,
 * Zusammenfassung) mit Bestätigung des Umfangs; Fundstelle öffnen. Gesendet wird ausschließlich hier und nur mit dem
 * `scopeHash` einer Schätzung, die der Nutzer gesehen hat (oder die laut Logik keine Bestätigung braucht).
 */
import { tr } from '@/core/i18n';
import { openWindow, toast, toastError } from '@/core/store';
import {
  createConversation, deleteConversation, estimate, estimateContradictions, estimateExtraction, estimateSummary, extractEntities, findContradictions,
  send, summarizeDocument, toAiError, useChats, type AiErrorView, type Estimate, type SourceRef, type TaskEstimate,
} from './logic';
import { useAiUi, type ChatRequest, type TaskKind } from './state';

const title = (prompt: string) => prompt.trim().replace(/\s+/g, ' ').slice(0, 80);
const errText = (e: unknown) => toAiError(e).message;

/**
 * Frage stellen: lokal schätzen (sendet nichts). Braucht der Umfang eine Bestätigung oder ist das Senden gesperrt, öffnet sich
 * der Umfangsdialog; sonst geht die Frage mit genau dieser Schätzung hinaus.
 */
export async function ask(req: ChatRequest): Promise<void> {
  if (!req.prompt.trim()) return;
  useAiUi.setState({ preparing: true, composeError: null });
  let est: Estimate;
  try {
    est = await estimate({ convId: req.convId, prompt: req.prompt, ctx: req.ctx, mode: req.mode, caseId: req.caseId, toolAccess: req.toolAccess, webSearch: req.webSearch === true });
  } catch (e) {
    useAiUi.setState({ preparing: false, composeError: errText(e) });
    return;
  }
  useAiUi.setState({ preparing: false });
  // Mit Websuche immer über den Dialog (die Logik verlangt die Bestätigung ohnehin); ohne Dialog wird nie mit Websuche gesendet
  if (est.blocked || est.needsConfirmation || req.webSearch) {
    useAiUi.setState({ scope: { kind: 'chat', req, estimate: est } });
    return;
  }
  await sendConfirmed(req, est.scopeHash);
}

/**
 * Senden mit bestätigtem Umfang. Eine neue Unterhaltung entsteht erst jetzt (nicht schon beim Schätzen), damit abgebrochene
 * Dialoge keine leeren Einträge hinterlassen. Scheitert das Senden, bevor die Frage gespeichert ist, verschwindet sie wieder
 * und der Entwurf bleibt erhalten.
 */
export async function sendConfirmed(req: ChatRequest, scopeHash: string): Promise<void> {
  const prev = useAiUi.getState().convId;
  let convId = req.convId;
  let created = false;
  try {
    if (!convId) {
      convId = (await createConversation({ title: title(req.prompt), caseId: req.caseId, mode: req.mode })).id;
      created = true;
    }
  } catch (e) {
    useAiUi.setState({ composeError: errText(e) });
    return;
  }
  const draft = useAiUi.getState().draft;
  useAiUi.setState({ convId, draft: draft.trim() === req.prompt.trim() ? '' : draft, composeError: null });
  const r = await send({ convId, prompt: req.prompt, ctx: req.ctx, mode: req.mode, caseId: req.caseId, toolAccess: req.toolAccess, webSearch: req.webSearch === true, confirm: scopeHash });
  if (r.status !== 'error') return;
  const msgs = useChats.getState().byId[convId]?.messages ?? [];
  if (r.error.kind === 'consent_required') {
    const next = (r.error.detail as { estimate?: Estimate } | undefined)?.estimate;
    if (created && !msgs.length) await deleteConversation(convId).catch(() => undefined);
    useAiUi.setState({
      convId: created && !msgs.length ? prev : convId, draft: req.prompt,
      scope: { kind: 'chat', req: { ...req, convId: created && !msgs.length ? null : convId }, estimate: next, note: r.error.message },
    });
    return;
  }
  if (created && !msgs.length) {
    // Nichts wurde gespeichert oder gesendet (Sperre, Modellliste, Netz vor dem ersten Byte): Eintrag wieder entfernen
    await deleteConversation(convId).catch(() => undefined);
    useAiUi.setState({ convId: prev, draft: req.prompt, composeError: null });
    useAiUi.setState({ scope: null });
    showSendError(r.error);
  }
}

/** Fehler vor dem Speichern der Frage: als Meldung mit dem nächsten Schritt im Eingabebereich */
function showSendError(err: AiErrorView) {
  useAiUi.setState({ composeError: err.message });
}

/* ── Dokumentaufgaben ─────────────────────────────────────────────────── */
export const TASK_LABEL: Record<TaskKind, { de: string; en: string }> = {
  extract: { de: 'Objekte und Fakten extrahieren', en: 'Extract objects and facts' },
  contradictions: { de: 'Widersprüche prüfen', en: 'Check contradictions' },
  summary: { de: 'Zusammenfassen', en: 'Summarise' },
};

/** Schätzungen einer Aufgabe: Extraktion und Zusammenfassung je Dokument, Widersprüche über alle zusammen. Sendet nichts. */
export async function taskEstimates(task: TaskKind, ids: string[]): Promise<TaskEstimate[]> {
  if (task === 'contradictions') return [await estimateContradictions(ids)];
  const out: TaskEstimate[] = [];
  for (const id of ids) out.push(task === 'extract' ? await estimateExtraction(id) : await estimateSummary(id));
  return out;
}

/** Führt eine bestätigte Aufgabe aus. Jede Schätzung wird mit ihrem eigenen `scopeHash` bestätigt. */
export async function runTask(task: TaskKind, ests: TaskEstimate[], labels: Map<string, string>): Promise<void> {
  const controller = new AbortController();
  const label = tr(TASK_LABEL[task].de, TASK_LABEL[task].en);
  useAiUi.setState({ task: { label, startedAt: Date.now(), controller }, tab: 'proposals' });
  try {
    if (task === 'contradictions') {
      const ids = ests[0].documents.map((d) => ({ documentId: d.documentId, version: d.version }));
      const r = await findContradictions(ids, { confirm: ests[0].scopeHash, signal: controller.signal });
      toast('ok', tr(
        `${r.contradictions.length} Widersprüche${r.status === 'cached' ? ' (vorhandenes Ergebnis, nichts gesendet)' : ''}: ${r.created} neu zur Prüfung, ${r.duplicates} schon bekannt${r.sameSource ? `, ${r.sameSource} aus derselben Quelle verworfen` : ''}.`,
        `${r.contradictions.length} contradictions${r.status === 'cached' ? ' (existing result, nothing sent)' : ''}: ${r.created} new for review, ${r.duplicates} already known${r.sameSource ? `, ${r.sameSource} from the same source discarded` : ''}.`,
      ));
      return;
    }
    for (const est of ests) {
      if (controller.signal.aborted) break;
      const doc = est.documents[0];
      if (!doc) continue;
      if (task === 'extract') {
        const r = await extractEntities(doc.documentId, { version: doc.version, confirm: est.scopeHash, signal: controller.signal });
        toast('ok', tr(
          `${labels.get(doc.documentId) ?? doc.title}: ${r.created} neue Vorschläge (${r.verified} belegt, ${r.unverified} unbelegt)${r.status === 'cached' ? ', vorhandenes Ergebnis, nichts gesendet' : ''}.`,
          `${labels.get(doc.documentId) ?? doc.title}: ${r.created} new proposals (${r.verified} verified, ${r.unverified} unverified)${r.status === 'cached' ? ', existing result, nothing sent' : ''}.`,
        ));
      } else {
        const r = await summarizeDocument(doc.documentId, { version: doc.version, confirm: est.scopeHash, signal: controller.signal });
        useAiUi.setState((s) => ({
          summaries: [{ documentId: r.documentId, label: labels.get(doc.documentId) ?? doc.title, text: r.text, model: r.model, status: r.status, createdAt: r.createdAt, costUsd: r.usage?.costUsd ?? null, priceKnown: r.usage?.priceKnown ?? true }, ...s.summaries.filter((x) => x.documentId !== r.documentId)].slice(0, 20),
        }));
      }
    }
  } catch (e) {
    const err = toAiError(e);
    if (err.kind === 'aborted') toast('info', tr('Aufgabe abgebrochen.', 'Task cancelled.'));
    else toastError(label, err);
  } finally {
    useAiUi.setState({ task: null });
  }
}

/* ── Fundstelle ───────────────────────────────────────────────────────── */
export interface PassageProps {
  documentId: string | null; documentTitle: string | null; version: number | null; page: number | null;
  startChar: number | null; endChar: number | null; quote: string; verified: boolean; problem: string | null;
  /** n-ter Quellenverweis der Antwort */
  n?: number;
  /** ai (Standard): Zitat der KI, geprüft oder unbelegt · evidence: gespeicherte Fundstelle aus der Akte (z. B. Bericht) */
  origin?: 'ai' | 'evidence';
}

/** Öffnet die Fundstelle im lokalen Dokument (Dokument, Version, Seite, Textstelle). Je Fundstelle ein Fenster. */
export function openPassage(ref: PassageProps | SourceRef) {
  const p: PassageProps = {
    documentId: ref.documentId, documentTitle: ref.documentTitle, version: ref.version, page: ref.page, startChar: ref.startChar, endChar: ref.endChar,
    quote: ref.quote, verified: ref.verified, problem: ref.problem, n: 'n' in ref ? ref.n : undefined,
  };
  const id = `ai-passage:${p.documentId ?? '?'}@${p.version ?? ''}:${p.page ?? ''}:${p.startChar ?? ''}-${p.endChar ?? ''}:${p.verified ? 1 : 0}`;
  openWindow('ai-passage', p, { id });
}
