/**
 * Antworten auf `net.fetch` im Test. Die Oberfläche fragt Datenquellen nie selbst ab, sondern immer über den Kern (`net.fetch`).
 * Die Umleitung beantwortet diesen einen Befehl aus den geprüften Proben in `docs/research/samples` (Stand 17.12.2026);
 * alles ohne Probe bekommt den Netzfehler im Format des Kerns (`{ ok: false, error: { code: 'network', message } }`),
 * damit die ehrlichen Fehlerzustände sichtbar und prüfbar bleiben. Kein Test hängt vom echten Netz ab.
 */
import fs from 'node:fs';
import path from 'node:path';
import { SAMPLES } from './env.ts';

export interface SampleRule { match: RegExp; file: string }

const exact = (url: string) => new RegExp(`^${url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

/** Adressmuster → Probe. Reihenfolge zählt (erster Treffer). */
export const SAMPLE_RULES: SampleRule[] = [
  // Natur und Gefahren (Ebenen der Karte)
  { match: /earthquake\.usgs\.gov\/earthquakes\/feed\/v1\.0\/summary\/[^/]+\.geojson/, file: 'usgs_all_day.json' },
  { match: /gdacs\.org\/gdacsapi\/api\/events\/geteventlist/, file: 'gdacs_EVENTS4APP.json' },
  { match: /maps\.dwd\.de\/geoserver\/dwd\/ows.*Warnungen_Landkreise/, file: 'dwd_wfs_Warnungen_Landkreise.json' },
  { match: /pegelonline\.wsv\.de\/webservices\/rest-api\/v2\/stations\.json/, file: 'pegelonline_stations_includeTimeseries.json' },
  { match: /eonet\.gsfc\.nasa\.gov\/api\/v3\/events/, file: 'eonet_v3_events.json' },
  { match: /imis\.bfs\.de\/ogc\/opendata\/ows/, file: 'bfs_odl_1h_latest.json' },
  { match: /warnung\.bund\.de\/api31\/mowas\/mapData/, file: 'nina_mowas_mapData.json' },
  { match: /warnung\.bund\.de\/api31\/lhp\/mapData/, file: 'nina_lhp_mapData.json' },
  { match: /warnung\.bund\.de\/api31\/dwd\/mapData/, file: 'nina_dwd_mapData.json' },
  { match: /nhc\.noaa\.gov\/CurrentStorms\.json/, file: 'nhc_CurrentStorms.json' },
  // Webcams
  { match: /api\.tfl\.gov\.uk\/Place\/Type\/JamCam/i, file: 'tfl_jamcams.json' },
  { match: /digitraffic\.fi\/api\/weathercam\/v1\/stations/, file: 'digitraffic_weathercam_stations.json' },
  // Nachrichten: genau die Feeds, von denen am 17.12. eine Probe abgerufen wurde (Adressen aus feeds.data.json)
  { match: exact('https://www.tagesschau.de/inland/index~rss2.xml'), file: 'feed_tagesschau_inland.xml' },
  { match: exact('https://www.tagesschau.de/inland/regional/schleswigholstein/index~rss2.xml'), file: 'feed_tagesschau_sh.xml' },
  { match: exact('https://www.ndr.de/nachrichten/schleswig-holstein/index-rss.xml'), file: 'feed_ndr_sh_rdf.xml' },
  { match: exact('https://www.presseportal.de/rss/polizei/laender/11.rss2'), file: 'feed_presseportal_polizei_sh.xml' },
  { match: exact('https://www.zdf.de/rss/zdf/nachrichten'), file: 'feed_zdfheute.xml' },
  { match: exact('https://www.deutschlandfunk.de/nachrichten-100.rss'), file: 'feed_dlf.xml' },
  { match: exact('https://rss.dw.com/xml/rss-en-top'), file: 'feed_dw_en_top.xml' },
  { match: exact('https://feeds.bbci.co.uk/news/world/rss.xml'), file: 'feed_bbc_world.xml' },
  { match: exact('https://www.france24.com/en/rss'), file: 'feed_france24.xml' },
  { match: exact('https://www.euronews.com/rss?format=mrss'), file: 'feed_euronews.xml' },
  { match: exact('https://www.aljazeera.com/xml/rss/all.xml'), file: 'feed_aljazeera.xml' },
  { match: exact('https://news.un.org/feed/subscribe/en/news/topic/peace-and-security/feed/rss.xml'), file: 'feed_un_news.xml' },
  { match: exact('https://www.theguardian.com/world/rss'), file: 'feed_guardian_world.xml' },
  { match: exact('https://www.gdacs.org/xml/rss.xml'), file: 'feed_gdacs.xml' },
  { match: exact('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.atom'), file: 'feed_usgs_atom.xml' },
  { match: exact('https://www.heise.de/rss/heise-atom.xml'), file: 'feed_heise_atom.xml' },
];

/** Feeds mit Probe (für Erwartungswerte der Nachrichtentests). */
export const FEED_SAMPLES = SAMPLE_RULES.filter((r) => r.file.startsWith('feed_'));

export const sampleFor = (url: string): SampleRule | undefined => SAMPLE_RULES.find((r) => r.match.test(url));

const cache = new Map<string, Buffer>();
export function sampleBytes(file: string): Buffer {
  let b = cache.get(file);
  if (!b) { b = fs.readFileSync(path.join(SAMPLES, file)); cache.set(file, b); }
  return b;
}

const TYPES: Record<string, string> = { '.json': 'application/json', '.xml': 'application/xml; charset=utf-8', '.rss': 'application/rss+xml; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };

export type RpcAnswer = { ok: true; result: unknown } | { ok: false; error: { code: string; message: string; detail?: unknown } };

/** Fehlerantwort wie vom Kern bei gescheiterter Verbindung (`net.rs`, `map_reqwest_err`). */
export const networkError = (url: string): RpcAnswer => ({ ok: false, error: { code: 'network', message: `connection failed – ${url}: error sending request` } });

/** Beantwortet einen `net.fetch`-Aufruf wie der Kern: Probe als frische Antwort, sonst Netzfehler. */
export function answerNetFetch(args: { url: string; responseType?: string; expect?: string }, rule = sampleFor(args.url)): RpcAnswer {
  if (!rule) return networkError(args.url);
  const bytes = sampleBytes(rule.file);
  const ext = path.extname(rule.file).toLowerCase();
  let body: unknown;
  if (args.responseType === 'base64') body = bytes.toString('base64');
  else if (args.responseType === 'json') {
    try { body = JSON.parse(bytes.toString('utf8')); } catch { return { ok: false, error: { code: 'invalid', message: `${args.url}: response is not JSON`, detail: { reason: 'json' } } }; }
  } else body = bytes.toString('utf8');
  return {
    ok: true,
    result: {
      status: 200, headers: { 'content-type': TYPES[ext] ?? 'application/octet-stream' }, body,
      fromCache: false, stale: false, fetchedAt: Date.now(), durationMs: 1, finalUrl: args.url, redirected: false,
    },
  };
}
