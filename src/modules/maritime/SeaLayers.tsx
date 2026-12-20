/**
 * Reiter „Ebenen“ des Schiffsradars (SEA2): die fünf Ebenen aus EMODnet Human Activities zum Ein- und Ausschalten, je mit
 * Legende, Datenstand, Zustand und Nachweis. Keine Live-Positionen; das steht auch so da.
 */
import { useState, type ReactNode } from 'react';
import { Anchor, Flame, Info, RefreshCw, Waves, Wind, X } from 'lucide-react';
import { fmtAgo, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { refreshLayer, setLayer, useLayer } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { useSetting } from '@/core/settings';
import { failLabel } from '@/core/source';
import { toastError } from '@/core/store';
import { cx, Icon, IconButton, Switch, useNow, type IconType } from '@/ui';
import {
  DENSITY_LEGEND, densityNote, EMODNET_ATTRIBUTION, PLATFORM_STATUS, PRODUCTION_LABEL, useDensityInfo, usePortTrafficInfo, WINDFARM_STATUS, WRECK_CATEGORY,
  WRECK_LIMIT, WRECK_STATUS,
} from './logic';

type T = ReturnType<typeof useT>;
const UKHO = 'UK Hydrographic Office (OGL v3.0)';

/* ── Legenden ─────────────────────────────────────────────────────────── */
function Swatches({ items, shape = 'dot' }: { items: { label: string; color: string }[]; shape?: 'dot' | 'area' }) {
  return (
    <ul className="sea-swatches">
      {items.map((x) => <li key={x.label}><i className={cx(shape === 'area' && 'is-area')} style={{ background: x.color }} aria-hidden />{x.label}</li>)}
    </ul>
  );
}

function DensityLegend({ t }: { t: T }) {
  const info = useDensityInfo((s) => s.info);
  const stops = DENSITY_LEGEND.stops;
  const num = (v: number) => v.toLocaleString(t.locale, { maximumFractionDigits: 1 });
  return (
    <>
      <div className="sea-ramp" role="img" aria-label={t(`Farbskala von ${num(stops[1].value)} bis über ${num(stops[stops.length - 1].value)} ${t.bi(DENSITY_LEGEND.unit)}`, `Colour scale from ${num(stops[1].value)} to over ${num(stops[stops.length - 1].value)} ${t.bi(DENSITY_LEGEND.unit)}`)}>
        {stops.map((s, i) => (
          <span key={s.value} className={cx('sea-ramp-step', s.opacity === 0 && 'is-clear')} style={s.opacity === 0 ? undefined : { background: s.color }}>
            <b>{i === 0 ? `< ${num(stops[1].value)}` : i === stops.length - 1 ? `≥ ${num(s.value)}` : num(s.value)}</b>
          </span>
        ))}
      </div>
      <p className="sea-legend-note"><b>{t.bi(DENSITY_LEGEND.unit)}</b>; {t(`unter ${num(stops[1].value)} zeichnet der Dienst nichts.`, `below ${num(stops[1].value)} the service draws nothing.`)}</p>
      <p className="sea-legend-note">{info ? t.bi(densityNote(info)) : t('Der Jahrgang steht hier, sobald die Ebene einmal geladen ist.', 'The vintage appears here once the layer has loaded.')} {t.bi(DENSITY_LEGEND.note)}</p>
    </>
  );
}

function PortLegend({ t }: { t: T }) {
  const year = usePortTrafficInfo((s) => s.year);
  const partial = usePortTrafficInfo((s) => s.partialYear);
  return (
    <>
      <Swatches items={[{ label: year ? t(`Schiffsankünfte ${year} je Hafen`, `Vessel arrivals ${year} per port`) : t('Schiffsankünfte je Hafen (Bezugsjahr nach dem ersten Laden)', 'Vessel arrivals per port (reference year after the first load)'), color: 'var(--series-3)' }]} />
      {partial != null && <p className="sea-legend-note is-warn">{t(`${partial} teilweise gemeldet: Zahlen für ${partial} sind unvollständig und stehen nur im Objektfenster.`, `${partial} partly reported: figures for ${partial} are incomplete and only shown in the object window.`)}</p>}
      <p className="sea-legend-note">{t('Jahreszahlen aus der Seeverkehrsstatistik (Eurostat), keine Tageswerte.', 'Annual figures from maritime transport statistics (Eurostat), not daily values.')}</p>
    </>
  );
}

const statusItems = (map: Record<string, { label: { de: string; en: string }; color: string }>, t: T) => Object.values(map).map((x) => ({ label: t.bi(x.label), color: x.color }));

/* ── Eine Ebene ───────────────────────────────────────────────────────── */
function LayerCard({ id, icon, legend, extraCredit }: { id: string; icon: IconType; legend: ReactNode; extraCredit?: string }) {
  const t = useT();
  const def = registry.layers.get(id);
  const state = useLayer(id);
  const active = useSetting('map.activeLayers').includes(id);
  const [info, setInfo] = useState(false);
  const now = useNow(30_000);
  if (!def) return null;
  const name = t.bi(def);
  const raster = def.render === 'raster';
  const note = state.note ? t.bi(state.note) : '';
  const status = ((): { text: string; tone: string } => {
    if (!active) return { text: t('aus', 'off'), tone: '' };
    switch (state.status) {
      case 'loading': return { text: t('lädt …', 'loading …'), tone: 'is-info' };
      case 'error': return { text: state.error ? failLabel(state.error.kind) : t('Abruf fehlgeschlagen', 'Request failed'), tone: 'is-critical' };
      case 'blocked': return { text: t('gesperrt', 'blocked'), tone: 'is-critical' };
      case 'zoom': return { text: t('erst ab Zoomstufe 8', 'from zoom level 8'), tone: 'is-warn' };
      case 'empty': return { text: t('keine Treffer im Ausschnitt', 'no results in view'), tone: '' };
      case 'ok': return { text: raster ? t('auf der Karte', 'on the map') : t(`${fmtNum(state.visible)} im Ausschnitt · ${fmtNum(state.total)} geladen`, `${fmtNum(state.visible)} in view · ${fmtNum(state.total)} loaded`), tone: 'is-ok' };
      default: return { text: t('an', 'on'), tone: '' };
    }
  })();
  const retry = () => refreshLayer(id).catch((e) => toastError(name, e));

  return (
    <section className={cx('sea-layer', active && 'is-on')} data-sea-layer={id} data-status={active ? state.status : 'off'}>
      <header className="sea-layer-head">
        <Icon icon={icon} />
        <Switch checked={active} onChange={(on) => setLayer(id, on)} label={name} />
        <span className={cx('sea-layer-state', status.tone)} data-sea="layer-state">{status.text}</span>
        {active && state.status === 'error' && <IconButton size="sm" icon={RefreshCw} label={t('Erneut versuchen', 'Retry')} onClick={retry} />}
        <IconButton size="sm" icon={Info} active={info} label={info ? t('Beschreibung ausblenden', 'Hide description') : t(`Beschreibung: ${name}`, `Description: ${name}`)} onClick={() => setInfo(!info)} />
      </header>
      {active && (state.status === 'error' || state.status === 'blocked' || state.status === 'zoom' || state.status === 'empty') && (note || state.error) && (
        <p className={cx('sea-legend-note', state.status === 'error' || state.status === 'blocked' ? 'is-critical' : 'is-warn')} role="status">{note || state.error?.message}</p>
      )}
      <div className="sea-layer-legend">{legend}</div>
      {info && <p className="sea-layer-desc">{t.bi(def.description)} <span className="ui-faint">{t('Abdeckung', 'Coverage')}: {t.bi(def.coverage)}.</span></p>}
      <p className="sea-layer-credit">
        {EMODNET_ATTRIBUTION}{extraCredit ? `; ${extraCredit}` : ''}
        {active && state.fetchedAt ? <> · {t('Abruf', 'Fetched')} {fmtAgo(state.fetchedAt, now)}{state.stale && <b className="sea-old"> · {t('veraltet', 'stale')}</b>}</> : null}
      </p>
    </section>
  );
}

/* ── Reiter ───────────────────────────────────────────────────────────── */
export function SeaLayers() {
  const t = useT();
  const products = Object.values(PRODUCTION_LABEL).map((b) => t.bi(b)).join(', ');
  return (
    <div className="sea-layers" data-sea="layers">
      <p className="sea-layers-intro">
        {t('Öffentliche EU-Daten aus EMODnet Human Activities: Verkehrsdichte, Häfen, Windparks, Öl und Gas, Wracks. Keine Live-Positionen; jede Ebene nennt ihren Datenstand.',
          'Public EU data from EMODnet Human Activities: traffic density, ports, wind farms, oil and gas, wrecks. No live positions; each layer states its data vintage.')}
      </p>
      <LayerCard id="maritime-density-annual" icon={Waves} legend={<DensityLegend t={t} />} />
      <LayerCard id="maritime-port-traffic" icon={Anchor} legend={<PortLegend t={t} />} />
      <LayerCard
        id="maritime-windfarms" icon={Wind}
        legend={<><Swatches shape="area" items={statusItems(WINDFARM_STATUS, t)} /><p className="sea-legend-note">{t('Jährlich aktualisiert; das Jahr der letzten Änderung steht je Park im Objektfenster.', 'Updated yearly; each farm shows the year of its last update in the object window.')}</p></>}
      />
      <LayerCard
        id="maritime-oil-gas" icon={Flame}
        legend={<><Swatches items={statusItems(PLATFORM_STATUS, t)} /><p className="sea-legend-note">{t(`Produkt: ${products}. Dieselbe Anlage kann aus zwei Quellen doppelt erscheinen.`, `Product: ${products}. The same installation may appear twice from two sources.`)}</p></>}
      />
      <LayerCard
        id="maritime-wrecks" icon={X} extraCredit={UKHO}
        legend={(
          <>
            <Swatches items={statusItems(WRECK_CATEGORY, t)} />
            <p className="sea-legend-note">{t('Status', 'Status')}: {Object.values(WRECK_STATUS).map((b) => t.bi(b)).join(' · ')}</p>
            <p className="sea-legend-note is-warn">{t(`Ab Zoomstufe 8, höchstens ${fmtNum(WRECK_LIMIT)} je Ausschnitt. Nicht zur Navigation.`, `From zoom level 8, at most ${fmtNum(WRECK_LIMIT)} per view. Not for navigation.`)}</p>
          </>
        )}
      />
    </div>
  );
}
