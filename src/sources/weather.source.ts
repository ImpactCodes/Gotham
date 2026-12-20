/** Wetter: DWD-Warnungen und Radar, Open-Meteo, RainViewer, Schneebedeckung (NASA GIBS). */
import { locale, tr } from '@/core/i18n';
import { fetchSource, SourceError } from '@/core/source';
import type { BBox, GeoItem, RasterSpec, Severity, SourceDef } from '@/core/types';
import { anchor, array, assertPng, capSeverity, features, num, text, utc } from './nature-util';

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/* ── DWD-Warnungen ────────────────────────────────────────────────────── */
const WARN_AREAS = ['Warnungen_Landkreise', 'Warnungen_Kueste', 'Warnungen_Binnenseen'] as const;
const warnUrl = (layer: string) =>
  `https://maps.dwd.de/geoserver/dwd/ows?service=WFS&version=2.0.0&request=GetFeature&typeNames=dwd:${layer}&outputFormat=application/json&srsName=EPSG:4326`;

export function parseDwdWarnings(body: unknown, fetchedAt: number): GeoItem[] {
  return features(body).flatMap((f) => {
    const p = f.properties;
    const at = anchor(f.geometry);
    const expires = utc(p.EXPIRES);
    if (!at || !f.id || p.STATUS !== 'Actual' || p.MSGTYPE === 'Cancel' || (expires != null && expires <= fetchedAt)) return [];
    const onset = utc(p.ONSET) ?? utc(p.EFFECTIVE);
    const rgb = /^(\d{1,3}) (\d{1,3}) (\d{1,3})$/.exec(String(p.EC_AREA_COLOR ?? ''));
    return [{
      id: `dwd-warnings:${f.id}`, layerId: 'dwd-warnings', ...at, geometry: f.geometry!,
      title: [text(p.HEADLINE) ?? text(p.EVENT) ?? 'DWD-Warnung', text(p.AREADESC)].filter(Boolean).join(' – '),
      summary: [text(p.DESCRIPTION), text(p.INSTRUCTION)].filter(Boolean).join('\n\n') || undefined,
      severity: capSeverity(p.SEVERITY), status: onset != null && onset > fetchedAt ? 'upcoming' : 'active', category: text(p.EVENT),
      eventTime: onset, publishedAt: utc(p.SENT), fetchedAt, country: 'DE', region: text(p.AREADESC), url: text(p.WEB),
      color: rgb ? `rgb(${rgb.slice(1).join(',')})` : undefined, sourceId: 'dwd-warnings', sourceName: 'Deutscher Wetterdienst',
      props: { state: p.GC_STATE, warnCellId: p.GC_WARNCELLID, expires, urgency: p.URGENCY, certainty: p.CERTAINTY, parameter: p.PARAMETERNAME, parameterValue: p.PARAMETERVALUE, identifier: p.IDENTIFIER },
    }];
  });
}
export async function loadDwdWarnings(signal?: AbortSignal): Promise<GeoItem[]> {
  const parts = await Promise.all(WARN_AREAS.map((layer) =>
    fetchSource('dwd-warnings', { url: warnUrl(layer), expect: 'json', signal, validate: (b, m) => parseDwdWarnings(b, m.fetchedAt) })));
  return parts.flatMap((p) => p.data);
}

export interface DwdAppWarning {
  cellId: string; level: number; event: string; headline: string; region: string; state: string;
  start?: number; end?: number; description?: string; instruction?: string; advance: boolean;
  /** Länderkürzel des DWD, z. B. „SH", „NS" (Niedersachsen); nicht in jeder Antwort */
  stateShort?: string;
}
/** `warnings.json` ist JSONP: `warnWetter.loadWarnings({…});` */
export function parseDwdWarnapp(body: string): { time: number; warnings: DwdAppWarning[] } {
  const m = /^\s*warnWetter\.loadWarnings\(([\s\S]*)\)\s*;?\s*$/.exec(body);
  if (!m) throw new Error('JSONP-Hülle von warnWetter fehlt');
  const data = JSON.parse(m[1]);
  if (typeof data?.time !== 'number' || typeof data.warnings !== 'object' || !data.warnings) throw new Error('Feld „warnings" fehlt');
  const read = (cells: Record<string, any[]>, advance: boolean): DwdAppWarning[] =>
    Object.entries(cells ?? {}).flatMap(([cellId, list]) => array(list, 'Warnzelle').map((w) => ({
      cellId, level: num(w.level) ?? 0, event: w.event ?? '', headline: w.headline ?? '', region: w.regionName ?? '', state: w.state ?? '',
      start: num(w.start), end: num(w.end), description: text(w.description), instruction: text(w.instruction), advance,
      ...(text(w.stateShort) ? { stateShort: text(w.stateShort) } : {}),
    })));
  return { time: data.time, warnings: [...read(data.warnings, false), ...read(data.vorabInformation, true)] };
}
/** Warnliste ohne Geometrie mit Abrufzeit und Frische; enthält zusätzlich die Vorabinformationen. */
export const fetchDwdWarnapp = (signal?: AbortSignal) =>
  fetchSource('dwd-warnings', { url: 'https://www.dwd.de/DWD/warnungen/warnapp/json/warnings.json', expect: 'text', signal, validate: parseDwdWarnapp });
/** Warnliste ohne Geometrie, enthält zusätzlich die Vorabinformationen. */
export const loadDwdWarnapp = async (signal?: AbortSignal) => (await fetchDwdWarnapp(signal)).data;

/* ── Open-Meteo ───────────────────────────────────────────────────────── */
export type WeatherField = 'temperature' | 'wind' | 'snowfall';
const MAX_POINTS = 48;
const STEPS = [0.25, 0.5, 1, 1.5, 2, 3, 5, 7.5, 10, 15, 20, 30, 45];

/** Rasterpunkte im Ausschnitt, auf feste Vielfache gerundet, damit kleine Kartenbewegungen denselben Abruf ergeben. */
export function weatherGrid([w, s, e, n]: BBox): { lat: number; lon: number }[] {
  const east = Math.min(e >= w ? e : e + 360, w + 359.99);
  const south = Math.max(s, -80), north = Math.min(n, 80);
  for (const step of STEPS) {
    const lats: number[] = [], lons: number[] = [];
    for (let i = Math.ceil(south / step); i * step <= north; i++) lats.push(i * step);
    for (let i = Math.ceil(w / step); i * step <= east; i++) lons.push(((((i * step + 180) % 360) + 360) % 360) - 180);
    if (lats.length * lons.length > MAX_POINTS) continue;
    if (lats.length && lons.length) return lats.flatMap((lat) => lons.map((lon) => ({ lat, lon })));
    break;
  }
  const mid = (((((w + east) / 2 + 180) % 360) + 360) % 360) - 180;
  return [{ lat: Number(((south + north) / 2).toFixed(2)), lon: Number(mid.toFixed(2)) }];
}

const compass = (deg: number) => ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'][Math.round((((deg % 360) + 360) % 360) / 45) % 8];

export function parseOpenMeteo(body: any, field: WeatherField, fetchedAt: number): GeoItem[] {
  if (body?.error) throw new Error(text(body.reason) ?? 'Open-Meteo meldet einen Fehler');
  return array(Array.isArray(body) ? body : [body], 'Open-Meteo').flatMap((r) => {
    const c = r?.current;
    const lat = num(r?.latitude), lon = num(r?.longitude);
    if (!c || lat == null || lon == null) throw new Error('Feld „current" fehlt');
    const value = num({ temperature: c.temperature_2m, wind: c.wind_speed_10m, snowfall: c.snowfall }[field]);
    if (value == null) return [];
    const dir = num(c.wind_direction_10m), gusts = num(c.wind_gusts_10m), depth = num(c.snow_depth);
    if (field === 'snowfall' && value <= 0) return [];
    const unit = { temperature: '°C', wind: 'km/h', snowfall: 'cm' }[field];
    // Nur Wind nach Beaufort 8, 10 und 12 hervorheben; es sind Modellwerte, keine Warnungen
    const peak = Math.max(value, gusts ?? 0);
    const severity: Severity = field === 'wind' ? (peak >= 118 ? 4 : peak >= 89 ? 3 : peak >= 62 ? 2 : 0) : 0;
    return [{
      id: `open-meteo:${field}:${lat.toFixed(2)},${lon.toFixed(2)}`, layerId: field, lat, lon, title: `${value.toLocaleString(locale())} ${unit}`,
      summary: field === 'wind'
        ? [dir != null ? tr(`aus ${compass(dir)}`, `from ${dir}°`) : null, gusts != null ? tr(`Böen ${gusts.toLocaleString(locale())} km/h`, `gusts ${gusts.toLocaleString(locale())} km/h`) : null].filter(Boolean).join(' · ') || undefined
        : field === 'snowfall' && depth != null ? tr(`Schneehöhe ${Math.round(depth * 100)} cm (Modell)`, `Snow depth ${Math.round(depth * 100)} cm (model)`) : undefined,
      severity, category: field, eventTime: utc(c.time), fetchedAt, url: 'https://open-meteo.com/', sourceId: 'open-meteo', sourceName: 'Open-Meteo',
      value, unit, props: { temperature: c.temperature_2m, windSpeed: c.wind_speed_10m, windDirection: dir, windGusts: gusts, snowfall: c.snowfall, snowDepthM: depth, elevation: r.elevation, model: true },
    }];
  });
}
/** Temperatur, Wind und Schnee kommen aus demselben Abruf; aktive Ebenen teilen ihn sich über den Zwischenspeicher. */
export async function loadOpenMeteo(field: WeatherField, bbox: BBox, signal?: AbortSignal): Promise<GeoItem[]> {
  const grid = weatherGrid(bbox);
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${grid.map((p) => p.lat).join(',')}&longitude=${grid.map((p) => p.lon).join(',')}`
    + '&current=temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,snowfall,snow_depth&timezone=GMT';
  return (await fetchSource('open-meteo', { url, expect: 'json', signal, retries: 2, validate: (b, m) => parseOpenMeteo(b, field, m.fetchedAt) })).data;
}

/* ── RainViewer ───────────────────────────────────────────────────────── */
export interface RadarFrames { host: string; frames: { time: number; path: string }[] }
export function parseRainViewer(body: any): RadarFrames {
  const frames = array(body?.radar?.past, 'radar.past').filter((f) => Number.isFinite(f?.time) && typeof f.path === 'string').map((f) => ({ time: f.time * 1000, path: f.path as string }));
  if (typeof body.host !== 'string' || !/^https:\/\/[\w.-]+\.rainviewer\.com$/.test(body.host)) throw new Error('unerwarteter Kachelserver');
  if (!frames.length) throw new Error('keine Radarbilder im Verzeichnis');
  return { host: body.host, frames: frames.sort((a, b) => a.time - b.time) };
}
export async function rainViewerRaster({ live, to }: { live: boolean; to: number }): Promise<RasterSpec> {
  const { host, frames } = (await fetchSource('rainviewer', { url: 'https://api.rainviewer.com/public/weather-maps.json', expect: 'json', validate: parseRainViewer })).data;
  const frame = live ? frames.at(-1) : frames.findLast((f) => f.time <= to);
  if (!frame) throw new SourceError('disabled', 'rainviewer', tr('RainViewer hält nur die letzten zwei Stunden vor.', 'RainViewer only keeps the last two hours.'));
  return {
    // Ab Zoom 8 liefert der Anbieter Hinweisbilder mit HTTP 200: nicht anfragen, sondern Zoom 7 vergrößern
    tiles: [`${host}${frame.path}/256/{z}/{x}/{y}/2/1_1.png`], tileSize: 256, maxzoom: 7, opacity: 0.7,
    attribution: '<a href="https://www.rainviewer.com/">Weather data by RainViewer</a>',
  };
}

/* ── DWD-Radar ────────────────────────────────────────────────────────── */
const DWD_WMS = 'https://maps.dwd.de/geoserver/dwd/wms?service=WMS&version=1.3.0&request=GetMap&format=image/png&transparent=true&width=256&height=256&crs=EPSG:3857&styles=&layers=Niederschlagsradar';
const FIVE_MIN = 300_000;
export async function dwdRadarRaster({ live, to }: { live: boolean; to: number }): Promise<RasterSpec> {
  const slot = Math.floor((live ? Date.now() : to) / FIVE_MIN) * FIVE_MIN;
  // Live ohne TIME (Dienst liefert den neuesten Stand); der Zusatz erneuert nur den Kachelspeicher
  const base = `${DWD_WMS}&${live ? `_=${slot}` : `TIME=${new Date(slot).toISOString()}`}`;
  // Die Karte lädt Kacheln selbst. Eine Probekachel stellt fest, ob der Dienst Bilder oder eine Fehlermeldung liefert.
  try {
    await fetchSource('dwd-radar', { url: `${base}&bbox=626172,5948635,1252344,6574807`, expect: 'bytes', validate: assertPng });
  } catch (e) {
    // Für Zeitpunkte außerhalb des Archivs antwortet der Dienst mit einer XML-Meldung
    if (!live && e instanceof SourceError && e.kind === 'bad_payload') throw new SourceError('disabled', 'dwd-radar', tr('Der DWD hält für diesen Zeitpunkt kein Radarbild vor.', 'DWD has no radar image for this point in time.'), { cause: e });
    throw e;
  }
  return { tiles: [`${base}&bbox={bbox-epsg-3857}`], tileSize: 256, opacity: 0.7, bounds: [1.4, 45.6, 18.8, 56.3], attribution: 'Quelle: Deutscher Wetterdienst' };
}

/* ── NASA GIBS ────────────────────────────────────────────────────────── */
const DAY = 86_400_000;
export async function snowCoverRaster({ live, to }: { live: boolean; to: number }): Promise<RasterSpec> {
  // Der laufende Tag ist erst teilweise überflogen: live den Vortag zeigen
  const day = isoDay(live ? Date.now() - DAY : Math.min(to, Date.now() - DAY));
  const base = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_NDSI_Snow_Cover/default/${day}/GoogleMapsCompatible_Level8`;
  await fetchSource('gibs', { url: `${base}/1/0/1.png`, expect: 'bytes', validate: assertPng });
  return { tiles: [`${base}/{z}/{y}/{x}.png`], tileSize: 256, maxzoom: 8, opacity: 0.75, attribution: `NASA EOSDIS GIBS / Worldview, VIIRS NOAA-20, ${day}` };
}

const received = (n: number) => ({ ok: true, count: n, message: tr(`${n} Objekte empfangen`, `${n} objects received`) });
const tile = async (spec: Promise<RasterSpec>) => { await spec; return { ok: true, message: tr('Kartenkacheln verfügbar', 'Map tiles available') }; };
const now = () => ({ live: true, to: Date.now() });

export default [
  {
    id: 'dwd-warnings', name: 'DWD-Wetterwarnungen', publisher: 'Deutscher Wetterdienst', category: 'weather', access: 'free',
    purpose: { de: 'Amtliche Wetterwarnungen für Landkreise, Küste und Binnenseen', en: 'Official weather warnings for German districts, coast and lakes' },
    homepage: 'https://www.dwd.de/DE/wetter/warnungen/warnWetter_node.html', docsUrl: 'https://maps.dwd.de/', license: 'GeoNutzV',
    attribution: 'Quelle: Deutscher Wetterdienst', intervalSec: 300, minIntervalSec: 60, timeoutMs: 30_000,
    test: async () => received((await loadDwdWarnings()).length),
  },
  {
    id: 'open-meteo', name: 'Open-Meteo', publisher: 'Open-Meteo.com', category: 'weather', access: 'free',
    purpose: { de: 'Temperatur, Wind und Schneefall weltweit (Modellwerte)', en: 'Temperature, wind and snowfall worldwide (model values)' },
    homepage: 'https://open-meteo.com/', docsUrl: 'https://open-meteo.com/en/docs', termsUrl: 'https://open-meteo.com/en/terms',
    license: 'CC BY 4.0, nur nichtkommerziell', attribution: 'Weather data by Open-Meteo.com', intervalSec: 1800, minIntervalSec: 900,
    // Der Anbieter zählt jede Koordinate: 10.000 am Tag bei höchstens 48 Punkten je Abruf
    dailyQuota: 200,
    test: async () => received((await loadOpenMeteo('temperature', [13, 52, 14, 53])).length),
  },
  {
    id: 'rainviewer', name: 'RainViewer', publisher: 'RainViewer', category: 'weather', access: 'free',
    purpose: { de: 'Niederschlagsradar weltweit', en: 'Worldwide precipitation radar' },
    homepage: 'https://www.rainviewer.com/', docsUrl: 'https://www.rainviewer.com/api.html', license: 'Frei für private Nutzung, ohne Zusage',
    attribution: 'Weather data by RainViewer', intervalSec: 600, minIntervalSec: 300, test: () => tile(rainViewerRaster(now())),
  },
  {
    id: 'dwd-radar', name: 'DWD-Niederschlagsradar', publisher: 'Deutscher Wetterdienst', category: 'weather', access: 'free',
    purpose: { de: 'Niederschlagsradar für Deutschland, 1 km', en: 'Precipitation radar for Germany, 1 km' },
    homepage: 'https://www.dwd.de/DE/leistungen/radarprodukte/radarprodukte.html', license: 'GeoNutzV', attribution: 'Quelle: Deutscher Wetterdienst',
    intervalSec: 300, minIntervalSec: 120, test: () => tile(dwdRadarRaster(now())),
  },
  {
    id: 'gibs', name: 'NASA GIBS', publisher: 'NASA EOSDIS', category: 'weather', access: 'free',
    purpose: { de: 'Schneebedeckung aus Satellitendaten', en: 'Snow cover from satellite data' },
    homepage: 'https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api', license: 'NASA Open Data',
    attribution: 'NASA EOSDIS GIBS / Worldview', intervalSec: 21_600, minIntervalSec: 3600, test: () => tile(snowCoverRaster(now())),
  },
] satisfies SourceDef[];
