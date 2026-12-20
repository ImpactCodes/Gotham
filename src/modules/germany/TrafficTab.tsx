/**
 * Reiter „Verkehr“: Autobahn (Sperrungen, Warnungen, Staus, Baustellen) aus der Autobahn-API des Bundes und
 * Bahnstörungen aus Nachrichten. Amtliche Bahnmeldungen gibt es ohne DB-Konto nicht; das steht ausdrücklich dabei.
 */
import '@/modules/news/news.css';
import { useEffect, useMemo, useState } from 'react';
import { Ban, RefreshCw, TrainFront } from 'lucide-react';
import { bus } from '@/core/bus';
import { fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { isAbort } from '@/core/source';
import type { GeoItem } from '@/core/types';
import { Button, EmptyState, ErrorState, Icon, IconButton, LoadingState, useNow } from '@/ui';
import { ReportRow } from '@/modules/news/parts';
import { openReport } from '@/modules/news/actions';
import type { NewsCluster } from '@/modules/news/logic';
import { loadRailNews, type GermanySummary } from './logic';
import { itemInRegion, type Region } from './regions';
import { countText, ItemRow, LayerSection, useLayerBlock } from './parts';

type T = ReturnType<typeof useT>;
interface TrafficProps { kind?: string; road?: string; direction?: string | null; blocked?: boolean; future?: boolean; startsAt?: number | null; endsAt?: number | null; delayMin?: number | null }
const propsOf = (i: GeoItem) => (i.props ?? {}) as TrafficProps;
const KIND: Record<string, [string, string]> = { closure: ['Sperrung', 'Closure'], warning: ['Warnung', 'Warning'], roadworks: ['Baustelle', 'Roadworks'] };

const rank = (i: GeoItem) => { const p = propsOf(i); return (p.blocked ? 1000 : 0) + (p.kind === 'closure' ? 500 : 0) + (p.delayMin ?? 0); };

function TrafficMeta({ item, t }: { item: GeoItem; t: T }) {
  const p = propsOf(item);
  return (
    <>
      {p.road && <span className="de-road">{p.road}</span>}
      <span>{t(...(KIND[p.kind ?? ''] ?? [p.kind ?? '', p.kind ?? '']))}</span>
      {p.direction && <span>{p.direction}</span>}
      {p.blocked && <span className="is-crit">{t('gesperrt', 'closed')}</span>}
      {p.future && <span className="is-warn">{t('angekündigt', 'announced')}</span>}
      {p.delayMin != null && p.delayMin > 0 && <span className="is-warn">+{fmtNum(p.delayMin)} min</span>}
      {p.endsAt != null && <span>{t('bis', 'until')} {fmtDateTime(p.endsAt)}</span>}
    </>
  );
}

function RoadList({ id, title, region, limit, t }: { id: string; title: string; region: Region; limit: number; t: T }) {
  const { st } = useLayerBlock(id);
  const [all, setAll] = useState(false);
  const scoped = useMemo(() => st.items.filter((i) => itemInRegion(region, i)).sort((a, b) => rank(b) - rank(a)), [st.items, region]);
  const shown = all ? scoped : scoped.slice(0, limit);
  return (
    <LayerSection id={id} title={title} count={st.status !== 'off' && st.status !== 'loading' ? countText(scoped.length, st.items.length, t) : undefined}>
      {scoped.length ? (
        <>
          <ul className="de-items">{shown.map((i) => <ItemRow key={i.id} item={i} meta={<TrafficMeta item={i} t={t} />} />)}</ul>
          {scoped.length > limit && <Button size="sm" variant="ghost" className="de-more" onClick={() => setAll(!all)}>{all ? t('Weniger zeigen', 'Show fewer') : t(`Alle ${scoped.length} zeigen`, `Show all ${scoped.length}`)}</Button>}
        </>
      ) : <p className="de-note">{t(`Keine Meldung auf Autobahnen in ${t.bi(region)}.`, `No report on motorways in ${t.bi(region)}.`)}</p>}
    </LayerSection>
  );
}

function useRail(): { list: NewsCluster[] | null; error: string | null; loading: boolean; reload: () => void } {
  const [state, setState] = useState<{ list: NewsCluster[] | null; error: string | null; loading: boolean }>({ list: null, error: null, loading: true });
  const [v, setV] = useState(0);
  useEffect(() => {
    let current = true;
    setState((s) => ({ ...s, loading: true }));
    loadRailNews(40).then(
      (list) => { if (current) setState({ list, error: null, loading: false }); },
      (e) => { if (current && !isAbort(e)) setState((s) => ({ ...s, error: e instanceof Error ? e.message : String(e), loading: false })); },
    );
    return () => { current = false; };
  }, [v]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => { timer ??= setTimeout(() => { timer = undefined; setV((x) => x + 1); }, 2000); };
    const off = bus.on('news:new', later);
    return () => { off(); clearTimeout(timer); };
  }, []);
  return { ...state, reload: () => setV((x) => x + 1) };
}

export function TrafficTab({ region, summary }: { region: Region; summary: GermanySummary }) {
  const t = useT();
  const now = useNow(60_000);
  const rail = useRail();
  const s = summary.traffic;
  const failed = summary.autobahn['de-traffic']?.failed ?? [];
  const requests = summary.autobahn['de-traffic']?.requests ?? 0;
  return (
    <div className="de-scroll" data-de="verkehr">
      <section className="de-block">
        <header className="de-block-head"><h4>{t('Autobahnen · ganz Deutschland', 'Motorways · all of Germany')}</h4></header>
        <dl className="de-kpis">
          <div className="is-crit"><dt>{t('Sperrungen', 'Closures')}</dt><dd>{fmtNum(s.closures)}</dd></div>
          <div className="is-warn"><dt>{t('Warnungen', 'Warnings')}</dt><dd>{fmtNum(s.warnings)}</dd></div>
          <div><dt>{t('Staus', 'Jams')}</dt><dd>{fmtNum(s.jams)}</dd></div>
          <div><dt>{t('gesperrt', 'blocked')}</dt><dd>{fmtNum(s.blocked)}</dd></div>
          <div><dt>{t('Baustellen', 'Roadworks')}</dt><dd>{fmtNum(s.roadworks)}</dd></div>
          <div><dt>{t('angekündigt', 'announced')}</dt><dd>{fmtNum(s.future)}</dd></div>
        </dl>
        {s.longestDelays.length > 0 && (
          <p className="de-note">{t('Längster Zeitverlust:', 'Longest delay:')} {s.longestDelays.slice(0, 3).map((d) => `${d.road} +${fmtNum(d.delayMin)} min`).join(' · ')}</p>
        )}
        {failed.length > 0 && (
          <p className="de-note is-warn">{t(`${fmtNum(failed.length)} von ${fmtNum(requests)} Abrufen der Autobahn-API fehlgeschlagen (${failed.slice(0, 4).map((f) => f.road).join(', ')}${failed.length > 4 ? ' …' : ''}); dort fehlen Meldungen.`, `${fmtNum(failed.length)} of ${fmtNum(requests)} Autobahn API requests failed (${failed.slice(0, 4).map((f) => f.road).join(', ')}${failed.length > 4 ? ' …' : ''}); reports are missing there.`)}</p>
        )}
        <p className="de-note">{t('Zählung aus den eingeschalteten Ebenen „Verkehrsstörungen“ und „Baustellen“; Baustellen nur, wenn deren Ebene an ist.', 'Counted from the active layers “traffic disruptions” and “roadworks”; roadworks only when that layer is on.')}</p>
      </section>
      <RoadList id="de-traffic" title={t('Sperrungen und Warnungen', 'Closures and warnings')} region={region} limit={12} t={t} />
      <RoadList id="de-roadworks" title={t('Baustellen', 'Roadworks')} region={region} limit={8} t={t} />
      <section className="de-block" data-de="rail">
        <header className="de-block-head">
          <h4>{t('Bahn', 'Rail')}</h4>
          {rail.list && <span className="de-count"><b>{fmtNum(rail.list.length)}</b> {t('Meldungen (48 h)', 'reports (48 h)')}</span>}
          <span className="ui-spacer" />
          <IconButton size="sm" icon={RefreshCw} loading={rail.loading} label={t('Neu laden', 'Reload')} onClick={rail.reload} />
        </header>
        <p className="de-note is-warn"><Icon icon={Ban} size="sm" /> {t.bi(summary.rail.reason)}</p>
        {rail.error && !rail.list ? <ErrorState compact detail={rail.error} onRetry={rail.reload} />
          : !rail.list ? <LoadingState compact />
          : !rail.list.length ? <EmptyState compact icon={TrainFront} title={t('Keine Bahnstörung in den Nachrichten', 'No rail disruption in the news')} detail={t('Gesucht in den gespeicherten deutschen Meldungen der letzten 48 Stunden.', 'Searched in the stored German reports of the last 48 hours.')} />
          : (
            <div className="de-items" role="list">
              {rail.list.slice(0, 15).map((c) => (
                <div
                  role="listitem" key={c.id} className="de-rail" tabIndex={0} aria-label={t(`${c.lead.title}. Eingabetaste öffnet die Meldung.`, `${c.lead.title}. Enter opens the report.`)}
                  onClick={(e) => { if (!(e.target as HTMLElement).closest('button')) openReport(c.id); }}
                  onKeyDown={(e) => { if (e.target === e.currentTarget && e.key === 'Enter') openReport(c.id); }}
                >
                  <ReportRow cluster={c} now={now} highlight={false} hideCategory />
                </div>
              ))}
            </div>
          )}
      </section>
    </div>
  );
}
