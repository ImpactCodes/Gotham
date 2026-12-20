/**
 * API Usage: Budgets der KI (Dollar, für Modelle ohne Preis Tokens) mit echtem Verbrauch aus `ai_usage`, dazu die
 * Tageskontingente aller Quellen laut eigener Zählung oder Antwort-Headern (`core/quota.ts`).
 */
import { useMemo } from 'react';
import { BrainCircuit, PlugZap } from 'lucide-react';
import { runCommand } from '@/core/actions';
import { fmtDateTime, fmtNum, fmtUsd } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { openView } from '@/core/store';
import { Badge, Button, ErrorState, LoadingState, Meter } from '@/ui';
import { sumUsage, useBudget, usageHistory } from '@/modules/ai/logic';
import { useSourceList } from '@/modules/datasources/logic';
import { useLoad } from '@/modules/datasources/load';
import { HealthMark } from '@/modules/datasources/present';
import { Group, NumberRow, Stats } from '../parts';

function AiBudget() {
  const t = useT();
  useSetting('ai.budgetDailyUsd');
  useSetting('ai.budgetMonthlyUsd');
  const { state, error, reload } = useBudget();
  if (error) return <div className="set-pad"><ErrorState compact title={t('Verbrauch nicht lesbar', 'Usage not readable')} detail={error} onRetry={reload} /></div>;
  if (!state) return <div className="set-pad"><LoadingState compact /></div>;
  const blocked = { day: t('Tagesbudget erreicht: es wird nichts gesendet.', 'Daily budget reached: nothing is sent.'), month: t('Monatsbudget erreicht: es wird nichts gesendet.', 'Monthly budget reached: nothing is sent.'), day_tokens: t('Tokenbudget des Tages erreicht.', 'Daily token budget reached.'), month_tokens: t('Tokenbudget des Monats erreicht.', 'Monthly token budget reached.') };
  return (
    <div className="set-pad">
      <Meter label={t('Heute', 'Today')} value={state.day.spentUsd} max={state.day.limitUsd} text={`${fmtUsd(state.day.spentUsd)} / ${fmtUsd(state.day.limitUsd)}`} />
      <Meter label={t('Monat', 'Month')} value={state.month.spentUsd} max={state.month.limitUsd} text={`${fmtUsd(state.month.spentUsd)} / ${fmtUsd(state.month.limitUsd)}`} />
      <p className="set-note">
        {t(`${fmtNum(state.day.requests)} Aufrufe heute, ${fmtNum(state.month.requests)} im Monat.`, `${fmtNum(state.day.requests)} requests today, ${fmtNum(state.month.requests)} this month.`)}
        {(state.day.unpricedTokens + state.month.unpricedTokens) > 0 && ` ${t(`Ohne bekannten Preis: ${fmtNum(state.month.unpricedTokens)} Tokens im Monat.`, `Without known price: ${fmtNum(state.month.unpricedTokens)} tokens this month.`)}`}
      </p>
      {state.blocked && <p className="set-note is-warn" role="status">{blocked[state.blocked]}</p>}
    </div>
  );
}

function AiTotals() {
  const t = useT();
  const from = useMemo(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); }, []);
  const rows = useLoad(() => usageHistory({ from, limit: 50_000 }), ['ai_usage']);
  if (rows.error) return <div className="set-pad"><ErrorState compact detail={rows.error} onRetry={rows.reload} /></div>;
  if (!rows.data) return <div className="set-pad"><LoadingState compact /></div>;
  const s = sumUsage(rows.data);
  return (
    <Stats label={t('Verbrauch dieses Monats', 'Usage this month')} items={[
      { label: t('Aufrufe', 'Requests'), value: fmtNum(s.requests) },
      { label: t('Tokens', 'Tokens'), value: fmtNum(s.tokens) },
      { label: t('Kosten', 'Cost'), value: fmtUsd(s.usd) },
      { label: t('Ohne Preis', 'Unpriced'), value: fmtNum(s.unpricedRequests), tone: s.unpricedRequests ? 'warn' : 'muted' },
    ]} />
  );
}

function Quotas() {
  const t = useT();
  const { status, sources, error, reload } = useSourceList();
  if (status === 'error') return <div className="set-pad"><ErrorState compact detail={error?.message} onRetry={reload} /></div>;
  if (status === 'loading') return <div className="set-pad"><LoadingState compact /></div>;
  const list = sources.filter((s) => s.rateLimit.dailyQuota != null || s.rateLimit.usedToday > 0 || s.rateLimit.pausedUntil)
    .sort((a, b) => b.rateLimit.usedToday - a.rateLimit.usedToday || a.name.localeCompare(b.name));
  if (!list.length) return <p className="set-pad set-note">{t('Heute noch kein Abruf verbucht.', 'No request recorded today yet.')}</p>;
  return (
    <div className="set-scroll">
      <table className="set-table">
        <thead><tr><th>{t('Quelle', 'Source')}</th><th>{t('Zustand', 'State')}</th><th className="is-num">{t('Abrufe heute', 'Requests today')}</th><th>{t('Kontingent', 'Quota')}</th><th>{t('Zurückgesetzt', 'Resets')}</th></tr></thead>
        <tbody>
          {list.map((s) => (
            <tr key={s.id}>
              <td>{s.name}</td>
              <td><HealthMark health={s.health} /></td>
              <td className="is-num">{fmtNum(s.rateLimit.usedToday)}</td>
              <td>
                {s.rateLimit.dailyQuota != null
                  ? <Meter hideLabel label={t(`Kontingent ${s.name}`, `Quota ${s.name}`)} value={s.rateLimit.usedToday} max={s.rateLimit.dailyQuota} text={t(`${fmtNum(s.rateLimit.remaining)} von ${fmtNum(s.rateLimit.dailyQuota)} übrig`, `${fmtNum(s.rateLimit.remaining)} of ${fmtNum(s.rateLimit.dailyQuota)} left`)} />
                  : <span className="is-dim">{t('kein bekanntes Kontingent', 'no known quota')}</span>}
                {s.rateLimit.pausedUntil && <Badge tone="warn">{t(`Pause bis ${fmtDateTime(s.rateLimit.pausedUntil)}`, `Paused until ${fmtDateTime(s.rateLimit.pausedUntil)}`)}</Badge>}
              </td>
              <td className="is-mono is-dim">{s.rateLimit.resetsAt ? fmtDateTime(s.rateLimit.resetsAt) : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function UsageSection() {
  const t = useT();
  return (
    <>
      <Group title={t('GOTHAM AI: Budget', 'GOTHAM AI: budget')} note={t('Das Budget sperrt vor dem Senden, wenn eine Anfrage es mit ihrer Obergrenze überschreiten würde. Jede Zeile des Verbrauchs stammt aus den Angaben einer echten Antwort.', 'The budget blocks before sending if a request would exceed it at its upper bound. Every usage row comes from the figures of a real response.')} actions={<Button size="sm" icon={BrainCircuit} onClick={() => runCommand('ai.usage')}>{t('Verbrauchshistorie', 'Usage history')}</Button>}>
        <AiBudget />
        <NumberRow k="ai.budgetDailyUsd" label={t('Tagesbudget', 'Daily budget')} min={0} max={1000} step={0.5} unit="USD" integer={false} hint={t('0 sperrt vollständig.', '0 blocks completely.')} />
        <NumberRow k="ai.budgetMonthlyUsd" label={t('Monatsbudget', 'Monthly budget')} min={0} max={10000} step={1} unit="USD" integer={false} hint={t('0 sperrt vollständig.', '0 blocks completely.')} />
        <NumberRow k="ai.budgetDailyTokens" label={t('Tokenbudget je Tag (Modelle ohne Preis)', 'Token budget per day (unpriced models)')} min={0} max={100_000_000} step={10_000} hint={t('Gilt nur, wenn Modelle ohne bekannten Preis zugelassen sind.', 'Only applies when models without a known price are allowed.')} />
        <NumberRow k="ai.budgetMonthlyTokens" label={t('Tokenbudget je Monat (Modelle ohne Preis)', 'Token budget per month (unpriced models)')} min={0} max={1_000_000_000} step={100_000} />
      </Group>
      <Group title={t('GOTHAM AI: dieser Monat', 'GOTHAM AI: this month')}><AiTotals /></Group>
      <Group title={t('Tageskontingente der Datenquellen', 'Daily quotas of the data sources')} note={t('Melden die Antworten eines Anbieters ein Kontingent (x-ratelimit), gilt dessen Zahl vor der eigenen Zählung.', 'If a provider’s responses report a quota (x-ratelimit), its figure takes precedence over the own count.')} actions={<Button size="sm" icon={PlugZap} onClick={() => openView('sources')}>{t('Quellenmanager', 'Source manager')}</Button>}>
        <Quotas />
      </Group>
    </>
  );
}
