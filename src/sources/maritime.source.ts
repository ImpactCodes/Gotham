/**
 * Quellen der Schifffahrt (Anforderung 15 und 29, Bericht A, Proben in `docs/research/samples/`).
 *
 * Nutzbar und geprüft: Digitraffic (Fintraffic) mit AIS-Positionen und Stammdaten für finnische Gewässer sowie einem
 * UN/LOCODE-Verzeichnis, IMF PortWatch (Hafendatenbank, Bericht D), Open-Meteo Marine (Seegang, Bericht C), OpenSeaMap
 * (Seezeichen-Kacheln) und die kostenlose Karte von VesselFinder (Einbettung und, seit SEA2, eigenes Fenster). Für deutsche und
 * dänische Gewässer gibt es kein freies Live-AIS; Anbieter mit Schlüssel oder Bezahlung stehen am Ende mit Grund und werden nie
 * abgerufen.
 */
import { locale, tr } from '@/core/i18n';
import { getSetting } from '@/core/settings';
import { fetchSource, SourceError, type SourceResult } from '@/core/source';
import type { Bi, SourceDef } from '@/core/types';
import { parseLocations, parseMarine, parsePortLocations, parsePortWatchPorts, parseVesselStatics, type SeaPoint } from '@/modules/maritime/logic/parse';
import type { LocationSnapshot, Port, PortLocation, SeaState, VesselStatic } from '@/modules/maritime/logic/types';
import { readMapPage, vesselFinderUrl, VESSELFINDER_WINDOW } from '@/modules/maritime/logic/vesselfinder';

const DIGITRAFFIC = 'https://meri.digitraffic.fi';
/** Digitraffic bittet um eine Kennung der Anwendung (keine persönlichen Daten). gzip setzt der Kern selbst (sonst HTTP 406). */
const DT_HEADERS = { 'Digitraffic-User': 'OSINT-Desktop' };
const PORTWATCH = 'https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services';
const MARINE = 'https://marine-api.open-meteo.com/v1/marine';
export const SEAMARK_TILES = 'https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png';
const VESSELFINDER_SCRIPT = 'https://www.vesselfinder.com/aismap.js';

const DAY = 86_400;
export const STATIC_TTL_SEC = 900;
/** Mindestabstand der AIS-Abrufe; Digitraffic empfiehlt etwa eine Minute (Bericht A) */
export const AIS_MIN_INTERVAL_SEC = 30;

export interface FetchOptions { signal?: AbortSignal; cacheTtlSec?: number }

/* ── Digitraffic AIS ──────────────────────────────────────────────────── */
/** Abrufintervall der Positionen: Einstellung `maritime.refreshSec`, nie unter 30 s */
export const aisIntervalSec = () => Math.max(AIS_MIN_INTERVAL_SEC, Math.round(Number(getSetting('maritime.refreshSec')) || 60));

/** Letzte Position aller Schiffe im Empfangsgebiet (etwa 850, GeoJSON) */
export const fetchVesselLocations = (opts: FetchOptions = {}): Promise<SourceResult<LocationSnapshot>> =>
  fetchSource('digitraffic-ais', {
    url: `${DIGITRAFFIC}/api/ais/v1/locations`, headers: DT_HEADERS, expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec,
    validate: (b, m) => parseLocations(b, m.fetchedAt),
  });

/** Stammdaten und Reisedaten aller Schiffe (Name, IMO, Rufzeichen, Typ, Maße, Tiefgang, Ziel, ETA); 15 min zwischengespeichert */
export const fetchVesselStatics = (opts: FetchOptions = {}): Promise<SourceResult<VesselStatic[]>> =>
  fetchSource('digitraffic-ais', {
    url: `${DIGITRAFFIC}/api/ais/v1/vessels`, headers: DT_HEADERS, expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? STATIC_TTL_SEC,
    timeoutMs: 30_000, validate: (b) => parseVesselStatics(b),
  });

/** UN/LOCODE-Orte (SSN) zum Deuten gemeldeter Zielhäfen; Stand des Anbieters 2022, eine Woche zwischengespeichert */
export const fetchPortLocations = (opts: FetchOptions = {}): Promise<SourceResult<{ locations: PortLocation[]; updatedAt: number | null }>> =>
  fetchSource('digitraffic-ports', {
    url: `${DIGITRAFFIC}/api/port-call/v1/ports`, headers: DT_HEADERS, expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 7 * DAY,
    timeoutMs: 45_000, validate: (b) => parsePortLocations(b),
  });

/* ── IMF PortWatch ────────────────────────────────────────────────────── */
export const PORTWATCH_PAGE = 1000;
const portsQuery = (offset: number, count: number) =>
  `${PORTWATCH}/PortWatch_ports_database/FeatureServer/0/query?where=1%3D1&outFields=*&orderByFields=ObjectId&resultOffset=${offset}&resultRecordCount=${count}&returnGeometry=false&f=json`;

/** Eine Seite der Hafendatenbank (ArcGIS FeatureServer, Seiten über `resultOffset`) */
export const fetchPortWatchPage = (offset: number, count = PORTWATCH_PAGE, opts: FetchOptions = {}): Promise<SourceResult<{ ports: Port[]; more: boolean; read: number }>> =>
  fetchSource('imf-portwatch', {
    url: portsQuery(Math.max(0, Math.floor(offset)), Math.min(PORTWATCH_PAGE, Math.max(1, Math.floor(count)))), expect: 'json', signal: opts.signal,
    cacheTtlSec: opts.cacheTtlSec ?? DAY, timeoutMs: 60_000, validate: (b, m) => parsePortWatchPorts(b, m.fetchedAt),
  });

/** Alle Häfen, Seite für Seite (höchstens 10 Seiten). Ein Fehler auf einer Seite lässt den ganzen Abruf scheitern. */
export async function fetchPortWatchPorts(opts: FetchOptions = {}): Promise<{ ports: Port[]; fetchedAt: number; stale: boolean }> {
  const ports: Port[] = [];
  let offset = 0, fetchedAt = Infinity, stale = false;
  for (let page = 0; page < 10; page++) {
    const r = await fetchPortWatchPage(offset, PORTWATCH_PAGE, opts);
    ports.push(...r.data.ports);
    fetchedAt = Math.min(fetchedAt, r.fetchedAt);
    stale ||= r.stale;
    if (!r.data.more) return { ports, fetchedAt, stale };
    offset += r.data.read;
  }
  throw new SourceError('bad_payload', 'imf-portwatch', tr('Mehr als 10 Seiten Häfen: Antwort unplausibel.', 'More than 10 pages of ports: implausible response.'));
}

/* ── Open-Meteo Marine ────────────────────────────────────────────────── */
/** Seegang (Wellenhöhe und -richtung) an festen Punkten, ein Abruf für alle Punkte */
export async function fetchSeaStates(points: SeaPoint[], opts: FetchOptions = {}): Promise<SourceResult<SeaState[]>> {
  if (!points.length || points.length > 50) throw new SourceError('bad_payload', 'open-meteo-marine', tr('1 bis 50 Punkte je Abruf.', '1 to 50 points per request.'));
  const lat = points.map((p) => p.lat.toFixed(3)).join(',');
  const lon = points.map((p) => p.lon.toFixed(3)).join(',');
  return fetchSource('open-meteo-marine', {
    url: `${MARINE}?latitude=${lat}&longitude=${lon}&current=wave_height,wave_direction`, expect: 'json', signal: opts.signal,
    cacheTtlSec: opts.cacheTtlSec ?? 1800, validate: (b, m) => parseMarine(b, points, m.fetchedAt),
  });
}

/* ── Verbindungstests für Kacheln und Einbettung ──────────────────────── */
/** Seezeichen-Kachel über Kieler Förde (z 10); 404 heißt „Server antwortet, Kachel leer" */
async function testSeamarks(): Promise<{ ok: boolean; message: string; count?: number }> {
  const url = SEAMARK_TILES.replace('{z}', '10').replace('{x}', '540').replace('{y}', '326');
  try {
    const { data } = await fetchSource('openseamap', {
      url, expect: 'bytes', cacheTtlSec: 0,
      validate: (b: Uint8Array) => { if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) throw new Error('kein PNG'); return b.length; },
    });
    return { ok: true, count: 1, message: tr(`Kachelserver antwortet (Kachel Kieler Förde, ${data} Bytes)`, `Tile server answers (Kiel Fjord tile, ${data} bytes)`) };
  } catch (e) {
    if (e instanceof SourceError && e.status === 404) return { ok: true, count: 0, message: tr('Kachelserver antwortet (Kachel ohne Seezeichen)', 'Tile server answers (tile without seamarks)') };
    throw e;
  }
}

/** Lädt das offizielle Einbettungsskript einmal über den Kern; die Karte selbst lädt später der Webview */
export const fetchEmbedScript = (opts: FetchOptions = {}) =>
  fetchSource('vesselfinder-embed', {
    url: VESSELFINDER_SCRIPT, expect: 'text', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 0,
    validate: (b: string) => {
      const text = String(b ?? '');
      if (text.trimStart().startsWith('<') || !/aismap/i.test(text)) throw new Error('Einbettungsskript nicht erkannt');
      return text.length;
    },
  });

/**
 * Ruft die Kartenseite für die Kieler Förde einmal über den Kern ab und liest den Ausschnitt, den der Server setzt. Belegt,
 * dass das Adressformat des Fensters noch gilt (ohne `ra` oder mit falschen Parametern antwortet der Anbieter mit HTTP 400).
 * Die Karte im Fenster lädt später der Webview selbst; aus ihr liest die App nichts.
 */
export const fetchVesselFinderMap = (opts: FetchOptions = {}) =>
  fetchSource('vesselfinder-window', {
    url: vesselFinderUrl('kiel-fjord'), expect: 'text', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 0, validate: (b: string) => readMapPage(b),
  });

/* ── Definitionen ─────────────────────────────────────────────────────── */
const counted =(n: number, what: Bi, extra = '') => ({ ok: true, count: n, message: tr(`${n} ${what.de} empfangen${extra}`, `${n} ${what.en} received${extra}`) });

const unavailable = (d: Pick<SourceDef, 'id' | 'name' | 'publisher' | 'homepage' | 'license'> & { purpose: Bi; note: Bi; docsUrl?: string }): SourceDef => ({
  id: d.id, name: d.name, publisher: d.publisher, homepage: d.homepage, docsUrl: d.docsUrl, license: d.license, attribution: d.publisher,
  purpose: d.purpose, access: 'unavailable', accessNote: d.note, category: 'maritime', intervalSec: 0,
  test: async () => ({ ok: false, message: tr(d.note.de, d.note.en) }),
});

const LIVE_AIS: Bi = { de: 'Live-AIS-Positionen', en: 'Live AIS positions' };

const defs: SourceDef[] = [
  {
    id: 'digitraffic-ais', name: 'Digitraffic Marine (AIS)', publisher: 'Fintraffic (Finnland)', category: 'maritime', access: 'free',
    purpose: { de: 'Live-Positionen und Stammdaten von Schiffen in finnischen Gewässern', en: 'Live positions and static data of ships in Finnish waters' },
    homepage: 'https://www.digitraffic.fi/en/marine-traffic/', docsUrl: 'https://www.digitraffic.fi/en/marine-traffic/',
    license: 'CC BY 4.0', attribution: 'Quelle: Fintraffic / digitraffic.fi, Lizenz CC BY 4.0',
    accessNote: {
      de: 'Ohne Schlüssel. Abdeckung: finnische Gewässer, Finnischer und Bottnischer Meerbusen, nördliche Ostsee; nicht deutsche oder dänische Gewässer. Positionen im eingestellten Intervall (mindestens 30 s), Stammdaten alle 15 Minuten.',
      en: 'No key. Coverage: Finnish waters, Gulf of Finland and Gulf of Bothnia, northern Baltic; not German or Danish waters. Positions at the set interval (at least 30 s), static data every 15 minutes.',
    },
    get intervalSec() { return aisIntervalSec(); }, minIntervalSec: AIS_MIN_INTERVAL_SEC, timeoutMs: 20_000,
    async test() {
      const { data } = await fetchVesselLocations({ cacheTtlSec: 0 });
      return counted(data.positions.length, { de: 'Schiffspositionen', en: 'vessel positions' }, tr(' (finnische Gewässer)', ' (Finnish waters)'));
    },
  },
  {
    id: 'digitraffic-ports', name: 'Digitraffic Hafenverzeichnis', publisher: 'Fintraffic (Finnland)', category: 'maritime', access: 'free',
    purpose: { de: 'UN/LOCODE-Orte, um gemeldete Zielhäfen zu deuten', en: 'UN/LOCODE locations to interpret reported destinations' },
    homepage: 'https://www.digitraffic.fi/en/marine-traffic/', license: 'CC BY 4.0', attribution: 'Quelle: Fintraffic / digitraffic.fi, Lizenz CC BY 4.0',
    accessNote: {
      de: 'Etwa 18.700 Orte weltweit, Stand des Anbieters August 2022. Geladen nur beim Öffnen eines Schiffs, eine Woche zwischengespeichert.',
      en: 'About 18,700 locations worldwide, provider data as of August 2022. Loaded only when a ship is opened, cached for a week.',
    },
    intervalSec: 7 * DAY, minIntervalSec: 3600, timeoutMs: 45_000,
    async test() { return counted((await fetchPortLocations({ cacheTtlSec: 0 })).data.locations.length, { de: 'Orte', en: 'locations' }); },
  },
  {
    id: 'imf-portwatch', name: 'IMF PortWatch', publisher: 'Internationaler Währungsfonds und University of Oxford', category: 'maritime', access: 'free',
    purpose: { de: 'Häfen weltweit mit Anlaufzahlen nach Schiffsart und Handelsanteilen', en: 'Ports worldwide with port call counts by ship type and trade shares' },
    homepage: 'https://portwatch.imf.org/', license: 'CC BY 4.0 (PortWatch-Bedingungen)', attribution: 'IMF PortWatch (portwatch.imf.org), University of Oxford',
    accessNote: {
      de: 'Ohne Schlüssel (ArcGIS-Dienst). Die Hafendatenbank wird seitenweise geladen und einen Tag zwischengespeichert; der Anbieter aktualisiert wöchentlich.',
      en: 'No key (ArcGIS service). The port database is loaded page by page and cached for a day; the provider updates weekly.',
    },
    intervalSec: 7 * DAY, minIntervalSec: 3600, timeoutMs: 60_000,
    async test() {
      const { data } = await fetchPortWatchPage(0, 5, { cacheTtlSec: 0 });
      return counted(data.ports.length, { de: 'Häfen', en: 'ports' }, tr(' (Stichprobe)', ' (sample)'));
    },
  },
  {
    id: 'open-meteo-marine', name: 'Open-Meteo Marine', publisher: 'Open-Meteo.com', category: 'maritime', access: 'free',
    purpose: { de: 'Seegang an festen Punkten in Nord- und Ostsee (Modellwerte)', en: 'Sea state at fixed points in the North Sea and Baltic (model values)' },
    homepage: 'https://open-meteo.com/en/docs/marine-weather-api', termsUrl: 'https://open-meteo.com/en/terms',
    license: 'CC BY 4.0, nur nichtkommerziell', attribution: 'Weather data by Open-Meteo.com',
    accessNote: {
      de: 'Ohne Schlüssel, nur nichtkommerziell. Höchstens 10.000 Abrufe am Tag gelten für alle Open-Meteo-Dienste dieser IP-Adresse zusammen; ein stündlicher Abruf mit 18 Punkten bleibt deutlich darunter.',
      en: 'No key, non-commercial only. At most 10,000 calls per day apply to all Open-Meteo services of this IP address together; one hourly request with 18 points stays well below.',
    },
    intervalSec: 3600, minIntervalSec: 900, timeoutMs: 20_000, dailyQuota: 48,
    async test() {
      const { data } = await fetchSeaStates([{ id: 'helgoland', name: { de: 'Helgoland', en: 'Heligoland' }, lat: 54.2, lon: 7.9 }], { cacheTtlSec: 0 });
      const h = data[0]?.waveHeightM?.toLocaleString(locale());
      return { ok: true, count: data.length, message: h == null ? tr('Antwort gültig, kein Wert für Helgoland', 'Valid answer, no value for Heligoland') : tr(`Wellenhöhe bei Helgoland ${h} m`, `Wave height at Heligoland ${h} m`) };
    },
  },
  {
    id: 'openseamap', name: 'OpenSeaMap Seezeichen', publisher: 'OpenSeaMap', category: 'maritime', access: 'free',
    purpose: { de: 'Seezeichen, Fahrwasser und Verkehrstrennungsgebiete als Kartenkacheln', en: 'Seamarks, fairways and traffic separation schemes as map tiles' },
    homepage: 'https://www.openseamap.org/', license: 'ODbL', attribution: '© OpenSeaMap contributors',
    accessNote: {
      de: 'Kacheln lädt die Karte selbst; der Verbindungstest ruft eine Kachel ab. Gemeinschaftsdaten, nicht amtlich und nicht zur Navigation. Nutzungsregeln des Kachelservers beachten.',
      en: 'The map loads tiles itself; the connection test requests one tile. Community data, not official and not for navigation. Respect the tile server usage policy.',
    },
    intervalSec: DAY, minIntervalSec: 60, timeoutMs: 15_000,
    test: testSeamarks,
  },
  {
    id: 'vesselfinder-embed', name: 'VesselFinder (Einbettung)', publisher: 'VesselFinder', category: 'maritime', access: 'free',
    purpose: { de: 'Offiziell eingebettete Schiffskarte für deutsche und dänische Gewässer', en: 'Officially embedded ship map for German and Danish waters' },
    homepage: 'https://www.vesselfinder.com/', docsUrl: 'https://www.vesselfinder.com/embed',
    license: 'Nutzungsbedingungen von VesselFinder (kostenlose, werbefinanzierte Einbettung)', attribution: 'Schiffskarte: VesselFinder',
    accessNote: {
      de: 'Kostenlos und werbefinanziert, ohne Schlüssel. Die Karte lädt der Webview in einem isolierten Rahmen, erst nach Zustimmung; die App liest keine Daten daraus. Die Daten-API von VesselFinder ist kostenpflichtig und nicht angebunden.',
      en: 'Free and ad-supported, no key. The webview loads the map in an isolated frame, only after consent; the app reads no data from it. The VesselFinder data API is paid and not connected.',
    },
    intervalSec: 0, timeoutMs: 15_000,
    async test() {
      const { data } = await fetchEmbedScript();
      return { ok: true, count: 1, message: tr(`Einbettungsskript erreichbar (${data} Zeichen)`, `Embed script reachable (${data} characters)`) };
    },
  },
  {
    id: VESSELFINDER_WINDOW.sourceId, name: 'VesselFinder (eigenes Fenster)', publisher: 'VesselFinder', category: 'maritime', access: 'free',
    purpose: { de: 'Live-Schiffe vor Deutschland und Dänemark: Karte des Anbieters in einem eigenen App-Fenster ohne App-Rechte', en: 'Live ships off Germany and Denmark: the provider\'s map in a separate app window without app rights' },
    homepage: 'https://www.vesselfinder.com/', docsUrl: VESSELFINDER_WINDOW.docsUrl, termsUrl: 'https://www.vesselfinder.com/terms',
    license: 'Nutzungsbedingungen von VesselFinder (kostenlose, werbefinanzierte Karte)', attribution: 'Schiffskarte: VesselFinder',
    accessNote: {
      de: 'Kostenlos und werbefinanziert, ohne Schlüssel. Öffnet nur auf Klick die Kartenseite der offiziellen Einbettung am gewählten Revier, in einem eigenen Fenster mit eigenem Browserprofil und ohne Zugriff auf die App. Die App liest keine Daten aus der Karte. Der Verbindungstest prüft einmal, dass die Kartenseite an der Kieler Förde öffnet.',
      en: 'Free and ad-supported, no key. Opens the map page of the official embed at the chosen area only on click, in a separate window with its own browser profile and no access to the app. The app reads no data from the map. The connection test checks once that the map page opens at the Kiel Fjord.',
    },
    intervalSec: 0, timeoutMs: 15_000,
    async test() {
      const { data } = await fetchVesselFinderMap();
      return {
        ok: true, count: 1,
        message: tr(`Kartenseite öffnet bei ${data.lat.toLocaleString(locale())}° N, ${data.lon.toLocaleString(locale())}° O, Zoom ${data.zoom}`, `Map page opens at ${data.lat}° N, ${data.lon}° E, zoom ${data.zoom}`),
      };
    },
  },
  unavailable({
    id: 'aishub', name: 'AISHub', publisher: 'AISHub', homepage: 'https://www.aishub.net/', docsUrl: 'https://www.aishub.net/api', license: 'Mitgliedschaft (Datenaustausch)',
    purpose: LIVE_AIS,
    note: {
      de: 'Zugang nur für Mitglieder, die Daten eines eigenen AIS-Empfängers einspeisen; höchstens ein Abruf je Minute (Bericht A). Ohne eigenen Empfänger gibt es keinen Schlüssel, das Antwortformat ließ sich nicht prüfen. Der Schlüsselplatz „aishub" ist im Kern angelegt.',
      en: 'Access only for members who feed data from their own AIS receiver; at most one request per minute (report A). Without an own receiver there is no key, and the response format could not be verified. The key slot "aishub" exists in the core.',
    },
  }),
  unavailable({
    id: 'vesselfinder-api', name: 'VesselFinder Daten-API', publisher: 'VesselFinder', homepage: 'https://www.vesselfinder.com/vessel-positions-custom-area-api',
    docsUrl: 'https://api.vesselfinder.com/docs/livedata.html', license: 'Kommerzielle Bedingungen',
    purpose: { de: 'Live-Positionen in eigenen Gebieten (kostenpflichtig)', en: 'Live positions in custom areas (paid)' },
    note: {
      de: 'Kostenpflichtig, Preis auf Anfrage. Entscheidung des Nutzers: kein bezahlter Zugang. Für deutsche Gewässer dient stattdessen die kostenlose Einbettung.',
      en: 'Paid, price on request. User decision: no paid access. For German waters the free embed is used instead.',
    },
  }),
  unavailable({
    id: 'barentswatch-ais', name: 'BarentsWatch AIS', publisher: 'BarentsWatch (Norwegische Küstenverwaltung)', homepage: 'https://www.barentswatch.no/',
    license: 'NLOD', purpose: { de: 'Live-AIS in norwegischen Gewässern', en: 'Live AIS in Norwegian waters' },
    note: {
      de: 'Kostenlos nach Registrierung eines OAuth-Clients, deckt aber nur norwegische Gewässer ab. Ohne Zugang war nur HTTP 401 prüfbar, nicht das Antwortformat (Bericht A); deshalb nicht angebunden. Die Schlüsselplätze barentswatch_id und barentswatch_secret sind angelegt.',
      en: 'Free after registering an OAuth client, but covers Norwegian waters only. Without access only HTTP 401 could be verified, not the response format (report A), so it is not connected. The key slots barentswatch_id and barentswatch_secret exist.',
    },
  }),
  unavailable({
    id: 'aisstream', name: 'AISStream.io', publisher: 'AISStream.io', homepage: 'https://aisstream.io/', license: 'Nicht mehr relevant',
    purpose: LIVE_AIS,
    note: {
      de: 'Der Betreiber stellt den Dienst laut Ankündigung am 31.12.2026 ein; neue Konten und Schlüssel sind gesperrt. Keine neue Abhängigkeit (Anforderung 15).',
      en: 'The operator announced the service shuts down on 31 Dec 2026; new accounts and keys are disabled. No new dependency (requirement 15).',
    },
  }),
  unavailable({
    id: 'kystverket-ais', name: 'Kystverket AIS (offener Strom)', publisher: 'Kystverket (Norwegen)', homepage: 'https://www.kystverket.no/', license: 'NLOD',
    purpose: LIVE_AIS,
    note: {
      de: 'Nur als rohe TCP-Verbindung (153.44.253.27:5631); sie war bei der Prüfung nicht erreichbar, und der Kern ruft nur HTTP(S) ab. Deckt norwegische Gewässer ab.',
      en: 'Raw TCP connection only (153.44.253.27:5631); it was unreachable during verification, and the core only fetches HTTP(S). Covers Norwegian waters.',
    },
  }),
  unavailable({
    id: 'dma-ais', name: 'Dänische Seefahrtsbehörde (AIS-Archiv)', publisher: 'Søfartsstyrelsen', homepage: 'http://aisdata.ais.dk/', license: 'Nicht geprüft',
    purpose: { de: 'AIS-Daten dänischer Gewässer', en: 'AIS data of Danish waters' },
    note: {
      de: 'Nur historische Tagesdateien (CSV), kein Live-Strom (Bericht A). Für Live-Positionen in dänischen Gewässern dient die eingebettete VesselFinder-Karte.',
      en: 'Historical daily files (CSV) only, no live feed (report A). For live positions in Danish waters the embedded VesselFinder map is used.',
    },
  }),
];
export default defs;
