/**
 * Suche nach Einrichtungen und Gewerbe in einem Kreis oder Rechteck, gemeinsam für die Umgebungssuche und die Kartenebenen.
 *
 * Reihenfolge je Kategorie:
 *  1. Geoapify Places (mit Schlüssel) für alle dort belegten Kategorien.
 *  2. Overpass für den Rest und als Ausweichweg: zuerst der Zwischenspeicher (Kacheln 0,02°, 30 min), dann die Ausweichkette
 *     der öffentlichen Instanzen (`overpass.ts`), nur für die fehlenden Kacheln.
 *  3. Antwortet keine Instanz: ein höchstens 24 h alter Stand aus dem Zwischenspeicher, falls er das ganze Gebiet abdeckt
 *     (als veraltet gekennzeichnet), sonst Photon als ehrliches Teilergebnis (höchstens 50 nächste Objekte).
 *  4. Webcams aus dem Webcam-Modul.
 * Jeder Anbieterlauf steht mit Ergebnis oder Ausfallgrund in `runs`, die Herkunft der Orte in `origin`.
 */
import { tr } from '@/core/i18n';
import { inBBox } from '@/core/layer-runtime';
import { registry } from '@/core/registry-store';
import { isAbort, SourceError } from '@/core/source';
import type { BBox, Bi } from '@/core/types';
import { distance } from '@/modules/map/logic/geo';
import { useCatalog } from '@/modules/webcams/logic/catalog';
import { LISTED_AT, OWN_SOURCE } from '@/modules/webcams/logic/providers';
import { statusOf } from '@/modules/webcams/logic/status';
import { fetchGeoapifyPlaces, fetchPhotonPlaces, PHOTON_MAX_RESULTS } from '@/sources/poi.source';
import { categoryDef, photonCategories, splitCategories } from './categories';
import { hullOf, inRange, rangeBBox, readKeyed, readTiles, tileRange, writeKeyed, writeTiles, type OverpassSource, type TileEntry } from './cache';
import { overpassBusy, overpassIdle, photonTurn } from './chain';
import { deadline, type Deadline } from './deadline';
import { asPoiError, buildOverpassQuery, failureText, OVERPASS_CHAIN_BUDGET_MS, OVERPASS_LIMIT, runOverpass, type OverpassRun } from './overpass';
import { geoapifyPlace, osmPlace, photonPlace, PoiError, type OsmElement, type PhotonFeature } from './parse';
import type { Dropped, OverpassAttempt, Place, PoiCategory, PoiFailureInfo, PoiOrigin, PoiProvider, ProviderRun } from './types';

export type PoiArea = { kind: 'circle'; lat: number; lon: number; radiusM: number } | { kind: 'bbox'; bbox: BBox };

export interface PoiSearch {
  places: Place[];
  runs: ProviderRun[];
  /** Kategorien, für die kein Anbieter geantwortet hat */
  failures: PoiFailureInfo[];
  /** Kategorien, die nur als Teilergebnis beantwortet sind (Photon) */
  subset: PoiCategory[];
  origin: PoiOrigin | null;
  dropped: Dropped;
  fetchedAt: number;
  stale: boolean;
}

export interface PoiSearchOptions {
  signal?: AbortSignal;
  lang?: 'de' | 'en';
  overpassRetries?: number;
  retryDelayMs?: number;
  geoapifyLimit?: number;
  /** Höchstzahl der Overpass-Objekte je Antwort (Standard 2000) */
  overpassLimit?: number;
  /**
   * Festes Zeitlimit der ganzen Suche in ms (Kartenebenen). Danach endet sie mit dem, was da ist; ausstehende Anbieter stehen als
   * „Zeitüberschreitung“ in `runs`/`failures`. Geoapify bekommt höchstens die Hälfte, Photon behält `PHOTON_RESERVE_MS`.
   * Ohne Angabe begrenzen die Zeitgrenzen des Kerns und der Zeitrahmen der Overpass-Kette (60 s, samt Warten).
   */
  budgetMs?: number;
}

/** Rest des Zeitlimits, den Photon als Ausweichweg nach Overpass behält (Wartezeit bis 6 s plus Abruf) */
export const PHOTON_RESERVE_MS = 12_000;

/** Abbruch durch das Zeitlimit als Ausfall „Zeitüberschreitung“ des Anbieters; ein Abbruch des Aufrufers bleibt ein Abbruch */
function timedOut(e: unknown, limit: Deadline | null, sourceId: string): unknown {
  if (!limit?.expired() || !isAbort(e)) return e;
  return new PoiError('timeout', new SourceError('timeout', sourceId, tr(
    'Keine Antwort innerhalb des Zeitlimits der Suche.',
    'No answer within the time limit of the search.',
  )));
}

/** Entfernung in Metern vom Mittelpunkt, selbst gerechnet (Großkreis) */
export const distanceM = (from: { lat: number; lon: number }, to: { lat: number; lon: number }) => distance([from.lon, from.lat], [to.lon, to.lat]);

function inArea(area: PoiArea, p: { lat: number; lon: number }): { inside: boolean; distanceM: number | null } {
  if (area.kind === 'bbox') return { inside: inBBox(area.bbox, p.lon, p.lat), distanceM: null };
  const d = distanceM(area, p);
  return { inside: d <= area.radiusM, distanceM: Math.round(d) };
}

/** Rechteck um einen Kreis */
function circleBBox(lat: number, lon: number, radiusM: number): BBox {
  const dLat = radiusM / 110_540;
  const dLon = radiusM / (111_320 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
  return [Math.max(-180, lon - dLon), Math.max(-90, lat - dLat), Math.min(180, lon + dLon), Math.min(90, lat + dLat)];
}

/** Öffentliche Kameras im Gebiet aus dem Webcam-Modul. Eigene Kameras des Nutzers gehören nicht dazu. */
export function webcamPlaces(area: PoiArea, now = Date.now()): Place[] {
  const { groups, checks } = useCatalog.getState();
  const out: Place[] = [];
  for (const c of Object.values(groups).flat()) {
    if (c.sourceId === OWN_SOURCE || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) continue;
    const at = inArea(area, c);
    if (!at.inside) continue;
    const source = registry.sources.get(c.sourceId);
    out.push({
      id: `webcam:${c.id}`, osmKey: null, name: c.name, category: 'webcam', lat: c.lat, lon: c.lon, distanceM: at.distanceM,
      address: [c.city, c.country].filter(Boolean).join(', ') || null, openingHours: null, website: c.pageUrl || null,
      phone: null, email: null, operator: c.operator || null, cuisine: null, provider: 'webcams', sourceId: c.sourceId,
      sourceName: source?.name ?? c.operator ?? 'Webcam', attribution: c.license || source?.attribution || c.operator,
      // Stand der Kameraliste, wenn weder Prüfung noch Abruf vorliegt
      fetchedAt: checks[c.id]?.at ?? c.fetchedAt ?? LISTED_AT, stale: false, osmUrl: null,
      cameraId: c.id, cameraStatus: statusOf(c, checks[c.id], now),
    });
  }
  return out;
}

/* ── Herkunft in Worten ───────────────────────────────────────────────── */
/** Name eines Anbieters für Listen und Quellenstempel (ersetzt die eigene Zuordnung der Oberfläche, die Photon nicht kennt) */
export const poiProviderLabel = (p: PoiProvider): string =>
  p === 'geoapify' ? 'Geoapify' : p === 'overpass' ? tr('OpenStreetMap über Overpass', 'OpenStreetMap via Overpass')
  : p === 'photon' ? tr('Photon (komoot), Teilergebnis', 'Photon (komoot), partial result') : tr('Webcam-Verzeichnis der App', "App's webcam directory");

const PHOTON_PARTIAL: Bi = {
  de: `Photon (komoot), Teilergebnis: höchstens ${PHOTON_MAX_RESULTS} nächste Objekte je Abruf, nur Name und Anschrift`,
  en: `Photon (komoot), partial result: at most ${PHOTON_MAX_RESULTS} nearest objects per request, name and address only`,
};
const fmtDay = (t: number) => { const d = new Date(t); return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}. ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const sourceName = (s: OverpassSource) => `OpenStreetMap (Overpass: ${s.host})`;

/** „OpenStreetMap über maps.mail.ru (VK Maps)", mit Datenstand, wenn er älter als zwei Stunden ist */
function overpassLabel(sources: OverpassSource[], o: { fromCache: boolean; stale: boolean; fetchedAt: number }): Bi {
  const unique = [...new Map(sources.map((s) => [s.host, s])).values()];
  const via = unique.map((s) => `${s.host} (${s.operator})`).join(unique.length > 1 ? ' + ' : '');
  const oldest = Math.min(...unique.map((s) => s.osmBase ?? Number.POSITIVE_INFINITY));
  const dataAt = Number.isFinite(oldest) && Date.now() - oldest > 2 * 3_600_000 ? oldest : null;
  const de = [`OpenStreetMap über ${via}`];
  const en = [`OpenStreetMap via ${via}`];
  if (dataAt) { de.push(`Datenstand ${fmtDay(dataAt)}`); en.push(`data as of ${fmtDay(dataAt)}`); }
  if (o.stale) { de.push(`veralteter Zwischenspeicher vom ${fmtDay(o.fetchedAt)}, keine Instanz erreichbar`); en.push(`outdated cache from ${fmtDay(o.fetchedAt)}, no instance reachable`); }
  else if (o.fromCache) { de.push(`aus dem Zwischenspeicher (${fmtDay(o.fetchedAt)})`); en.push(`from cache (${fmtDay(o.fetchedAt)})`); }
  return { de: de.join(', '), en: en.join(', ') };
}

/** Herkunft einer Suche aus ihren Läufen (nur Anbieter, die geantwortet haben) */
export function originOf(runs: ProviderRun[], o: { dataAt?: number | null } = {}): PoiOrigin | null {
  const answered = runs.filter((r) => (r.status === 'ok' || r.status === 'empty') && r.provider !== 'webcams');
  if (!answered.length) return null;
  const labels = answered.map((r) => r.label ?? (r.provider === 'geoapify' ? { de: 'Geoapify Places', en: 'Geoapify Places' } : { de: r.provider, en: r.provider }));
  return {
    label: { de: labels.map((l) => l.de).join(' · '), en: labels.map((l) => l.en).join(' · ') },
    providers: [...new Set(answered.map((r) => r.provider))],
    hosts: [...new Set(answered.flatMap((r) => (r.host ? r.host.split(', ') : [])))],
    partial: answered.some((r) => r.partial || r.limitReached),
    fromCache: answered.some((r) => r.fromCache),
    dataAt: o.dataAt ?? null,
  };
}

/* ── Overpass mit Zwischenspeicher ────────────────────────────────────── */
interface OverpassPart {
  /** Elemente mit Herkunft */
  sets: { elements: OsmElement[]; source: OverpassSource; at: number; stale: boolean }[];
  run: OverpassRun | null;
  fromCache: boolean;
  stale: boolean;
  truncated: boolean;
}

const sourceOf = (r: OverpassRun): OverpassSource => ({ instance: r.instance.id, host: r.instance.host, sourceId: r.instance.sourceId, operator: r.instance.operator, osmBase: r.osmBase });
const tileSets = (list: TileEntry[], stale: boolean) => list.map((t) => ({ elements: t.elements, source: t.source, at: t.at, stale }));

/**
 * Overpass für ein Gebiet: Kacheln (Rechteck) bzw. gerundeter Schlüssel (Kreis) aus dem Zwischenspeicher, sonst die Kette
 * für die fehlenden Kacheln. Wirft `PoiError` der Kette; `reserve` enthält dann einen höchstens 24 h alten Stand, falls er
 * das ganze Gebiet abdeckt. `until`: Ende für Warten und Kette zusammen; danach „Zeitüberschreitung“.
 */
async function overpassFor(area: PoiArea, cats: PoiCategory[], o: PoiSearchOptions, until: number): Promise<OverpassPart> {
  const group = `ovp:${[...cats].sort().join(',')}`;
  const limit = o.overpassLimit ?? OVERPASS_LIMIT;
  const chain = () => ({ signal: o.signal, retries: o.overpassRetries, retryDelayMs: o.retryDelayMs, budgetMs: Math.max(0, until - Date.now()) });
  // Auf eine laufende Abfrage wartet die Suche höchstens bis `until`; danach meldet die Kette den Zeitrahmen als aufgebraucht
  const idle = async () => {
    const wait = deadline(until, o.signal);
    try { await overpassIdle(wait.signal); } catch (e) { if (!wait.expired()) throw e; } finally { wait.done(); }
  };

  if (area.kind === 'circle') {
    const key = `${group}|c|${area.lat.toFixed(4)}|${area.lon.toFixed(4)}|${Math.round(area.radiusM)}`;
    type Stored = { elements: OsmElement[]; source: OverpassSource; truncated: boolean };
    let cached = readKeyed<Stored>(key);
    // Läuft schon eine Abfrage, kann sie diesen Umkreis gleich abdecken: erst danach erneut in den Speicher schauen
    if (!cached?.fresh && overpassBusy()) { await idle(); cached = readKeyed<Stored>(key); }
    if (cached?.fresh) return { sets: [{ elements: cached.value.elements, source: cached.value.source, at: cached.at, stale: false }], run: null, fromCache: true, stale: false, truncated: cached.value.truncated };
    const query = buildOverpassQuery(cats, { around: { lat: area.lat, lon: area.lon, radiusM: area.radiusM } }, { limit });
    const store = (r: OverpassRun) => writeKeyed<Stored>(key, { elements: r.elements, source: sourceOf(r), truncated: r.elements.length >= limit }, r.fetchedAt);
    try {
      const r = await runOverpass(query, { ...chain(), area: circleBBox(area.lat, area.lon, area.radiusM), onLate: store });
      store(r);
      return { sets: [{ elements: r.elements, source: sourceOf(r), at: r.fetchedAt, stale: false }], run: r, fromCache: false, stale: false, truncated: r.elements.length >= limit };
    } catch (e) {
      if (isAbort(e) || !cached) throw e;
      throw Object.assign(asPoiError(e, 'overpass'), { reserve: { sets: [{ elements: cached.value.elements, source: cached.value.source, at: cached.at, stale: true }], truncated: cached.value.truncated } });
    }
  }

  const range = tileRange(area.bbox);
  let read = readTiles(group, range);
  // Läuft schon eine Abfrage (etwa für den vorigen Ausschnitt), kann sie Kacheln liefern: erst danach erneut lesen
  if (read.missing.length && overpassBusy()) { await idle(); read = readTiles(group, range); }
  const hull = hullOf(read.missing);
  if (!hull) return { sets: tileSets(read.fresh, false), run: null, fromCache: true, stale: false, truncated: read.fresh.some((t) => t.truncated) };
  const hullBox = rangeBBox(hull);
  const query = buildOverpassQuery(cats, { bbox: hullBox }, { limit });
  const store = (r: OverpassRun) => writeTiles(group, hull, r.elements, sourceOf(r), r.elements.length >= limit, r.fetchedAt);
  // Frische Kacheln außerhalb der Hülle kommen aus dem Speicher; die in der Hülle fragt die Abfrage ohnehin neu
  const outside = read.fresh.filter((t) => !inRange(hull, t));
  try {
    const r = await runOverpass(query, { ...chain(), area: hullBox, onLate: store });
    store(r);
    return {
      sets: [{ elements: r.elements, source: sourceOf(r), at: r.fetchedAt, stale: false }, ...tileSets(outside, false)],
      run: r, fromCache: outside.length > 0, stale: false, truncated: r.elements.length >= limit || outside.some((t) => t.truncated),
    };
  } catch (e) {
    if (isAbort(e)) throw e;
    const err = asPoiError(e, 'overpass');
    // Reserve nur, wenn jede fehlende Kachel einen älteren Stand hat
    if (read.reserve.length === read.missing.length) {
      throw Object.assign(err, { reserve: { sets: [...tileSets(read.fresh, false), ...tileSets(read.reserve, true)], truncated: [...read.fresh, ...read.reserve].some((t) => t.truncated) } });
    }
    throw Object.assign(err, { fresh: tileSets(read.fresh, false) });
  }
}

type Reserve = { sets: OverpassPart['sets']; truncated: boolean };

/* ── Suche ────────────────────────────────────────────────────────────── */
/** Sucht Einrichtungen der gewählten Kategorien. Wirft nur bei Abbruch; Ausfälle stehen in `runs` und `failures`. */
export async function searchPois(area: PoiArea, cats: readonly PoiCategory[], o: PoiSearchOptions = {}): Promise<PoiSearch> {
  const started = Date.now();
  const end = o.budgetMs != null ? started + Math.max(0, o.budgetMs) : null;
  const split = splitCategories(cats);
  const runs: ProviderRun[] = [];
  const failures: PoiFailureInfo[] = [];
  const subset: PoiCategory[] = [];
  const dropped: Dropped = { private: 0, outside: 0, unmatched: 0 };
  const byId = new Map<string, Place>();
  const times: { fetchedAt: number; stale: boolean }[] = [];
  let dataAt: number | null = null;

  const take = (results: ({ place: Place } | { dropped: 'private' | 'unmatched' })[]): number => {
    let n = 0;
    for (const r of results) {
      if ('dropped' in r) { dropped[r.dropped]++; continue; }
      const at = inArea(area, r.place);
      if (!at.inside) { dropped.outside++; continue; }
      const key = r.place.osmKey ?? r.place.id;
      if (byId.has(key)) continue;
      byId.set(key, { ...r.place, distanceM: at.distanceM });
      n++;
    }
    return n;
  };
  const takeSets = (sets: OverpassPart['sets'], wanted: PoiCategory[]) => {
    let n = 0;
    for (const s of sets) {
      n += take(s.elements.map((e) => osmPlace(e, wanted, { fetchedAt: s.at, stale: s.stale, sourceId: s.source.sourceId, sourceName: sourceName(s.source) })));
      times.push({ fetchedAt: s.at, stale: s.stale });
      if (s.source.osmBase) dataAt = Math.min(dataAt ?? s.source.osmBase, s.source.osmBase);
    }
    return n;
  };

  const overpassCats: PoiCategory[] = [...split.overpassOnly];
  let fallbackFrom: PoiProvider | undefined;

  if (split.geoapify.length) {
    const limit = o.geoapifyLimit ?? 500;
    // Mit Zeitlimit höchstens dessen Hälfte, damit Overpass und Photon noch Zeit haben
    const geoLimit = end != null ? deadline(started + (end - started) / 2, o.signal) : null;
    try {
      const filter = area.kind === 'circle' ? { circle: { lat: area.lat, lon: area.lon, radiusM: area.radiusM } } : { rect: area.bbox };
      const r = await fetchGeoapifyPlaces(split.geoapify.flatMap((c) => categoryDef(c).geoapify ?? []), filter, { limit, lang: o.lang, signal: geoLimit?.signal ?? o.signal });
      const meta = { fetchedAt: r.fetchedAt, stale: r.stale };
      const count = take(r.data.map((f) => geoapifyPlace(f, split.geoapify, meta)));
      times.push(meta);
      runs.push({
        provider: 'geoapify', categories: split.geoapify, status: count ? 'ok' : 'empty', count, ...meta, limitReached: r.data.length >= limit,
        host: 'api.geoapify.com', label: { de: 'Geoapify Places', en: 'Geoapify Places' },
      });
    } catch (e0) {
      const e = timedOut(e0, geoLimit, 'geoapify');
      if (isAbort(e)) throw e;
      const err = asPoiError(e, 'geoapify');
      const skipped = err.failure === 'missing_secret' || err.failure === 'disabled';
      runs.push({
        provider: 'geoapify', categories: split.geoapify, status: skipped ? 'skipped' : 'error', count: 0,
        failure: err.failure, reason: failureText(err.failure, err.retryAt), status_http: err.status, retryAt: err.retryAt,
      });
      overpassCats.push(...split.geoapify);
      fallbackFrom = 'geoapify';
    } finally {
      geoLimit?.done();
    }
  }

  if (overpassCats.length) {
    const fallback = fallbackFrom && split.geoapify.length ? { fallbackFrom } : {};
    try {
      // Mit Zeitlimit behält Photon seinen Rest; ohne gilt der Zeitrahmen der Kette ab jetzt, einschließlich Warten
      const until = end != null ? end - PHOTON_RESERVE_MS : Date.now() + OVERPASS_CHAIN_BUDGET_MS;
      const part = await overpassFor(area, overpassCats, o, until);
      const count = takeSets(part.sets, overpassCats);
      const sources = part.sets.map((s) => s.source);
      const fetchedAt = part.sets.length ? Math.min(...part.sets.map((s) => s.at)) : Date.now();
      runs.push({
        provider: 'overpass', categories: overpassCats, status: count ? 'ok' : 'empty', count, fetchedAt, stale: false,
        attempts: part.run?.attempts ?? 0, limitReached: part.truncated, fromCache: part.fromCache || !part.run,
        host: [...new Set(sources.map((s) => s.host))].join(', ') || undefined,
        label: sources.length ? overpassLabel(sources, { fromCache: !part.run, stale: false, fetchedAt }) : { de: 'OpenStreetMap (Overpass)', en: 'OpenStreetMap (Overpass)' },
        ...(part.run ? { tried: part.run.tried } : {}), ...fallback,
      });
    } catch (e) {
      if (isAbort(e)) throw e;
      const err = e as PoiError & { reserve?: Reserve; fresh?: OverpassPart['sets'] };
      const failed = asPoiError(e, 'overpass');
      const reason = failureText(failed.failure, failed.retryAt);
      runs.push({
        provider: 'overpass', categories: overpassCats, status: 'error', count: 0, failure: failed.failure, reason, status_http: failed.status,
        retryAt: failed.retryAt, attempts: failed.attempts, ...(failed.tried ? { tried: failed.tried } : {}), ...fallback,
      });
      if (err.reserve) {
        // Alter, aber vollständiger Stand statt eines Teilergebnisses
        const count = takeSets(err.reserve.sets, overpassCats);
        const sources = err.reserve.sets.map((s) => s.source);
        const at = Math.min(...err.reserve.sets.map((s) => s.at));
        runs.push({
          provider: 'overpass', categories: overpassCats, status: count ? 'ok' : 'empty', count, fetchedAt: at, stale: true, attempts: 0,
          limitReached: err.reserve.truncated, fromCache: true, host: [...new Set(sources.map((s) => s.host))].join(', '),
          label: overpassLabel(sources, { fromCache: true, stale: true, fetchedAt: at }), ...fallback,
        });
      } else {
        if (err.fresh?.length) {
          // Ein Teil des Gebiets liegt frisch im Speicher und ist dort vollständig; der Rest kommt als Teilergebnis von Photon
          const count = takeSets(err.fresh, overpassCats);
          const sources = err.fresh.map((s) => s.source);
          const at = Math.min(...err.fresh.map((s) => s.at));
          runs.push({
            provider: 'overpass', categories: overpassCats, status: count ? 'ok' : 'empty', count, fetchedAt: at, stale: false, attempts: 0,
            fromCache: true, partial: true, host: [...new Set(sources.map((s) => s.host))].join(', '),
            label: { de: `${overpassLabel(sources, { fromCache: true, stale: false, fetchedAt: at }).de}, nur ein Teil des Ausschnitts`, en: `${overpassLabel(sources, { fromCache: true, stale: false, fetchedAt: at }).en}, part of the view only` },
          });
        }
        await photonFallback(area, overpassCats, failed, o, { runs, failures, subset, take, times }, end);
      }
    }
  }

  if (split.webcams) {
    const cams = webcamPlaces(area);
    for (const c of cams) byId.set(c.id, c);
    runs.push({ provider: 'webcams', categories: ['webcam'], status: cams.length ? 'ok' : 'empty', count: cams.length });
  }

  return {
    places: [...byId.values()], runs, failures, subset: cats.filter((c, i) => subset.includes(c) && cats.indexOf(c) === i), origin: originOf(runs, { dataAt }), dropped,
    fetchedAt: times.length ? Math.min(...times.map((t) => t.fetchedAt)) : Date.now(),
    stale: times.some((t) => t.stale),
  };
}

/** Kurzinfo eines Overpass-Ausfalls für `failures` */
function overpassFailure(cats: PoiCategory[], err: PoiError): PoiFailureInfo {
  return {
    provider: 'overpass', categories: cats, failure: err.failure, reason: failureText(err.failure, err.retryAt), status: err.status,
    retryAt: err.retryAt, attempts: err.attempts, ...(err.tried ? { tried: err.tried as OverpassAttempt[] } : {}),
  };
}

/**
 * Photon nach Ausfall aller Overpass-Instanzen: die nächsten Objekte um den Mittelpunkt des Gebiets. Kategorien ohne
 * Photon-Entsprechung (Pizzerien) bleiben ausgefallen; fällt auch Photon aus, alle Kategorien.
 */
async function photonFallback(
  area: PoiArea, cats: PoiCategory[], overpassErr: PoiError, o: PoiSearchOptions,
  acc: { runs: ProviderRun[]; failures: PoiFailureInfo[]; subset: PoiCategory[]; take: (r: ({ place: Place } | { dropped: 'private' | 'unmatched' })[]) => number; times: { fetchedAt: number; stale: boolean }[] },
  /** Ende des Zeitlimits der Suche; null = nur die Grenzen von Photon-Takt und Kern */
  end: number | null = null,
) {
  const pc = photonCategories(cats);
  if (pc.unsupported.length) acc.failures.push(overpassFailure(pc.unsupported, overpassErr));
  if (!pc.include.length) return;
  const limit = end != null ? deadline(end, o.signal) : null;
  const signal = limit?.signal ?? o.signal;
  const [w, s, e, n] = area.kind === 'bbox' ? area.bbox : circleBBox(area.lat, area.lon, area.radiusM);
  const center = area.kind === 'circle' ? { lat: area.lat, lon: area.lon } : { lat: (s + n) / 2, lon: (w + e) / 2 };
  const radiusKm = area.kind === 'circle' ? area.radiusM / 1000 : distanceM(center, { lat: n, lon: e }) / 1000;
  const key = `ph:${pc.include.join(',')}|${center.lat.toFixed(3)}|${center.lon.toFixed(3)}|${radiusKm.toFixed(2)}`;
  const label = PHOTON_PARTIAL;
  try {
    const cached = readKeyed<PhotonFeature[]>(key);
    let data = cached?.fresh ? cached.value : null;
    let fetchedAt = cached?.at ?? Date.now();
    const fromCache = !!data;
    if (!data) {
      await photonTurn(signal);
      const r = await fetchPhotonPlaces(pc.include, center, radiusKm, { lang: o.lang, signal });
      data = r.data;
      fetchedAt = r.fetchedAt;
      writeKeyed(key, r.data, r.fetchedAt);
    }
    const meta = { fetchedAt, stale: false };
    const count = acc.take(data.map((f) => photonPlace(f, pc.covered, meta)));
    acc.times.push(meta);
    acc.subset.push(...pc.covered);
    acc.runs.push({
      provider: 'photon', categories: pc.covered, status: count ? 'ok' : 'empty', count, fetchedAt, stale: false, fallbackFrom: 'overpass',
      partial: true, limitReached: data.length >= PHOTON_MAX_RESULTS, fromCache, host: 'photon.komoot.io', label,
    });
  } catch (err0) {
    const err = timedOut(err0, limit, 'photon');
    if (isAbort(err)) throw err;
    const p = asPoiError(err, 'photon');
    const skipped = p.failure === 'disabled';
    acc.runs.push({
      provider: 'photon', categories: pc.covered, status: skipped ? 'skipped' : 'error', count: 0, fallbackFrom: 'overpass', partial: true,
      failure: p.failure, reason: failureText(p.failure, p.retryAt), status_http: p.status, retryAt: p.retryAt, host: 'photon.komoot.io',
    });
    acc.failures.push(overpassFailure(pc.covered, overpassErr));
  } finally {
    limit?.done();
  }
}

