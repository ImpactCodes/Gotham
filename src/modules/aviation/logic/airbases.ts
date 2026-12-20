/**
 * Militärflugplätze (AIR2) aus zwei offenen Quellen, nur wo beide übereinstimmen („lieber weniger, aber richtige"):
 *
 * 1. Wikidata (CC0) führt den Platz als Militärflugplatz (Klasse Q695850 oder Unterklasse) mit ICAO-Kennung und Lage und
 *    nennt weder Auflösung (P576) noch Schließung (P3999) noch einen Nutzungszustand außer Betrieb (P5817).
 * 2. OurAirports (Public Domain) kennt unter derselben ICAO-Kennung einen nicht geschlossenen Platz höchstens 10 km von der
 *    Wikidata-Lage entfernt.
 * 3. Der heutige Name in OurAirports ist militärisch („Air Base", „Army Airfield", „RAF …", „Naval Air Station" …), oder der
 *    Platz liegt in Deutschland und seine Kennung beginnt mit ET (Vorsilbe militärischer Flugplätze; ED ist zivil).
 *    Schlagwörter zählen nicht: Dort stehen oft frühere Namen („RAF Dunkeswell" für einen heute zivilen Platz).
 *
 * Warum beide: Wikidata führt viele aufgelassene Plätze ohne Schließdatum (Hahn, Bitburg, Eggebek, Husum); Leck trägt dort
 * noch die Kennung ETNL, die heute Rostock-Laage hat. OurAirports allein kennt keine Einordnung „militärisch".
 * Geprüft am 19.12.2026 mit der vollen Wikidata-Antwort (1.119 Einträge) und OurAirports (72.734 Plätze): 521 Plätze weltweit,
 * 29 in Deutschland (alle aktive Fliegerhorste, Heeres- und US-Flugplätze); ausgelassen 160 geschlossen, 103 ohne Platz in
 * OurAirports, 15 zu weit entfernt, 312 ohne militärischen Namen.
 * OpenStreetMap (`military=airfield`) ist nicht angebunden: Eine weltweite Overpass-Abfrage ist schwer und der Dienst oft
 * überlastet; der Abgleich mit OurAirports bräuchte dieselben Regeln.
 *
 * Lage und Kennungen kommen aus OurAirports (Bezugspunkt des Flugplatzes), Namen und Betreiber aus Wikidata.
 * Doppelte Wikidata-Einträge desselben Platzes werden über die OurAirports-Kennung zusammengeführt.
 */
import { distanceKm } from '@/core/format';
import { fetchWikidataAirbases } from '@/sources/aviation.source';
import { airportIndex, type AirportIndex } from './airports';
import type { Airport, MilitaryAirfield, WikidataAirbase } from './types';

/** Höchster Abstand zwischen der Lage in Wikidata und in OurAirports */
export const AIRBASE_MATCH_KM = 10;

/** Wörter für militärische Flugplätze in Namen (mehrsprachig, ganze Wörter) */
const MIL_WORDS = /(?<![\p{L}\p{N}])(?:air ?base|air ?force|army|naval|navy|marine corps|air station|military|militar|militär|fliegerhorst|heeresflugplatz|marineflieger\p{L}*|joint base|space force base|air reserve|air guard|base a[ée]rea|base a[ée]rienne|aeronaval|base de avia[cç][aã]o|fuerza a[ée]rea)(?![\p{L}\p{N}])/iu;
/** Abkürzungen nur in Großschreibung, sonst träfe „nas" in „Aménas" */
const MIL_ABBR = /(?<![\p{L}\p{N}])(?:AFB|NAS|NAWS|MCAS|RAF|RAAF|RNZAF|RCAF|CFB|RNAS|JGSDF|JMSDF|JASDF|INS|PAF|RoAF)(?![\p{L}\p{N}])/u;
/** Name meldet selbst, dass der Platz nicht mehr betrieben wird */
const NOT_ACTIVE = /(?<![\p{L}\p{N}])(?:former|closed|disused|abandoned|ehemalig\p{L}*)(?![\p{L}\p{N}])/iu;

/** Beleg in OurAirports, dass der Platz heute militärisch ist; null ohne Beleg */
export function militaryEvidence(a: Pick<Airport, 'name' | 'ident' | 'country'>): MilitaryAirfield['evidence'] | null {
  if (NOT_ACTIVE.test(a.name)) return null;
  if (a.country === 'DE' && /^ET[A-Z]{2}$/.test(a.ident)) return 'et-prefix';
  return MIL_WORDS.test(a.name) || MIL_ABBR.test(a.name) ? 'name' : null;
}

export interface AirbaseSkipped {
  /** laut Wikidata aufgelöst, geschlossen oder außer Betrieb */
  closed: number;
  /** kein nicht geschlossener Platz unter der Kennung in OurAirports */
  noAirport: number;
  /** Platz unter der Kennung liegt weiter als `AIRBASE_MATCH_KM` entfernt (andere Kennung derselben Buchstaben) */
  far: number;
  /** OurAirports nennt den Platz heute nicht militärisch */
  noEvidence: number;
}

export interface AirbaseMatch { airfields: MilitaryAirfield[]; skipped: AirbaseSkipped }

/** Gleicht Wikidata mit OurAirports ab (Regeln oben). Reine Funktion. */
export function combineAirbases(list: WikidataAirbase[], index: Pick<AirportIndex, 'byIcao' | 'byIdent'>): AirbaseMatch {
  const skipped: AirbaseSkipped = { closed: 0, noAirport: 0, far: 0, noEvidence: 0 };
  const byIdent = new Map<string, MilitaryAirfield>();
  for (const w of list) {
    if (w.closed) { skipped.closed++; continue; }
    let best: { a: Airport; km: number } | null = null;
    for (const code of w.icao) {
      for (const a of new Set([index.byIcao.get(code), index.byIdent.get(code)])) {
        if (!a) continue;
        for (const c of w.coords) {
          const km = distanceKm(c.lat, c.lon, a.lat, a.lon);
          if (!best || km < best.km) best = { a, km };
        }
      }
    }
    if (!best) { skipped.noAirport++; continue; }
    if (best.km > AIRBASE_MATCH_KM) { skipped.far++; continue; }
    const a = best.a;
    const evidence = militaryEvidence(a);
    if (!evidence) { skipped.noEvidence++; continue; }
    const prev = byIdent.get(a.ident);
    if (prev) {
      prev.wikidata.push(w.qid);
      prev.nameDe ??= w.labelDe;
      prev.nameEn ??= w.labelEn;
      for (const o of w.operators) if (!prev.operators.some((p) => p.qid === o.qid)) prev.operators.push(o);
      prev.offsetKm = Math.min(prev.offsetKm, +best.km.toFixed(2));
      continue;
    }
    byIdent.set(a.ident, {
      ident: a.ident, icao: (a.icao ?? a.gps ?? w.icao.find((c) => c === a.ident) ?? w.icao[0]).toUpperCase(), iata: a.iata,
      name: a.name, nameDe: w.labelDe, nameEn: w.labelEn, lat: a.lat, lon: a.lon, country: a.country ?? w.country, municipality: a.municipality,
      type: a.type, elevationFt: a.elevationFt, operators: [...w.operators], wikidata: [w.qid], offsetKm: +best.km.toFixed(2), evidence,
    });
  }
  const airfields = [...byIdent.values()].sort((x, y) => (x.country ?? '').localeCompare(y.country ?? '') || x.name.localeCompare(y.name));
  return { airfields, skipped };
}

export interface MilitaryAirfieldIndex extends AirbaseMatch {
  byIdent: Map<string, MilitaryAirfield>;
  /** Abruf der Wikidata-Liste (die Flughafenliste hat ihren eigenen Stand) */
  fetchedAt: number;
  stale: boolean;
}

let loading: Promise<MilitaryAirfieldIndex> | null = null;
let loadedAt = 0;
const RELOAD_MS = 24 * 3_600_000;

/**
 * Militärflugplätze; einmal je Sitzung abgeglichen (der Kern hält die Wikidata-Antwort eine Woche, OurAirports ebenso).
 * Mehrere Aufrufer teilen sich den Abruf; ein Fehler wird nicht gemerkt, der nächste Aufruf versucht es neu.
 * Fehlt eine der beiden Quellen, gibt es keine Liste: Ohne Abgleich wären die Einträge nicht belegt.
 */
export function militaryAirfields(signal?: AbortSignal): Promise<MilitaryAirfieldIndex> {
  if (!loading || Date.now() - loadedAt > RELOAD_MS) {
    loadedAt = Date.now();
    const p = Promise.all([fetchWikidataAirbases(), airportIndex()]).then(([wd, index]) => {
      const match = combineAirbases(wd.data, index);
      return { ...match, byIdent: new Map(match.airfields.map((m) => [m.ident, m])), fetchedAt: wd.fetchedAt, stale: wd.stale || index.stale };
    });
    loading = p;
    p.catch(() => { if (loading === p) loading = null; });
  }
  const p = loading;
  if (!signal) return p;
  return new Promise((resolve, reject) => {
    const stop = () => reject(new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** Für Tests: Liste direkt setzen oder vergessen */
export function setMilitaryAirfieldIndex(index: MilitaryAirfieldIndex | null): void {
  loading = index ? Promise.resolve(index) : null;
  loadedAt = index ? Date.now() : 0;
}

/** Ein Militärflugplatz zur OurAirports-Kennung, nur wenn die Liste schon geladen ist (löst keinen Abruf aus) */
export async function knownMilitaryAirfield(ident: string): Promise<MilitaryAirfield | null> {
  if (!loading) return null;
  try { return (await loading).byIdent.get(ident.toUpperCase()) ?? null; } catch { return null; }
}
