/**
 * GDELT (Bericht B, Abschnitt 2): 15-Minuten-Export der Ereignisse (Hauptquelle für Proteste und politische Ereignisse),
 * DOC-API nur sparsam auf Abruf (stark gedrosselt, nie für die Karte) und die ältere GKG-GeoJSON-Schnittstelle.
 * Die GEO-2.0-API ist abgeschaltet (HTTP 404) und deshalb nicht angebunden.
 */
import { tr } from '@/core/i18n';
import { parseDate, unzip } from '@/core/parse';
import { fetchSource, isAbort, SourceError, type SourceResult } from '@/core/source';
import type { SourceDef } from '@/core/types';
import { getCustom } from '@/core/settings';
import { pool } from '@/modules/conflict/logic/shared';
import { parseGdeltExport, stampBefore, stampOf, stampTime, type GdeltParseResult, type GdeltRow } from '@/modules/protests/logic/gdelt';

const EXPORT = 'https://data.gdeltproject.org/gdeltv2';
const API = 'https://api.gdeltproject.org/api';
const DAY = 86_400;

/** Grundcodes, die die App auswertet: Erklärungen bis Diplomatie (01–05), Forderung bis Protest (10–14), Abbau von Beziehungen (16) */
export const GDELT_ROOTS: ReadonlySet<string> = new Set(['01', '02', '03', '04', '05', '10', '11', '12', '13', '14', '16']);

/* ── Export ───────────────────────────────────────────────────────────── */
export interface LastUpdate { stamp: string; exportUrl: string; size: number | null }

/** `lastupdate.txt`: drei Zeilen „Größe MD5 Adresse“ (Export, Mentions, GKG) */
export function parseLastUpdate(text: string): LastUpdate {
  for (const line of String(text).split('\n')) {
    const [size, , url] = line.trim().split(/\s+/);
    const stamp = url ? stampOf(url) : null;
    if (stamp) return { stamp, exportUrl: `${EXPORT}/${stamp}.export.CSV.zip`, size: Number(size) || null };
  }
  throw new Error('lastupdate.txt nennt keine Exportdatei');
}

export const fetchGdeltLatest = (signal?: AbortSignal, cacheTtlSec = 300): Promise<SourceResult<LastUpdate>> =>
  fetchSource('gdelt-events', { url: `${EXPORT}/lastupdate.txt`, expect: 'text', signal, cacheTtlSec, validate: (b) => parseLastUpdate(b) });

/** Eine Exportdatei; sie ändert sich nie und bleibt deshalb eine Woche im Zwischenspeicher. */
export async function fetchGdeltBatch(stamp: string, signal?: AbortSignal): Promise<{ parsed: GdeltParseResult; fetchedAt: number; stale: boolean }> {
  const res = await fetchSource('gdelt-events', {
    url: `${EXPORT}/${stamp}.export.CSV.zip`, expect: 'bytes', signal, cacheTtlSec: 7 * DAY, timeoutMs: 60_000, retries: 1,
    validate: (b: Uint8Array) => {
      if (b[0] !== 0x50 || b[1] !== 0x4b) throw new Error('kein ZIP-Archiv');
      return b;
    },
  });
  try {
    const files = await unzip(res.data, { maxBytes: 50 * 1024 * 1024 });
    const csv = files.find((f) => /\.export\.csv$/i.test(f.name)) ?? files[0];
    if (!csv) throw new Error('ZIP ohne Datei');
    return { parsed: parseGdeltExport(csv.text(), { roots: GDELT_ROOTS }), fetchedAt: res.fetchedAt, stale: res.stale };
  } catch (e) {
    throw new SourceError('bad_payload', 'gdelt-events', tr(`GDELT-Export ${stamp} nicht lesbar: ${e instanceof Error ? e.message : e}`, `GDELT export ${stamp} unreadable: ${e instanceof Error ? e.message : e}`), { cause: e });
  }
}

/** Gelesene Exportdateien im Speicher, damit nicht jede Ebene dieselben 15-Minuten-Dateien erneut entpackt */
const parsedBatches = new Map<string, { parsed: GdeltParseResult; fetchedAt: number }>();
const pendingBatches = new Map<string, Promise<{ parsed: GdeltParseResult; fetchedAt: number; stale: boolean }>>();
/** Obergrenze, falls mehrere Fenster gleichzeitig laufen; sonst behält der Speicher nur das aktuelle Fenster */
const MAX_BATCHES = 2 * 48 * 4;

/**
 * So viele 15-Minuten-Schritte (2 Stunden) geht das Fenster zurück, wenn die neueste in `lastupdate.txt` genannte Datei mit
 * HTTP 404 antwortet. Ursache, live geprüft am 19.12.2026: Der Speicher vor data.gdeltproject.org (Google Cloud Storage)
 * hält eine 404-Antwort eine Stunde lang (`Cache-Control: max-age=3600`). Fragt irgendein Programm eine Datei vor ihrer
 * Veröffentlichung ab, bleibt sie dort bis zu 60 Minuten „nicht gefunden", obwohl `lastupdate.txt` sie schon nennt
 * (gesehen: die neuesten zwei Dateien 404 mit `Age` 2.640 s, die dritte 200). Umgangen wird das nicht; die App nimmt die
 * nächstältere vorhandene Datei und sagt das.
 */
export const GDELT_FALLBACK_STEPS = 8;
/** Eine Datei, die mit HTTP 404 antwortete, wird so lange nicht erneut abgefragt (mehrere Ebenen lesen dasselbe Fenster) */
const NOT_FOUND_MS = 5 * 60_000;
const notFound = new Map<string, number>();
export const clearGdeltCache = () => { parsedBatches.clear(); pendingBatches.clear(); notFound.clear(); };

const isNotFound = (e: unknown) => e instanceof SourceError && e.status === 404;
const notFoundError = (stamp: string) =>
  new SourceError('http', 'gdelt-events', tr(`GDELT-Export ${stamp}: Der Anbieter meldet HTTP 404.`, `GDELT export ${stamp}: the provider answered HTTP 404.`), { status: 404, retryAt: notFound.get(stamp) });
/** „19.12. 00:45 UTC" aus einem Stempel */
export const stampLabel = (stamp: string) => `${stamp.slice(6, 8)}.${stamp.slice(4, 6)}. ${stamp.slice(8, 10)}:${stamp.slice(10, 12)} UTC`;

function batch(stamp: string, signal?: AbortSignal) {
  const done = parsedBatches.get(stamp);
  if (done) return Promise.resolve({ ...done, stale: false });
  const until = notFound.get(stamp);
  if (until && until > Date.now()) return Promise.reject(notFoundError(stamp));
  let p = pendingBatches.get(stamp);
  if (!p) {
    // Ohne Signal: ein Abbruch einer Ebene soll den gemeinsamen Abruf der anderen nicht beenden
    p = fetchGdeltBatch(stamp).then((r) => {
      notFound.delete(stamp);
      if (!r.stale) {
        parsedBatches.set(stamp, { parsed: r.parsed, fetchedAt: r.fetchedAt });
        if (parsedBatches.size > MAX_BATCHES) parsedBatches.delete(parsedBatches.keys().next().value!);
      }
      return r;
    }, (e) => {
      if (isNotFound(e)) {
        notFound.set(stamp, Date.now() + NOT_FOUND_MS);
        if (notFound.size > MAX_BATCHES) notFound.delete(notFound.keys().next().value!);
      }
      throw e;
    }).finally(() => pendingBatches.delete(stamp));
    pendingBatches.set(stamp, p);
  }
  if (!signal) return p;
  return new Promise<Awaited<typeof p>>((resolve, reject) => {
    const stop = () => reject(new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** Stunden, die die Ebenen aus dem Export lesen (je Stunde vier Dateien zu rund 80 KB). Einstellung `gdelt.windowHours`. */
export const gdeltWindowHours = () => Math.min(48, Math.max(1, Math.round(getCustom<number>('gdelt.windowHours', 6))));

export interface GdeltWindow {
  rows: GdeltRow[];
  /** neueste gelesene Datei; das Fenster reicht von hier `hours` Stunden zurück */
  latest: string;
  latestAt: number;
  /** neueste Datei laut `lastupdate.txt` */
  announced: string;
  /**
   * Genannte, aber noch nicht abrufbare Dateien (HTTP 404) vor `latest`, neueste zuerst. Leer, wenn die genannte Datei
   * gelesen wurde. Grund: siehe `GDELT_FALLBACK_STEPS`.
   */
  unpublished: string[];
  /** gelesene Dateien */
  stamps: string[];
  /** nicht vorhandene ältere Dateien (GDELT lässt gelegentlich ein Intervall aus) */
  missing: string[];
  /** fehlgeschlagene ältere Dateien; die neueste vorhandene Datei muss gelingen, sonst wirft der Abruf */
  failed: { stamp: string; message: string }[];
  fetchedAt: number;
  stale: boolean;
  /** nicht alle Dateien des Zeitfensters gelesen */
  partial: boolean;
  total: number; oldDated: number; malformed: number;
}

/**
 * Neueste lesbare Exportdatei ab `announced` rückwärts. Nur HTTP 404 führt zur nächstälteren Datei; jeder andere Fehler
 * (Sperrseite, Zeitüberschreitung, kaputtes Archiv) gilt für die ganze Quelle und wird geworfen.
 */
async function newestBatch(announced: string, signal?: AbortSignal) {
  const unpublished: string[] = [];
  for (let i = 0; i <= GDELT_FALLBACK_STEPS; i++) {
    const stamp = stampBefore(announced, i);
    try {
      return { stamp, result: await batch(stamp, signal), unpublished };
    } catch (e) {
      if (isAbort(e) || !isNotFound(e)) throw e;
      unpublished.push(stamp);
    }
  }
  throw new SourceError('http', 'gdelt-events', tr(
    `Die neueste GDELT-Exportdatei (${stampLabel(announced)}) und die ${GDELT_FALLBACK_STEPS} davor antworten mit HTTP 404.`,
    `The newest GDELT export file (${stampLabel(announced)}) and the ${GDELT_FALLBACK_STEPS} before it answer HTTP 404.`,
  ), { status: 404 });
}

/**
 * Alle ausgewerteten Zeilen der letzten `hours` Stunden bis zur neuesten lesbaren Datei. Doppelte Ereigniskennungen
 * (GDELT liefert Aktualisierungen als neue Zeile mit gleicher ID nicht, aber Dateien können sich überschneiden) zählen einmal.
 */
export async function gdeltWindow(hours = gdeltWindowHours(), signal?: AbortSignal): Promise<GdeltWindow> {
  const head = await fetchGdeltLatest(signal);
  const announced = head.data.stamp;
  const newest = await newestBatch(announced, signal);
  const latest = newest.stamp;
  const stamps = Array.from({ length: Math.max(1, Math.round(hours * 4)) }, (_, i) => stampBefore(latest, i));
  const missing: string[] = [];
  const failed: { stamp: string; message: string }[] = [];
  let stale = head.stale || newest.result.stale;
  let fetchedAt = Math.min(head.fetchedAt, newest.result.fetchedAt);
  const results = await pool(stamps, 4, async (stamp, i) => {
    if (i === 0) return newest.result.parsed;
    try {
      const r = await batch(stamp, signal);
      stale ||= r.stale;
      fetchedAt = Math.min(fetchedAt, r.fetchedAt);
      return r.parsed;
    } catch (e) {
      if (isAbort(e)) throw e;
      if (isNotFound(e)) missing.push(stamp);
      else failed.push({ stamp, message: e instanceof Error ? e.message : String(e) });
      return null;
    }
  });
  // Dateien, die aus dem Fenster gefallen sind, nicht weiter im Speicher halten
  const keep = new Set(stamps);
  for (const stamp of parsedBatches.keys()) if (!keep.has(stamp) && stamp < stamps[stamps.length - 1]) parsedBatches.delete(stamp);
  const seen = new Set<string>();
  const rows: GdeltRow[] = [];
  let total = 0, oldDated = 0, malformed = 0;
  for (const r of results) {
    if (!r) continue;
    total += r.total; oldDated += r.oldDated; malformed += r.malformed;
    for (const row of r.rows) if (!seen.has(row.id)) { seen.add(row.id); rows.push(row); }
  }
  return {
    rows, latest, latestAt: stampTime(latest) ?? head.fetchedAt, announced, unpublished: newest.unpublished, stamps: stamps.filter((s, i) => results[i]), missing, failed,
    fetchedAt, stale, partial: failed.length > 0, total, oldDated, malformed,
  };
}

/** Ehrlicher Hinweis, wenn das Fenster nicht bei der genannten neuesten Datei beginnt; sonst null */
export function gdeltLagNote(w: Pick<GdeltWindow, 'announced' | 'unpublished' | 'latest'>): string | null {
  if (!w.unpublished.length) return null;
  const n = w.unpublished.length;
  return tr(
    `neueste ${n === 1 ? 'Datei' : `${n} Dateien`} ab ${stampLabel(w.announced)} beim Anbieter noch nicht abrufbar (HTTP 404), Stand ${stampLabel(w.latest)}`,
    `newest ${n === 1 ? 'file' : `${n} files`} from ${stampLabel(w.announced)} not yet available at the provider (HTTP 404), data as of ${stampLabel(w.latest)}`,
  );
}

/* ── DOC 2.0 (nur auf Abruf) ──────────────────────────────────────────── */
export interface DocArticle { url: string; title: string; seenAt: number | null; domain: string; language: string | null; sourceCountry: string | null }

export function parseDocArtlist(body: any): DocArticle[] {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) throw new Error('DOC: kein JSON-Objekt');
  // Ohne Treffer liefert die DOC-API ein Objekt ohne „articles“
  if (body.articles == null) return [];
  if (!Array.isArray(body.articles)) throw new Error('DOC: articles ist keine Liste');
  return body.articles.flatMap((a: any) => {
    const url = typeof a?.url === 'string' ? a.url.trim() : '';
    if (!/^https?:\/\//.test(url)) return [];
    return [{
      url, title: String(a.title ?? '').replace(/\s+/g, ' ').replace(/\s+([:,.;!?])/g, '$1').trim(), seenAt: parseDate(a.seendate),
      domain: String(a.domain ?? ''), language: a.language ? String(a.language) : null, sourceCountry: a.sourcecountry ? String(a.sourcecountry) : null,
    }];
  });
}

/**
 * Artikelliste zu einer Suchanfrage. Höchstens 25 Treffer, 15 Minuten zwischengespeichert, keine Wiederholung:
 * Der Anbieter antwortet schon bei wenigen Abrufen mit 429 (Bericht B 2b).
 */
export const fetchGdeltDoc = (query: string, opts: { timespan?: string; max?: number; signal?: AbortSignal } = {}): Promise<SourceResult<DocArticle[]>> =>
  fetchSource('gdelt-doc', {
    url: `${API}/v2/doc/doc?query=${encodeURIComponent(query)}&mode=artlist&format=json&maxrecords=${Math.min(250, opts.max ?? 25)}&timespan=${opts.timespan ?? '3d'}&sort=datedesc`,
    expect: 'json', signal: opts.signal, cacheTtlSec: 900, retries: 0, timeoutMs: 30_000, validate: (b) => parseDocArtlist(b),
  });

/* ── GKG 1.0 GeoJSON (Altbestand) ─────────────────────────────────────── */
export interface GkgPlace { url: string; publishedAt: number | null; place: string; precision: 'city' | 'region' | 'country'; lat: number; lon: number; tone: number | null; themes: string[] }

export function parseGkgGeoJson(body: any): GkgPlace[] {
  if (body?.type !== 'FeatureCollection' || !Array.isArray(body.features)) throw new Error('GKG: keine FeatureCollection');
  return body.features.flatMap((f: any) => {
    const [lon, lat] = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates : [];
    const p = f?.properties ?? {};
    const url = typeof p.url === 'string' ? p.url : '';
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !url) return [];
    const place = String(p.name ?? '').trim();
    const parts = place.split(',').map((s) => s.trim()).filter(Boolean);
    const precision = parts.length <= 1 ? 'country' : /\(general\)/i.test(place) ? 'region' : 'city';
    return [{
      url, publishedAt: parseDate(p.urlpubtimedate), place, precision, lat, lon, tone: Number.isFinite(p.urltone) ? p.urltone : null,
      themes: String(p.mentionedthemes ?? '').split(';').filter(Boolean),
    }];
  });
}

export const fetchGdeltGkg = (query = 'protest', signal?: AbortSignal): Promise<SourceResult<GkgPlace[]>> =>
  fetchSource('gdelt-gkg', {
    url: `${API}/v1/gkg_geojson?QUERY=${encodeURIComponent(query)}&TIMESPAN=1440`, expect: 'json', signal, cacheTtlSec: 3600, retries: 0, timeoutMs: 45_000,
    validate: (b) => parseGkgGeoJson(b),
  });

/* ── Definitionen ─────────────────────────────────────────────────────── */
const LICENSE = 'GDELT: freie Nutzung und Weitergabe mit Quellenangabe (Angabe des Anbieters, nicht geprüft)';
const ATTRIBUTION = 'Data: The GDELT Project (gdeltproject.org)';

export default [
  {
    id: 'gdelt-events', name: 'GDELT Events (Export)', publisher: 'The GDELT Project', category: 'events', access: 'free',
    purpose: {
      de: 'Maschinell aus Nachrichten kodierte Ereignisse alle 15 Minuten: Proteste, Streiks, politische und diplomatische Ereignisse',
      en: 'Events machine-coded from news every 15 minutes: protests, strikes, political and diplomatic events',
    },
    homepage: 'https://www.gdeltproject.org/', docsUrl: 'https://www.gdeltproject.org/data.html#rawdatafiles', license: LICENSE, attribution: ATTRIBUTION,
    accessNote: {
      de: 'Statische Dateien ohne Schlüssel und ohne erkennbares Limit. Je 15 Minuten eine Datei (rund 80 KB); die Ebenen lesen die letzten Stunden (Einstellung gdelt.windowHours, Standard 6). Die neuesten Dateien sind oft bis zu einer Stunde lang „nicht gefunden" (HTTP 404), obwohl lastupdate.txt sie nennt: Der Zwischenspeicher des Anbieters hält eine 404-Antwort 60 Minuten, wenn jemand die Datei vor ihrer Veröffentlichung abfragt (geprüft 19.12.2026). Die App liest dann die nächstältere vorhandene Datei und nennt den Stand. Kodierte Ereignisse sind keine geprüften Ereignisse: alles daraus ist ein unbestätigter Medienhinweis.',
      en: 'Static files without key and without a visible limit. One file per 15 minutes (about 80 KB); the layers read the last hours (setting gdelt.windowHours, default 6). The newest files are often "not found" (HTTP 404) for up to an hour although lastupdate.txt lists them: the provider\'s cache keeps a 404 answer for 60 minutes when someone requests a file before it is published (checked 19 Dec 2026). The app then reads the next older available file and states the data time. Coded events are not verified events: everything from them is an unconfirmed media report.',
    },
    intervalSec: 900, minIntervalSec: 300, timeoutMs: 60_000,
    async test() {
      const head = await fetchGdeltLatest(undefined, 0);
      const newest = await newestBatch(head.data.stamp);
      const { parsed } = newest.result;
      const protests = parsed.rows.filter((r) => r.root === '14').length;
      const lag = gdeltLagNote({ announced: head.data.stamp, unpublished: newest.unpublished, latest: newest.stamp });
      return {
        ok: true, count: parsed.total,
        message: tr(`Datei ${newest.stamp}: ${parsed.total} Zeilen, davon ${protests} Protest (CAMEO 14)`, `File ${newest.stamp}: ${parsed.total} rows, ${protests} protest (CAMEO 14)`) + (lag ? ` · ${lag}` : ''),
      };
    },
  },
  {
    id: 'gdelt-doc', name: 'GDELT DOC 2.0', publisher: 'The GDELT Project', category: 'news', access: 'free',
    purpose: { de: 'Artikelsuche für aktuelle Medienmeldungen in Konfliktakten (nur auf Abruf)', en: 'Article search for current media reports in conflict files (on demand only)' },
    homepage: 'https://www.gdeltproject.org/', docsUrl: 'https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/', license: LICENSE, attribution: ATTRIBUTION,
    accessNote: {
      de: 'Stark gedrosselt: höchstens ein Abruf alle 5 Sekunden, in der Praxis oft 429 auch bei größerem Abstand. Die App fragt nur beim Öffnen einer Konfliktakte, hält Ergebnisse 15 Minuten und verwendet die DOC-API nie für die Karte. Der Verbindungsaufbau zu api.gdeltproject.org (TLS) ist sehr langsam (19.12.2026: 11 s, ganze Antwort 19 s); der Kern wartet bis 20 s auf den Aufbau, die Quelle bis 30 s auf die Antwort.',
      en: 'Heavily throttled: at most one request every 5 seconds, in practice often 429 even with larger gaps. The app only queries when a conflict file is opened, keeps results for 15 minutes and never uses the DOC API for the map. The connection setup to api.gdeltproject.org (TLS) is very slow (19 Dec 2026: 11 s, full answer 19 s); the core waits up to 20 s for the setup, the source up to 30 s for the answer.',
    },
    intervalSec: 900, minIntervalSec: 15, timeoutMs: 30_000,
    async test() {
      const { data } = await fetchGdeltDoc('protest sourcelang:german', { timespan: '1d', max: 5 });
      return { ok: true, count: data.length, message: data.length ? tr(`${data.length} Artikel (24 h, deutsch)`, `${data.length} articles (24 h, German)`) : tr('Erreichbar, keine Treffer', 'Reachable, no hits') };
    },
  },
  {
    id: 'gdelt-gkg', name: 'GDELT GKG 1.0 (GeoJSON)', publisher: 'The GDELT Project', category: 'events', access: 'free', defaultEnabled: false,
    purpose: { de: 'Orte in Artikeln mit dem Thema Protest (Global Knowledge Graph, 24 Stunden)', en: 'Places in articles with the theme protest (Global Knowledge Graph, 24 hours)' },
    homepage: 'https://www.gdeltproject.org/', license: LICENSE, attribution: ATTRIBUTION,
    accessNote: {
      de: 'Ältere Schnittstelle, kann jederzeit entfallen; Zeichenkodierung teils fehlerhaft. Sehr unscharf: Ein Artikel, der Proteste nur erwähnt, zählt mit. Standardmäßig aus; eingeschaltet fließen die Orte als unbestätigte Medienhinweise in die Protestgruppen ein. Der Verbindungsaufbau zu api.gdeltproject.org (TLS) ist sehr langsam (19.12.2026: 11 s); der Kern wartet bis 20 s auf den Aufbau.',
      en: 'Legacy interface that may disappear at any time; encoding is partly broken. Very fuzzy: an article that merely mentions protests counts. Off by default; when enabled the places feed into protest groups as unconfirmed media reports. The connection setup to api.gdeltproject.org (TLS) is very slow (19 Dec 2026: 11 s); the core waits up to 20 s for the setup.',
    },
    intervalSec: 3600, minIntervalSec: 900, timeoutMs: 45_000,
    async test() {
      const { data } = await fetchGdeltGkg('protest');
      return { ok: true, count: data.length, message: tr(`${data.length} Orte (24 h)`, `${data.length} places (24 h)`) };
    },
  },
] satisfies SourceDef[] as SourceDef[];
