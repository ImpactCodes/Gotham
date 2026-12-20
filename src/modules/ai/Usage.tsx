/**
 * Verbrauch und Modelle (Anforderung 23.1, 23.8, AK 24): Budget heute und im Monat mit Grenzen, Zuweisung der Modelle je
 * Modus gegen die Modellliste der API, Preise (Tabelle oder eigener Eintrag, sonst „Preis unbekannt“), Schalter, die das
 * Senden betreffen, und die Verbrauchshistorie aus `ai_usage` (jede Zeile = ein Aufruf laut `usage` der Antwort).
 */
import { useEffect, useMemo, useState } from 'react';
import { CircleDollarSign, KeyRound, ListRestart, RefreshCw } from 'lucide-react';
import { bus } from '@/core/bus';
import { fmtDateTime, fmtNum, fmtUsd } from '@/core/format';
import { useT } from '@/core/i18n';
import { setSetting, useSetting } from '@/core/settings';
import { toastError } from '@/core/store';
import { Badge, Button, DataTable, Field, NumberInput, Select, Switch, type DataColumn } from '@/ui';
import {
  assignModel, assignment, MODES, PRICE_TABLE_DATE, priceLabel, priceOf, purposeParts, refreshModels, selectableModels, sumUsage, toAiError, usageByDay, usageHistory,
  useModels, type AiMode, type UsageRecord,
} from './logic';
import { BudgetMeters, fmtTok, ModelTag } from './parts';
import { purposeName, webSearchCount } from './present';
import { showKeyDialog, useAccess, useAiUi } from './state';

function useUsage(): { rows: UsageRecord[] | null; error: string | null; reload: () => void } {
  const [rows, setRows] = useState<UsageRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    usageHistory({ limit: 5000 }).then((r) => { if (live) { setRows(r); setError(null); } }, (e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    const off = bus.on('data:changed', ({ table }) => { if (table === 'ai_usage' || table === '*') setTick((n) => n + 1); });
    return () => { live = false; off(); };
  }, [tick]);
  return { rows, error, reload: () => setTick((n) => n + 1) };
}

function ModelRow({ mode }: { mode: AiMode }) {
  const t = useT();
  useSetting(`ai.model.${mode}`);
  useSetting('ai.prices');
  const loadedAt = useModels((s) => s.loadedAt);
  const a = assignment(mode);
  const def = MODES.find((m) => m.id === mode)!;
  const options = loadedAt != null ? selectableModels().map((m) => ({ value: m.id, label: m.name === m.id ? m.id : `${m.name} (${m.id})`, description: m.lifecycle !== 'active' ? m.lifecycle : undefined })) : [];
  const price = priceOf(a.modelId);
  return (
    <tr>
      <th scope="row"><span className="ai-mode-name">{mode === 'deep' ? 'DEEP ANALYSIS' : t.bi(def)}</span><small>{t.bi(def.use)}</small></th>
      <td>
        {options.length ? (
          <Select
            size="sm" label={t(`Modell für ${t.bi(def)}`, `Model for ${t.bi(def)}`)} options={options.some((o) => o.value === a.modelId) ? options : [{ value: a.modelId, label: `${a.modelId} (${t('nicht in der Liste', 'not in the list')})` }, ...options]}
            value={a.modelId} onChange={(id) => { try { assignModel(mode, id); } catch (e) { toastError(t('Nicht zugewiesen', 'Not assigned'), e); } }}
          />
        ) : <ModelTag mode={mode} />}
        {a.isDefault && <small className="ai-note">{t('Vorschlag aus der Referenz', 'Suggestion from the reference')}</small>}
      </td>
      <td>
        <span className={price ? 'ai-price' : 'ai-price is-unknown'}>{priceLabel(price)}</span>
        <Button size="sm" variant="ghost" icon={CircleDollarSign} onClick={() => useAiUi.setState({ priceDialog: a.modelId })}>{t('Preis', 'Price')}</Button>
      </td>
      <td className="ui-mono">{fmtTok(def.maxOutputTokens)}{def.effort ? ` · effort ${def.effort}` : ''}</td>
      <td>{!a.isDefault && <Button size="sm" variant="ghost" icon={ListRestart} onClick={() => assignModel(mode, '')}>{t('Vorschlag', 'Suggestion')}</Button>}</td>
    </tr>
  );
}

export default function Usage() {
  const t = useT();
  const access = useAccess();
  const models = useModels();
  const daily = useSetting('ai.budgetDailyUsd');
  const monthly = useSetting('ai.budgetMonthlyUsd');
  const confirm = useSetting('ai.confirmBeforeSend');
  const offline = useSetting('ai.offline');
  const enabled = useSetting('ai.enabled');
  const caching = useSetting('ai.promptCaching');
  const usage = useUsage();
  const [loading, setLoading] = useState(false);
  const [listMsg, setListMsg] = useState<string | null>(null);
  const loadList = async () => {
    setLoading(true);
    try {
      const list = await refreshModels();
      setListMsg(t(`${list.length} Modelle geladen.`, `${list.length} models loaded.`));
    } catch (e) {
      setListMsg(toAiError(e).message);
    } finally { setLoading(false); }
  };
  const columns = useMemo<DataColumn<UsageRecord>[]>(() => {
    // Geschätzte Werte (Verbrauch nach einem Abbruch, eher zu hoch) tragen „≈“ und einen Hinweis; die Zeile erscheint gestrichelt
    const est = (r: UsageRecord, text: string) => (r.estimated
      ? <span className="ai-usage-est" title={t('geschätzt: Die API hat nach dem Abbruch keinen Verbrauch gemeldet; eher zu hoch angesetzt.', 'estimated: the API reported no usage after the cancellation; rather set too high.')}>≈ {text}</span>
      : text);
    const outcome = (r: UsageRecord) => purposeParts(r.purpose).outcome;
    return [
      { id: 'at', header: t('Zeit', 'Time'), type: 'time', value: (r) => r.at, width: 150 },
      { id: 'model', header: t('Modell', 'Model'), type: 'enum', value: (r) => r.model, mono: true, width: 150 },
      { id: 'purpose', header: t('Zweck', 'Purpose'), type: 'enum', value: (r) => purposeName(purposeParts(r.purpose).base), width: 120 },
      {
        id: 'outcome', header: t('Ausgang', 'Outcome'), type: 'enum', width: 120,
        value: (r) => ({ done: t('beendet', 'finished'), aborted: t('abgebrochen', 'cancelled'), failed: t('fehlgeschlagen', 'failed') })[outcome(r)],
      },
      { id: 'basis', header: t('Werte', 'Values'), type: 'enum', width: 110, value: (r) => (r.estimated ? t('geschätzt', 'estimated') : t('laut API', 'per API')) },
      { id: 'input', header: t('Eingabe', 'Input'), type: 'number', value: (r) => r.input, cell: (r) => est(r, fmtNum(r.input)), width: 90 },
      { id: 'cacheRead', header: t('Cache lesen', 'Cache read'), type: 'number', value: (r) => r.cacheRead, width: 120 },
      { id: 'cacheWrite', header: t('Cache schreiben', 'Cache write'), type: 'number', value: (r) => r.cacheWrite, width: 140 },
      { id: 'output', header: t('Ausgabe', 'Output'), type: 'number', value: (r) => r.output, cell: (r) => est(r, fmtNum(r.output)), width: 90 },
      { id: 'web', header: t('Websuchen', 'Web searches'), type: 'number', value: (r) => r.webSearches, width: 110 },
      {
        id: 'cost', header: t('Kosten', 'Cost'), type: 'number', value: (r) => (r.priceKnown ? r.costUsd : null), width: 120,
        format: (v) => (v == null ? t('Preis unbekannt', 'price unknown') : fmtUsd(v)),
        cell: (r) => (r.priceKnown ? est(r, fmtUsd(r.costUsd)) : t('Preis unbekannt', 'price unknown')),
      },
      { id: 'conv', header: t('Unterhaltung', 'Conversation'), value: (r) => r.conversationId ?? '', mono: true, hidden: true },
      { id: 'raw', header: t('Zweck (gespeichert)', 'Purpose (stored)'), value: (r) => r.purpose, mono: true, hidden: true },
    ];
  }, [t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const totals = usage.rows ? sumUsage(usage.rows) : null;
  const days = usage.rows ? usageByDay(usage.rows).slice(0, 14) : [];

  return (
    <div className="ai-usage">
      <div className="ai-usage-top">
      <section className="ai-usage-sec">
        <header className="ai-col-head"><h3>{t('Budget', 'Budget')}</h3></header>
        <div className="ai-usage-grid">
          <BudgetMeters />
          <div className="ai-form-grid">
            <Field label={t('Tagesbudget', 'Daily budget')} hint={t('Sperrt vor dem Senden, wenn eine Anfrage es überschreiten würde.', 'Blocks before sending if a request would exceed it.')}>
              {(a) => <NumberInput {...a} value={daily} onChange={(v) => setSetting('ai.budgetDailyUsd', Math.max(0, v ?? 0))} min={0} max={1000} step={0.5} unit="USD" />}
            </Field>
            <Field label={t('Monatsbudget', 'Monthly budget')} hint={t('0 sperrt vollständig.', '0 blocks completely.')}>
              {(a) => <NumberInput {...a} value={monthly} onChange={(v) => setSetting('ai.budgetMonthlyUsd', Math.max(0, v ?? 0))} min={0} max={10000} step={1} unit="USD" />}
            </Field>
          </div>
        </div>
      </section>

      <section className="ai-usage-sec">
        <header className="ai-col-head"><h3>{t('Senden', 'Sending')}</h3></header>
        <div className="ai-switches">
          <Switch checked={enabled} onChange={(v) => setSetting('ai.enabled', v)} label={t('GOTHAM AI aktiv', 'GOTHAM AI active')} hint={t('Aus: es verlässt keine Anfrage die Anwendung.', 'Off: no request leaves the application.')} />
          <Switch checked={offline} onChange={(v) => setSetting('ai.offline', v)} label={t('Offline-Modus', 'Offline mode')} hint={t('Nur lokale Funktionen, nichts geht an Claude.', 'Local functions only, nothing goes to Claude.')} />
          <Switch checked={confirm} onChange={(v) => setSetting('ai.confirmBeforeSend', v)} label={t('Vor jedem Senden den Umfang bestätigen', 'Confirm the scope before every send')} hint={t('Eigene Inhalte verlangen die Bestätigung immer, auch wenn dieser Schalter aus ist.', 'Own content always requires confirmation, even with this switch off.')} />
          <Switch checked={caching} onChange={(v) => setSetting('ai.promptCaching', v)} label={t('Prompt Caching', 'Prompt caching')} hint={t('Wiederholte Präfixe günstiger; die Obergrenze rechnet mit dem Cache-Schreibpreis.', 'Repeated prefixes cheaper; the upper bound uses the cache write price.')} />
        </div>
        <p className="ai-note">
          <Button size="sm" variant="ghost" icon={KeyRound} onClick={() => showKeyDialog(true)}>{t('API-Schlüssel', 'API key')}</Button>
          {access.keyPresent ? <>{t('hinterlegt', 'stored')} <span className="ui-mono">…{access.hint ?? '····'}</span></> : t('kein Schlüssel hinterlegt', 'no key stored')}
        </p>
      </section>
      </div>

      <section className="ai-usage-sec">
        <header className="ai-col-head">
          <h3>{t('Modelle und Preise', 'Models and prices')}</h3>
          <span className="ai-note">
            {models.loadedAt ? t(`Modellliste vom ${fmtDateTime(models.loadedAt)}, ${models.models.length} Modelle`, `Model list from ${fmtDateTime(models.loadedAt)}, ${models.models.length} models`) : t('Modellliste noch nicht geladen', 'Model list not loaded yet')}
            {' · '}{t(`Preistabelle Stand ${PRICE_TABLE_DATE}`, `Price table as of ${PRICE_TABLE_DATE}`)}
          </span>
          <span className="ui-spacer" />
          <Button size="sm" icon={RefreshCw} loading={loading} disabled={access.state !== 'ready'} onClick={() => void loadList()} tooltip={access.state !== 'ready' ? t('Erst mit hinterlegtem Schlüssel und aktiver KI möglich.', 'Only possible with a stored key and AI switched on.') : t('Lädt die Modellliste der API (GET /v1/models). Kostenlos, keine Modellausgabe.', 'Loads the API model list (GET /v1/models). Free, no model output.')}>
            {t('Modellliste laden (kostenlos)', 'Load model list (free)')}
          </Button>
        </header>
        {listMsg && <p className="ai-note" role="status">{listMsg}</p>}
        {models.status === 'error' && models.error && <p className="ai-note is-warn">{models.error.message}</p>}
        <table className="ai-models-table">
          <thead><tr><th>{t('Modus', 'Mode')}</th><th>{t('Modell', 'Model')}</th><th>{t('Preis (USD je 1 Mio. Tokens)', 'Price (USD per 1M tokens)')}</th><th>{t('Ausgabe max.', 'Output max.')}</th><th /></tr></thead>
          <tbody>{MODES.map((m) => <ModelRow key={m.id} mode={m.id} />)}</tbody>
        </table>
      </section>

      <section className="ai-usage-sec is-grow">
        <header className="ai-col-head">
          <h3>{t('Verbrauchshistorie', 'Usage history')}</h3>
          {totals && (
            <span className="ai-note">
              {fmtNum(totals.requests)} {t('Aufrufe', 'requests')} · {fmtNum(totals.tokens)} {t('Tokens', 'tokens')}
              {totals.webSearches > 0 && <> · {webSearchCount(totals.webSearches)}</>}
              {' · '}<b className="ui-mono">{fmtUsd(totals.usd)}</b>
              {totals.unpricedRequests > 0 && <> · <Badge tone="warn">{totals.unpricedRequests} {t('ohne Preis', 'unpriced')}</Badge></>}
              {totals.estimatedRequests > 0 && <> · <Badge tone="warn" title={t('Aufrufe mit geschätztem Verbrauch (nach Abbruch); ihr Anteil an der Summe ist eher zu hoch.', 'Requests with estimated usage (after cancellation); their share of the total is rather too high.')}>{totals.estimatedRequests} {t('geschätzt', 'estimated')}</Badge></>}
            </span>
          )}
        </header>
        {days.length > 0 && (
          <ul className="ai-days" aria-label={t('Summen je Tag und Modell', 'Totals per day and model')}>
            {days.map((d) => <li key={`${d.day}:${d.model}`}><span className="ui-mono">{d.day}</span><span className="ui-truncate">{d.model}</span><b className="ui-mono">{d.priceKnown ? fmtUsd(d.usd) : t('Preis unbekannt', 'price unknown')}</b><span className="ui-faint">{d.requests}×</span></li>)}
          </ul>
        )}
        <div className="ai-usage-table">
          <DataTable
            data={usage.rows ?? EMPTY} columns={columns} getId={(r) => r.id} label={t('Verbrauchshistorie', 'Usage history')}
            loading={!usage.rows && !usage.error} error={usage.error} onRetry={usage.reload}
            emptyText={t('Noch kein Aufruf verbucht. Jede Zeile entsteht aus den Verbrauchsangaben einer echten Antwort.', 'No request recorded yet. Every row comes from the usage of a real response.')}
            rowUnconfirmed={(r) => !r.priceKnown || r.estimated}
          />
        </div>
      </section>
    </div>
  );
}
const EMPTY: UsageRecord[] = [];
