/**
 * Arbeitsbereich GOTHAM AI (Anforderung 23.3): links die Analysehistorie, in der Mitte die Unterhaltung, rechts Kontext,
 * Schnellaktionen, Kosten und Modelle. Weitere Reiter: Vorschlagsprüfung (`ai_proposals`) und Verbrauch mit Modellen,
 * Preisen und Budget.
 */
import './ai.css';
import { lazy, Suspense, useEffect, useState } from 'react';
import { BadgeDollarSign, ClipboardCheck, KeyRound, MessagesSquare, RotateCcw } from 'lucide-react';
import { registerExporter } from '@/core/actions';
import { bus } from '@/core/bus';
import { fmtNum, fmtUsd } from '@/core/format';
import { tr, useT } from '@/core/i18n';
import { saveText } from '@/core/export';
import { toast, useUi } from '@/core/store';
import { Button, LoadingState, Split, Tabs } from '@/ui';
import { listProposals, MODES, useChat, useChats } from './logic';
import { AiDialogs, ChatPane } from './ChatPane';
import { QuickList } from './Composer';
import { HistoryColumn } from './History';
import { BudgetMeters, Chips, ModelTag, usdOrUnknown } from './parts';
import { webSearchCount } from './present';
import { clearExcluded, removeChip, showKeyDialog, useAccess, useAiUi, useContextChips, type AiTab } from './state';

const Proposals = lazy(() => import('./Proposals'));
const Usage = lazy(() => import('./Usage'));

function SideColumn() {
  const t = useT();
  const { chips } = useContextChips();
  const excluded = useAiUi((s) => s.excluded);
  const convId = useAiUi((s) => s.convId);
  const { state } = useChat(convId);
  const access = useAccess();
  return (
    <aside className="ai-side" aria-label={t('Kontext und Kosten', 'Context and cost')}>
      <section className="ai-side-sec">
        <header className="ai-col-head">
          <h3>{t('Kontext', 'Context')}</h3>
          <span className="ai-col-count">{chips.length}</span>
          <span className="ui-spacer" />
          {excluded.length > 0 && <Button size="sm" variant="ghost" icon={RotateCcw} onClick={clearExcluded} tooltip={t('Entfernte Verweise der Auswahl wieder aufnehmen', 'Restore removed references from the selection')}>{t('Zurück', 'Restore')}</Button>}
        </header>
        <Chips chips={chips} onRemove={removeChip} empty={<span className="ai-chips-empty">{t('Aktiver Fall, ausgewählte Objekte, Dokumente und Meldungen erscheinen hier und gehen nur nach Bestätigung des Umfangs mit.', 'The active case and selected objects, documents and reports appear here and are only included after you confirm the scope.')}</span>} />
      </section>
      <section className="ai-side-sec">
        <header className="ai-col-head"><h3>{t('Schnellaktionen', 'Quick actions')}</h3></header>
        <QuickList chips={chips} />
      </section>
      <section className="ai-side-sec">
        <header className="ai-col-head"><h3>{t('Kosten', 'Cost')}</h3></header>
        <BudgetMeters />
        {state.totals.requests > 0 && (
          <p className="ai-note">
            {t('Diese Unterhaltung', 'This conversation')}: <b className="ui-mono">{fmtUsd(state.totals.costUsd)}</b> · {fmtNum(state.totals.requests)} {t('Aufrufe', 'requests')} · {fmtNum(state.totals.inputTokens)} / {fmtNum(state.totals.outputTokens)} {t('Tokens ein/aus', 'tokens in/out')}
            {state.totals.webSearches > 0 && ` · ${webSearchCount(state.totals.webSearches)}`}
            {state.totals.unpriced > 0 && ` · ${state.totals.unpriced} ${usdOrUnknown(null)}`}
          </p>
        )}
      </section>
      <section className="ai-side-sec">
        <header className="ai-col-head">
          <h3>{t('Modelle', 'Models')}</h3>
          <span className="ui-spacer" />
          {access.state !== 'loading' && (
            <Button size="sm" variant="ghost" icon={KeyRound} onClick={() => showKeyDialog(true)}>
              {access.keyPresent ? `…${access.hint ?? '····'}` : t('Schlüssel', 'Key')}
            </Button>
          )}
        </header>
        <dl className="ai-modes">
          {MODES.map((m) => (
            <div key={m.id}>
              <dt>{m.id === 'deep' ? 'DEEP' : t.bi(m)}</dt>
              <dd><ModelTag mode={m.id} /></dd>
            </div>
          ))}
        </dl>
      </section>
    </aside>
  );
}

function usePendingCount(): number | null {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => listProposals({ status: 'pending', limit: 5000 }).then((l) => { if (live) setN(l.length); }, () => { if (live) setN(null); });
    void load();
    const off = bus.on('data:changed', ({ table }) => { if (table === 'ai_proposals' || table === '*') void load(); });
    return () => { live = false; off(); };
  }, []);
  return n;
}

/** Markdown-Export der aktiven Unterhaltung (Strg+E): Fragen, Antworten als KI-Text gekennzeichnet, Quellenverweise. */
async function exportConversation(): Promise<void> {
  const convId = useAiUi.getState().convId;
  const st = convId ? useChats.getState().byId[convId] : null;
  if (!st || !st.messages.length) return void toast('info', tr('Keine Unterhaltung geöffnet.', 'No conversation open.'));
  const lines = [`# ${st.title}`, '', `GOTHAM AI · Modus ${st.mode} · ${st.model ?? ''}`, ''];
  for (const m of st.messages) {
    if (m.kind === 'tool_results') continue;
    if (m.role === 'user') lines.push(`## Frage (${new Date(m.at).toISOString()})`, '', m.text, '');
    else {
      lines.push(`## KI-Antwort (${new Date(m.at).toISOString()}, ${m.usage?.model ?? 'Modell unbekannt'})`, '', '> KI-Text. Nur als „belegt“ markierte Verweise sind geprüfte Fundstellen.', '', m.text, '');
      for (const c of m.toolCalls ?? []) lines.push(`- Werkzeug ${c.name}: ${c.status}${c.note ? ` (${c.note})` : ''}`);
      for (const s of m.sources ?? []) lines.push(`[${s.n}] ${s.verified ? 'belegt' : 'UNBELEGT'}: ${s.documentTitle ?? 'unbekannt'}${s.version != null ? `, Version ${s.version}` : ''}${s.page != null ? `, Seite ${s.page}` : ''}${s.startChar != null ? `, Zeichen ${s.startChar}–${s.endChar}` : ''} – „${s.quote}“`);
      lines.push('');
    }
  }
  await saveText(`GOTHAM-AI ${st.title}.md`, lines.join('\n'));
}

export default function AiView() {
  const t = useT();
  const tab = useAiUi((s) => s.tab);
  const sizes = useUi((s) => s.panels.sizes);
  const pending = usePendingCount();
  useEffect(() => registerExporter('ai', { formats: [{ id: 'md', de: 'Unterhaltung als Markdown', en: 'Conversation as Markdown' }], run: () => exportConversation() }), []);
  const tabs = [
    { id: 'chat', label: t('Unterhaltung', 'Conversation'), icon: MessagesSquare },
    { id: 'proposals', label: t('Vorschläge prüfen', 'Review proposals'), icon: ClipboardCheck, count: pending ?? undefined },
    { id: 'usage', label: t('Verbrauch und Modelle', 'Usage and models'), icon: BadgeDollarSign },
  ];
  return (
    <div className="ai-view" data-ai-view={tab}>
      <div className="ai-view-bar">
        <Tabs variant="line" label="GOTHAM AI" items={tabs} value={tab} onChange={(id) => useAiUi.setState({ tab: id as AiTab })} panelId="ai-view" />
        <span className="ui-spacer" />
        <div className="ai-view-meters"><BudgetMeters compact /></div>
      </div>
      <div className="ai-view-main" role="tabpanel" id={`ai-view-${tab}`}>
        {tab === 'chat' && (
          <Split
            direction="row" sizes={sizes}
            onSizes={(next) => useUi.getState().setPanels({ sizes: { ...useUi.getState().panels.sizes, ...next } })}
            items={[
              { id: 'ai/history', min: 220, share: 21, node: <HistoryColumn /> },
              { id: 'ai/chat', min: 420, share: 55, node: <div className="ai-center"><ChatPane /></div> },
              { id: 'ai/side', min: 240, share: 24, node: <SideColumn /> },
            ]}
          />
        )}
        {tab !== 'chat' && (
          <Suspense fallback={<LoadingState />}>
            {tab === 'proposals' ? <Proposals /> : <Usage />}
          </Suspense>
        )}
      </div>
      <AiDialogs />
    </div>
  );
}
