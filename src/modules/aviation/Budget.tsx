/**
 * Aktualisierungsmodus (ECO bis CUSTOM) mit Intervall und geschätzter Betriebsdauer je Modus, dazu das verbleibende
 * Tagesbudget. Die Zahlen kommen aus `useBudget` (echte Antwort-Header des Anbieters haben dort Vorrang vor der eigenen Zählung).
 */
import { useEffect, useState } from 'react';
import { useT } from '@/core/i18n';
import { fmtNum, fmtUtc } from '@/core/format';
import { cx, NumberInput, Tooltip, useNow } from '@/ui';
import { durationText } from './inspector';
import { budget as readBudget, MAX_INTERVAL_SEC, MIN_INTERVAL_SEC, PROVIDER_NAME, setMode, useBudget, type AviationMode, type BudgetInfo } from './logic';
import { chooseMode } from './state';

const SHORT: Record<AviationMode, string> = { eco: 'ECO', balanced: 'BALANCED', live: 'LIVE', high: 'HIGH FREQ', custom: 'CUSTOM' };

/** Anteil des verbrauchten Tagesbudgets als Balken mit Zahlen */
export function BudgetBar({ budget, compact }: { budget: BudgetInfo; compact?: boolean }) {
  const t = useT();
  const now = useNow(30_000);
  const { limit, remaining, used } = budget;
  const share = limit && remaining != null ? Math.max(0, Math.min(1, remaining / limit)) : null;
  const tone = budget.exhausted ? 'is-critical' : share != null && share < 0.15 ? 'is-warn' : '';
  const reset = budget.resetsAt ? `${fmtUtc(budget.resetsAt, false)} UTC` : null;
  // Ob heute schon Kontingent-Header kamen, merkt die Logik erst nach dem Abruf; deshalb hier frisch gelesen
  const fromHeader = budget.fromHeader || readBudget(budget.costPerRequest).fromHeader;
  const basis = fromHeader
    ? t('Zahlen aus den Antwort-Headern des Anbieters', 'Figures from the provider’s response headers')
    : t('Eigene Zählung der App (der Anbieter hat heute noch keine Kontingent-Header geschickt)', 'Counted by the app (the provider has not sent quota headers today)');
  return (
    <div className={cx('av-budget', tone, compact && 'is-compact')} data-av="budget">
      <span className="av-budget-label">{t('Tagesbudget', 'Daily budget')}</span>
      <span
        className="av-budget-track" role="meter" aria-label={t('Verbleibendes Tagesbudget', 'Remaining daily budget')}
        aria-valuemin={0} aria-valuemax={limit ?? 0} aria-valuenow={remaining ?? 0}
      >
        <i style={{ width: `${(share ?? 0) * 100}%` }} />
      </span>
      {limit == null || remaining == null
        ? <span className="av-budget-num">{t('kein Kontingent bekannt', 'no quota known')}</span>
        : (
          <Tooltip content={`${basis}. ${t(`Heute verbraucht: ${fmtNum(used)}`, `Used today: ${fmtNum(used)}`)}${budget.costPerRequest > 1 ? ` · ${t(`${budget.costPerRequest} Einheiten je Abruf`, `${budget.costPerRequest} units per request`)}` : ''}`}>
            <span className="av-budget-num" tabIndex={0} data-av="budget-num"><b>{fmtNum(remaining)}</b> / {fmtNum(limit)} {t('Abrufe übrig', 'requests left')}</span>
          </Tooltip>
        )}
      {!compact && reset && (
        <span className="av-budget-reset">
          {t('Reset', 'Reset')} {reset}{budget.resetsAt && budget.resetsAt > now ? ` · ${t('in', 'in')} ${durationText((budget.resetsAt - now) / 1000, t.locale !== 'de-DE')}` : ''}
          {' · '}<span data-av="budget-basis">{fromHeader ? t('laut Anbieter', 'per provider') : t('eigene Zählung', 'own count')}</span>
        </span>
      )}
    </div>
  );
}

/** Fünf Modi nebeneinander: Name, Intervall, Betriebsdauer mit dem Restbudget */
export function ModePicker() {
  const t = useT();
  const budget = useBudget();
  const en = t.locale !== 'de-DE';
  const custom = budget.modes.find((m) => m.mode === 'custom');
  const [draft, setDraft] = useState<number | null>(custom?.intervalSec ?? 60);
  useEffect(() => { setDraft(custom?.intervalSec ?? 60); }, [custom?.intervalSec]);
  const pick = (mode: AviationMode) => { if (mode !== budget.mode) chooseMode(mode, mode === 'custom' ? draft ?? undefined : undefined); };
  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = budget.modes[(i + step + budget.modes.length) % budget.modes.length];
    pick(next.mode);
    (e.currentTarget.parentElement?.children[(i + step + budget.modes.length) % budget.modes.length] as HTMLElement | undefined)?.focus();
  };
  const active = budget.modes.find((m) => m.mode === budget.mode);
  return (
    <div className="av-modes" data-av="modes">
      <div className="av-modes-head">
        <span className="ui-caps">{t('Aktualisierung', 'Refresh')}</span>
        <span className="av-modes-now" data-av="interval">
          {t('alle', 'every')} <b>{active ? durationText(active.intervalSec, en) : '–'}</b> · {PROVIDER_NAME[budget.provider]}
          {budget.pausedUntil ? <em> · {t('Pause bis', 'paused until')} {fmtUtc(budget.pausedUntil, false)} UTC</em> : null}
        </span>
        <span className="ui-spacer" />
        {budget.recommended && !budget.exhausted && (
          budget.modes.find((m) => m.mode === budget.recommended)?.lastsUntilReset
            ? (
              <Tooltip content={t('Schnellster fester Modus, dessen Restbudget bis zum Zurücksetzen reicht', 'Fastest fixed mode whose remaining budget lasts until the reset')}>
                <span className="av-modes-rec" tabIndex={0}>{t('reicht bis Reset:', 'lasts until reset:')} <b>{SHORT[budget.recommended]}</b></span>
              </Tooltip>
            )
            : <span className="av-modes-rec is-short">{t('kein fester Modus reicht bis zum Reset', 'no fixed mode lasts until the reset')}</span>
        )}
      </div>
      <div className="av-mode-row" role="radiogroup" aria-label={t('Aktualisierungsmodus', 'Refresh mode')}>
        {budget.modes.map((m, i) => {
          const on = m.mode === budget.mode;
          const runtime = m.runtimeLeftSec == null ? t('unbegrenzt', 'unlimited') : durationText(m.runtimeLeftSec, en);
          const full = m.fullBudgetSec == null ? null : durationText(m.fullBudgetSec, en);
          const tip = [
            m.label, t(`Abruf alle ${durationText(m.intervalSec, en)}`, `request every ${durationText(m.intervalSec, en)}`),
            t(`Restbudget reicht ${runtime}`, `remaining budget lasts ${runtime}`),
            full ? t(`volles Tagesbudget: ${full}`, `full daily budget: ${full}`) : null,
            m.lastsUntilReset == null ? null : m.lastsUntilReset ? t('reicht bis zum Zurücksetzen', 'lasts until the reset') : t('reicht nicht bis zum Zurücksetzen', 'does not last until the reset'),
          ].filter(Boolean).join(' · ');
          return (
            <Tooltip key={m.mode} content={tip} placement="top">
              <button
                type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} data-mode={m.mode}
                className={cx('av-mode', on && 'is-on', m.lastsUntilReset === false && 'is-short', m.runtimeLeftSec === 0 && 'is-empty')}
                onClick={() => pick(m.mode)} onKeyDown={(e) => onKeyDown(e, i)}
              >
                <span className="av-mode-name">{SHORT[m.mode]}</span>
                <span className="av-mode-int">{durationText(m.intervalSec, en)}</span>
                <span className="av-mode-run" data-av="runtime">{runtime}</span>
              </button>
            </Tooltip>
          );
        })}
      </div>
      <div className="av-modes-foot">
        <span className="av-modes-legend">{t('Zeile 2: Intervall · Zeile 3: Betriebsdauer mit dem Restbudget', 'Row 2: interval · row 3: runtime on the remaining budget')}</span>
        {budget.military.active && budget.military.shared && (
          <Tooltip content={t('Die Ebene „Militärluftfahrt“ ruft weltweit im eigenen Intervall ab, aus demselben Tageskontingent; die Betriebsdauern oben rechnen das schon ein.', 'The “Military aviation” layer requests worldwide at its own interval from the same daily quota; the runtimes above already include it.')}>
            <span className="av-modes-mil" data-av="military-budget" tabIndex={0}>
              {t(`inkl. Militärabruf alle ${durationText(budget.military.intervalSec, en)} (${fmtNum(budget.military.requestsPerHour)}/h)`, `incl. military request every ${durationText(budget.military.intervalSec, en)} (${fmtNum(budget.military.requestsPerHour)}/h)`)}
            </span>
          </Tooltip>
        )}
        {budget.mode === 'custom' && (
          <label className="av-custom">
            <span>{t('Eigenes Intervall', 'Custom interval')}</span>
            <NumberInput
              value={draft} min={MIN_INTERVAL_SEC} max={MAX_INTERVAL_SEC} step={5} unit="s" aria-label={t('Eigenes Intervall in Sekunden', 'Custom interval in seconds')}
              onChange={(v) => { setDraft(v); if (v != null && v >= MIN_INTERVAL_SEC && v <= MAX_INTERVAL_SEC) setMode('custom', v); }}
            />
          </label>
        )}
      </div>
      <BudgetBar budget={budget} />
    </div>
  );
}
