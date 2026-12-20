/**
 * Quellen der Luftfahrt (Anforderung 14, Bericht A): Live-Positionen (adsb.lol, OpenSky mit Zugang), Stammdaten und Routen
 * (adsbdb, hexdb), Flugwetter (aviationweather.gov), Flughafenliste (OurAirports) und Betriebslage der US-Flughäfen (FAA).
 * Nicht nutzbare Anbieter stehen mit Grund am Ende.
 */
import { bus } from '@/core/bus';
import { tr } from '@/core/i18n';
import { rpc } from '@/core/rpc';
import { getSetting } from '@/core/settings';
import { fetchSource, SourceError, type SourceResult } from '@/core/source';
import type { Bi, SourceDef } from '@/core/types';
import { currentMode, modeIntervalSec, noteQuotaHeaders } from '@/modules/aviation/logic/budget';
import {
  parseAdsbdbAircraft, parseAdsbdbRoute, parseAdsbLol, parseFaaNas, parseHexdbAircraft, parseHexdbRoute, parseMetars, parseOpenSky, parseOurAirports, parseTafs,
  parseWikidataAirbases,
} from '@/modules/aviation/logic/parse';
import type {
  AircraftMaster, AircraftSnapshot, Airport, FaaStatus, FlightRoute, Metar, QueryArea, Taf, WikidataAirbase,
} from '@/modules/aviation/logic/types';

const ADSBLOL = 'https://api.adsb.lol';
const OPENSKY = 'https://opensky-network.org/api';
const ADSBDB = 'https://api.adsbdb.com/v0';
const HEXDB = 'https://hexdb.io/api/v1';
const AWC = 'https://aviationweather.gov/api/data';
const OURAIRPORTS = 'https://davidmegginson.github.io/ourairports-data/airports.csv';
const FAA_NAS = 'https://nasstatus.faa.gov/api/airport-status-information';
const WIKIDATA_SPARQL = 'https://query.wikidata.org/sparql';

const DAY = 86_400;

/* ── Schlüssel ────────────────────────────────────────────────────────── */
let secretNames: { at: number; names: Set<string> } | null = null;
bus.on('data:changed', ({ table }) => {
  if (table === 'secrets' || table === '*') secretNames = null;
});
/** Ist ein optionaler Schlüssel hinterlegt? Der Wert selbst bleibt im Kern. */
export async function hasSecret(name: string): Promise<boolean> {
  if (!secretNames || Date.now() - secretNames.at > 60_000) {
    const list = await rpc('secrets.status', {});
    secretNames = { at: Date.now(), names: new Set(list.filter((s) => s.present).map((s) => s.name)) };
  }
  return secretNames.names.has(name);
}

/** Für Tests: Schlüsselstatus vergessen */
export const clearAviationSourceCache = () => { secretNames = null; };

const isStatus = (e: unknown, status: number) => e instanceof SourceError && e.status === status;
/** 404 heißt bei den Stammdatenquellen „unbekannt", nicht „Abruf fehlgeschlagen" */
async function orNone<T>(p: Promise<T>): Promise<T | null> {
  try { return await p; } catch (e) { if (isStatus(e, 404)) return null; throw e; }
}

/* ── adsb.lol ─────────────────────────────────────────────────────────── */
export interface TrafficFetchOptions { signal?: AbortSignal; cacheTtlSec?: number }

/**
 * Flugzeuge im Kreis um `area` (höchstens 250 NM). Mit hinterlegtem Schlüssel `adsblol` geht er als `x-api-key` mit.
 * Keine Wiederholung und kein Rückgriff auf alte Daten: Jeder Versuch kostet Kontingent, alte Positionen wären irreführend.
 */
export async function fetchAdsbLol(area: QueryArea, opts: TrafficFetchOptions = {}): Promise<SourceResult<AircraftSnapshot>> {
  if (area.tooLarge || area.radiusNm > 250) throw new SourceError('http', 'adsblol', tr('Ausschnitt zu groß für einen Abruf (höchstens 250 NM).', 'View too large for one request (at most 250 NM).'));
  const withKey = await hasSecret('adsblol');
  const attempt = (key: boolean) => fetchSource('adsblol', {
    url: `${ADSBLOL}/v2/point/${area.lat}/${area.lon}/${area.radiusNm}`,
    headers: key ? { 'x-api-key': '{{secret:adsblol}}' } : undefined,
    expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec, retries: 0, staleIfError: false,
    validate: (b, m) => { noteQuotaHeaders('adsblol', m.headers, m.fetchedAt); return parseAdsbLol(b, m.fetchedAt); },
  });
  try {
    return await attempt(withKey);
  } catch (e) {
    // Schlüssel wurde inzwischen entfernt: ohne ihn weiter
    if (withKey && e instanceof SourceError && e.kind === 'missing_secret') { secretNames = null; return attempt(false); }
    throw e;
  }
}

/**
 * Alle als militärisch gekennzeichneten Flugzeuge weltweit in einem Abruf (`/v2/mil`, gleiches Format wie `/v2/point`).
 * Zählt auf dasselbe Tageskontingent wie die Bereichsabrufe (Quelle `adsblol`); gesendet werden nur Daten, die die
 * Flugzeuge selbst ausstrahlen, die Kennzeichnung stammt aus der Datenbank des Anbieters (`dbFlags` Bit 1).
 */
export async function fetchAdsbLolMilitary(opts: TrafficFetchOptions = {}): Promise<SourceResult<AircraftSnapshot>> {
  const withKey = await hasSecret('adsblol');
  const attempt = (key: boolean) => fetchSource('adsblol', {
    url: `${ADSBLOL}/v2/mil`,
    headers: key ? { 'x-api-key': '{{secret:adsblol}}' } : undefined,
    expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec, retries: 0, staleIfError: false,
    validate: (b, m) => { noteQuotaHeaders('adsblol', m.headers, m.fetchedAt); return parseAdsbLol(b, m.fetchedAt); },
  });
  try {
    return await attempt(withKey);
  } catch (e) {
    if (withKey && e instanceof SourceError && e.kind === 'missing_secret') { secretNames = null; return attempt(false); }
    throw e;
  }
}

/* ── OpenSky (nur mit Zugang) ─────────────────────────────────────────── */
/**
 * Zustandsvektoren im Rechteck von `area` (OpenSky REST `/states/all`, mit Kategorie).
 * Das Zugangstoken (OAuth2 Client Credentials mit `opensky_id` und `opensky_secret`) holt und hält der Rust-Kern
 * (`secrets.json`: `opensky_token`); hier steht nur der Platzhalter, das Token verlässt den Kern nie (Review Punkt 6).
 * Nach HTTP 401 verwirft der Kern das Token; der zweite Versuch holt ein neues.
 */
export async function fetchOpenSky(area: QueryArea, opts: TrafficFetchOptions = {}): Promise<SourceResult<AircraftSnapshot>> {
  if (!area.bbox || area.tooLarge) throw new SourceError('http', 'opensky', tr('Ausschnitt zu groß für einen Abruf.', 'View too large for one request.'));
  const [w, s, e, n] = area.bbox;
  const attempt = () => fetchSource('opensky', {
    url: `${OPENSKY}/states/all?lamin=${s}&lomin=${w}&lamax=${n}&lomax=${e}&extended=1`,
    headers: { authorization: 'Bearer {{secret:opensky_token}}' },
    expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec, retries: 0, staleIfError: false,
    validate: (b, m) => { noteQuotaHeaders('opensky', m.headers, m.fetchedAt); return parseOpenSky(b, m.fetchedAt); },
  });
  try {
    return await attempt();
  } catch (err) {
    // Token abgelaufen oder widerrufen: Der Kern hat es verworfen, einmal mit neuem Token versuchen
    if (!isStatus(err, 401)) throw err;
    return attempt();
  }
}

/* ── Stammdaten und Routen ────────────────────────────────────────────── */
/** adsbdb kennt Muster, Kennzeichen, Halter und Fotos; Ergebnisse ändern sich selten (Cache 30 Tage). */
export const fetchAdsbdbAircraft = async (hex: string, signal?: AbortSignal): Promise<AircraftMaster | null> =>
  orNone(fetchSource('adsbdb', {
    url: `${ADSBDB}/aircraft/${encodeURIComponent(hex.toLowerCase())}`, expect: 'json', signal, cacheTtlSec: 30 * DAY,
    validate: (b) => parseAdsbdbAircraft(b, hex),
  }).then((r) => r.data));

/** Route zum Rufzeichen. Routen sind Planungsdaten und können veraltet sein (Cache 1 Tag). */
export const fetchAdsbdbRoute = async (callsign: string, signal?: AbortSignal): Promise<FlightRoute | null> =>
  orNone(fetchSource('adsbdb', {
    url: `${ADSBDB}/callsign/${encodeURIComponent(callsign.toUpperCase())}`, expect: 'json', signal, cacheTtlSec: DAY,
    validate: (b) => parseAdsbdbRoute(b, callsign),
  }).then((r) => r.data));

export const fetchHexdbAircraft = async (hex: string, signal?: AbortSignal): Promise<AircraftMaster | null> =>
  orNone(fetchSource('hexdb', {
    url: `${HEXDB}/aircraft/${encodeURIComponent(hex.toLowerCase())}`, expect: 'json', signal, cacheTtlSec: 30 * DAY,
    validate: (b) => parseHexdbAircraft(b, hex),
  }).then((r) => r.data));

export const fetchHexdbRoute = async (callsign: string, signal?: AbortSignal): Promise<FlightRoute | null> =>
  orNone(fetchSource('hexdb', {
    url: `${HEXDB}/route/icao/${encodeURIComponent(callsign.toUpperCase())}`, expect: 'json', signal, cacheTtlSec: DAY,
    validate: (b) => parseHexdbRoute(b, callsign),
  }).then((r) => r.data));

/* ── aviationweather.gov ──────────────────────────────────────────────── */
const stations = (ids: string[]) => ids.map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z0-9]{3,4}$/.test(s)).slice(0, 40).join(',');

export const fetchMetars = async (ids: string[], signal?: AbortSignal): Promise<SourceResult<Metar[]>> =>
  fetchSource('aviationweather', {
    url: `${AWC}/metar?ids=${stations(ids)}&format=json`, expect: 'json', signal, cacheTtlSec: 300, validate: (b) => parseMetars(b),
  });

/** METAR aller Stationen im Rechteck [West, Süd, Ost, Nord]; die Schnittstelle erwartet Süd, West, Nord, Ost */
export const fetchMetarsIn = async (bbox: [number, number, number, number], signal?: AbortSignal): Promise<SourceResult<Metar[]>> =>
  fetchSource('aviationweather', {
    url: `${AWC}/metar?bbox=${bbox[1]},${bbox[0]},${bbox[3]},${bbox[2]}&format=json`, expect: 'json', signal, cacheTtlSec: 300,
    validate: (b) => parseMetars(b),
  });

export const fetchTafs = async (ids: string[], signal?: AbortSignal): Promise<SourceResult<Taf[]>> =>
  fetchSource('aviationweather', {
    url: `${AWC}/taf?ids=${stations(ids)}&format=json`, expect: 'json', signal, cacheTtlSec: 900, validate: (b) => parseTafs(b),
  });

/* ── OurAirports und FAA ──────────────────────────────────────────────── */
/** Komplette Flughafenliste (13 MB), eine Woche zwischengespeichert */
export const fetchOurAirports = async (signal?: AbortSignal): Promise<SourceResult<Airport[]>> =>
  fetchSource('ourairports', {
    url: OURAIRPORTS, expect: 'csv', signal, cacheTtlSec: 7 * DAY, timeoutMs: 120_000, validate: (b) => parseOurAirports(b),
  });

export const fetchFaaStatus = async (signal?: AbortSignal): Promise<SourceResult<FaaStatus>> =>
  fetchSource('faa-nas', { url: FAA_NAS, expect: 'xml', signal, cacheTtlSec: 240, validate: (b) => parseFaaNas(b) });

/* ── Wikidata: Militärflugplätze (AIR2) ───────────────────────────────── */
/**
 * Alle Einträge der Klasse Militärflugplatz (Q695850, mit Unterklassen wie Fliegerhorst, Heeresflugplatz, RAF-Station)
 * mit ICAO-Kennung (P239) und Lage (P625); dazu Staat, Namen, Betreiber (P137) und die Angaben, an denen ein
 * geschlossener Platz zu erkennen ist (P576, P3999, P5817). Gefiltert und abgeglichen wird in der App
 * (`modules/aviation/logic/airbases.ts`). Am 19.12.2026 geprüft: 1.578 Zeilen, 1.119 Einträge, 1,4 MB, 11 s.
 */
export const AIRBASE_QUERY = `SELECT ?item ?icao ?coord ?iso ?end ?closed ?state ?de ?en ?op ?opDe ?opEn WHERE {
  ?item wdt:P31/wdt:P279* wd:Q695850 ;
        wdt:P239 ?icao ;
        wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17/wdt:P297 ?iso }
  OPTIONAL { ?item wdt:P576 ?end }
  OPTIONAL { ?item wdt:P3999 ?closed }
  OPTIONAL { ?item wdt:P5817 ?state }
  OPTIONAL { ?item rdfs:label ?de FILTER(LANG(?de) = "de") }
  OPTIONAL { ?item rdfs:label ?en FILTER(LANG(?en) = "en") }
  OPTIONAL { ?item wdt:P137 ?op .
    OPTIONAL { ?op rdfs:label ?opDe FILTER(LANG(?opDe) = "de") }
    OPTIONAL { ?op rdfs:label ?opEn FILTER(LANG(?opEn) = "en") } }
}`;

/** Militärflugplätze laut Wikidata (CC0), eine Woche zwischengespeichert. Eine Antwort ganz ohne Einträge gilt als Fehler. */
export const fetchWikidataAirbases = async (signal?: AbortSignal): Promise<SourceResult<WikidataAirbase[]>> =>
  fetchSource('wikidata-airbases', {
    url: `${WIKIDATA_SPARQL}?format=json&query=${encodeURIComponent(AIRBASE_QUERY)}`, headers: { accept: 'application/sparql-results+json' },
    expect: 'json', signal, cacheTtlSec: 7 * DAY, timeoutMs: 90_000,
    validate: (b) => {
      const list = parseWikidataAirbases(b);
      if (!list.length) throw new Error('Wikidata: keine Militärflugplätze in der Antwort');
      return list;
    },
  });

/* ── Definitionen ─────────────────────────────────────────────────────── */
const counted = (n: number, what: Bi, extra = '') =>
  ({ ok: true, count: n, message: tr(`${n} ${what.de} empfangen${extra}`, `${n} ${what.en} received${extra}`) });
const PLANES: Bi = { de: 'Flugzeuge', en: 'aircraft' };
/** Testgebiet: 25 NM um Frankfurt am Main */
const TEST_AREA: QueryArea = {
  provider: 'adsblol', lat: 50.03, lon: 8.57, radiusNm: 25, neededNm: 25, bbox: [8, 49.6, 9.2, 50.5], areaDeg2: 1.08, cost: 1, tooLarge: false, note: null,
};
const trafficInterval = () => modeIntervalSec(currentMode(), getSetting('aviation.customSec'));

const unavailable = (d: Pick<SourceDef, 'id' | 'name' | 'publisher' | 'homepage' | 'license'> & { purpose: Bi; note: Bi; docsUrl?: string }): SourceDef => ({
  id: d.id, name: d.name, publisher: d.publisher, homepage: d.homepage, docsUrl: d.docsUrl, license: d.license, attribution: d.publisher,
  purpose: d.purpose, access: 'unavailable', accessNote: d.note, category: 'aviation', intervalSec: 0,
  test: async () => ({ ok: false, message: tr(d.note.de, d.note.en) }),
});

const defs: SourceDef[] = [
  {
    id: 'adsblol', name: 'adsb.lol', publisher: 'adsb.lol (Gemeinschaftsnetz von Empfängern)', category: 'aviation', access: 'free',
    purpose: {
      de: 'Live-Positionen des Flugverkehrs (ADS-B, MLAT) im Kartenausschnitt; militärisch gekennzeichnete Flugzeuge weltweit über /v2/mil',
      en: 'Live positions of air traffic (ADS-B, MLAT) in the map view; aircraft flagged as military worldwide via /v2/mil',
    },
    homepage: 'https://www.adsb.lol/', docsUrl: 'https://api.adsb.lol/docs', termsUrl: 'https://www.adsb.lol/docs/open-data/api/',
    license: 'ODbL 1.0', attribution: 'Flugdaten: adsb.lol, ODbL 1.0',
    optionalSecrets: ['adsblol'],
    accessNote: {
      de: 'Ohne Schlüssel 500 Abrufe am Tag je IP-Adresse, ein Abruf deckt höchstens 250 NM Radius ab. Die Ebene „Militärluftfahrt" ruft zusätzlich /v2/mil ab (Standard alle 5 Minuten) und zählt auf dasselbe Kontingent. Schlüssel (adsb.lol/mmb, Stand 19.12.2026 laut adsb.lol): „anonymous“ 500/Tag wie ohne Schlüssel (30 Tage gültig), „adhoc“ (kostenlos per Anfrageformular) 1.000/Tag, „feeder“ (eigener Empfänger) 7.200/Tag, Sponsor bis 360.000/Tag. Tagesfenster 24 h ab 00:00 UTC; maßgeblich sind die Kontingent-Header der Antworten.',
      en: 'Without a key 500 requests per day per IP address, one request covers at most 250 NM radius. The "Military aviation" layer additionally requests /v2/mil (every 5 minutes by default), counting against the same quota. Keys (adsb.lol/mmb, as of 19 Dec 2026 per adsb.lol): "anonymous" 500/day like no key (valid 30 days), "adhoc" (free via request form) 1,000/day, "feeder" (own receiver) 7,200/day, sponsor up to 360,000/day. Daily window 24 h from 00:00 UTC; the quota headers of the responses are authoritative.',
    },
    get intervalSec() { return trafficInterval(); }, minIntervalSec: 5, timeoutMs: 15_000,
    get dailyQuota() { return getSetting('aviation.dailyBudget'); },
    async test() {
      const { data } = await fetchAdsbLol(TEST_AREA, { cacheTtlSec: 0 });
      return counted(data.aircraft.length, PLANES, tr(' (25 NM um Frankfurt)', ' (25 NM around Frankfurt)'));
    },
  },
  {
    id: 'opensky', name: 'OpenSky Network', publisher: 'OpenSky Network Association', category: 'aviation', access: 'key',
    purpose: { de: 'Live-Positionen als Alternative zu adsb.lol (nur mit eigenem Zugang)', en: 'Live positions as an alternative to adsb.lol (own account only)' },
    homepage: 'https://opensky-network.org/', docsUrl: 'https://openskynetwork.github.io/opensky-api/rest.html', termsUrl: 'https://opensky-network.org/about/terms-of-use',
    license: 'OpenSky Terms of Use (nicht kommerziell)', attribution: 'The OpenSky Network, https://opensky-network.org',
    secrets: ['opensky_id', 'opensky_secret'],
    accessNote: {
      de: 'API-Client im OpenSky-Konto anlegen und Kennung (opensky_id) und Geheimnis (opensky_secret) hinterlegen. Abgerechnet wird in Credits nach Fläche des Ausschnitts. OpenSky kennzeichnet militärische Flugzeuge nicht: Mit OpenSky können sie in den zivilen Ebenen erscheinen; die Ebene „Militärluftfahrt" nutzt immer adsb.lol und übernimmt sie dann.',
      en: 'Create an API client in your OpenSky account and store its id (opensky_id) and secret (opensky_secret). Usage is billed in credits by area of the view. OpenSky does not flag military aircraft: with OpenSky they may appear in the civil layers; the "Military aviation" layer always uses adsb.lol and then takes them over.',
    },
    get intervalSec() { return trafficInterval(); }, minIntervalSec: 5, timeoutMs: 20_000, dailyQuota: 4000,
    async test() {
      const { data } = await fetchOpenSky({ ...TEST_AREA, provider: 'opensky' }, { cacheTtlSec: 0 });
      return counted(data.aircraft.length, PLANES, tr(' (Rechteck um Frankfurt)', ' (rectangle around Frankfurt)'));
    },
  },
  {
    id: 'adsbdb', name: 'adsbdb', publisher: 'adsbdb.com', category: 'aviation', access: 'free',
    purpose: { de: 'Muster, Kennzeichen, Halter und Routen zu einzelnen Flugzeugen', en: 'Type, registration, owner and routes of single aircraft' },
    homepage: 'https://www.adsbdb.com/', docsUrl: 'https://github.com/mrjackwills/adsbdb',
    license: 'Keine Datenlizenz genannt; nur Anzeige', attribution: 'Stammdaten und Routen: adsbdb.com',
    accessNote: {
      de: 'Abruf nur beim Öffnen eines Flugzeugs. Routen sind Planungsdaten und können veraltet sein.',
      en: 'Requested only when an aircraft is opened. Routes are planning data and may be outdated.',
    },
    intervalSec: DAY, minIntervalSec: 1, timeoutMs: 10_000,
    async test() {
      const route = await fetchAdsbdbRoute('DLH400');
      return route ? { ok: true, count: 1, message: tr(`Route DLH400: ${route.origin?.icao ?? '?'} – ${route.destination?.icao ?? '?'}`, `Route DLH400: ${route.origin?.icao ?? '?'} – ${route.destination?.icao ?? '?'}`) }
        : { ok: true, count: 0, message: tr('Antwort gültig, Route DLH400 unbekannt', 'Valid answer, route DLH400 unknown') };
    },
  },
  {
    id: 'hexdb', name: 'hexdb.io', publisher: 'hexdb.io', category: 'aviation', access: 'free',
    purpose: { de: 'Ersatz für Stammdaten und Routen, wenn adsbdb nichts liefert', en: 'Fallback for aircraft data and routes when adsbdb has nothing' },
    homepage: 'https://hexdb.io/', license: 'Keine Datenlizenz genannt; nur Anzeige', attribution: 'Stammdaten: hexdb.io',
    accessNote: { de: 'Routen werden selten aktualisiert; der Stand wird angezeigt.', en: 'Routes are rarely updated; their date is shown.' },
    intervalSec: DAY, minIntervalSec: 1, timeoutMs: 10_000,
    async test() {
      const a = await fetchHexdbAircraft('3c6444');
      return a ? { ok: true, count: 1, message: tr(`3C6444: ${a.registration ?? '?'} ${a.typeCode ?? ''}`, `3C6444: ${a.registration ?? '?'} ${a.typeCode ?? ''}`) }
        : { ok: true, count: 0, message: tr('Antwort gültig, 3C6444 unbekannt', 'Valid answer, 3C6444 unknown') };
    },
  },
  {
    id: 'aviationweather', name: 'Aviation Weather Center', publisher: 'NOAA / National Weather Service', category: 'aviation', access: 'free',
    purpose: { de: 'METAR und TAF weltweit', en: 'METAR and TAF worldwide' },
    homepage: 'https://aviationweather.gov/', docsUrl: 'https://aviationweather.gov/data/api/',
    license: 'Public Domain (US Government)', attribution: 'NOAA/NWS Aviation Weather Center',
    accessNote: { de: 'Der Anbieter begrenzt auf etwa 100 Abrufe je Minute.', en: 'The provider limits to about 100 requests per minute.' },
    intervalSec: 600, minIntervalSec: 60, timeoutMs: 15_000,
    async test() { return counted((await fetchMetars(['EDDH'])).data.length, { de: 'METAR', en: 'METAR' }, ' (EDDH)'); },
  },
  {
    id: 'ourairports', name: 'OurAirports', publisher: 'OurAirports (David Megginson)', category: 'aviation', access: 'free',
    purpose: { de: 'Flughäfen, Flugplätze und Hubschrauberlandeplätze weltweit', en: 'Airports, airfields and heliports worldwide' },
    homepage: 'https://ourairports.com/', docsUrl: 'https://ourairports.com/data/',
    license: 'Public Domain', attribution: 'OurAirports (ourairports.com)',
    accessNote: { de: 'Eine Datei von etwa 13 MB, wöchentlich neu geladen.', en: 'One file of about 13 MB, reloaded weekly.' },
    intervalSec: 7 * DAY, minIntervalSec: 3600, timeoutMs: 120_000,
    // ganze Datei, die Ebenen schneiden den Ausschnitt nur lokal aus: ein anderer Ausschnitt fragt nichts neu ab (FIX5)
    minViewportGapSec: 0,
    async test() { return counted((await fetchOurAirports()).data.length, { de: 'Plätze', en: 'airfields' }); },
  },
  {
    id: 'wikidata-airbases', name: 'Wikidata (Militärflugplätze)', publisher: 'Wikidata-Gemeinschaft (Wikimedia Foundation)', category: 'aviation', access: 'free',
    purpose: {
      de: 'Einordnung als Militärflugplatz, ICAO-Kennung, Betreiber und deutsche Namen; abgeglichen mit OurAirports',
      en: 'Classification as military airfield, ICAO code, operator and names; matched against OurAirports',
    },
    homepage: 'https://www.wikidata.org/wiki/Q695850', docsUrl: 'https://www.wikidata.org/wiki/Wikidata:SPARQL_query_service',
    termsUrl: 'https://www.wikidata.org/wiki/Wikidata:Licensing', license: 'CC0 1.0', attribution: 'Wikidata (CC0)',
    accessNote: {
      de: 'Eine Abfrage (etwa 1,4 MB, rund 10 s) je Woche. Wikidata führt auch aufgelassene Plätze ohne Schließdatum; gezeigt wird ein Platz deshalb nur, wenn OurAirports ihn unter derselben ICAO-Kennung als nicht geschlossen und mit militärischem Namen führt.',
      en: 'One query (about 1.4 MB, around 10 s) per week. Wikidata also lists abandoned airfields without a closing date; an airfield is therefore only shown if OurAirports lists it under the same ICAO code as not closed and with a military name.',
    },
    intervalSec: 7 * DAY, minIntervalSec: 3600, timeoutMs: 90_000,
    async test() {
      const { data } = await fetchWikidataAirbases();
      return counted(data.length, { de: 'Einträge mit ICAO-Kennung', en: 'entries with ICAO code' }, tr(`, davon ${data.filter((a) => a.country === 'DE').length} in Deutschland`, `, ${data.filter((a) => a.country === 'DE').length} of them in Germany`));
    },
  },
  {
    id: 'faa-nas', name: 'FAA NAS Status', publisher: 'Federal Aviation Administration', category: 'aviation', access: 'free',
    purpose: { de: 'Verspätungen, Bodenstopps und Sperrungen an US-Flughäfen', en: 'Delays, ground stops and closures at US airports' },
    homepage: 'https://nasstatus.faa.gov/', license: 'Public Domain (US Government)', attribution: 'FAA National Airspace System Status',
    accessNote: { de: 'Nur Flughäfen in den USA. Für Europa gibt es keine freie Quelle für Verspätungen.', en: 'US airports only. There is no free source for delays in Europe.' },
    intervalSec: 300, minIntervalSec: 60, timeoutMs: 15_000,
    async test() { return counted((await fetchFaaStatus()).data.entries.length, { de: 'Meldungen', en: 'notices' }); },
  },
  unavailable({
    id: 'airplanes-live', name: 'Airplanes.live', publisher: 'airplanes.live', homepage: 'https://airplanes.live/', license: 'Nicht geprüft',
    purpose: { de: 'Live-Positionen', en: 'Live positions' },
    note: {
      de: 'Die Schnittstelle verlangt seit 2026 einen Schlüssel (HTTP 403 „Missing or invalid API key"), die Webseite steht hinter einer Cloudflare-Prüfung. Ein Zugang ließ sich nicht prüfen.',
      en: 'The interface has required a key since 2026 (HTTP 403 "Missing or invalid API key"), the website is behind a Cloudflare check. Access could not be verified.',
    },
  }),
  unavailable({
    id: 'wingbits', name: 'Wingbits', publisher: 'Wingbits', homepage: 'https://wingbits.com/', license: 'Kommerzielle Bedingungen',
    purpose: { de: 'Live-Positionen und Flugzeuginformationen', en: 'Live positions and aircraft information' },
    note: {
      de: 'Kostenpflichtige Kundenschnittstelle. Ohne Konto weder Endpunkte noch Kontingente prüfbar, deshalb nicht angebunden.',
      en: 'Paid customer interface. Without an account neither endpoints nor quotas can be verified, so it is not connected.',
    },
  }),
  unavailable({
    id: 'flightradar24', name: 'Flightradar24 API', publisher: 'Flightradar24 AB', homepage: 'https://fr24api.flightradar24.com/', license: 'Kommerzielle Bedingungen',
    docsUrl: 'https://fr24api.flightradar24.com/docs',
    purpose: { de: 'Live-Positionen, Flugpläne', en: 'Live positions, schedules' },
    note: {
      de: 'Nur im kostenpflichtigen Abonnement mit Schlüssel. Ohne Zugang nicht prüfbar, deshalb nicht angebunden; die Webseite selbst darf nicht automatisch abgefragt werden.',
      en: 'Only with a paid subscription and key. Not verifiable without access, so it is not connected; the website itself must not be queried automatically.',
    },
  }),
  unavailable({
    id: 'adsb-receiver', name: 'Eigener ADS-B-Empfänger', publisher: 'Eigene Hardware', homepage: 'https://github.com/wiedehopf/readsb', license: 'Eigene Daten',
    purpose: { de: 'Positionen vom eigenen Empfänger im lokalen Netz', en: 'Positions from your own receiver on the local network' },
    note: {
      de: 'Der Rust-Kern sperrt private Netzadressen (Schutz vor SSRF). Ein eigener Empfänger bräuchte eine bewusst freigegebene Ausnahme; sie ist nicht eingeplant.',
      en: 'The Rust core blocks private network addresses (SSRF protection). An own receiver would need a deliberately granted exception; it is not planned.',
    },
  }),
];
export default defs;
