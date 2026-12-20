/**
 * Themenreiter der Wirtschaftsansicht: Energie, Handel, Internetstörungen, Wirtschaftsnachrichten.
 *
 * Die Stromversorgung kommt direkt aus `powerSupplySnapshot()` der Wirtschaftslogik (ohne Kartenebene). Internetstörungen kommen
 * aus den Kartenebenen (`internet-outages`, `internet-outages-radar`): Die Ebene ruft erst ab, wenn der Nutzer sie einschaltet.
 * Handelspartner und Engpässe kommen aus `tradePartners()` und `chokepointOverview()` der Wirtschaftslogik.
 */
import '@/modules/news/news.css';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Download, ExternalLink, Globe2, MapPin, Power, RefreshCw, Ship, Zap } from 'lucide-react';
import { openExternal, showOnMap } from '@/core/actions';
import { fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { refreshLayer, setLayer, useLayer } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { useSetting } from '@/core/settings';
import { failLabel, isAbort, SourceError, useSource } from '@/core/source';
import { openMenu, toastError } from '@/core/store';
import type { GeoItem } from '@/core/types';
import {
  BlockedState, Button, Chart, EmptyState, ErrorState, Icon, IconButton, LoadingState, ProvenanceMark, Segmented, SetupNotice, SourceStamp, Switch,
  TelemetryGrid, tokenColor, useNow, useThemeVersion, VirtualList, type ChartOption,
} from '@/ui';
import { openReport, reportMenu } from '@/modules/news/actions';
import { ReportRow } from '@/modules/news/parts';
import { KeyDialog } from './KeyDialog';
import { keySetupFor } from './keys';
import { chokepointOverview, moneyText, powerSupplySnapshot, seriesDef, tradePartners, useEconomyNews, type Chokepoint, type ChokepointStats, type PowerSnapshot, type TradePartner } from './logic';
import { SeriesTile } from './Overview';
import { SeriesDetail } from './SeriesDetail';
import { errorText } from './present';
import { useEconomyUi } from './state';

const layerName = (id: string, t: ReturnType<typeof useT>) => { const d = registry.layers.get(id); return d ? t.bi(d) : id; };

/* ── Ebene als Datenquelle ────────────────────────────────────────────── */
function LayerBlock({ layerId, children, blocked }: { layerId: string; children: (items: GeoItem[]) => ReactNode; blocked?: ReactNode }) {
  const t = useT();
  const active = useSetting('map.activeLayers').includes(layerId);
  const state = useLayer(layerId);
  const name = layerName(layerId, t);
  const def = registry.layers.get(layerId);
  const source = def?.sourceIds[0] ? registry.sources.get(def.sourceIds[0]) : undefined;
  let body: ReactNode;
  if (!active) {
    body = (
      <EmptyState
        icon={Power} title={t(`„${name}“ ist aus`, `“${name}” is off`)}
        detail={t('Die Ebene ruft erst ab, wenn sie eingeschaltet ist. Sie erscheint dann auch auf der Weltkarte und lässt sich dort wieder ausschalten.', 'The layer only requests data once switched on. It then also appears on the world map and can be switched off there.')}
        actions={<Button variant="primary" icon={Power} onClick={() => setLayer(layerId, true)}>{t('Einschalten', 'Switch on')}</Button>}
      />
    );
  } else if (state.status === 'blocked') {
    body = blocked ?? <BlockedState detail={state.note ? t.bi(state.note) : state.error?.message} />;
  } else if (state.status === 'error' && !state.items.length) {
    body = <ErrorState title={state.error ? failLabel(state.error.kind) : undefined} detail={state.error?.message} onRetry={() => void refreshLayer(layerId).catch(() => {})} />;
  } else if ((state.status === 'loading' || state.status === 'off') && !state.items.length) {
    body = <LoadingState title={t('Ebene lädt', 'Layer loading')} detail={source?.name} />;
  } else if (state.status === 'empty' || !state.items.length) {
    body = <EmptyState title={t('Keine Meldungen', 'No reports')} detail={state.note ? t.bi(state.note) : t('Die Quelle hat geantwortet und meldet derzeit nichts.', 'The source answered and currently reports nothing.')} />;
  } else {
    body = children(state.items);
  }
  return (
    <div className="ec-layer">
      <div className="ec-layer-head">
        <span className="ui-caps">{name}</span>
        <span className="ui-spacer" />
        {active && source && <SourceStamp source={source.name} fetchedAt={state.fetchedAt ?? null} stale={state.stale} license={source.license} />}
        {active && <IconButton size="sm" icon={RefreshCw} label={t('Neu abrufen', 'Request again')} loading={state.status === 'loading'} onClick={() => void refreshLayer(layerId).catch((e) => toastError(name, e))} />}
        <Switch checked={active} onChange={(on) => setLayer(layerId, on)} label={t('Ebene an', 'Layer on')} hideLabel />
      </div>
      {state.status === 'error' && state.items.length > 0 && (
        <p className="ec-banner" role="alert">{t('Letzter Abruf fehlgeschlagen, angezeigt ist der vorige Stand.', 'Last request failed, the previous state is shown.')} {state.error ? `${failLabel(state.error.kind)}: ${state.error.message}` : ''}</p>
      )}
      <div className="ec-layer-body">{body}</div>
    </div>
  );
}

/* ── Energie ──────────────────────────────────────────────────────────── */
const SIGNAL_WORD = (n: number | null, t: ReturnType<typeof useT>) => (n == null ? null : [t('rot', 'red'), t('gelb', 'yellow'), t('grün', 'green')][n] ?? String(n));

function PowerSupply({ snapshot, signalError }: { snapshot: PowerSnapshot; signalError: string | null }) {
  const t = useT();
  const theme = useThemeVersion();
  const s = snapshot;
  const gw = (mw: number | null | undefined) => (mw == null ? null : fmtNum(mw / 1000, 1));
  const gen = useMemo(() => Object.entries(s.generationMw ?? {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 12), [s.generationMw]);
  const option = useMemo((): ChartOption => ({
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (p: unknown) => { const x = (p as { name: string; value: number }[])[0]; return x ? `${x.name}: ${fmtNum(x.value / 1000, 2)} GW` : ''; } },
    grid: { left: 8, right: 16, top: 4, bottom: 4, containLabel: true },
    xAxis: { type: 'value', axisLabel: { formatter: (v: number) => `${fmtNum(v / 1000, 0)} GW` } },
    yAxis: { type: 'category', inverse: true, data: gen.map(([k]) => k) },
    series: [{ type: 'bar', data: gen.map(([, v]) => v), itemStyle: { color: tokenColor('--series-2') }, barMaxWidth: 12 }],
    // theme gehört dazu, damit Farben nach einem Theme-Wechsel neu gelesen werden
  }), [gen, theme]);
  const crossBorder = s.crossBorderMw == null ? null : s.crossBorderMw < 0 ? t(`Nettoexport ${gw(-s.crossBorderMw)}`, `net export ${gw(-s.crossBorderMw)}`) : t(`Nettoimport ${gw(s.crossBorderMw)}`, `net import ${gw(s.crossBorderMw)}`);
  return (
    <div className="ec-power">
      <TelemetryGrid label={t('Stromversorgung Deutschland', 'Power supply Germany')} items={[
        { label: t('Last', 'Load'), value: gw(s.loadMw), unit: 'GW' },
        { label: t('Residuallast', 'Residual load'), value: gw(s.residualLoadMw), unit: 'GW' },
        { label: t('Erneuerbare an der Last', 'Renewables of load'), value: s.renewableSharePct == null ? null : fmtNum(s.renewableSharePct, 1), unit: '%' },
        { label: t('Grenzüberschreitender Handel', 'Cross-border trade'), value: crossBorder, unit: crossBorder ? 'GW' : undefined },
        { label: t('Ökostrom-Ampel', 'Green power signal'), value: signalError ? null : SIGNAL_WORD(s.signal, t), title: t('Die Ampel zeigt den Anteil erneuerbarer Energien, nicht die Versorgungssicherheit.', 'The signal shows the renewable share, not supply security.'), tone: s.signal === 0 ? 'warn' : 'default' },
        { label: t('Stand (Viertelstunde)', 'As of (quarter-hour)'), value: fmtDateTime(s.at), wide: true },
      ]} />
      {s.substitute && <p className="ec-hint">{t('Die Ampel beruht teilweise auf Ersatz- oder Prognosewerten des Anbieters.', 'The signal is partly based on substitute or forecast values of the provider.')}</p>}
      {signalError && <p className="ec-hint ec-warn-text">{t('Ökostrom-Ampel nicht abrufbar:', 'Green power signal unavailable:')} {signalError}</p>}
      <p className="ec-hint">{t('Die Ampel zeigt den Anteil erneuerbarer Energien, nicht die Versorgungssicherheit.', 'The signal shows the renewable share, not supply security.')}</p>
      {gen.length > 0 && (
        <>
          <span className="ui-caps ui-dim">{t('Erzeugung nach Energieträger (Bezeichnungen von Energy-Charts)', 'Generation by source (labels from Energy-Charts)')}</span>
          <Chart option={option} height={Math.max(120, gen.length * 18 + 16)} label={t('Erzeugung je Energieträger in der letzten Viertelstunde', 'Generation per source in the last quarter-hour')} />
        </>
      )}
    </div>
  );
}

export function EnergyTab() {
  const t = useT();
  return (
    <div className="ec-topic">
      <section className="ec-topic-main"><SeriesDetail id="power-de" chartHeight={260} /></section>
      <aside className="ec-topic-side">
        <PowerSupplyBlock />
        <div className="ec-side-tiles">
          <span className="ui-caps ui-dim"><Icon icon={Zap} size="sm" /> {t('Gas und Öl', 'Gas and oil')}</span>
          {['gas-europe', 'gas-henry-hub', 'brent'].map((id) => <SeriesTile key={id} id={id} />)}
        </div>
      </aside>
    </div>
  );
}

/**
 * Stromversorgung jetzt, direkt aus der Wirtschaftslogik (`powerSupplySnapshot`, Wunsch U10): ohne Umweg über die Kartenebene.
 * Der Schalter blendet zusätzlich die Ebene „Stromversorgungslage“ auf der Weltkarte ein; er ist für diese Anzeige nicht nötig.
 */
const POWER_REFRESH_MS = 15 * 60_000;
function PowerSupplyBlock() {
  const t = useT();
  const source = registry.sources.get('energy-charts');
  const onMap = useSetting('map.activeLayers').includes('power-supply');
  const [tick, setTick] = useState(0);
  useEffect(() => { const id = setInterval(() => { if (!document.hidden) setTick((n) => n + 1); }, POWER_REFRESH_MS); return () => clearInterval(id); }, []);
  const load = useLoad((signal) => powerSupplySnapshot({ signal }), [tick]);
  const r = load.data;
  let body: ReactNode;
  if (load.status === 'error' && !r) {
    const err = load.error;
    body = <ErrorState title={err instanceof SourceError ? failLabel(err.kind) : t('Abruf fehlgeschlagen', 'Request failed')} detail={err?.message} onRetry={load.reload} />;
  } else if (!r) {
    body = <LoadingState title={t('Stromdaten werden geladen', 'Loading power data')} detail={source?.name} />;
  } else if (!r.snapshot) {
    body = <EmptyState title={t('Kein Lastwert', 'No load value')} detail={t('Energy-Charts hat geantwortet, nennt für die letzten 24 Stunden aber keinen Lastwert.', 'Energy-Charts answered but gives no load value for the last 24 hours.')} />;
  } else {
    body = <PowerSupply snapshot={r.snapshot} signalError={r.signalError} />;
  }
  return (
    <div className="ec-layer" data-ec="power">
      <div className="ec-layer-head">
        <span className="ui-caps">{t('Stromversorgung Deutschland', 'Power supply Germany')}</span>
        <span className="ui-spacer" />
        {r && source && <SourceStamp source={source.name} fetchedAt={r.fetchedAt} stale={r.stale} license={source.license} />}
        <IconButton size="sm" icon={RefreshCw} label={t('Neu abrufen', 'Request again')} loading={load.status === 'loading'} onClick={load.reload} />
        <Switch checked={onMap} onChange={(on) => setLayer('power-supply', on)} label={t('Auch auf der Weltkarte zeigen', 'Also show on the world map')} hideLabel />
      </div>
      <div className="ec-layer-body">{body}</div>
    </div>
  );
}

/* ── Handel ───────────────────────────────────────────────────────────── */
type Load<T> = { status: 'idle' | 'loading' | 'ok' | 'error'; data: T | null; error: Error | null };

function useLoad<T>(fn: (signal: AbortSignal) => Promise<T>, deps: unknown[], enabled = true): Load<T> & { reload: () => void } {
  const [state, setState] = useState<Load<T>>({ status: enabled ? 'loading' : 'idle', data: null, error: null });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    setState((s) => ({ status: 'loading', data: s.data, error: null }));
    fn(ctrl.signal).then(
      (data) => setState({ status: 'ok', data, error: null }),
      (e) => { if (!isAbort(e)) setState({ status: 'error', data: null, error: e instanceof Error ? e : new Error(String(e)) }); },
    );
    return () => ctrl.abort();
    // fn ändert sich mit jeder Darstellung; neu geladen wird nur bei geänderten Angaben
  }, [...deps, version, enabled]);
  return { ...state, reload: () => setVersion((v) => v + 1) };
}

function TradePartners() {
  const t = useT();
  const thisYear = new Date().getUTCFullYear();
  const years = [thisYear - 1, thisYear - 2, thisYear - 3, thisYear - 4].map(String);
  const [flow, setFlow] = useState<'X' | 'M'>('X');
  const [year, setYear] = useState(years[0]);
  // UN Comtrade drosselt die Vorschau schon nach wenigen Abrufen: Die Tabelle lädt erst auf Wunsch
  const [requested, setRequested] = useState(false);
  const load = useLoad((signal) => tradePartners({ flow, year: Number(year), limit: 15, signal }), [flow, year], requested);
  const data = load.data;
  let body: ReactNode;
  if (!requested) {
    body = (
      <EmptyState
        compact icon={Download} title={t('Handelspartner auf Abruf', 'Trading partners on request')}
        detail={t('UN Comtrade erlaubt in der Vorschau nur wenige Abrufe kurz hintereinander. Die Tabelle lädt deshalb erst auf Wunsch (ein Abruf je Jahr und Richtung).', 'UN Comtrade allows only a few requests in a short time in its preview. The table therefore loads on request only (one request per year and direction).')}
        actions={<Button size="sm" icon={Download} onClick={() => setRequested(true)}>{t('Laden', 'Load')}</Button>}
      />
    );
  } else if (load.status === 'loading' && !data) body = <LoadingState compact title={t('UN Comtrade wird abgefragt', 'Querying UN Comtrade')} />;
  else if (load.status === 'error') body = <ErrorState compact title={load.error instanceof SourceError ? failLabel(load.error.kind) : undefined} detail={load.error instanceof SourceError ? errorText(load.error) : load.error?.message} onRetry={load.reload} />;
  else if (!data?.partners.length) body = <EmptyState compact title={t(`Für ${year} noch keine Meldung`, `No report for ${year} yet`)} detail={t('Deutschland hat für dieses Jahr an UN Comtrade noch nichts gemeldet. Ein früheres Jahr wählen.', 'Germany has not reported to UN Comtrade for this year yet. Choose an earlier year.')} />;
  else {
    const max = data.partners[0]?.valueUsd || 1;
    body = (
      <table className="ec-table">
        <thead><tr><th>{t('Partner', 'Partner')}</th><th className="is-num">{t('Wert', 'Value')}</th><th className="is-num">{t('Anteil', 'Share')}</th></tr></thead>
        <tbody>
          {data.partners.map((p: TradePartner) => (
            <tr key={p.code}>
              <td><span className="ec-bar" style={{ width: `${(p.valueUsd / max) * 100}%` }} aria-hidden />{p.name ?? `M49 ${p.code}`}</td>
              <td className="is-num ui-mono">{moneyText(p.valueUsd)}</td>
              <td className="is-num ui-mono">{data.totalUsd ? `${fmtNum((p.valueUsd / data.totalUsd) * 100, 1)} %` : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  const src = registry.sources.get('comtrade-preview');
  return (
    <section className="ec-card">
      <header className="ec-card-head">
        <span className="ui-caps">{t('Größte Handelspartner Deutschlands', "Germany's largest trading partners")}</span>
        <span className="ui-spacer" />
        <Segmented size="sm" label={t('Richtung', 'Direction')} value={flow} onChange={setFlow} options={[{ value: 'X', label: t('Ausfuhr', 'Exports') }, { value: 'M', label: t('Einfuhr', 'Imports') }]} />
        <Segmented size="sm" label={t('Jahr', 'Year')} value={year} onChange={setYear} options={years.map((y) => ({ value: y, label: y }))} />
      </header>
      {body}
      <footer className="ec-card-foot">
        {src && <SourceStamp source={src.name} onOpen={() => void openExternal(src.homepage)} fetchedAt={data?.fetchedAt ?? null} stale={data?.stale} license={src.license} />}
        <span className="ui-faint">{t('Summe aller Partner laut Vorschau, Werte in US-Dollar', 'Sum over all partners per preview, values in US dollars')}</span>
      </footer>
    </section>
  );
}

function Chokepoints() {
  const t = useT();
  const load = useLoad((signal) => chokepointOverview(signal), []);
  const data = load.data;
  const src = registry.sources.get('imf-portwatch');
  const toItem = (c: Chokepoint): GeoItem => ({
    id: `imf-portwatch:${c.portId}`, layerId: 'trade-chokepoints', lat: c.lat, lon: c.lon, title: c.name, fetchedAt: data?.fetchedAt ?? Date.now(),
    sourceId: 'imf-portwatch', sourceName: 'IMF PortWatch',
  });
  let body: ReactNode;
  if (load.status === 'loading' && !data) body = <LoadingState compact title={t('IMF PortWatch wird abgefragt', 'Querying IMF PortWatch')} />;
  else if (load.status === 'error') body = <ErrorState compact title={load.error instanceof SourceError ? failLabel(load.error.kind) : undefined} detail={load.error instanceof SourceError ? errorText(load.error) : load.error?.message} onRetry={load.reload} />;
  else if (!data?.list.length) body = <EmptyState compact title={t('Keine Engpässe gemeldet', 'No chokepoints reported')} />;
  else {
    body = (
      <table className="ec-table">
        <thead>
          <tr>
            <th>{t('Engpass', 'Chokepoint')}</th><th className="is-num">{t('Ø 7 Tage', 'avg 7 days')}</th><th className="is-num">{t('7 Tage davor', '7 days before')}</th>
            <th className="is-num">{t('Änderung', 'Change')}</th><th>{t('bis', 'to')}</th><th aria-label={t('Karte', 'Map')} />
          </tr>
        </thead>
        <tbody>
          {data.list.map((c: Chokepoint & { stats: ChokepointStats }) => (
            <tr key={c.portId}>
              <td>{c.name}</td>
              <td className="is-num ui-mono">{c.stats.avg7 == null ? '–' : fmtNum(c.stats.avg7, 1)}</td>
              <td className="is-num ui-mono">{c.stats.prev7 == null ? '–' : fmtNum(c.stats.prev7, 1)}</td>
              <td className="is-num ui-mono" title={c.stats.changePct == null ? t(`keine Veränderung berechnet: Tage mit Wert ${c.stats.days[0]} und ${c.stats.days[1]} von 7`, `no change computed: days with value ${c.stats.days[0]} and ${c.stats.days[1]} of 7`) : undefined}>
                {c.stats.changePct == null ? '–' : `${c.stats.changePct >= 0 ? '+' : '−'}${fmtNum(Math.abs(c.stats.changePct), 1)} %`}
              </td>
              <td className="ui-mono">{c.stats.latestDate ?? '–'}</td>
              <td><IconButton size="sm" icon={MapPin} label={t('Auf der Karte zeigen', 'Show on the map')} onClick={() => showOnMap([toItem(c)], c.name)} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return (
    <section className="ec-card">
      <header className="ec-card-head">
        <Icon icon={Ship} size="sm" /><span className="ui-caps">{t('Handelsengpässe: Durchfahrten je Tag', 'Trade chokepoints: transits per day')}</span>
        <span className="ui-spacer" /><ProvenanceMark kind="derived" />
      </header>
      {body}
      <footer className="ec-card-foot">
        {src && <SourceStamp source={src.name} onOpen={() => void openExternal(src.homepage)} fetchedAt={data?.fetchedAt ?? null} stale={data?.stale} license={src.license} />}
        <span className="ui-faint">{t('Mittelwerte aus den Tageswerten; Änderung nur bei vollständigen Wochen', 'Means of daily values; change only for complete weeks')}</span>
      </footer>
    </section>
  );
}

/** Platzhalter, solange eine gedrosselte Quelle noch für eine andere Reihe abruft */
function WaitingTile({ id, after }: { id: string; after: string }) {
  const t = useT();
  const def = seriesDef(id);
  const first = seriesDef(after);
  return (
    <div className="ec-tile is-waiting" aria-busy="true">
      <header className="ec-tile-head"><span className="ec-tile-name">{def ? t.bi(def.name) : id}</span></header>
      <p className="ec-tile-note">{t(`Wartet auf „${first ? t.bi(first.name) : after}“: Die Quelle erlaubt nur wenige Abrufe kurz hintereinander.`, `Waiting for “${first ? t.bi(first.name) : after}”: the source allows only a few requests in a short time.`)}</p>
    </div>
  );
}

export function TradeTab() {
  // Aus- und Einfuhr kommen beide aus der Comtrade-Vorschau (je Jahr ein Abruf): nacheinander statt gleichzeitig laden
  const exports = useEconomyUi((s) => s.seen['trade-de-exports']?.status);
  const exportsDone = !!exports && exports !== 'loading' && exports !== 'idle';
  return (
    <div className="ec-topic is-trade">
      <div className="ec-tiles is-four">
        <SeriesTile id="trade-de-exports" />
        {exportsDone ? <SeriesTile id="trade-de-imports" /> : <WaitingTile id="trade-de-imports" after="trade-de-exports" />}
        <SeriesTile id="transits-suez" />
        <SeriesTile id="transits-panama" />
      </div>
      <div className="ec-cards"><TradePartners /><Chokepoints /></div>
    </div>
  );
}

/* ── Internetstörungen ────────────────────────────────────────────────── */
function OutageList({ items, confirmed }: { items: GeoItem[]; confirmed: boolean }) {
  const t = useT();
  const sorted = useMemo(() => [...items].sort((a, b) => (b.severity ?? 0) - (a.severity ?? 0) || (b.eventTime ?? 0) - (a.eventTime ?? 0)), [items]);
  return (
    <ul className="ec-outages" aria-label={t('Internetstörungen', 'Internet outages')}>
      {sorted.map((i) => {
        const p = (i.props ?? {}) as { start?: number; end?: number | null; ongoing?: boolean; datasources?: string[]; maxScore?: number | null; cause?: string | null };
        const ongoing = i.status === 'ongoing';
        return (
          <li key={i.id} className={ongoing ? 'is-ongoing' : undefined}>
            <div className="ec-outage-head">
              <span className="ec-outage-state ui-caps">{ongoing ? t('andauernd', 'ongoing') : t('beendet', 'ended')}</span>
              <strong>{i.title}</strong>
              <span className="ui-spacer" />
              <ProvenanceMark kind={confirmed ? 'confirmed' : 'unconfirmed'} />
              <IconButton size="sm" icon={MapPin} label={t('Auf der Karte zeigen', 'Show on the map')} onClick={() => showOnMap([i], i.title)} />
              {i.url && <IconButton size="sm" icon={ExternalLink} label={t('Beim Anbieter öffnen', 'Open at provider')} onClick={() => void openExternal(i.url!)} />}
            </div>
            <p className="ec-outage-text">{i.summary}</p>
            <span className="ec-outage-meta ui-mono">
              {i.sourceName} · {t('abgerufen', 'retrieved')} {fmtDateTime(i.fetchedAt)}
              {p.maxScore != null && <> · {t('höchster IODA-Wert (dimensionslos)', 'max IODA score (dimensionless)')} {fmtNum(p.maxScore, 0)}</>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function InternetTab() {
  const t = useT();
  const radar = useSource('cloudflare-radar');
  const [keyOpen, setKeyOpen] = useState(false);
  const setup = keyOpen ? keySetupFor('cloudflare-radar', t('Von Cloudflare bestätigte Internetausfälle mit Ursache', 'Internet outages confirmed by Cloudflare with cause')) : null;
  const radarSetup = (
    <SetupNotice
      title={t('Bestätigte Ausfälle mit Ursache (Cloudflare Radar)', 'Confirmed outages with cause (Cloudflare Radar)')} provider="Cloudflare"
      cost={t('kostenloses API-Token, nur nichtkommerziell (CC BY-NC 4.0)', 'free API token, non-commercial only (CC BY-NC 4.0)')}
      steps={[t('Im Cloudflare-Konto ein API-Token mit Leserecht für Radar anlegen.', 'Create an API token with Radar read permission in a Cloudflare account.'), t('Token hier eintragen; danach die Ebene einschalten.', 'Enter the token here; then switch the layer on.')]}
      onSetup={() => setKeyOpen(true)}
    />
  );
  return (
    <div className="ec-topic is-internet">
      <section className="ec-topic-main">
        <p className="ec-hint">
          <Icon icon={Globe2} size="sm" />
          {t('IODA erkennt Störungen statistisch aus BGP-Routen, aktiver Messung und Darknet-Verkehr. Ein Treffer ist eine Auffälligkeit, keine bestätigte Abschaltung. Der Abfragezeitraum folgt der Zeitleiste der Karte (1 Stunde bis 7 Tage).', 'IODA detects disruptions statistically from BGP routes, active probing and darknet traffic. A hit is an anomaly, not a confirmed shutdown. The query period follows the map timeline (1 hour to 7 days).')}
        </p>
        <LayerBlock layerId="internet-outages">{(items) => <OutageList items={items} confirmed={false} />}</LayerBlock>
      </section>
      <aside className="ec-topic-side">
        {radar?.missingSecrets.length
          ? <div className="ec-layer"><div className="ec-layer-head"><span className="ui-caps">{layerName('internet-outages-radar', t)}</span></div><div className="ec-layer-body">{radarSetup}</div></div>
          : <LayerBlock layerId="internet-outages-radar">{(items) => <OutageList items={items} confirmed />}</LayerBlock>}
      </aside>
      {setup && <KeyDialog setup={setup} onClose={() => setKeyOpen(false)} />}
    </div>
  );
}

/* ── Wirtschaftsnachrichten ───────────────────────────────────────────── */
const idOf = (c: { id: string }) => c.id;

export function NewsTab() {
  const t = useT();
  const now = useNow(30_000);
  const { clusters, loading, error, reload } = useEconomyNews(120);
  let body: ReactNode;
  if (clusters.length) {
    body = (
      <VirtualList
        className="nw-list ec-news" items={clusters} getId={idOf} estimate={46} label={t('Wirtschaftsnachrichten', 'Economy news')}
        onOpen={(c) => openReport(c.id)} onContextMenu={(c, e) => openMenu(e, reportMenu(c))}
        renderItem={(c) => <ReportRow cluster={c} now={now} highlight hideCategory />}
      />
    );
  } else if (loading) body = <LoadingState title={t('Meldungen werden gelesen', 'Reading reports')} />;
  else if (error) body = <ErrorState title={t('Meldungen nicht lesbar', 'Reports not readable')} detail={error.message} onRetry={reload} />;
  else body = <EmptyState title={t('Keine Wirtschaftsmeldungen gespeichert', 'No economy reports stored')} detail={t('Wirtschaftsmeldungen kommen aus den Feeds des Newsrooms (Kategorie Wirtschaft). Es wird hier nichts zusätzlich abgerufen.', 'Economy reports come from the newsroom feeds (category economy). Nothing extra is requested here.')} />;
  return (
    <div className="ec-newswrap">
      <p className="ec-hint">{t('Aus den gespeicherten Feeds (Kategorie Wirtschaft). Mehrere Redaktionen sind keine Bestätigung; Agenturübernahmen zählen einmal.', 'From the stored feeds (category economy). Several newsrooms are no confirmation; agency copies count once.')}</p>
      <div className="ec-newsbody">{body}</div>
    </div>
  );
}


