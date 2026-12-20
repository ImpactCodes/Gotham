/**
 * Adresssuche `geocode(q)` (Anforderung 16): Geoapify mit Schlüssel, sonst Nominatim, bei Ausfall Photon. Das Ergebnis nennt
 * immer, welcher Anbieter geantwortet hat und welche vorher ausgefallen sind. Namensvettern werden als Liste gemeldet
 * (`ambiguous`), nie still auf den ersten Treffer festgelegt. Land und Ausschnitt sind harte Grenzen.
 *
 * Nur auf ausdrückliche Suche aufrufen (Eingabetaste, Schaltfläche), nicht bei jedem Tastendruck.
 */
import { bus } from '@/core/bus';
import { inBBox } from '@/core/layer-runtime';
import { tr } from '@/core/i18n';
import { getSetting } from '@/core/settings';
import { isAbort, SourceError, toSourceError } from '@/core/source';
import type { BBox, Bi, GeoItem } from '@/core/types';
import type { Geocoder, PlaceHit } from '@/modules/map/logic/geocode';
import { distance } from '@/modules/map/logic/geo';
import { fetchGeoapifyGeocode, fetchNominatim, fetchPhoton, type GeocodeRequest } from '@/sources/geocoding.source';
import type { AddressHit, GeocodeOptions, GeocodeResult, GeoProvider, ProviderFailure } from './types';

export const MIN_QUERY_LENGTH = 3;
export const MAX_QUERY_LENGTH = 200;
export const DEFAULT_LIMIT = 8;
export const MAX_LIMIT = 20;
/** Gleichnamige Treffer weiter auseinander als das gelten als verschiedene Orte */
export const NAMESAKE_DISTANCE_M = 5000;

const CACHE_MS = 6 * 3_600_000;
const CACHE_MAX = 200;

export const PROVIDER_NAME: Record<GeoProvider, string> = {
  geoapify: 'Geoapify', nominatim: 'Nominatim (OpenStreetMap)', photon: 'Photon (komoot)',
};
const SOURCE_OF: Record<GeoProvider, string> = { geoapify: 'geoapify', nominatim: 'nominatim', photon: 'photon' };
const ORDER: GeoProvider[] = ['geoapify', 'nominatim', 'photon'];

const fetchers: Record<GeoProvider, (r: GeocodeRequest) => ReturnType<typeof fetchNominatim>> = {
  geoapify: fetchGeoapifyGeocode, nominatim: fetchNominatim, photon: fetchPhoton,
};

/* ── Zwischenspeicher ─────────────────────────────────────────────────── */
const cache = new Map<string, { at: number; result: GeocodeResult }>();
const inFlight = new Map<string, Promise<GeocodeResult>>();
export const clearGeocodeCache = () => { cache.clear(); inFlight.clear(); };

/** Eingabe vereinheitlichen: Leerraum zusammenfassen, Steuerzeichen entfernen, Länge begrenzen. */
export function normalizeQuery(q: string): string {
  return String(q ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_LENGTH);
}

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss');

/* ── Namensvettern ────────────────────────────────────────────────────── */
/** Name eines Treffers für den Vergleich: Ortsname, sonst Straße mit Hausnummer, sonst der erste Teil der Anzeige */
const nameOf = (h: AddressHit) => (h.name ?? (h.street ? [h.street, h.housenumber].filter(Boolean).join(' ') : h.label.split(',')[0])).trim();

/**
 * Namen, die mehrfach an verschiedenen Stellen vorkommen (z. B. „Buchholz" in Niedersachsen und Rheinland-Pfalz).
 * Gleich gilt: gleicher Name, oder mit `query` der Suchbegriff selbst und Namen, die mit ihm beginnen
 * („Buchholz in der Nordheide", „Buchholz (Westerwald)").
 */
export function findNamesakes(hits: readonly AddressHit[], query?: string, minDistanceM = NAMESAKE_DISTANCE_M): string[] {
  const q = query ? fold(normalizeQuery(query)) : '';
  const groups = new Map<string, { label: string; list: AddressHit[] }>();
  for (const h of hits) {
    const name = nameOf(h);
    const folded = fold(name);
    if (!folded) continue;
    const isQuery = !!q && (folded === q || [' ', ' (', ',', '-', '/'].some((sep) => folded.startsWith(q + sep)));
    const key = isQuery ? `\u0000${q}` : folded;
    const group = groups.get(key) ?? { label: isQuery ? normalizeQuery(query!) : name, list: [] };
    group.list.push(h);
    groups.set(key, group);
  }
  const out: string[] = [];
  for (const { label, list } of groups.values()) {
    if (list.length < 2) continue;
    const apart = list.some((a, i) => list.slice(i + 1).some((b) => distance([a.lon, a.lat], [b.lon, b.lat]) > minDistanceM));
    if (apart) out.push(label);
  }
  return out;
}

/**
 * Harte Grenzen: Land, Region und Ausschnitt. Fehlt einem Treffer die Angabe, fällt er bei gesetzter Grenze weg:
 * kein Punkt ist besser als ein Namensvetter im falschen Land (Befund N2 der Datenprüfung).
 */
export function applyBounds(hits: readonly AddressHit[], o: Pick<GeocodeOptions, 'country' | 'region' | 'bbox'>): { hits: AddressHit[]; filtered: number } {
  const country = o.country?.trim().toUpperCase();
  const region = o.region ? fold(normalizeQuery(o.region)) : '';
  const kept = hits.filter((h) => (!country || h.country === country) && (!region || (!!h.region && fold(h.region) === region))
    && (!o.bbox || inBBox(o.bbox, h.lon, h.lat)));
  return { hits: kept, filtered: hits.length - kept.length };
}

/** Doppelte Treffer desselben OSM-Objekts entfernen, Reihenfolge des Anbieters bleibt. */
function unique(hits: AddressHit[]): AddressHit[] {
  const seen = new Set<string>();
  return hits.filter((h) => {
    const key = h.osm ? `${h.osm.type}/${h.osm.id}` : h.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const SKIP: Partial<Record<string, Bi>> = {
  missing_secret: { de: 'Geoapify übersprungen: kein Schlüssel hinterlegt.', en: 'Geoapify skipped: no key stored.' },
  disabled: { de: 'Geoapify übersprungen: im Quellenmanager abgeschaltet.', en: 'Geoapify skipped: disabled in the source manager.' },
};

function base(query: string): GeocodeResult {
  return {
    status: 'error', query, hits: [], provider: null, fallbackFrom: null, failures: [], skipped: [], ambiguous: false, namesakes: [],
    filtered: 0, fetchedAt: null, stale: false, fromCache: false,
  };
}

/**
 * Sucht Adressen und Orte weltweit. Wirft nur bei Abbruch (`AbortError`); Ausfälle stehen in `status: 'error'` und
 * `failures`, „keine Treffer" in `status: 'empty'`.
 */
export async function geocode(query: string, o: GeocodeOptions = {}): Promise<GeocodeResult> {
  const q = normalizeQuery(query);
  if (q.length < MIN_QUERY_LENGTH) {
    return { ...base(q), status: 'invalid', note: { de: `Bitte mindestens ${MIN_QUERY_LENGTH} Zeichen eingeben.`, en: `Please enter at least ${MIN_QUERY_LENGTH} characters.` } };
  }
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.round(o.limit ?? DEFAULT_LIMIT)));
  const lang = o.lang ?? getSetting('general.language');
  const country = o.country?.trim().toUpperCase() || undefined;
  if (country && !/^[A-Z]{2}$/.test(country)) {
    return { ...base(q), status: 'invalid', note: { de: `Ländercode „${o.country}" ungültig (zwei Buchstaben, z. B. DE).`, en: `Country code "${o.country}" invalid (two letters, e.g. DE).` } };
  }
  const region = o.region ? normalizeQuery(o.region) : undefined;
  const key = JSON.stringify([fold(q), limit, lang, country, region && fold(region), o.bbox?.map((v) => v.toFixed(3)), o.near?.map((v) => v.toFixed(2))]);

  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS) return { ...cached.result, fromCache: true };
  // Laufende gleiche Suche mitbenutzen; nur ohne eigenes Abbruchsignal, sonst bräche ein Aufrufer die Suche des anderen ab
  const running = o.signal ? undefined : inFlight.get(key);
  if (running) return running;

  const run = (async (): Promise<GeocodeResult> => {
    const result = base(q);
    const request: GeocodeRequest = { query: q, limit, lang, country, bbox: o.bbox, near: o.near, signal: o.signal };
    for (const provider of ORDER) {
      // Photon ist nur Ausweichweg: gefragt, wenn vorher ein Anbieter ausgefallen ist
      if (provider === 'photon' && !result.failures.length) break;
      try {
        const r = await fetchers[provider](request);
        const { hits, filtered } = applyBounds(unique(r.data), { country, region, bbox: o.bbox });
        const namesakes = findNamesakes(hits, q);
        Object.assign(result, {
          status: hits.length ? 'ok' : 'empty', hits: hits.slice(0, limit).map((h) => ({ ...h, fetchedAt: r.fetchedAt })), provider,
          fallbackFrom: result.failures[0]?.provider ?? null,
          ambiguous: namesakes.length > 0, namesakes, filtered, fetchedAt: r.fetchedAt, stale: r.stale,
        } satisfies Partial<GeocodeResult>);
        if (!r.stale) {
          cache.set(key, { at: Date.now(), result });
          while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
        }
        return result;
      } catch (e) {
        if (isAbort(e)) throw e;
        const err = toSourceError(e, SOURCE_OF[provider]);
        const skip = provider === 'geoapify' ? SKIP[err.kind] : undefined;
        if (skip) result.skipped.push({ provider, reason: skip });
        else result.failures.push({ provider, kind: err.kind, status: err.status, message: err.message, retryAt: err.retryAt });
      }
    }
    return result;
  })();
  if (o.signal) return run;
  inFlight.set(key, run);
  try {
    return await run;
  } finally {
    if (inFlight.get(key) === run) inFlight.delete(key);
  }
}

/* ── Darstellung und Karte ────────────────────────────────────────────── */
/** Kurzangabe, wer geantwortet hat, z. B. „Photon (komoot), Ausweichweg: Nominatim nicht erreichbar" */
export function providerNote(r: GeocodeResult): string {
  if (!r.provider) return tr('Kein Anbieter hat geantwortet.', 'No provider answered.');
  const name = PROVIDER_NAME[r.provider];
  if (!r.fallbackFrom) return name;
  const failed = r.failures.find((f) => f.provider === r.fallbackFrom);
  return tr(`${name}, Ausweichweg (${PROVIDER_NAME[r.fallbackFrom]}: ${failed?.message ?? 'ausgefallen'})`,
    `${name}, fallback (${PROVIDER_NAME[r.fallbackFrom]}: ${failed?.message ?? 'failed'})`);
}

/** Fehler eines vollständigen Ausfalls; der letzte Anbieter bestimmt die Fehlerart. */
export function geocodeError(r: GeocodeResult): SourceError {
  const last = r.failures.at(-1);
  if (!last) return new SourceError('http', 'nominatim', tr('Adresssuche nicht verfügbar.', 'Address search unavailable.'));
  const all = r.failures.map((f) => `${PROVIDER_NAME[f.provider]}: ${f.message}`).join(' · ');
  return new SourceError(last.kind, SOURCE_OF[last.provider], all, { status: last.status, retryAt: last.retryAt });
}

/**
 * Geocoder für die Ortssuche der Karte (`registerGeocoder` aus `modules/map/logic`). Liefert die Trefferliste; bei einem
 * Ausfall aller Anbieter wirft er `SourceError`, bei zu kurzer Eingabe einen Hinweis.
 */
export const mapGeocoder: Geocoder = async (query, o) => {
  const r = await geocode(query, { signal: o.signal, limit: o.limit, lang: o.lang, near: o.near });
  if (r.status === 'error') throw geocodeError(r);
  if (r.status === 'invalid') throw new Error(r.note ? tr(r.note.de, r.note.en) : tr('Eingabe zu kurz.', 'Input too short.'));
  const source = providerNote(r);
  return r.hits.map((h): PlaceHit => ({ id: h.id, label: h.label, lon: h.lon, lat: h.lat, bbox: h.bbox, kind: h.kind, source }));
}

/** Ausdehnung groß genug für „einpassen" statt „hinfliegen"? (über ~300 m) */
const wide = (b?: BBox) => !!b && (b[2] - b[0] > 0.004 || b[3] - b[1] > 0.003);

/** Karte zum gewählten Treffer: Ort oder Gebiet einpassen, Adresse mit Markierung anfliegen. */
export function showAddressOnMap(hit: AddressHit): void {
  if (hit.bbox && wide(hit.bbox)) bus.emit('map:fitBounds', { bbox: hit.bbox, padding: 60 });
  else bus.emit('map:flyTo', { lon: hit.lon, lat: hit.lat, zoom: 17, marker: true, label: hit.label });
}

/** Treffer als Kartenobjekt (für `showOnMap`, Fälle, Export) */
export function hitItem(hit: AddressHit, fetchedAt = Date.now()): GeoItem {
  return {
    id: hit.id, layerId: 'address', lat: hit.lat, lon: hit.lon, title: hit.name ?? hit.label.split(',')[0], summary: hit.label,
    category: hit.kind, fetchedAt, country: hit.country, region: hit.region, sourceId: SOURCE_OF[hit.provider],
    sourceName: PROVIDER_NAME[hit.provider], props: { provider: hit.provider, attribution: hit.attribution, osm: hit.osm, icon: 'pin' },
  };
}
