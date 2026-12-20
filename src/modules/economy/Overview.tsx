/**
 * Übersicht als Kacheln: Merkliste oder, ohne Merkliste, eine feste Auswahl aus Anforderung 27 (auch DAX, der mit Grund
 * als nicht verfügbar erscheint). Jede Kachel nennt Quelle und tatsächlichen Stand; Klick öffnet die Reihe.
 */
import { Ban, CircleAlert, KeyRound, Star } from 'lucide-react';
import { useT } from '@/core/i18n';
import { registry } from '@/core/registry-store';
import { Badge, cx, Icon, Skeleton, Tooltip } from '@/ui';
import { RANGE_LABEL, useFavorites } from './logic';
import { LatestValue, useSeriesView } from './SeriesDetail';
import { Sparkline } from './SeriesChart';
import { ageWords, errorText } from './present';
import { openSeries } from './state';

/** Auswahl ohne Merkliste: Indizes (mit dem nicht verfügbaren DAX), Devisen, Rohstoffe, Strom, Inflation, Handel */
export const DEFAULT_TILES = ['dax', 'sp500', 'fx-eur-usd', 'gold', 'brent', 'gas-europe', 'power-de', 'hicp-de', 'hicp-ea', 'transits-suez'];

export function SeriesTile({ id }: { id: string }) {
  const t = useT();
  const { def, range, view } = useSeriesView(id);
  if (!def) return null;
  const r = view.result;
  const open = () => openSeries(id);
  let body;
  if (def.availability === 'unavailable') {
    body = <p className="ec-tile-note is-blocked"><Icon icon={Ban} size="sm" />{def.reason ? t.bi(def.reason) : t('Nicht verfügbar', 'Not available')}</p>;
  } else if (view.status === 'missing_secret') {
    body = <p className="ec-tile-note is-key"><Icon icon={KeyRound} size="sm" />{t('Schlüssel fehlt: in der Reihe einrichten.', 'Key missing: set it up in the series view.')}</p>;
  } else if (view.status === 'error' && !r) {
    body = <p className="ec-tile-note is-error"><Icon icon={CircleAlert} size="sm" />{errorText(view.error)}</p>;
  } else if (view.status === 'empty') {
    body = <p className="ec-tile-note">{t('Keine Werte im Zeitraum', 'No values in this period')}</p>;
  } else if (!r) {
    body = <Skeleton rows={3} />;
  } else {
    body = <div className="ec-tile-spark"><Sparkline def={def} result={r} /></div>;
  }
  const src = r?.source?.name ?? def.sources.map((s) => registry.sources.get(s)?.name ?? s).join(', ');
  return (
    <div
      role="button" tabIndex={0} className={cx('ec-tile', def.availability === 'unavailable' && 'is-unavailable')} onClick={open}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}
      aria-label={t(`${t.bi(def.name)} öffnen`, `Open ${t.bi(def.name)}`)}
    >
      <header className="ec-tile-head">
        <span className="ec-tile-name">{t.bi(def.name)}</span>
        {range && def.availability !== 'unavailable' && <span className="ec-tile-range ui-mono">{t.bi(RANGE_LABEL[range])}</span>}
      </header>
      {def.availability !== 'unavailable' && <LatestValue def={def} result={r} size="sm" />}
      {body}
      <footer className="ec-tile-foot">
        <span className="ui-truncate">{src || t('keine freie Quelle', 'no free source')}</span>
        {r?.delay.stale && <Badge tone="warn">{t('Veraltet', 'Stale')}</Badge>}
        {view.status === 'error' && r && <Badge tone="warn">{t('Abruf fehlgeschlagen', 'Request failed')}</Badge>}
        {r && (
          <Tooltip content={`${t.bi(r.delay.status)} · ${t('Verzögerung laut Anbieter', 'Delay per provider')}: ${t.bi(r.delay.nominal)}`}>
            <span className="ec-tile-age ui-mono">{t('Alter', 'age')} {ageWords(r.delay.ageMinutes)}</span>
          </Tooltip>
        )}
      </footer>
    </div>
  );
}

export function Overview() {
  const t = useT();
  const favorites = useFavorites();
  const ids = favorites.length ? favorites : DEFAULT_TILES;
  return (
    <div className="ec-overview">
      <p className="ec-hint">
        {favorites.length
          ? <><Icon icon={Star} size="sm" />{t(`Merkliste: ${favorites.length} Reihen. Ändern über den Stern in der Reihe.`, `Watch list: ${favorites.length} series. Change with the star in the series view.`)}</>
          : t('Feste Auswahl, solange keine Merkliste angelegt ist (Stern in der Reihe). Werte stammen aus den genannten Quellen, nichts ist geschätzt; Lücken bleiben Lücken.', 'Fixed selection until a watch list exists (star in the series view). Values come from the named sources, nothing is estimated; gaps stay gaps.')}
      </p>
      <div className="ec-tiles">{ids.map((id) => <SeriesTile key={id} id={id} />)}</div>
    </div>
  );
}
