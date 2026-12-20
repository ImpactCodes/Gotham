/** Beschriftungen der KI-Oberfläche (de/en). Nur Text, keine Logik. */
import { tr } from '@/core/i18n';
import { purposeParts, type ProposalKind, type ProposalStatus, type ToolCallStatus, type UsageOutcome, type WebSearchCall } from './logic';

/** Grund, warum ein Zitat nicht als Beleg gilt (`SourceRef.problem`, `QuoteLocation.problem`) */
export const problemText = (p: string | null | undefined): string => {
  switch (p) {
    case 'not_in_passage': return tr('Der zitierte Wortlaut steht nicht im gesendeten Abschnitt.', 'The quoted wording is not in the passage that was sent.');
    case 'not_in_document': return tr('Der zitierte Wortlaut steht nicht im gespeicherten Dokument.', 'The quoted wording is not in the stored document.');
    case 'unknown_document': return tr('Das Zitat lässt sich keinem gesendeten Dokument zuordnen.', 'The citation cannot be matched to a document that was sent.');
    case 'unknown_passage': return tr('Das Modell nennt einen Abschnitt, der nicht gesendet wurde.', 'The model names a passage that was not sent.');
    case 'document_missing': return tr('Das Dokument ist lokal nicht mehr vorhanden.', 'The document no longer exists locally.');
    case 'unsupported_citation': return tr('Diese Art von Zitat lässt sich nicht prüfen.', 'This kind of citation cannot be checked.');
    default: return tr('Nicht gegen den gespeicherten Text geprüft.', 'Not checked against the stored text.');
  }
};

export const toolStatusLabel = (s: ToolCallStatus): string => ({
  rejected: tr('abgelehnt (ungültige Eingabe)', 'rejected (invalid input)'),
  denied: tr('nicht erlaubt', 'not allowed'),
  awaiting: tr('wartet auf Bestätigung', 'awaiting confirmation'),
  running: tr('läuft', 'running'),
  done: tr('ausgeführt', 'executed'),
  failed: tr('fehlgeschlagen', 'failed'),
  declined: tr('vom Nutzer abgelehnt', 'declined by the user'),
  expired: tr('nicht ausgeführt', 'not executed'),
})[s];

export const stopLabel = (r: string | null | undefined): string | null => {
  switch (r) {
    case null: case undefined: case 'end_turn': case 'tool_use': return null;
    case 'max_tokens': return tr('an der Ausgabegrenze abgeschnitten', 'cut off at the output limit');
    case 'refusal': return tr('Antwort verweigert', 'answer refused');
    case 'pause_turn': return tr('vom Modell unterbrochen', 'paused by the model');
    case 'stop_sequence': return tr('an einer Stoppfolge beendet', 'ended at a stop sequence');
    case 'model_context_window_exceeded': return tr('Kontextfenster überschritten', 'context window exceeded');
    case 'aborted': return tr('abgebrochen', 'cancelled');
    default: return r;
  }
};

export const proposalKindLabel = (k: ProposalKind): string => ({
  entity: tr('Objekt', 'Object'), relationship: tr('Beziehung', 'Relationship'), event: tr('Ereignis', 'Event'), fact: tr('Fakt', 'Fact'),
  contradiction: tr('Widerspruch', 'Contradiction'),
})[k] ?? k;

export const proposalStatusLabel = (s: ProposalStatus): string => ({
  pending: tr('offen', 'pending'), accepted: tr('übernommen', 'accepted'), rejected: tr('verworfen', 'rejected'),
})[s];

export const CATEGORY_LABEL: Record<string, { de: string; en: string }> = {
  organization: { de: 'Organisation', en: 'Organisation' }, company: { de: 'Unternehmen', en: 'Company' }, authority: { de: 'Behörde', en: 'Authority' },
  place: { de: 'Ort', en: 'Place' }, project: { de: 'Projekt', en: 'Project' }, event: { de: 'Ereignis', en: 'Event' }, date: { de: 'Datum', en: 'Date' },
  amount: { de: 'Geldbetrag', en: 'Amount' }, contract: { de: 'Vertrag', en: 'Contract' }, responsibility: { de: 'Zuständigkeit', en: 'Responsibility' },
  relationship: { de: 'Beziehung', en: 'Relationship' },
};

const PURPOSE_NAME = (): Record<string, string> => ({
  chat: tr('Chat', 'Chat'), extract: tr('Extraktion', 'Extraction'), contradictions: tr('Widersprüche', 'Contradictions'),
  summary: tr('Zusammenfassung', 'Summary'), briefing: tr('Briefing', 'Briefing'),
});
const OUTCOME_LABEL = (): Record<Exclude<UsageOutcome, 'done'>, string> => ({ aborted: tr('abgebrochen', 'cancelled'), failed: tr('fehlgeschlagen', 'failed') });

/** Grundzweck eines Aufrufs (Chat, Extraktion …) ohne Zusätze; unbekannte Zwecke unverändert */
export const purposeName = (base: string): string => PURPOSE_NAME()[base] ?? base;

/**
 * Zweck eines Aufrufs in der Verbrauchshistorie, gelesen über `purposeParts` der Logik: Grundzweck, Ausgang (abgebrochen,
 * fehlgeschlagen), „geschätzt“ (Verbrauch nach einem Abbruch geschätzt statt von der API gemeldet) und Zahl der Websuchen.
 */
export const purposeLabel = (p: string): string => {
  const parts = purposeParts(p);
  const extra = [
    ...(parts.outcome !== 'done' ? [OUTCOME_LABEL()[parts.outcome]] : []),
    ...(parts.estimated ? [tr('geschätzt', 'estimated')] : []),
    ...(parts.webSearches > 0 ? [webSearchCount(parts.webSearches)] : []),
  ];
  const name = purposeName(parts.base);
  return extra.length ? `${name} (${extra.join(', ')})` : name;
};

export const webSearchCount = (n: number): string => (n === 1 ? tr('1 Websuche', '1 web search') : tr(`${n} Websuchen`, `${n} web searches`));

/** Zustand eines Suchaufrufs: Treffer, keine Treffer, Fehler und „Ergebnis folgt“ sind vier verschiedene Zustände */
export const webSearchStatusLabel = (c: Pick<WebSearchCall, 'status' | 'results'>): string => {
  switch (c.status) {
    case 'done': return c.results.length === 1 ? tr('1 Treffer', '1 result') : tr(`${c.results.length} Treffer`, `${c.results.length} results`);
    case 'empty': return tr('keine Treffer', 'no results');
    case 'error': return tr('Fehler', 'error');
    case 'pending': return tr('Ergebnis folgt', 'result pending');
  }
};

/** Beziehungsarten der KI-Werkzeuge (`RELATION_TYPES`) */
const RELATION_LABEL: Record<string, { de: string; en: string }> = {
  subsidiary_of: { de: 'Tochter von', en: 'Subsidiary of' }, owned_by: { de: 'im Eigentum von', en: 'Owned by' },
  ultimately_owned_by: { de: 'letztlich im Eigentum von', en: 'Ultimately owned by' }, funds: { de: 'finanziert', en: 'Funds' },
  located_in: { de: 'liegt in', en: 'Located in' }, responsible_for: { de: 'zuständig für', en: 'Responsible for' },
  supervises: { de: 'beaufsichtigt', en: 'Supervises' }, commissioned_by: { de: 'beauftragt von', en: 'Commissioned by' },
  contract_with: { de: 'Vertrag mit', en: 'Contract with' }, member_of: { de: 'Mitglied von', en: 'Member of' },
  partner_of: { de: 'Partner von', en: 'Partner of' }, participates_in: { de: 'beteiligt an', en: 'Participates in' },
  operates: { de: 'betreibt', en: 'Operates' }, related_to: { de: 'in Beziehung zu', en: 'Related to' },
};
export const relationLabel = (r: string): string => {
  const l = RELATION_LABEL[r];
  return l ? tr(l.de, l.en) : r;
};
