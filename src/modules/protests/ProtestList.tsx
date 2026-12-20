/**
 * Liste der Protest-, Demonstrations- und Streikgruppen mit Zeitraum, Suche, Art- und Statusfilter. Gruppen, Einträge,
 * Artikel und Veranstaltungen sind getrennt gezählt; amtliche Zählungen getrennt von geschätzten. Der Zustand jeder
 * Quelle steht darüber („keine Treffer“, „Abruf fehlgeschlagen“, „nur mit Zugang“ verschieden). Klick öffnet das Fenster.
 */
import './protests.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Crosshair, FilterX, FolderPlus, Megaphone, RefreshCw, ScanSearch, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { fmtAgo, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { inBBox } from '@/core/layer-runtime';
import { openMenu, type MenuItem } from '@/core/store';
import type { BBox } from '@/core/types';
import { Button, cx, EmptyState, ErrorState, Icon, IconButton, LoadingState, SearchField, Segmented, Tooltip, useNow, VirtualList } from '@/ui';
import { LayerBlock, SourceSummary } from '@/modules/conflict/parts';
import { PROTEST_LAYERS, type ProtestGroup, type ProtestStatus } from './logic';
import { byRelevance, eventsText, isSecured, placeText, STATUS_ICON, STATUSES, statusText, whenText } from './present';
import { askProtest, canShowOnMap, openProtest, protestToCase, showProtestOnMap, useProtestFilters, useProtests, type KindFilter, type ProtestRangeId } from './state';

/** Unter dieser Höhe (px) klappen Filter und Quellen ein */
const TIGHT_PX = 340;
const fold = (s: string) => s.toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/\p{M}/gu, '');
const isOfficial = (g: ProtestGroup) => g.events.exact || g.sources.some((s) => s.kind === 'official');

function matchesKind(g: ProtestGroup, k: KindFilter): boolean {
  if (k === 'all') return true;
  if (k === 'official') return isOfficial(g);
  if (k === 'strike') return g.family === 'strike';
  return g.family === 'protest' && !isOfficial(g);
}

export function StatusMark({ status }: { status: ProtestStatus }) {
  return <span className={cx('pr-status', `is-${status}`)}><Icon icon={STATUS_ICON[status]} size="sm" /><span>{statusText(status)}</span></span>;
}

export function protestMenu(g: ProtestGroup, t: ReturnType<typeof useT>): MenuItem[] {
  const items: MenuItem[] = [{ label: t('Protest-Fenster öffnen', 'Open protest window'), icon: ScanSearch, run: () => openProtest(g) }];
  if (canShowOnMap(g)) items.push({ label: t('Auf der Karte zeigen', 'Show on the map'), icon: Crosshair, run: () => showProtestOnMap(g) });
  items.push({ label: t('In Akte ablegen', 'Add to case'), icon: FolderPlus, run: () => protestToCase(g) }, { label: t('GOTHAM AI fragen', 'Ask GOTHAM AI'), icon: Bot, run: () => askProtest(g) });
  return items;
}

function Row({ g }: { g: ProtestGroup }) {
  const t = useT();
  return (
    <div className={cx('pr-row', `is-${g.status}`)} data-protest={g.id} data-status={g.status}>
      <span className="pr-ico" aria-hidden><Icon icon={Megaphone} size="sm" /></span>
      <div className="pr-main">
        <span className="pr-title ui-selectable">{g.title}</span>
        <span className="pr-meta">
          <StatusMark status={g.status} />
          <span>{whenText(g)}</span>
          <span title={placeText(g)}>{placeText(g)}</span>
        </span>
        <span className="pr-meta">
          <span className="pr-count"><b>{fmtNum(g.entries)}</b> {g.entries === 1 ? t('Eintrag', 'entry') : t('Einträge', 'entries')}</span>
          <span className="pr-count"><b>{fmtNum(g.articleCount)}</b> {t('Artikel', g.articleCount === 1 ? 'article' : 'articles')}</span>
          <span className="pr-count" title={t.bi(g.events.basis)}>{eventsText(g.events)}</span>
          {g.historic && <span className="pr-hist">{t('aus dem Verlauf', 'from history')}</span>}
        </span>
      </div>
    </div>
  );
}

export interface ProtestListProps {
  /** nur Gruppen dieses Landes (ISO alpha-2) */
  country?: string;
  /** nur Gruppen mit Kartenpunkt in diesem Ausschnitt */
  bbox?: BBox | null;
  /** Name des Gebiets für Hinweise */
  areaLabel?: string;
  /** meldet die Zahl der gezeigten Gruppen (Panelrahmen, Reiter) */
  onCount?: (n: number) => void;
  /** Ebenen-Schalter zeigen */
  layers?: boolean;
}

export function ProtestList({ country, bbox, areaLabel, onCount, layers = true }: ProtestListProps) {
  const t = useT();
  const now = useNow(60_000);
  const filters = useProtestFilters();
  const data = useProtests(filters.range);
  const overview = data.overview;

  const scoped = useMemo(() => (overview?.groups ?? []).filter((g) => (!country || g.country === country) && (!bbox || (g.lat != null && g.lon != null && inBBox(bbox, g.lon, g.lat)))), [overview, country, bbox]);
  const unplaced = useMemo(() => (bbox ? (overview?.groups ?? []).filter((g) => (!country || g.country === country) && (g.lat == null || g.precision === 'country')).length : 0), [overview, country, bbox]);
  const byKind = useMemo(() => scoped.filter((g) => matchesKind(g, filters.kind)), [scoped, filters.kind]);
  const byStatus = useMemo(() => Object.fromEntries(STATUSES.map((s) => [s, byKind.filter((g) => g.status === s).length])) as Record<ProtestStatus, number>, [byKind]);
  const shown = useMemo(() => {
    const words = fold(filters.text).split(/\s+/).filter(Boolean);
    return byKind
      .filter((g) => !filters.statuses.length || filters.statuses.includes(g.status))
      .filter((g) => !words.length || words.every((w) => fold(`${g.title} ${g.topics.join(' ')} ${placeText(g)} ${g.kinds.join(' ')}`).includes(w)))
      .sort(byRelevance);
  }, [byKind, filters.statuses, filters.text]);
  const totals = useMemo(() => ({
    groups: shown.length, entries: shown.reduce((n, g) => n + g.entries, 0), articles: shown.reduce((n, g) => n + g.articleCount, 0),
    exact: shown.reduce((n, g) => n + (g.events.exact ? g.events.count : 0), 0), estimated: shown.reduce((n, g) => n + (g.events.exact ? 0 : g.events.count), 0),
  }), [shown]);

  useEffect(() => { onCount?.(shown.length); }, [onCount, shown.length]);

  // Niedrige Flächen (Panel im Dashboard): Filter und Quellenzeile hinter einem Knopf, damit die Liste sichtbar bleibt
  const root = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setHeight(Math.round(e.contentRect.height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const tight = height > 0 && height < TIGHT_PX;

  const set = useProtestFilters.setState;
  const toggleStatus = (s: ProtestStatus) => set({ statuses: filters.statuses.includes(s) ? filters.statuses.filter((x) => x !== s) : [...filters.statuses, s] });
  const filtered = filters.statuses.length > 0 || filters.kind !== 'all' || !!filters.text.trim();
  const reset = () => set({ statuses: [], kind: 'all', text: '' });
  const sources = overview?.sources ?? [];
  const failedAll = !!overview && !overview.groups.length && sources.some((s) => s.state === 'error') && !sources.some((s) => s.state === 'ok');

  const kinds: { value: KindFilter; label: string }[] = [
    { value: 'all', label: t('Alle', 'All') }, { value: 'protest', label: t('Medienmeldungen', 'Media reports') },
    { value: 'strike', label: t('Streiks', 'Strikes') }, { value: 'official', label: t('Amtlich angezeigt', 'Officially registered') },
  ];

  let body;
  if (data.error && !overview) body = <ErrorState compact detail={data.error} onRetry={data.reload} />;
  else if (!overview) body = <LoadingState compact title={t('Proteste werden geladen', 'Loading protests')} detail={t('Versammlungsbehörde Berlin, GDELT, gespeicherte Nachrichten, ACLED (nur mit Zugang)', 'Berlin assembly authority, GDELT, stored news, ACLED (access required)')} />;
  else if (failedAll) body = <ErrorState compact title={t('Abruf fehlgeschlagen', 'Request failed')} detail={t('Keine Quelle hat geantwortet. Einzelheiten stehen oben bei den Quellen.', 'No source answered. Details are listed above with the sources.')} onRetry={data.reload} />;
  else if (!scoped.length) {
    body = (
      <EmptyState
        compact icon={Megaphone} title={t('Keine Treffer', 'No results')}
        detail={areaLabel
          ? t(`Im Zeitraum keine Gruppe mit Kartenpunkt in „${areaLabel}“.${unplaced ? ` ${fmtNum(unplaced)} Gruppen ohne Kartenpunkt sind keinem Gebiet zugeordnet.` : ''}`, `No group with a map point in “${areaLabel}” in this period.${unplaced ? ` ${fmtNum(unplaced)} groups without a map point are not assigned to an area.` : ''}`)
          : t('Die Quellen melden im Zeitraum keine Proteste, Demonstrationen oder Streiks.', 'The sources report no protests, demonstrations or strikes in this period.')}
      />
    );
  } else if (!shown.length) body = <EmptyState compact icon={FilterX} title={t('Keine Gruppe passt zu den Filtern', 'No group matches the filters')} actions={<Button size="sm" icon={FilterX} onClick={reset}>{t('Filter zurücksetzen', 'Reset filters')}</Button>} />;
  else {
    body = (
      <VirtualList
        items={shown} getId={(g) => g.id} estimate={64} label={t('Protestgruppen', 'Protest groups')}
        onOpen={openProtest} onContextMenu={(g, e) => openMenu(e, protestMenu(g, t))}
        renderItem={(g) => <Row g={g} />}
      />
    );
  }

  const showFilters = !tight || filtersOpen;
  return (
    <div ref={root} className={cx('pr-list', tight && 'is-tight')} data-pr="list" data-range={filters.range}>
      <div className="pr-tools">
        <Segmented<ProtestRangeId>
          size="sm" label={t('Zeitraum', 'Period')} value={filters.range} onChange={(range) => set({ range })}
          options={[
            { value: 'now', label: t('Aktuell', 'Current'), title: t('48 Stunden zurück und angemeldete Termine der nächsten Tage', 'Last 48 hours and registered dates of the coming days') },
            { value: 'week', label: t('7 Tage', '7 days'), title: t('Sieben Tage zurück; Älteres aus dem lokalen Verlauf', 'Seven days back; older data from the local history') },
          ]}
        />
        <div className="pr-search"><SearchField value={filters.text} onChange={(text) => set({ text })} label={t('Proteste durchsuchen', 'Search protests')} placeholder={t('Thema, Ort, Art', 'Topic, place, type')} /></div>
        {tight && <IconButton size="sm" icon={SlidersHorizontal} active={filtersOpen || filtered} aria-expanded={filtersOpen} label={filtersOpen ? t('Filter und Quellen ausblenden', 'Hide filters and sources') : t('Filter und Quellen zeigen', 'Show filters and sources')} onClick={() => setFiltersOpen(!filtersOpen)} />}
        <IconButton size="sm" icon={RefreshCw} loading={data.loading} label={t('Neu laden', 'Reload')} onClick={data.reload} />
      </div>
      {showFilters && (<>
      <div className="pr-chips">
        <Segmented<KindFilter> size="sm" label={t('Art', 'Type')} value={filters.kind} onChange={(kind) => set({ kind })} options={kinds} />
      </div>
      <div className="pr-chips" role="group" aria-label={t('Bestätigungsstatus', 'Confirmation status')}>
        {STATUSES.map((s) => (
          <Tooltip key={s} content={isSecured(s) ? t('amtlich angezeigt oder unabhängig bestätigt', 'officially registered or independently confirmed') : t('nicht bestätigt oder nicht mehr aktuell', 'not confirmed or no longer current')}>
            <button type="button" className={cx('pr-chip', !byStatus[s] && 'is-zero')} aria-pressed={filters.statuses.includes(s)} onClick={() => toggleStatus(s)} data-status={s}>
              <Icon icon={STATUS_ICON[s]} size="sm" />{statusText(s)} <b>{fmtNum(byStatus[s])}</b>
            </button>
          </Tooltip>
        ))}
      </div>
      </>)}
      <div className="pr-totals" data-pr="totals" role="status">
        <span><i>{t('Gruppen', 'Groups')}</i> <b>{fmtNum(totals.groups)}</b></span>
        <span><i>{t('Einträge', 'Entries')}</i> <b>{fmtNum(totals.entries)}</b></span>
        <span><i>{t('Artikel', 'Articles')}</i> <b>{fmtNum(totals.articles)}</b></span>
        <span><i>{t('Veranstaltungen', 'Events')}</i> <b>{fmtNum(totals.exact)}</b> {t('amtlich', 'official')} · <b>{fmtNum(totals.estimated)}</b> {t('geschätzt (mind.)', 'estimated (min.)')}</span>
        {data.at && <span><i>{t('Stand', 'As of')}</i> {fmtAgo(data.at, Math.max(now, data.at))}</span>}
      </div>
      {sources.length > 0 && showFilters && <div className="pr-sources"><SourceSummary sources={sources} /></div>}
      {layers && showFilters && <LayerBlock scope="protests" ids={PROTEST_LAYERS} defaultOpen={false} labels={{ 'protest-reports': t('Protestmeldungen', 'Protest reports'), 'demo-announcements': t('Ankündigungen', 'Announcements'), strikes: t('Streiks', 'Strikes') }} />}
      <div className="pr-body">{body}</div>
      <Tooltip content={t('Artikel und Veranstaltungen sind getrennt gezählt; aus Medien geschätzte Zahlen sind Mindestwerte. Keine Angaben zu einzelnen Teilnehmenden; Beteiligte erscheinen nur als Gruppe laut Kodierung.', 'Articles and events are counted separately; numbers estimated from media are minimums. No information on individual participants; those involved appear only as a group as coded.')}>
        <p className="pr-note" tabIndex={0}><Icon icon={ShieldCheck} size="sm" /> {t('Artikel ≠ Veranstaltungen · Schätzungen sind Mindestwerte · keine Teilnehmenden', 'Articles ≠ events · estimates are minimums · no participants')}</p>
      </Tooltip>
    </div>
  );
}
