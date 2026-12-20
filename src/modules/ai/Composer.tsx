/**
 * Eingabe einer Frage: Kontext-Chips (aktiver Fall, Auswahl, Übergaben), Modus, Senden über den Umfangsdialog, Abbrechen,
 * Schnellaktionen. Enter sendet, Umschalt+Enter macht eine neue Zeile.
 */
import { useEffect, useRef } from 'react';
import { Globe, Send, CircleStop, Zap } from 'lucide-react';
import { useT } from '@/core/i18n';
import { Button, cx, ErrorState, Icon, MenuButton, type IconType } from '@/ui';
import type { MenuItem } from '@/core/store';
import { abort, type ChatState } from './logic';
import { ask } from './actions';
import { Chips, ModePicker } from './parts';
import { removeChip, useAiUi, useContextChips, type ContextChip } from './state';
import { quickActions } from './quick';

export function Composer({ state, compact, disabled, disabledReason }: { state: ChatState; compact?: boolean; disabled?: boolean; disabledReason?: string }) {
  const t = useT();
  const draft = useAiUi((s) => s.draft);
  const mode = useAiUi((s) => s.mode);
  const convId = useAiUi((s) => s.convId);
  const preparing = useAiUi((s) => s.preparing);
  const composeError = useAiUi((s) => s.composeError);
  const focusTick = useAiUi((s) => s.focusTick);
  const pendingAsk = useAiUi((s) => s.pendingAsk);
  const { chips, caseId } = useContextChips();
  const field = useRef<HTMLTextAreaElement>(null);
  const running = state.status === 'sending' || state.status === 'retrying' || state.status === 'awaiting_confirmation';

  useEffect(() => { if (focusTick) field.current?.focus(); }, [focusTick]);

  /** `web`: Umfangsdialog mit vorbelegter Websuche öffnen; gesendet wird auch dann erst nach Bestätigung */
  const submit = (web = false) => {
    const prompt = useAiUi.getState().draft.trim();
    if (!prompt || running || preparing || disabled) return;
    void ask({ convId, prompt, ctx: chips.map(({ origin: _o, ...r }) => r), mode, caseId, toolAccess: toolOf(useAiUi.getState().toolChoice), ...(web ? { webSearch: true } : {}) });
  };
  // `ai:ask` mit Senden: erst hier sind Kontext und Fall bekannt; gesendet wird trotzdem nur nach dem Umfangsdialog
  const handled = useRef(pendingAsk);
  useEffect(() => {
    if (pendingAsk === handled.current) return;
    handled.current = pendingAsk;
    if (useAiUi.getState().scope) return;
    submit();
  }, [pendingAsk]); // eslint-disable-line react-hooks/exhaustive-deps

  const actions: MenuItem[] = quickActions(chips).map((q) => ({
    label: q.label, icon: q.icon, disabled: !!q.disabledReason,
    run: () => { q.run ? q.run() : useAiUi.setState((s) => ({ draft: q.prompt ?? '', focusTick: s.focusTick + 1 })); },
  }));

  return (
    <div className={cx('ai-compose', compact && 'is-compact')}>
      <Chips chips={chips} onRemove={(c: ContextChip) => removeChip(c)} empty={<span className="ai-chips-empty">{t('Kein Kontext: aktiver Fall, ausgewählte Objekte und Dokumente erscheinen hier.', 'No context: the active case, selected objects and documents appear here.')}</span>} />
      {composeError && <ErrorState compact title={t('Nicht gesendet', 'Not sent')} detail={composeError} actions={<Button size="sm" variant="ghost" onClick={() => useAiUi.setState({ composeError: null })}>{t('Schließen', 'Dismiss')}</Button>} />}
      <div className="ai-compose-box">
        <textarea
          ref={field} className="ai-compose-input" rows={compact ? 2 : 3} value={draft} maxLength={20000}
          placeholder={disabled ? disabledReason : t('Frage an GOTHAM AI … (Enter senden, Umschalt+Enter neue Zeile)', 'Ask GOTHAM AI … (Enter to send, Shift+Enter for a new line)')}
          aria-label={t('Frage an GOTHAM AI', 'Question to GOTHAM AI')} spellCheck
          onChange={(e) => useAiUi.setState({ draft: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
          }}
        />
        <div className="ai-compose-bar">
          <ModePicker />
          <MenuButton size="sm" icon={Zap} iconOnly={compact} label={t('Schnellaktionen', 'Quick actions')} items={actions} placement="top-start" />
          <span className="ui-spacer" />
          {draft.length > 15000 && <span className="ai-compose-count ui-mono">{draft.length}/20000</span>}
          {running ? (
            <Button size="sm" icon={CircleStop} onClick={() => abort(state.convId)}>{t('Abbrechen', 'Cancel')}</Button>
          ) : (
            <>
              <Button
                size="sm" icon={Globe} className="ai-compose-web" disabled={!draft.trim() || !!disabled || preparing}
                aria-label={compact ? t('Mit Websuche fragen', 'Ask with web search') : undefined}
                tooltip={disabled ? disabledReason : t('Mit Websuche fragen: öffnet den Umfangsdialog mit vorbelegter Websuche (kostenpflichtig, gilt nur für diese Frage)', 'Ask with web search: opens the scope dialog with web search preselected (paid, for this question only)')}
                onClick={() => submit(true)}
              >
                {compact ? null : t('Websuche', 'Web search')}
              </Button>
              <Button
                size="sm" variant="ai" icon={Send} loading={preparing} disabled={!draft.trim() || !!disabled}
                tooltip={disabled ? disabledReason : t('Umfang prüfen und senden (ohne Websuche)', 'Check scope and send (without web search)')} onClick={() => submit()}
              >
                {t('Senden', 'Send')}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const toolOf = (c: ReturnType<typeof useAiUi.getState>['toolChoice']) => (c === 'auto' ? undefined : c);

export interface QuickAction { id: string; label: string; icon: IconType; prompt?: string; run?: () => void; disabledReason?: string }

export function QuickList({ chips, onPick }: { chips: ContextChip[]; onPick?: () => void }) {
  const t = useT();
  return (
    <ul className="ai-quick">
      {quickActions(chips).map((q) => (
        <li key={q.id}>
          <Button
            size="sm" variant="ghost" icon={q.icon} disabled={!!q.disabledReason} tooltip={q.disabledReason ?? q.prompt}
            onClick={() => { if (q.run) q.run(); else useAiUi.setState((s) => ({ draft: q.prompt ?? '', focusTick: s.focusTick + 1 })); onPick?.(); }}
          >
            {q.label}
          </Button>
        </li>
      ))}
      <li className="ai-quick-note"><Icon icon={Zap} size="sm" />{t('Schnellaktionen füllen nur die Eingabe. Gesendet wird erst nach deiner Bestätigung.', 'Quick actions only fill in the question. Nothing is sent before you confirm.')}</li>
    </ul>
  );
}
