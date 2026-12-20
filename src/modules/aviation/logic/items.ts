/**
 * Kartenobjekte der Luftfahrt-Ebenen. Vereinbarung mit der Karten-Engine (`src/modules/map/logic/motion.ts`, `overlays.ts`):
 * `props.icon` wählt die Silhouette, `props.heading` dreht sie, `props.extrapolate` mit `props.speedMs` und `props.positionAt`
 * lässt die Karte die Position zwischen Abrufen weiterrechnen, `props.estimated` kennzeichnet geschätzte Positionen.
 */
import { tr } from '@/core/i18n';
import type { GeoItem, Severity } from '@/core/types';
import { CLASS_LABEL, ICON_OF } from './classify';
import { canExtrapolate } from './interpolate';
import type { Aircraft, Airport, AviationProvider, FaaEntry, Metar, MilitaryAirfield } from './types';
import { flightLevelText, ktToMs } from './units';

export const PROVIDER_NAME: Record<AviationProvider, string> = { adsblol: 'adsb.lol', opensky: 'OpenSky Network' };

function severityOf(a: Aircraft): Severity {
  if (a.squawk === '7500' || a.squawk === '7700') return 4;
  if (a.squawk === '7600' || (a.emergency && a.emergency !== 'none')) return 3;
  return 0;
}

/**
 * Ebene, in der ein Flugzeug erscheint: militärisch gekennzeichnete in „Militärluftfahrt" (militärische Drohnen in
 * „Drohnen (UAV)", solange diese Ebene aktiv ist), zivile Drohnen in „Drohnen (UAV)", alle übrigen in „Live-Flugverkehr"
 * oder ihrer Fachebene. Für Auswahl, Akte und KI-Kontext in der Oberfläche.
 */
export function aircraftLayerId(a: Pick<Aircraft, 'military' | 'uav' | 'group'>, activeLayers: readonly string[] = []): string {
  if (a.uav && (!a.military || activeLayers.includes('aviation-drones'))) return 'aviation-drones';
  if (a.military) return 'aviation-military';
  const specialised: Partial<Record<Aircraft['group'], string>> = {
    passenger: 'aviation-passenger', cargo: 'aviation-cargo', helicopter: 'aviation-helicopters', ga: 'aviation-ga',
  };
  const own = specialised[a.group];
  return own && activeLayers.includes(own) ? own : 'aviation-live';
}

/**
 * Quellenübergreifender Schlüssel desselben Flugzeugs: Die Kennung `quelle:hex` unterscheidet sich zwischen adsb.lol und
 * OpenSky; mit OpenSky als Anbieter kämen militärische Flugzeuge sonst in zivilen Ebenen und in „Militärluftfahrt" vor.
 */
export const aircraftDedupeKey = (hex: string) => `icao24:${hex.toLowerCase()}`;

export function aircraftItem(a: Aircraft, layerId: string, interpolate = true): GeoItem {
  const height = a.onGround ? tr('am Boden', 'on ground') : a.flightLevel != null ? flightLevelText(a.flightLevel) : a.altGeomFt != null ? `${Math.round(a.altGeomFt)} ft GNSS` : null;
  return {
    id: a.id, layerId, lat: a.lat!, lon: a.lon!,
    title: a.callsign ?? a.registration ?? a.hex.toUpperCase(),
    summary: [
      a.military ? tr('militärisch', 'military') : null, a.uav ? tr('unbemannt', 'unmanned') : null,
      a.typeCode ?? tr(CLASS_LABEL[a.kind].de, CLASS_LABEL[a.kind].en), height, a.gsKt != null ? `${Math.round(a.gsKt)} kt` : null, a.squawk ? `Squawk ${a.squawk}` : null,
    ].filter(Boolean).join(' · '),
    severity: severityOf(a), status: a.onGround ? 'ground' : 'airborne', category: a.kind,
    eventTime: a.positionAt ?? undefined, fetchedAt: a.fetchedAt,
    sourceId: a.sourceId, sourceName: PROVIDER_NAME[a.sourceId],
    url: a.sourceId === 'adsblol' && /^[0-9a-f]{6}$/.test(a.hex) ? `https://adsb.lol/?icao=${a.hex}` : undefined,
    dedupeKey: aircraftDedupeKey(a.hex),
    props: {
      icon: ICON_OF[a.kind],
      heading: a.trackDeg ?? a.headingDeg ?? undefined,
      speedMs: a.gsKt != null ? ktToMs(a.gsKt) : undefined,
      extrapolate: interpolate && canExtrapolate(a),
      positionAt: a.positionAt ?? undefined,
      estimated: a.estimated,
      hex: a.hex, callsign: a.callsign, registration: a.registration, typeCode: a.typeCode, category: a.category, airline: a.airline,
      kind: a.kind, airframe: a.airframe, group: a.group, onGround: a.onGround, altBaroFt: a.altBaroFt, altGeomFt: a.altGeomFt, flightLevel: a.flightLevel,
      gsKt: a.gsKt, trackDeg: a.trackDeg, baroRateFpm: a.baroRateFpm, geomRateFpm: a.geomRateFpm, squawk: a.squawk, emergency: a.emergency,
      seenPosSec: a.seenPosSec, positionSource: a.positionSource, originCountry: a.originCountry,
      military: a.military, uav: a.uav, dbFlags: a.dbFlags,
    },
  };
}

/** Verkehrsdichte: Zahl der Flugzeuge in der Luft je Rasterzelle; Zellgröße nach Zoom */
export function densityItems(list: Aircraft[], zoom: number, provider: AviationProvider, fetchedAt: number): GeoItem[] {
  const size = zoom < 5 ? 1 : zoom < 7 ? 0.5 : 0.25;
  const cells = new Map<string, { i: number; j: number; n: number }>();
  for (const a of list) {
    if (a.onGround || a.lat == null || a.lon == null) continue;
    const i = Math.floor(a.lat / size), j = Math.floor(a.lon / size);
    const k = `${i}_${j}`;
    const c = cells.get(k);
    if (c) c.n++;
    else cells.set(k, { i, j, n: 1 });
  }
  return [...cells.entries()].map(([k, c]) => ({
    id: `${provider}:cell:${size}:${k}`, layerId: 'aviation-density', lat: (c.i + 0.5) * size, lon: (c.j + 0.5) * size,
    title: tr(`${c.n} Flugzeuge in der Luft`, `${c.n} aircraft airborne`), value: c.n, unit: '', category: 'density',
    fetchedAt, sourceId: provider, sourceName: PROVIDER_NAME[provider], props: { cellDeg: size, count: c.n },
  }));
}

const TYPE_LABEL: Record<Airport['type'], { de: string; en: string }> = {
  large_airport: { de: 'Großer Flughafen', en: 'Large airport' },
  medium_airport: { de: 'Mittlerer Flughafen', en: 'Medium airport' },
  small_airport: { de: 'Flugplatz', en: 'Airfield' },
  heliport: { de: 'Hubschrauberlandeplatz', en: 'Heliport' },
  seaplane_base: { de: 'Wasserflugplatz', en: 'Seaplane base' },
};

export function airportItem(a: Airport, layerId: string, fetchedAt: number): GeoItem {
  const codes = [a.icao ?? a.gps ?? a.ident, a.iata].filter(Boolean).join(' / ');
  return {
    id: `ourairports:${a.ident}`, layerId, lat: a.lat, lon: a.lon, title: a.name,
    summary: [codes, tr(TYPE_LABEL[a.type].de, TYPE_LABEL[a.type].en), a.municipality, a.elevationFt != null ? `${a.elevationFt} ft` : null].filter(Boolean).join(' · '),
    category: a.type, country: a.country ?? undefined, region: a.municipality ?? undefined, fetchedAt,
    url: `https://ourairports.com/airports/${encodeURIComponent(a.ident)}/`, sourceId: 'ourairports', sourceName: 'OurAirports',
    props: {
      ident: a.ident, icao: a.icao, iata: a.iata, gps: a.gps, local: a.local, type: a.type, elevationFt: a.elevationFt,
      scheduledService: a.scheduledService, homeLink: a.homeLink, wikipedia: a.wikipedia,
    },
  };
}

/**
 * Militärflugplatz. Kennung wie in „Flughäfen"/„Flugplätze" (`ourairports:<ident>`): Ist die Ebene aktiv, erscheint der
 * Platz nur hier (die beiden Flughafen-Ebenen nennen sie in `relatedTo`). Quelle und Lizenz je Eintrag in `props.sources`.
 */
export function militaryAirfieldItem(m: MilitaryAirfield, fetchedAt: number): GeoItem {
  const operators = m.operators.map((o) => tr(o.de ?? o.en ?? o.qid, o.en ?? o.de ?? o.qid));
  const wikidataUrl = `https://www.wikidata.org/wiki/${m.wikidata[0]}`;
  const ourairportsUrl = `https://ourairports.com/airports/${encodeURIComponent(m.ident)}/`;
  return {
    id: `ourairports:${m.ident}`, layerId: 'military-airfields', lat: m.lat, lon: m.lon,
    title: tr(m.nameDe ?? m.nameEn ?? m.name, m.nameEn ?? m.name),
    summary: [[m.icao, m.iata].filter(Boolean).join(' / '), operators.join(', ') || null, tr(TYPE_LABEL[m.type].de, TYPE_LABEL[m.type].en), m.municipality]
      .filter(Boolean).join(' · '),
    category: 'military-airfield', country: m.country ?? undefined, region: m.municipality ?? undefined, fetchedAt,
    url: wikidataUrl, sourceId: 'wikidata-airbases', sourceName: 'Wikidata · OurAirports',
    props: {
      icon: 'airbase', ident: m.ident, icao: m.icao, iata: m.iata, type: m.type, elevationFt: m.elevationFt, nameOurAirports: m.name,
      operators: m.operators, wikidata: m.wikidata, offsetKm: m.offsetKm, evidence: m.evidence,
      sources: [
        { id: 'wikidata-airbases', name: 'Wikidata', license: 'CC0 1.0', url: wikidataUrl, role: tr('Einordnung als Militärflugplatz, Namen, Betreiber', 'classification as military airfield, names, operator') },
        { id: 'ourairports', name: 'OurAirports', license: 'Public Domain', url: ourairportsUrl, role: tr('Lage, Kennungen, Betriebsstatus', 'location, codes, operating status') },
      ],
    },
  };
}

/** Flugwetterkategorie: Farbe und Schweregrad */
const FLIGHT_CATEGORY: Record<string, { color: string; severity: Severity }> = {
  VFR: { color: 'var(--series-1)', severity: 0 },
  MVFR: { color: 'var(--info)', severity: 1 },
  IFR: { color: 'var(--critical)', severity: 2 },
  LIFR: { color: 'var(--series-6)', severity: 3 },
};

export function metarItem(m: Metar, fetchedAt: number): GeoItem | null {
  if (m.lat == null || m.lon == null) return null;
  const cat = m.flightCategory ? FLIGHT_CATEGORY[m.flightCategory] : undefined;
  return {
    id: `aviationweather:metar:${m.station}`, layerId: 'aviation-weather', lat: m.lat, lon: m.lon,
    title: `${m.station}${m.flightCategory ? ` ${m.flightCategory}` : ''}`, summary: m.raw || undefined,
    severity: cat?.severity ?? 0, status: m.flightCategory ?? undefined, category: 'metar', color: cat?.color,
    eventTime: m.observedAt ?? undefined, publishedAt: m.receivedAt ?? undefined, fetchedAt,
    url: `https://aviationweather.gov/data/metar/?ids=${encodeURIComponent(m.station)}`,
    sourceId: 'aviationweather', sourceName: 'NOAA Aviation Weather Center',
    props: {
      station: m.station, name: m.name, tempC: m.tempC, dewpointC: m.dewpointC, windDirDeg: m.windDirDeg, windVariable: m.windVariable,
      windKt: m.windKt, gustKt: m.gustKt, visibilityM: m.visibility?.m ?? null, visibilityPlus: m.visibility?.plus ?? false, qnhHpa: m.qnhHpa,
      weather: m.weather, clouds: m.clouds, flightCategory: m.flightCategory, elevationM: m.elevationM,
    },
  };
}

const FAA_LABEL: Record<FaaEntry['kind'], { de: string; en: string }> = {
  'ground-delay': { de: 'Bodenverzögerung (GDP)', en: 'Ground delay program' },
  'ground-stop': { de: 'Bodenstopp', en: 'Ground stop' },
  delay: { de: 'Verspätung', en: 'Delay' },
  closure: { de: 'Sperrung (NOTAM)', en: 'Closure (NOTAM)' },
  other: { de: 'Meldung', en: 'Notice' },
};

function faaSeverity(e: FaaEntry): Severity {
  if (e.kind === 'ground-stop') return 3;
  if (e.kind === 'ground-delay') return (e.maxMin ?? e.avgMin ?? 0) >= 120 ? 4 : 3;
  if (e.kind === 'delay') return (e.maxMin ?? 0) >= 60 ? 3 : 2;
  return 2;
}

/** FAA-Meldung am Ort des Flughafens; `airport` aus OurAirports (FAA nennt keine Koordinaten) */
export function faaItem(e: FaaEntry, airport: Airport, layerId: string, fetchedAt: number, updatedAt: number | null, n = 0): GeoItem {
  const minutes = e.avgMin != null ? tr(`Ø ${e.avgMin} min`, `avg ${e.avgMin} min`)
    : e.minMin != null || e.maxMin != null ? `${e.minMin ?? '?'}–${e.maxMin ?? '?'} min` : null;
  const label = tr(FAA_LABEL[e.kind].de, FAA_LABEL[e.kind].en);
  return {
    id: `faa-nas:${e.kind}:${e.arpt}${e.direction ? `:${e.direction}` : ''}${n ? `:${n}` : ''}`, layerId, lat: airport.lat, lon: airport.lon,
    title: `${e.arpt} – ${label}${e.direction ? ` (${e.direction})` : ''}`,
    summary: [minutes, e.trend, e.reason].filter(Boolean).join(' · ') || undefined,
    severity: faaSeverity(e), status: e.kind, category: e.kind, eventTime: e.start ?? undefined, publishedAt: updatedAt ?? undefined, fetchedAt,
    country: 'US', region: airport.municipality ?? undefined, url: 'https://nasstatus.faa.gov/', sourceId: 'faa-nas', sourceName: 'FAA NAS Status',
    props: { arpt: e.arpt, airport: airport.name, icao: airport.icao, typeName: e.typeName, avgMin: e.avgMin, minMin: e.minMin, maxMin: e.maxMin, end: e.end, fields: e.fields },
  };
}
