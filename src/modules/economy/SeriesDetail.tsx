/**
 * Eine Wirtschaftsreihe im Detail: aktueller Ist-Wert mit Vergleichsperiode, Zeiträume, Diagramm und vollständige Herkunft
 * (Quelle, Lizenz, Nennverzögerung, tatsächlicher Stand, Abrufzeit, Ersatzquelle, Prüfstand).
 *
 * Zustände getrennt: nicht verfügbar (Grund, kein Abruf) · Schlüssel fehlt (Einrichtung) · Abruf fehlgeschlagen (Fehlerart,
 * alte Werte bleiben stehen) · keine Werte im Zeitraum · Werte.
 */
import { useEffect, useState } from 'react';
import { CircleAlert, Clock, Database, ExternalLink, KeyRound, RefreshCw, Star } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { fmtDateTime, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { failLabel } from '@/core/source';
import { openView } from '@/core/store';
import {
  Badge, BlockedState, Button, cx, EmptyState, ErrorState, Icon, IconButton, KeyValue, LoadingState, ProvenanceMark, Segmented, SetupNotice, Tooltip,
} from '@/ui';
import { KeyDialog } from './KeyDialog';
import { keySetupFor } from './keys';
import {
  availabilityNow, changeText, GROUPS, periodLabel, RANGE_LABEL, rangesFor, seriesDef, toggleFavorite, useFavorites, useSeries, type Range, type SeriesDef,
  type SeriesResult, type SeriesView,
} from './logic';
import { ageWords, defaultRange, errorText, FREQUENCY_LABEL, valueWithUnit, VERIFICATION_LABEL } from './present';
import { SeriesChart } from './SeriesChart';
import { remember, setRange, useEconomyUi } from './state';

const sourceName = (id: string) => registry.sources.get(id)?.name ?? id;

/** Gewählter oder vorgegebener Zeitraum einer Reihe */
export function useRangeOf(id: string): Range | null {
  const chosen = useEconomyUi((s) => s.ranges[id]);
  const ranges = rangesFor(id);
  return chosen && ranges.includes(chosen) ? chosen : defaultRange(id);
}

/** Lädt eine Reihe im gewählten Zeitraum und merkt sich den Stand für die Liste */
export function useSeriesView(id: string): { def: SeriesDef | null; range: Range | null; view: SeriesView } {
  const def = seriesDef(id);
  const range = useRangeOf(id);
  const view = useSeries(def && def.availability !== 'unavailable' && range ? id : null, range ?? '1Y');
  useEffect(() => { remember(id, view.status, view.result); }, [id, view.status, view.result]);
  return { def, range, view };
}

/* ── Kopf: Wert und Veränderung ───────────────────────────────────────── */
export function LatestValue({ def, result, size = 'lg' }: { def: SeriesDef; result: SeriesResult | null; size?: 'lg' | 'sm' }) {
  const t = useT();
  const latest = result?.latest ?? null;
  const change = result?.change ?? null;
  const dir = !change || change.abs === 0 ? 'flat' : change.abs > 0 ? 'up' : 'down';
  return (
    <div className={cx('ec-latest', `is-${size}`)}>
      <span className="ec-latest-value ui-mono">{latest && result ? valueWithUnit(latest.v, def, result.unit) : '–'}</span>
      {latest && result && <span className="ec-latest-period">{periodLabel(latest, result.resolution)}</span>}
      {change && (
        <Tooltip content={t.bi(change.label)}>
          <span className={cx('ec-change ui-mono', `is-${dir}`)} tabIndex={0}>
            {changeText(change, def.decimals)}
            {change.gap && <Icon icon={CircleAlert} size="sm" />}
          </span>
        </Tooltip>
      )}
    </div>
  );
}

/* ── Herkunft ─────────────────────────────────────────────────────────── */
export function Provenance({ def, result }: { def: SeriesDef; result: SeriesResult | null }) {
  const t = useT();
  const d = result?.delay;
  const src = result?.source;
  const homepage = src?.homepage ?? registry.sources.get(def.sources[0])?.homepage;
  const sourceLabel = src?.name ?? (def.sources.length ? def.sources.map(sourceName).join(t(' oder ', ' or ')) : t('keine', 'none'));
  return (
    <section className="ec-prov" aria-label={t('Herkunft der Reihe', 'Provenance of the series')}>
      <header className="ec-prov-head">
        <Icon icon={Database} size="sm" /><span className="ui-caps">{t('Herkunft und Stand', 'Source and status')}</span>
        {result?.unofficial ? <Badge tone="warn">{t('inoffizielle Quelle', 'unofficial source')}</Badge> : null}
        {d?.stale && <Badge tone="warn" icon={Clock}>{t('Veraltet', 'Stale')}</Badge>}
      </header>
      <KeyValue items={[
        {
          label: t('Quelle', 'Source'),
          value: homepage
            ? <button type="button" className="ui-link" onClick={() => void openExternal(homepage)}>{sourceLabel}<Icon icon={ExternalLink} size="sm" /></button>
            : sourceLabel,
        },
        { label: t('Quellenangabe', 'Attribution'), value: src?.attribution ?? def.attribution },
        { label: t('Lizenz', 'License'), value: def.license },
        { label: t('Frequenz', 'Frequency'), value: `${t.bi(FREQUENCY_LABEL[def.frequency])}${result && result.resolution !== def.frequency ? t(` · im Zeitraum ${t.bi(FREQUENCY_LABEL[result.resolution])}`, ` · in this period ${t.bi(FREQUENCY_LABEL[result.resolution])}`) : ''}` },
        { label: t('Verzögerung laut Anbieter', 'Delay per provider'), value: t.bi(def.delay) },
        { label: t('Aktualisierung', 'Updates'), value: t.bi(def.updates) },
        {
          label: t('Tatsächlicher Stand', 'Actual status'),
          value: d ? <>{t.bi(d.status)}{d.ageMinutes != null && <span className="ui-faint"> · {t('Abstand', 'gap')} {ageWords(d.ageMinutes)}</span>}</> : <span className="ui-faint">{t('noch nicht abgerufen', 'not requested yet')}</span>,
        },
        { label: t('Beim Anbieter aktualisiert', 'Updated by provider'), mono: true, value: d?.providerUpdatedAt ? fmtDateTime(d.providerUpdatedAt) : d ? <span className="ui-faint">{t('vom Anbieter nicht angegeben', 'not stated by provider')}</span> : null },
        { label: t('Abgerufen', 'Retrieved'), mono: true, value: d?.fetchedAt ? fmtDateTime(d.fetchedAt) : null },
        ...(d?.stale ? [{ label: t('Grund', 'Reason'), value: <span className="ec-warn-text">{d.staleReason ? `${failLabel(d.staleReason.kind)}: ${d.staleReason.message}` : t('Abruf fehlgeschlagen, Werte aus einem früheren Abruf', 'Request failed, values from an earlier request')}</span> }] : []),
        ...(result?.fallbackFrom.length ? [{
          label: t('Ersatzquelle', 'Fallback'),
          value: <span className="ec-warn-text">{t(`${src?.name ?? '?'} ist eingesprungen für `, `${src?.name ?? '?'} stood in for `)}{result.fallbackFrom.map((f) => `${sourceName(f.sourceId)} (${f.kind === 'skipped' ? t('übersprungen', 'skipped') : failLabel(f.kind)})`).join(', ')}</span>,
        }] : []),
        { label: t('Lücken im Zeitraum', 'Gaps in period'), value: result ? (result.missing.length ? <Tooltip content={result.missing.slice(0, 40).join(', ') + (result.missing.length > 40 ? ' …' : '')}><span tabIndex={0}>{t(`${fmtNum(result.missing.length)} Zeitpunkte ohne Wert, nicht interpoliert`, `${fmtNum(result.missing.length)} periods without value, not interpolated`)}</span></Tooltip> : t('keine', 'none')) : null },
        { label: t('Prüfstand', 'Verification'), value: t.bi(VERIFICATION_LABEL[def.verification]) },
        ...(def.note ? [{ label: t('Hinweis', 'Note'), value: t.bi(def.note) }] : []),
        ...(def.historyNote ? [{ label: t('Zeitraum', 'History'), value: t.bi(def.historyNote) }] : []),
      ]} />
    </section>
  );
}

/* ── Zustand ohne Kurve ───────────────────────────────────────────────── */
function SeriesState({ def, view, range, onKey }: { def: SeriesDef; view: SeriesView; range: Range | null; onKey: () => void }) {
  const t = useT();
  if (def.availability === 'unavailable') {
    return <BlockedState title={t('Nicht verfügbar', 'Not available')} detail={def.reason ? t.bi(def.reason) : undefined} />;
  }
  const avail = availabilityNow(def.id);
  if (view.status === 'missing_secret' || (avail.status === 'key' && view.status !== 'ok' && view.status !== 'empty')) {
    return (
      <SetupNotice
        title={t(`${t.bi(def.name)} mit eigenem Schlüssel`, `${t.bi(def.name)} with your own key`)} provider={def.sources.map(sourceName).join(', ')}
        cost={t('kostenloser Schlüssel des Anbieters', 'free key from the provider')}
        steps={[def.reason ? t.bi(def.reason) : t('Schlüssel beim Anbieter anlegen.', 'Create a key at the provider.'), t('Schlüssel hier eintragen.', 'Enter the key here.')]}
        onSetup={onKey}
      />
    );
  }
  if (view.status === 'error' && view.error?.kind === 'disabled') {
    return (
      <ErrorState
        title={t('Quelle abgeschaltet', 'Source switched off')} detail={avail.reason ? t.bi(avail.reason) : view.error.message}
        actions={<Button icon={Database} onClick={() => openView('sources')}>{t('Quellenmanager öffnen', 'Open source manager')}</Button>}
      />
    );
  }
  if (view.status === 'error' && !view.result) {
    return <ErrorState title={view.error ? failLabel(view.error.kind) : undefined} detail={view.error ? errorText(view.error) : undefined} onRetry={view.refresh} />;
  }
  if (view.status === 'loading' || view.status === 'idle') return <LoadingState title={t('Reihe wird abgerufen', 'Requesting series')} detail={def.sources.map(sourceName).join(', ')} />;
  if (view.status === 'empty') {
    return <EmptyState title={t('Keine Werte im Zeitraum', 'No values in this period')} detail={t(`Der Abruf war erfolgreich, enthält für ${range ? t.bi(RANGE_LABEL[range]) : 'diesen Zeitraum'} aber keine Werte. Einen längeren Zeitraum wählen.`, `The request succeeded but has no values for ${range ? t.bi(RANGE_LABEL[range]) : 'this period'}. Choose a longer period.`)} />;
  }
  return null;
}

/* ── Gesamte Detailansicht ────────────────────────────────────────────── */
export function SeriesDetail({ id, chartHeight }: { id: string; chartHeight?: number }) {
  const t = useT();
  const { def, range, view } = useSeriesView(id);
  const favorites = useFavorites();
  const [keyOpen, setKeyOpen] = useState(false);
  if (!def) return <EmptyState title={t('Unbekannte Reihe', 'Unknown series')} detail={id} />;
  const ranges = rangesFor(id);
  const group = GROUPS.find((g) => g.id === def.group);
  const fav = favorites.includes(id);
  const result = view.result;
  const showChart = !!result && result.points.length > 0 && (view.status === 'ok' || view.status === 'error' || view.status === 'loading');
  const setup = keyOpen ? keySetupFor(def.sources[0], t.bi(def.name)) : null;

  return (
    <article className="ec-detail" aria-label={t.bi(def.name)}>
      <header className="ec-detail-head">
        <div className="ec-detail-title">
          <span className="ui-caps ui-dim">{group ? t.bi(group.name) : def.group} · {t.bi(FREQUENCY_LABEL[def.frequency])}</span>
          <h3>{t.bi(def.name)}</h3>
        </div>
        <span className="ui-spacer" />
        <IconButton icon={Star} label={fav ? t('Von der Merkliste nehmen', 'Remove from watch list') : t('Auf die Merkliste', 'Add to watch list')} active={fav} onClick={() => toggleFavorite(id)} />
        {def.availability !== 'unavailable' && (
          <IconButton icon={RefreshCw} label={t('Neu abrufen (ohne Zwischenspeicher)', 'Request again (bypass cache)')} loading={view.status === 'loading'} onClick={view.refresh} />
        )}
      </header>

      {def.availability !== 'unavailable' && (
        <div className="ec-detail-bar">
          <LatestValue def={def} result={result} />
          <span className="ui-spacer" />
          {ranges.length > 0 && range && (
            <Segmented
              size="sm" label={t('Zeitraum', 'Period')} value={range} onChange={(r) => setRange(id, r)}
              options={ranges.map((r) => ({ value: r, label: t.bi(RANGE_LABEL[r]) }))}
            />
          )}
        </div>
      )}
      {result?.rangeChange && (
        <p className="ec-range-change">
          <span className="ui-mono">{changeText(result.rangeChange, def.decimals)}</span> {t.bi(result.rangeChange.label)}
          {result.points.some((p) => p.projection) && <> · <ProvenanceMark kind="derived" /> {t('gestrichelt: Prognose des Anbieters, kein Ist-Wert', 'dashed: provider projection, not an actual value')}</>}
        </p>
      )}

      {view.status === 'error' && result && (
        <div className="ec-banner" role="alert">
          <Icon icon={CircleAlert} size="sm" />
          <span>{t('Neuer Abruf fehlgeschlagen, es stehen die zuletzt geladenen Werte da.', 'New request failed, the last loaded values are shown.')} {view.error ? errorText(view.error) : ''}</span>
          <Button size="sm" icon={RefreshCw} onClick={view.refresh}>{t('Erneut', 'Retry')}</Button>
        </div>
      )}

      <div className="ec-chart" style={chartHeight ? { height: `calc(${chartHeight} * var(--u))` } : undefined}>
        {showChart ? <SeriesChart def={def} result={result!} /> : <SeriesState def={def} view={view} range={range} onKey={() => setKeyOpen(true)} />}
      </div>

      <Provenance def={def} result={result} />
      {setup && <KeyDialog setup={setup} onClose={() => setKeyOpen(false)} />}
      {keyOpen && !setup && (
        <div className="ec-banner" role="alert"><Icon icon={KeyRound} size="sm" />{t('Für diese Quelle ist kein Schlüsselplatz bekannt.', 'No key slot is known for this source.')}</div>
      )}
    </article>
  );
}
