/**
 * Detailansicht einer Meldung: alle Artikel der Gruppe mit Herkunft (Verlag, Agentur, Feed), getrennten Zeiten und
 * Originallinks. Mehrere Berichte werden nie als Bestätigung dargestellt.
 */
import './news.css';
import { useCallback, useEffect, useState } from 'react';
import { CircleDashed, Copy, ExternalLink, FolderPlus, MapPin, PictureInPicture2, Sparkles } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { bus } from '@/core/bus';
import { fmtAgo, fmtCoord, fmtDateTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { closeWindow, openView, toast } from '@/core/store';
import { Assertion, Badge, Button, EmptyState, ErrorState, Icon, IconButton, LoadingState, menuTrigger, SetupNotice, Tooltip, useNow } from '@/ui';
import { categoryLabel, clusterOf, type NewsArticle, type NewsCluster } from './logic';
import { addReportToCase, copyLink, openOriginal, openReport, reportMenu, showReportOnMap, summarizeReport } from './actions';
import { LevelBadge, Prio, WhenText } from './parts';
import { articlesLabel, levelOf, levelOfArticle, levelReason, outletsLabel, placeOfCluster, scopeLabel, toGeoItem } from './present';

interface ReportState { cluster: NewsCluster | null; loading: boolean; error: Error | null }

/** Lädt die Gruppe zu einer Meldung und hält sie aktuell, wenn neue Artikel eintreffen. */
export function useReport(id: string | null): ReportState & { reload: () => void } {
  const [state, setState] = useState<ReportState>({ cluster: null, loading: !!id, error: null });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => { setState({ cluster: null, loading: !!id, error: null }); }, [id]);
  useEffect(() => {
    if (!id) return;
    let current = true;
    clusterOf(id).then(
      (cluster) => { if (current) setState({ cluster, loading: false, error: null }); },
      (e) => { if (current) setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e : new Error(String(e)) })); },
    );
    return () => { current = false; };
  }, [id, version]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => { timer ??= setTimeout(() => { timer = undefined; reload(); }, 1500); };
    const off = [bus.on('news:new', later), bus.on('data:changed', ({ table }) => { if (table === 'news_articles' || table === '*') later(); })];
    return () => { clearTimeout(timer); off.forEach((stop) => stop()); };
  }, [reload]);
  return { ...state, reload };
}

function ArticleItem({ article: a, lead, single, now }: { article: NewsArticle; lead: NewsArticle; single: boolean; now: number }) {
  const t = useT();
  const agencies = a.agency?.split(',').filter(Boolean) ?? [];
  const isLead = a.id === lead.id;
  return (
    <li className="nw-article" data-article={a.id}>
      <div className="nw-article-head">
        <strong title={a.publisher}>{a.publisher}</strong>
        {agencies.map((name) => <Badge key={name} title={t('Im Feed genannte Agentur', 'Agency named in the feed')}>{name}</Badge>)}
        {isLead && !single && <Badge tone="accent" title={t('Diese Meldung steht in Laufband und Feed für die Gruppe', 'This article represents the group in ticker and feed')}>{t('Leitmeldung', 'Lead')}</Badge>}
        {levelOfArticle(a) === 2 && <LevelBadge level={2} />}
        <span className="ui-spacer" />
        <WhenText article={a} now={now} />
      </div>
      {!isLead && <div className="nw-article-title">{a.title}</div>}
      {a.summary && !isLead && a.summary !== lead.summary && <p className="nw-article-summary">{a.summary}</p>}
      <dl className="nw-article-facts">
        <dt>{t('Veröffentlicht', 'Published')}</dt>
        <dd>{a.dateUnknown ? <span className="nw-when is-unknown">{t('vom Feed nicht angegeben', 'not given by the feed')}</span> : <>{fmtDateTime(a.published_at)} <small>{fmtAgo(a.published_at, now)}</small></>}</dd>
        <dt>{t('Abgerufen', 'Retrieved')}</dt>
        <dd>{fmtDateTime(a.fetched_at)} <small>{fmtAgo(a.fetched_at, now)}</small></dd>
        <dt>{t('Verlag', 'Publisher')}</dt>
        <dd className="is-plain">{a.publisher}</dd>
        <dt>{t('Agentur', 'Agency')}</dt>
        <dd className="is-plain">{agencies.length ? agencies.join(', ') : <small>{t('im Feed keine genannt', 'none named in the feed')}</small>}</dd>
        <dt>Feed</dt>
        <dd className="is-plain">{a.feed?.name ?? a.feed_id} <small>· {scopeLabel(a.scope === 'DE' ? 'DE' : 'WORLD')} · {categoryLabel(a.category)}{a.region ? ` · ${a.region}` : ''}</small></dd>
        {a.place && a.lat != null && a.lon != null && <><dt>{t('Ort', 'Place')}</dt><dd>{a.place} <small>{fmtCoord(a.lat, a.lon, 3)} · {t('aus dem Titel erkannt', 'derived from the headline')}</small></dd></>}
        <dt>{t('Adresse', 'Address')}</dt>
        <dd>{a.url}</dd>
        {a.feed?.terms && <><dt>{t('Nutzung', 'Terms')}</dt><dd className="is-plain"><small>{a.feed.terms}</small></dd></>}
      </dl>
      <div className="nw-article-actions">
        <Button size="sm" icon={ExternalLink} onClick={() => openOriginal(a)}>{t('Original öffnen', 'Open original')}</Button>
        <Button size="sm" variant="ghost" icon={Copy} onClick={() => void copyLink(a.url)}>{t('Link kopieren', 'Copy link')}</Button>
      </div>
    </li>
  );
}

export interface ReportDetailProps {
  /** Kennung einer Meldung oder Gruppe */
  id: string | null;
  /** In der Seitenleiste des Newsrooms: Schaltfläche zum Herauslösen in ein Fenster */
  pane?: boolean;
}

export function ReportDetail({ id, pane }: ReportDetailProps) {
  const t = useT();
  const now = useNow(30_000);
  const { cluster, loading, error, reload } = useReport(id);

  if (!id) return <EmptyState title={t('Keine Meldung gewählt', 'No report selected')} detail={t('Eine Meldung in einer Spalte oder im Archiv anklicken: Hier erscheinen alle Berichte dazu mit Herkunft, Zeiten und Originallinks.', 'Click a report in a column or in the archive: all articles on it appear here with origin, times and original links.')} />;
  if (loading && !cluster) return <LoadingState title={t('Meldung wird gelesen', 'Reading report')} />;
  if (error && !cluster) return <ErrorState title={t('Meldung nicht lesbar', 'Report not readable')} detail={error.message} onRetry={reload} />;
  if (!cluster) return <EmptyState title={t('Meldung nicht mehr vorhanden', 'Report no longer available')} detail={t('Sie wurde nach Ablauf der Aufbewahrungsfrist gelöscht.', 'It was removed after the retention period.')} />;

  const { lead, articles } = cluster;
  const level = levelOf(cluster);
  const place = placeOfCluster(cluster);
  const single = articles.length === 1;
  const located = !!toGeoItem(cluster);
  const aiText = articles.find((a) => a.ai_summary)?.ai_summary;
  return (
    <div className="nw-detail" data-report-detail={cluster.id}>
      <div className="nw-detail-scroll">
        <header className="nw-detail-head" tabIndex={0} {...menuTrigger(() => reportMenu(cluster, { noDetails: true }))}>
          <div className="nw-detail-tags">
            <Prio level={level} reason={levelReason(cluster)} />
            <LevelBadge level={level} />
            <span className="nw-cat">{scopeLabel(lead.scope === 'DE' ? 'DE' : 'WORLD')} · {categoryLabel(lead.category)}</span>
            {place && (
              <Tooltip content={t(`${place}: auf Karte zeigen`, `${place}: show on map`)}>
                <button type="button" className="nw-place" aria-label={t(`${place}: auf Karte zeigen`, `${place}: show on map`)} onClick={() => showReportOnMap(cluster)}><Icon icon={MapPin} size="sm" /><span>{place}</span></button>
              </Tooltip>
            )}
            <span className="ui-spacer" />
            <WhenText article={lead} now={now} />
          </div>
          <h3>{lead.title}</h3>
          {lead.summary && <p>{lead.summary}</p>}
        </header>

        <div className="nw-basis" role="note">
          <Icon icon={CircleDashed} />
          <div>
            <b>{single ? t(`Einzelmeldung von ${lead.publisher}`, `Single report by ${lead.publisher}`) : `${t(`${outletsLabel(cluster.publishers.length)} berichten`, `${outletsLabel(cluster.publishers.length)} report this`)} · ${articlesLabel(articles.length)}`}</b>
            {cluster.agencies.length > 0 && <> · {t('genannte Agenturen', 'agencies named')}: {cluster.agencies.join(', ')}</>}
            <br />
            {single
              ? t('In den abonnierten Feeds gibt es keinen weiteren Bericht dazu. GOTHAM hat den Inhalt nicht geprüft.', 'The subscribed feeds contain no other article on this. GOTHAM has not verified the content.')
              : t('Die Zahl ist keine Bestätigung: Übernahmen, Senderverbünde und gemeinsame Erstquellen (Agentur, Pressestelle) lassen sich aus den Feeds nicht sicher erkennen. GOTHAM hat den Inhalt nicht geprüft.', 'The number is no confirmation: syndication, broadcaster networks and shared original sources (agency, press office) cannot be reliably detected from the feeds. GOTHAM has not verified the content.')}
          </div>
        </div>

        {aiText && (
          <div className="nw-ai">
            <Assertion kind="proposed"><p>{aiText}</p></Assertion>
          </div>
        )}

        <div className="nw-detail-section">
          <span>{single ? t('Bericht und Herkunft', 'Article and origin') : t('Berichte und Herkunft', 'Articles and origin')}</span>
          <span className="ui-count">{articles.length}</span>
        </div>
        <ol className="nw-articles">
          {articles.map((a) => <ArticleItem key={a.id} article={a} lead={lead} single={single} now={now} />)}
        </ol>
      </div>
      <footer className="nw-detail-foot">
        <Button size="sm" icon={ExternalLink} onClick={() => openOriginal(lead)}>{t('Original', 'Original')}</Button>
        <Button size="sm" icon={MapPin} disabled={!located} tooltip={located ? t('Auf Karte zeigen', 'Show on map') : t('Kein eindeutiger Ort im Titel erkannt', 'No unambiguous place found in the headline')} onClick={() => showReportOnMap(cluster)}>{t('Karte', 'Map')}</Button>
        <Button size="sm" icon={FolderPlus} tooltip={t('In die aktive Rechercheakte übernehmen', 'Add to the active case')} onClick={() => void addReportToCase(cluster)}>{t('In Akte', 'To case')}</Button>
        <Button size="sm" variant="ai" icon={Sparkles} tooltip={t('Zusammenfassung durch GOTHAM AI vorbereiten; gesendet wird erst nach Bestätigung', 'Prepare a summary by GOTHAM AI; nothing is sent before you confirm')} onClick={() => void summarizeReport(cluster)}>{t('Zusammenfassen', 'Summarise')}</Button>
        <span className="ui-spacer" />
        {pane && <IconButton size="sm" icon={PictureInPicture2} label={t('In eigenem Fenster öffnen', 'Open in separate window')} onClick={() => openReport(cluster.id, true)} />}
      </footer>
    </div>
  );
}

/* ── Fenster ──────────────────────────────────────────────────────────── */
/** Liest die Kennung aus den Fenster-Props: `{ id }`, oder ein Kartenobjekt der Ebenen `news-*` als `{ item }`. */
function idFromProps(props: any): string | null {
  const item = props?.item;
  const candidates = [props?.id, props?.clusterId, props?.articleId, item?.groupKey, item?.props?.articleId, typeof item?.id === 'string' && item.id.startsWith('news:') ? item.id.slice(5) : null];
  return candidates.find((v): v is string => typeof v === 'string' && v.length > 0) ?? null;
}

export default function ArticleWindow({ props }: { windowId: string; props: unknown }) {
  return <ReportDetail id={idFromProps(props)} />;
}

export function AiSetupWindow({ windowId }: { windowId: string; props: unknown }) {
  const t = useT();
  return (
    <div className="nw-setup">
      <SetupNotice
        title={t('Für Zusammenfassungen fehlt der Anthropic-Schlüssel', 'Summaries need an Anthropic key')}
        provider="Anthropic (Claude API)"
        cost={t('kostenpflichtig nach Verbrauch, Tages- und Monatsgrenze einstellbar', 'billed by usage, daily and monthly limits can be set')}
        steps={[
          t('Bei Anthropic einen API-Schlüssel anlegen.', 'Create an API key at Anthropic.'),
          t('In den Einstellungen unter GOTHAM AI eintragen. Er liegt danach im Schlüsselspeicher von Windows; die Oberfläche kann ihn nicht lesen.', 'Enter it in Settings under GOTHAM AI. It is then kept in the Windows credential store; the interface cannot read it.'),
          t('Die Zusammenfassung erneut anfordern. Gesendet wird erst nach deiner Bestätigung.', 'Request the summary again. Nothing is sent before you confirm.'),
        ]}
        onSetup={() => {
          if (!registry.views.has('settings')) return void toast('info', t('Die Einstellungen sind in diesem Build nicht enthalten.', 'Settings are not part of this build.'));
          openView('settings');
          closeWindow(windowId);
        }}
        setupLabel={t('Einstellungen öffnen', 'Open settings')}
        onDocs={() => void openExternal('https://console.anthropic.com/settings/keys')}
      />
    </div>
  );
}
