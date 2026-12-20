/** Erdbeben (USGS), Vulkane (Smithsonian GVP) und Tsunamimeldungen (NOAA). */
import { tr } from '@/core/i18n';
import { fetchSource } from '@/core/source';
import type { GeoItem, Severity, SourceDef } from '@/core/types';
import { child, features, num, plain, text, utc, xml } from './nature-util';

/* ── USGS ─────────────────────────────────────────────────────────────── */
const USGS = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary';
const PAGER: Record<string, Severity> = { green: 1, yellow: 2, orange: 3, red: 4 };
/** Höchster Wert aus Stärke und PAGER-Schadensstufe */
function quakeSeverity(mag: number | undefined, alert: unknown): Severity {
  const m = mag ?? 0;
  return Math.max(m >= 7 ? 4 : m >= 6 ? 3 : m >= 4.5 ? 2 : m >= 2.5 ? 1 : 0, PAGER[String(alert)] ?? 0) as Severity;
}

export function parseUsgs(body: unknown, fetchedAt: number): GeoItem[] {
  return features(body).flatMap((f) => {
    const p = f.properties;
    const c = f.geometry?.type === 'Point' ? f.geometry.coordinates : null;
    if (!c || !f.id || p.status === 'deleted') return [];
    const mag = num(p.mag);
    return [{
      id: `usgs:${f.id}`, layerId: 'earthquakes', lat: c[1], lon: c[0],
      title: text(p.title) ?? text(p.place) ?? tr('Erdbeben', 'Earthquake'),
      summary: [num(c[2]) != null ? tr(`Tiefe ${c[2].toFixed(1)} km`, `Depth ${c[2].toFixed(1)} km`) : null,
        p.tsunami ? tr('Tsunami-Hinweis beim NOAA prüfen', 'Check NOAA for tsunami information') : null].filter(Boolean).join(' · ') || undefined,
      severity: quakeSeverity(mag, p.alert), status: text(p.status), category: text(p.type) ?? 'earthquake',
      eventTime: num(p.time), publishedAt: num(p.updated), fetchedAt, url: text(p.url), region: text(p.place),
      sourceId: 'usgs', sourceName: 'USGS', value: mag, unit: mag == null ? undefined : 'M',
      props: { magType: p.magType, depthKm: num(c[2]), felt: p.felt, alert: p.alert, tsunami: p.tsunami, sig: p.sig, net: p.net },
    }];
  });
}
export const loadUsgs = async (signal?: AbortSignal, feed = 'all_day') =>
  (await fetchSource('usgs', { url: `${USGS}/${feed}.geojson`, expect: 'json', signal, validate: (b, m) => parseUsgs(b, m.fetchedAt) })).data;

/* ── Smithsonian GVP ──────────────────────────────────────────────────── */
export function parseGvp(body: string, fetchedAt: number): GeoItem[] {
  return [...xml(body, 'rss').getElementsByTagName('item')].flatMap((el) => {
    const [lat, lon] = (child(el, 'point') ?? '').split(/\s+/).map(num);
    const raw = child(el, 'title');
    if (lat == null || lon == null || !raw) return [];
    // „Pelorus Reef (Tonga) - Report for 26 November-2 December 2026 - New Eruptive Activity"
    const [name, report, activity] = raw.split(/\s+-\s+/);
    const fresh = /^new/i.test(activity ?? '');
    return [{
      id: `gvp:${name}`, layerId: 'volcanoes', lat, lon, title: name, summary: plain(child(el, 'description'))?.slice(0, 1200),
      severity: (fresh ? 3 : 2) as Severity, status: activity, category: 'volcano', publishedAt: utc(child(el, 'pubDate')), fetchedAt,
      region: /\(([^)]+)\)\s*$/.exec(name)?.[1], url: child(el, 'link'), sourceId: 'gvp', sourceName: 'Smithsonian GVP', props: { report },
    }];
  });
}
export const loadGvp = async (signal?: AbortSignal) =>
  (await fetchSource('gvp', { url: 'https://volcano.si.edu/news/WeeklyVolcanoRSS.xml', expect: 'xml', signal, validate: (b, m) => parseGvp(b, m.fetchedAt) })).data;

/* ── NOAA Tsunami ─────────────────────────────────────────────────────── */
const TSUNAMI: Record<string, Severity> = { warning: 4, advisory: 3, watch: 3, threat: 4, information: 1 };
export function parseTsunami(body: string, fetchedAt: number, center: string): GeoItem[] {
  const feed = xml(body, 'feed');
  return [...feed.getElementsByTagName('entry')].flatMap((el) => {
    const lat = num(child(el, 'lat')), lon = num(child(el, 'long')), id = child(el, 'id');
    if (lat == null || lon == null || !id) return [];
    const summary = [...el.children].find((c) => c.localName === 'summary');
    // Zeilenumbrüche stehen dort nur als <br/>, textContent allein würde Wörter zusammenkleben
    const body = plain(summary && new XMLSerializer().serializeToString(summary))?.replace(/\s+/g, ' ') ?? '';
    const category = /Category:\s*([A-Za-z]+)/.exec(body)?.[1]?.toLowerCase();
    const at = utc(child(el, 'updated'));
    return [{
      id: `noaa-tsunami:${id}`, layerId: 'tsunami-warnings', lat, lon,
      title: `${child(feed.documentElement, 'title')?.replace(/\s+/g, ' ') ?? 'Tsunami'}: ${child(el, 'title') ?? ''}`.trim(),
      // Unbekannte Kategorien nicht verharmlosen
      summary: body.slice(0, 900) || undefined, severity: TSUNAMI[category ?? ''] ?? 2, status: category, category: category ?? 'unknown',
      publishedAt: at, fetchedAt, region: child(el, 'title'), sourceId: 'noaa-tsunami', sourceName: `NOAA ${center}`,
      url: [...(summary?.getElementsByTagName('*') ?? [])].find((a) => a.localName === 'a')?.getAttribute('href') ?? 'https://www.tsunami.gov/',
      props: { magnitude: /Magnitude:\s*([\d.]+)/.exec(body)?.[1], center },
    }];
  });
}
export async function loadTsunami(signal?: AbortSignal): Promise<GeoItem[]> {
  const get = async (file: string, center: string) =>
    (await fetchSource('noaa-tsunami', { url: `https://www.tsunami.gov/events/xml/${file}`, expect: 'xml', signal, validate: (b, m) => parseTsunami(b, m.fetchedAt, center) })).data;
  // Fehlt eine der beiden Zentralen, wäre „keine Warnung" eine falsche Aussage: Fehler durchreichen
  return (await Promise.all([get('PAAQAtom.xml', 'NTWC'), get('PHEBAtom.xml', 'PTWC')])).flat();
}

const result = (items: unknown[]) => ({ ok: true, count: items.length, message: tr(`${items.length} Objekte empfangen`, `${items.length} objects received`) });

export default [
  {
    id: 'usgs', name: 'USGS Earthquake Hazards Program', publisher: 'U.S. Geological Survey', category: 'nature', access: 'free',
    purpose: { de: 'Erdbeben weltweit', en: 'Earthquakes worldwide' },
    homepage: 'https://earthquake.usgs.gov/', docsUrl: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php',
    license: 'Public Domain (US Government)', attribution: 'USGS', intervalSec: 120, minIntervalSec: 60,
    test: async () => result(await loadUsgs()),
  },
  {
    id: 'gvp', name: 'Global Volcanism Program', publisher: 'Smithsonian Institution / USGS', category: 'nature', access: 'free',
    purpose: { de: 'Wöchentlicher Bericht zur Vulkanaktivität', en: 'Weekly volcanic activity report' },
    homepage: 'https://volcano.si.edu/reports_weekly.cfm', license: 'Frei mit Quellenangabe',
    attribution: 'Global Volcanism Program, Smithsonian Institution', intervalSec: 21_600, minIntervalSec: 3600,
    test: async () => result(await loadGvp()),
  },
  {
    id: 'noaa-tsunami', name: 'NOAA Tsunami Warning Centers', publisher: 'NOAA / National Weather Service', category: 'nature', access: 'free',
    purpose: { de: 'Amtliche Tsunamimeldungen für Pazifik und Nordamerika', en: 'Official tsunami messages for the Pacific and North America' },
    homepage: 'https://www.tsunami.gov/', license: 'Public Domain (US Government)', attribution: 'NOAA/NWS Tsunami Warning Centers',
    intervalSec: 300, minIntervalSec: 60,
    test: async () => result(await loadTsunami()),
  },
] satisfies SourceDef[];
