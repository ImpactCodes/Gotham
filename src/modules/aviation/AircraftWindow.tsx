/**
 * Fenster `aircraft` (Aircraft Inspector, Anforderung 14): schwarz, kompakt, zweispaltiges Raster mit grünen
 * Monospace-Werten. Live-Telemetrie folgt jedem Abruf; Stammdaten, Route und Verlauf werden beim Öffnen geladen.
 * Fehlende Werte erscheinen als „–". Routen (adsbdb) sind Plandaten und so gekennzeichnet; fortgeschriebene Positionen
 * tragen die Marke „geschätzt". Unter „Rohdaten" steht der unveränderte Datensatz des Anbieters zum Abgleich.
 */
import './aviation.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Braces, Copy, Crosshair, ExternalLink, FolderPlus, Image, LocateFixed, MoreHorizontal, RefreshCw, Route, Shield, TowerControl, TrendingUp } from 'lucide-react';
import { openExternal } from '@/core/actions';
import { bus } from '@/core/bus';
import { fmtCoord, fmtNum } from '@/core/format';
import { useT } from '@/core/i18n';
import { useSetting } from '@/core/settings';
import { openMenu, toast, useSelection } from '@/core/store';
import type { GeoItem } from '@/core/types';
import { Badge, Button, Chart, cx, EmptyState, IconButton, LoadingState, Section, Segmented, TextInput, tokenColor, useNow, useThemeVersion, type ChartOption } from '@/ui';
import { AirportInfo } from './AirportInfo';
import { Block, durationText, hideTrack, Notes, RawBlock, showTrack, TelemetryCells, trackLine, useMapTrack, utcClock, type Cell } from './inspector';
import {
  altitudeText, CATEGORY_LABEL, CLASS_LABEL, ESTIMATE_AFTER_SEC, estimatePosition, flightLevelText, GROUP_LABEL, headingText, MILITARY_LABEL, PROVIDER_NAME, SPECIAL_SQUAWKS, speedText,
  useAircraftDetail, verticalRateText, type Aircraft, type AircraftDetail, type AirportRef,
} from './logic';
import { aiAvailable, aircraftGeoItem, aircraftToCase, askAboutAircraft, displayName, hexOf, setFollow, useAirUi, zoomToAircraft } from './state';

const FT_M = 0.3048;
const KT_KMH = 1.852;
/** Eine Lücke im gespeicherten Verlauf ab dieser Dauer trennt Flüge: Die Linie wird dort unterbrochen */
const GAP_MS = 15 * 60_000;

interface Sample { at: number; lat: number; lon: number; altFt: number | null; gsKt: number | null }

const raw = (v: number | null | undefined, digits: number, unit: string) => (v == null ? null : `${fmtNum(v, Number.isInteger(v) ? 0 : digits)} ${unit}`);
const refCode = (r: AirportRef | null | undefined) => (r ? [r.icao, r.iata].filter(Boolean).join(' / ') || null : null);
const refName = (r: AirportRef | null | undefined) => (r ? [r.name, r.municipality && r.name && !r.name.includes(r.municipality) ? r.municipality : null].filter(Boolean).join(', ') || null : null);

function lookupHint(status: AircraftDetail['masterStatus'] | undefined, loading: boolean, what: string, t: ReturnType<typeof useT>, error?: { message: string } | null): string | null {
  if (loading && !status) return t(`${what}: wird nachgeschlagen`, `${what}: looking up`);
  if (status === 'none') return t(`${what}: kein Eintrag bei adsbdb und hexdb`, `${what}: no entry at adsbdb or hexdb`);
  if (status === 'error') return t(`${what}: Abruf fehlgeschlagen${error ? ` (${error.message})` : ''}`, `${what}: request failed${error ? ` (${error.message})` : ''}`);
  if (status === 'skipped') return t(`${what}: nicht nachgeschlagen (keine ICAO-Adresse oder kein Betreiber-Rufzeichen)`, `${what}: not looked up (no ICAO address or no operator call sign)`);
  return null;
}

/** Höhen- oder Geschwindigkeitsverlauf als schmale Linie über der Zeit */
function useProfileOption(points: [number, number | null][], unit: string, color: string): ChartOption {
  return useMemo(() => ({
    grid: { left: 4, right: 8, top: 8, bottom: 2, containLabel: true },
    xAxis: { type: 'time', axisLabel: { hideOverlap: true, formatter: (v: number) => new Date(v).toISOString().slice(11, 16) }, splitNumber: 4 },
    yAxis: { type: 'value', scale: true, splitNumber: 2, axisLabel: { formatter: (v: number) => fmtNum(v) }, name: unit, nameGap: 4, nameTextStyle: { align: 'right' } },
    tooltip: { trigger: 'axis', valueFormatter: (v: unknown) => (typeof v === 'number' ? `${fmtNum(v)} ${unit}` : '–') },
    series: [{ type: 'line', data: points, connectNulls: false, showSymbol: points.length < 3, symbolSize: 4, lineStyle: { width: 1.5, color }, itemStyle: { color }, areaStyle: { color, opacity: 0.12 } }],
  }), [points, unit, color]);
}

function Profile({ samples, units }: { samples: Sample[]; units: 'metric' | 'nautical' | 'imperial' }) {
  const t = useT();
  const theme = useThemeVersion();
  const metric = units === 'metric';
  // Lücken zwischen Flügen und fehlende Werte bleiben Lücken
  const series = useMemo(() => {
    const alt: [number, number | null][] = [];
    const gs: [number, number | null][] = [];
    samples.forEach((s, i) => {
      if (i && s.at - samples[i - 1].at > GAP_MS) { alt.push([s.at - 1, null]); gs.push([s.at - 1, null]); }
      alt.push([s.at, s.altFt == null ? null : Math.round(metric ? s.altFt * FT_M : s.altFt)]);
      gs.push([s.at, s.gsKt == null ? null : Math.round(metric ? s.gsKt * KT_KMH : units === 'imperial' ? s.gsKt * 1.150779 : s.gsKt)]);
    });
    return { alt, gs };
  }, [samples, metric, units]);
  const altColor = useMemo(() => tokenColor('--telemetry'), [theme]);
  const gsColor = useMemo(() => tokenColor('--info'), [theme]);
  const altOption = useProfileOption(series.alt, metric ? 'm' : 'ft', altColor);
  const gsOption = useProfileOption(series.gs, metric ? 'km/h' : units === 'imperial' ? 'mph' : 'kt', gsColor);
  return (
    <div className="av-profile" data-av="profile">
      <p className="av-profile-cap">{t('Höhenprofil', 'Altitude profile')} <span>{metric ? 'm' : 'ft'} · UTC</span></p>
      <Chart option={altOption} height={84} label={t('Höhenprofil über die Zeit', 'Altitude profile over time')} />
      <p className="av-profile-cap">{t('Geschwindigkeit über Grund', 'Ground speed')} <span>{metric ? 'km/h' : units === 'imperial' ? 'mph' : 'kt'} · UTC</span></p>
      <Chart option={gsOption} height={72} label={t('Geschwindigkeit über Grund über die Zeit', 'Ground speed over time')} />
    </div>
  );
}

function Inspector({ hex, snapshot }: { hex: string; snapshot?: GeoItem }) {
  const t = useT();
  const now = useNow(1000);
  const units = useSetting('map.units');
  const { detail, loading, refresh } = useAircraftDetail(hex);
  const live: Aircraft | null = detail?.live ?? null;
  const follow = useAirUi((s) => s.follow === hex);
  const owner = `air:${hex}`;
  const trackOn = useMapTrack((s) => s.owner === owner);
  const [open, setOpen] = useState({ more: false, airport: false, raw: false });
  const [aptSide, setAptSide] = useState<'origin' | 'destination' | 'other'>('origin');
  const [aptText, setAptText] = useState('');
  const rawRef = useRef<HTMLDivElement>(null);
  const en = t.locale !== 'de-DE';

  /* Verlauf: gespeicherte Punkte, dazu die Positionen, die seit dem Öffnen eingetroffen sind */
  const [fresh, setFresh] = useState<Sample[]>([]);
  useEffect(() => {
    if (!live || live.estimated || live.positionAt == null || live.lat == null || live.lon == null) return;
    const s: Sample = { at: live.positionAt, lat: live.lat, lon: live.lon, altFt: live.onGround ? null : live.altBaroFt ?? live.altGeomFt, gsKt: live.gsKt };
    setFresh((list) => (list.length && list[list.length - 1].at >= s.at ? list : [...list.slice(-600), s]));
  }, [live]);
  const samples = useMemo(() => {
    const stored: Sample[] = (detail?.track ?? []).map((p) => ({ at: p.at, lat: p.lat, lon: p.lon, altFt: p.altFt, gsKt: p.gsKt }));
    const last = stored.length ? stored[stored.length - 1].at : 0;
    return [...stored, ...fresh.filter((s) => s.at > last)];
  }, [detail?.track, fresh]);
  /** Der zusammenhängende letzte Abschnitt: der laufende Flug */
  const current = useMemo(() => {
    let from = 0;
    for (let i = 1; i < samples.length; i++) if (samples[i].at - samples[i - 1].at > GAP_MS) from = i;
    return samples.slice(from);
  }, [samples]);

  const position = live ? estimatePosition(live, now) : null;
  const name = live ? displayName(live) : detail?.master?.registration ?? (typeof snapshot?.title === 'string' ? snapshot.title : hex.toUpperCase());

  // Auf der Karte als gewählt kennzeichnen
  useEffect(() => {
    if (!live) return;
    const id = live.id;
    if (!useSelection.getState().items.some((i) => i.id === id)) useSelection.getState().select({ kind: 'aircraft', id, label: displayName(live), item: aircraftGeoItem(live) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.id]);
  useEffect(() => () => {
    const sel = useSelection.getState();
    if (sel.items.some((i) => (i.item?.props as { hex?: string } | undefined)?.hex === hex)) sel.select(null);
    if (useAirUi.getState().follow === hex) setFollow(null);
    hideTrack(owner);
  }, [hex, owner]);

  // Folgen: Karte alle zwei Sekunden auf die (fortgeschriebene) Position setzen
  useEffect(() => {
    if (!follow || !live) return;
    const id = setInterval(() => {
      const p = estimatePosition(live, Date.now());
      if (p) bus.emit('map:flyTo', { lon: p.lon, lat: p.lat });
    }, 2000);
    return () => clearInterval(id);
  }, [follow, live]);

  // Verlaufslinie auf der Karte mit jedem neuen Punkt nachführen
  useEffect(() => {
    if (!trackOn) return;
    const line = trackLine(current);
    if (!line) return;
    const first = current[0];
    showTrack(owner, {
      id: `track:${hex}`, layerId: 'aviation-track', lat: first.lat, lon: first.lon, geometry: line,
      title: t(`Verlauf ${name}`, `Track ${name}`),
      summary: t(`${current.length} Punkte seit ${utcClock(first.at)}`, `${current.length} points since ${utcClock(first.at)}`),
      eventTime: first.at, fetchedAt: Date.now(), sourceId: live?.sourceId ?? 'adsblol', sourceName: t('Gespeicherter Flugverlauf (eigene Aufzeichnung)', 'Stored flight track (own recording)'),
      props: { hex, points: current.length },
    }, t(`Verlauf ${name}`, `Track ${name}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackOn, current, hex, owner, name]);

  const toggleTrack = () => {
    if (trackOn) return hideTrack(owner);
    if (current.length < 2) return void toast('info', t('Noch kein Verlauf: Gespeichert wird erst, seit das Flugzeug im Radar ist.', 'No track yet: positions are stored only since the aircraft entered the radar.'));
    useMapTrack.setState({ owner });
  };

  if (!detail && loading) return <LoadingState compact title={t('Flugzeugdaten werden geladen', 'Loading aircraft data')} />;

  const m = detail?.master ?? null;
  const r = detail?.route ?? null;
  const metric = units === 'metric';
  const vr = live ? live.baroRateFpm ?? live.geomRateFpm : null;
  const special = live?.squawk && live.squawk in SPECIAL_SQUAWKS ? SPECIAL_SQUAWKS[live.squawk] : null;
  const ageSec = live?.positionAt != null ? Math.max(0, (now - live.positionAt) / 1000) : null;
  const airlineName = detail?.airline?.name ?? r?.airline?.name ?? null;
  const airlineCodes = [live?.airline ?? r?.airline?.icao ?? m?.operatorCode, detail?.airline?.iata ?? r?.airline?.iata].filter(Boolean).join(' / ');
  const routeTone: Cell['tone'] = detail?.routePlausible === false ? 'warn' : 'derived';
  const routeTag = detail?.routePlausible === false ? t('unplausibel', 'implausible') : t('Plandaten', 'planning data');
  const routeHint = r
    ? `${t(`Route laut ${r.sourceId} zum Rufzeichen ${r.callsign}: Plandaten, können veraltet sein.`, `Route from ${r.sourceId} for call sign ${r.callsign}: planning data, may be outdated.`)}${detail?.routePlausible === false ? ` ${t('Die aktuelle Position liegt weit abseits dieser Strecke.', 'The current position is far off this route.')}` : ''}`
    : lookupHint(detail?.routeStatus, loading, t('Route', 'Route'), t, detail?.routeError);
  const masterHint = m ? t(`Stammdaten laut ${m.sourceId}`, `Aircraft data from ${m.sourceId}`) : lookupHint(detail?.masterStatus, loading, t('Stammdaten', 'Aircraft data'), t, detail?.masterError);
  const scheduleHint = detail ? t.bi(detail.schedule.note) : null;
  // adsbdb bildet die Flugnummer aus dem IATA-Code der Gesellschaft; fehlt der, bleiben nur die Ziffern des Rufzeichens übrig
  const flightNo = r?.callsignIata && r.airline?.iata && r.callsignIata.toUpperCase().startsWith(r.airline.iata.toUpperCase()) ? r.callsignIata : null;
  const flightNoHint = r && !flightNo
    ? t(`Keine Flugnummer: Für ${r.airline?.name ?? r.callsign} nennt ${r.sourceId} keinen IATA-Code. Maßgeblich ist das Rufzeichen.`, `No flight number: ${r.sourceId} gives no IATA code for ${r.airline?.name ?? r.callsign}. The call sign is authoritative.`)
    : routeHint;

  const fromMaster = (field: 'typeCode' | 'registration') => (live?.[field] == null && m?.[field] != null ? t(`Nicht in der Live-Meldung enthalten; aus den Stammdaten (${m.sourceId}).`, `Not part of the live report; taken from the aircraft database (${m.sourceId}).`) : null);

  const cells: Cell[] = [
    { key: 'flightNumber', label: t('Flugnummer', 'Flight number'), value: flightNo, tone: flightNo ? routeTone : undefined, tag: flightNo ? routeTag : null, hint: flightNoHint },
    { key: 'callsign', label: t('Rufzeichen', 'Call sign'), value: live?.callsign ?? null },
    { key: 'airline', label: t('Fluggesellschaft', 'Airline'), wide: true, tone: 'plain', value: airlineName ?? (airlineCodes || null), sub: airlineName && airlineCodes ? airlineCodes : null, hint: !airlineName && airlineCodes ? t('Nur die ICAO-Kennung aus dem Rufzeichen ist bekannt.', 'Only the ICAO code from the call sign is known.') : null },
    { key: 'typeCode', label: t('Flugzeugtyp', 'Aircraft type'), value: live?.typeCode ?? m?.typeCode ?? null, sub: live ? t.bi(CLASS_LABEL[live.kind]) : null, hint: fromMaster('typeCode') },
    { key: 'registration', label: t('Registrierung', 'Registration'), value: live?.registration ?? m?.registration ?? null, hint: fromMaster('registration') },
    { key: 'model', label: t('Modell', 'Model'), wide: true, tone: 'plain', value: m ? [m.manufacturer, m.model].filter(Boolean).join(' ') || null : null, sub: m?.owner ? `${t('Halter', 'owner')} ${m.owner}` : null, hint: masterHint },
    {
      key: 'altBaro', label: t('Flughöhe (Druck)', 'Altitude (baro)'), value: !live ? null : live.onGround ? t('am Boden', 'on ground') : altitudeText(live.altBaroFt, units),
      sub: metric && live && !live.onGround ? raw(live.altBaroFt, 0, 'ft') : null, hint: t('Druckhöhe bezogen auf 1013,25 hPa (alt_baro)', 'Pressure altitude referenced to 1013.25 hPa (alt_baro)'),
    },
    { key: 'flightLevel', label: 'Flight Level', value: live ? flightLevelText(live.flightLevel) : null, hint: t('Druckhöhe in Hundert Fuß, gerundet', 'Pressure altitude in hundreds of feet, rounded') },
    { key: 'altGeom', label: t('Höhe (GNSS)', 'Altitude (GNSS)'), value: live ? altitudeText(live.altGeomFt, units) : null, sub: metric && live ? raw(live.altGeomFt, 0, 'ft') : null, hint: t('Geometrische Höhe über dem WGS84-Ellipsoid (alt_geom)', 'Geometric altitude above the WGS84 ellipsoid (alt_geom)') },
    {
      key: 'verticalRate', label: t('Vertikalgeschw.', 'Vertical rate'), value: live ? verticalRateText(vr, units) : null, sub: metric && vr != null ? `${vr > 0 ? '+' : vr < 0 ? '−' : '±'}${fmtNum(Math.abs(vr))} ft/min` : null,
      hint: live && live.baroRateFpm == null && live.geomRateFpm != null ? t('Geometrische Rate (geom_rate), keine barometrische gemeldet', 'Geometric rate (geom_rate), no barometric rate reported') : t('Barometrische Steig- oder Sinkrate (baro_rate)', 'Barometric climb or descent rate (baro_rate)'),
    },
    { key: 'groundSpeed', label: t('Geschwindigkeit (GS)', 'Ground speed'), value: live ? speedText(live.gsKt, units) : null, sub: units !== 'nautical' && live ? raw(live.gsKt, 1, 'kt') : null, hint: t('Geschwindigkeit über Grund (gs)', 'Speed over ground (gs)') },
    { key: 'track', label: t('Kurs über Grund', 'Track'), value: live ? headingText(live.trackDeg) : null, sub: live?.trackDeg != null && !Number.isInteger(live.trackDeg) ? `${fmtNum(live.trackDeg, 2)}°` : null, hint: t('Kurs über Grund, rechtweisend (track)', 'Track over ground, true (track)') },
    { key: 'hex', label: t('HEX-Code', 'HEX code'), value: hex.toUpperCase(), hint: hex.startsWith('~') ? t('Keine ICAO-Adresse (TIS-B oder Mode S ohne Kennung)', 'Not an ICAO address (TIS-B or Mode S without address)') : t('ICAO-24-Bit-Adresse', 'ICAO 24-bit address') },
    { key: 'squawk', label: t('Transpondercode', 'Squawk'), value: live?.squawk ?? null, tone: special ? 'critical' : undefined, sub: special ? t.bi(special) : null },
    { key: 'origin', label: t('Startflughafen', 'Origin'), value: refCode(r?.origin), sub: refName(r?.origin), tone: r?.origin ? routeTone : undefined, tag: r?.origin ? routeTag : null, hint: routeHint },
    { key: 'destination', label: t('Zielflughafen', 'Destination'), value: refCode(r?.destination), sub: refName(r?.destination), tone: r?.destination ? routeTone : undefined, tag: r?.destination ? routeTag : null, hint: routeHint },
    { key: 'departure', label: t('Abflugzeit', 'Departure time'), value: null, hint: scheduleHint },
    { key: 'arrival', label: t('Ankunftszeit', 'Arrival time'), value: null, hint: scheduleHint },
    {
      key: 'lastPosition', label: t('Letzte Positionsmeldung', 'Last position report'), wide: true,
      value: live?.positionAt != null ? utcClock(live.positionAt) : null,
      sub: ageSec != null ? `${t('vor', '')} ${durationText(ageSec, en)}${en ? ' ago' : ''}${live?.seenPosSec != null ? ` · seen_pos ${fmtNum(live.seenPosSec, 1)} s` : ''}` : null,
      tone: ageSec != null && ageSec > ESTIMATE_AFTER_SEC ? 'warn' : undefined,
    },
    {
      key: 'position', label: t('Position', 'Position'), wide: true, value: position ? fmtCoord(position.lat, position.lon, 4) : null,
      tone: position?.estimated ? 'estimated' : undefined,
      sub: position?.estimated && live?.lat != null && live.lon != null ? `${t('gemeldet', 'reported')} ${fmtCoord(live.lat, live.lon, 4)}` : null,
      hint: position?.estimated ? t('Aus Kurs und Geschwindigkeit fortgeschrieben oder aus einer früheren Antwort übernommen, keine gemeldete Position.', 'Extrapolated from track and speed or carried over from an earlier response, not a reported position.') : null,
    },
    {
      key: 'source', label: t('Quelle und Lizenz', 'Source and licence'), wide: true, tone: 'plain',
      value: detail?.sources.length ? detail.sources.map((s) => `${s.name} (${s.license})`).join(' · ') : live ? PROVIDER_NAME[live.sourceId] : null,
    },
  ];

  const wind = live?.windKt != null ? `${live.windDirDeg != null ? `${String(Math.round(live.windDirDeg)).padStart(3, '0')}° / ` : ''}${speedText(live.windKt, units)}` : null;
  const more: Cell[] = live ? [
    { key: 'ias', label: 'IAS', value: speedText(live.iasKt, units), sub: units !== 'nautical' ? raw(live.iasKt, 0, 'kt') : null, hint: t('Angezeigte Fluggeschwindigkeit', 'Indicated airspeed') },
    { key: 'tas', label: 'TAS', value: speedText(live.tasKt, units), sub: units !== 'nautical' ? raw(live.tasKt, 0, 'kt') : null, hint: t('Wahre Fluggeschwindigkeit', 'True airspeed') },
    { key: 'mach', label: 'Mach', value: live.mach == null ? null : fmtNum(live.mach, 3) },
    { key: 'heading', label: t('Steuerkurs', 'Heading'), value: headingText(live.headingDeg), hint: t('Rechtweisender Steuerkurs (true_heading)', 'True heading (true_heading)') },
    { key: 'wind', label: t('Wind', 'Wind'), value: wind, hint: t('Vom Flugzeug errechneter Wind (wd, ws)', 'Wind computed by the aircraft (wd, ws)') },
    { key: 'oat', label: t('Außentemperatur', 'Outside air temp.'), value: live.oatC == null ? null : `${fmtNum(live.oatC)} °C` },
    { key: 'qnh', label: t('QNH (eingestellt)', 'QNH (set)'), value: live.navQnhHpa == null ? null : `${fmtNum(live.navQnhHpa, 1)} hPa` },
    { key: 'navAltitude', label: t('Gewählte Höhe', 'Selected altitude'), value: altitudeText(live.navAltitudeFt, units), sub: metric ? raw(live.navAltitudeFt, 0, 'ft') : null },
    { key: 'geomRate', label: t('Rate (GNSS)', 'Rate (GNSS)'), value: verticalRateText(live.geomRateFpm, units) },
    { key: 'group', label: t('Verkehrsart', 'Traffic type'), value: t.bi(GROUP_LABEL[live.group]), tone: 'derived', hint: t('Aus Muster, Emitterkategorie und Betreiberkennung abgeleitet, nicht vom Flugzeug gemeldet.', 'Derived from type, emitter category and operator code, not reported by the aircraft.') },
    { key: 'category', label: t('Emitterkategorie', 'Emitter category'), value: live.category, sub: live.category && CATEGORY_LABEL[live.category] ? t.bi(CATEGORY_LABEL[live.category]) : null },
    { key: 'positionSource', label: t('Positionsquelle', 'Position source'), value: live.positionSource, tone: 'plain' },
    { key: 'emergency', label: t('Notfallstatus', 'Emergency status'), value: live.emergency, tone: live.emergency && live.emergency !== 'none' ? 'critical' : 'plain' },
    { key: 'rssi', label: 'RSSI', value: live.rssi == null ? null : `${fmtNum(live.rssi, 1)} dBFS` },
    { key: 'messages', label: t('Nachrichten', 'Messages'), value: live.messages == null ? null : fmtNum(live.messages) },
  ] : [];

  const aptCodes = { origin: r?.origin?.icao ?? r?.origin?.iata ?? null, destination: r?.destination?.icao ?? r?.destination?.iata ?? null };
  const aptCode = aptSide === 'other' ? (/^[A-Za-z0-9]{3,4}$/.test(aptText.trim()) ? aptText.trim().toUpperCase() : null) : aptCodes[aptSide];
  const showRaw = () => { setOpen((o) => ({ ...o, raw: true })); requestAnimationFrame(() => rawRef.current?.scrollIntoView({ block: 'nearest' })); };
  const stateMark = !live ? { cls: '', text: t('NICHT IM EMPFANG', 'NOT RECEIVED') }
    : live.estimated || (ageSec != null && ageSec > ESTIMATE_AFTER_SEC) ? { cls: 'is-old', text: `${t('VOR', '')} ${durationText(ageSec, en)}${en ? ' AGO' : ''}`.trim() }
    : { cls: 'is-live', text: `LIVE · ${durationText(ageSec, en)}` };
  const stateHint = !live ? t('Das Flugzeug ist derzeit nicht im eigenen Radar.', 'The aircraft is currently not in the own radar.')
    : stateMark.cls === 'is-old' ? t('Alter der letzten Positionsmeldung. Die Position auf der Karte ist seither aus Kurs und Geschwindigkeit fortgeschrieben.', 'Age of the last position report. Since then the position on the map is extrapolated from track and speed.')
    : t('Alter der letzten Positionsmeldung', 'Age of the last position report');

  return (
    <div className="tin av-insp" data-av="inspector" data-hex={hex}>
      <div className="tin-ident">
        <div className="tin-ident-main">
          <strong className="ui-selectable">{name}</strong>
          <span>{[live?.typeCode ?? m?.typeCode, live?.registration ?? m?.registration].filter(Boolean).join(' · ') || hex.toUpperCase()}</span>
          <span className="ui-spacer" />
          <span className={cx('tin-live', stateMark.cls)} data-av="live-state" title={stateHint}><i className="ui-dot" />{stateMark.text}</span>
        </div>
        <div className="tin-ident-sub">
          {[airlineName, live ? t.bi(CLASS_LABEL[live.kind]) : null].filter(Boolean).join(' · ') || t('Keine Live-Daten: gezeigt werden gespeicherte Angaben.', 'No live data: stored information is shown.')}
        </div>
        {(live?.estimated || position?.estimated || special || live?.pia || live?.ladd || live?.onGround || live?.military || live?.uav) && (
          <div className="tin-ident-marks">
            {special && <Badge tone="critical" solid>{live?.squawk} {t.bi(special)}</Badge>}
            {live?.military && (
              <Badge tone="critical" icon={Shield} title={t('Kennzeichnung aus der Datenbank des Anbieters (adsb.lol, dbFlags), nicht aus Rufzeichen oder Adressbereich geraten. Nur öffentlich gesendete ADS-B-Daten.', 'Flag from the provider database (adsb.lol, dbFlags), not guessed from call sign or address range. Only publicly broadcast ADS-B data.')}>
                {t.bi(MILITARY_LABEL)}
              </Badge>
            )}
            {live?.uav && <Badge tone="warn" title={detail?.classification?.uavLabel ? t.bi(detail.classification.uavLabel) : undefined}>{t('Drohne (UAV)', 'Drone (UAV)')}</Badge>}
            {(live?.estimated || position?.estimated) && <Badge tone="warn" title={t('Die gezeigte Position ist fortgeschrieben, nicht gemeldet.', 'The shown position is extrapolated, not reported.')}>{t('Position geschätzt', 'Position estimated')}</Badge>}
            {live?.onGround && <Badge tone="neutral">{t('am Boden', 'on ground')}</Badge>}
            {live?.pia && <Badge tone="info" title={t('Vorübergehende Ersatzadresse (Privacy ICAO Address)', 'Temporary privacy ICAO address')}>PIA</Badge>}
            {live?.ladd && <Badge tone="info" title={t('Halter wünscht eingeschränkte Anzeige (LADD)', 'Owner requested limited display (LADD)')}>LADD</Badge>}
          </div>
        )}
      </div>

      {r && (r.origin || r.destination) && (
        <div className={cx('av-route', detail?.routePlausible === false && 'is-off')} data-av="route" title={routeHint ?? undefined}>
          <span className="av-route-code">{r.origin?.icao ?? r.origin?.iata ?? '–'}</span>
          <span className="av-route-line"><i /></span>
          <span className="av-route-code">{r.destination?.icao ?? r.destination?.iata ?? '–'}</span>
          <span className="av-route-note">{t(`Route laut ${r.sourceId} · Plandaten, können veraltet sein`, `Route from ${r.sourceId} · planning data, may be outdated`)}{detail?.routePlausible === false ? ` · ${t('passt nicht zur Position', 'does not fit the position')}` : ''}</span>
        </div>
      )}

      <TelemetryCells cells={cells} label={t('Telemetrie', 'Telemetry')} />

      <Block
        title={t('Verlauf', 'Track')} icon={TrendingUp}
        meta={samples.length ? t(`${fmtNum(samples.length)} Punkte · seit ${utcClock(samples[0].at)} · Speicher ${detail?.retentionHours ?? 24} h`, `${fmtNum(samples.length)} points · since ${utcClock(samples[0].at)} · kept ${detail?.retentionHours ?? 24} h`) : t(`Speicher ${detail?.retentionHours ?? 24} h`, `kept ${detail?.retentionHours ?? 24} h`)}
        actions={<Button size="sm" variant="ghost" icon={Route} active={trackOn} onClick={toggleTrack} data-av="track-toggle" tooltip={trackOn ? t('Verlauf von der Karte nehmen', 'Remove track from the map') : t('Verlauf des laufenden Flugs als Linie auf der Karte zeigen', 'Show the track of the current flight as a line on the map')}>{t('Karte', 'Map')}</Button>}
      >
        {detail?.trackError ? <p className="tin-pad tin-text" role="alert">{t('Verlauf nicht gelesen:', 'Track not read:')} {detail.trackError.message}</p>
          : samples.length >= 2 ? <Profile samples={samples} units={units} />
          : <p className="tin-pad tin-text" data-av="no-track">{t('Noch kein Verlauf. Die App speichert Positionen erst, seit das Flugzeug im eigenen Radar ist; Höhenprofil und Geschwindigkeitsdiagramm erscheinen ab zwei Punkten.', 'No track yet. The app stores positions only since the aircraft entered its own radar; altitude profile and speed chart appear from two points.')}{samples.length === 1 ? ` (${t('1 Punkt', '1 point')})` : ''}</p>}
      </Block>

      {detail && <Notes notes={detail.notes} />}

      <Section title={t('Weitere Telemetrie', 'More telemetry')} open={open.more} onToggle={(v) => setOpen((o) => ({ ...o, more: v }))}>
        {open.more && (more.length ? <TelemetryCells cells={more} label={t('Weitere Telemetrie', 'More telemetry')} /> : <p className="tin-pad tin-text">{t('Keine Live-Daten.', 'No live data.')}</p>)}
      </Section>

      <Section title={t('Flughafen, METAR und TAF', 'Airport, METAR and TAF')} icon={TowerControl} open={open.airport} onToggle={(v) => setOpen((o) => ({ ...o, airport: v }))}>
        {open.airport && (
          <div className="av-apt-wrap">
            <div className="av-apt-pick">
              <Segmented
                size="sm" label={t('Flughafen wählen', 'Choose airport')} value={aptSide} onChange={setAptSide}
                options={[
                  { value: 'origin', label: aptCodes.origin ? `${t('Start', 'Origin')} ${aptCodes.origin}` : t('Start', 'Origin'), disabled: !aptCodes.origin },
                  { value: 'destination', label: aptCodes.destination ? `${t('Ziel', 'Dest.')} ${aptCodes.destination}` : t('Ziel', 'Dest.'), disabled: !aptCodes.destination },
                  { value: 'other', label: t('Anderer', 'Other') },
                ]}
              />
              {aptSide === 'other' && <TextInput value={aptText} onChange={setAptText} mono maxLength={4} placeholder="ICAO / IATA" aria-label={t('ICAO- oder IATA-Kennung des Flughafens', 'ICAO or IATA code of the airport')} className="av-apt-input" />}
            </div>
            {aptCode ? <AirportInfo key={aptCode} code={aptCode} />
              : <p className="tin-pad tin-text">{aptSide === 'other' ? t('Kennung mit drei oder vier Zeichen eingeben, z. B. EDDH oder HAM.', 'Enter a code of three or four characters, e.g. EDDH or HAM.') : t('Zu diesem Rufzeichen ist keine Route bekannt. Unter „Anderer“ lässt sich ein Flughafen direkt abfragen.', 'No route is known for this call sign. Use “Other” to query an airport directly.')}</p>}
          </div>
        )}
      </Section>

      <div ref={rawRef}>
        <Section title={t('Rohdaten des Anbieters', 'Raw provider data')} icon={Braces} open={open.raw} onToggle={(v) => setOpen((o) => ({ ...o, raw: v }))}>
          {open.raw && (live
            ? <RawBlock data={live.raw} caption={t(`Unveränderter Datensatz von ${PROVIDER_NAME[live.sourceId]}, Antwort von ${utcClock(live.reportedAt)}`, `Unmodified record from ${PROVIDER_NAME[live.sourceId]}, response of ${utcClock(live.reportedAt)}`)} />
            : <p className="tin-pad tin-text">{t('Nicht im Empfang: kein aktueller Datensatz.', 'Not received: no current record.')}</p>)}
        </Section>
      </div>

      <footer className="tin-foot">
        <Button size="sm" icon={LocateFixed} active={follow} disabled={!live} onClick={() => setFollow(follow ? null : hex)} data-av="follow" tooltip={follow ? t('Karte folgt diesem Flugzeug. Klick beendet das.', 'The map follows this aircraft. Click to stop.') : t('Karte auf dieses Flugzeug zentrieren und mitführen', 'Centre the map on this aircraft and keep following')}>{t('Folgen', 'Follow')}</Button>
        <Button size="sm" icon={FolderPlus} disabled={!live} onClick={() => live && aircraftToCase(live)} tooltip={t('Im aktiven Fall ablegen', 'Add to the active case')}>{t('Akte', 'Case')}</Button>
        {aiAvailable() && <Button size="sm" variant="ai" icon={Bot} disabled={!live} onClick={() => live && askAboutAircraft(live, { route: r, master: m })} tooltip={t('Frage an GOTHAM AI vorbereiten', 'Prepare a question for GOTHAM AI')}>AI</Button>}
        <Button size="sm" icon={Braces} onClick={showRaw} data-av="raw-button" tooltip={t('Unveränderten Datensatz des Anbieters zeigen', 'Show the unmodified provider record')}>{t('Rohdaten', 'Raw data')}</Button>
        <span className="ui-spacer" />
        <IconButton
          size="sm" icon={MoreHorizontal} label={t('Weitere Aktionen', 'More actions')} aria-haspopup="menu"
          onClick={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            openMenu({ clientX: b.left, clientY: b.bottom + 2 }, [
              { label: t('Auf der Karte zeigen', 'Show on the map'), icon: Crosshair, disabled: !live, run: () => live && zoomToAircraft(live) },
              { label: t('Stammdaten, Route und Verlauf neu laden', 'Reload aircraft data, route and track'), icon: RefreshCw, run: refresh },
              { label: t('HEX-Code kopieren', 'Copy HEX code'), icon: Copy, run: () => void navigator.clipboard.writeText(hex.toUpperCase()).then(() => toast('ok', t('HEX-Code kopiert', 'HEX code copied')), () => toast('warn', t('Kopieren nicht möglich.', 'Could not copy.'))) },
              ...(/^[0-9a-f]{6}$/.test(hex) ? [{ label: t('Bei adsb.lol öffnen', 'Open at adsb.lol'), icon: ExternalLink, run: () => void openExternal(`https://adsb.lol/?icao=${hex}`) }] : []),
              ...(m?.photoUrl ? [{ label: t('Foto beim Anbieter öffnen (extern)', 'Open photo at the provider (external)'), icon: Image, run: () => void openExternal(m.photoUrl!) }] : []),
            ]);
          }}
        />
      </footer>
    </div>
  );
}

export default function AircraftWindow({ props }: { windowId: string; props: unknown }) {
  const t = useT();
  const hex = hexOf(props);
  if (!hex) return <EmptyState compact title={t('Kein Flugzeug angegeben', 'No aircraft given')} detail={t('Dieses Fenster wurde ohne HEX-Code geöffnet.', 'This window was opened without a HEX code.')} />;
  return <Inspector key={hex} hex={hex} snapshot={(props as { item?: GeoItem } | null)?.item} />;
}
