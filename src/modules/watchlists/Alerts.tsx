/**
 * Alarme einer Watchlist (oder aller) mit nachvollziehbarer Erklärung (Anforderung 24): welche neue Information ausgelöst
 * hat, welches Stichwort wo stand, welche Region mit welcher Grundlage, welcher Quellenfilter, welcher Zeitraum, warum kein
 * Ausschlussbegriff griff und wie viele unabhängige Herkünfte es gibt. Mehrere Redaktionen sind keine Bestätigung.
 */
import { useEffect, useMemo, type ReactNode } from 'react';
import { CheckCheck, Copy, ExternalLink, FolderPlus, Newspaper } from 'lucide-react';
import { addToCase, openExternal } from '@/core/actions';
import { fmtAgo, fmtDateTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { openWindow, toast, toastError } from '@/core/store';
import {
  Badge, Button, Checkbox, cx, EmptyState, ErrorState, IconButton, LoadingState, ProvenanceMark, Section, Split, useNow, VirtualList,
} from '@/ui';
import { explain, markRead, parseExplanation, PRIORITY_LABEL, type AlertExplanation, type AlertRow, type ChangeKind, type KeywordHit } from './logic';
import { useAlerts, useWlUi } from './state';

type T = ReturnType<typeof useT>;
const PRIO_TONE: Record<string, 'neutral' | 'info' | 'warn' | 'critical'> = { low: 'neutral', normal: 'info', high: 'warn', critical: 'critical' };
export const changeLabel = (c: ChangeKind | undefined, t: T) => (c === 'new' ? t('Neu', 'New') : c === 'changed' ? t('Geändert', 'Changed') : c === 'ended' ? t('Nicht mehr aktuell', 'No longer current') : t('Alarm', 'Alert'));
const BASIS: Record<string, [string, string]> = {
  place: ['Ort im Titel (Ortsverzeichnis)', 'place in headline (gazetteer)'], scene: ['Land laut Titel', 'country per headline'],
  feed: ['Berichtsgebiet des Feeds', 'reporting area of the feed'], text: ['Nennung im Text', 'mention in text'],
  event: ['Daten der Quelle', 'source data'], coords: ['Koordinate', 'coordinate'],
};
const FIELD: Record<string, [string, string]> = { title: ['im Titel', 'in title'], summary: ['im Anriss', 'in teaser'], category: ['in der Kategorie', 'in category'], region: ['im Gebiet', 'in area'], type: ['in der Ereignisart', 'in event type'] };
const WINDOW_BASIS: Record<string, [string, string]> = { published: ['veröffentlicht', 'published'], fetched: ['abgerufen (Datum der Meldung unbekannt)', 'retrieved (report date unknown)'], event: ['Ereigniszeit', 'event time'], seen: ['zuletzt gesehen', 'last seen'] };

/** Fundstelle mit hervorgehobenem Treffer; reiner Text, nie HTML */
function Excerpt({ hit }: { hit: KeywordHit }) {
  const i = hit.excerpt.toLowerCase().indexOf(hit.matched.toLowerCase());
  if (!hit.matched || i < 0) return <span>„{hit.excerpt}“</span>;
  return <span>„{hit.excerpt.slice(0, i)}<mark className="wl-mark">{hit.excerpt.slice(i, i + hit.matched.length)}</mark>{hit.excerpt.slice(i + hit.matched.length)}“</span>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="wl-exp-row"><dt>{label}</dt><dd>{children}</dd></div>;
}

function openTrigger(f: AlertExplanation, a: AlertRow) {
  if (f.trigger.refKind === 'article' && registry.windows.has('article')) return void openWindow('article', { id: f.trigger.refId }, { id: `article:${f.trigger.refId}` });
  const url = f.trigger.url ?? a.url;
  if (url) void openExternal(url);
}

export function AlertDetail({ alert }: { alert: AlertRow }) {
  const t = useT();
  const { lines, facts: f } = useMemo(() => explain(alert), [alert]);
  if (!f) {
    return (
      <div className="wl-exp">
        <h3 className="wl-exp-title">{alert.title}</h3>
        <ul className="wl-lines">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      </div>
    );
  }
  const tr = f.trigger;
  return (
    <article className="wl-exp" aria-label={t('Erklärung des Alarms', 'Alert explanation')}>
      <header className="wl-exp-head">
        <div className="wl-exp-badges">
          <Badge tone={f.change === 'ended' ? 'neutral' : 'accent'}>{changeLabel(f.change, t)}</Badge>
          <Badge tone={PRIO_TONE[alert.priority] ?? 'neutral'}>{t.bi(PRIORITY_LABEL[alert.priority] ?? PRIORITY_LABEL.normal)}</Badge>
          <span className="ui-mono ui-dim">{fmtDateTime(alert.created_at)}</span>
          <span className="ui-spacer" />
          <ProvenanceMark kind="derived" />
        </div>
        <h3 className="wl-exp-title ui-selectable">{alert.title}</h3>
        <p className="wl-exp-sub">
          {t(`Watchlist „${f.watchlist.name}“`, `Watchlist “${f.watchlist.name}”`)} · {f.previousRunAt ? t(`Vergleich mit dem Lauf vom ${fmtDateTime(f.previousRunAt)}`, `compared with the run of ${fmtDateTime(f.previousRunAt)}`) : t('erster Lauf: alle Treffer gelten als neu', 'first run: all hits count as new')}
        </p>
      </header>

      <section className="wl-trigger">
        <span className="ui-caps">{t('Was hat ausgelöst', 'What triggered it')}</span>
        <strong className="ui-selectable">{tr.title}</strong>
        <dl className="wl-exp-list">
          <Row label={t('Art', 'Kind')}>{tr.refKind === 'article' ? t('Meldung', 'Report') : t('Ereignis', 'Event')}{tr.severity ? t(` · Stufe ${tr.severity}`, ` · level ${tr.severity}`) : ''}{tr.status ? ` · ${tr.status}` : ''}</Row>
          <Row label={t('Quelle', 'Source')}>{tr.source || t('unbekannte Quelle', 'unknown source')}</Row>
          <Row label={t('Veröffentlicht', 'Published')}>{tr.publishedAt != null ? <span className="ui-mono">{fmtDateTime(tr.publishedAt)}</span> : tr.dateUnknown ? <span className="wl-warn">{t('Datum unbekannt', 'date unknown')}</span> : '–'}</Row>
          <Row label={t('Abgerufen', 'Retrieved')}>{tr.fetchedAt != null ? <span className="ui-mono">{fmtDateTime(tr.fetchedAt)}</span> : '–'}</Row>
        </dl>
        <div className="wl-trigger-actions">
          {(tr.refKind === 'article' && registry.windows.has('article')) && <Button size="sm" icon={Newspaper} onClick={() => openTrigger(f, alert)}>{t('Meldung öffnen', 'Open report')}</Button>}
          {(tr.url ?? alert.url) && <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => void openExternal((tr.url ?? alert.url)!)}>{t('Original', 'Original')}</Button>}
          <IconButton size="sm" variant="outline" icon={FolderPlus} label={t('In die Akte', 'Add to case')} onClick={() => void addToCase({ kind: tr.refKind === 'article' ? 'article' : 'event', id: tr.refId, label: tr.title })} />
        </div>
      </section>

      {f.changes.length > 0 && (
        <section className="wl-exp-sec">
          <span className="ui-caps">{t('Gegenüber dem letzten Lauf', 'Compared with the last run')}</span>
          <ul className="wl-lines">{f.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
        </section>
      )}

      <section className="wl-exp-sec">
        <span className="ui-caps">{t('Warum diese Meldung passt', 'Why this report matches')}</span>
        <dl className="wl-exp-list">
          <Row label={t('Stichwort', 'Keyword')}>
            {f.keywords.length ? (
              <ul className="wl-hits">{f.keywords.map((k, i) => <li key={i}><b className="ui-mono">{k.term}</b> {t.bi({ de: FIELD[k.field]?.[0] ?? k.field, en: FIELD[k.field]?.[1] ?? k.field })}: <Excerpt hit={k} /></li>)}</ul>
            ) : f.change === 'ended' ? '–' : t('keine Stichwörter festgelegt: jede Meldung, die Region, Quelle und Zeitraum erfüllt', 'no keywords set: every report matching region, source and period')}
          </Row>
          <Row label={t('Region', 'Region')}>
            {f.region ? <>{f.region.label} <span className="ui-dim">({t.bi({ de: BASIS[f.region.basis]?.[0] ?? f.region.basis, en: BASIS[f.region.basis]?.[1] ?? f.region.basis })}: {f.region.detail})</span></> : t('keine Beschränkung', 'no restriction')}
          </Row>
          <Row label={t('Quellenfilter', 'Source filter')}>{f.sourceRule ? <span className="ui-mono">{f.sourceRule}</span> : t('alle Quellen zugelassen', 'all sources allowed')}</Row>
          <Row label={t('Zeitraum', 'Period')}>
            {t(`letzte ${f.window.hours} h ab ${fmtDateTime(f.window.from)}`, `last ${f.window.hours} h from ${fmtDateTime(f.window.from)}`)}; {t.bi({ de: WINDOW_BASIS[f.window.basis]?.[0] ?? f.window.basis, en: WINDOW_BASIS[f.window.basis]?.[1] ?? f.window.basis })} {fmtDateTime(f.window.time)}
          </Row>
          <Row label={t('Ausschluss', 'Exclusion')}>
            {f.exclusions.checked.length
              ? t(`keiner von ${f.exclusions.checked.map((x) => `„${x}“`).join(', ')} in Titel oder Anriss`, `none of ${f.exclusions.checked.map((x) => `“${x}”`).join(', ')} in title or teaser`)
              : t('keine Ausschlussbegriffe festgelegt', 'no exclusion terms set')}
            {f.exclusions.excludedCopies.length > 0 && (
              <ul className="wl-hits">{f.exclusions.excludedCopies.map((x, i) => <li key={i}>{t(`nicht gewertet: „${x.title}“ (${x.publisher}) wegen „${x.term}“`, `not counted: “${x.title}” (${x.publisher}) due to “${x.term}”`)}</li>)}</ul>
            )}
          </Row>
        </dl>
      </section>

      {f.story.kind === 'news' && (
        <section className="wl-exp-sec">
          <span className="ui-caps">{t('Herkunft', 'Provenance')}</span>
          <dl className="wl-exp-list">
            <Row label={t('Meldungen', 'Reports')}>{t(`${f.story.articles} von ${f.story.publishers.length} Redaktion(en), davon ${f.story.independent} unabhängige Herkunft(en)`, `${f.story.articles} from ${f.story.publishers.length} newsroom(s), ${f.story.independent} independent origin(s)`)}</Row>
            {f.story.publishers.length > 0 && <Row label={t('Redaktionen', 'Newsrooms')}>{f.story.publishers.join(' · ')}</Row>}
            {f.story.agencies.length > 0 && <Row label={t('Agentur', 'Agency')}>{f.story.agencies.join(', ')}</Row>}
            {f.story.copies.length > 0 && <Row label={t('Ohne eigenen Alarm', 'Without own alert')}>{f.story.copies.slice(0, 8).map((c) => `„${c.title}“ (${c.publisher})`).join('; ')}{f.story.copies.length > 8 ? t(` und ${f.story.copies.length - 8} weitere`, ` and ${f.story.copies.length - 8} more`) : ''}</Row>}
          </dl>
          <p className="wl-note">{t('Mehrere Redaktionen sind keine Bestätigung: Übernahmen derselben Agenturmeldung zählen als eine Herkunft.', 'Several newsrooms are no confirmation: copies of the same agency report count as one origin.')}</p>
        </section>
      )}

      <Section title={t('Erklärung als Text', 'Explanation as text')} defaultOpen={false} actions={<IconButton size="sm" icon={Copy} label={t('Kopieren', 'Copy')} onClick={() => void navigator.clipboard?.writeText(lines.join('\n')).then(() => toast('ok', t('Erklärung kopiert', 'Explanation copied')), () => toast('error', t('Kopieren nicht möglich', 'Copy failed')))} />}>
        <ul className="wl-lines is-plain">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      </Section>
    </article>
  );
}

function AlertItem({ a, f, now, showList, listName }: { a: AlertRow; f: AlertExplanation | null; now: number; showList: boolean; listName?: string }) {
  const t = useT();
  return (
    <div className={cx('wl-alert', !a.read_at && 'is-unread')}>
      <div className="wl-alert-meta">
        <i className={cx('wl-dot', `is-${a.priority}`)} aria-hidden />
        <span className="wl-alert-kind">{changeLabel(f?.change, t)}</span>
        {showList && listName && <span className="wl-alert-list ui-truncate">{listName}</span>}
        <span className="ui-spacer" />
        <span className="ui-mono ui-dim" title={fmtDateTime(a.created_at)}>{fmtAgo(Math.min(a.created_at, now), now)}</span>
      </div>
      <div className="wl-alert-title">{a.title}</div>
      {f && <div className="wl-alert-src ui-truncate">{f.trigger.source}{f.keywords[0] ? ` · „${f.keywords[0].matched}“` : ''}{f.region ? ` · ${f.region.label}` : ''}</div>}
    </div>
  );
}

export function AlertsPane({ watchlistId, names }: { watchlistId: string | null; names: Record<string, string> }) {
  const t = useT();
  const now = useNow(60_000);
  const { alertId, unreadOnly } = useWlUi();
  const { data, loading, error, reload } = useAlerts(watchlistId, unreadOnly);
  const parsed = useMemo(() => new Map(data.map((a) => [a.id, parseExplanation(a.explanation)])), [data]);
  const current = data.find((a) => a.id === alertId) ?? null;

  useEffect(() => {
    if (current && !current.read_at) markRead([current.id]).catch((e) => toastError(t('Nicht als gelesen markiert', 'Not marked as read'), e));
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const unread = data.filter((a) => !a.read_at).map((a) => a.id);
  let list: ReactNode;
  if (error) list = <ErrorState title={t('Alarme nicht lesbar', 'Alerts not readable')} detail={error} onRetry={reload} />;
  else if (loading && !data.length) list = <LoadingState />;
  else if (!data.length) {
    list = <EmptyState title={unreadOnly ? t('Keine ungelesenen Alarme', 'No unread alerts') : t('Noch keine Alarme', 'No alerts yet')} detail={t('Alarme entstehen, wenn ein Lauf neue oder geänderte Treffer findet. „Jetzt prüfen“ startet einen Lauf sofort.', 'Alerts arise when a run finds new or changed hits. “Check now” starts a run immediately.')} />;
  } else {
    list = (
      <VirtualList
        className="wl-alerts" items={data} getId={(a) => a.id} estimate={70} label={t('Alarme', 'Alerts')}
        onOpen={(a) => useWlUi.setState({ alertId: a.id })}
        renderItem={(a) => <div className={cx('wl-alert-wrap', a.id === alertId && 'is-selected')}><AlertItem a={a} f={parsed.get(a.id) ?? null} now={now} showList={!watchlistId} listName={a.watchlist_id ? names[a.watchlist_id] : undefined} /></div>}
      />
    );
  }
  return (
    <Split
      direction="row"
      items={[
        {
          id: 'list', min: 260, share: 0.42, node: (
            <div className="wl-alert-col">
              <div className="wl-alert-tools">
                <Checkbox checked={unreadOnly} onChange={(v) => useWlUi.setState({ unreadOnly: v })} label={t('Nur ungelesene', 'Unread only')} />
                <span className="ui-spacer" />
                <span className="ui-mono ui-dim">{data.length}</span>
                <Button size="sm" variant="ghost" icon={CheckCheck} disabled={!unread.length} onClick={() => void markRead(unread).catch((e) => toastError(t('Nicht markiert', 'Not marked'), e))}>{t('Alle gelesen', 'All read')}</Button>
              </div>
              <div className="wl-alert-body">{list}</div>
            </div>
          ),
        },
        {
          id: 'detail', min: 340, share: 0.58, node: (
            <div className="wl-detail-col">
              {current ? <AlertDetail alert={current} /> : <EmptyState icon={Newspaper} title={t('Alarm wählen', 'Choose an alert')} detail={t('Die Erklärung zeigt, welche neue Information ausgelöst hat und warum sie zur Watchlist passt.', 'The explanation shows which new information triggered it and why it matches the watchlist.')} />}
            </div>
          ),
        },
      ]}
    />
  );
}

