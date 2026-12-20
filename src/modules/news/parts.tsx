/** Bausteine, die Laufband, Feed, Newsroom und Detailfenster gemeinsam verwenden. Fremde Texte stehen immer als Text im DOM. */
import { memo } from 'react';
import { ExternalLink, FolderPlus, MapPin, Sparkles } from 'lucide-react';
import { fmtDate, fmtDateTime, fmtTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { cx, IconButton, Tooltip, Icon, useNow } from '@/ui';
import { categoryLabel, type NewsArticle, type NewsCluster } from './logic';
import { addReportToCase, openNewsroom, openOriginal, showReportOnMap, summarizeReport } from './actions';
import { levelLabel, levelOf, levelReason, levelShort, outletsLabel, placeOfCluster, shortSource, whenOf, type Level } from './present';
import { failureSummary, type FeedHealth } from './state';

/** Prioritätsanzeige: Zahl der Balken und Farbe, also auch ohne Farbsehen lesbar. */
export function Prio({ level, reason, bare }: { level: Level; reason?: string | null; /** ohne Tooltip, wenn die Umgebung die Einstufung schon erklärt */ bare?: boolean }) {
  useT();
  const label = levelLabel(level);
  const text = reason ? `${label}: ${reason}` : label;
  const mark = <span className={cx('nw-prio', `is-${level}`)} role="img" aria-label={text}><i /><i /><i /></span>;
  return bare ? mark : <Tooltip content={text}>{mark}</Tooltip>;
}

/** Veröffentlichungszeit; ein unbekanntes Datum ist als solches gekennzeichnet und nie die Abrufzeit in Verkleidung. */
export function WhenText({ article, now }: { article: Pick<NewsArticle, 'published_at' | 'fetched_at' | 'dateUnknown'>; now: number }) {
  useT();
  const w = whenOf(article, now);
  return (
    <Tooltip content={w.full}>
      {w.unknown ? <span className="nw-when is-unknown">{w.text}</span> : <time className="nw-when" dateTime={w.iso}>{w.text}</time>}
    </Tooltip>
  );
}

/** Quelle der führenden Meldung, dahinter die Zahl weiterer Redaktionen. */
export function SourceTag({ cluster }: { cluster: NewsCluster }) {
  const t = useT();
  const more = cluster.publishers.length - 1;
  return (
    <Tooltip content={`${outletsLabel(cluster.publishers.length)}: ${cluster.publishers.join(' · ')}`}>
      <span className={cx('nw-src', cluster.lead.scope === 'DE' ? 'is-de' : 'is-world')}>
        {shortSource(cluster.lead.publisher)}
        {more > 0 && <b aria-label={t(`und ${more} weitere Redaktionen`, `and ${more} more newsrooms`)}>+{more}</b>}
      </span>
    </Tooltip>
  );
}

export const LevelBadge = ({ level }: { level: Level }) => (level ? <span className={cx('nw-level', `is-${level}`)}>{levelShort(level)}</span> : null);

/* ── Zeile einer Meldung (Feed, Newsroom-Spalten) ─────────────────────── */
export interface ReportRowProps {
  cluster: NewsCluster; now: number; selected?: boolean; highlight: boolean;
  /** Kategorie weglassen, wenn die Liste ohnehin nur eine zeigt */
  hideCategory?: boolean;
}

export const ReportRow = memo(function ReportRow({ cluster, now, selected, highlight, hideCategory }: ReportRowProps) {
  const t = useT();
  const { lead } = cluster;
  const level = levelOf(cluster);
  const place = placeOfCluster(cluster);
  return (
    <div className={cx('nw-row', `is-l${level}`, level === 2 && highlight && 'is-breaking', selected && 'is-selected')} data-report={cluster.id}>
      <div className="nw-row-meta">
        <Prio level={level} reason={levelReason(cluster)} />
        <WhenText article={lead} now={now} />
        <SourceTag cluster={cluster} />
        {!hideCategory && <span className="nw-cat">{categoryLabel(lead.category)}</span>}
        {place && (
          // In schmalen Spalten steht nur das Symbol; Name und Kurzinfo tragen dann den Ort
          <Tooltip content={t(`${place}: auf Karte zeigen`, `${place}: show on map`)}>
            <button type="button" className="nw-place" tabIndex={-1} aria-label={t(`${place}: auf Karte zeigen`, `${place}: show on map`)} onClick={() => showReportOnMap(cluster)}><Icon icon={MapPin} size="sm" /><span>{place}</span></button>
          </Tooltip>
        )}
        <span className="ui-spacer" />
        <span className="nw-row-actions">
          <IconButton tabIndex={-1} size="sm" icon={FolderPlus} label={t('In Akte übernehmen', 'Add to case')} onClick={() => void addReportToCase(cluster)} />
          <IconButton tabIndex={-1} size="sm" icon={Sparkles} label={t('GOTHAM AI: zusammenfassen', 'GOTHAM AI: summarise')} onClick={() => void summarizeReport(cluster)} />
          <IconButton tabIndex={-1} size="sm" icon={ExternalLink} label={t('Original öffnen', 'Open original')} onClick={() => openOriginal(lead)} />
        </span>
      </div>
      <div className="nw-row-title">
        {level === 2 && highlight && <LevelBadge level={2} />}
        <span className="ui-selectable">{lead.title}</span>
      </div>
    </div>
  );
});

/* ── Zustand der Feeds in einer Zeile ─────────────────────────────────── */
/**
 * Kurzer, anklickbarer Hinweis zum Abruf. Mit Inhalt steht dort der Stand (letzter gelungener Abruf), die Farbe des
 * Punkts zeigt Störungen; ist kein Feed mehr erreichbar, heißt der Inhalt „veraltet“. Einzelheiten im Tooltip.
 * `contentAt`: Abrufzeit der neuesten gezeigten Meldung, für den Stand ohne gelungenen Abruf in dieser Sitzung.
 */
export function HealthChip({ health, hasContent, contentAt, compact }: { health: FeedHealth; hasContent: boolean; contentAt?: number | null; compact?: boolean }) {
  const t = useT();
  const now = useNow(30_000);
  const failed = health.error + health.stale;
  const stamp = (at: number) => (fmtDate(at) === fmtDate(now) ? fmtTime(at) : fmtDateTime(at));
  let tone: 'ok' | 'warn' | 'critical' | 'muted' = 'muted';
  let text: string;
  if (health.phase === 'off') text = t('Feeds aus', 'Feeds off');
  else if (health.phase === 'pending') text = t(`Abruf ${health.active - health.pending}/${health.active}`, `Fetching ${health.active - health.pending}/${health.active}`);
  else if (health.phase === 'down') {
    tone = 'critical';
    text = !hasContent ? t('Abruf gescheitert', 'Fetch failed') : contentAt ? t(`Veraltet · ${stamp(contentAt)}`, `Stale · ${stamp(contentAt)}`) : t('Veraltet', 'Stale');
  } else {
    tone = health.phase === 'degraded' ? 'warn' : 'ok';
    const at = health.lastOkAt ? t(`Stand ${stamp(health.lastOkAt)}`, `As of ${stamp(health.lastOkAt)}`) : t('aktuell', 'current');
    text = health.phase === 'degraded' && !compact ? `${t(`${failed} von ${health.active} gestört`, `${failed} of ${health.active} failing`)} · ${at}` : at;
  }
  const detail = [
    health.phase === 'down' && hasContent ? t('Kein Feed ist erreichbar. Die gezeigten Meldungen stammen aus früheren Abrufen.', 'No feed is reachable. The reports shown come from earlier requests.') : '',
    failureSummary(health),
    health.pending && health.phase !== 'pending' ? t(`${health.pending} Abrufe stehen noch aus`, `${health.pending} requests pending`) : '',
    health.lastOkAt ? t(`Letzter gelungener Abruf: ${fmtDateTime(health.lastOkAt)}`, `Last successful request: ${fmtDateTime(health.lastOkAt)}`) : '',
    t('Klick: Feedzustände im Newsroom', 'Click: feed status in the newsroom'),
  ].filter(Boolean).join(' · ');
  return (
    <Tooltip content={detail} placement="top-end">
      <button type="button" className={cx('nw-health', `is-${tone}`)} data-phase={health.phase} onClick={() => openNewsroom('feeds')}>
        <i className={cx('ui-dot', health.phase === 'pending' && 'is-live')} />
        <span>{text}</span>
      </button>
    </Tooltip>
  );
}
