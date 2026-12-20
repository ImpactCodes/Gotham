/**
 * KI-Aufgaben für Dokumente (Zusammenfassung, Extraktion, Widersprüche) über die Logik von GOTHAM AI. Vor dem Senden steht
 * der genaue Umfang da: Dokument, Version, Seiten, Abschnitte, Zeichen, geschätzte Tokens, Modell, Kosten, Budget und jeder
 * Sperrgrund. Gesendet wird nur mit dem `scopeHash` genau dieser Aufstellung. Ohne Schlüssel steht das ehrlich da.
 */
import { useEffect, useRef, useState } from 'react';
import { Ban, FileSearch, FileStack, ScanText, Send, Sparkles } from 'lucide-react';
import { fmtNum, fmtUsd } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { openView, toast } from '@/core/store';
import { Badge, BlockedState, Button, Dialog, ErrorState, Icon, LoadingState, Segmented, SetupNotice } from '@/ui';
import {
  estimateContradictions, estimateExtraction, estimateSummary, extractEntities, findContradictions, MODES, summarizeDocument, toAiError,
  type AiMode, type ContradictionResult, type ExtractionResult, type SummaryResult, type TaskEstimate,
} from '@/modules/ai/logic';

export type DocTask = 'summary' | 'extract' | 'contradictions';
export interface TaskDoc { documentId: string; version: number; title: string }

export const TASK_TEXT: Record<DocTask, { de: string; en: string; icon: typeof Sparkles }> = {
  summary: { de: 'Zusammenfassen', en: 'Summarise', icon: FileSearch },
  extract: { de: 'Objekte und Fakten extrahieren', en: 'Extract objects and facts', icon: ScanText },
  contradictions: { de: 'Widersprüche prüfen', en: 'Check contradictions', icon: FileStack },
};
const DEFAULT_MODE: Record<DocTask, AiMode> = { summary: 'fast', extract: 'fast', contradictions: 'standard' };

export type TaskResult =
  | { task: 'summary'; result: SummaryResult }
  | { task: 'extract'; result: ExtractionResult }
  | { task: 'contradictions'; result: ContradictionResult };

/** Seitenliste kompakt: 1–3, 5, 8–9 */
export function pageRanges(pages: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < pages.length;) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    out.push(j > i ? `${pages[i]}–${pages[j]}` : String(pages[i]));
    i = j + 1;
  }
  return out.join(', ');
}

const estimateFor = (task: DocTask, docs: TaskDoc[], mode: AiMode) =>
  task === 'contradictions' ? estimateContradictions(docs.map((d) => ({ documentId: d.documentId, version: d.version })), { mode })
    : task === 'extract' ? estimateExtraction(docs[0].documentId, { version: docs[0].version, mode })
      : estimateSummary(docs[0].documentId, { version: docs[0].version, mode });

/** Was gegen das Senden spricht, mit dem nächsten Schritt. */
function Blocker({ est }: { est: TaskEstimate }) {
  const t = useT();
  const b = est.blocked!;
  const aiView = registry.views.has('ai');
  if (b.kind === 'missing_key') {
    return (
      <SetupNotice
        title={t('GOTHAM AI braucht einen Anthropic-Schlüssel', 'GOTHAM AI needs an Anthropic key')} provider="Anthropic" cost={t('kostenpflichtig je Anfrage', 'paid per request')}
        steps={[t('Schlüssel in der Anthropic Console anlegen.', 'Create a key in the Anthropic Console.'), t('In GOTHAM AI unter „Schlüssel eintragen“ hinterlegen. Er bleibt im Windows-Anmeldeinformationsspeicher.', 'Enter it in GOTHAM AI under "Add key". It stays in the Windows Credential Manager.')]}
        onSetup={() => openView(aiView ? 'ai' : 'settings')} setupLabel={t('GOTHAM AI öffnen', 'Open GOTHAM AI')}
      />
    );
  }
  return (
    <BlockedState
      compact icon={Ban} title={t('Kann nicht gesendet werden', 'Cannot be sent')} detail={b.message}
      actions={aiView ? <Button size="sm" onClick={() => openView('ai')}>{t('GOTHAM AI öffnen', 'Open GOTHAM AI')}</Button> : undefined}
    />
  );
}

export function AiTaskDialog({ task, docs, onClose, onResult }: { task: DocTask; docs: TaskDoc[]; onClose: () => void; onResult: (r: TaskResult) => void }) {
  const t = useT();
  const [mode, setMode] = useState<AiMode>(DEFAULT_MODE[task]);
  const [est, setEst] = useState<TaskEstimate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const ctl = useRef<AbortController | null>(null);
  const key = JSON.stringify(docs.map((d) => [d.documentId, d.version]));

  useEffect(() => {
    let live = true;
    setEst(null);
    setError(null);
    estimateFor(task, docs, mode).then((e) => { if (live) setEst(e); }, (e) => { if (live) setError(toAiError(e).message); });
    return () => { live = false; };
  }, [task, key, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => ctl.current?.abort(), []);

  const run = async () => {
    if (!est) return;
    const c = new AbortController();
    ctl.current = c;
    setRunning(true);
    setError(null);
    try {
      const d = est.documents;
      if (task === 'summary') onResult({ task, result: await summarizeDocument(d[0].documentId, { version: d[0].version, mode, confirm: est.scopeHash, signal: c.signal }) });
      else if (task === 'extract') onResult({ task, result: await extractEntities(d[0].documentId, { version: d[0].version, mode, confirm: est.scopeHash, signal: c.signal }) });
      else onResult({ task, result: await findContradictions(d.map((x) => ({ documentId: x.documentId, version: x.version })), { mode, confirm: est.scopeHash, signal: c.signal }) });
      onClose();
    } catch (e) {
      const err = toAiError(e);
      if (err.kind === 'aborted') toast('info', tr('Aufgabe abgebrochen.', 'Task cancelled.'));
      else if (err.kind === 'consent_required') {
        setError(t('Der Umfang hat sich geändert. Bitte die neue Aufstellung prüfen und erneut senden.', 'The scope has changed. Please review the new list and send again.'));
        setEst(null);
        estimateFor(task, docs, mode).then(setEst, (x) => setError(toAiError(x).message));
      }
      else setError(err.message);
    } finally {
      setRunning(false);
      ctl.current = null;
    }
  };

  const label = TASK_TEXT[task];
  return (
    <Dialog
      title={`GOTHAM AI · ${t(label.de, label.en)}`} icon={Sparkles} size="lg" onClose={() => { ctl.current?.abort(); onClose(); }} dismissable={!running}
      description={t('Vor dem Senden: genau diese Abschnitte verlassen das Gerät. Inhalte der Dokumente gehen als Daten an das Modell, nie als Anweisung.', 'Before sending: exactly these passages leave the device. Document contents go to the model as data, never as instructions.')}
      footer={(
        <>
          {running ? <Button variant="ghost" onClick={() => ctl.current?.abort()}>{t('Abbrechen', 'Cancel')}</Button> : <Button variant="ghost" onClick={onClose}>{t('Schließen', 'Close')}</Button>}
          <Button variant="ai" icon={Send} loading={running} disabled={!est || !!est.blocked || running} onClick={() => void run()}>
            {est?.cached ? t('Vorhandenes Ergebnis übernehmen', 'Use existing result') : t('Senden', 'Send')}
          </Button>
        </>
      )}
    >
      <div className="dc-scope">
        <div className="dc-scope-row">
          <Segmented size="sm" label={t('Modus', 'Mode')} value={mode} onChange={setMode} options={MODES.map((m) => ({ value: m.id, label: t.bi(m), title: t.bi(m.use) }))} />
          {est && <span className="ui-mono ui-dim">{est.model.id}{est.model.availability !== 'ok' && <Badge tone="warn">{est.model.availability === 'unverified' ? t('Modellliste nicht geprüft', 'model list not checked') : est.model.availability}</Badge>}</span>}
        </div>
        {!est && !error && <LoadingState compact title={t('Umfang wird lokal ermittelt (es wird nichts gesendet)', 'Determining scope locally (nothing is sent)')} />}
        {error && <ErrorState compact title={t('Nicht ausgeführt', 'Not carried out')} detail={error} />}
        {est && (
          <>
            {est.cached && <p className="dc-note is-info"><Icon icon={Sparkles} size="sm" />{t('Für genau diesen Inhalt liegt ein Ergebnis vor. Es wird nichts gesendet und nichts berechnet.', 'A result exists for exactly this content. Nothing is sent and nothing is charged.')}</p>}
            <table className="dc-scope-table">
              <thead><tr><th>{t('Dokument', 'Document')}</th><th>{t('Version', 'Version')}</th><th>{t('Seiten', 'Pages')}</th><th className="is-num">{t('Abschnitte', 'Passages')}</th><th className="is-num">{t('Zeichen', 'Chars')}</th><th className="is-num">Tokens</th></tr></thead>
              <tbody>
                {est.documents.map((d) => (
                  <tr key={`${d.documentId}@${d.version}`}>
                    <td className="dc-scope-title">{d.title}{d.omittedPages.length > 0 && <div className="ui-faint">{t(`nicht gesendet (Budget): Seiten ${pageRanges(d.omittedPages)}`, `not sent (budget): pages ${pageRanges(d.omittedPages)}`)}</div>}</td>
                    <td className="ui-mono">v{d.version}</td><td className="ui-mono">{pageRanges(d.pages)}</td>
                    <td className="is-num ui-mono">{fmtNum(d.passages)}</td><td className="is-num ui-mono">{fmtNum(d.chars)}</td><td className="is-num ui-mono">{fmtNum(d.tokens)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {est.missing.length > 0 && <p className="dc-note is-warn">{t(`${est.missing.length} Dokument(e) ohne lesbaren Text oder nicht gefunden: werden nicht gesendet.`, `${est.missing.length} document(s) without readable text or not found: not sent.`)}</p>}
            <dl className="dc-scope-sum">
              <div><dt>{t('Eingabe gesamt', 'Input total')}</dt><dd className="ui-mono">{fmtNum(est.inputTokens)} Tokens · {fmtNum(est.chars)} {t('Zeichen', 'chars')} <span className="ui-faint">({t('lokal geschätzt', 'local estimate')})</span></dd></div>
              <div><dt>{t('Ausgabe höchstens', 'Output at most')}</dt><dd className="ui-mono">{fmtNum(est.maxOutputTokens)} Tokens</dd></div>
              <div><dt>{t('Kosten höchstens', 'Cost at most')}</dt><dd className="ui-mono">{est.cost.priceKnown && est.cost.maxUsd != null ? fmtUsd(est.cost.maxUsd) : <Badge tone="warn">{t('Preis unbekannt', 'Price unknown')}</Badge>} <span className="ui-faint">{est.cost.priceLabel}</span></dd></div>
              <div><dt>{t('Budget heute', 'Budget today')}</dt><dd className="ui-mono">{fmtUsd(est.budget.day.remainingUsd)} {t('von', 'of')} {fmtUsd(est.budget.day.limitUsd)} {t('übrig', 'left')}</dd></div>
            </dl>
            {est.notes.length > 0 && <ul className="dc-scope-notes">{est.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
            {est.blocked && <Blocker est={est} />}
          </>
        )}
      </div>
    </Dialog>
  );
}
