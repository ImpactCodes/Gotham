/**
 * Weltradio: Einträge von Radio Browser prüfen und ordnen.
 *
 * Teile sind aus God's Eye View (MIT, Copyright (c) 2026 Bilawal Sidhu) übernommen und umgeschrieben, siehe
 * THIRD_PARTY_NOTICES.md: die Aufnahmeregeln eines Eintrags (`normalizeRadioBrowserStation` in src/sources/radioBrowser.js),
 * die Rubriken nach Schlagwörtern (`CATEGORY_MATCHERS`, `MUSIC_GENRES` in src/layers/radio/policy.js und categories.js),
 * die Auswahl aus breiter Abfrage und Fachabfragen (server/providers/radio/catalog.js) und die Reihenfolge nach Entfernung
 * (src/layers/radio/queries.js).
 */
import type { BBox } from '@/core/types';
import type { RadioCategory, RadioStation, RadioStats } from './types';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Was eine MediaSource in WebView2 als einfachen Bytestrom annimmt (audio/mpeg, audio/aac); dieselbe Regel steht in radio.rs */
const CODEC = /^(?:MP3|AAC(?:\+|-LC|-HE)?|HE-AAC)$/i;

/** Text ohne Steuerzeichen und doppelte Leerzeichen, höchstens `max` Zeichen */
export function cleanText(value: unknown, max: number): string {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

/** Schlagwort in Kleinbuchstaben, „hip-hop" und „hip_hop" wie „hip hop" */
export const normalizeTag = (value: unknown): string => cleanText(String(value ?? '').toLowerCase().replace(/[_-]+/g, ' '), 80);

const privateV4 = (h: string): boolean => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
};

/**
 * Kann der Kern diese Adresse abspielen? https, ohne Zugangsdaten, kein localhost und keine private Adresse.
 * Nur zum Ausblenden: Der Kern prüft selbst, auch jede Weiterleitung und die aufgelöste Adresse.
 */
export function playableUrl(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.length > 2000) return false;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return false; }
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (u.protocol !== 'https:' || u.username || u.password || !host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || privateV4(host)) return false;
  if (host.startsWith('[')) return !/^\[(?:::1?|f[cd]|fe[89ab]|::ffff:)/i.test(host);
  return true;
}

const homepageOf = (raw: unknown): string | null => {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 500) return null;
  try {
    const u = new URL(raw.trim());
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
};

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const timeOf = (v: unknown): number | null => {
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(v) ? v : `${v.replace(' ', 'T')}Z`);
  return Number.isFinite(t) ? t : null;
};

/* ── Rubriken ─────────────────────────────────────────────────────────── */
export const CATEGORY_MATCHERS: Record<Exclude<RadioCategory, 'music' | 'other'>, readonly string[]> = {
  news: ['news', 'current affairs', 'journalism', 'nachrichten', 'information', 'info'],
  talk: ['talk', 'spoken word', 'interview', 'podcast', 'wort'],
  weather: ['weather', 'emergency', 'noaa', 'wetter'],
  'public-safety': ['public safety', 'scanner', 'police', 'fire', 'ems', 'dispatch', 'emergency', 'polizei', 'feuerwehr'],
  'aviation-marine': ['aviation', 'air traffic', 'atc', 'airport', 'marine', 'maritime', 'coast guard'],
  'traffic-transit': ['traffic', 'transit', 'transport', 'rail', 'metro', 'verkehr'],
};
const MUSIC = ['music', 'musik', 'hits', 'songs', 'pop', 'rock', 'jazz', 'classical', 'klassik', 'dance', 'electronic', 'house', 'techno', 'trance',
  'hip hop', 'r&b', 'soul', 'funk', 'blues', 'country', 'folk', 'reggae', 'latin', 'metal', 'punk', 'indie', 'alternative', 'oldies', 'schlager',
  'ambient', 'chillout', 'lounge', 'christmas'];
/** Reihenfolge, nach der die erste Rubrik eines Senders (Kartenfarbe) gewählt wird */
export const CATEGORY_ORDER: readonly RadioCategory[] = ['news', 'public-safety', 'weather', 'aviation-marine', 'traffic-transit', 'talk', 'music', 'other'];

export const CATEGORY_LABEL: Record<RadioCategory, { de: string; en: string }> = {
  news: { de: 'Nachrichten', en: 'News' },
  talk: { de: 'Wort', en: 'Talk' },
  weather: { de: 'Wetter, Warnungen', en: 'Weather, warnings' },
  'public-safety': { de: 'Sicherheit, Funkscanner', en: 'Public safety, scanners' },
  'aviation-marine': { de: 'Luft- und Seefahrt', en: 'Aviation, marine' },
  'traffic-transit': { de: 'Verkehr', en: 'Traffic' },
  music: { de: 'Musik', en: 'Music' },
  other: { de: 'Sonstige', en: 'Other' },
};
/** Kartenfarbe je Rubrik (Palette aus tokens.css) */
export const CATEGORY_COLOR: Record<RadioCategory, string> = {
  news: 'var(--series-1)', talk: 'var(--series-2)', weather: 'var(--series-3)', 'public-safety': 'var(--series-6)',
  'aviation-marine': 'var(--series-4)', 'traffic-transit': 'var(--series-7)', music: 'var(--series-5)', other: 'var(--series-8)',
};

/** Ein Schlagwort passt, wenn es gleich ist oder das Suchwort als ganzes Wort enthält („world news", nicht „newsletter") */
const tagHas = (tags: readonly string[], needles: readonly string[]) =>
  needles.some((n) => tags.some((t) => t === n || ` ${t} `.includes(` ${n} `)));

export function categoriesOf(tags: readonly string[]): RadioCategory[] {
  const found = new Set<RadioCategory>();
  for (const [id, needles] of Object.entries(CATEGORY_MATCHERS) as [RadioCategory, readonly string[]][]) if (tagHas(tags, needles)) found.add(id);
  if (tagHas(tags, MUSIC)) found.add('music');
  if (!found.size) found.add('other');
  return CATEGORY_ORDER.filter((c) => found.has(c));
}

/* ── Einträge ─────────────────────────────────────────────────────────── */
/**
 * Ein Eintrag des Verzeichnisses als abspielbarer Sender, sonst null: ohne gültige UUID, Name oder Standort (auch 0/0),
 * als gestört markiert, HLS, anderer Codec als MP3/AAC oder ohne öffentliche https-Adresse.
 */
export function readStation(raw: any): RadioStation | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const uuid = cleanText(raw.stationuuid, 40).toLowerCase();
  const lat = num(raw.geo_lat);
  const lon = num(raw.geo_long);
  const codec = cleanText(raw.codec, 16).toUpperCase();
  if (!UUID_RE.test(uuid) || num(raw.lastcheckok) !== 1 || num(raw.hls) === 1 || !CODEC.test(codec)) return null;
  if (lat === null || lon === null || lat < -90 || lat > 90 || lon < -180 || lon > 180 || (lat === 0 && lon === 0)) return null;
  if (!playableUrl(raw.url_resolved || raw.url)) return null;
  const name = cleanText(raw.name, 140);
  if (!name) return null;
  const tags = [...new Set(String(raw.tags ?? '').split(',').map(normalizeTag).filter(Boolean))].slice(0, 24);
  const languages = String(raw.language ?? '').split(',').map((l) => cleanText(l, 40)).filter(Boolean).slice(0, 8);
  const bitrate = num(raw.bitrate);
  const code = cleanText(raw.countrycode, 2).toUpperCase();
  return {
    uuid, name, lat, lon, codec,
    bitrate: bitrate !== null && Number.isInteger(bitrate) && bitrate >= 8 && bitrate <= 1024 ? bitrate : null,
    homepage: homepageOf(raw.homepage),
    country: cleanText(raw.country, 80),
    countryCode: /^[A-Z]{2}$/.test(code) ? code : '',
    state: cleanText(raw.state, 80),
    tags, languages,
    clicks: Math.max(0, Math.min(10_000_000, Math.round(num(raw.clickcount) ?? 0))),
    votes: Math.max(0, Math.min(100_000_000, Math.round(num(raw.votes) ?? 0))),
    lastCheckOkAt: timeOf(raw.lastcheckoktime_iso8601) ?? timeOf(raw.lastcheckoktime),
    categories: categoriesOf(tags),
  };
}

/** Antwort von /json/stations/search. Wirft, wenn sie keine Liste ist; `rejected` zählt ausgeblendete Einträge. */
export function readStations(body: unknown): { stations: RadioStation[]; rejected: number } {
  if (!Array.isArray(body)) throw new Error('Senderliste ist keine Liste');
  const seen = new Set<string>();
  const stations: RadioStation[] = [];
  for (const raw of body) {
    const s = readStation(raw);
    if (s && !seen.has(s.uuid)) { seen.add(s.uuid); stations.push(s); }
  }
  return { stations, rejected: body.length - stations.length };
}

/** Antwort von /json/stats */
export function readStats(body: any): RadioStats {
  const stations = num(body?.stations);
  if (!body || typeof body !== 'object' || stations === null || stations < 0) throw new Error('Statistik ohne Senderzahl');
  return {
    stations, broken: Math.max(0, num(body.stations_broken) ?? 0), clicksLastHour: num(body.clicks_last_hour),
    software: typeof body.software_version === 'string' ? cleanText(body.software_version, 40) : null,
  };
}

/* ── Auswahl und Reihenfolge ──────────────────────────────────────────── */
const byClicks = (a: RadioStation, b: RadioStation) => b.clicks - a.clicks || a.name.localeCompare(b.name) || a.uuid.localeCompare(b.uuid);

/** Die beliebtesten `limit` Sender */
export const topByClicks = (stations: readonly RadioStation[], limit: number): RadioStation[] => [...stations].sort(byClicks).slice(0, Math.max(0, limit));

/** Weltweite Auswahl: je Fachabfrage (Nachrichten, Wetter …) zuerst die besten `seed`, dann nach Beliebtheit bis `limit`. */
export function mergeCatalog(broad: readonly RadioStation[], specials: readonly (readonly RadioStation[])[], limit: number, seed = 45): RadioStation[] {
  const out: RadioStation[] = [];
  const seen = new Set<string>();
  const take = (s: RadioStation) => {
    if (out.length >= limit || seen.has(s.uuid)) return;
    seen.add(s.uuid);
    out.push(s);
  };
  for (const list of specials) topByClicks(list, seed).forEach(take);
  topByClicks([...broad, ...specials.flat()], Number.MAX_SAFE_INTEGER).forEach(take);
  return out;
}

/** Liegt der Sender im Ausschnitt? Auch über die Datumsgrenze (West > Ost). */
export function inBbox(s: { lat: number; lon: number }, [w, so, e, n]: BBox): boolean {
  if (s.lat < so || s.lat > n) return false;
  return w <= e ? s.lon >= w && s.lon <= e : s.lon >= w || s.lon <= e;
}

export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Mitte eines Ausschnitts, auch über die Datumsgrenze */
export function centerOf([w, s, e, n]: BBox): { lat: number; lon: number } {
  const width = w <= e ? e - w : e + 360 - w;
  let lon = w + width / 2;
  if (lon > 180) lon -= 360;
  return { lat: (s + n) / 2, lon };
}

/** Für den Tuner: nächste Sender zuerst, bei gleicher Entfernung (dasselbe Funkhaus) die beliebteren */
export function rankByDistance(stations: readonly RadioStation[], center: { lat: number; lon: number }): RadioStation[] {
  return stations
    .map((s) => ({ s, d: Math.round(distanceKm(center, s) * 10) }))
    .sort((a, b) => a.d - b.d || byClicks(a.s, b.s))
    .map((x) => x.s);
}

/** Nachbar in der Tunerliste; ohne aktuellen Sender der erste bzw. letzte. Läuft am Ende im Kreis. */
export function stepIn(list: readonly RadioStation[], currentUuid: string | null | undefined, dir: 1 | -1): RadioStation | null {
  if (!list.length) return null;
  const i = currentUuid ? list.findIndex((s) => s.uuid === currentUuid) : -1;
  if (i < 0) return dir === 1 ? list[0] : list[list.length - 1];
  return list[(i + dir + list.length) % list.length];
}
