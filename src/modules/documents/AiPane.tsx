/**
 * Reiter „KI“ eines Dokuments: gespeicherte KI-Zusammenfassung (als KI-Text gekennzeichnet), Aufgaben mit Umfangsdialog,
 * Ergebnisse dieser Sitzung (Extraktion, Widersprüche) mit geprüften und unbelegten Zitaten. Übersetzung und freie Fragen
 * gehen über `askAi`: Das KI-Panel zeigt den Umfang, gesendet wird erst nach Bestätigung dort.
 */
import { useMemo, useState } from 'react';
import { create } from 'zustand';
import { Bot, CircleAlert, CircleCheck, FileStack, Languages, Sparkles } from 'lucide-react';
import { askAi } from '@/core/actions';
import { fmtDateTime, fmtNum, fmtUsd } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { openView, openWindow } from '@/core/store';
import { Badge, Button, cx, Icon, Select } from '@/ui';
import { ASPECT_LABEL, type QuoteLocation } from '@/modules/ai/logic';
import { AiTaskDialog, TASK_TEXT, type DocTask, type TaskDoc, type TaskResult } from './AiTask';
import type { DocRow } from './data';

/** Ergebnisse dieser Sitzung je Dokument */
export const useDocAi = create<Record<string, TaskResult[]>>(() => ({}));
export const rememberAi = (documentIds: string[], r: TaskResult) =>
  useDocAi.setState((s) => Object.fromEntries([...Object.entries(s), ...documentIds.map((id) => [id, [r, ...(s[id] ?? []).filter((x) => x.task !== r.task)].slice(0, 6)])]));

export function translate(row: DocRow, version: number, target: 'de' | 'en') {
  const lang = target === 'de' ? tr('Deutsche', 'German') : tr('Englische', 'English');
  askAi(
    tr(`Übersetze das Dokument „${row.title}“ (Version ${version}) ins ${lang}. Gib zu jedem Abschnitt die Seite an und übersetze nur, was im Dokument steht.`,
      `Translate the document "${row.title}" (version ${version}) into ${lang}. State the page for each section and translate only what the document says.`),
    [{ kind: 'document', id: row.id, label: row.title }],
  );
}

export function askAbout(row: DocRow) {
  askAi('', [{ kind: 'document', id: row.id, label: row.title }]);
}

function Quote({ q, label }: { q: QuoteLocation; label?: string }) {
  const t = useT();
  const open = q.documentId && q.page != null
    ? () => openWindow('evidence', { documentId: q.documentId, version: q.version, page: q.page, startChar: q.startChar, endChar: q.endChar })
    : null;
  return (
    <div className={cx('dc-aiq', q.verified ? 'is-ok' : 'is-unverified')}>
      <div className="dc-aiq-head">
        {label && <span className="ui-caps">{label}</span>}
        {q.verified
          ? <Badge tone="accent" icon={CircleCheck}>{t('wörtlich im Dokument', 'verbatim in the document')}</Badge>
          : <Badge tone="warn" icon={CircleAlert} title={q.problem ?? undefined}>{t('unbelegt', 'unverified')}</Badge>}
        {q.documentTitle && <span className="ui-dim">{q.documentTitle}</span>}
        {q.page != null && (open ? <button type="button" className="ui-link ui-mono" onClick={open}>{t('S.', 'p.')} {q.page}</button> : <span className="ui-mono">{t('S.', 'p.')} {q.page}</span>)}
      </div>
      <blockquote className="ui-selectable">{q.quote}</blockquote>
    </div>
  );
}

export function AiPane({ row, version, others }: { row: DocRow; version: number; others: DocRow[] }) {
  const t = useT();
  const results = useDocAi((s) => s[row.id]) ?? [];
  const [dialog, setDialog] = useState<{ task: DocTask; docs: TaskDoc[] } | null>(null);
  const [partner, setPartner] = useState<string | null>(null);
  const self: TaskDoc = { documentId: row.id, version, title: row.title };
  const partnerOptions = useMemo(() => others.filter((d) => d.id !== row.id).map((d) => ({ value: d.id, label: d.title, description: d.file_name })), [others, row.id]);
  const partnerRow = others.find((d) => d.id === partner) ?? null;
  const summary = results.find((r) => r.task === 'summary');
  const extraction = results.find((r) => r.task === 'extract');
  const contradictions = results.find((r) => r.task === 'contradictions');

  return (
    <div className="dc-ai">
      <section className="dc-group">
        <header><h4>{t('Aufgaben', 'Tasks')}</h4></header>
        <p className="dc-hint">{t('Jede Aufgabe zeigt vor dem Senden genau, welche Seiten und Abschnitte an Claude gehen und was das höchstens kostet. Ergebnisse sind Vorschläge der KI und gelten erst nach Prüfung.', 'Each task shows exactly which pages and passages go to Claude and the maximum cost before sending. Results are AI suggestions and only count after review.')}</p>
        <div className="dc-ai-actions">
          <Button variant="ai" icon={TASK_TEXT.summary.icon} onClick={() => setDialog({ task: 'summary', docs: [self] })}>{t(TASK_TEXT.summary.de, TASK_TEXT.summary.en)}</Button>
          <Button variant="ai" icon={TASK_TEXT.extract.icon} onClick={() => setDialog({ task: 'extract', docs: [self] })}>{t(TASK_TEXT.extract.de, TASK_TEXT.extract.en)}</Button>
          <Button icon={Languages} onClick={() => translate(row, version, 'de')}>{t('Ins Deutsche übersetzen', 'Translate into German')}</Button>
          <Button icon={Languages} onClick={() => translate(row, version, 'en')}>{t('Ins Englische übersetzen', 'Translate into English')}</Button>
          <Button icon={Bot} onClick={() => askAbout(row)}>{t('GOTHAM AI fragen', 'Ask GOTHAM AI')}</Button>
        </div>
        <div className="dc-ai-pair">
          <Select size="sm" label={t('Zweites Dokument', 'Second document')} placeholder={t('Zweites Dokument für den Widerspruchsvergleich', 'Second document for the contradiction check')} options={partnerOptions} value={partner} onChange={setPartner} />
          <Button
            variant="ai" icon={FileStack} disabled={!partnerRow}
            tooltip={partnerRow ? undefined : t('Zuerst ein zweites Dokument wählen', 'Choose a second document first')}
            onClick={() => partnerRow && setDialog({ task: 'contradictions', docs: [self, { documentId: partnerRow.id, version: partnerRow.current_version, title: partnerRow.title }] })}
          >{t(TASK_TEXT.contradictions.de, TASK_TEXT.contradictions.en)}</Button>
        </div>
      </section>

      <section className="dc-group">
        <header><h4>{t('KI-Zusammenfassung', 'AI summary')}</h4></header>
        {summary?.task === 'summary' ? (
          <div className="dc-aibox">
            <div className="dc-aibox-head">
              <Badge tone="ai" icon={Sparkles}>{t('KI-Text, nicht geprüft', 'AI text, not reviewed')}</Badge>
              <span className="ui-mono ui-dim">{summary.result.model} · v{summary.result.version} · {fmtDateTime(summary.result.createdAt)}</span>
              {summary.result.status === 'cached' && <span className="ui-faint">{t('vorhandenes Ergebnis, nichts gesendet', 'existing result, nothing sent')}</span>}
              {summary.result.usage && <span className="ui-mono ui-faint">{summary.result.usage.priceKnown && summary.result.usage.costUsd != null ? fmtUsd(summary.result.usage.costUsd) : t('Preis unbekannt', 'price unknown')}</span>}
            </div>
            <p className="dc-aitext ui-selectable">{summary.result.text}</p>
          </div>
        ) : row.ai_summary ? (
          <div className="dc-aibox">
            <div className="dc-aibox-head"><Badge tone="ai" icon={Sparkles}>{t('KI-Text, nicht geprüft', 'AI text, not reviewed')}</Badge><span className="ui-faint">{t('gespeicherte Zusammenfassung', 'stored summary')}</span></div>
            <p className="dc-aitext ui-selectable">{row.ai_summary}</p>
          </div>
        ) : <p className="dc-none">{t('Keine KI-Zusammenfassung vorhanden.', 'No AI summary yet.')}</p>}
      </section>

      {extraction?.task === 'extract' && (
        <section className="dc-group">
          <header>
            <h4>{t('Extraktion', 'Extraction')}</h4>
            <span className="ui-mono ui-dim">{t(`${fmtNum(extraction.result.proposals.length)} Funde · ${fmtNum(extraction.result.verified)} belegt · ${fmtNum(extraction.result.unverified)} unbelegt · ${fmtNum(extraction.result.created)} neu zur Prüfung`, `${fmtNum(extraction.result.proposals.length)} findings · ${fmtNum(extraction.result.verified)} verified · ${fmtNum(extraction.result.unverified)} unverified · ${fmtNum(extraction.result.created)} new for review`)}</span>
            <span className="ui-spacer" />
            {registry.views.has('ai') && <Button size="sm" onClick={() => openView('ai')}>{t('Zur Vorschlagsprüfung', 'To proposal review')}</Button>}
          </header>
          <ul className="dc-ailist">
            {extraction.result.proposals.map((p) => (
              <li key={p.id}>
                <div className="dc-ailist-head"><Badge tone="ai">{p.category}</Badge><strong>{p.name}</strong>{p.value && <span className="ui-dim">{p.value}</span>}</div>
                <Quote q={p.location} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {contradictions?.task === 'contradictions' && (
        <section className="dc-group">
          <header>
            <h4>{t('Mögliche Widersprüche', 'Possible contradictions')}</h4>
            <span className="ui-mono ui-dim">{t(`${fmtNum(contradictions.result.contradictions.length)} gefunden · ${fmtNum(contradictions.result.created)} neu zur Prüfung`, `${fmtNum(contradictions.result.contradictions.length)} found · ${fmtNum(contradictions.result.created)} new for review`)}</span>
          </header>
          {!contradictions.result.contradictions.length && <p className="dc-none">{t('Die KI hat keinen Widerspruch gemeldet. Das ist kein Beleg dafür, dass es keinen gibt.', 'The AI reported no contradiction. That is no proof that there is none.')}</p>}
          <ul className="dc-ailist">
            {contradictions.result.contradictions.map((c) => (
              <li key={c.id}>
                <div className="dc-ailist-head"><Badge tone="ai">{t.bi(ASPECT_LABEL[c.aspect])}</Badge><strong>{c.summary}</strong>{!c.verified && <Badge tone="warn" icon={CircleAlert}>{t('nicht vollständig belegt', 'not fully verified')}</Badge>}</div>
                <div className="dc-aipair"><Quote q={c.a} label="A" /><Quote q={c.b} label="B" /></div>
                <p className="dc-hint"><Icon icon={Sparkles} size="sm" /> {c.rationale}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {dialog && (
        <AiTaskDialog task={dialog.task} docs={dialog.docs} onClose={() => setDialog(null)} onResult={(r) => rememberAi(dialog.docs.map((d) => d.documentId), r)} />
      )}
    </div>
  );
}
