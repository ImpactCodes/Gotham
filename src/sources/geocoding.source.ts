/**
 * Geocoding (Anforderung 16, Bericht C 5.1, 5.2, 5.4): Nominatim (OSMF) als Standard, Photon (komoot) als Ausweichweg,
 * Geoapify mit eigenem Schlüssel. Abruf nur auf ausdrückliche Suche, nie als Autovervollständigung; Ergebnisse werden
 * zwischengespeichert. Die Logik dazu steht in `modules/address/logic/geocode.ts`.
 */
import { tr } from '@/core/i18n';
import { getCustom } from '@/core/settings';
import { fetchSource, type SourceResult } from '@/core/source';
import type { BBox, SourceDef } from '@/core/types';
import { nominatimTurn } from '@/modules/address/logic/gate';
import { parseGeoapifyGeocode, parseNominatim, parsePhoton } from '@/modules/address/logic/parse';
import type { AddressHit } from '@/modules/address/logic/types';

const NOMINATIM = 'https://nominatim.openstreetmap.org';
const PHOTON = 'https://photon.komoot.io';
const GEOAPIFY = 'https://api.geoapify.com';

const DAY = 86_400;

export interface GeocodeRequest {
  query: string;
  limit: number;
  lang: 'de' | 'en';
  country?: string;
  bbox?: BBox;
  near?: [lon: number, lat: number];
  signal?: AbortSignal;
  cacheTtlSec?: number;
}

const enc = encodeURIComponent;
const coord = (v: number) => (Math.round(v * 1e5) / 1e5).toString();

/**
 * Nominatim-Suche. Vor jedem Abruf hält die Logik den Abstand von 1,1 s ein (Nutzungsregel: höchstens 1 Anfrage je
 * Sekunde). Keine Wiederholung: Bei einem Ausfall springt Photon ein, statt Nominatim erneut zu belasten.
 */
export async function fetchNominatim(r: GeocodeRequest): Promise<SourceResult<AddressHit[]>> {
  const params = [
    `q=${enc(r.query)}`, 'format=jsonv2', 'addressdetails=1', `limit=${r.limit}`, `accept-language=${r.lang}`,
    ...(r.country ? [`countrycodes=${enc(r.country.toLowerCase())}`] : []),
    ...(r.bbox ? [`viewbox=${r.bbox.map(coord).join(',')}`, 'bounded=1'] : []),
  ];
  await nominatimTurn(r.signal);
  return fetchSource('nominatim', {
    url: `${NOMINATIM}/search?${params.join('&')}`, expect: 'json', signal: r.signal,
    cacheTtlSec: r.cacheTtlSec ?? 7 * DAY, retries: 0, timeoutMs: 12_000,
    validate: (b) => parseNominatim(b),
  });
}

/** Photon: Ausweichweg ohne Schlüssel. Kennt keinen Länderfilter; die Logik prüft das Land danach. */
export async function fetchPhoton(r: GeocodeRequest): Promise<SourceResult<AddressHit[]>> {
  const params = [
    `q=${enc(r.query)}`, `limit=${r.limit}`, `lang=${r.lang}`,
    ...(r.near ? [`lon=${coord(r.near[0])}`, `lat=${coord(r.near[1])}`] : []),
    ...(r.bbox ? [`bbox=${r.bbox.map(coord).join(',')}`] : []),
  ];
  return fetchSource('photon', {
    url: `${PHOTON}/api/?${params.join('&')}`, expect: 'json', signal: r.signal,
    cacheTtlSec: r.cacheTtlSec ?? 7 * DAY, retries: 0, timeoutMs: 12_000,
    validate: (b) => parsePhoton(b),
  });
}

/** Geoapify Geocoding; der Schlüssel steht als Platzhalter in der Adresse und wird nur für api.geoapify.com eingesetzt. */
export async function fetchGeoapifyGeocode(r: GeocodeRequest): Promise<SourceResult<AddressHit[]>> {
  const filters = [
    ...(r.country ? [`countrycode:${r.country.toLowerCase()}`] : []),
    ...(r.bbox ? [`rect:${r.bbox.map(coord).join(',')}`] : []),
  ];
  const params = [
    `text=${enc(r.query)}`, 'format=json', `limit=${r.limit}`, `lang=${r.lang}`,
    ...(filters.length ? [`filter=${filters.join('|')}`] : []),
    ...(r.near ? [`bias=proximity:${coord(r.near[0])},${coord(r.near[1])}`] : []),
  ];
  return fetchSource('geoapify', {
    url: `${GEOAPIFY}/v1/geocode/search?${params.join('&')}&apiKey={{secret:geoapify}}`, expect: 'json', signal: r.signal,
    cacheTtlSec: r.cacheTtlSec ?? DAY, retries: 1, timeoutMs: 12_000,
    validate: (b) => parseGeoapifyGeocode(b),
  });
}

/* ── Definitionen ─────────────────────────────────────────────────────── */
const counted = (n: number, what: string) => ({ ok: true, count: n, message: tr(`${n} Treffer für „${what}"`, `${n} hits for "${what}"`) });

export default [
  {
    id: 'nominatim', name: 'Nominatim', publisher: 'OpenStreetMap Foundation', category: 'geo', access: 'free',
    purpose: { de: 'Adress- und Ortssuche weltweit (Standard ohne Schlüssel)', en: 'Address and place search worldwide (default without key)' },
    homepage: 'https://nominatim.org/', docsUrl: 'https://nominatim.org/release-docs/latest/api/Search/',
    termsUrl: 'https://operations.osmfoundation.org/policies/nominatim/',
    license: 'ODbL 1.0 (OpenStreetMap)', attribution: '© OpenStreetMap-Mitwirkende, ODbL 1.0',
    accessNote: {
      de: 'Nutzungsregel der OSMF: höchstens eine Anfrage je Sekunde, keine Autovervollständigung, Ergebnisse zwischenspeichern. GOTHAM sucht nur auf ausdrückliche Eingabe, hält 1,1 s Abstand und speichert Treffer 7 Tage. Bei Ausfall springt Photon ein.',
      en: 'OSMF usage policy: at most one request per second, no autocomplete, cache results. GOTHAM searches only on explicit input, keeps 1.1 s between requests and caches hits for 7 days. Photon steps in on failure.',
    },
    intervalSec: DAY, minIntervalSec: 2, timeoutMs: 12_000, dailyQuota: 1000,
    async test() {
      const { data } = await fetchNominatim({ query: 'Brandenburger Tor', limit: 1, lang: 'de', cacheTtlSec: 0 });
      return counted(data.length, 'Brandenburger Tor');
    },
  },
  {
    id: 'photon', name: 'Photon', publisher: 'komoot GmbH', category: 'geo', access: 'free',
    purpose: {
      de: 'Ausweichweg der Adresssuche, wenn Nominatim ausfällt, und Teilergebnis der Umgebungssuche, wenn keine Overpass-Instanz antwortet',
      en: 'Fallback for address search when Nominatim fails, and partial result of the nearby search when no Overpass instance answers',
    },
    homepage: 'https://photon.komoot.io/', docsUrl: 'https://github.com/komoot/photon',
    license: 'ODbL 1.0 (OpenStreetMap)', attribution: 'Photon (komoot) · © OpenStreetMap-Mitwirkende, ODbL 1.0',
    accessNote: {
      de: 'Öffentliche Demo-Instanz von komoot; laut Betreiber für Projekte mit sehr gelegentlichen Suchen in Ordnung, ohne Verfügbarkeitszusage. Wird nur bei einem Ausfall von Nominatim gefragt und für Einrichtungen nur, wenn keine Overpass-Instanz antwortet: höchstens 50 nächste Objekte je Abruf, mindestens 2 s Abstand, 30 Minuten zwischengespeichert.',
      en: 'Public demo instance by komoot; according to the operator fine for projects with very occasional searches, without availability guarantee. Only asked when Nominatim fails, and for facilities only when no Overpass instance answers: at most 50 nearest objects per request, at least 2 s apart, cached for 30 minutes.',
    },
    intervalSec: DAY, minIntervalSec: 2, timeoutMs: 12_000, dailyQuota: 1000,
    async test() {
      const { data } = await fetchPhoton({ query: 'Berlin', limit: 1, lang: 'de', cacheTtlSec: 0 });
      return counted(data.length, 'Berlin');
    },
  },
  {
    id: 'geoapify', name: 'Geoapify', publisher: 'Geoapify GmbH', category: 'geo', access: 'key',
    purpose: { de: 'Adresssuche und Umgebungssuche (Einrichtungen, Gewerbe) mit eigenem Schlüssel', en: 'Address and nearby search (facilities, businesses) with your own key' },
    homepage: 'https://www.geoapify.com/', docsUrl: 'https://apidocs.geoapify.com/', termsUrl: 'https://www.geoapify.com/terms-and-conditions/',
    license: 'Geoapify-Nutzungsbedingungen; Daten ODbL 1.0 (OpenStreetMap)', attribution: 'Powered by Geoapify · © OpenStreetMap-Mitwirkende, ODbL 1.0',
    secrets: ['geoapify'],
    // Kostenloser Schlüssel, kein Bezahlangebot: Mit hinterlegtem Schlüssel sofort aktiv
    defaultEnabled: true,
    accessNote: {
      de: 'Kostenlosen Schlüssel bei myprojects.geoapify.com anlegen und unter dem Namen „geoapify" hinterlegen. Der kostenlose Tarif hat laut Anbieter 3.000 Credits am Tag (nicht geprüft); GOTHAM begrenzt auf 1.000 Abrufe. Ohne Schlüssel laufen Adresssuche über Nominatim und Umgebungssuche über Overpass.',
      en: 'Create a free key at myprojects.geoapify.com and store it as "geoapify". The free plan has 3,000 credits a day according to the provider (not verified); GOTHAM limits to 1,000 requests. Without a key address search uses Nominatim and nearby search uses Overpass.',
    },
    intervalSec: DAY, minIntervalSec: 1, timeoutMs: 12_000,
    get dailyQuota() { return getCustom('address.geoapifyDailyRequests', 1000); },
    async test() {
      const { data } = await fetchGeoapifyGeocode({ query: 'Berlin', limit: 1, lang: 'de', cacheTtlSec: 0 });
      return counted(data.length, 'Berlin');
    },
  },
] satisfies SourceDef[];
