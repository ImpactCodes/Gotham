/**
 * Ansicht WATCHLISTS (Anforderung 24): links die gespeicherten Themenbeobachtungen mit ungelesenen Alarmen, rechts Alarme
 * mit Erklärung, Änderungsvergleich des letzten Laufs und das Formular. „Jetzt prüfen“ läuft ohne Desktop-Meldung, weil das
 * Ergebnis ohnehin hier erscheint; Hintergrundläufe melden über `notify` (gedrosselt).
 */
import './watchlists.css';
import { useMemo, useState } from 'react';
import { Bell, BellOff, Bot, Eye, ListChecks, Pause, Play, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { fmtAgo, fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { toast, toastError, type MenuItem } from '@/core/store';
import {
  Badge, Button, confirmDialog, cx, EmptyState, ErrorState, IconButton, LoadingState, MenuButton, SearchField, Split, Tabs, Tooltip, useNow,
} from '@/ui';
import { AlertsPane } from './Alerts';
import {
  deleteWatchlist, PRIORITY_LABEL, requestBriefing, runWatchlist, saveWatchlist, WATCHLIST_TEMPLATES, type RunResult, type Watchlist,
} from './logic';
import { EMPTY_DRAFT, rememberRun, select, startNew, useUnreadTotal, useWatchlistList, useWlUi, type ListEntry, type WlTab } from './state';
import { WatchlistForm } from './WatchlistForm';

type T = ReturnType<typeof useT>;
const PRIO_TONE: Record<string, 'neutral' | 'info' | 'warn' | 'critical'> = { low: 'neutral', normal: 'info', high: 'warn', critical: 'critical' };
const intervalText = (sec: number, t: T) => (sec % 3600 === 0 ? t(`alle ${sec / 3600} h`, `every ${sec / 3600} h`) : t(`alle ${Math.round(sec / 60)} min`, `every ${Math.round(sec / 60)} min`));

function newMenu(t: T): MenuItem[] {
  return [
    { label: t('Leere Watchlist', 'Empty watchlist'), icon: Plus, run: () => startNew() },
    { separator: true },
    ...WATCHLIST_TEMPLATES.map((tpl): MenuItem => ({ label: t.bi(tpl), run: () => startNew(tpl.id, t.bi(tpl)) })),
  ];
}

/* ── Liste ────────────────────────────────────────────────────────────── */
function ListPane({ lists, loading, error, reload }: { lists: ListEntry[]; loading: boolean; error: string | null; reload: () => void }) {
  const t = useT();
  const now = useNow(60_000);
  const { selected, query } = useWlUi();
  const total = useUnreadTotal();
  const q = query.trim().toLowerCase();
  const shown = lists.filter((e) => !q || `${e.wl.name} ${e.wl.include.join(' ')}`.toLowerCase().includes(q));
  let body;
  if (error) body = <ErrorState compact title={t('Watchlists nicht lesbar', 'Watchlists not readable')} detail={error} onRetry={reload} />;
  else if (loading && !lists.length) body = <LoadingState compact />;
  else if (!lists.length) {
    body = (
      <EmptyState
        icon={ListChecks} title={t('Noch keine Watchlist', 'No watchlist yet')}
        detail={t('Eine Watchlist beobachtet gespeicherte Meldungen und amtliche Ereignisse nach Stichwörtern, Regionen und Quellen und meldet Neues mit Begründung.', 'A watchlist observes stored reports and official events by keywords, regions and sources and reports news with an explanation.')}
        actions={<MenuButton label={t('Neue Watchlist', 'New watchlist')} icon={Plus} variant="primary" items={() => newMenu(t)} />}
      />
    );
  } else {
    body = (
      <ul className="wl-list" aria-label={t('Watchlists', 'Watchlists')}>
        {shown.map(({ wl, unread }) => (
          <li key={wl.id}>
            <button type="button" className={cx('wl-item', selected === wl.id && 'is-selected', !wl.enabled && 'is-paused')} aria-current={selected === wl.id ? 'true' : undefined} onClick={() => select(wl.id)}>
              <span className="wl-item-head">
                <i className={cx('wl-dot', `is-${wl.priority}`)} aria-hidden />
                <span className="wl-item-name">{wl.name}</span>
                {unread > 0 && <span className="wl-unread" aria-label={t(`${unread} ungelesen`, `${unread} unread`)}>{fmtNum(unread)}</span>}
              </span>
              <span className="wl-item-meta">
                {wl.enabled ? intervalText(wl.intervalSec, t) : t('pausiert', 'paused')} · {wl.windowHours} h
                {wl.notify ? '' : ` · ${t('ohne Meldung', 'no notification')}`}
                {' · '}{wl.lastRunAt ? t(`geprüft ${fmtAgo(Math.min(wl.lastRunAt, now), now)}`, `checked ${fmtAgo(Math.min(wl.lastRunAt, now), now)}`) : t('noch nie geprüft', 'never checked')}
              </span>
            </button>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="wl-side">
      <div className="wl-side-bar">
        <MenuButton label={t('Neu', 'New')} icon={Plus} variant="primary" size="sm" items={() => newMenu(t)} />
        <SearchField value={query} onChange={(v) => useWlUi.setState({ query: v })} label={t('Watchlists filtern', 'Filter watchlists')} />
      </div>
      <button type="button" className={cx('wl-item is-all', selected === 'all' && 'is-selected')} onClick={() => select('all')}>
        <span className="wl-item-head"><Bell size={14} aria-hidden /><span className="wl-item-name">{t('Alle Alarme', 'All alerts')}</span>{total > 0 && <span className="wl-unread">{fmtNum(total)}</span>}</span>
      </button>
      <div className="wl-side-body">{body}</div>
      <footer className="wl-side-foot">{t(`${lists.length} Watchlists · ${lists.filter((e) => e.wl.enabled).length} aktiv`, `${lists.length} watchlists · ${lists.filter((e) => e.wl.enabled).length} active`)}</footer>
    </div>
  );
}

/* ── Änderungsvergleich ───────────────────────────────────────────────── */
function ChangesPane({ wl, run }: { wl: Watchlist; run: RunResult | undefined }) {
  const t = useT();
  if (!run) {
    return (
      <EmptyState
        icon={Eye} title={t('Noch kein Vergleich in dieser Sitzung', 'No comparison in this session yet')}
        detail={t(`„Jetzt prüfen“ vergleicht den Bestand mit dem gespeicherten Stand des letzten Laufs${wl.lastRunAt ? ` (${fmtDateTime(wl.lastRunAt)})` : ''} und zeigt hier, was neu ist, was sich geändert hat, was entfallen ist und welche Dubletten keinen Alarm auslösten. Ergebnisse der Hintergrundläufe stehen als Alarme im ersten Reiter.`, `“Check now” compares the stock with the saved state of the last run${wl.lastRunAt ? ` (${fmtDateTime(wl.lastRunAt)})` : ''} and shows what is new, what changed, what dropped out and which duplicates triggered no alert. Results of background runs are listed as alerts in the first tab.`)}
      />
    );
  }
  const reason = (r: string) => ({ expired: t('aus dem Zeitraum gefallen', 'left the period'), ended: t('beendet', 'ended'), deleted: t('gelöscht', 'deleted'), filtered: t('passt nicht mehr', 'no longer matches') })[r] ?? r;
  const block = (title: string, n: number, items: React.ReactNode[], tone: string) => (
    <section className={cx('wl-diff', tone)}>
      <header><span className="ui-caps">{title}</span><span className="wl-diff-n ui-mono">{n}</span></header>
      {n ? <ul>{items}</ul> : <p className="ui-faint">{t('nichts', 'nothing')}</p>}
    </section>
  );
  return (
    <div className="wl-changes">
      <p className="wl-note">
        {t(`Lauf ${fmtDateTime(run.at)}`, `Run ${fmtDateTime(run.at)}`)} · {run.previousRunAt ? t(`verglichen mit ${fmtDateTime(run.previousRunAt)}`, `compared with ${fmtDateTime(run.previousRunAt)}`) : t('erster Lauf', 'first run')}
        {' · '}{t(`${fmtNum(run.scanned.articles)} Meldungen und ${fmtNum(run.scanned.events)} Ereignisse gelesen, ${run.matched} Treffer`, `${fmtNum(run.scanned.articles)} reports and ${fmtNum(run.scanned.events)} events read, ${run.matched} hits`)}
        {run.truncated && <Badge tone="warn">{t('Lesemenge am Limit: ältere Einträge fehlen', 'read limit reached: older entries missing')}</Badge>}
        {run.skipped && <Badge tone="warn">{run.skipped === 'disabled' ? t('pausiert, nichts geprüft', 'paused, nothing checked') : t('nicht gefunden', 'not found')}</Badge>}
      </p>
      <div className="wl-diffs">
        {block(t('Neu', 'New'), run.diff.new.length, run.diff.new.map((s) => <li key={s.key}>{s.title}<span className="ui-dim"> · {s.kind === 'news' ? t('Meldung', 'report') : t('Ereignis', 'event')}</span></li>), 'is-new')}
        {block(t('Geändert', 'Changed'), run.diff.changed.length, run.diff.changed.map((s) => <li key={s.key}>{s.title}<span className="ui-dim"> · {s.changes.join('; ')}</span></li>), 'is-changed')}
        {block(t('Entfallen', 'Dropped'), run.diff.removed.length, run.diff.removed.map((s) => <li key={s.key}>{s.title}<span className="ui-dim"> · {reason(s.reason)}</span></li>), 'is-removed')}
        {block(t('Dubletten ohne Alarm', 'Duplicates without alert'), run.diff.duplicates.length, run.diff.duplicates.map((s) => <li key={s.key}>{s.title}<span className="ui-dim"> · {t('gleiche Meldung wie eine bereits gemeldete', 'same report as one already alerted')}</span></li>), 'is-dup')}
      </div>
      <p className="wl-note">
        {t(
          `${run.alerts.length} Alarme in diesem Lauf gespeichert. Treffer, zu denen schon ein Alarm vorliegt, werden nicht doppelt gespeichert. Manuelle Prüfung ohne Desktop-Meldung.`,
          `${run.alerts.length} alerts stored in this run. Hits that already have an alert are not stored twice. Manual check without desktop notification.`,
        )}
      </p>
      {run.afterConcurrentRun && (
        <p className="wl-note" role="status" data-wl="after-concurrent">
          <Badge tone="info">{t('nach Hintergrundlauf', 'after background run')}</Badge>{' '}
          {t(
            'Diese Prüfung hat auf einen gleichzeitig laufenden Hintergrundlauf gewartet und mit dessen Stand verglichen. Was dieser schon gemeldet hat, steht als Alarm im ersten Reiter und hier nicht noch einmal als neu.',
            'This check waited for a simultaneous background run and compared with its state. What that run already reported is listed as an alert in the first tab and not again as new here.',
          )}
        </p>
      )}
    </div>
  );
}

/* ── Kopf einer Watchlist ─────────────────────────────────────────────── */
function DetailHead({ wl, unread }: { wl: Watchlist; unread: number }) {
  const t = useT();
  const [running, setRunning] = useState(false);
  const aiEnabled = useSetting('ai.enabled');
  const run = async () => {
    setRunning(true);
    try {
      const r = await runWatchlist(wl.id, { notify: false });
      rememberRun(r);
      useWlUi.setState({ tab: 'changes' });
      const found = r.diff.new.length + r.diff.changed.length;
      toast(found ? 'ok' : 'info', found
        ? t(`${r.diff.new.length} neu, ${r.diff.changed.length} geändert · ${r.alerts.length} Alarme gespeichert`, `${r.diff.new.length} new, ${r.diff.changed.length} changed · ${r.alerts.length} alerts stored`)
        : t('Keine neuen oder geänderten Treffer', 'No new or changed hits'));
    } catch (e) {
      toastError(t('Prüfung fehlgeschlagen', 'Check failed'), e);
    } finally {
      setRunning(false);
    }
  };
  const toggle = async () => {
    try { await saveWatchlist({ ...wl, enabled: !wl.enabled }); } catch (e) { toastError(t('Nicht gespeichert', 'Not saved'), e); }
  };
  const remove = async () => {
    if (!(await confirmDialog({ title: t('Watchlist löschen?', 'Delete watchlist?'), text: t(`„${wl.name}“ und alle ihre Alarme werden gelöscht.`, `“${wl.name}” and all its alerts will be deleted.`), confirm: t('Löschen', 'Delete'), danger: true }))) return;
    try { await deleteWatchlist(wl.id); select('all'); toast('ok', t('Watchlist gelöscht', 'Watchlist deleted')); } catch (e) { toastError(t('Nicht gelöscht', 'Not deleted'), e); }
  };
  const briefingReason = !aiEnabled ? t('GOTHAM AI ist in den Einstellungen deaktiviert', 'GOTHAM AI is disabled in settings')
    : !wl.aiBriefing ? t('Erst unter „Bearbeiten“ das KI-Briefing ausdrücklich erlauben', 'First explicitly allow the AI briefing under “Edit”') : null;
  return (
    <header className="wl-head">
      <div className="wl-head-title">
        <h3>{wl.name}</h3>
        <div className="wl-head-badges">
          <Badge tone={PRIO_TONE[wl.priority]}>{t.bi(PRIORITY_LABEL[wl.priority])}</Badge>
          {wl.enabled ? <Badge tone="accent">{t('aktiv', 'active')}</Badge> : <Badge tone="warn">{t('pausiert', 'paused')}</Badge>}
          {!wl.notify && <Badge icon={BellOff}>{t('ohne Meldung', 'no notification')}</Badge>}
          {wl.aiBriefing && <Badge tone="ai" icon={Bot}>{t('KI-Briefing erlaubt', 'AI briefing allowed')}</Badge>}
          <span className="ui-mono ui-dim">{intervalText(wl.intervalSec, t)} · {wl.windowHours} h · {wl.lastRunAt ? t(`zuletzt ${fmtDateTime(wl.lastRunAt)}`, `last ${fmtDateTime(wl.lastRunAt)}`) : t('noch nie geprüft', 'never checked')}{unread ? t(` · ${unread} ungelesen`, ` · ${unread} unread`) : ''}</span>
        </div>
      </div>
      <span className="ui-spacer" />
      <Button size="sm" variant="primary" icon={RefreshCw} loading={running} onClick={() => void run()}>{t('Jetzt prüfen', 'Check now')}</Button>
      <Tooltip content={briefingReason ?? t('Öffnet GOTHAM AI mit vorbereiteter Frage zu den Alarmen; gesendet wird erst nach Ihrer Bestätigung dort.', 'Opens GOTHAM AI with a prepared question about the alerts; sent only after your confirmation there.')}>
        <span><Button size="sm" variant="ai" icon={Bot} disabled={!!briefingReason} onClick={() => void requestBriefing(wl).catch((e) => toastError(t('Briefing nicht vorbereitet', 'Briefing not prepared'), e))}>{t('KI-Briefing', 'AI briefing')}</Button></span>
      </Tooltip>
      <IconButton icon={wl.enabled ? Pause : Play} label={wl.enabled ? t('Pausieren', 'Pause') : t('Fortsetzen', 'Resume')} onClick={() => void toggle()} />
      <IconButton icon={Trash2} danger label={t('Löschen', 'Delete')} onClick={() => void remove()} />
    </header>
  );
}

/* ── Gesamtansicht ────────────────────────────────────────────────────── */
export default function WatchlistsView() {
  const t = useT();
  const { data: lists, loading, error, reload } = useWatchlistList();
  const { selected, tab, draft, lastRuns } = useWlUi();
  const names = useMemo(() => Object.fromEntries(lists.map((e) => [e.wl.id, e.wl.name])), [lists]);
  const entry = lists.find((e) => e.wl.id === selected) ?? null;

  let right;
  if (selected === 'new') {
    right = (
      <div className="wl-main">
        <header className="wl-head"><div className="wl-head-title"><h3>{t('Neue Watchlist', 'New watchlist')}</h3></div></header>
        <div className="wl-scroll">
          <WatchlistForm key={JSON.stringify(draft)} initial={draft ?? EMPTY_DRAFT} isNew onSaved={(wl) => useWlUi.setState({ selected: wl.id, tab: 'alerts', draft: null })} onCancel={() => select('all')} />
        </div>
      </div>
    );
  } else if (selected !== 'all' && !entry) {
    right = loading ? <LoadingState /> : <EmptyState title={t('Watchlist nicht gefunden', 'Watchlist not found')} actions={<Button onClick={() => select('all')}>{t('Alle Alarme', 'All alerts')}</Button>} />;
  } else if (!entry) {
    right = (
      <div className="wl-main">
        <header className="wl-head"><div className="wl-head-title"><h3>{t('Alle Alarme', 'All alerts')}</h3><span className="ui-dim">{t('aus allen Watchlists, neueste zuerst', 'from all watchlists, newest first')}</span></div></header>
        <div className="wl-main-body"><AlertsPane watchlistId={null} names={names} /></div>
      </div>
    );
  } else {
    const { wl, unread } = entry;
    right = (
      <div className="wl-main">
        <DetailHead wl={wl} unread={unread} />
        <div className="wl-tabs">
          <Tabs
            label={t('Bereiche der Watchlist', 'Sections of the watchlist')} value={tab} onChange={(v) => useWlUi.setState({ tab: v as WlTab })}
            items={[
              { id: 'alerts', label: t('Alarme', 'Alerts'), count: unread || undefined },
              { id: 'changes', label: t('Änderungen', 'Changes') },
              { id: 'edit', label: t('Bearbeiten', 'Edit') },
            ]}
          />
        </div>
        <div className="wl-main-body">
          {tab === 'edit' ? (
            <div className="wl-scroll"><WatchlistForm key={`${wl.id}:${wl.updatedAt}`} initial={wl} isNew={false} onSaved={() => useWlUi.setState({ tab: 'alerts' })} onCancel={() => useWlUi.setState({ tab: 'alerts' })} /></div>
          ) : tab === 'changes' ? <div className="wl-scroll"><ChangesPane wl={wl} run={lastRuns[wl.id]} /></div>
            : <AlertsPane watchlistId={wl.id} names={names} />}
        </div>
      </div>
    );
  }

  return (
    <div className="wl-view">
      <Split
        direction="row"
        items={[
          { id: 'lists', min: 220, share: 0.24, node: <ListPane lists={lists} loading={loading} error={error} reload={reload} /> },
          { id: 'main', min: 520, share: 0.76, node: right },
        ]}
      />
    </div>
  );
}
