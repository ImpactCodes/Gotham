/**
 * Reiter „Lage“: amtliche Warnungen im gewählten Gebiet. DWD-Wetterwarnungen, Bevölkerungswarnungen (NINA),
 * Vorabinformationen des DWD (ohne Fläche, je Bundesland), Hochwasserwarnungen der Länder (NINA) und Pegel über mittlerem
 * Hochwasser (PEGELONLINE). Sortiert nach Schweregrad.
 */
import { useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { fmtDateTime } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { failLabel, isAbort, SourceError } from '@/core/source';
import type { GeoItem, Severity } from '@/core/types';
import { Button, cx, ErrorState, IconButton, LoadingState, SeverityMark, SourceStamp, useNow } from '@/ui';
import { loadDwdWarnList, type DwdWarnList } from './logic';
import { itemInRegion, REGIONS, type Region } from './regions';
import { countText, ItemRow, LayerSection, useLayerBlock } from './parts';

const bySeverity = (a: GeoItem, b: GeoItem) => (b.severity ?? 0) - (a.severity ?? 0) || (a.eventTime ?? 0) - (b.eventTime ?? 0);

function Block({ id, title, region, filter, empty, meta, note, limit = 12 }: {
  id: string; title: string; region: Region; filter?: (i: GeoItem) => boolean; empty: string; meta?: (i: GeoItem) => React.ReactNode; note?: React.ReactNode; limit?: number;
}) {
  const t = useT();
  const { st } = useLayerBlock(id);
  const [all, setAll] = useState(false);
  const scoped = useMemo(() => st.items.filter((i) => (!filter || filter(i)) && itemInRegion(region, i)).sort(bySeverity), [st.items, filter, region]);
  const total = useMemo(() => (filter ? st.items.filter(filter).length : st.items.length), [st.items, filter]);
  const shown = all ? scoped : scoped.slice(0, limit);
  return (
    <LayerSection id={id} title={title} count={st.status !== 'off' && st.status !== 'loading' ? countText(scoped.length, total, t) : undefined} note={note}>
      {scoped.length ? (
        <>
          <ul className="de-items">{shown.map((i) => <ItemRow key={i.id} item={i} meta={meta?.(i)} />)}</ul>
          {scoped.length > limit && <Button size="sm" variant="ghost" className="de-more" onClick={() => setAll(!all)}>{all ? t('Weniger zeigen', 'Show fewer') : t(`Alle ${scoped.length} zeigen`, `Show all ${scoped.length}`)}</Button>}
        </>
      ) : <p className="de-note">{empty}</p>}
    </LayerSection>
  );
}

const expiresOf = (i: GeoItem) => (typeof i.props?.expires === 'number' ? i.props.expires : null);

/** Länderkürzel für die Vorabinformationen: eigene, sonst die des kleinsten Gebiets mit Kürzeln, das den Mittelpunkt enthält (Kiel → SH) */
function stateCodesOf(region: Region): string[] {
  if (region.id === 'de' || region.stateCodes.length) return region.stateCodes;
  const [w, s, e, n] = region.bbox;
  const cx = (w + e) / 2;
  const cy = (s + n) / 2;
  const area = (b: readonly number[]) => (b[2] - b[0]) * (b[3] - b[1]);
  const host = REGIONS.filter((r) => r.stateCodes.length && cx >= r.bbox[0] && cx <= r.bbox[2] && cy >= r.bbox[1] && cy <= r.bbox[3]).sort((a, b) => area(a.bbox) - area(b.bbox))[0];
  return host?.stateCodes ?? [];
}

const ADVANCE_REFRESH_MS = 10 * 60_000;

/**
 * Vorabinformationen des DWD (noch keine Warnung, ohne Warnfläche): je Bundesland aus der Warnliste (`loadDwdWarnList`, Wunsch U12).
 * Sie gelten landesweit; für Städte stehen deshalb die Vorabinformationen ihres Landes da.
 */
function AdvanceBlock({ region }: { region: Region }) {
  const t = useT();
  const now = useNow(60_000);
  const codes = useMemo(() => stateCodesOf(region), [region]);
  const key = codes.join(',');
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<{ status: 'loading' | 'ok' | 'error'; list: DwdWarnList | null; error: unknown }>({ status: 'loading', list: null, error: null });
  useEffect(() => { const id = setInterval(() => { if (!document.hidden) setTick((x) => x + 1); }, ADVANCE_REFRESH_MS); return () => clearInterval(id); }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    setState((s) => ({ status: 'loading', list: s.list, error: null }));
    loadDwdWarnList({ signal: ctrl.signal, states: key ? key.split(',') : undefined }).then(
      (list) => setState({ status: 'ok', list, error: null }),
      (error) => { if (!isAbort(error)) setState((s) => ({ status: 'error', list: s.list, error })); },
    );
    return () => ctrl.abort();
  }, [key, tick]);
  const source = registry.sources.get('dwd-warnings');
  const list = state.list;
  const scope = !codes.length ? t('ganz Deutschland', 'all of Germany') : region.stateCodes.length ? t.bi(region) : `${t.bi(region)} (${t('Land', 'state')} ${codes.join('/')})`;
  const err = state.error;
  return (
    <section className="de-block" data-de="advance">
      <header className="de-block-head">
        <h4>{t('Vorabinformationen (DWD)', 'Advance information (DWD)')}</h4>
        {list && <span className="de-count"><b>{list.advance.length}</b></span>}
        <span className="ui-spacer" />
        {list && source && <SourceStamp source={source.name} fetchedAt={list.fetchedAt} stale={list.stale} license={source.license} />}
        <IconButton size="sm" icon={RefreshCw} label={t('Neu abrufen', 'Request again')} loading={state.status === 'loading'} onClick={() => setTick((x) => x + 1)} />
      </header>
      {state.status === 'error' && (
        list
          ? <p className="de-note is-warn" role="alert">{t('Letzter Abruf fehlgeschlagen, angezeigt ist der vorige Stand.', 'Last request failed, the previous state is shown.')} {err instanceof SourceError ? `${failLabel(err.kind)}: ${err.message}` : String((err as Error)?.message ?? err)}</p>
          : <ErrorState compact detail={err instanceof SourceError ? `${failLabel(err.kind)}: ${err.message}` : String((err as Error)?.message ?? err)} onRetry={() => setTick((x) => x + 1)} />
      )}
      {!list && state.status === 'loading' && <LoadingState compact title={t('Warnliste wird gelesen', 'Reading warning list')} />}
      {list && (list.advance.length ? (
        <ul className="de-items">
          {list.advance.map((w) => (
            <li key={`${w.cellId}-${w.event}-${w.start ?? ''}`} className={cx('de-item', 'is-advance', `sev-${Math.max(1, Math.min(4, w.level)) as Severity}`)}>
              <SeverityMark level={Math.max(1, Math.min(4, w.level)) as Severity} hideLabel />
              <span className="de-item-main">
                <span className="de-item-title ui-selectable">{w.headline || w.event}</span>
                <span className="de-item-meta">
                  <span className="is-warn">{t('noch keine Warnung', 'not yet a warning')}</span>
                  {w.region && <span>{w.region}</span>}
                  {w.state && <span>{w.state}</span>}
                  {w.start != null && <span>{w.start > now ? t('ab', 'from') : t('seit', 'since')} {fmtDateTime(w.start)}</span>}
                  {w.end != null && <span>{t('bis', 'until')} {fmtDateTime(w.end)}</span>}
                </span>
                {w.description && <span className="de-advance-text ui-selectable">{w.description}</span>}
              </span>
            </li>
          ))}
        </ul>
      ) : <p className="de-note">{t(`Keine Vorabinformation des DWD für ${scope}.`, `No DWD advance information for ${scope}.`)}</p>)}
      <p className="de-note">{t(`Vorabinformationen kündigen mögliche Unwetter an, bevor eine Warnung mit Fläche besteht. Gebiet: ${scope}; Stand laut DWD ${list ? fmtDateTime(list.time) : '–'}.`, `Advance information announces possible severe weather before a warning with an area exists. Area: ${scope}; as of ${list ? fmtDateTime(list.time) : '–'} per DWD.`)}</p>
    </section>
  );
}

export function LageTab({ region }: { region: Region }) {
  const t = useT();
  const name = t.bi(region);
  const highWater = useMemo(() => (i: GeoItem) => (i.severity ?? 0) >= 2, []);
  return (
    <div className="de-scroll" data-de="lage">
      <Block
        id="dwd-warnings" title={t('Wetterwarnungen (DWD)', 'Weather warnings (DWD)')} region={region}
        empty={t(`Keine amtliche Wetterwarnung des DWD für ${name}.`, `No official DWD weather warning for ${name}.`)}
        meta={(i) => <>{i.region && <span>{i.region}</span>}{expiresOf(i) && <span>{t('bis', 'until')} {fmtDateTime(expiresOf(i)!)}</span>}{i.status === 'upcoming' && <span className="is-warn">{t('angekündigt', 'upcoming')}</span>}</>}
        note={<p className="de-note">{t('Zugeordnet über den Mittelpunkt der Warnfläche (Landkreis, Küste, Binnensee). Vorabinformationen ohne Fläche stehen im nächsten Block.', 'Assigned via the centre of the warning area (district, coast, lake). Advance information without an area is in the next block.')}</p>}
      />
      <AdvanceBlock region={region} />
      <Block
        id="civil-warnings" title={t('Bevölkerungswarnungen (NINA)', 'Civil warnings (NINA)')} region={region}
        empty={t(`Keine MoWaS- oder KATWARN-Meldung für ${name}.`, `No MoWaS or KATWARN alert for ${name}.`)}
        meta={(i) => <>{i.region && <span>{i.region}</span>}</>}
      />
      <Block
        id="flood-warnings-de" title={t('Hochwasserwarnungen', 'Flood warnings')} region={region}
        empty={t(`Keine Hochwasserwarnung der Länder für ${name}.`, `No state flood warning for ${name}.`)}
        meta={(i) => <>{i.region && <span>{i.region}</span>}</>}
      />
      <Block
        id="water-levels" title={t('Pegel über mittlerem Hochwasser', 'Gauges above mean high water')} region={region} filter={highWater} limit={8}
        empty={t(`Kein Pegel in ${name} über mittlerem Hochwasser.`, `No gauge in ${name} above mean high water.`)}
        meta={(i) => <>{i.value != null && <span className="is-warn">{i.value} {i.unit ?? ''}</span>}{i.region && <span>{i.region}</span>}</>}
        note={<p className="de-note">{t('Einstufung laut PEGELONLINE (MHW/HSW). Messwerte älter als 24 Stunden gelten als veraltet.', 'Classification according to PEGELONLINE (MHW/HSW). Readings older than 24 hours count as outdated.')}</p>}
      />
    </div>
  );
}
