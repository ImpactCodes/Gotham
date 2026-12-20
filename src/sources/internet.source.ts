/**
 * Internetstörungen (Anforderungen 07.6 und 29, Bericht D Abschnitt 3): IODA (CAIDA/Georgia Tech) ohne Schlüssel,
 * Cloudflare Radar nur mit eigenem API-Token.
 */
import { tr } from '@/core/i18n';
import { fetchSource, type SourceResult } from '@/core/source';
import type { SourceDef } from '@/core/types';
import { counted } from '@/modules/economy/logic/defs';
import { parseIodaEvents, parseIodaSummary, parseRadarOutages } from '@/modules/economy/logic/parse';
import type { OutageEvent, RadarOutage } from '@/modules/economy/logic/types';

const IODA = 'https://api.ioda.inetintel.cc.gatech.edu/v2';
const CLOUDFLARE = 'https://api.cloudflare.com/client/v4';

export interface FetchOptions { signal?: AbortSignal; cacheTtlSec?: number }

/** Auf zehn Minuten gerundet, damit gleiche Fenster aus dem Zwischenspeicher kommen */
const tenMinutes = (ms: number) => Math.floor(ms / 600_000) * 600;
export const IODA_MAX_WINDOW_MS = 7 * 86_400_000;

/** Störungsereignisse je Land, die das Zeitfenster berühren (IODA nimmt bis 14 Tage davor mit) */
export const fetchIodaEvents = (from: number, until: number, opts: FetchOptions = {}): Promise<SourceResult<OutageEvent[]>> => {
  const u = tenMinutes(until);
  const f = Math.min(u - 600, tenMinutes(Math.max(from, until - IODA_MAX_WINDOW_MS)));
  return fetchSource('ioda', {
    url: `${IODA}/outages/events?entityType=country&from=${f}&until=${u}&limit=1000`, expect: 'json', signal: opts.signal,
    cacheTtlSec: opts.cacheTtlSec ?? 300, timeoutMs: 45_000, validate: (b) => parseIodaEvents(b),
  });
};

/** Länder mit Störungen in den letzten 24 Stunden (kleiner Abruf für den Verbindungstest) */
export const fetchIodaSummary = (limit = 3, opts: FetchOptions = {}) => {
  const u = tenMinutes(Date.now());
  return fetchSource('ioda', {
    url: `${IODA}/outages/summary?entityType=country&from=${u - 86_400}&until=${u}&limit=${Math.max(1, Math.trunc(limit))}`, expect: 'json', signal: opts.signal,
    cacheTtlSec: opts.cacheTtlSec ?? 300, validate: (b) => parseIodaSummary(b),
  });
};

/** Ausfallmeldungen von Cloudflare Radar der letzten 7 Tage (nur mit Token „cloudflare") */
export const fetchRadarOutages = (limit = 100, opts: FetchOptions = {}): Promise<SourceResult<RadarOutage[]>> =>
  fetchSource('cloudflare-radar', {
    url: `${CLOUDFLARE}/radar/annotations/outages?limit=${Math.max(1, Math.min(500, Math.trunc(limit)))}&dateRange=7d&format=json`,
    headers: { Authorization: 'Bearer {{secret:cloudflare}}' }, expect: 'json', signal: opts.signal, cacheTtlSec: opts.cacheTtlSec ?? 900,
    validate: (b) => parseRadarOutages(b),
  });

const defs: SourceDef[] = [
  {
    id: 'ioda', name: 'IODA', publisher: 'Georgia Tech (Internet Intelligence Lab), CAIDA', category: 'infrastructure', access: 'free',
    purpose: { de: 'Internetstörungen je Land aus BGP, aktiven Messungen und Darknet-Verkehr', en: 'Internet outages per country from BGP, active probing and darknet traffic' },
    homepage: 'https://ioda.inetintel.cc.gatech.edu/', docsUrl: 'https://api.ioda.inetintel.cc.gatech.edu/v2/', termsUrl: 'https://ioda.inetintel.cc.gatech.edu/about',
    license: 'IODA-Bedingungen: nichtkommerzielle Nutzung mit Quellenangabe; © Georgia Tech Research Corporation',
    attribution: 'IODA, Internet Intelligence Lab, Georgia Tech / CAIDA',
    accessNote: {
      de: 'Ohne Schlüssel. Erkennung nahezu in Echtzeit (Minuten); Abruf alle 10 Minuten. Die Bedingungen erlauben nichtkommerzielle Nutzung mit Quellenangabe (laut Bericht D noch einmal nachlesen). Ein erkanntes Ereignis ist eine statistische Auffälligkeit, keine bestätigte Abschaltung.',
      en: 'No key. Detection near real time (minutes); requested every 10 minutes. The terms allow non-commercial use with attribution (re-read per report D). A detected event is a statistical anomaly, not a confirmed shutdown.',
    },
    intervalSec: 600, minIntervalSec: 120, timeoutMs: 45_000,
    async test() {
      const { data } = await fetchIodaSummary(3, { cacheTtlSec: 0 });
      return counted(data.length, { de: 'Länder mit Störungen', en: 'countries with outages' }, { de: ' (letzte 24 h, höchstens 3)', en: ' (last 24 h, at most 3)' });
    },
  },
  {
    id: 'cloudflare-radar', name: 'Cloudflare Radar', publisher: 'Cloudflare', category: 'infrastructure', access: 'key', secrets: ['cloudflare'],
    purpose: { de: 'Von Cloudflare bestätigte Internetausfälle mit Ursache (optional)', en: 'Internet outages confirmed by Cloudflare with cause (optional)' },
    homepage: 'https://radar.cloudflare.com/outage-center', docsUrl: 'https://developers.cloudflare.com/api/resources/radar/subresources/annotations/subresources/outages/',
    license: 'CC BY-NC 4.0 (laut Cloudflare Radar)', attribution: 'Cloudflare Radar (CC BY-NC 4.0)',
    accessNote: {
      de: 'Optional. Kostenloses API-Token mit Leserecht für Radar im Cloudflare-Konto anlegen und als „cloudflare" hinterlegen. Ohne Token HTTP 400, Fehler 9106 (Bericht D). Antwortformat nur nach Dokumentation umgesetzt, nicht mit Token geprüft.',
      en: 'Optional. Create a free API token with Radar read permission in a Cloudflare account and store it as "cloudflare". Without a token HTTP 400, error 9106 (report D). Response format implemented from documentation only, not verified with a token.',
    },
    intervalSec: 900, minIntervalSec: 120, timeoutMs: 30_000,
    async test() {
      const { data } = await fetchRadarOutages(2, { cacheTtlSec: 0 });
      return { ok: true, count: data.length, message: tr(`${data.length} Ausfallmeldungen (letzte 7 Tage, höchstens 2)`, `${data.length} outage notices (last 7 days, at most 2)`) };
    },
  },
];
export default defs;
