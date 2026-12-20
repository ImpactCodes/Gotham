/** Katastrophen- und Warnmeldungen: NINA, GDACS, NASA EONET, NHC-Wirbelstürme und NASA FIRMS. */
import { locale, tr } from '@/core/i18n';
import { decodeEntities } from '@/core/parse';
import { fetchSource, isAbort } from '@/core/source';
import type { GeoItem, Severity, SourceDef } from '@/core/types';
import { anchor, array, capSeverity, features, num, plain, pool, text, utc } from './nature-util';

/* ── NINA (BBK) ───────────────────────────────────────────────────────── */
const NINA = 'https://warnung.bund.de/api31';
export interface NinaEntry { id: string; version?: number; start?: number; expires?: number; severity: string; type: string; title: string }
/** Nur gültige Meldungen; Entwarnungen und abgelaufene Einträge fallen weg. */
export function parseNinaList(body: unknown, now: number): NinaEntry[] {
  return array(body, 'NINA').flatMap((w) => {
    if (typeof w?.id !== 'string') throw new Error('Eintrag ohne Kennung');
    const expires = utc(w.expiresDate);
    if (w.type === 'Cancel' || (expires != null && expires <= now)) return [];
    return [{ id: w.id, version: w.version, start: utc(w.startDate), expires, severity: w.severity ?? 'Unknown', type: w.type, title: w.i18nTitle?.de ?? tr('Warnmeldung', 'Warning') }];
  });
}
/** Mittelpunkte der Länder, falls die Fläche einer Meldung nicht abrufbar ist */
const STATES: Record<string, [lat: number, lon: number]> = {
  BB: [52.4, 13.4], BE: [52.52, 13.4], BW: [48.54, 9.04], BY: [48.95, 11.4], HB: [53.11, 8.8], HE: [50.6, 9.03], HH: [53.55, 10.0], MV: [53.77, 12.58],
  NI: [52.76, 9.17], NW: [51.48, 7.55], RP: [49.95, 7.31], SH: [54.2, 9.8], SL: [49.38, 6.95], SN: [51.05, 13.35], ST: [52.0, 11.7], TH: [50.9, 11.02],
};
export function ninaItem(entry: NinaEntry, area: unknown, detail: any, layerId: string, fetchedAt: number): GeoItem | null {
  const geometries = area ? features(area).map((f) => f.geometry).filter((g) => !!g) : [];
  const geometry: GeoJSON.Geometry | undefined = geometries.length > 1 ? { type: 'GeometryCollection', geometries } : geometries[0];
  const state = /^(?:mow\.DE-|lhp\.LHP\.)([A-Z]{2})\b/.exec(entry.id)?.[1];
  const center = state ? STATES[state] : undefined;
  const at = anchor(geometry) ?? (center ? { lat: center[0], lon: center[1] } : null);
  if (!at) return null;
  const info = detail?.info?.find((i: any) => /^de/i.test(i.language ?? '')) ?? detail?.info?.[0] ?? {};
  return {
    id: `nina:${entry.id}`, layerId, ...at, geometry, title: plain(info.headline) ?? entry.title,
    summary: [geometry ? null : tr('Lage nur bundeslandgenau.', 'Location only accurate to federal state.'), plain(info.description), plain(info.instruction)].filter(Boolean).join('\n\n') || undefined,
    // „Unknown" ist bei Hochwassermeldungen üblich und heißt nicht „harmlos"
    severity: entry.severity === 'Unknown' ? 2 : capSeverity(entry.severity), status: entry.type, category: text(info.event) ?? entry.id.split('.')[0],
    eventTime: entry.start, publishedAt: utc(detail?.sent), fetchedAt, country: 'DE', region: text(info.area?.[0]?.areaDesc) ?? state,
    url: `https://warnung.bund.de/meldungen/${encodeURIComponent(entry.id)}`, sourceId: 'nina', sourceName: text(info.senderName) ?? 'BBK / NINA',
    props: { state, expires: entry.expires, severityRaw: entry.severity, urgency: info.urgency, certainty: info.certainty, contact: plain(info.contact), web: text(info.web), approximate: !geometry },
  };
}
async function loadNina(feeds: string[], layerId: string, signal?: AbortSignal): Promise<GeoItem[]> {
  const lists = await Promise.all(feeds.map((feed) =>
    fetchSource('nina', { url: `${NINA}/${feed}/mapData.json`, expect: 'json', signal, validate: (b, m) => ({ at: m.fetchedAt, list: parseNinaList(b, Date.now()) }) })));
  const entries = lists.flatMap((l) => l.data.list.map((entry) => ({ entry, at: l.data.at })));
  // Fläche und Text ändern sich nur mit einer neuen Meldung. Ohne Signal, damit ihr Alter nicht als Stand der Liste gilt.
  const extra = async <T>(url: string, validate: (b: any) => T): Promise<T | null> => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      return (await fetchSource('nina', { url, expect: 'json', cacheTtlSec: 3600, validate })).data;
    } catch (e) {
      if (isAbort(e)) throw e;
      return null; // die Warnung selbst bleibt erhalten, dann nur bundeslandgenau
    }
  };
  const items = await pool(entries, 4, async ({ entry, at }) => {
    const base = `${NINA}/warnings/${encodeURIComponent(entry.id)}`;
    const [area, detail] = await Promise.all([
      extra(`${base}.geojson`, (b) => { features(b); return b; }),
      extra(`${base}.json`, (b) => { array(b?.info, 'info'); return b; }),
    ]);
    const item = ninaItem(entry, area, detail, layerId, at);
    if (!item) console.warn(`NINA-Meldung ohne Ortsangabe nicht auf der Karte: ${entry.id}`);
    return item;
  });
  return items.filter((i) => i != null);
}
export const loadCivilWarnings = (signal?: AbortSignal) => loadNina(['mowas', 'katwarn'], 'civil-warnings', signal);
export const loadFloodWarningsDe = (signal?: AbortSignal) => loadNina(['lhp'], 'flood-warnings-de', signal);

/* ── GDACS ────────────────────────────────────────────────────────────── */
export type GdacsType = 'EQ' | 'TC' | 'FL' | 'VO' | 'DR' | 'WF' | 'TS';
const ALERT: Record<string, Severity> = { green: 1, orange: 3, red: 4 };
export function parseGdacs(body: unknown, types: GdacsType[], layerId: string, fetchedAt: number): GeoItem[] {
  return features(body).flatMap((f) => {
    const p = f.properties;
    const at = anchor(f.geometry);
    if (!at || !types.includes(p.eventtype) || p.eventid == null) return [];
    const country = p.affectedcountries?.length === 1 ? text(p.affectedcountries[0].iso2) : undefined;
    return [{
      id: `gdacs:${p.eventtype}:${p.eventid}`, layerId, ...at, title: text(p.name) ?? text(p.description) ?? `GDACS ${p.eventtype}`,
      summary: [plain(p.htmldescription), num(p.severitydata?.severity) ? text(p.severitydata.severitytext) : undefined].filter(Boolean).join(' · ') || undefined,
      severity: ALERT[String(p.alertlevel).toLowerCase()] ?? 1, status: String(p.iscurrent) === 'true' ? 'current' : 'past', category: p.eventtype,
      eventTime: utc(p.fromdate), publishedAt: utc(p.datemodified), fetchedAt, country, region: text(p.country), url: text(p.url?.report),
      sourceId: 'gdacs', sourceName: 'GDACS',
      props: { alertLevel: p.alertlevel, alertScore: p.alertscore, until: utc(p.todate), episode: p.episodeid, eventName: text(p.eventname), glide: text(p.glide), origin: p.source, severity: p.severitydata?.severity, severityUnit: p.severitydata?.severityunit },
    }];
  });
}
export const loadGdacs = async (types: GdacsType[], layerId: string, signal?: AbortSignal) =>
  (await fetchSource('gdacs', { url: 'https://www.gdacs.org/gdacsapi/api/events/geteventlist/EVENTS4APP', expect: 'json', signal, validate: (b, m) => parseGdacs(b, types, layerId, m.fetchedAt) })).data;

/* ── NASA EONET ───────────────────────────────────────────────────────── */
export function parseEonet(body: any, fetchedAt: number): GeoItem[] {
  return array(body?.events, 'events').flatMap((e) => {
    const track = array(e.geometry, 'geometry').filter((g) => utc(g?.date) != null).sort((a, b) => utc(a.date)! - utc(b.date)!);
    const last = track.at(-1);
    const at = anchor(last);
    if (!at || !e.id) return [];
    const value = num(last.magnitudeValue);
    return [{
      id: `eonet:${e.id}`, layerId: 'natural-events', ...at, title: decodeEntities(String(e.title ?? '')).trim(), summary: text(e.description) ?? text(e.categories?.[0]?.title),
      severity: 1 as Severity, status: e.closed ? 'closed' : 'open', category: e.categories?.[0]?.id, eventTime: utc(last.date), fetchedAt,
      url: text(e.sources?.[0]?.url) ?? text(e.link), sourceId: 'eonet', sourceName: 'NASA EONET', value, unit: value == null ? undefined : text(last.magnitudeUnit),
      props: { origin: e.sources?.map((s: any) => s.id), firstSeen: utc(track[0].date), track: track.length > 1 ? track.map((g) => ({ at: utc(g.date), coordinates: g.coordinates, value: g.magnitudeValue })) : undefined },
    }];
  });
}
export const loadEonet = async (signal?: AbortSignal) =>
  (await fetchSource('eonet', { url: 'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=60', expect: 'json', signal, timeoutMs: 40_000, validate: (b, m) => parseEonet(b, m.fetchedAt) })).data;

/** Tropische Wirbelstürme mit einer Position aus den letzten drei Tagen; sie stehen in der Ebene der Wirbelstürme. */
export const isActiveCyclone = (i: GeoItem) =>
  i.category === 'severeStorms' && /cyclone|typhoon|hurricane|tropical/i.test(i.title) && i.fetchedAt - (i.eventTime ?? 0) < 3 * 86_400_000;

/* ── NHC ──────────────────────────────────────────────────────────────── */
const CLASSES: Record<string, string> = { HU: 'Hurrikan', MH: 'Schwerer Hurrikan', TS: 'Tropischer Sturm', SS: 'Subtropischer Sturm', TD: 'Tropisches Tief', SD: 'Subtropisches Tief', PTC: 'Möglicher Wirbelsturm' };
export function parseNhc(body: any, fetchedAt: number): GeoItem[] {
  return array(body?.activeStorms, 'activeStorms').map((s) => {
    const lat = num(s.latitudeNumeric), lon = num(s.longitudeNumeric);
    if (!s.id || lat == null || lon == null) throw new Error('Sturm ohne Kennung oder Position');
    const kt = num(s.intensity);
    const at = utc(s.lastUpdate);
    return {
      id: `nhc:${s.id}`, layerId: 'tropical-cyclones', lat, lon, title: `${CLASSES[s.classification] ?? tr('Wirbelsturm', 'Cyclone')} ${s.name ?? ''}`.trim(),
      summary: [kt != null ? tr(`Wind ${Math.round(kt * 1.852)} km/h`, `Wind ${kt} kt`) : null, num(s.pressure) != null ? `${s.pressure} hPa` : null].filter(Boolean).join(' · ') || undefined,
      severity: (kt == null ? 2 : kt >= 96 ? 4 : kt >= 64 ? 3 : kt >= 34 ? 2 : 1) as Severity, status: s.classification, category: 'tropical-cyclone',
      eventTime: at, publishedAt: at, fetchedAt, url: text(s.publicAdvisory?.url) ?? 'https://www.nhc.noaa.gov/', sourceId: 'nhc', sourceName: 'NOAA NHC',
      value: kt, unit: kt == null ? undefined : 'kn', props: { name: s.name, pressure: s.pressure, movementDir: s.movementDir, movementSpeed: s.movementSpeed },
    };
  });
}
/** „Tropical Cyclone Yani" und „YANI-26" ergeben beide „yani" */
const stormName = (s: unknown) => String(s ?? '').toLowerCase().replace(/-\d+$/, '').trim().split(/\s+/).at(-1)!;
/** Rangfolge NHC (Atlantik, Ostpazifik), GDACS, EONET (JTWC-Meldungen). Derselbe Sturm erscheint nur einmal. */
export async function loadCyclones(signal?: AbortSignal): Promise<GeoItem[]> {
  const [nhc, gdacs, eonet] = await Promise.all([
    fetchSource('nhc', { url: 'https://www.nhc.noaa.gov/CurrentStorms.json', expect: 'json', signal, validate: (b, m) => parseNhc(b, m.fetchedAt) }),
    loadGdacs(['TC'], 'tropical-cyclones', signal),
    loadEonet(signal),
  ]);
  const known = new Set<string>();
  const named: [GeoItem, unknown][] = [
    ...nhc.data.map((i): [GeoItem, unknown] => [i, i.props?.name]), ...gdacs.map((i): [GeoItem, unknown] => [i, i.props?.eventName]),
    ...eonet.filter(isActiveCyclone).map((i): [GeoItem, unknown] => [{ ...i, layerId: 'tropical-cyclones', severity: 2 }, i.title]),
  ];
  return named.filter(([, raw]) => {
    const name = stormName(raw);
    if (!name) return true;
    return known.has(name) ? false : !!known.add(name);
  }).map(([i]) => i);
}

/* ── NASA FIRMS ───────────────────────────────────────────────────────── */
const FIRMS = 'https://firms.modaps.eosdis.nasa.gov/data/active_fire';
// Suomi-NPP liefert seit 2026 nur noch die Kopfzeile
const FIRE_FILES = [
  { url: `${FIRMS}/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Europe_24h.csv`, sensor: 'VIIRS NOAA-20' },
  { url: `${FIRMS}/modis-c6.1/csv/MODIS_C6_1_Europe_24h.csv`, sensor: 'MODIS' },
];
/** Die Dateien enthalten nur einfache Werte ohne Anführungszeichen. Nur die Kopfzeile heißt: keine Treffer. */
export function parseFirms(body: string, sensor: string, fetchedAt: number): GeoItem[] {
  const [head, ...rows] = body.trim().split(/\r?\n/);
  const cols = head.split(',').map((c) => c.trim());
  for (const c of ['latitude', 'longitude', 'acq_date', 'acq_time', 'confidence', 'frp']) if (!cols.includes(c)) throw new Error(`Spalte ${c} fehlt`);
  return rows.flatMap((line) => {
    const cells = line.split(',');
    const r = Object.fromEntries(cols.map((c, i) => [c, cells[i]?.trim() ?? '']));
    const lat = num(r.latitude), lon = num(r.longitude), frp = num(r.frp);
    if (lat == null || lon == null || !r.acq_date) return [];
    const time = r.acq_time.padStart(4, '0');
    const score = num(r.confidence);
    const confidence = score != null ? (score >= 80 ? 'high' : score >= 30 ? 'nominal' : 'low') : ({ h: 'high', n: 'nominal', l: 'low' }[r.confidence[0]?.toLowerCase()] ?? 'unknown');
    const label = { high: tr('hohe', 'high'), nominal: tr('mittlere', 'medium'), low: tr('geringe', 'low'), unknown: tr('unbekannte', 'unknown') }[confidence];
    return [{
      id: `firms:${r.satellite}:${r.acq_date}:${time}:${r.latitude},${r.longitude}`, layerId: 'wildfires', lat, lon, title: tr('Wärmeanomalie', 'Thermal anomaly'),
      summary: `${sensor} · ${label} ${tr('Sicherheit', 'confidence')}${frp != null ? ` · ${frp.toLocaleString(locale())} MW` : ''}`,
      severity: (confidence === 'low' ? 0 : (frp ?? 0) >= 100 ? 3 : (frp ?? 0) >= 20 ? 2 : 1) as Severity, status: confidence, category: 'hotspot',
      eventTime: utc(`${r.acq_date}T${time.slice(0, 2)}:${time.slice(2)}`), fetchedAt, url: 'https://firms.modaps.eosdis.nasa.gov/map/', sourceId: 'firms', sourceName: 'NASA FIRMS',
      value: frp, unit: frp == null ? undefined : 'MW', props: { sensor, satellite: r.satellite, confidence: r.confidence, dayNight: r.daynight, brightness: num(r.bright_ti4 ?? r.brightness) },
    }];
  });
}
export async function loadFires(signal?: AbortSignal): Promise<GeoItem[]> {
  const parts = await Promise.all(FIRE_FILES.map((f) => fetchSource('firms', { url: f.url, expect: 'csv', signal, timeoutMs: 40_000, validate: (b, m) => parseFirms(b, f.sensor, m.fetchedAt) })));
  return parts.flatMap((p) => p.data);
}

const result = (items: unknown[]) => ({ ok: true, count: items.length, message: tr(`${items.length} Objekte empfangen`, `${items.length} objects received`) });

export default [
  {
    id: 'nina', name: 'NINA-Warnungen', publisher: 'Bundesamt für Bevölkerungsschutz und Katastrophenhilfe', category: 'events', access: 'free',
    purpose: { de: 'Amtliche Bevölkerungswarnungen (MoWaS, KATWARN) und Hochwasserwarnungen der Länder', en: 'Official German civil protection and flood warnings' },
    homepage: 'https://warnung.bund.de/', docsUrl: 'https://nina.api.bund.dev/', license: 'Datenlizenz Deutschland – Namensnennung 2.0',
    attribution: 'Quelle: BBK / NINA, LHP', intervalSec: 300, minIntervalSec: 60,
    test: async () => result([...await loadCivilWarnings(), ...await loadFloodWarningsDe()]),
  },
  {
    id: 'gdacs', name: 'GDACS', publisher: 'Europäische Kommission (JRC) / UN OCHA', category: 'events', access: 'free',
    purpose: { de: 'Weltweite Katastrophenlage mit Alarmstufen', en: 'Global disaster alerts' }, homepage: 'https://www.gdacs.org/',
    license: 'Frei mit Quellenangabe', attribution: 'GDACS (EC JRC / UN OCHA)', intervalSec: 900, minIntervalSec: 300, timeoutMs: 40_000,
    test: async () => result(await loadGdacs(['EQ', 'TC', 'FL', 'VO', 'DR', 'WF', 'TS'], 'disasters')),
  },
  {
    id: 'eonet', name: 'NASA EONET', publisher: 'NASA Earth Observatory', category: 'nature', access: 'free',
    purpose: { de: 'Offene Naturereignisse weltweit', en: 'Open natural events worldwide' }, homepage: 'https://eonet.gsfc.nasa.gov/', docsUrl: 'https://eonet.gsfc.nasa.gov/docs/v3',
    license: 'Public Domain (NASA)', attribution: 'NASA EONET', intervalSec: 1800, minIntervalSec: 600, timeoutMs: 40_000,
    test: async () => result(await loadEonet()),
  },
  {
    id: 'nhc', name: 'National Hurricane Center', publisher: 'NOAA', category: 'weather', access: 'free',
    purpose: { de: 'Aktive Wirbelstürme im Atlantik und Ostpazifik', en: 'Active cyclones in the Atlantic and eastern Pacific' }, homepage: 'https://www.nhc.noaa.gov/',
    license: 'Public Domain (US Government)', attribution: 'NOAA National Hurricane Center', intervalSec: 1800, minIntervalSec: 600,
    test: async () => result((await fetchSource('nhc', { url: 'https://www.nhc.noaa.gov/CurrentStorms.json', expect: 'json', validate: (b, m) => parseNhc(b, m.fetchedAt) })).data),
  },
  {
    id: 'firms', name: 'NASA FIRMS', publisher: 'NASA LANCE', category: 'nature', access: 'free',
    purpose: { de: 'Wärmeanomalien der letzten 24 Stunden in Europa', en: 'Thermal anomalies in Europe, past 24 hours' }, homepage: 'https://firms.modaps.eosdis.nasa.gov/',
    license: 'NASA Open Data', attribution: 'NASA FIRMS', intervalSec: 3600, minIntervalSec: 1800, timeoutMs: 40_000,
    test: async () => result(await loadFires()),
  },
] satisfies SourceDef[];
