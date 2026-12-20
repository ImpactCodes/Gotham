/**
 * Umfangsdialog (Anforderung 23.3 „Kontextumfang“, 23.8 „Umfang vor der Übermittlung“): zeigt genau, was gesendet würde,
 * bevor eigene Inhalte das Gerät verlassen. Je Abschnitt Art, Inhalt, Zeichen und lokal geschätzte Tokens, je Dokument die
 * gesendeten Abschnitte mit Seite und Zeichenbereich, dazu Modell, Werkzeugfreigabe, Kosten (Eingabe und Obergrenze),
 * Budgetrest und jeder Sperrgrund mit dem nächsten Schritt. Senden geht nur mit dem `scopeHash` dieser Aufstellung.
 */
import { useEffect, useMemo, useState } from 'react';
import { Ban, FileSearch, FileText, Globe, Send, ShieldAlert } from 'lucide-react';
import { fmtNum, fmtUsd } from '@/core/format';
import { useT } from '@/core/i18n';
import { setSetting } from '@/core/settings';
import { setSourceEnabled } from '@/core/source';
import { Badge, BlockedState, Button, cx, Dialog, ErrorState, Icon, LoadingState, Segmented, Switch } from '@/ui';
import { estimate as estimateChat, modeDef, toAiError, WEB_SEARCH_PRICE_DATE, type AiErrorView, type Estimate, type Passage, type TaskEstimate, type ToolAccess } from './logic';
import { openPassage, runTask, sendConfirmed, TASK_LABEL, taskEstimates } from './actions';
import { fmtTok, sectionKindLabel, toolAccessLabel, usdOrUnknown } from './parts';
import { openAiTab } from './setup';
import { showKeyDialog, useAiUi, type ChatRequest, type ScopeRequest } from './state';

export function ScopeDialog() {
  const scope = useAiUi((s) => s.scope);
  if (!scope) return null;
  return scope.kind === 'chat' ? <ChatScope key={JSON.stringify([scope.req.prompt, scope.req.convId])} scope={scope} /> : <TaskScope key={`${scope.task}:${scope.documents.map((d) => d.id).join(',')}`} scope={scope} />;
}

const close = () => useAiUi.setState({ scope: null });

/* ── Sperrgrund mit nächstem Schritt ──────────────────────────────────── */
function BlockReason({ blocked, model, onWebOff }: { blocked: AiErrorView; model: string; onWebOff?: () => void }) {
  const t = useT();
  const reason = (blocked.detail as { reason?: string } | undefined)?.reason;
  let action: React.ReactNode = null;
  switch (blocked.kind) {
    case 'missing_key': action = <Button size="sm" variant="primary" onClick={() => { close(); showKeyDialog(true); }}>{t('Schlüssel eintragen', 'Add key')}</Button>; break;
    case 'disabled': action = <Button size="sm" onClick={() => { setSetting('ai.enabled', true); void setSourceEnabled('anthropic', true); }}>{t('GOTHAM AI einschalten', 'Switch GOTHAM AI on')}</Button>; break;
    case 'offline_mode': action = <Button size="sm" onClick={() => setSetting('ai.offline', false)}>{t('Offline-Modus beenden', 'Leave offline mode')}</Button>; break;
    case 'model_required':
      action = (
        <>
          <Button size="sm" onClick={() => { close(); openAiTab('usage'); }}>{t('Modell zuweisen', 'Assign model')}</Button>
          {reason === 'web_search_unsupported' && onWebOff && <Button size="sm" icon={Globe} onClick={onWebOff}>{t('Websuche ausschalten', 'Switch web search off')}</Button>}
        </>
      );
      break;
    case 'budget':
      action = reason === 'price_unknown'
        ? <Button size="sm" onClick={() => useAiUi.setState({ priceDialog: model })}>{t('Preis eintragen', 'Enter price')}</Button>
        : (
          <>
            <Button size="sm" onClick={() => { close(); openAiTab('usage'); }}>{t('Budget ansehen', 'View budget')}</Button>
            {reason === 'request_too_expensive' && onWebOff && <Button size="sm" icon={Globe} onClick={onWebOff}>{t('Ohne Websuche schätzen', 'Estimate without web search')}</Button>}
          </>
        );
      break;
  }
  return <BlockedState compact icon={Ban} title={t('Kann nicht gesendet werden', 'Cannot be sent')} detail={blocked.message} actions={action} />;
}

/* ── Websuche dieser Frage ────────────────────────────────────────────── */
const isoDay = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
};

/**
 * Schalter „Websuche erlauben“ (Standard aus, gilt nur für diese Frage) mit Kostenhinweis aus `est.webSearch`: Höchstzahl der
 * Suchen, Preis je Suche mit Herkunft, Obergrenze der Frage, mildere Schätzung (erneutes Lesen zum Cache-Lesepreis, üblich, aber
 * nicht garantiert) mit der Obergrenze ohne Cache-Treffer, fester Hinweis zu Datenfluss und Personen.
 */
function WebScope({ est, on, onChange, busy }: { est: Estimate; on: boolean; onChange: (on: boolean) => void; busy: boolean }) {
  const t = useT();
  const w = est.webSearch;
  const priceFrom = w.priceSource === 'user'
    ? t('eigener Eintrag', 'own entry')
    : t(`Preisseite, Stand ${isoDay(WEB_SEARCH_PRICE_DATE)}`, `pricing page, as of ${WEB_SEARCH_PRICE_DATE}`);
  const searchUsd = w.maxUses * w.usdPerSearch;
  const onlyWeb = est.toolAccess === 'none';
  return (
    <section className={cx('ai-scope-web', on && 'is-on')} aria-label={t('Websuche', 'Web search')}>
      <div className="ai-scope-web-head">
        <Icon icon={Globe} />
        <Switch
          checked={on} disabled={busy} onChange={onChange}
          label={t('Websuche erlauben', 'Allow web search')}
          hint={on
            ? t(onlyWeb ? 'Nur für diese Frage. Datenfreigabe „keine Werkzeuge“: das Modell darf nur im Web suchen.' : 'Nur für diese Frage; die nächste Frage beginnt wieder ohne Websuche.', onlyWeb ? 'For this question only. Data release “no tools”: the model may only search the web.' : 'For this question only; the next question starts without web search again.')
            : t(`Standard aus. Höchstens ${w.maxUses} Suchen zu je ${fmtUsd(w.usdPerSearch)} (bis ${fmtUsd(searchUsd)} plus Eingabe-Tokens der Ergebnisse).`, `Off by default. At most ${w.maxUses} searches at ${fmtUsd(w.usdPerSearch)} each (up to ${fmtUsd(searchUsd)} plus input tokens of the results).`)}
        />
        {on && <Badge tone="info" icon={Globe}>{onlyWeb ? t('nur Websuche', 'web search only') : t('Websuche an', 'web search on')}</Badge>}
      </div>
      {w.supported === false && !on && <p className="ai-note is-warn">{t('Das zugewiesene Modell unterstützt laut Modellliste keine Websuche.', 'According to the model list, the assigned model does not support web search.')}</p>}
      {on && (
        <div className="ai-scope-web-body">
          <p>
            {t(
              `Höchstens ${w.maxUses} Suchen zu je ${fmtUsd(w.usdPerSearch)} (${priceFrom}) = bis ${fmtUsd(w.maxSearchUsd)}; Suchergebnisse zählen zusätzlich als Eingabe-Tokens (Rücklage ${fmtTok(w.reserveTokens)} Tokens).`,
              `At most ${w.maxUses} searches at ${fmtUsd(w.usdPerSearch)} each (${priceFrom}) = up to ${fmtUsd(w.maxSearchUsd)}; search results also count as input tokens (reserve ${fmtTok(w.reserveTokens)} tokens).`,
            )}
            {' '}<b>{t(`Obergrenze dieser Frage: ${usdOrUnknown(est.cost.maxUsd, est.cost.priceKnown)}.`, `Upper bound of this question: ${usdOrUnknown(est.cost.maxUsd, est.cost.priceKnown)}.`)}</b>
          </p>
          {w.rereadAtCacheRead && (
            <p className="ai-note">
              {t(
                `Erneutes Lesen (${fmtTok(w.rereadTokens)} Tokens) zum Cache-Lesepreis gerechnet; das ist üblich, aber nicht garantiert. Eine einzelne Frage kann etwas teurer werden, ohne Cache-Treffer bis ${w.maxUsdWithoutCache != null ? fmtUsd(w.maxUsdWithoutCache) : t('Preis unbekannt', 'price unknown')}.`,
                `Re-reading (${fmtTok(w.rereadTokens)} tokens) is priced at the cache read rate; this is usual but not guaranteed. A single question can cost somewhat more, up to ${w.maxUsdWithoutCache != null ? fmtUsd(w.maxUsdWithoutCache) : 'price unknown'} with no cache hit.`,
              )}
            </p>
          )}
          {w.blockedDomains.length > 0 && <p className="ai-note">{t('Gesperrte Domains', 'Blocked domains')}: <span className="ui-mono">{w.blockedDomains.join(', ')}</span></p>}
          {w.invalidDomains.length > 0 && <p className="ai-note is-warn">{t('Ungültige gesperrte Domains werden nicht gesendet', 'Invalid blocked domains are not sent')}: {w.invalidDomains.map((d) => `${d.entry} (${d.reason})`).join('; ')}</p>}
          <p className="ai-scope-web-fixed" role="note">
            <Icon icon={ShieldAlert} size="sm" />
            <span>{t('Die Suchanfragen formuliert das Modell aus deiner Frage und dem gesendeten Kontext; sie gehen an die Websuche von Anthropic. Keine Suchen über Privatpersonen; Ergebnisse gelangen nur als Vorschlag mit URL in Akten.', 'The model writes the search queries from your question and the context sent; they go to Anthropic’s web search. No searches about private individuals; results only reach files as proposals with their URL.')}</span>
          </p>
        </div>
      )}
    </section>
  );
}

/* ── Chatfrage ────────────────────────────────────────────────────────── */
function ChatScope({ scope }: { scope: Extract<ScopeRequest, { kind: 'chat' }> }) {
  const t = useT();
  const [req, setReq] = useState<ChatRequest>(scope.req);
  const [est, setEst] = useState<Estimate | null>(scope.estimate ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const web = req.webSearch === true;
  // Neue Schätzung, sobald Werkzeugfreigabe oder Websuche geändert werden (neuer `scopeHash`); die mitgegebene gilt nur für den Ausgangsumfang
  useEffect(() => {
    if (est && (req.toolAccess === undefined || est.toolAccess === req.toolAccess) && est.webSearch.enabled === web) return;
    let live = true;
    setBusy(true);
    estimateChat({ convId: req.convId, prompt: req.prompt, ctx: req.ctx, mode: req.mode, caseId: req.caseId, toolAccess: req.toolAccess, webSearch: web })
      .then((e) => { if (live) { setEst(e); setError(null); } }, (e) => { if (live) setError(toAiError(e).message); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [req.toolAccess, web]); // eslint-disable-line react-hooks/exhaustive-deps

  // Gesendet wird nur, was die angezeigte Schätzung beschreibt (auch der Stand der Websuche)
  const current = !!est && est.webSearch.enabled === web;
  const confirm = () => {
    if (!est || est.blocked || !current || busy) return;
    close();
    void sendConfirmed({ ...req, webSearch: web }, est.scopeHash);
  };
  const setWeb = (on: boolean) => setReq((r) => ({ ...r, webSearch: on }));
  const accessLabel = (v: ToolAccess) => (v === 'none' && web
    ? { label: t('Nur Websuche', 'Web search only'), detail: t('Werkzeuge der Anwendung sind abgeschaltet; das Modell darf nur im Web suchen.', 'Application tools are switched off; the model may only search the web.') }
    : toolAccessLabel(v));
  const own = est?.sections.filter((s) => s.own) ?? [];
  const byDoc = useMemo(() => {
    const m = new Map<string, Passage[]>();
    for (const p of est?.selection?.passages ?? []) m.set(p.documentId, [...(m.get(p.documentId) ?? []), p]);
    return [...m.values()];
  }, [est]);

  return (
    <Dialog
      title={t('Umfang prüfen: Was an Anthropic gesendet wird', 'Check scope: what is sent to Anthropic')} icon={FileSearch} size="lg" onClose={close}
      description={scope.note ?? t('Nichts wurde gesendet. Erst mit „Bestätigen und senden“ geht genau dieser Umfang an die Claude-API.', 'Nothing has been sent. Only “Confirm and send” transmits exactly this scope to the Claude API.')}
      footer={
        <>
          <span className="ai-scope-foot-note">{est && !est.blocked ? t(`Obergrenze dieses Aufrufs: ${usdOrUnknown(est.cost.maxUsd, est.cost.priceKnown)}`, `Upper bound of this request: ${usdOrUnknown(est.cost.maxUsd, est.cost.priceKnown)}`) : null}</span>
          <span className="ui-spacer" />
          <Button onClick={close}>{t('Abbrechen', 'Cancel')}</Button>
          <Button variant="ai" icon={web ? Globe : Send} disabled={!est || !!est.blocked || busy || !current} onClick={confirm} data-autofocus="">{web ? t('Bestätigen und mit Websuche senden', 'Confirm and send with web search') : t('Bestätigen und senden', 'Confirm and send')}</Button>
        </>
      }
    >
      {error ? <ErrorState compact title={t('Umfang nicht bestimmbar', 'Scope could not be determined')} detail={error} /> : !est ? <LoadingState compact title={t('Umfang wird lokal ermittelt', 'Determining scope locally')} /> : (
        <div className={cx('ai-scope', busy && 'is-busy')} aria-busy={busy}>
          {est.blocked && <BlockReason blocked={est.blocked} model={est.model.id} onWebOff={est.webSearch.enabled ? () => setWeb(false) : undefined} />}
          <div className="ai-scope-facts">
            <Fact label={t('Modell', 'Model')} value={est.model.id} detail={`${t.bi(modeDef(est.mode))}${est.model.availability === 'unverified' ? t(' · wird vor dem Senden gegen die Modellliste geprüft (kostenlos)', ' · checked against the model list before sending (free)') : ''}`} />
            <Fact label={t('Eingabe', 'Input')} value={`${fmtTok(est.inputTokens)} ${t('Tokens', 'tokens')}`} detail={`${fmtNum(est.chars)} ${t('Zeichen', 'characters')} · ${est.tokenMethod === 'api' ? t('gezählt von der API', 'counted by the API') : t('lokal geschätzt', 'estimated locally')}`} />
            <Fact label={t('Ausgabe höchstens', 'Output at most')} value={`${fmtTok(est.maxOutputTokens)} ${t('Tokens', 'tokens')}`} detail={est.maxToolRounds ? t(`plus bis zu ${est.maxToolRounds} Werkzeugrunden, jede einzeln geprüft`, `plus up to ${est.maxToolRounds} tool rounds, each checked separately`) : t('keine Werkzeugrunden', 'no tool rounds')} />
            <Fact
              label={t('Kosten', 'Cost')} tone={est.cost.priceKnown ? undefined : 'warn'}
              value={est.cost.priceKnown ? `${t('Eingabe', 'Input')} ${fmtUsd(est.cost.inputUsd ?? 0)} · ${t('max.', 'max.')} ${fmtUsd(est.cost.maxUsd ?? 0)}` : t('Preis unbekannt', 'Price unknown')}
              detail={est.cost.priceLabel}
            />
            <Fact
              label={t('Budget übrig', 'Budget left')}
              value={`${t('heute', 'today')} ${fmtUsd(est.budget.day.remainingUsd)} · ${t('Monat', 'month')} ${fmtUsd(est.budget.month.remainingUsd)}`}
              detail={`${t('Grenzen', 'Limits')} ${fmtUsd(est.budget.day.limitUsd)} / ${fmtUsd(est.budget.month.limitUsd)}`}
            />
          </div>

          <div className={cx('ai-scope-own', !own.length && 'is-none')} role="note">
            <Icon icon={ShieldAlert} />
            <span>
              {own.length
                ? t(`${own.length} Abschnitt(e) mit eigenen Inhalten (${fmtNum(own.reduce((n, s) => n + s.chars, 0))} Zeichen) verlassen das Gerät.`, `${own.length} section(s) with own content (${fmtNum(own.reduce((n, s) => n + s.chars, 0))} characters) leave the device.`)
                : t('Keine eigenen Inhalte im Kontext. Gesendet werden Frage, feste Anweisungen, Werkzeugliste und gegebenenfalls der bisherige Verlauf.', 'No own content in the context. The question, fixed instructions, tool list and, if any, the conversation so far are sent.')}
            </span>
          </div>

          <table className="ai-scope-table">
            <thead><tr><th>{t('Art', 'Kind')}</th><th>{t('Inhalt', 'Content')}</th><th className="is-num">{t('Zeichen', 'Chars')}</th><th className="is-num">{t('Tokens', 'Tokens')}</th></tr></thead>
            <tbody>
              {est.sections.map((s, i) => (
                <tr key={i} className={s.own ? 'is-own' : undefined}>
                  <td><span className="ai-scope-kind">{sectionKindLabel(s.kind)}</span>{s.own && <Badge tone="warn">{t('eigen', 'own')}</Badge>}</td>
                  <td><span className="ai-scope-label">{s.label}</span>{s.detail && <small>{s.detail}</small>}</td>
                  <td className="is-num">{fmtNum(s.chars)}</td>
                  <td className="is-num">{fmtTok(s.tokens)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td colSpan={2}>{t('Gesamt (erster Aufruf)', 'Total (first request)')}</td><td className="is-num">{fmtNum(est.chars)}</td><td className="is-num">{fmtTok(est.inputTokens)}</td></tr></tfoot>
          </table>

          {byDoc.length > 0 && (
            <details className="ai-scope-passages" open={byDoc.length < 3}>
              <summary>{t(`Gesendete Dokumentabschnitte (${est.selection!.passages.length})`, `Document passages sent (${est.selection!.passages.length})`)}{est.selection!.overBudget > 0 && ` · ${t(`${est.selection!.overBudget} weitere passen nicht ins Kontextbudget`, `${est.selection!.overBudget} more do not fit the context budget`)}`}</summary>
              {byDoc.map((list) => (
                <div key={list[0].documentId} className="ai-scope-doc">
                  <strong><Icon icon={FileText} size="sm" />{list[0].documentTitle} <span className="ui-mono">v{list[0].version}</span></strong>
                  <ul>
                    {list.map((p, i) => (
                      <li key={i}>
                        <button type="button" className="ai-linkish" onClick={() => openPassage({ documentId: p.documentId, documentTitle: p.documentTitle, version: p.version, page: p.page, startChar: p.startChar, endChar: p.endChar, quote: '', verified: true, problem: null })}>
                          {t('Seite', 'Page')} {p.page} · {t('Zeichen', 'chars')} {fmtNum(p.startChar)}–{fmtNum(p.endChar)}
                        </button>
                        <span className="ui-faint">{fmtTok(p.tokens)} {t('Tokens', 'tokens')} · {p.via === 'search' ? t('Treffer zur Frage', 'match for the question') : t('Dokumentanfang', 'start of document')}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </details>
          )}

          <div className="ai-scope-tools">
            <span className="ai-scope-h">{t('Werkzeuge', 'Tools')}</span>
            <Segmented<ToolAccess>
              size="sm" label={t('Datenfreigabe für Werkzeuge', 'Data release for tools')} value={req.toolAccess ?? est.toolAccess}
              onChange={(v) => setReq((r) => ({ ...r, toolAccess: v }))}
              options={(['none', 'public', 'own'] as const).map((v) => ({ value: v, label: accessLabel(v).label, title: accessLabel(v).detail }))}
            />
            <p className="ai-note">{accessLabel(est.toolAccess).detail}</p>
          </div>

          <WebScope est={est} on={web} onChange={setWeb} busy={busy} />

          {est.notes.length > 0 && (
            <details className="ai-scope-more" open={!web}>
              <summary>{t(`Hinweise zu Umfang und Kosten (${est.notes.length})`, `Notes on scope and cost (${est.notes.length})`)}</summary>
              <ul className="ai-scope-notes">{est.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
            </details>
          )}
          <p className="ai-note">{est.cost.note}</p>
        </div>
      )}
    </Dialog>
  );
}

function Fact({ label, value, detail, tone }: { label: string; value: string; detail?: string; tone?: 'warn' }) {
  return (
    <div className={cx('ai-fact', tone && `is-${tone}`)}>
      <span className="ai-fact-label">{label}</span>
      <b>{value}</b>
      {detail && <small>{detail}</small>}
    </div>
  );
}

/* ── Dokumentaufgabe ──────────────────────────────────────────────────── */
function TaskScope({ scope }: { scope: Extract<ScopeRequest, { kind: 'task' }> }) {
  const t = useT();
  const [ests, setEsts] = useState<TaskEstimate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    taskEstimates(scope.task, scope.documents.map((d) => d.id)).then((e) => { if (live) setEsts(e); }, (e) => { if (live) setError(toAiError(e).message); });
    return () => { live = false; };
  }, [scope]);
  const labels = new Map(scope.documents.map((d) => [d.id, d.label]));
  const blocked = ests?.find((e) => e.blocked)?.blocked ?? null;
  const allCached = !!ests?.length && ests.every((e) => e.cached);
  const maxUsd = ests?.reduce((n, e) => n + (e.cost.maxUsd ?? 0), 0) ?? 0;
  const priceKnown = !!ests?.every((e) => e.cost.priceKnown || e.cached);
  const confirm = () => {
    if (!ests || blocked) return;
    close();
    void runTask(scope.task, ests, labels);
  };
  return (
    <Dialog
      title={`${t.bi(TASK_LABEL[scope.task])}: ${t('Umfang prüfen', 'check scope')}`} icon={FileSearch} size="lg" onClose={close}
      description={scope.task === 'summary'
        ? t('Dokumentaufgaben senden eigene Inhalte und brauchen deshalb immer deine Bestätigung. Die Zusammenfassung wird als gekennzeichneter KI-Text am Dokument gespeichert; unveränderte Dokumente werden nicht erneut gesendet.', 'Document tasks send your own content and therefore always need your confirmation. The summary is stored on the document as marked AI text; unchanged documents are not sent again.')
        : t('Dokumentaufgaben senden eigene Inhalte und brauchen deshalb immer deine Bestätigung. Ergebnisse werden nur als Vorschläge zur Prüfung gespeichert.', 'Document tasks send your own content and therefore always need your confirmation. Results are only stored as proposals for review.')}
      footer={
        <>
          <span className="ai-scope-foot-note">{ests && !blocked ? (allCached ? t('Vorhandenes Ergebnis: es wird nichts gesendet.', 'Existing result: nothing is sent.') : t(`Obergrenze: ${priceKnown ? fmtUsd(maxUsd) : t('Preis unbekannt', 'price unknown')}`, `Upper bound: ${priceKnown ? fmtUsd(maxUsd) : 'price unknown'}`)) : null}</span>
          <span className="ui-spacer" />
          <Button onClick={close}>{t('Abbrechen', 'Cancel')}</Button>
          <Button variant="ai" icon={Send} disabled={!ests || !!blocked} onClick={confirm} data-autofocus="">{allCached ? t('Ergebnis übernehmen (kostenlos)', 'Use result (free)') : t('Bestätigen und senden', 'Confirm and send')}</Button>
        </>
      }
    >
      {error ? <ErrorState compact title={t('Umfang nicht bestimmbar', 'Scope could not be determined')} detail={error} /> : !ests ? <LoadingState compact title={t('Umfang wird lokal ermittelt', 'Determining scope locally')} /> : (
        <div className="ai-scope">
          {blocked && <BlockReason blocked={blocked} model={ests[0].model.id} />}
          {ests.map((e, i) => (
            <section key={i} className="ai-scope-task">
              <div className="ai-scope-facts">
                <Fact label={t('Modell', 'Model')} value={e.model.id} detail={t.bi(modeDef(e.mode))} />
                <Fact label={t('Eingabe', 'Input')} value={`${fmtTok(e.inputTokens)} ${t('Tokens', 'tokens')}`} detail={`${fmtNum(e.chars)} ${t('Zeichen', 'characters')} · ${t('lokal geschätzt', 'estimated locally')}`} />
                <Fact label={t('Ausgabe höchstens', 'Output at most')} value={`${fmtTok(e.maxOutputTokens)} ${t('Tokens', 'tokens')}`} />
                <Fact label={t('Kosten höchstens', 'Cost at most')} tone={e.cost.priceKnown || e.cached ? undefined : 'warn'} value={e.cached ? t('0 (vorhandenes Ergebnis)', '0 (existing result)') : usdOrUnknown(e.cost.maxUsd, e.cost.priceKnown)} detail={e.cost.priceLabel} />
              </div>
              <table className="ai-scope-table">
                <thead><tr><th>{t('Dokument', 'Document')}</th><th>{t('Fassung', 'Version')}</th><th>{t('Seiten gesendet', 'Pages sent')}</th><th className="is-num">{t('Abschnitte', 'Passages')}</th><th className="is-num">{t('Zeichen', 'Chars')}</th><th className="is-num">{t('Tokens', 'Tokens')}</th></tr></thead>
                <tbody>
                  {e.documents.map((d) => (
                    <tr key={`${d.documentId}@${d.version}`} className="is-own">
                      <td><span className="ai-scope-label">{labels.get(d.documentId) ?? d.title}</span>{d.omittedPages.length > 0 && <small>{t(`nicht (vollständig) gesendet: Seite ${d.omittedPages.slice(0, 12).join(', ')}`, `not (fully) sent: page ${d.omittedPages.slice(0, 12).join(', ')}`)}</small>}</td>
                      <td className="ui-mono">v{d.version}</td>
                      <td className="ui-mono">{d.pages.join(', ')}</td>
                      <td className="is-num">{fmtNum(d.passages)}</td>
                      <td className="is-num">{fmtNum(d.chars)}</td>
                      <td className="is-num">{fmtTok(d.tokens)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {e.notes.length > 0 && <ul className="ai-scope-notes">{e.notes.map((n, k) => <li key={k}>{n}</li>)}</ul>}
            </section>
          ))}
        </div>
      )}
    </Dialog>
  );
}
