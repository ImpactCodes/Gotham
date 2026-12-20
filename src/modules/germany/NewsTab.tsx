/**
 * Reiter „Nachrichten“: deutsche Meldungen aus dem Nachrichtenmodul, wahlweise nur das gewählte Gebiet (Kartenort,
 * Bundesland des Regionalfeeds oder Ortsname) und nach Thema. Zeilen und Fenster kommen aus dem Nachrichtenmodul.
 */
import '@/modules/news/news.css';
import { useMemo } from 'react';
import { Newspaper } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { openMenu } from '@/core/store';
import { setCustom, useCustom } from '@/core/settings';
import { EmptyState, ErrorState, LoadingState, Segmented, Switch, useNow, VirtualList } from '@/ui';
import { openReport, reportMenu } from '@/modules/news/actions';
import { useNews, type NewsArticle, type NewsCluster } from '@/modules/news/logic';
import { ReportRow } from '@/modules/news/parts';
import { inRegion, placeMatches, stateMatches, type Region } from './regions';

type Topic = 'all' | 'schleswig-holstein' | 'police' | 'fire' | 'traffic' | 'weather' | 'state' | 'federal';
const TOPICS: { value: Topic; de: string; en: string }[] = [
  { value: 'all', de: 'Alle', en: 'All' }, { value: 'schleswig-holstein', de: 'SH', en: 'SH' }, { value: 'police', de: 'Polizei', en: 'Police' },
  { value: 'fire', de: 'Feuerwehr', en: 'Fire' }, { value: 'traffic', de: 'Verkehr', en: 'Traffic' }, { value: 'weather', de: 'Wetter', en: 'Weather' },
  { value: 'state', de: 'Land', en: 'State' }, { value: 'federal', de: 'Bund', en: 'Federal' },
];

function articleInRegion(r: Region, a: NewsArticle): boolean {
  return inRegion(r, a.lon, a.lat) || stateMatches(r, a.scene.region) || stateMatches(r, a.feedOrigin.region) || placeMatches(r, a.place)
    || ((r.id === 'sh' || r.id === 'north') && a.category === 'schleswig-holstein');
}
export const clusterInRegion = (r: Region, c: NewsCluster) => r.id === 'de' || articleInRegion(r, c.lead) || c.articles.some((a) => articleInRegion(r, a));

export function NewsTab({ region }: { region: Region }) {
  const t = useT();
  const now = useNow(30_000);
  const topic = useCustom<Topic>('germany.ui.newsTopic', 'all');
  const onlyRegion = useCustom<boolean>('germany.ui.newsRegion', true);
  const news = useNews({ scope: 'DE', category: topic === 'all' ? undefined : topic, limit: 400 });
  const shown = useMemo(() => (onlyRegion ? news.clusters.filter((c) => clusterInRegion(region, c)) : news.clusters), [news.clusters, onlyRegion, region]);
  const articles = useMemo(() => shown.reduce((n, c) => n + c.articles.length, 0), [shown]);

  let body;
  if (news.error && !news.clusters.length) body = <ErrorState detail={news.error.message} onRetry={news.reload} />;
  else if (news.loading && !news.clusters.length) body = <LoadingState title={t('Meldungen werden geladen', 'Loading reports')} />;
  else if (!news.clusters.length) body = <EmptyState icon={Newspaper} title={t('Keine Meldungen', 'No reports')} detail={t('Für dieses Thema sind keine deutschen Meldungen gespeichert. Feedzustände stehen im Newsroom.', 'No German reports are stored for this topic. Feed states are in the newsroom.')} />;
  else if (!shown.length) body = <EmptyState icon={Newspaper} title={t('Keine Treffer', 'No results')} detail={t(`Keine Meldung mit Bezug zu ${t.bi(region)} (Kartenort, Bundesland des Regionalfeeds oder Ortsname).`, `No report related to ${t.bi(region)} (map place, state of the regional feed or place name).`)} />;
  else {
    body = (
      <VirtualList
        items={shown} getId={(c) => c.id} estimate={52} label={t('Meldungen', 'Reports')}
        onOpen={(c) => openReport(c.id)} onContextMenu={(c, e) => openMenu(e, reportMenu(c))}
        renderItem={(c) => <ReportRow cluster={c} now={now} highlight hideCategory={topic !== 'all'} />}
      />
    );
  }

  return (
    <div className="de-news" data-de="news">
      <div className="de-news-tools">
        <Segmented<Topic> size="sm" label={t('Thema', 'Topic')} value={topic} onChange={(v) => setCustom('germany.ui.newsTopic', v)} options={TOPICS.map((x) => ({ value: x.value, label: t(x.de, x.en) }))} />
        {region.id !== 'de' && <Switch checked={onlyRegion} onChange={(v) => setCustom('germany.ui.newsRegion', v)} label={t(`nur ${t.bi(region.short)}`, `${t.bi(region.short)} only`)} />}
        <span className="ui-spacer" />
        <span className="de-count"><b>{fmtNum(shown.length)}</b> {t('Meldungen', 'reports')} · {fmtNum(articles)} {t('Artikel', 'articles')}</span>
      </div>
      <div className="de-news-list">{body}</div>
    </div>
  );
}
