/**
 * Parser der offiziellen Kameralisten (Paket CAM2). Jeder Parser prüft die Struktur, übernimmt nur Adressen auf dem Host des
 * Betreibers (https, ohne Anmeldedaten) und verwirft Einträge ohne Koordinaten oder Bild. Lizenzangaben stehen je Quelle in
 * `docs/handover/CAM2.md`; `analysisAllowed` nur bei offener Lizenz, die auch die Bilder umfasst.
 */
import { parseXml, textOf, type XmlNode } from '@/core/parse';
import type { Camera } from './types';

/* ── Hilfen ───────────────────────────────────────────────────────────── */
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const coordOk = (lat?: number, lon?: number): boolean =>
  lat != null && lon != null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);
const time = (v: unknown): number | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : undefined;
};

/**
 * Adresse aus einer Anbieterliste, nur über https, nur auf `host` und (falls angegeben) unter `pathPrefix`.
 * `upgrade`: http-Adressen desselben Hosts auf https heben (der Betreiber liefert dasselbe Bild über beide Wege).
 */
export function hostUrl(v: unknown, host: string, pathPrefix = '/', upgrade = false): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  let u: URL;
  try { u = new URL(v.trim()); } catch { return undefined; }
  if (upgrade && u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:' || u.username || u.password || u.hostname.toLowerCase() !== host || u.port) return undefined;
  return u.pathname.startsWith(pathPrefix) ? u.href : undefined;
}

const SMALL = new Set(['i', 'de', 'del', 'la', 'el', 'les', 'els', 'la', 'y', 'e', 'da', 'do', 'di']);
/** „MONTCADA I REIXAC“ → „Montcada i Reixac“ */
export const titleCase = (s: string): string =>
  s.toLowerCase().split(/(\s+|-|\/)/).map((w, i) => (i > 0 && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join('');

const COMPASS: Record<string, number> = {
  n: 0, north: 0, nord: 0, nb: 0, nne: 22, ne: 45, northeast: 45, ene: 67, e: 90, east: 90, ost: 90, eb: 90, ese: 112, se: 135, southeast: 135,
  sse: 157, s: 180, south: 180, sued: 180, süd: 180, sb: 180, ssw: 202, sw: 225, southwest: 225, wsw: 247, w: 270, west: 270, wb: 270,
  wnw: 292, nw: 315, northwest: 315, nnw: 337,
};
/** Himmelsrichtung als Grad; undefined, wenn sie nicht eindeutig ist (z. B. „B“ für beide Richtungen) */
export const compass = (v: unknown): number | undefined => (typeof v === 'string' ? COMPASS[v.trim().toLowerCase()] : undefined);

const ICELANDIC: Record<string, string> = { ð: 'd', þ: 'th', æ: 'ae', ö: 'o', ø: 'o', å: 'a', ß: 'ss' };
/** Kennungsteil aus einem Namen: nur a–z, 0–9 und Bindestrich */
export const slug = (s: string): string =>
  s.toLowerCase().replace(/[ðþæöøåß]/g, (c) => ICELANDIC[c] ?? c).normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

const child = (n: XmlNode, local: string): XmlNode | undefined => n.children.find((c) => c.local === local);
function findAll(n: XmlNode, local: string, out: XmlNode[] = []): XmlNode[] {
  for (const c of n.children) {
    if (c.local === local) out.push(c);
    else findAll(c, local, out);
  }
  return out;
}

/* ── foto-webcam.eu ───────────────────────────────────────────────────── */
/** Wortlaut je Kamera unter „Webcam-Infos“, am 19.12.2026 für alle 330 eigenen Kameras geprüft */
export const FOTOWEBCAM_TERMS =
  'foto-webcam.eu: Live-Einbindung erlaubt, wenn ein Klick auf das Bild die Kameraseite öffnet; 16:9, nicht strecken oder beschneiden; Quelle www.foto-webcam.eu als Link';
const PRIORITY_CITIES = ['Flensburg', 'Schleswig', 'Kiel', 'Lübeck', 'Hamburg', 'Bremen', 'Rostock', 'Hannover', 'Berlin', 'Frankfurt', 'Köln',
  'Düsseldorf', 'München', 'Stuttgart', 'Leipzig', 'Dresden', 'Wien', 'Zürich', 'Innsbruck', 'Salzburg', 'Bonn', 'Darmstadt', 'Bielefeld'];
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss').trim();
const CITY_KEYS = new Map(PRIORITY_CITIES.map((c) => [fold(c), c]));

function fotoWebcamCity(c: { keywords?: unknown; name?: unknown }): string | undefined {
  const words = typeof c.keywords === 'string' ? c.keywords.split(',').map((w) => w.trim()).filter(Boolean) : [];
  for (const w of words) { const hit = CITY_KEYS.get(fold(w)); if (hit) return hit; }
  // erstes Schlagwort ist meist der Ort; Kürzel wie Rufzeichen („DB0HRF“) sind kein Ort
  const first = words.find((w) => !/^[A-Z0-9]{4,}$/.test(w));
  return first ?? (typeof c.name === 'string' ? c.name : undefined);
}

export function parseFotoWebcam(body: any, fetchedAt: number): Camera[] {
  if (!Array.isArray(body?.cams)) throw new Error('Kameraliste fehlt');
  const out: Camera[] = [];
  for (const c of body.cams) {
    // Partnerkameras liegen auf anderen Seiten mit eigenen Bedingungen; versteckte zeigt der Betreiber selbst nicht
    if (!c || c.partner || c.hidden) continue;
    const id = typeof c.id === 'string' && /^[a-z0-9][a-z0-9-]{0,80}$/.test(c.id) ? c.id : null;
    const lat = num(c.latitude);
    const lon = num(c.longitude);
    const page = id ? hostUrl(c.link, 'www.foto-webcam.eu', `/webcam/${id}/`) : undefined;
    if (!id || !page || !coordOk(lat, lon) || !hostUrl(c.imgurl, 'www.foto-webcam.eu', `/webcam/${id}/`)) continue;
    const interval = num(c.captureInterval);
    const base = `https://www.foto-webcam.eu/webcam/${id}/current/`;
    const modtime = num(c.modtime);
    out.push({
      id: `fw-${id}`, name: String(c.title || c.name || id), city: fotoWebcamCity(c), country: typeof c.country === 'string' ? c.country.toUpperCase() : undefined,
      lat: lat!, lon: lon!, operator: 'foto-webcam.eu', kind: 'still', embed: 'image', url: `${base}720.jpg`, stillUrl: `${base}400.jpg`, pageUrl: page,
      refreshSec: interval && interval > 0 && interval <= 86_400 ? interval : 1800, license: FOTOWEBCAM_TERMS, analysisAllowed: false,
      sourceId: 'foto-webcam', imageAt: modtime ? modtime * 1000 : undefined, providerOffline: c.offline === true, fetchedAt,
      direction: num(c.direction), width: 720, height: 405,
      display: { noCrop: true, aspect: 16 / 9, clickTo: page, credit: 'www.foto-webcam.eu', creditUrl: page },
    });
  }
  if (body.cams.length && !out.length) throw new Error('keine Kamera mit Koordinaten und Bild');
  return out;
}

/* ── Statens vegvesen (Norwegen) ──────────────────────────────────────── */
export const VEGVESEN_ATTRIBUTION = 'Inneholder data under norsk lisens for offentlige data (NLOD) tilgjengeliggjort av Statens vegvesen';
export function parseVegvesen(body: any, fetchedAt: number): Camera[] {
  if (!Array.isArray(body?.features)) throw new Error('Kameraliste fehlt');
  const out: Camera[] = [];
  for (const f of body.features) {
    const p = f?.properties ?? {};
    const [lon, lat] = (f?.geometry?.coordinates ?? []).map(num);
    const cid = typeof p.CAMERA_ID === 'string' && /^[\w-]{1,40}$/.test(p.CAMERA_ID) ? p.CAMERA_ID : null;
    const url = hostUrl(p.STILL_IMAGE_URL, 'kamera.atlas.vegvesen.no', '/api/images/');
    if (!cid || !url || !coordOk(lat, lon)) continue;
    const where = typeof p.DESCRIPTION === 'string' ? p.DESCRIPTION.trim() : cid;
    const toward = typeof p.ORIENTATION_DESCRIPTION === 'string' && p.ORIENTATION_DESCRIPTION.trim() ? ` → ${p.ORIENTATION_DESCRIPTION.trim()}` : '';
    const road = typeof p.ROAD_NUMBER === 'string' && p.ROAD_NUMBER ? `${p.ROAD_NUMBER} ` : '';
    out.push({
      id: `no-${cid}`, name: `${road}${where}${toward}`, country: 'NO', lat: lat!, lon: lon!, operator: 'Statens vegvesen', kind: 'still', embed: 'image',
      url, pageUrl: 'https://www.vegvesen.no/trafikk/', refreshSec: 600, license: `NLOD 2.0 – ${VEGVESEN_ATTRIBUTION}`, analysisAllowed: true,
      sourceId: 'vegvesen-cams', timeZone: 'Europe/Oslo', fetchedAt,
      providerOffline: typeof p.STATUS_STILL_IMAGE_AVAILABILITY === 'string' && /unavailable/i.test(p.STATUS_STILL_IMAGE_AVAILABILITY),
    });
  }
  if (body.features.length && !out.length) throw new Error('keine Kamera mit Koordinaten und Bild');
  return out;
}

/* ── Vegagerðin (Island) ──────────────────────────────────────────────── */
export const VEGAGERDIN_LICENSE = 'CC BY 4.0 – Icelandic Road and Coastal Administration (Vegagerðin), Vefmyndavélar';
export function parseVegagerdin(body: any, fetchedAt: number): Camera[] {
  if (!Array.isArray(body)) throw new Error('Kameraliste fehlt');
  const stations = new Map<string, Camera>();
  for (const r of body) {
    const lat = num(r?.Breidd);
    const lon = num(r?.Lengd);
    const url = hostUrl(r?.Slod, 'www.vegagerdin.is', '/vgdata/vefmyndavelar/');
    const nr = num(r?.Maelist_nr);
    const name = typeof r?.Myndavel === 'string' ? r.Myndavel.trim() : '';
    if (!url || nr == null || !name || !coordOk(lat, lon)) continue;
    const key = `is-${nr}-${slug(name)}`;
    const file = url.split('/').pop()!.replace(/\.jpe?g$/i, '');
    const preset = { id: file, url, label: typeof r.Skyring === 'string' ? r.Skyring : undefined };
    const have = stations.get(key);
    if (have) { have.presets!.push(preset); continue; }
    stations.set(key, {
      id: key, name: r.Vegheiti ? `${name} (${r.Vegheiti})` : name, country: 'IS', lat: lat!, lon: lon!, operator: 'Vegagerðin', kind: 'still', embed: 'image',
      url, presets: [preset], pageUrl: 'https://umferdin.is/', refreshSec: 600, license: VEGAGERDIN_LICENSE, analysisAllowed: true,
      sourceId: 'vegagerdin-cams', timeZone: 'Atlantic/Reykjavik', fetchedAt,
    });
  }
  if (body.length && !stations.size) throw new Error('keine Kamera mit Koordinaten und Bild');
  return [...stations.values()];
}

/* ── CITA (Luxemburg) ─────────────────────────────────────────────────── */
export const CITA_LICENSE = 'CITA (Administration des ponts et chaussées): Kameraliste CC0 (data.public.lu), Webcams laut FAQ ohne Einschränkung einbindbar';
export function parseCita(kml: string, fetchedAt: number): Camera[] {
  if (typeof kml !== 'string' || !kml.includes('<kml')) throw new Error('kein KML');
  const marks = findAll(parseXml(kml), 'Placemark');
  const out: Camera[] = [];
  for (const m of marks) {
    const n = /^camera_(\d{1,4})$/.exec(m.attrs.id ?? '')?.[1];
    const coords = findAll(m, 'coordinates')[0];
    const [lon, lat] = (coords ? textOf(coords) : '').split(',').map(num);
    if (!n || !coordOk(lat, lon)) continue;
    const nameNode = child(m, 'name');
    out.push({
      id: `lu-${n}`, name: nameNode ? textOf(nameNode) : `Kamera ${n}`, country: 'LU', lat: lat!, lon: lon!, operator: 'CITA', kind: 'still', embed: 'image',
      url: `https://www.cita.lu/info_trafic/cameras/images/cccam_${n}.jpg`, pageUrl: 'https://www.cita.lu/', refreshSec: 300, license: CITA_LICENSE,
      analysisAllowed: true, sourceId: 'cita-cams', timeZone: 'Europe/Luxembourg', fetchedAt,
    });
  }
  if (marks.length && !out.length) throw new Error('keine Kamera mit Koordinaten');
  return out;
}

/* ── Servei Català de Trànsit (Katalonien) ────────────────────────────── */
export const SCT_LICENSE = "Llicència oberta d'ús d'informació – Catalunya (Servei Català de Trànsit); gilt nicht für einzelne Bildinhalte";
export function parseSct(xml: string, fetchedAt: number): Camera[] {
  if (typeof xml !== 'string' || !xml.includes('FeatureCollection')) throw new Error('kein WFS-Ergebnis');
  const items = findAll(parseXml(xml), 'cameres');
  const out: Camera[] = [];
  for (const c of items) {
    const get = (k: string) => { const node = child(c, k); return node ? textOf(node) : ''; };
    const coords = findAll(c, 'coordinates')[0];
    const [lon, lat] = (coords ? textOf(coords) : '').split(',').map(num);
    const url = hostUrl(get('link'), 'mct.gencat.cat', '/mct2bo/', true);
    const cam = url ? new URL(url).searchParams.get('sctidcam')?.replace(/\.\w+$/, '') : undefined;
    if (!url || !cam || !/^[\w-]{1,30}$/.test(cam) || !coordOk(lat, lon)) continue;
    const town = get('municipi');
    const font = get('font');
    out.push({
      id: `sct-${cam}`, name: `${get('carretera')} km ${get('pk')}${town ? ` – ${titleCase(town)}` : ''}`.trim(), city: town ? titleCase(town) : undefined,
      country: 'ES', lat: lat!, lon: lon!, operator: !font || font === 'SCT' ? 'Servei Català de Trànsit' : font, kind: 'still', embed: 'image', url,
      pageUrl: 'https://transit.gencat.cat/', refreshSec: 300, license: SCT_LICENSE, analysisAllowed: false, sourceId: 'sct-cams', timeZone: 'Europe/Madrid', fetchedAt,
    });
  }
  if (items.length && !out.length) throw new Error('keine Kamera mit Koordinaten und Bild');
  return out;
}

/* ── DGT (Spanien) ────────────────────────────────────────────────────── */
export const DGT_LICENSE = 'CC BY – Dirección General de Tráfico (DGT), Punto de Acceso Nacional';
const tag = (block: string, name: string): string | undefined =>
  new RegExp(`<(?:[\\w-]+:)?${name}>([^<]*)</(?:[\\w-]+:)?${name}>`).exec(block)?.[1]?.trim();
/** DATEX II v3.7 der DGT, rund 3,7 MB: mit Mustern statt Baum gelesen, Namensraumpräfixe beliebig */
export function parseDgt(xml: string, fetchedAt: number): Camera[] {
  if (typeof xml !== 'string' || !/<(?:[\w-]+:)?payload\b/.test(xml)) throw new Error('kein DATEX-II-Dokument');
  const out: Camera[] = [];
  const devices = xml.split(/<(?:[\w-]+:)?device\b/).slice(1);
  for (const block of devices) {
    const id = /^[^>]*\bid="(\d{1,12})"/.exec(block)?.[1];
    if (!id || (tag(block, 'typeOfDevice') ?? 'camera') !== 'camera') continue;
    const lat = num(tag(block, 'latitude'));
    const lon = num(tag(block, 'longitude'));
    const url = hostUrl(tag(block, 'deviceUrl'), 'etraffic.dgt.es', '/camarasEtraffic/');
    if (!url || !coordOk(lat, lon)) continue;
    const road = tag(block, 'roadName') ?? '';
    const kp = tag(block, 'kilometerPoint');
    const dest = tag(block, 'roadDestination');
    const province = tag(block, 'province');
    out.push({
      id: `es-${id}`, name: `${road}${kp ? ` km ${kp}` : ''}${dest ? ` → ${titleCase(dest)}` : ''}`.trim() || `Kamera ${id}`,
      city: province ? titleCase(province) : undefined, country: 'ES', lat: lat!, lon: lon!, operator: 'Dirección General de Tráfico', kind: 'still',
      embed: 'image', url, pageUrl: 'https://infocar.dgt.es/etraffic/', refreshSec: 600, license: DGT_LICENSE, analysisAllowed: true, sourceId: 'dgt-cams',
      timeZone: lon! < -13 ? 'Atlantic/Canary' : 'Europe/Madrid', fetchedAt,
    });
  }
  if (devices.length && !out.length) throw new Error('keine Kamera mit Koordinaten und Bild');
  return out;
}

/* ── Brennerautobahn A22 über den Open Data Hub ───────────────────────── */
export const A22_LICENSE = 'Kameraliste CC0 über den Open Data Hub (Rechteinhaber Autostrada del Brennero); Bilder © Autostrada del Brennero S.p.A.';
export function parseA22(body: any, fetchedAt: number): Camera[] {
  if (!Array.isArray(body?.Items)) throw new Error('Kameraliste fehlt');
  const out: Camera[] = [];
  for (const w of body.Items) {
    const lic = w?.LicenseInfo ?? {};
    // nur, was der Rechteinhaber offen freigegeben hat
    if (w?.Active === false || lic.ClosedData !== false || lic.License !== 'CC0') continue;
    const gps = (Array.isArray(w.GpsInfo) ? w.GpsInfo[0] : undefined) ?? w.GpsPoints?.position;
    const lat = num(gps?.Latitude);
    const lon = num(gps?.Longitude);
    const url = hostUrl(w.Webcamurl, 'www.autobrennero.it', '/WebCamImg/');
    const id = typeof w.Id === 'string' && /^[\w-]{1,40}$/.test(w.Id) ? w.Id : null;
    if (!id || !url || !coordOk(lat, lon)) continue;
    const it = w.Detail?.it ?? {};
    out.push({
      id: `a22-${id}`, name: `A22 ${it.Title ?? w.Shortname ?? id}${it.BaseText ? ` – ${it.BaseText}` : ''}`, country: 'IT', lat: lat!, lon: lon!,
      operator: 'Autostrada del Brennero', kind: 'still', embed: 'image', url, pageUrl: 'https://www.autobrennero.it/', refreshSec: 600, license: A22_LICENSE,
      analysisAllowed: false, sourceId: 'a22-cams', timeZone: 'Europe/Rome', fetchedAt,
    });
  }
  if (body.Items.length && !out.length) throw new Error('keine freigegebene Kamera mit Koordinaten und Bild');
  return out;
}

/* ── DriveBC (British Columbia) ───────────────────────────────────────── */
export const DRIVEBC_ATTRIBUTION = 'DriveBC. Contains information licensed under the Open Government Licence – British Columbia';
export function parseDriveBc(body: any, fetchedAt: number): Camera[] {
  if (!Array.isArray(body)) throw new Error('Kameraliste fehlt');
  const out: Camera[] = [];
  for (const w of body) {
    const id = num(w?.id);
    const [lon, lat] = (w?.location?.coordinates ?? []).map(num);
    const display = typeof w?.links?.imageDisplay === 'string' ? w.links.imageDisplay : '';
    if (id == null || !Number.isInteger(id) || w.should_appear === false || !/^\/images\/\d+\.jpg(\?|$)/.test(display) || !coordOk(lat, lon)) continue;
    const stamp = num(new URLSearchParams(display.split('?')[1] ?? '').get('t'));
    const hwy = typeof w.highway_display === 'string' && w.highway_display ? `Hwy ${w.highway_display}: ` : '';
    out.push({
      id: `bc-${id}`, name: `${hwy}${w.name ?? id}`, country: 'CA', lat: lat!, lon: lon!, operator: 'DriveBC (Province of British Columbia)', kind: 'still',
      embed: 'image', url: `https://www.drivebc.ca/images/${id}.jpg`, pageUrl: 'https://www.drivebc.ca/', refreshSec: 600,
      license: `Open Government Licence – British Columbia. ${DRIVEBC_ATTRIBUTION}`, analysisAllowed: true, sourceId: 'drivebc-cams',
      // Sekunden seit 1970 im Parameter t der Bildadresse; plausibel erst ab 2020
      imageAt: stamp && stamp > 1_577_836_800 ? stamp * 1000 : undefined, providerOffline: w.is_on === false, direction: compass(w.orientation), fetchedAt,
    });
  }
  if (body.length && !out.length) throw new Error('keine Kamera mit Koordinaten und Bild');
  return out;
}

/* ── City of Calgary ──────────────────────────────────────────────────── */
export const CALGARY_LICENSE = 'Open Government Licence – City of Calgary (Open Calgary, Datensatz Traffic Cameras)';
export function parseCalgary(body: any, fetchedAt: number): Camera[] {
  if (!Array.isArray(body)) throw new Error('Kameraliste fehlt');
  const out: Camera[] = [];
  for (const r of body) {
    const url = hostUrl(r?.camera_url?.url, 'trafficcam.calgary.ca', '/');
    const n = url ? /\/loc(\d{1,5})\.jpg$/i.exec(url)?.[1] : undefined;
    const [lon, lat] = (r?.point?.coordinates ?? []).map(num);
    if (!url || !n || !coordOk(lat, lon)) continue;
    out.push({
      id: `yyc-${n}`, name: String(r.camera_location ?? `Camera ${n}`), city: 'Calgary', country: 'CA', lat: lat!, lon: lon!, operator: 'The City of Calgary',
      kind: 'still', embed: 'image', url, pageUrl: 'https://www.calgary.ca/roads/traffic/cameras.html', refreshSec: 300, license: CALGARY_LICENSE,
      analysisAllowed: false, sourceId: 'calgary-cams', timeZone: 'America/Edmonton', fetchedAt,
    });
  }
  if (body.length && !out.length) throw new Error('keine Kamera mit Koordinaten und Bild');
  return out;
}

/* ── City of Toronto ──────────────────────────────────────────────────── */
export const TORONTO_ATTRIBUTION = 'Contains information licensed under the Open Government Licence – Toronto';
export function parseToronto(body: any, fetchedAt: number): Camera[] {
  if (!Array.isArray(body?.fields) || !Array.isArray(body?.records)) throw new Error('Kameraliste fehlt');
  const col = new Map<string, number>(body.fields.map((f: any, i: number) => [String(f?.id), i]));
  const at = (r: any[], k: string) => (col.has(k) ? r[col.get(k)!] : undefined);
  const out: Camera[] = [];
  for (const r of body.records) {
    if (!Array.isArray(r)) continue;
    const url = hostUrl(at(r, 'IMAGEURL'), 'opendata.toronto.ca', '/transportation/tmc/rescucameraimages/CameraImages/', true);
    const rec = num(at(r, 'REC_ID'));
    let lon: number | undefined;
    let lat: number | undefined;
    try { [lon, lat] = (JSON.parse(String(at(r, 'geometry'))).coordinates ?? []).map(num); } catch { /* ohne Ort verworfen */ }
    if (!url || rec == null || !coordOk(lat, lon)) continue;
    const main = String(at(r, 'MAINROAD') ?? '').trim();
    const cross = String(at(r, 'CROSSROAD') ?? '').trim();
    out.push({
      id: `yyz-${rec}`, name: titleCase([main, cross].filter(Boolean).join(' / ') || `Camera ${rec}`), city: 'Toronto', country: 'CA', lat: lat!, lon: lon!,
      operator: 'City of Toronto', kind: 'still', embed: 'image', url, pageUrl: 'https://www.toronto.ca/services-payments/streets-parking-transportation/traffic-management/traffic-cameras/',
      refreshSec: 300, license: `Open Government Licence – Toronto. ${TORONTO_ATTRIBUTION}`, analysisAllowed: true, sourceId: 'toronto-cams',
      timeZone: 'America/Toronto', fetchedAt,
    });
  }
  if (body.records.length && !out.length) throw new Error('keine Kamera mit Koordinaten und Bild');
  return out;
}

/* ── Caltrans (Kalifornien), alle zwölf Bezirke ───────────────────────── */
export const CALTRANS_LICENSE = 'Caltrans CCTV, öffentliche Verkehrsdaten ohne ausdrückliche offene Lizenz';
export function parseCaltrans(body: any, fetchedAt: number): Camera[] {
  if (!Array.isArray(body?.data)) throw new Error('Kameraliste fehlt');
  const out: Camera[] = [];
  for (const row of body.data) {
    const c = row?.cctv ?? {};
    const loc = c.location ?? {};
    const lat = num(loc.latitude);
    const lon = num(loc.longitude);
    const img = c.imageData ?? {};
    const still = hostUrl(img.static?.currentImageURL, 'cwwp2.dot.ca.gov', '/data/');
    const stream = hostUrl(img.streamingVideoURL, 'wzmedia.dot.ca.gov', '/');
    const streamName = stream ? /\/([\w.-]+)\.stream\/playlist\.m3u8$/.exec(stream)?.[1] : undefined;
    const district = num(loc.district);
    if ((!still && !streamName) || !coordOk(lat, lon)) continue;
    const minutes = num(img.static?.currentImageUpdateFrequency);
    out.push({
      id: streamName ? `ct-${streamName}` : `ct-d${district ?? 0}-${String(c.index ?? '').replace(/\W/g, '')}`,
      name: String(loc.locationName ?? '').trim() || 'Caltrans CCTV', city: typeof loc.nearbyPlace === 'string' && loc.nearbyPlace ? loc.nearbyPlace : undefined,
      country: 'US', lat: lat!, lon: lon!, operator: 'Caltrans', kind: streamName ? 'live' : 'still', embed: streamName ? 'hls' : 'image',
      url: streamName ? stream : still, stillUrl: streamName ? still : undefined, pageUrl: 'https://cwwp2.dot.ca.gov/vm/streamlist.htm',
      refreshSec: streamName ? 0 : minutes && minutes > 0 ? minutes * 60 : 300, license: CALTRANS_LICENSE, analysisAllowed: false, sourceId: 'caltrans-cctv',
      timeZone: 'America/Los_Angeles', providerOffline: c.inService === 'false', direction: compass(loc.direction), fetchedAt,
    });
  }
  return out;
}

/* ── WSDOT (Washington) ───────────────────────────────────────────────── */
export const WSDOT_LICENSE = 'WSDOT Travel Center: öffentliche Verkehrsinformation ohne offene Lizenz (Travel information disclaimer)';
export function parseWsdot(body: any, fetchedAt: number): Camera[] {
  const items = body?.cameras?.items;
  if (!Array.isArray(items)) throw new Error('Kameraliste fehlt');
  const out: Camera[] = [];
  for (const w of items) {
    const id = num(w?.id);
    const lat = num(w?.lat);
    const lon = num(w?.lon);
    const url = hostUrl(w?.url, 'images.wsdot.wa.gov', '/');
    if (id == null || !url || !coordOk(lat, lon)) continue;
    out.push({
      id: `wa-${id}`, name: w.roadName && w.roadName !== 'Airports' ? `${w.roadName}: ${w.title ?? id}` : String(w.title ?? id), country: 'US', lat: lat!, lon: lon!,
      operator: 'Washington State DOT', kind: 'still', embed: 'image', url, pageUrl: 'https://wsdot.com/travel/real-time/map/', refreshSec: 300,
      license: WSDOT_LICENSE, analysisAllowed: false, sourceId: 'wsdot-cams', timeZone: 'America/Los_Angeles', direction: compass(w.direction), fetchedAt,
    });
  }
  if (items.length && !out.length) throw new Error('keine Kamera mit Koordinaten und Bild');
  return out;
}

/* ── Illinois DOT (Gateway Traveler Information System) ───────────────── */
export const IDOT_LICENSE = 'CC BY-SA 2.0 – Illinois Department of Transportation (Gateway Traveler Information System)';
export function parseIdot(body: any, fetchedAt: number): Camera[] {
  if (!Array.isArray(body?.features)) throw new Error('Kameraliste fehlt');
  const out: Camera[] = [];
  for (const f of body.features) {
    const a = f?.attributes ?? {};
    const lat = num(f?.geometry?.y);
    const lon = num(f?.geometry?.x);
    const url = hostUrl(a.SnapShot, 'cctv.travelmidwest.com', '/snapshots/');
    const page = hostUrl(a.ImgPath, 'travelmidwest.com', '/showCamera');
    if (!url || !coordOk(lat, lon)) continue;
    const q = page ? new URL(page).searchParams : null;
    const camId = q?.get('id');
    const dir = q?.get('direction') ?? '';
    const key = camId && /^[\w-]{1,40}$/.test(camId) ? `${camId}${/^[A-Z]{1,2}$/.test(dir) ? `-${dir}` : ''}` : `oid-${num(a.OBJECTID) ?? 0}`;
    const age = num(a.AgeInMinutes);
    const direction = compass(a.CameraDirection);
    out.push({
      id: `il-${key}`, name: `${String(a.CameraLocation ?? key).trim()}${direction != null ? ` (${a.CameraDirection})` : ''}`, country: 'US', lat: lat!, lon: lon!,
      operator: 'Illinois DOT', kind: 'still', embed: 'image', url, pageUrl: page ?? 'https://travelmidwest.com/', refreshSec: 300, license: IDOT_LICENSE,
      analysisAllowed: true, sourceId: 'idot-cams', timeZone: 'America/Chicago', imageAt: age != null && age >= 0 ? fetchedAt - age * 60_000 : undefined,
      direction, fetchedAt,
    });
  }
  return out;
}

/* ── USGS HIVIS (Pegelkameras, USA) ───────────────────────────────────── */
export const USGS_LICENSE = 'U.S. Public Domain – U.S. Geological Survey (HIVIS / NIMS)';
/** Dateiname des neuesten Bildes laut NIMS-Dokumentation: `<camId>___<YYYY-MM-DDThh-mm-ssZ>.jpg` */
export function usgsImageName(camId: string, newest: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z$/.exec(newest);
  return m ? `${camId}___${m[1]}T${m[2]}-${m[3]}-${m[4]}Z.jpg` : null;
}
export function parseUsgs(body: any, fetchedAt: number): Camera[] {
  if (!Array.isArray(body)) throw new Error('Kameraliste fehlt');
  const out: Camera[] = [];
  for (const c of body) {
    const camId = typeof c?.camId === 'string' && /^[\w-]{1,120}$/.test(c.camId) ? c.camId : null;
    const lat = num(c?.lat);
    const lon = num(c?.lng);
    const dir = hostUrl(c?.smallDir, 'usgs-nims-images.s3.amazonaws.com', '/720/');
    const file = camId && typeof c.newestImageDT === 'string' ? usgsImageName(camId, c.newestImageDT) : null;
    if (!camId || c.hideCam || !dir || !file || !coordOk(lat, lon)) continue;
    const every = num(c.ingest?.intr);
    out.push({
      id: `usgs-${camId}`, name: String(c.camName ?? camId), country: 'US', lat: lat!, lon: lon!, operator: 'U.S. Geological Survey', kind: 'still', embed: 'image',
      url: `${dir.replace(/\/?$/, '/')}${file}`, pageUrl: 'https://apps.usgs.gov/hivis/', refreshSec: every && every > 0 && every <= 1440 ? every * 60 : 900,
      license: USGS_LICENSE, analysisAllowed: true, sourceId: 'usgs-hivis', timeZone: typeof c.tz === 'string' && /^[\w/+-]{3,40}$/.test(c.tz) ? c.tz : undefined,
      imageAt: time(c.newestImageDT), fetchedAt,
    });
  }
  if (body.length && !out.length) throw new Error('keine Kamera mit Koordinaten und Bild');
  return out;
}
