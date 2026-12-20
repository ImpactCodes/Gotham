/** Intelligence Feed: dichte, virtualisierte Liste der Meldungen (Gruppen) mit Filter nach Bereich, Kategorie und Priorität. */
import './news.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronsUp, FilterX, ListFilter, RefreshCw, X } from 'lucide-react';
import { useT } from '@/core/i18n';
import { setCustom, useCustom, useSetting } from '@/core/settings';
import { openMenu } from '@/core/store';
import { HeaderSlot, useArea, usePanelFrame } from '@/shell/slots';
import { Button, EmptyState, ErrorState, IconButton, LoadingState, OptionList, Popover, Segmented, Select, useNow, useTokenPx, VirtualList, type Option } from '@/ui';
import { CATEGORIES, categoryLabel, useNews, type NewsCluster, type NewsScope } from './logic';
import { openNewsroom, openReport, reloadFeeds, reportMenu } from './actions';
import { HealthChip, ReportRow } from './parts';
import { countArticles, levelOf, SCOPE_CATEGORIES } from './present';
import { failureSummary, useFeedHealth, useNewsroom } from './state';

interface FeedFilter { scope: 'all' | NewsScope; category: string; important: boolean }
const ALL = 'all';
const DEFAULT_FILTER: FeedFilter = { scope: ALL, category: ALL, important: false };
const FILTER_KEY = 'news.feedFilter';
const idOf = (c: NewsCluster) => c.id;
/** Ab dieser Breite des Panels passt die Auswahlliste der Kategorien in die Kopfzeile, darunter steht dort nur ein Symbol. */
const WIDE_PX = 660;
/** So viele Meldungen lädt der Feed höchstens; ältere stehen im Archiv des Newsrooms. */
const LIMIT = 300;

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

/** Kategorie als Symbol mit Liste, für schmale Kopfzeilen. */
function CategoryButton({ value, options, onChange }: { value: string; options: Option[]; onChange: (v: string) => void }) {
  const t = useT();
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);
  return (
    <>
      <IconButton
        ref={ref} size="sm" icon={ListFilter} active={value !== ALL} aria-haspopup="listbox" aria-expanded={open}
        label={value === ALL ? t('Kategorie filtern', 'Filter by category') : t(`Kategorie: ${current?.label ?? value}`, `Category: ${current?.label ?? value}`)}
        onClick={() => setOpen((o) => !o)}
      />
      {open && (
        <Popover anchor={() => ref.current} onClose={() => setOpen(false)} placement="bottom-end" className="is-list nw-cat-pick" role="presentation">
          <OptionList options={options} selected={new Set([value])} label={t('Kategorie', 'Category')} searchable={options.length >= 12} onPick={(v) => { onChange(v); setOpen(false); }} />
        </Popover>
      )}
    </>
  );
}

export default function FeedPanel() {
  const t = useT();
  const stored = useCustom<FeedFilter>(FILTER_KEY, DEFAULT_FILTER);
  const filter = { ...DEFAULT_FILTER, ...stored };
  const scope = filter.scope === ALL ? undefined : filter.scope;
  const allowed = scope ? SCOPE_CATEGORIES[scope] : CATEGORIES.map((c) => c.id);
  const category = filter.category !== ALL && allowed.includes(filter.category) ? filter.category : undefined;
  const { clusters, loading, error, reload } = useNews({ scope, category, limit: LIMIT });
  const health = useFeedHealth(scope);
  const highlight = useSetting('news.highlightBreaking');
  const reloading = useNewsroom((s) => !!s.reload);
  const now = useNow(60_000);
  const area = useArea();
  const [root, width] = useWidth<HTMLDivElement>();
  const wide = width >= WIDE_PX * (useTokenPx('--u') || 1);
  const roomy = !!area && (area.maximized || area.detached);

  const shown = useMemo(() => (filter.important ? clusters.filter((c) => levelOf(c) > 0) : clusters), [clusters, filter.important]);
  const articles = useMemo(() => countArticles(shown), [shown]);
  const outlets = useMemo(() => new Set(shown.flatMap((c) => c.publishers)).size, [shown]);
  const contentAt = useMemo(() => shown.reduce((m, c) => Math.max(m, c.lead.fetched_at), 0) || null, [shown]);
  const fresh = health.phase === 'live' || health.phase === 'degraded';
  usePanelFrame({ count: shown.length, live: fresh && shown.length > 0 });

  const set = (patch: Partial<FeedFilter>) => setCustom<FeedFilter>(FILTER_KEY, { ...filter, ...patch });
  const filtered = filter.scope !== ALL || !!category || filter.important;
  const options = useMemo<Option[]>(
    () => [{ value: ALL, label: t('Alle Kategorien', 'All categories') }, ...allowed.map((id) => ({ value: id, label: categoryLabel(id) }))],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scope, t.locale],
  );

  let body: React.ReactNode;
  if (shown.length) {
    body = (
      <VirtualList
        className="nw-list" items={shown} getId={idOf} estimate={46} label={t('Meldungen', 'Reports')}
        onOpen={(c) => openReport(c.id)} onContextMenu={(c, e) => openMenu(e, reportMenu(c))}
        renderItem={(c) => <ReportRow cluster={c} now={now} highlight={highlight} />}
      />
    );
  } else if (loading) {
    body = <LoadingState compact={!roomy} title={t('Meldungen werden gelesen', 'Reading reports')} />;
  } else if (error) {
    body = <ErrorState compact={!roomy} title={t('Meldungen nicht lesbar', 'Reports not readable')} detail={error.message} onRetry={reload} />;
  } else if (clusters.length || (filtered && health.phase !== 'down' && health.phase !== 'pending')) {
    body = (
      <EmptyState
        compact={!roomy} icon={FilterX} title={t('Keine Meldungen für diesen Filter', 'No reports for this filter')}
        actions={<Button size="sm" onClick={() => set(DEFAULT_FILTER)}>{t('Filter zurücksetzen', 'Reset filter')}</Button>}
      />
    );
  } else if (health.phase === 'pending') {
    body = <LoadingState compact={!roomy} title={t('Feeds werden abgerufen', 'Fetching feeds')} detail={t(`${health.active - health.pending} von ${health.active} abgeschlossen, noch keine Meldung`, `${health.active - health.pending} of ${health.active} done, no report yet`)} />;
  } else if (health.phase === 'down') {
    body = (
      <ErrorState
        compact={!roomy} title={t('Abruf fehlgeschlagen', 'Request failed')} detail={failureSummary(health)} retrying={reloading} onRetry={() => void reloadFeeds(scope)}
        actions={<Button size="sm" variant="ghost" onClick={() => openNewsroom('feeds')}>{t('Feedzustände', 'Feed status')}</Button>}
      />
    );
  } else if (health.phase === 'off') {
    body = <EmptyState compact={!roomy} title={t('Alle Feeds sind abgeschaltet', 'All feeds are disabled')} actions={<Button size="sm" onClick={() => openNewsroom('feeds')}>{t('Feeds verwalten', 'Manage feeds')}</Button>} />;
  } else {
    body = (
      <EmptyState
        compact={!roomy} title={t('Keine Meldungen', 'No reports')}
        detail={[t(`${health.ok + health.empty} Feeds abgerufen, keine Meldung im Aufbewahrungszeitraum`, `${health.ok + health.empty} feeds fetched, no report within the retention period`), failureSummary(health)].filter(Boolean).join(' · ')}
      />
    );
  }

  return (
    <div className="nw-feed" ref={root}>
      <HeaderSlot>
        <div className="nw-feed-tools">
          <Segmented
            size="sm" label={t('Bereich', 'Scope')} value={filter.scope} onChange={(v) => set({ scope: v })}
            options={[{ value: ALL, label: t('Alle', 'All') }, { value: 'DE', label: 'DE' }, { value: 'WORLD', label: t('Welt', 'World') }]}
          />
          {wide
            ? <Select size="sm" label={t('Kategorie', 'Category')} value={category ?? ALL} options={options} onChange={(v) => set({ category: v })} />
            : <CategoryButton value={category ?? ALL} options={options} onChange={(v) => set({ category: v })} />}
          <IconButton
            size="sm" icon={ChevronsUp} active={filter.important} onClick={() => set({ important: !filter.important })}
            label={filter.important ? t('Alle Prioritäten zeigen', 'Show all priorities') : t('Nur wichtige Meldungen und Eilmeldungen', 'Important and breaking only')}
          />
          <IconButton size="sm" icon={RefreshCw} loading={reloading} label={t('Feeds neu laden', 'Reload feeds')} onClick={() => void reloadFeeds(scope)} />
        </div>
      </HeaderSlot>
      <div className="nw-feed-body">{body}</div>
      <div className="nw-feed-foot">
        {category && !wide && (
          <span className="nw-feed-filter">
            <span>{categoryLabel(category)}</span>
            <IconButton size="sm" icon={X} label={t('Kategoriefilter entfernen', 'Remove category filter')} onClick={() => set({ category: ALL })} />
          </span>
        )}
        <span title={clusters.length >= LIMIT ? t(`Der Feed zeigt die neuesten ${LIMIT} Meldungen, ältere stehen im Archiv des Newsrooms.`, `The feed shows the latest ${LIMIT} reports, older ones are in the newsroom archive.`) : undefined}>
          {clusters.length >= LIMIT && !filter.important && <>{t('neueste', 'latest')} </>}<b>{shown.length}</b> {shown.length === 1 ? t('Meldung', 'report') : t('Meldungen', 'reports')}
        </span>
        <span><b>{articles}</b> {articles === 1 ? t('Artikel', 'article') : t('Artikel', 'articles')}</span>
        <span><b>{outlets}</b> {outlets === 1 ? t('Redaktion', 'newsroom') : t('Redaktionen', 'newsrooms')}</span>
        <span className="ui-spacer" />
        <HealthChip health={health} hasContent={shown.length > 0} contentAt={contentAt} />
      </div>
    </div>
  );
}
