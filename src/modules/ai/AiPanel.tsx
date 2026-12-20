/**
 * Seitenpanel `ai` (Strg+Umschalt+A, Anforderung 23.3): jederzeit erreichbar neben jeder Ansicht. Kopfzeile mit
 * Analysehistorie, neuer Unterhaltung und Wechsel in den Arbeitsbereich; darunter Modell, Kosten heute/Monat, Verlauf und Eingabe.
 */
import './ai.css';
import { LayoutPanelLeft, MessageSquarePlus } from 'lucide-react';
import { fmtUsd } from '@/core/format';
import { useT } from '@/core/i18n';
import { openView } from '@/core/store';
import { HeaderSlot, usePanelFrame } from '@/shell/slots';
import { IconButton, Tooltip } from '@/ui';
import { useChat } from './logic';
import { AiDialogs, ChatPane } from './ChatPane';
import { HistoryMenu } from './History';
import { ModelTag, useBudgetLive } from './parts';
import { newConversation, useAiUi } from './state';

export default function AiPanel() {
  const t = useT();
  const convId = useAiUi((s) => s.convId);
  const mode = useAiUi((s) => s.mode);
  const { state } = useChat(convId);
  const { state: budget } = useBudgetLive();
  const running = state.status === 'sending' || state.status === 'retrying';
  usePanelFrame({ live: running });
  return (
    <div className="ai-panel">
      <HeaderSlot>
        <HistoryMenu />
        <IconButton size="sm" icon={MessageSquarePlus} label={t('Neue Unterhaltung', 'New conversation')} onClick={newConversation} />
        <IconButton size="sm" icon={LayoutPanelLeft} label={t('Im Arbeitsbereich öffnen', 'Open in workspace')} onClick={() => openView('ai')} />
      </HeaderSlot>
      <div className="ai-panel-bar">
        <span className="ai-panel-title ui-truncate" title={state.title || undefined}>{convId ? state.title || t('Unterhaltung', 'Conversation') : t('Neue Unterhaltung', 'New conversation')}</span>
        {state.totals.requests > 0 && (
          <Tooltip content={t('Kosten dieser Unterhaltung', 'Cost of this conversation')}>
            <span className="ai-panel-cost ui-mono" tabIndex={0}>{fmtUsd(state.totals.costUsd)}{state.totals.unpriced ? '+?' : ''}</span>
          </Tooltip>
        )}
      </div>
      <div className="ai-panel-bar is-meta">
        <ModelTag mode={mode} />
        <span className="ui-spacer" />
        {budget && (
          <Tooltip content={t(`Heute ${fmtUsd(budget.day.spentUsd)} von ${fmtUsd(budget.day.limitUsd)}, Monat ${fmtUsd(budget.month.spentUsd)} von ${fmtUsd(budget.month.limitUsd)}`, `Today ${fmtUsd(budget.day.spentUsd)} of ${fmtUsd(budget.day.limitUsd)}, month ${fmtUsd(budget.month.spentUsd)} of ${fmtUsd(budget.month.limitUsd)}`)}>
            <span className="ai-panel-budget ui-mono" tabIndex={0}>{t('HEUTE', 'TODAY')} {fmtUsd(budget.day.spentUsd)}/{fmtUsd(budget.day.limitUsd)} · {t('MONAT', 'MONTH')} {fmtUsd(budget.month.spentUsd)}</span>
          </Tooltip>
        )}
      </div>
      <ChatPane compact />
      <AiDialogs />
    </div>
  );
}
