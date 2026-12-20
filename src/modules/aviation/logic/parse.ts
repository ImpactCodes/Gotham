/**
 * Parser der Luftfahrtquellen. Reine Funktionen ohne Abruf, geprüft gegen `docs/research/samples/`.
 * Unbrauchbare Struktur wirft (Abruf fehlgeschlagen); eine gültige leere Antwort ergibt eine leere Liste (keine Treffer).
 */
import { csvRows } from '@/core/parse/csv';
import { parseXml, textOf, type XmlNode } from '@/core/parse/xml';
import { classify, DB_FLAGS, isUav } from './classify';
import { flightLevel, mToFt, msToFpm, msToKt, SM_M } from './units';
import type {
  Aircraft, AircraftMaster, AircraftSnapshot, Airport, AirportRef, CloudLayer, FaaEntry, FaaStatus, FlightRoute, Metar, Taf, TafPeriod, Visibility,
  WikidataAirbase,
} from './types';

/* ── kleine Helfer ────────────────────────────────────────────────────── */
const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const secToMs = (v: unknown) => { const n = num(v); return n == null ? null : Math.round(n * 1000); };
const iso = (v: unknown) => { const s = str(v); if (!s) return null; const t = Date.parse(s); return Number.isNaN(t) ? null : t; };

function finish(base: Omit<Aircraft, 'id' | 'kind' | 'airframe' | 'group' | 'airline' | 'military' | 'uav' | 'interesting' | 'pia' | 'ladd' | 'flightLevel' | 'estimated'>): Aircraft {
  const c = classify(base);
  return {
    ...base,
    id: `${base.sourceId}:${base.hex}`,
    flightLevel: base.onGround ? null : flightLevel(base.altBaroFt),
    military: (base.dbFlags & DB_FLAGS.military) !== 0,
    uav: isUav(base),
    interesting: (base.dbFlags & DB_FLAGS.interesting) !== 0,
    pia: (base.dbFlags & DB_FLAGS.pia) !== 0,
    ladd: (base.dbFlags & DB_FLAGS.ladd) !== 0,
    estimated: false,
    ...c,
  };
}

/* ── adsb.lol (readsb-Format) ─────────────────────────────────────────── */
/** Ein Datensatz aus `ac[]`. Alle Felder sind optional; `alt_baro` ist Fuß oder der Text "ground". */
export function aircraftFromAdsbLol(r: Record<string, any>, reportedAt: number, fetchedAt: number): Aircraft | null {
  const hex = str(r.hex)?.toLowerCase();
  if (!hex) return null;
  const ground = r.alt_baro === 'ground';
  const seenPos = num(r.seen_pos);
  const seen = num(r.seen);
  const lat = num(r.lat);
  const lon = num(r.lon);
  const hasPos = lat != null && lon != null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  return finish({
    hex, sourceId: 'adsblol',
    callsign: str(r.flight), registration: str(r.r), typeCode: str(r.t)?.toUpperCase() ?? null, category: str(r.category)?.toUpperCase() ?? null,
    lat: hasPos ? lat : null, lon: hasPos ? lon : null,
    altBaroFt: ground ? null : num(r.alt_baro), altGeomFt: num(r.alt_geom), onGround: ground,
    gsKt: num(r.gs), iasKt: num(r.ias), tasKt: num(r.tas), mach: num(r.mach),
    trackDeg: num(r.track), headingDeg: num(r.true_heading),
    baroRateFpm: num(r.baro_rate), geomRateFpm: num(r.geom_rate),
    squawk: str(r.squawk), emergency: str(r.emergency),
    navQnhHpa: num(r.nav_qnh), navAltitudeFt: num(r.nav_altitude_mcp) ?? num(r.nav_altitude_fms),
    windDirDeg: num(r.wd), windKt: num(r.ws), oatC: num(r.oat),
    positionSource: str(r.type), originCountry: null,
    seenPosSec: hasPos ? seenPos : null, seenSec: seen,
    positionAt: hasPos ? reportedAt - Math.round((seenPos ?? 0) * 1000) : null,
    reportedAt, fetchedAt,
    rssi: num(r.rssi), messages: num(r.messages),
    dbFlags: num(r.dbFlags) ?? 0,
    raw: r,
  });
}

/** Antwort von `/v2/point`, `/v2/lat/…/lon/…/dist`, `/v2/hex` */
export function parseAdsbLol(body: unknown, fetchedAt: number): AircraftSnapshot {
  if (!isObj(body)) throw new Error('adsb.lol: Objekt erwartet');
  const list = body.ac ?? body.aircraft;
  if (!Array.isArray(list)) throw new Error(`adsb.lol: Liste „ac" fehlt${str(body.msg) ? ` (${body.msg})` : ''}`);
  // `now` kommt in Millisekunden; readsb-Dateien nennen Sekunden
  const stamp = num(body.now) ?? num(body.ctime);
  const reportedAt = stamp == null ? fetchedAt : stamp < 1e11 ? Math.round(stamp * 1000) : stamp;
  const aircraft = list.flatMap((r) => (isObj(r) ? [aircraftFromAdsbLol(r, reportedAt, fetchedAt)].filter((a): a is Aircraft => !!a) : []));
  if (list.length && !aircraft.length) throw new Error(`adsb.lol: ${list.length} Datensätze ohne Kennung`);
  return { provider: 'adsblol', reportedAt, fetchedAt, aircraft, total: num(body.total), message: str(body.msg) };
}

/* ── OpenSky (Zustandsvektoren in Metern und m/s) ─────────────────────── */
const OPENSKY_SOURCE = ['adsb', 'asterix', 'mlat', 'flarm'];
/** OpenSky-Kategorie (nur mit extended=1) in ADS-B-Emitterkategorien */
const OPENSKY_CATEGORY: Record<number, string> = {
  2: 'A1', 3: 'A2', 4: 'A3', 5: 'A4', 6: 'A5', 7: 'A6', 8: 'A7', 9: 'B1', 10: 'B2', 11: 'B3', 12: 'B4', 14: 'B6', 15: 'B7',
  16: 'C1', 17: 'C2', 18: 'C3', 19: 'C4', 20: 'C5',
};

export function parseOpenSky(body: unknown, fetchedAt: number): AircraftSnapshot {
  if (!isObj(body) || num(body.time) == null) throw new Error('OpenSky: Feld „time" fehlt');
  // Ohne Flugzeuge im Rechteck liefert OpenSky `states: null`
  if (body.states != null && !Array.isArray(body.states)) throw new Error('OpenSky: „states" ist keine Liste');
  const reportedAt = secToMs(body.time)!;
  const aircraft = ((body.states ?? []) as unknown[]).flatMap((s): Aircraft[] => {
    if (!Array.isArray(s)) return [];
    const hex = str(s[0])?.toLowerCase();
    if (!hex) return [];
    const lon = num(s[5]);
    const lat = num(s[6]);
    const hasPos = lat != null && lon != null;
    const positionAt = hasPos ? secToMs(s[3]) : null;
    const contactAt = secToMs(s[4]);
    const baroM = num(s[7]);
    const geoM = num(s[13]);
    const vel = num(s[9]);
    const vr = num(s[11]);
    return [finish({
      hex, sourceId: 'opensky', callsign: str(s[1]), registration: null, typeCode: null,
      category: OPENSKY_CATEGORY[num(s[17]) ?? -1] ?? null,
      lat: hasPos ? lat : null, lon: hasPos ? lon : null,
      altBaroFt: baroM == null || s[8] === true ? null : mToFt(baroM), altGeomFt: geoM == null ? null : mToFt(geoM), onGround: s[8] === true,
      gsKt: vel == null ? null : msToKt(vel), iasKt: null, tasKt: null, mach: null, trackDeg: num(s[10]), headingDeg: null,
      baroRateFpm: vr == null ? null : msToFpm(vr), geomRateFpm: null,
      squawk: str(s[14]), emergency: null, navQnhHpa: null, navAltitudeFt: null, windDirDeg: null, windKt: null, oatC: null,
      positionSource: OPENSKY_SOURCE[num(s[16]) ?? -1] ?? null, originCountry: str(s[2]),
      seenPosSec: positionAt == null ? null : Math.max(0, (reportedAt - positionAt) / 1000),
      seenSec: contactAt == null ? null : Math.max(0, (reportedAt - contactAt) / 1000),
      positionAt, reportedAt, fetchedAt, rssi: null, messages: null, dbFlags: 0, raw: s,
    })];
  });
  return { provider: 'opensky', reportedAt, fetchedAt, aircraft, total: null, message: null };
}

/* ── adsbdb und hexdb (Stammdaten, Routen) ────────────────────────────── */
/**
 * adsbdb antwortet bei unbekannten Kennungen mit `{"response":"unknown …"}` (null = keine Treffer).
 * Struktur aus `adsbdb_aircraft.json`; Fotos stammen von airport-data.com.
 */
export function parseAdsbdbAircraft(body: unknown, hex: string): AircraftMaster | null {
  if (!isObj(body) || !('response' in body)) throw new Error('adsbdb: Feld „response" fehlt');
  if (typeof body.response === 'string') return null;
  const a = body.response?.aircraft;
  if (!isObj(a)) throw new Error('adsbdb: Flugzeugdaten fehlen');
  return {
    hex: (str(a.mode_s) ?? hex).toLowerCase(), registration: str(a.registration), typeCode: str(a.icao_type), model: str(a.type),
    manufacturer: str(a.manufacturer), owner: str(a.registered_owner), operatorCode: str(a.registered_owner_operator_flag_code),
    country: str(a.registered_owner_country_iso_name), photoUrl: str(a.url_photo), photoThumbUrl: str(a.url_photo_thumbnail), sourceId: 'adsbdb',
  };
}

const airportRef = (a: unknown): AirportRef | null => (!isObj(a) ? null : {
  icao: str(a.icao_code), iata: str(a.iata_code), name: str(a.name), municipality: str(a.municipality), country: str(a.country_iso_name),
  lat: num(a.latitude), lon: num(a.longitude),
});

export function parseAdsbdbRoute(body: unknown, callsign: string): FlightRoute | null {
  if (!isObj(body) || !('response' in body)) throw new Error('adsbdb: Feld „response" fehlt');
  if (typeof body.response === 'string') return null;
  const r = body.response?.flightroute;
  if (!isObj(r)) throw new Error('adsbdb: Route fehlt');
  const al = isObj(r.airline) ? r.airline : null;
  return {
    callsign: str(r.callsign_icao) ?? str(r.callsign) ?? callsign, callsignIata: str(r.callsign_iata),
    airline: al ? { name: str(al.name), icao: str(al.icao), iata: str(al.iata), country: str(al.country_iso), callsign: str(al.callsign) } : null,
    origin: airportRef(r.origin), destination: airportRef(r.destination), sourceId: 'adsbdb', updatedAt: null,
  };
}

/** hexdb.io `/api/v1/aircraft/{hex}` (`hexdb_aircraft.json`). Ohne Treffer kommt eine Fehlermeldung statt `ModeS`. */
export function parseHexdbAircraft(body: unknown, hex: string): AircraftMaster | null {
  if (!isObj(body)) throw new Error('hexdb: Objekt erwartet');
  if (!str(body.ModeS)) {
    if ('error' in body || 'status' in body || Object.keys(body).length === 0) return null;
    throw new Error('hexdb: Feld „ModeS" fehlt');
  }
  return {
    hex: str(body.ModeS)!.toLowerCase() || hex, registration: str(body.Registration), typeCode: str(body.ICAOTypeCode), model: str(body.Type),
    manufacturer: str(body.Manufacturer), owner: str(body.RegisteredOwners), operatorCode: str(body.OperatorFlagCode), country: null,
    photoUrl: null, photoThumbUrl: null, sourceId: 'hexdb',
  };
}

/** hexdb.io `/api/v1/route/icao/{callsign}`: `{"route":"EDDF-KJFK","updatetime":…}` (Bericht A, keine Probe) */
export function parseHexdbRoute(body: unknown, callsign: string): FlightRoute | null {
  if (!isObj(body)) throw new Error('hexdb: Objekt erwartet');
  const route = str(body.route);
  if (!route) {
    if ('error' in body || 'status' in body || Object.keys(body).length === 0) return null;
    throw new Error('hexdb: Feld „route" fehlt');
  }
  const stops = route.split('-').map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z0-9]{3,4}$/.test(s));
  if (stops.length < 2) return null;
  const ref = (icao: string): AirportRef => ({ icao, iata: null, name: null, municipality: null, country: null, lat: null, lon: null });
  const updated = num(body.updatetime);
  return {
    callsign: str(body.flight) ?? callsign, callsignIata: null, airline: null, origin: ref(stops[0]), destination: ref(stops[stops.length - 1]),
    sourceId: 'hexdb', updatedAt: updated == null ? null : updated < 1e11 ? updated * 1000 : updated,
  };
}

/* ── aviationweather.gov ──────────────────────────────────────────────── */
function visibility(v: unknown): Visibility | null {
  if (v == null || v === '') return null;
  const plus = typeof v === 'string' && v.trim().endsWith('+');
  const sm = num(typeof v === 'string' ? v.replace('+', '') : v);
  return sm == null ? null : { sm, plus, m: Math.round(sm * SM_M) };
}
const clouds = (list: unknown): CloudLayer[] =>
  Array.isArray(list) ? list.filter(isObj).map((c) => ({ cover: str(c.cover) ?? '', baseFt: num(c.base) })).filter((c) => c.cover) : [];
const wind = (dir: unknown) => ({ windDirDeg: dir === 'VRB' ? null : num(dir), windVariable: dir === 'VRB' });

export function parseMetars(body: unknown): Metar[] {
  if (!Array.isArray(body)) throw new Error('METAR: Liste erwartet');
  return body.filter(isObj).flatMap((m) => {
    const station = str(m.icaoId);
    if (!station) return [];
    return [{
      station, name: str(m.name), lat: num(m.lat), lon: num(m.lon), elevationM: num(m.elev),
      observedAt: secToMs(m.obsTime), receivedAt: iso(m.receiptTime), tempC: num(m.temp), dewpointC: num(m.dewp),
      ...wind(m.wdir), windKt: num(m.wspd), gustKt: num(m.wgst), visibility: visibility(m.visib), qnhHpa: num(m.altim),
      weather: str(m.wxString), clouds: clouds(m.clouds), flightCategory: str(m.fltCat), raw: str(m.rawOb) ?? '',
    }];
  });
}

export function parseTafs(body: unknown): Taf[] {
  if (!Array.isArray(body)) throw new Error('TAF: Liste erwartet');
  return body.filter(isObj).flatMap((t) => {
    const station = str(t.icaoId);
    if (!station) return [];
    const periods: TafPeriod[] = (Array.isArray(t.fcsts) ? t.fcsts : []).filter(isObj).map((f: Record<string, any>) => ({
      from: secToMs(f.timeFrom), to: secToMs(f.timeTo), becoming: secToMs(f.timeBec), change: str(f.fcstChange), probability: num(f.probability),
      ...wind(f.wdir), windKt: num(f.wspd), gustKt: num(f.wgst), visibility: visibility(f.visib), weather: str(f.wxString), clouds: clouds(f.clouds),
    }));
    return [{
      station, name: str(t.name), issuedAt: iso(t.issueTime), validFrom: secToMs(t.validTimeFrom), validTo: secToMs(t.validTimeTo),
      periods, raw: str(t.rawTAF) ?? '',
    }];
  });
}

/* ── FAA NAS Status (nur USA) ─────────────────────────────────────────── */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** „Thu Dec 17 20:56:37 2026 GMT" */
export function faaUpdateTime(s: string | null): number | null {
  const m = /([A-Za-z]{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(\d{4})/.exec(s ?? '');
  const month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  return m && month >= 0 ? Date.UTC(+m[6], month, +m[2], +m[3], +m[4], +m[5]) : null;
}
/** „Dec 16 at 07:30 UTC." ohne Jahr: das Jahr, das dem Bezugszeitpunkt am nächsten liegt */
export function faaDayTime(s: string | null, ref: number | null): number | null {
  const m = /([A-Za-z]{3})\s+(\d{1,2})\s+at\s+(\d{1,2}):(\d{2})/i.exec(s ?? '');
  const month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  if (!m || month < 0 || ref == null) return null;
  const year = new Date(ref).getUTCFullYear();
  const options = [year - 1, year, year + 1].map((y) => Date.UTC(y, month, +m[2], +m[3], +m[4]));
  return options.reduce((best, t) => (Math.abs(t - ref) < Math.abs(best - ref) ? t : best));
}
/** NOTAM-Gültigkeit „2612160730-2612181415" (JJMMTThhmm, UTC) */
export function notamPeriod(text: string | null): { start: number | null; end: number | null } {
  const m = /\b(\d{10})-(\d{10}|PERM)\b/.exec(text ?? '');
  const at = (v: string) => Date.UTC(2000 + +v.slice(0, 2), +v.slice(2, 4) - 1, +v.slice(4, 6), +v.slice(6, 8), +v.slice(8, 10));
  return m ? { start: at(m[1]), end: m[2] === 'PERM' ? null : at(m[2]) } : { start: null, end: null };
}
/** „3 hours and 36 minutes" → 216 */
export function durationMin(s: string | null | undefined): number | null {
  if (!s) return null;
  const h = /(\d+)\s*hour/i.exec(s);
  const m = /(\d+)\s*min/i.exec(s);
  return h || m ? (h ? +h[1] * 60 : 0) + (m ? +m[1] : 0) : null;
}

function kindOfDelay(name: string): FaaEntry['kind'] {
  const n = name.toLowerCase();
  if (n.includes('ground delay')) return 'ground-delay';
  if (n.includes('ground stop')) return 'ground-stop';
  if (n.includes('closure')) return 'closure';
  if (n.includes('arrival') || n.includes('departure') || n.includes('delay')) return 'delay';
  return 'other';
}

/** Alle Textfelder eines Eintrags; verschachtelte Elemente als „Element.Feld", Attribute als „Element@Attribut". */
function fieldsOf(node: XmlNode, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  for (const c of node.children) {
    const key = prefix ? `${prefix}.${c.local}` : c.local;
    for (const [k, v] of Object.entries(c.attrs)) out[`${key}@${k}`] = v;
    if (c.children.length) fieldsOf(c, key, out);
    else out[key] = textOf(c);
  }
  return out;
}

/**
 * `airport-status-information` (`faa_nas_status.xml`). Unbekannte Meldungsarten werden allgemein gelesen, damit neue
 * Rubriken nicht verloren gehen. Einträge ohne Flughafenkennung (z. B. Luftraum-Programme) entfallen.
 */
export function parseFaaNas(body: unknown): FaaStatus {
  if (typeof body !== 'string') throw new Error('FAA: Text erwartet');
  const root = parseXml(body);
  if (root.local !== 'AIRPORT_STATUS_INFORMATION') throw new Error('FAA: AIRPORT_STATUS_INFORMATION fehlt');
  const child = (n: XmlNode, name: string) => n.children.find((c) => c.local === name);
  const update = child(root, 'Update_Time');
  const updatedAt = update ? faaUpdateTime(textOf(update)) : null;
  const entries: FaaEntry[] = [];
  for (const type of root.children.filter((c) => c.local === 'Delay_type')) {
    const nameNode = child(type, 'Name');
    const typeName = nameNode ? textOf(nameNode) : '';
    const kind = kindOfDelay(typeName);
    for (const listNode of type.children.filter((c) => c.local !== 'Name')) {
      for (const item of listNode.children) {
        const fields = fieldsOf(item);
        const arpt = fields.ARPT?.trim().toUpperCase();
        if (!arpt) continue;
        const dirKey = Object.keys(fields).find((k) => k.endsWith('@Type'));
        const base = dirKey ? dirKey.slice(0, -'@Type'.length) : null;
        const notam = notamPeriod(fields.Reason ?? null);
        entries.push({
          kind, typeName, arpt, reason: fields.Reason ?? null,
          avgMin: durationMin(fields.Avg), minMin: durationMin(base ? fields[`${base}.Min`] : fields.Min),
          maxMin: durationMin(base ? fields[`${base}.Max`] : fields.Max), trend: (base ? fields[`${base}.Trend`] : fields.Trend) ?? null,
          direction: dirKey ? fields[dirKey] : null,
          start: notam.start ?? faaDayTime(fields.Start ?? null, updatedAt),
          end: notam.end ?? faaDayTime(fields.Reopen ?? fields.End_Time ?? null, updatedAt),
          fields,
        });
      }
    }
  }
  return { updatedAt, entries };
}

/* ── Wikidata: Militärflugplätze ──────────────────────────────────────── */
/** Nutzungszustände (P5817), die einen Platz nicht ausschließen: in Benutzung, aktiv, öffentlich zugänglich */
export const AIRBASE_OPEN_STATES: ReadonlySet<string> = new Set(['Q55654238', 'Q29415466', 'Q55570821']);

const qidOf = (v: unknown) => /\/(Q\d+)$/.exec(str(v) ?? '')?.[1] ?? null;
const POINT = /^Point\(\s*(-?\d+(?:\.\d+)?(?:[eE]-?\d+)?)\s+(-?\d+(?:\.\d+)?(?:[eE]-?\d+)?)\s*\)$/;

/**
 * SPARQL-Antwort (`application/sparql-results+json`) der Abfrage `AIRBASE_QUERY`: eine Zeile je Kombination aus Kennung,
 * Koordinate, Betreiber und Zustand. Zusammengefasst je Eintrag; ohne gültige ICAO-Kennung oder Lage entfällt er.
 */
export function parseWikidataAirbases(body: unknown): WikidataAirbase[] {
  const rows = isObj(body) && isObj(body.results) ? body.results.bindings : undefined;
  if (!Array.isArray(rows)) throw new Error('Wikidata: „results.bindings" fehlt');
  const val = (r: Record<string, any>, k: string) => (isObj(r[k]) ? str(r[k].value) : null);
  const byQid = new Map<string, WikidataAirbase>();
  for (const r of rows) {
    if (!isObj(r)) continue;
    const qid = qidOf(val(r, 'item'));
    if (!qid) continue;
    let e = byQid.get(qid);
    if (!e) byQid.set(qid, (e = { qid, icao: [], coords: [], country: null, labelDe: null, labelEn: null, operators: [], closed: false }));
    const icao = val(r, 'icao')?.toUpperCase();
    if (icao && /^[A-Z0-9]{4}$/.test(icao) && !e.icao.includes(icao)) e.icao.push(icao);
    const m = POINT.exec(val(r, 'coord') ?? '');
    if (m) {
      const lon = Number(m[1]), lat = Number(m[2]);
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !e.coords.some((c) => c.lat === lat && c.lon === lon)) e.coords.push({ lat, lon });
    }
    e.country ??= val(r, 'iso')?.toUpperCase() ?? null;
    e.labelDe ??= val(r, 'de');
    e.labelEn ??= val(r, 'en');
    const op = qidOf(val(r, 'op'));
    if (op && !e.operators.some((o) => o.qid === op)) e.operators.push({ qid: op, de: val(r, 'opDe'), en: val(r, 'opEn') });
    const state = qidOf(val(r, 'state'));
    if (val(r, 'end') || val(r, 'closed') || (state && !AIRBASE_OPEN_STATES.has(state))) e.closed = true;
  }
  return [...byQid.values()].filter((e) => e.icao.length && e.coords.length);
}

/* ── OurAirports ──────────────────────────────────────────────────────── */
const AIRPORT_TYPES = new Set(['large_airport', 'medium_airport', 'small_airport', 'heliport', 'seaplane_base']);
const REQUIRED = ['ident', 'type', 'name', 'latitude_deg', 'longitude_deg'];

/** `airports.csv`. Geschlossene Plätze und Ballonstartplätze entfallen. */
export function parseOurAirports(text: unknown): Airport[] {
  if (typeof text !== 'string') throw new Error('OurAirports: Text erwartet');
  // Zeilenweise lesen: Die Datei hat rund 80.000 Zeilen und 13 MB
  const rows = csvRows(text);
  const first = rows.next();
  const head: string[] | undefined = first.done ? undefined : first.value;
  if (!head || REQUIRED.some((c) => !head.includes(c))) throw new Error('OurAirports: Spalten fehlen');
  const col = Object.fromEntries(head.map((h, i) => [h, i])) as Record<string, number>;
  const get = (r: string[], c: string) => (col[c] == null ? null : (r[col[c]] ?? '').trim() || null);
  const out: Airport[] = [];
  for (const r of rows) {
    const type = get(r, 'type');
    const lat = num(get(r, 'latitude_deg'));
    const lon = num(get(r, 'longitude_deg'));
    const ident = get(r, 'ident');
    if (!type || !AIRPORT_TYPES.has(type) || lat == null || lon == null || !ident) continue;
    out.push({
      ident, type: type as Airport['type'], name: get(r, 'name') ?? ident, lat, lon, elevationFt: num(get(r, 'elevation_ft')),
      country: get(r, 'iso_country'), region: get(r, 'iso_region'), municipality: get(r, 'municipality'),
      scheduledService: get(r, 'scheduled_service') === 'yes', icao: get(r, 'icao_code'), iata: get(r, 'iata_code'),
      gps: get(r, 'gps_code'), local: get(r, 'local_code'), homeLink: get(r, 'home_link'), wikipedia: get(r, 'wikipedia_link'),
    });
  }
  return out;
}
