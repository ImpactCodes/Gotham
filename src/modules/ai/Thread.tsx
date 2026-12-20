/**
 * Verlauf einer Unterhaltung: Fragen mit dem gesendeten Umfang, Antworten als sicheres Markdown mit Zitatmarken,
 * Werkzeugaufrufe als nachvollziehbare Schritte (mit Bestätigung, wo die Logik sie verlangt), Quellenverweise
 * (belegt und unbelegt deutlich verschieden), Verbrauch und Kosten je Antwort, laufende Antwort mit Abbrechen.
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Ban, Bot, Check, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleX, Clock, FileText, Globe, LoaderCircle, RefreshCw, CircleStop, User, Wrench, X } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtDateTime, fmtNum, fmtTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { Badge, Button, cx, EmptyState, ErrorState, Icon, LoadingState, useNow } from '@/ui';
import { abort, aiFailLabel, decideTool, retry, type AiErrorView, type ChatMessage, type ChatState, type SourceRef, type StreamingWeb, type ToolCallView } from './logic';
import { answerHtml, streamHtml } from './markdown';
import { openPassage } from './actions';
import { AiMark, fmtTok, sectionKindLabel, toolAccessLabel, usdOrUnknown } from './parts';
import { problemText, stopLabel, toolStatusLabel, webSearchCount } from './present';
import { openAiTab } from './setup';
import { showKeyDialog } from './state';
import { WebMark, webCiteTitle, WebSearchSteps, webSourceDomId, WebSources } from './web';

/* ── Antworttext mit Zitaten ──────────────────────────────────────────── */
function AnswerBody({ m, onWebRef }: { m: ChatMessage; onWebRef: (n: number) => void }) {
  const t = useT();
  const sources = m.sources ?? [];
  const web = m.webSources ?? [];
  const html = useMemo(() => answerHtml(m.segments?.length ? m.segments : [{ text: m.text, refs: [] }], (n) => {
    const s = sources[n - 1];
    if (!s) return null;
    return {
      verified: s.verified,
      title: s.verified
        ? `${t('Belegt', 'Verified')}: ${s.documentTitle ?? ''}${s.page != null ? `, ${t('Seite', 'page')} ${s.page}` : ''}`
        : `${t('Unbelegt', 'Unverified')}: ${problemText(s.problem)}`,
    };
  }, (n) => webCiteTitle(web[n - 1], t)), [m, t.locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    // Webzitat: zur Webquelle in der Liste springen (nie eine lokale Fundstelle, nie automatisch ins Web)
    const wcite = el.closest<HTMLElement>('[data-webref]');
    if (wcite) {
      onWebRef(Number(wcite.dataset.webref));
      return;
    }
    const cite = el.closest<HTMLElement>('[data-ref]');
    if (cite) {
      const s = sources[Number(cite.dataset.ref) - 1];
      if (s) openPassage(s);
      return;
    }
    const link = el.closest<HTMLElement>('[data-href]');
    if (link?.dataset.href) { e.preventDefault(); void openExternal(link.dataset.href); }
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const link = (e.target as HTMLElement).closest<HTMLElement>('[data-href]');
    if (link?.dataset.href && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); void openExternal(link.dataset.href); }
  };
  // Inhalt ist mit DOMPurify bereinigt, Links öffnen nur über openExternal (siehe markdown.ts)
  return <div className="ai-md" onClick={onClick} onKeyDown={onKeyDown} dangerouslySetInnerHTML={{ __html: html }} />;
}

/* ── Quellenverweise ──────────────────────────────────────────────────── */
function Sources({ sources }: { sources: SourceRef[] }) {
  const t = useT();
  const [open, setOpen] = useState(sources.length <= 6);
  if (!sources.length) return null;
  const verified = sources.filter((s) => s.verified).length;
  return (
    <div className="ai-sources">
      <button type="button" className="ai-sources-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon icon={open ? ChevronDown : ChevronRight} size="sm" />
        <span>{t('Quellenverweise', 'Citations')}</span>
        <Badge tone="accent">{verified} {t('belegt', 'verified')}</Badge>
        {sources.length - verified > 0 && <Badge tone="warn">{sources.length - verified} {t('unbelegt', 'unverified')}</Badge>}
      </button>
      {open && (
        <ol className="ai-sources-list">
          {sources.map((s) => (
            <li key={s.n} className={s.verified ? 'is-ok' : 'is-unverified'}>
              <button type="button" className="ai-source" onClick={() => openPassage(s)} title={t('Fundstelle im lokalen Dokument öffnen', 'Open the location in the local document')}>
                <span className="ai-source-n">{s.n}{s.verified ? '' : '?'}</span>
                <span className="ai-source-main">
                  <span className="ai-source-where">
                    <Icon icon={s.verified ? CircleCheck : CircleAlert} size="sm" />
                    <b>{s.verified ? t('belegt', 'verified') : t('unbelegt', 'unverified')}</b>
                    <span className="ai-source-doc"><Icon icon={FileText} size="sm" />{s.documentTitle ?? t('unbekanntes Dokument', 'unknown document')}</span>
                    {s.version != null && <span className="ui-mono">v{s.version}</span>}
                    {s.page != null && <span className="ui-mono">{t('S.', 'p.')} {s.page}</span>}
                    {s.startChar != null && s.endChar != null && <span className="ui-mono">{fmtNum(s.startChar)}–{fmtNum(s.endChar)}</span>}
                    {s.verified && s.match === 'normalized' && <span className="ui-faint">{t('bis auf Leerraum gleich', 'equal except whitespace')}</span>}
                  </span>
                  <q className="ai-source-quote">{s.quote}</q>
                  {!s.verified && <span className="ai-source-problem">{problemText(s.problem)}</span>}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/* ── Werkzeugaufrufe ──────────────────────────────────────────────────── */
const TOOL_ICON: Record<ToolCallView['status'], typeof Check> = {
  rejected: Ban, denied: Ban, awaiting: CircleDashed, running: LoaderCircle, done: CircleCheck, failed: CircleX, declined: X, expired: Clock,
};

function ToolStep({ call, convId, pending }: { call: ToolCallView; convId: string; pending: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(call.status === 'awaiting');
  const [busy, setBusy] = useState<null | 'yes' | 'no'>(null);
  const decide = async (yes: boolean) => {
    setBusy(yes ? 'yes' : 'no');
    try { await decideTool(convId, call.id, yes); } finally { setBusy(null); }
  };
  const input = useMemo(() => { try { return JSON.stringify(call.input, null, 2); } catch { return String(call.input); } }, [call.input]);
  return (
    <li className={cx('ai-tool', `is-${call.status}`)}>
      <button type="button" className="ai-tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon icon={TOOL_ICON[call.status]} size="sm" className={call.status === 'running' ? 'ui-spin' : undefined} />
        <span className="ai-tool-name">{call.label ? t.bi(call.label) : call.name}</span>
        <span className="ai-tool-id ui-mono">{call.name}</span>
        <span className="ai-tool-status">{toolStatusLabel(call.status)}</span>
        {call.resultChars != null && call.status === 'done' && <span className="ui-faint ui-mono">{fmtNum(call.resultChars)} {t('Zeichen zurück', 'chars back')}</span>}
      </button>
      {call.note && <p className="ai-tool-note">{call.note}</p>}
      {call.effects.length > 0 && <ul className="ai-tool-effects">{call.effects.map((e, i) => <li key={i}>{e.label}</li>)}</ul>}
      {(open || call.status === 'awaiting') && <pre className="ai-tool-input" aria-label={t('Eingabe des Werkzeugs', 'Tool input')}>{input}</pre>}
      {call.status === 'awaiting' && pending && (
        <div className="ai-tool-decide" role="group" aria-label={t('Entscheidung über den Werkzeugaufruf', 'Decision on the tool call')}>
          <span>{t('Ausführen?', 'Execute?')}</span>
          <Button size="sm" variant="primary" icon={Check} loading={busy === 'yes'} disabled={!!busy} onClick={() => void decide(true)}>{t('Ausführen', 'Execute')}</Button>
          <Button size="sm" icon={X} loading={busy === 'no'} disabled={!!busy} onClick={() => void decide(false)}>{t('Ablehnen', 'Decline')}</Button>
        </div>
      )}
    </li>
  );
}

/* ── Fehler mit nächstem Schritt ──────────────────────────────────────── */
function ErrorBanner({ error, convId, canRetry }: { error: AiErrorView; convId: string; canRetry: boolean }) {
  const t = useT();
  const now = useNow(1000);
  const wait = error.retryAt && error.retryAt > now ? Math.ceil((error.retryAt - now) / 1000) : 0;
  let action: React.ReactNode = null;
  switch (error.kind) {
    case 'missing_key': case 'auth': action = <Button size="sm" variant="primary" onClick={() => showKeyDialog(true)}>{t('Schlüssel prüfen', 'Check key')}</Button>; break;
    case 'model_required': action = <Button size="sm" onClick={() => openAiTab('usage')}>{t('Modell zuweisen', 'Assign model')}</Button>; break;
    case 'budget': action = <Button size="sm" onClick={() => openAiTab('usage')}>{t('Budget ansehen', 'View budget')}</Button>; break;
    case 'rate_limited': case 'overloaded': case 'server': case 'network': case 'timeout':
      action = canRetry ? <Button size="sm" icon={RefreshCw} disabled={wait > 0} onClick={() => void retry(convId)}>{wait > 0 ? t(`Erneut in ${wait} s`, `Retry in ${wait} s`) : t('Erneut versuchen', 'Retry')}</Button> : null;
      break;
  }
  return <ErrorState compact title={aiFailLabel(error.kind)} detail={error.message} actions={action} />;
}

/* ── Nachrichten ──────────────────────────────────────────────────────── */
const Prompt = memo(function Prompt({ m }: { m: ChatMessage }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const scope = m.scope ?? [];
  const tokens = scope.reduce((n, s) => n + s.tokens, 0);
  const chars = scope.reduce((n, s) => n + s.chars, 0);
  const own = scope.filter((s) => s.own);
  return (
    <article className="ai-msg is-user">
      <header className="ai-msg-head">
        <Icon icon={User} size="sm" />
        <span className="ai-msg-who">{t('Frage', 'Question')}</span>
        <time className="ai-msg-time" dateTime={new Date(m.at).toISOString()} title={fmtDateTime(m.at)}>{fmtTime(m.at)}</time>
      </header>
      <p className="ai-msg-text">{m.text}</p>
      {scope.length > 0 && (
        <div className="ai-msg-scope">
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon icon={open ? ChevronDown : ChevronRight} size="sm" />
            {t('Gesendet', 'Sent')}: {fmtNum(chars)} {t('Zeichen', 'chars')} · ~{fmtTok(tokens)} {t('Tokens', 'tokens')}
            {own.length > 0 && <Badge tone="warn">{own.length} {t('eigene', 'own')}</Badge>}
            {m.toolAccess && <span className="ui-faint">· {m.toolAccess === 'none' && m.webSearch ? t('Nur Websuche', 'Web search only') : toolAccessLabel(m.toolAccess).label}</span>}
          </button>
          {m.webSearch && <Badge tone="info" icon={Globe} title={t('Für diese Frage war die Websuche freigegeben.', 'Web search was released for this question.')}>{t('Websuche freigegeben', 'web search released')}</Badge>}
          {open && (
            <ul className="ai-msg-scope-list">
              {scope.map((s, i) => (
                <li key={i} className={s.own ? 'is-own' : undefined}>
                  <span className="ai-scope-kind">{sectionKindLabel(s.kind)}</span>
                  <span className="ai-msg-scope-label">{s.label}{s.detail && <small> · {s.detail}</small>}</span>
                  <span className="ui-mono ui-faint">{fmtNum(s.chars)} / ~{fmtTok(s.tokens)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </article>
  );
});

function Answer({ m, convId, pendingIds, last, busy }: { m: ChatMessage; convId: string; pendingIds: Set<string>; last: boolean; busy: boolean }) {
  const t = useT();
  const u = m.usage;
  const searches = m.webSearches ?? [];
  const webSources = m.webSources ?? [];
  const fromWeb = searches.length > 0 || webSources.length > 0;
  // `pause_turn` ohne Fehler: Die Antwort geht in der nächsten Nachricht derselben Frage weiter
  const paused = m.stopReason === 'pause_turn' && !m.error;
  const stuck = m.stopReason === 'pause_turn' && m.error?.kind === 'truncated';
  const stop = paused ? t('unterbrochen, wird in der nächsten Antwort fortgesetzt', 'paused, continued in the next answer') : stopLabel(m.stopReason);
  const [webOpen, setWebOpen] = useState(webSources.length <= 6);
  const [resuming, setResuming] = useState(false);
  const jumpToWeb = (n: number) => {
    setWebOpen(true);
    // nach dem Aufklappen zeichnen lassen, dann zur Quelle springen
    requestAnimationFrame(() => {
      const el = document.getElementById(webSourceDomId(m.id, n));
      el?.scrollIntoView({ block: 'nearest' });
      el?.focus({ preventScroll: true });
    });
  };
  const resume = async () => {
    setResuming(true);
    try { await retry(convId); } finally { setResuming(false); }
  };
  return (
    <article className={cx('ai-msg is-ai', paused && 'is-paused')} aria-label={t('Antwort von GOTHAM AI', 'Answer from GOTHAM AI')}>
      <header className="ai-msg-head">
        <Icon icon={Bot} size="sm" />
        <span className="ai-msg-who">GOTHAM AI</span>
        <AiMark />
        {fromWeb && <WebMark />}
        {u && <span className="ai-msg-model ui-mono">{u.model.replace(/^claude-/, '')}</span>}
        <time className="ai-msg-time" dateTime={new Date(m.at).toISOString()} title={fmtDateTime(m.at)}>{fmtTime(m.at)}</time>
      </header>
      {searches.length > 0 && <WebSearchSteps calls={searches} />}
      {m.text.trim() && <AnswerBody m={m} onWebRef={jumpToWeb} />}
      {m.toolCalls && m.toolCalls.length > 0 && (
        <ol className="ai-tools" aria-label={t('Werkzeugaufrufe', 'Tool calls')}>
          {m.toolCalls.map((c) => <ToolStep key={c.id} call={c} convId={convId} pending={pendingIds.has(c.id)} />)}
        </ol>
      )}
      {m.sources && <Sources sources={m.sources} />}
      <WebSources sources={webSources} convId={convId} messageId={m.id} open={webOpen} onToggle={() => setWebOpen((o) => !o)} />
      {m.error && m.error.kind !== 'aborted' && (
        <ErrorState
          compact title={aiFailLabel(m.error.kind)} detail={m.error.message}
          actions={stuck && last && !busy ? <Button size="sm" icon={RefreshCw} loading={resuming} onClick={() => void resume()}>{t('Fortsetzen', 'Continue')}</Button> : undefined}
        />
      )}
      <footer className="ai-msg-foot">
        {stop && <span className={cx('ai-msg-stop', m.stopReason !== 'end_turn' && !paused && 'is-warn', paused && 'is-paused')}>{stop}</span>}
        {u && (
          <span className="ai-msg-usage" title={t('Verbrauch dieses Aufrufs laut Antwort der API', 'Usage of this request as reported by the API')}>
            {fmtTok(u.input + u.cacheRead + u.cacheWrite)} {t('ein', 'in')}{u.cacheRead > 0 && ` (${fmtTok(u.cacheRead)} ${t('aus Cache', 'cached')})`} · {fmtTok(u.output)} {t('aus', 'out')}
            {(u.webSearches ?? 0) > 0 && <> · <span className="ai-msg-websearch">{webSearchCount(u.webSearches!)}</span></>}
            {' · '}<b>{usdOrUnknown(u.costUsd, u.priceKnown)}</b>
          </span>
        )}
      </footer>
    </article>
  );
}

/** Stand der Websuche während des Streamens: laufende Suchanfrage, danach Zahl der angekommenen Ergebnisse */
function LiveWeb({ web }: { web: StreamingWeb }) {
  const t = useT();
  const parts = [
    ...(web.done > 0 ? [web.done === 1 ? t('1 Suche mit Ergebnis', '1 search with result') : t(`${web.done} Suchen mit Ergebnis`, `${web.done} searches with result`)] : []),
    ...(web.failed > 0 ? [web.failed === 1 ? t('1 Suche fehlgeschlagen', '1 search failed') : t(`${web.failed} Suchen fehlgeschlagen`, `${web.failed} searches failed`)] : []),
  ];
  return (
    <p className={cx('ai-web-live', web.failed > 0 && 'has-failed')} role="status">
      <Icon icon={web.query ? LoaderCircle : Globe} size="sm" className={web.query ? 'ui-spin' : undefined} />
      {web.query
        ? <span>{t('Suche im Web', 'Searching the web')}: <q>{web.query}</q></span>
        : <span>{parts.length ? null : t('Websuche freigegeben, noch keine Suche', 'Web search released, no search yet')}</span>}
      {parts.length > 0 && <span className="ai-web-live-count">{parts.join(' · ')}</span>}
    </p>
  );
}

/**
 * Laufender Text über alle Textblöcke einer Antwort. Die Logik liefert je Ereignis den Stand des aktuellen Blocks (bei Zitaten
 * entstehen mehrere Blöcke); beginnt ein neuer Block, wird der vorige vorne angehängt. Leerer Stand = neue Runde.
 */
function useStreamText(snapshot: string | null): string {
  const acc = useRef({ done: '', last: '' });
  if (!snapshot) { acc.current = { done: '', last: '' }; return ''; }
  const a = acc.current;
  if (snapshot.startsWith(a.last)) a.last = snapshot;
  else { a.done += a.last; a.last = snapshot; }
  return a.done + a.last;
}

/* ── Verlauf ──────────────────────────────────────────────────────────── */
export function Thread({ state, empty }: { state: ChatState; empty: React.ReactNode }) {
  const t = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const pendingIds = useMemo(() => new Set(state.pending.map((p) => p.id)), [state.pending]);
  const visible = state.messages.filter((m) => m.kind !== 'tool_results');
  const streamText = useStreamText(state.streaming?.text ?? null);
  const live = useMemo(() => (streamText ? streamHtml(streamText) : ''), [streamText]);
  // Bleibt unten, solange der Nutzer nicht hochgescrollt hat
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [visible.length, live, state.status, state.pending.length]);
  const busy = state.status === 'sending' || state.status === 'retrying' || state.status === 'awaiting_confirmation';
  const lastPrompt = [...state.messages].reverse().find((m) => m.kind === 'prompt');
  const lastAnswer = state.messages.at(-1);
  const canRetry = !!lastPrompt && !(lastAnswer?.role === 'assistant' && !lastAnswer.error && !lastAnswer.toolCalls);

  if (state.status === 'loading' && !state.loaded) return <LoadingState title={t('Verlauf wird geladen', 'Loading conversation')} />;
  if (!visible.length && !busy && !state.error) return <div className="ai-thread is-empty">{empty}</div>;

  return (
    <div
      ref={scroller} className="ai-thread" role="log" aria-live="polite" aria-busy={busy} aria-label={t('Verlauf der Unterhaltung', 'Conversation history')}
      onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
    >
      {visible.map((m, i) => (m.role === 'user' ? <Prompt key={m.id} m={m} /> : <Answer key={m.id} m={m} convId={state.convId} pendingIds={pendingIds} last={i === visible.length - 1} busy={busy} />))}
      {(state.status === 'sending' || state.status === 'retrying') && (
        <article className="ai-msg is-ai is-live" aria-label={t('Laufende Antwort', 'Answer in progress')}>
          <header className="ai-msg-head">
            <Icon icon={LoaderCircle} size="sm" className="ui-spin" />
            <span className="ai-msg-who">GOTHAM AI</span>
            <AiMark />
            <span className="ai-msg-live">
              {state.status === 'retrying' && state.retry
                ? t(`Versuch ${state.retry.attempt + 1}, Wartezeit ${Math.ceil(state.retry.waitMs / 1000)} s: ${state.retry.message}`, `Attempt ${state.retry.attempt + 1}, waiting ${Math.ceil(state.retry.waitMs / 1000)} s: ${state.retry.message}`)
                : streamText ? t('Antwort läuft', 'Answer streaming') : t('Warte auf die erste Antwort', 'Waiting for the first response')}
              {(state.streaming?.citations ?? 0) > 0 && ` · ${state.streaming!.citations} ${t('Zitate, werden nach Abschluss geprüft', 'citations, checked when complete')}`}
            </span>
            <Button size="sm" icon={CircleStop} onClick={() => abort(state.convId)}>{t('Abbrechen', 'Cancel')}</Button>
          </header>
          {state.streaming?.web && <LiveWeb web={state.streaming.web} />}
          {live && <div className="ai-md is-streaming" dangerouslySetInnerHTML={{ __html: live }} />}
        </article>
      )}
      {state.status === 'awaiting_confirmation' && (
        <div className="ai-await" role="status">
          <Icon icon={Wrench} size="sm" />
          <span>{t(`${state.pending.length} Werkzeugaufruf(e) warten auf deine Entscheidung. Erst danach geht es weiter.`, `${state.pending.length} tool call(s) await your decision. Only then does it continue.`)}</span>
          <Button size="sm" icon={CircleStop} onClick={() => abort(state.convId)}>{t('Anfrage abbrechen', 'Cancel request')}</Button>
        </div>
      )}
      {state.error && state.status === 'error' && <ErrorBanner error={state.error} convId={state.convId} canRetry={canRetry} />}
    </div>
  );
}

/** Leerer Verlauf: kurze Anleitung, keine Beispielantworten */
export function ThreadEmpty({ compact }: { compact?: boolean }) {
  const t = useT();
  return (
    <EmptyState
      compact={compact} icon={Bot} title={t('Noch keine Frage in dieser Unterhaltung', 'No question in this conversation yet')}
      detail={t('Frage stellen oder eine Schnellaktion wählen. Vor dem Senden eigener Inhalte zeigt GOTHAM AI den Umfang und wartet auf deine Bestätigung.', 'Ask a question or pick a quick action. Before your own content is sent, GOTHAM AI shows the scope and waits for your confirmation.')}
    />
  );
}
