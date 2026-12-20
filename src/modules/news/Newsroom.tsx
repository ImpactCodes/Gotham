/**
 * NEWSROOM: mehrere Spalten nebeneinander, Eilmeldungen, Archiv mit Suche und Filtern, Zustand jedes Feeds.
 * Rechts steht die gewählte Meldung mit allen Berichten, Herkunft, Zeiten und Originallinks.
 */
import './news.css';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Archive as ArchiveIcon, ArrowLeft, ArrowRight, Columns3, Ellipsis, ListChecks, Plus, Radio, RefreshCw, RotateCcw, Siren, TriangleAlert, X } from 'lucide-react';
import { registerExporter } from '@/core/actions';
import { bus } from '@/core/bus';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { onAction } from '@/core/shortcuts';
import { setCustom, useCustom, useSetting } from '@/core/settings';
import { openMenu, useUi, type MenuItem } from '@/core/store';
import { Button, cx, EmptyState, ErrorState, Icon, LoadingState, MenuButton, Split, Tabs, useNow, VirtualList } from '@/ui';
import { categoryLabel, useNews, type NewsCluster, type NewsScope } from './logic';
import { reloadFeeds, reportMenu } from './actions';
import { HealthChip, LevelBadge, ReportRow, SourceTag, WhenText } from './parts';
import { articlesLabel, countArticles, levelOf, reportsLabel, SCOPE_CATEGORIES, scopeLabel, scopeShort } from './present';
import { ReportDetail } from './ReportDetail';
import { failureSummary, selectReport, useFeedHealth, useNewsroom, type NewsroomTab } from './state';

const Archive = lazy(() => import('./Archive'));
const FeedStatus = lazy(() => import('./FeedStatus'));

/* ── Spalten ──────────────────────────────────────────────────────────── */
interface ColumnSpec { id: string; scope?: NewsScope; category?: string }
const COLUMNS_KEY = 'news.columns';
const DEFAULT_COLUMNS: ColumnSpec[] = [
  { id: 'de', scope: 'DE' },
  { id: 'de-sh', scope: 'DE', category: 'schleswig-holstein' },
  { id: 'de-police', scope: 'DE', category: 'police' },
  { id: 'world', scope: 'WORLD' },
  { id: 'world-conflict', scope: 'WORLD', category: 'conflict' },
];
const specId = (scope?: NewsScope, category?: string) => `${scope ?? 'all'}${category ? `-${category}` : ''}`.toLowerCase();
const idOf = (c: NewsCluster) => c.id;
/** So viele Meldungen lädt eine Spalte höchstens; ältere stehen im Archiv. */
const COLUMN_LIMIT = 150;
/** Kategorien, die es in beiden Bereichen gibt (Wirtschaft), tragen den Bereich im Titel. */
const inBoth = (category: string) => SCOPE_CATEGORIES.DE.includes(category) && SCOPE_CATEGORIES.WORLD.includes(category);
const columnTitle = (c: ColumnSpec) => (c.category ? `${categoryLabel(c.category)}${c.scope && inBoth(c.category) ? ` · ${scopeShort(c.scope)}` : ''}` : c.scope ? scopeLabel(c.scope) : '');

function Column({ spec, index, count, selected, onMove, onRemove }: {
  spec: ColumnSpec; index: number; count: number; selected: string | null; onMove: (by: -1 | 1) => void; onRemove: () => void;
}) {
  const t = useT();
  const { clusters, loading, error, reload } = useNews({ scope: spec.scope, category: spec.category, limit: COLUMN_LIMIT });
  const health = useFeedHealth(spec.scope);
  const highlight = useSetting('news.highlightBreaking');
  const now = useNow(60_000);
  const title = columnTitle(spec) || t('Alle Meldungen', 'All reports');
  const capped = clusters.length >= COLUMN_LIMIT;
  const menu: MenuItem[] = [
    { label: t('Nach links', 'Move left'), icon: ArrowLeft, disabled: index === 0, run: () => onMove(-1) },
    { label: t('Nach rechts', 'Move right'), icon: ArrowRight, disabled: index === count - 1, run: () => onMove(1) },
    { separator: true },
    { label: t('Spalte entfernen', 'Remove column'), icon: X, run: onRemove },
  ];

  let body: React.ReactNode;
  if (clusters.length) {
    body = (
      <VirtualList
        className="nw-list" items={clusters} getId={idOf} estimate={62} label={title}
        onOpen={(c) => selectReport(c.id)} onContextMenu={(c, e) => openMenu(e, reportMenu(c))}
        renderItem={(c) => <ReportRow cluster={c} now={now} highlight={highlight} selected={c.id === selected} hideCategory={!!spec.category} />}
      />
    );
  } else if (loading) body = <LoadingState compact />;
  else if (error) body = <ErrorState compact title={t('Nicht lesbar', 'Not readable')} detail={error.message} onRetry={reload} />;
  else if (health.phase === 'pending') body = <LoadingState compact title={t('Feeds werden abgerufen', 'Fetching feeds')} detail={`${health.active - health.pending}/${health.active}`} />;
  else if (health.phase === 'down') body = <ErrorState compact title={t('Abruf fehlgeschlagen', 'Request failed')} detail={failureSummary(health)} />;
  else body = <EmptyState compact title={t('Keine Meldungen', 'No reports')} detail={health.phase === 'degraded' ? failureSummary(health) : undefined} />;

  return (
    <section className="nw-col" aria-label={title} data-column={spec.id}>
      <header className="nw-col-head" onContextMenu={(e) => openMenu(e, menu)}>
        <i className={cx('nw-col-scope', spec.scope === 'WORLD' ? 'is-world' : !spec.scope && 'is-all')} />
        <div className="nw-col-title">
          <h3>{title}</h3>
          <span className="nw-col-count" title={capped ? t(`Geladen sind die neuesten ${COLUMN_LIMIT} Meldungen, ältere stehen im Archiv.`, `The latest ${COLUMN_LIMIT} reports are loaded, older ones are in the archive.`) : undefined}>
            {capped && `${t('neueste', 'latest')} `}{reportsLabel(clusters.length)} · {articlesLabel(countArticles(clusters))}
          </span>
        </div>
        <MenuButton iconOnly size="sm" icon={Ellipsis} label={t(`Spalte ${title}`, `Column ${title}`)} items={menu} placement="bottom-end" />
      </header>
      <div className="nw-col-body">{body}</div>
    </section>
  );
}

/* ── Eilmeldungen ─────────────────────────────────────────────────────── */
function BreakingStrip() {
  const t = useT();
  const { clusters } = useNews({ limit: 300 });
  const now = useNow(60_000);
  const breaking = useMemo(() => clusters.filter((c) => levelOf(c) === 2), [clusters]);
  return (
    <div className={cx('nw-breaking', breaking.length > 0 && 'is-on')} role="region" aria-label={t('Eilmeldungen', 'Breaking news')}>
      <div className="nw-breaking-label"><Icon icon={Siren} size="sm" />{t('Eilmeldungen', 'Breaking')}{breaking.length > 0 && <span>{breaking.length}</span>}</div>
      {breaking.length ? (
        <div className="nw-breaking-list">
          {breaking.map((c) => (
            <button key={c.id} type="button" className="nw-breaking-item" onClick={() => selectReport(c.id)} onContextMenu={(e) => openMenu(e, reportMenu(c))}>
              <span><LevelBadge level={2} /><WhenText article={c.lead} now={now} /><SourceTag cluster={c} /></span>
              <span>{c.lead.title}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="nw-breaking-none">{t('Keine von einer Redaktion gekennzeichnete Eilmeldung in den letzten 3 Stunden.', 'No report marked as breaking by a newsroom within the last 3 hours.')}</div>
      )}
    </div>
  );
}

function LiveBoard({ columns, selected }: { columns: ColumnSpec[]; selected: string | null }) {
  const t = useT();
  const save = (next: ColumnSpec[]) => setCustom(COLUMNS_KEY, next);
  const move = (i: number, by: -1 | 1) => {
    const next = [...columns];
    const [col] = next.splice(i, 1);
    next.splice(i + by, 0, col);
    save(next);
  };
  return (
    <div className="nw-room-pane">
      <BreakingStrip />
      <div className="nw-cols">
        {columns.map((spec, i) => (
          <Column key={spec.id} spec={spec} index={i} count={columns.length} selected={selected} onMove={(by) => move(i, by)} onRemove={() => save(columns.filter((c) => c.id !== spec.id))} />
        ))}
        {!columns.length && (
          <div className="nw-cols-empty">
            <EmptyState icon={Columns3} title={t('Keine Spalte eingerichtet', 'No column set up')} actions={<Button icon={RotateCcw} onClick={() => save(DEFAULT_COLUMNS)}>{t('Standardspalten herstellen', 'Restore default columns')}</Button>} />
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Zahlen der letzten 24 Stunden aus der Datenbank ──────────────────── */
function useVolume() {
  const [volume, setVolume] = useState<{ articles: number; stories: number; publishers: number } | null>(null);
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      const to = Date.now();
      rpc('news.volume', { from: to - 86_400_000, to, bucketMs: 86_400_000 * 2, byCountry: false }).then(
        (rows) => { if (current) setVolume({ articles: rows.reduce((n, r) => n + r.n, 0), stories: rows.reduce((n, r) => n + r.stories, 0), publishers: Math.max(0, ...rows.map((r) => r.publishers)) }); },
        () => { if (current) setVolume(null); },
      );
    };
    const later = () => { timer ??= setTimeout(() => { timer = undefined; load(); }, 2000); };
    load();
    const off = [bus.on('news:new', later), bus.on('data:changed', ({ table }) => { if (table === 'news_articles' || table === '*') later(); })];
    const tick = setInterval(load, 120_000);
    return () => { current = false; clearTimeout(timer); clearInterval(tick); off.forEach((stop) => stop()); };
  }, []);
  return volume;
}

/* ── Ansicht ──────────────────────────────────────────────────────────── */
export default function Newsroom() {
  const t = useT();
  const tab = useNewsroom((s) => s.tab);
  const selected = useNewsroom((s) => s.selected);
  const reloading = useNewsroom((s) => s.reload);
  const health = useFeedHealth();
  const volume = useVolume();
  const sizes = useUi((s) => s.panels.sizes);
  const stored = useCustom<ColumnSpec[]>(COLUMNS_KEY, DEFAULT_COLUMNS);
  const columns = Array.isArray(stored) ? stored.filter((c) => c && typeof c.id === 'string') : DEFAULT_COLUMNS;
  const failed = health.error + health.stale;

  // Strg+E exportiert das Archiv, Strg+F springt in dessen Suche
  useEffect(() => {
    const offExport = registerExporter('news', {
      formats: [{ id: 'csv', de: 'Archiv als CSV', en: 'Archive as CSV' }],
      run: async () => (await import('./Archive')).exportArchive(),
    });
    const offSearch = onAction('search.open', () => {
      useNewsroom.setState({ tab: 'archive' });
      let tries = 0;
      const focus = () => {
        const input = document.querySelector<HTMLInputElement>('[data-archive] .ui-search input');
        if (input) { input.focus(); input.select(); } else if (tries++ < 40) setTimeout(focus, 50);
      };
      focus();
    });
    return () => { offExport(); offSearch(); };
  }, []);

  const add = (scope?: NewsScope, category?: string) => {
    const id = specId(scope, category);
    if (!columns.some((c) => c.id === id)) setCustom(COLUMNS_KEY, [...columns, { id, scope, category }]);
    useNewsroom.setState({ tab: 'live' });
    requestAnimationFrame(() => document.querySelector(`[data-column="${id}"]`)?.scrollIntoView({ inline: 'nearest', block: 'nearest' }));
  };
  const has = (scope?: NewsScope, category?: string) => columns.some((c) => c.id === specId(scope, category));
  const scopeMenu = (scope: NewsScope): MenuItem[] => [
    { label: t(`${scopeLabel(scope)} gesamt`, `All of ${scopeLabel(scope)}`), checked: has(scope), run: () => add(scope) },
    { separator: true },
    ...SCOPE_CATEGORIES[scope].map((c) => ({ label: categoryLabel(c), checked: has(scope, c), run: () => add(scope, c) })),
  ];
  const columnMenu = (): MenuItem[] => [
    { label: scopeLabel('DE'), items: scopeMenu('DE') },
    { label: scopeLabel('WORLD'), items: scopeMenu('WORLD') },
    { label: t('Alle Meldungen', 'All reports'), checked: has(), run: () => add() },
    { separator: true },
    { label: t('Standardspalten herstellen', 'Restore default columns'), icon: RotateCcw, run: () => setCustom(COLUMNS_KEY, DEFAULT_COLUMNS) },
  ];

  const tabs = [
    { id: 'live', label: t('Lage', 'Live'), icon: Radio },
    { id: 'archive', label: t('Archiv', 'Archive'), icon: ArchiveIcon },
    { id: 'feeds', label: t('Feeds', 'Feeds'), icon: failed ? TriangleAlert : ListChecks, count: health.total },
  ];
  const main = tab === 'archive'
    ? <Suspense fallback={<LoadingState />}><Archive /></Suspense>
    : <LiveBoard columns={columns} selected={selected} />;

  return (
    <div className="nw-room" data-newsroom={tab}>
      <div className="nw-room-bar">
        <Tabs variant="line" label="Newsroom" items={tabs} value={tab} onChange={(id) => useNewsroom.setState({ tab: id as NewsroomTab })} panelId="nw-room" />
        <div className="nw-room-stats">
          {volume && (
            <span title={t('Stand der Datenbank für die letzten 24 Stunden', 'Database figures for the last 24 hours')}>
              24 h: <b>{fmtNum(volume.stories)}</b> {volume.stories === 1 ? t('Meldung', 'report') : t('Meldungen', 'reports')} · <b>{fmtNum(volume.articles)}</b> {volume.articles === 1 ? t('Artikel', 'article') : t('Artikel', 'articles')} · <b>{fmtNum(volume.publishers)}</b> {volume.publishers === 1 ? t('Redaktion', 'newsroom') : t('Redaktionen', 'newsrooms')}
            </span>
          )}
          <HealthChip health={health} hasContent={!!volume?.articles} />
        </div>
        <div className="nw-room-actions">
          {tab === 'live' && <MenuButton size="sm" icon={Plus} label={t('Spalte', 'Column')} items={columnMenu} placement="bottom-end" />}
          <Button
            size="sm" icon={RefreshCw} loading={!!reloading} onClick={() => void reloadFeeds()}
            tooltip={t('Alle aktiven Feeds sofort abrufen', 'Fetch all active feeds now')}
          >
            {reloading ? `${reloading.done}/${reloading.total}` : t('Feeds neu laden', 'Reload feeds')}
          </Button>
        </div>
      </div>
      <div className="nw-room-main" role="tabpanel" id={`nw-room-${tab}`}>
        {tab === 'feeds' ? (
          <Suspense fallback={<LoadingState />}><FeedStatus /></Suspense>
        ) : (
          <Split
            direction="row" sizes={sizes}
            onSizes={(next) => useUi.getState().setPanels({ sizes: { ...useUi.getState().panels.sizes, ...next } })}
            items={[
              { id: 'news/main', min: 420, share: 70, node: main },
              { id: 'news/detail', min: 300, share: 30, node: <ReportDetail id={selected} pane /> },
            ]}
          />
        )}
      </div>
    </div>
  );
}
