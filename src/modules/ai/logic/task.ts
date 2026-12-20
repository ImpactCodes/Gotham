/**
 * Gemeinsamer Ablauf der Dokumentaufgaben (Extraktion, Widersprüche, Zusammenfassung): Abschnitte lokal auswählen, den
 * genauen Umfang aufstellen (welche Dokumente, Versionen, Seiten, Abschnitte, Zeichen, Tokens), Kosten und Sperren prüfen,
 * Bestätigung über `scopeHash` verlangen. Alle drei senden eigene Inhalte des Nutzers und brauchen deshalb immer die
 * Bestätigung des angezeigten Umfangs. Dokumenttext steht nur in `document`-Blöcken (Daten), nie im Systemtext.
 */
import type { MessageParam, TextBlockParam } from '@anthropic-ai/sdk/resources/messages';
import { tr } from '@/core/i18n';
import { allowUnknownPrice, budget, estimateTokens, MIN_OUTPUT_TOKENS, tokenEstimateNote, worstCaseUsd, type BudgetState } from './budget';
import { requestChars } from './client';
import { AiError, errorView, type AiErrorView } from './errors';
import { sha256 } from './hash';
import { accessState, assignment, isMode, modeDef, type AccessState, type AiMode, type Availability } from './models';
import { priceLabel, priceOf } from './prices';
import { cleanMeta, DATA_NOTICE } from './prompt';
import { documentBlocks, leadPassages, MIN_CONTEXT_TOKENS, type Passage } from './rag';
import { loadDocText } from './quotes';
import type { ObjectSchema } from './validate';

export type TaskKind = 'extract' | 'contradictions' | 'summary';
export interface DocRef { documentId: string; version?: number }
export const toDocRef = (r: string | DocRef): DocRef => (typeof r === 'string' ? { documentId: r } : r);

export interface TaskDocument {
  documentId: string; title: string; version: number;
  /** gesendete Seiten und Abschnitte */
  pages: number[]; passages: number; chars: number; tokens: number;
  /** Seiten mit Text, die wegen des Budgets nicht gesendet werden */
  omittedPages: number[];
}
export interface TaskEstimate {
  task: TaskKind;
  /** Kennzeichen genau dieses Umfangs; die Aufgabe verlangt es als `confirm` */
  scopeHash: string;
  mode: AiMode;
  model: { id: string; availability: Availability };
  access: AccessState;
  documents: TaskDocument[];
  /** Dokumente ohne lesbaren Text oder nicht gefunden: werden nicht gesendet */
  missing: { documentId: string; reason: 'not_found' | 'no_text' }[];
  chars: number;
  /** lokal geschätzt, eher zu hoch (`estimateTokens`) */
  inputTokens: number; tokenMethod: 'local';
  maxOutputTokens: number;
  cost: { priceKnown: boolean; priceSource: 'table' | 'user' | null; priceLabel: string; maxUsd: number | null };
  budget: BudgetState;
  /** Ergebnis liegt unverändert vor (`ai_cache`): es wird nichts gesendet und nichts berechnet */
  cached: boolean;
  /** immer true: Dokumentaufgaben senden eigene Inhalte */
  needsConfirmation: true;
  blocked: AiErrorView | null;
  notes: string[];
}

export interface TaskSpec {
  task: TaskKind;
  docs: DocRef[];
  mode: AiMode;
  /** Budget für Dokumenttext in (geschätzten) Tokens, auf die Dokumente gleich verteilt */
  contextTokens: number;
  /** nur diese Seiten (bei mehreren Dokumenten für alle) */
  pages?: number[];
  system: TextBlockParam[];
  /** feste Aufgabenstellung der Anwendung hinter den Dokumentblöcken */
  instruction: string;
  outputSchema?: ObjectSchema;
  /** Fassung der Aufgabe; eine Änderung macht gespeicherte Ergebnisse ungültig */
  version: string;
}
export interface PreparedTask {
  spec: TaskSpec;
  estimate: TaskEstimate;
  passages: Passage[];
  messages: MessageParam[];
  /** Schlüssel in `ai_cache`: Aufgabe, Fassung und gesendeter Inhalt (ohne Modell) */
  cacheKey: string;
}

/** Wählt Abschnitte je Dokument vom Anfang an innerhalb des Budgets und baut die Nachricht. Liest nur lokal. */
export async function prepareTask(spec: TaskSpec, isCached: (key: string) => Promise<boolean>): Promise<PreparedTask> {
  if (!isMode(spec.mode)) throw new AiError('invalid_input', tr('Unbekannter Modus.', 'Unknown mode.'));
  if (!spec.docs.length) throw new AiError('invalid_input', tr('Kein Dokument ausgewählt.', 'No document selected.'));
  const share = Math.max(MIN_CONTEXT_TOKENS, Math.floor(spec.contextTokens / spec.docs.length));
  const documents: TaskDocument[] = [];
  const missing: TaskEstimate['missing'] = [];
  const passages: Passage[] = [];
  for (const ref of spec.docs) {
    const doc = await loadDocText(ref.documentId, ref.version);
    if (!doc) { missing.push({ documentId: ref.documentId, reason: 'not_found' }); continue; }
    const pages = spec.pages?.length ? doc.pages.filter((p) => spec.pages!.includes(p.page)) : doc.pages;
    const withText = pages.filter((p) => p.text.trim());
    if (!withText.length) { missing.push({ documentId: ref.documentId, reason: 'no_text' }); continue; }
    const chosen = leadPassages({ ...doc, pages: withText }, share);
    const sentPages = [...new Set(chosen.map((p) => p.page))].sort((a, b) => a - b);
    const lastSent = chosen.at(-1);
    const omittedPages = withText.map((p) => p.page).filter((pg) => !sentPages.includes(pg)
      || (lastSent != null && pg === lastSent.page && lastSent.endChar < (withText.find((x) => x.page === pg)?.text.trimEnd().length ?? 0)));
    passages.push(...chosen);
    documents.push({
      documentId: doc.documentId, title: cleanMeta(doc.title, 160), version: doc.version, pages: sentPages, passages: chosen.length,
      chars: chosen.reduce((n, p) => n + p.text.length, 0), tokens: chosen.reduce((n, p) => n + p.tokens, 0), omittedPages: [...new Set(omittedPages)],
    });
  }
  if (!passages.length) throw new AiError('invalid_input', tr('Die ausgewählten Dokumente enthalten keinen lesbaren Text.', 'The selected documents contain no readable text.'), { detail: { missing } });

  const messages: MessageParam[] = [{
    role: 'user',
    content: [...documentBlocks(passages, { citations: false }), { type: 'text', text: DATA_NOTICE }, { type: 'text', text: spec.instruction }],
  }];
  // dieselbe Zählung wie `runMessage` vor dem Senden (System, Nachricht, Ausgabeschema)
  const chars = requestChars({ system: spec.system, messages, outputSchema: spec.outputSchema });
  const inputTokens = estimateTokens(chars);
  const cacheKey = `${spec.task}:${spec.version}:${await sha256(JSON.stringify([spec.task, spec.version, spec.instruction, passages.map((p) => [p.documentId, p.version, p.page, p.startChar, p.endChar, p.text]), spec.outputSchema ?? null]))}`;
  const cached = await isCached(cacheKey);

  const a = assignment(spec.mode);
  const modeMax = modeDef(spec.mode).maxOutputTokens;
  const maxOutputTokens = Math.min(modeMax, a.model?.maxOutputTokens ?? modeMax);
  const price = priceOf(a.modelId);
  const state = await budget();
  const access = await accessState();
  let blocked: AiErrorView | null = null;
  const block = (e: AiError) => { blocked ??= errorView(e); };
  if (!cached) {
    if (access === 'disabled' || access === 'source_disabled') block(new AiError('disabled', tr('GOTHAM AI ist deaktiviert.', 'GOTHAM AI is disabled.')));
    else if (access === 'offline_mode') block(new AiError('offline_mode', tr('Offline-Modus: Es wird nichts an Claude gesendet.', 'Offline mode: nothing is sent to Claude.')));
    else if (access === 'missing_key') block(new AiError('missing_key', tr('Es ist kein Anthropic-API-Schlüssel hinterlegt.', 'No Anthropic API key is stored.')));
    if (a.availability === 'unavailable' || a.availability === 'retired') block(new AiError('model_required', tr(`Das zugewiesene Modell „${a.modelId}“ ist nicht verfügbar.`, `The assigned model "${a.modelId}" is not available.`), { detail: { mode: spec.mode, modelId: a.modelId } }));
    if (!price && !allowUnknownPrice()) block(new AiError('budget', tr(`Preis unbekannt: Für „${a.modelId}“ ist kein Preis hinterlegt, deshalb wird nicht gesendet.`, `Price unknown: no price is stored for "${a.modelId}", so nothing is sent.`), { detail: { reason: 'price_unknown', model: a.modelId } }));
    else if (price ? state.blocked === 'day' || state.blocked === 'month' : state.blocked) block(new AiError('budget', tr('Das Budget ist erschöpft.', 'The budget is used up.'), { detail: { reason: state.blocked } }));
    else {
      const room = price
        ? (Math.min(state.day.remainingUsd, state.month.remainingUsd) - worstCaseUsd(price, inputTokens, 0)) * 1_000_000 / Math.max(price.out, 1e-12)
        : Math.min(state.day.remainingTokens, state.month.remainingTokens) - inputTokens;
      if (room < Math.min(MIN_OUTPUT_TOKENS, maxOutputTokens)) block(new AiError('budget', tr('Diese Anfrage würde das Budget überschreiten.', 'This request would exceed the budget.'), { detail: { reason: 'request_too_expensive', inputTokens } }));
    }
  }
  const notes: string[] = [];
  if (cached) notes.push(tr('Für genau diesen Inhalt liegt ein Ergebnis vor. Es wird nichts gesendet und nichts berechnet.', 'A result for exactly this content exists. Nothing is sent and nothing is charged.'));
  for (const d of documents) if (d.omittedPages.length) notes.push(tr(`${d.title}: Seite(n) ${d.omittedPages.slice(0, 12).join(', ')} passen nicht (ganz) in das Budget von ${share} Tokens und werden nicht (vollständig) gesendet.`, `${d.title}: page(s) ${d.omittedPages.slice(0, 12).join(', ')} do not (fully) fit the budget of ${share} tokens and are not (fully) sent.`));
  for (const m of missing) notes.push(m.reason === 'not_found' ? tr(`Dokument ${m.documentId} wurde nicht gefunden.`, `Document ${m.documentId} was not found.`) : tr(`Dokument ${m.documentId} hat keinen lesbaren Text.`, `Document ${m.documentId} has no readable text.`));
  notes.push(tokenEstimateNote());

  const scopeHash = await sha256(JSON.stringify([spec.task, spec.version, a.modelId, spec.mode, spec.system, messages, spec.outputSchema ?? null]));
  const estimate: TaskEstimate = {
    task: spec.task, scopeHash, mode: spec.mode, model: { id: a.modelId, availability: a.availability }, access, documents, missing,
    chars, inputTokens, tokenMethod: 'local', maxOutputTokens,
    cost: { priceKnown: !!price, priceSource: price?.source ?? null, priceLabel: priceLabel(price), maxUsd: price && !cached ? worstCaseUsd(price, inputTokens, maxOutputTokens) : cached ? 0 : null },
    budget: state, cached, needsConfirmation: true, blocked, notes,
  };
  return { spec, estimate, passages, messages, cacheKey };
}

/** Prüft vor dem Senden Sperre und Bestätigung; wirft `consent_required` mit der aktuellen Aufstellung. */
export function assertSendable(p: PreparedTask, confirm: string | undefined): void {
  const b = p.estimate.blocked;
  if (b) throw new AiError(b.kind, b.message, { detail: b.detail });
  if (confirm !== p.estimate.scopeHash) {
    throw new AiError('consent_required',
      confirm
        ? tr('Der Umfang hat sich seit der Bestätigung geändert. Bitte die neue Aufstellung bestätigen.', 'The scope changed since it was confirmed. Please confirm the new summary.')
        : tr('Vor dem Senden muss der angezeigte Datenumfang bestätigt werden.', 'The displayed data scope must be confirmed before sending.'),
      { detail: { estimate: p.estimate } });
  }
}
