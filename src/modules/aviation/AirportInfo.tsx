/**
 * Flughafeninformationen im Aircraft Inspector: Stammdaten (OurAirports), METAR und TAF (NOAA Aviation Weather Center)
 * und, nur für US-Flughäfen, die Betriebslage der FAA. Jeder Teil hat seinen eigenen Zustand: „keine Meldung" ist
 * etwas anderes als „Abruf fehlgeschlagen". Wetterberichte erscheinen als Text, wie geliefert.
 */
import { CloudSun, RefreshCw } from 'lucide-react';
import { fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { failLabel, type SourceError } from '@/core/source';
import { Icon, IconButton, LoadingState } from '@/ui';
import { TelemetryCells, utcStamp, type Cell } from './inspector';
import { altitudeText, speedText, useAirport, type Metar, type Taf } from './logic';

const FLIGHT_CAT: Record<string, { de: string; en: string; tone: Cell['tone'] }> = {
  VFR: { de: 'Sichtflug', en: 'visual', tone: 'default' },
  MVFR: { de: 'Sichtflug, eingeschränkt', en: 'marginal visual', tone: 'plain' },
  IFR: { de: 'Instrumentenflug', en: 'instrument', tone: 'warn' },
  LIFR: { de: 'Instrumentenflug, sehr schlecht', en: 'low instrument', tone: 'critical' },
};

function Failure({ what, error }: { what: string; error: SourceError }) {
  const t = useT();
  return <p className="av-apt-fail" role="alert">{what}: {t('Abruf fehlgeschlagen', 'request failed')} ({failLabel(error.kind)}). {error.message}</p>;
}

function metarCells(m: Metar, units: 'metric' | 'nautical' | 'imperial', t: ReturnType<typeof useT>): Cell[] {
  const cat = m.flightCategory ? FLIGHT_CAT[m.flightCategory] : undefined;
  const wind = m.windKt == null ? null : `${m.windVariable ? 'VRB' : m.windDirDeg != null ? `${String(Math.round(m.windDirDeg)).padStart(3, '0')}°` : '–'} / ${speedText(m.windKt, units)}${m.gustKt != null ? ` (${t('Böen', 'gusts')} ${speedText(m.gustKt, units)})` : ''}`;
  const vis = m.visibility ? `${m.visibility.plus ? '> ' : ''}${fmtNum(m.visibility.m >= 5000 ? m.visibility.m / 1000 : m.visibility.m, m.visibility.m >= 5000 ? 1 : 0)} ${m.visibility.m >= 5000 ? 'km' : 'm'}` : null;
  return [
    { key: 'metar-cat', label: t('Flugwetter', 'Flight category'), value: m.flightCategory, sub: cat ? t.bi(cat) : null, tone: cat?.tone },
    { key: 'metar-time', label: t('Beobachtet', 'Observed'), value: m.observedAt ? utcStamp(m.observedAt) : null },
    { key: 'metar-wind', label: t('Wind', 'Wind'), value: wind },
    { key: 'metar-vis', label: t('Sicht', 'Visibility'), value: vis },
    { key: 'metar-temp', label: t('Temp. / Taupunkt', 'Temp. / dew point'), value: m.tempC == null ? null : `${fmtNum(m.tempC)} °C / ${m.dewpointC == null ? '–' : `${fmtNum(m.dewpointC)} °C`}` },
    { key: 'metar-qnh', label: 'QNH', value: m.qnhHpa == null ? null : `${fmtNum(m.qnhHpa)} hPa` },
    {
      key: 'metar-clouds', label: t('Wolken', 'Clouds'), wide: true,
      value: m.clouds.length ? m.clouds.map((c) => `${c.cover}${c.baseFt != null ? ` ${altitudeText(c.baseFt, units)}` : ''}`).join(' · ') : null,
      sub: m.weather ? `${t('Wetter', 'weather')} ${m.weather}` : null,
    },
  ];
}

function TafBlock({ taf }: { taf: Taf }) {
  const t = useT();
  return (
    <>
      <p className="av-apt-cap">TAF {taf.station}{taf.issuedAt ? ` · ${t('ausgegeben', 'issued')} ${utcStamp(taf.issuedAt)}` : ''}{taf.validFrom && taf.validTo ? ` · ${t('gültig', 'valid')} ${utcStamp(taf.validFrom)} – ${utcStamp(taf.validTo)}` : ''}</p>
      <pre className="av-apt-raw ui-selectable" data-av="taf-raw">{taf.raw}</pre>
    </>
  );
}

export function AirportInfo({ code }: { code: string }) {
  const t = useT();
  const units = useSetting('map.units');
  const { info, loading, refresh } = useAirport(code);
  if (!info) return loading ? <LoadingState compact title={t(`Flughafen ${code} wird geladen`, `Loading airport ${code}`)} /> : <p className="av-apt-fail">{t('Keine Flughafendaten.', 'No airport data.')}</p>;
  const a = info.airport;
  return (
    <div className="av-apt" data-av="airport" data-code={info.code}>
      <div className="av-apt-head">
        <div className="av-apt-name">
          <strong>{a?.icao ?? a?.gps ?? info.code}{a?.iata ? ` / ${a.iata}` : ''}</strong>
          <span className="ui-selectable">{a ? [a.name, a.municipality, a.country].filter(Boolean).join(' · ') : info.airportError ? t('Flughafenliste nicht geladen', 'Airport list not loaded') : t('Nicht in der Flughafenliste (OurAirports)', 'Not in the airport list (OurAirports)')}</span>
        </div>
        <IconButton size="sm" icon={RefreshCw} loading={loading} label={t('Flughafen, METAR und TAF neu abrufen', 'Reload airport, METAR and TAF')} onClick={refresh} />
      </div>
      {info.airportError && <Failure what="OurAirports" error={info.airportError} />}
      {a?.elevationFt != null && <p className="av-apt-cap">{t('Platzhöhe', 'Elevation')} {altitudeText(a.elevationFt, units)}{units === 'metric' ? ` (${fmtNum(a.elevationFt)} ft)` : ''}</p>}

      <p className="av-apt-cap"><Icon icon={CloudSun} size="sm" />METAR</p>
      {info.metarError ? <Failure what="METAR" error={info.metarError} />
        : info.metar ? (
          <>
            <pre className="av-apt-raw ui-selectable" data-av="metar-raw">{info.metar.raw}</pre>
            <TelemetryCells cells={metarCells(info.metar, units, t)} label={t('METAR, entschlüsselt', 'METAR, decoded')} />
          </>
        ) : <p className="av-apt-none">{t('Keine aktuelle Meldung dieser Station.', 'No current report from this station.')}</p>}

      {info.tafError ? <Failure what="TAF" error={info.tafError} />
        : info.taf ? <TafBlock taf={info.taf} />
        : <p className="av-apt-none">TAF: {t('Keine Vorhersage für diese Station.', 'No forecast for this station.')}</p>}

      {info.delaysAvailable && (
        info.delaysError ? <Failure what="FAA" error={info.delaysError} />
          : info.delays.length ? (
            <ul className="av-apt-delays">
              {info.delays.map((d, i) => <li key={`${d.kind}${i}`}><b>{d.typeName}</b>{d.direction ? ` (${d.direction})` : ''}{d.avgMin != null ? ` · Ø ${d.avgMin} min` : d.maxMin != null ? ` · ${d.minMin ?? '?'}–${d.maxMin} min` : ''}{d.reason ? ` · ${d.reason}` : ''}</li>)}
            </ul>
          ) : <p className="av-apt-none">{t('FAA meldet für diesen Platz derzeit keine Verspätung.', 'The FAA currently reports no delay for this airport.')}</p>
      )}
      {info.notes.map((n) => <p key={n.de} className="av-apt-none">{t.bi(n)}</p>)}
      <p className="av-apt-src">{t('Quellen: OurAirports (Public Domain), NOAA Aviation Weather Center (Public Domain)', 'Sources: OurAirports (public domain), NOAA Aviation Weather Center (public domain)')}{info.delaysAvailable ? ', FAA NAS Status' : ''}</p>
    </div>
  );
}
