/**
 * Kameralisten der Anbieter. Die geprüfte Grundliste liegt in cameras.json (Stand 17.12.2026, erweitert am 19.12.2026 in den
 * Paketen CAM2, CAM3 und CAM4). Sie enthält die von Hand geprüften Kameras (YouTube, Bretten, hamburg-webcam.com, MPIfR
 * Effelsberg, BlickFix, DWD, livespotting, IPCamLive) und für jede Anbieterliste eine kleine Grundauswahl, die gilt, solange die Liste des Anbieters nicht abrufbar ist.
 * SkylineWebcams steht in skylinewebcams.json (skyline.ts) und gehört ebenfalls zur Grundliste.
 */
import { db } from '@/core/db';
import { fetchSource } from '@/core/source';
import type { BBox } from '@/core/types';
import list from './cameras.json';
import { SKYLINE_SOURCE, skylineCameras } from './skyline';
import type { Camera, CameraEmbed, CameraKind } from './types';

export const LISTED_AT = Date.UTC(2026, 11, 17);
const ALL = list as Camera[];
const fromList = (sourceId: string) => ALL.filter((c) => c.sourceId === sourceId);
/** Quellen der von Hand geprüften Grundliste; alles andere in cameras.json ist Grundauswahl einer Anbieterliste */
export const BASE_SOURCES = ['youtube', 'bretten-webcams', 'webcam-links', 'hamburg-webcam', SKYLINE_SOURCE, 'mpifr-webcam', 'blickfix', 'dwd-webcams', 'livespotting', 'ipcamlive'];
/** Verweise auf Kameras, deren Bild nur auf der Seite des Betreibers gezeigt werden darf (keine Einbettungsbedingungen) */
export const LINK_SOURCE = 'webcam-links';

const time = (v: unknown): number | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : undefined;
};
const isCoord = (lat: unknown, lon: unknown) => typeof lat === 'number' && typeof lon === 'number' && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

/* ── Grundliste und eigene Kameras ────────────────────────────────────── */
const BASE = [...ALL.filter((c) => BASE_SOURCES.includes(c.sourceId)), ...skylineCameras()];
export const baseCameras = (): Camera[] => [...BASE];

export const OWN_SOURCE = 'webcams-own';
interface OwnRow {
  id: string; name: string; city: string | null; country: string | null; lat: number; lon: number; operator: string | null;
  kind: string; embed_type: string; url: string | null; page_url: string | null; refresh_sec: number | null; license: string | null;
  analysis_allowed: number | boolean; enabled: number | boolean;
}
export async function ownCameras(): Promise<Camera[]> {
  const rows = await db.list<OwnRow>('webcam_sources', { where: [['enabled', '=', 1]], limit: 2000 });
  return rows.map((r) => ({
    id: r.id, name: r.name, city: r.city ?? undefined, country: r.country ?? undefined, lat: r.lat, lon: r.lon,
    operator: r.operator ?? '', kind: r.kind as CameraKind, embed: r.embed_type as CameraEmbed,
    url: r.embed_type === 'youtube' ? undefined : r.url ?? undefined,
    youtubeId: r.embed_type === 'youtube' ? r.url ?? undefined : undefined,
    pageUrl: r.page_url ?? '', refreshSec: r.refresh_sec ?? 0, license: r.license ?? '',
    analysisAllowed: !!r.analysis_allowed, sourceId: OWN_SOURCE,
  }));
}

/* ── Digitraffic (Finnland) ───────────────────────────────────────────── */
const DT = 'https://tie.digitraffic.fi/api/weathercam/v1/stations';
const DT_HEADERS = { 'Digitraffic-User': 'OSINT-Desktop' };
const dtImage = (preset: string) => `https://weathercam.digitraffic.fi/${preset}.jpg`;

export function parseDigitraffic(stations: any, data: any, fetchedAt: number): Camera[] {
  if (!Array.isArray(stations?.features) || !Array.isArray(data?.stations)) throw new Error('Stationsliste fehlt');
  const measured = new Map<string, number>();
  for (const s of data.stations) for (const p of s.presets ?? []) { const t = time(p.measuredTime); if (t) measured.set(p.id, t); }
  const out: Camera[] = [];
  for (const f of stations.features) {
    const [lon, lat] = f.geometry?.coordinates ?? [];
    const p = f.properties ?? {};
    const presets = (p.presets ?? []).filter((x: any) => x.inCollection !== false)
      .map((x: any) => ({ id: x.id as string, url: dtImage(x.id), imageAt: measured.get(x.id) }));
    if (!f.id || !isCoord(lat, lon) || !presets.length) continue;
    const [road, town, ...place] = String(p.name ?? f.id).split('_');
    out.push({
      id: `dt-${f.id}`, name: town ? `${[town, ...place].join(', ')} (${road})` : road, city: town, country: 'FI', lat, lon,
      operator: 'Fintraffic / Digitraffic', kind: 'still', embed: 'image', url: presets[0].url, imageAt: presets[0].imageAt, presets,
      pageUrl: 'https://liikennetilanne.fintraffic.fi/', refreshSec: 600, license: 'CC BY 4.0 (Fintraffic / digitraffic.fi)',
      analysisAllowed: true, sourceId: 'digitraffic-cams', providerOffline: p.collectionStatus !== 'GATHERING', fetchedAt,
    });
  }
  if (stations.features.length && !out.length) throw new Error('keine Station mit Koordinaten und Bild');
  return out;
}
export async function digitrafficCameras(signal?: AbortSignal): Promise<Camera[]> {
  const get = (url: string, cacheTtlSec: number) => fetchSource('digitraffic-cams', {
    url, expect: 'json', headers: DT_HEADERS, cacheTtlSec, signal, validate: (b) => b,
  });
  const [stations, data] = await Promise.all([get(DT, 86_400), get(`${DT}/data`, 300)]);
  return parseDigitraffic(stations.data, data.data, data.fetchedAt);
}

/* ── Transport for London ─────────────────────────────────────────────── */
export function parseTfl(body: any, fetchedAt: number): Camera[] {
  if (!Array.isArray(body)) throw new Error('Kameraliste fehlt');
  const out: Camera[] = [];
  for (const p of body) {
    const props = new Map<string, string>((p.additionalProperties ?? []).map((x: any) => [x.key, x.value]));
    const url = props.get('imageUrl');
    if (!url?.startsWith('https://') || !isCoord(p.lat, p.lon)) continue;
    const view = props.get('view');
    out.push({
      id: `tfl-${String(p.id).replace(/^JamCams_/, '')}`, name: view ? `${p.commonName} (${view})` : p.commonName,
      city: 'London', country: 'GB', lat: p.lat, lon: p.lon, operator: 'Transport for London', kind: 'still', embed: 'image', url,
      clipUrl: props.get('videoUrl'), pageUrl: 'https://tfl.gov.uk/traffic/status/', refreshSec: 300,
      license: 'Powered by TfL Open Data (OGL-ähnlich)', analysisAllowed: true, sourceId: 'tfl-jamcams',
      providerOffline: props.get('available') === 'false', fetchedAt,
    });
  }
  if (body.length && !out.length) throw new Error('keine Kamera mit Bildadresse');
  return out;
}
export async function tflCameras(signal?: AbortSignal): Promise<Camera[]> {
  const r = await fetchSource('tfl-jamcams', {
    url: 'https://api.tfl.gov.uk/Place/Type/JamCam', expect: 'json', cacheTtlSec: 600, signal, timeoutMs: 30_000,
    validate: (b, m) => parseTfl(b, m.fetchedAt),
  });
  return r.data;
}

/* ── Windy (nur mit eigenem Schlüssel) ────────────────────────────────── */
/**
 * Adresse aus der Antwort von Windy, nur über https und unter windy.com, ohne Anmeldedaten. Die Player-Adresse wird zum
 * iframe (mit Skripten), die Bildadresse zum Bild und die Seite zum Link: Was die Antwort sonst nennt, wird verworfen (Review Punkt 5).
 */
export function windyUrl(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  let u: URL;
  try { u = new URL(v); } catch { return undefined; }
  const host = u.hostname.toLowerCase();
  const ok = u.protocol === 'https:' && !u.username && !u.password && (host === 'windy.com' || host.endsWith('.windy.com'));
  return ok ? u.href : undefined;
}

/** Originaladresse beim Betreiber, wie Windy sie nennt (`urls.provider`): nur zum Erkennen von Dubletten, nie geladen */
const providerUrl = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password ? u.href : undefined;
  } catch {
    return undefined;
  }
};

/** Pflichtangabe laut Windy Webcams API Terms; jedes Bild verlinkt auf die Seite der Kamera bei Windy */
export const WINDY_COURTESY = 'Webcams provided by windy.com — add a webcam';
export const WINDY_ADD_URL = 'https://www.windy.com/webcams/add';
/** Bildadressen gelten im freien Tarif zehn Minuten (Dokumentation der API v3); eine Minute Reserve */
export const WINDY_URL_TTL_MS = 9 * 60_000;
/** Zustände, in denen Windy die Kamera nicht als eigene Kamera führt */
const WINDY_SKIP = new Set(['duplicate', 'merged', 'rejected', 'disabled', 'unapproved']);

/**
 * Liest Windy-Kameras. `catalog`: Einträge ohne Bild und Player (Länderkatalog nur mit Ort) bleiben erhalten; Bild- und
 * Player-Adresse holt `windyDetail` erst beim Öffnen der Kamera (die Adressen gelten nur zehn Minuten).
 */
export function parseWindy(body: any, fetchedAt: number, opts: { catalog?: boolean } = {}): Camera[] {
  // /webcams liefert { total, webcams }, /map/clusters eine Liste, /webcams/{id} eine einzelne Kamera
  const items = Array.isArray(body) ? body : Array.isArray(body?.webcams) ? body.webcams : body?.webcamId ? [body] : null;
  if (!items) throw new Error('Kameraliste fehlt');
  return items.flatMap((w: any): Camera[] => {
    const loc = w?.location ?? {};
    const image = windyUrl(w?.images?.current?.preview);
    const live = windyUrl(w?.player?.live);
    const day = windyUrl(w?.player?.day);
    const pageUrl = windyUrl(w?.urls?.detail) ?? `https://www.windy.com/webcams/${encodeURIComponent(String(w?.webcamId))}`;
    const media = !!(live || image || day);
    if (!w?.webcamId || WINDY_SKIP.has(w.status) || !isCoord(loc.latitude, loc.longitude) || (!media && !opts.catalog)) return [];
    const kind: CameraKind = live ? 'live' : image || !media ? 'still' : 'timelapse';
    const size = w.images?.sizes?.preview;
    return [{
      id: `windy-${w.webcamId}`, name: w.title ?? String(w.webcamId), city: loc.city || undefined, country: loc.country_code || undefined,
      lat: loc.latitude, lon: loc.longitude, operator: 'Webcams provided by windy.com', kind,
      embed: kind === 'still' ? 'image' : 'iframe', url: live ?? image ?? day, stillUrl: image, pageUrl,
      refreshSec: kind === 'live' ? 0 : 600, license: 'Windy Webcams API Terms; keine Objekterkennung', analysisAllowed: false, sourceId: 'windy',
      imageAt: time(w.lastUpdatedOn), providerOffline: w.status === 'inactive', fetchedAt, urlExpiresAt: media ? fetchedAt + WINDY_URL_TTL_MS : undefined,
      providerUrl: providerUrl(w.urls?.provider), timelapseUrl: day,
      width: typeof size?.width === 'number' ? size.width : undefined, height: typeof size?.height === 'number' ? size.height : undefined,
      display: { clickTo: pageUrl, credit: WINDY_COURTESY, creditUrl: WINDY_ADD_URL },
    }];
  });
}

const WINDY_API = 'https://api.windy.com/webcams/api/v3/webcams';
const WINDY_INCLUDE = 'images,location,player,urls,categories';
export const WINDY_PAGE = 50;
/** Höchster Versatz im freien Tarif laut Dokumentation */
export const WINDY_MAX_OFFSET = 1000;
const WINDY_HEADERS = { 'x-windy-api-key': '{{secret:windy}}' };

/** Ausschnitt für Windy (`north,east,south,west`), nach außen auf 0,05° gerundet: Nachbarausschnitte teilen sich den Zwischenspeicher */
export function windyBox([w, s, e, n]: BBox): string {
  const out = (v: number, up: boolean, max: number) => Math.max(-max, Math.min(max, (up ? Math.ceil(v * 20) : Math.floor(v * 20)) / 20)).toFixed(2);
  return `${out(n, true, 90)},${out(e, true, 180)},${out(s, false, 90)},${out(w, false, 180)}`;
}
/** Seiten je Ausschnitt: weit herausgezoomt die beliebtesten 100, nah bis 200 Kameras */
export const windyPages = (zoom?: number) => (zoom == null || zoom < 7 ? 2 : zoom < 10 ? 3 : 4);

/** Eine Seite der Liste. Der Zwischenspeicher hält kürzer als die Bildadressen gelten. */
async function windyPage(query: string, offset: number, signal?: AbortSignal) {
  const r = await fetchSource('windy', {
    url: `${WINDY_API}?${query}&limit=${WINDY_PAGE}&offset=${offset}&include=${WINDY_INCLUDE}&lang=de`,
    headers: WINDY_HEADERS, expect: 'json', cacheTtlSec: 480, staleIfError: false, signal,
    validate: (b, m) => ({ total: typeof b?.total === 'number' ? b.total : 0, cams: parseWindy(b, m.fetchedAt) }),
  });
  return r.data;
}

/** Erste Seite, danach die übrigen gleichzeitig; doppelte Kennungen aus verschobenen Seiten fallen weg */
async function windyPaged(query: string, pages: number, signal?: AbortSignal): Promise<Camera[]> {
  const first = await windyPage(query, 0, signal);
  const wanted = Math.min(pages, Math.ceil(first.total / WINDY_PAGE));
  const offsets = Array.from({ length: Math.max(0, wanted - 1) }, (_, i) => (i + 1) * WINDY_PAGE).filter((o) => o <= WINDY_MAX_OFFSET);
  const rest = await Promise.all(offsets.map((o) => windyPage(query, o, signal)));
  const seen = new Set<string>();
  return [first.cams, ...rest.map((r) => r.cams)].flat().filter((c) => !seen.has(c.id) && !!seen.add(c.id));
}

/** Kameras im Kartenausschnitt, nach Beliebtheit; je nach Zoom 100 bis 200 */
export async function windyCameras(bbox: BBox, opts: { signal?: AbortSignal; zoom?: number } = {}): Promise<Camera[]> {
  return windyPaged(`bbox=${windyBox(bbox)}&sortKey=popularity&sortDirection=desc`, windyPages(opts.zoom), opts.signal);
}

/** Die beliebtesten Kameras eines Landes (für das Kamerapanel ohne Kartenausschnitt), höchstens `pages` × 50 */
export async function windyCountry(country: string, opts: { signal?: AbortSignal; pages?: number } = {}): Promise<Camera[]> {
  if (!/^[A-Z]{2}$/.test(country)) throw new Error(`ungültiger Ländercode ${country}`);
  return windyPaged(`countries=${country}&sortKey=popularity&sortDirection=desc`, opts.pages ?? 4, opts.signal);
}

/* ── Windy-Länderkatalog: alle Kameras eines Landes, nur Ort und Seite ─── */
/** Positionen ändern sich selten: ein Tag im Zwischenspeicher des Kerns und im Speicher des Katalogs */
export const WINDY_CATALOG_TTL_SEC = 24 * 3600;
/** Länder, deren ganzer Katalog geladen wird; Deutschland immer, die Nachbarn, sobald der Ausschnitt sie berührt */
export const WINDY_CATALOG_COUNTRIES: Record<string, BBox> = {
  DE: [5.8, 47.2, 15.1, 55.1], AT: [9.5, 46.3, 17.2, 49.1], CH: [5.9, 45.8, 10.5, 47.9], NL: [3.3, 50.7, 7.3, 53.6], BE: [2.5, 49.5, 6.4, 51.6],
  LU: [5.7, 49.4, 6.6, 50.2], DK: [8, 54.5, 15.2, 57.8], PL: [14.1, 49, 24.2, 54.9], CZ: [12.1, 48.5, 18.9, 51.1], FR: [-5.2, 41.3, 9.6, 51.1],
};
const WINDY_CATALOG_INCLUDE = 'location,urls,categories';
/** Seiten gleichzeitig; das Limit laut Antwort sind 300 Abrufe je Minute */
const WINDY_PARALLEL = 4;

async function pool<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

async function catalogPage(query: string, offset: number, signal?: AbortSignal) {
  const r = await fetchSource('windy', {
    url: `${WINDY_API}?${query}&limit=${WINDY_PAGE}&offset=${offset}&include=${WINDY_CATALOG_INCLUDE}&lang=de`,
    headers: WINDY_HEADERS, expect: 'json', cacheTtlSec: WINDY_CATALOG_TTL_SEC, signal,
    validate: (b, m) => ({ total: typeof b?.total === 'number' ? b.total : 0, cams: parseWindy(b, m.fetchedAt, { catalog: true }) }),
  });
  return r.data;
}

/** Alle Seiten einer Abfrage bis zum höchsten Versatz; meldet, wie viele darüber hinaus nicht abrufbar waren */
async function catalogQuery(query: string, signal?: AbortSignal): Promise<{ cams: Camera[]; total: number; requests: number; cut: number }> {
  const first = await catalogPage(query, 0, signal);
  const reachable = Math.min(first.total, WINDY_MAX_OFFSET + WINDY_PAGE);
  const offsets = [];
  for (let o = WINDY_PAGE; o < reachable; o += WINDY_PAGE) offsets.push(o);
  const rest = await pool(offsets, WINDY_PARALLEL, (o) => catalogPage(query, o, signal));
  return { cams: [first.cams, ...rest.map((r) => r.cams)].flat(), total: first.total, requests: 1 + offsets.length, cut: Math.max(0, first.total - reachable) };
}

/** Regionen eines Landes (Bundesländer usw.); Deutschland fest DE.01 bis DE.16, sonst aus /regions (eine Woche gespeichert) */
async function windyRegions(country: string, signal?: AbortSignal): Promise<string[]> {
  if (country === 'DE') return Array.from({ length: 16 }, (_, i) => `DE.${String(i + 1).padStart(2, '0')}`);
  const r = await fetchSource('windy', {
    url: 'https://api.windy.com/webcams/api/v3/regions?lang=de', headers: WINDY_HEADERS, expect: 'json', cacheTtlSec: 7 * 86_400, signal,
    validate: (b) => { if (!Array.isArray(b)) throw new Error('Regionenliste fehlt'); return b.map((x: any) => String(x?.code ?? '')).filter((c: string) => /^[A-Z]{2}\.[\w-]{1,10}$/.test(c)); },
  });
  return r.data.filter((c) => c.startsWith(`${country}.`));
}

export interface WindyCatalog { country: string; cams: Camera[]; total: number; requests: number; cut: number }
/**
 * Alle Windy-Kameras eines Landes, nur mit Ort, Titel und Seite. Der freie Tarif erlaubt höchstens 1.050 Kameras je Abfrage
 * (Versatz bis 1.000); größere Länder werden je Region abgefragt. Deutschland (19.12.2026): 2.799 Kameras, Bayern als größte
 * Region 894, rund 65 Abrufe für den ganzen Katalog, erneuert einmal am Tag.
 */
export async function windyCatalog(country: string, signal?: AbortSignal): Promise<WindyCatalog> {
  if (!/^[A-Z]{2}$/.test(country)) throw new Error(`ungültiger Ländercode ${country}`);
  const whole = country === 'DE' ? null : await catalogQuery(`countries=${country}`, signal);
  if (whole && !whole.cut) return { country, ...whole };
  const regions = await windyRegions(country, signal);
  const parts = await pool(regions, 2, (code) => catalogQuery(`regions=${code}`, signal));
  const seen = new Set<string>();
  const cams = [...(whole?.cams ?? []), ...parts.flatMap((p) => p.cams)].filter((c) => !seen.has(c.id) && !!seen.add(c.id));
  const requests = (whole?.requests ?? 0) + parts.reduce((n, p) => n + p.requests, 0) + (country === 'DE' ? 0 : 1);
  return { country, cams, total: whole?.total ?? parts.reduce((n, p) => n + p.total, 0), requests, cut: parts.reduce((n, p) => n + p.cut, 0) };
}

/** Bild- und Player-Adressen einer Kamera, erst beim Öffnen; gelten zehn Minuten */
export async function windyDetail(cameraId: string, signal?: AbortSignal): Promise<Camera | null> {
  const id = /^windy-(\d{1,15})$/.exec(cameraId)?.[1];
  if (!id) return null;
  const r = await fetchSource('windy', {
    url: `${WINDY_API}/${id}?include=${WINDY_INCLUDE}&lang=de`, headers: WINDY_HEADERS, expect: 'json', cacheTtlSec: 480, staleIfError: false, signal,
    validate: (b, m) => parseWindy(b, m.fetchedAt)[0] ?? null,
  });
  return r.data;
}

/** Geprüfte Grundkameras, falls die Liste des Anbieters nicht erreichbar ist */
export const fallbackOf = (sourceId: string) => fromList(sourceId);
