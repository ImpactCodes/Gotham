/**
 * Radio Browser (radio-browser.info): freies, von Nutzern gepflegtes Verzeichnis von Internetradios, Paket RADIO.
 * Geprüft am 18./19.12.2026: Serverliste, Suche mit Standort, Umkreissuche (`geo_lat`, `geo_long`, `geo_distance` in Metern),
 * `byuuid`, `/json/url` und `/json/stats` (69.345 Sender, 94 als gestört markiert).
 *
 * Nutzungsregeln des Betreibers (api.radio-browser.info): Serverliste lesen statt einen Server fest einzutragen, zufällig wählen,
 * sprechende Kennung senden (der Kern sendet `GothamWorkspace/1.0`), je gestartetem Sender einmal `/json/url/<uuid>` (macht der Kern
 * in radio.rs). Antworten werden zwischengespeichert: Serverliste und weltweite Auswahl 6 Stunden, Umkreisabfragen 6 Stunden.
 * Der Ton läuft nie über diese Datei: Der Kern holt die Senderadresse selbst über die UUID (radio.rs).
 * Serverliste und Ersatzserver nach God's Eye View (MIT, Copyright (c) 2026 Bilawal Sidhu), umgeschrieben; siehe THIRD_PARTY_NOTICES.md.
 */
import { tr } from '@/core/i18n';
import { fetchSource, SourceError, type SourceResult } from '@/core/source';
import type { SourceDef } from '@/core/types';
import { readStations, readStats } from '@/modules/radio/logic/stations';
import type { RadioStation, RadioStats } from '@/modules/radio/logic/types';

export const RADIO_SOURCE = 'radio-browser';
export const SERVERS_URL = 'https://all.api.radio-browser.info/json/servers';
/** Ersatz, wenn die Serverliste nicht lesbar ist: am 18.12.2026 antworteten de1, fi1 und de2 (nl1, at1, fr1 nicht) */
export const FALLBACK_MIRRORS = ['de1.api.radio-browser.info', 'fi1.api.radio-browser.info', 'de2.api.radio-browser.info'] as const;
const MIRROR = /^[a-z0-9-]+\.api\.radio-browser\.info$/;
const HOURS_6 = 6 * 3600;
/** So viele Server werden nacheinander versucht */
const ATTEMPTS = 3;

export interface DirectoryOptions { cacheTtlSec?: number; timeoutMs?: number }

/** Servernamen aus /json/servers: nur Namen unter api.radio-browser.info, jeder einmal */
export function mirrorsFrom(body: unknown): string[] {
  if (!Array.isArray(body)) throw new Error('Serverliste ist keine Liste');
  const out: string[] = [];
  for (const row of body) {
    const name = typeof row?.name === 'string' ? row.name.trim().toLowerCase().replace(/\.$/, '') : '';
    if (MIRROR.test(name) && !out.includes(name)) out.push(name);
  }
  return out;
}

let order: { names: string[]; at: number } | null = null;
let ordering: Promise<string[]> | null = null;

const shuffled = (list: string[]) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/** Gründe, aus denen ein anderer Server helfen kann; Abschaltung, Kontingent und fehlende Freigabe gelten für alle */
const SERVER_FAULT = ['offline', 'timeout', 'http', 'blocked', 'bad_payload', 'rate_limited'];

/**
 * Server in der Reihenfolge, in der sie versucht werden: die Serverliste zufällig gemischt (für 6 Stunden behalten),
 * dahinter die bekannten Server, die darin fehlen.
 */
export async function mirrors(): Promise<string[]> {
  if (order && Date.now() - order.at < HOURS_6 * 1000) return order.names;
  ordering ??= (async () => {
    let listed: string[] = [];
    try {
      listed = (await fetchSource(RADIO_SOURCE, { url: SERVERS_URL, expect: 'json', cacheTtlSec: HOURS_6, timeoutMs: 15_000, validate: mirrorsFrom })).data;
    } catch (e) {
      if (!(e instanceof SourceError) || !SERVER_FAULT.includes(e.kind)) throw e;
    }
    const names = [...shuffled(listed), ...FALLBACK_MIRRORS.filter((m) => !listed.includes(m))];
    order = { names, at: Date.now() };
    return names;
  })().finally(() => { ordering = null; });
  return ordering;
}

/** Ein Server, der versagt hat, rückt ans Ende */
function demote(name: string) {
  if (!order) return;
  order = { ...order, names: [...order.names.filter((n) => n !== name), name] };
}

/** Nur für Tests */
export function resetMirrors() {
  order = null;
  ordering = null;
}

/** Abruf eines Pfads des Verzeichnisses (`/json/…`), bei Serverfehlern beim nächsten Server */
export async function fetchDirectory<T>(path: string, validate: (body: any) => T, opts: DirectoryOptions = {}): Promise<SourceResult<T>> {
  if (!path.startsWith('/json/')) throw new RangeError('Pfad des Verzeichnisses muss mit /json/ beginnen');
  let last: unknown = null;
  for (const name of (await mirrors()).slice(0, ATTEMPTS)) {
    try {
      return await fetchSource(RADIO_SOURCE, {
        url: `https://${name}${path}`, expect: 'json', cacheTtlSec: opts.cacheTtlSec ?? HOURS_6, timeoutMs: opts.timeoutMs ?? 30_000, validate,
      });
    } catch (e) {
      if (!(e instanceof SourceError) || !SERVER_FAULT.includes(e.kind)) throw e;
      demote(name);
      last = e;
    }
  }
  throw last ?? new SourceError('offline', RADIO_SOURCE, tr('Kein Server des Verzeichnisses erreichbar.', 'No directory server reachable.'));
}

/** Nur abspielbare Sender mit Standort: https, nicht als gestört markiert, nach Beliebtheit */
export const BASE_QUERY = { has_geo_info: 'true', is_https: 'true', hidebroken: 'true', order: 'clickcount', reverse: 'true' } as const;

export function searchPath(params: Record<string, string | number>): string {
  const q = new URLSearchParams({ ...BASE_QUERY });
  for (const [k, v] of Object.entries(params)) q.set(k, String(v));
  return `/json/stations/search?${q}`;
}

/** Sendersuche; `rejected` zählt Einträge, die nicht abspielbar sind (HLS, Ogg, ohne Standort …) */
export const searchStations = (params: Record<string, string | number>, opts?: DirectoryOptions): Promise<SourceResult<{ stations: RadioStation[]; rejected: number }>> =>
  fetchDirectory(searchPath(params), readStations, opts);

export const fetchStats = (opts?: DirectoryOptions): Promise<SourceResult<RadioStats>> => fetchDirectory('/json/stats', readStats, { cacheTtlSec: 3600, ...opts });

const defs: SourceDef[] = [
  {
    id: RADIO_SOURCE, name: 'Radio Browser', publisher: 'Radio Browser (Gemeinschaftsprojekt, radio-browser.info)', category: 'tv', access: 'free',
    purpose: {
      de: 'Weltradio: Internetradiosender mit Standort als Kartenebene, Abspielen über den Kern',
      en: 'World radio: internet radio stations with location as a map layer, played through the core',
    },
    homepage: 'https://www.radio-browser.info', docsUrl: 'https://api.radio-browser.info',
    license: 'frei nutzbar laut Betreiber (Verzeichnisdaten); Programme: Rechte der Sender',
    attribution: 'Radio Browser (radio-browser.info) und der jeweilige Sender',
    accessNote: {
      de: 'Ohne Schlüssel. Einträge pflegen Nutzer selbst: Standort, Sprache und Schlagwörter sind nicht geprüft. Gezeigt werden nur Sender mit Standort, https-Adresse und MP3 oder AAC, die bei der letzten Prüfung des Verzeichnisses liefen. Beim Abspielen fragt der Kern den Eintrag erneut ab, meldet den Start dem Verzeichnis (zählt die Beliebtheit) und holt den Ton selbst; die Sender erfahren dabei die IP-Adresse dieses Rechners.',
      en: 'No key. Entries are maintained by users: location, language and tags are not verified. Only stations with location, https address and MP3 or AAC that worked at the directory\'s last check are shown. When playing, the core looks the entry up again, reports the start to the directory (counts popularity) and fetches the sound itself; the stations see the IP address of this computer.',
    },
    intervalSec: HOURS_6,
    // Kartenbewegungen laden andere Umkreise; jeder Umkreis bleibt 6 Stunden gespeichert
    minIntervalSec: 2,
    timeoutMs: 30_000,
    async test() {
      const { data } = await fetchStats({ cacheTtlSec: 0 });
      return {
        ok: true, count: data.stations,
        message: tr(`Verzeichnis antwortet: ${data.stations.toLocaleString('de-DE')} Sender, ${data.broken.toLocaleString('de-DE')} als gestört markiert`,
          `Directory answers: ${data.stations.toLocaleString('en-GB')} stations, ${data.broken.toLocaleString('en-GB')} marked broken`),
      };
    },
  },
];
export default defs;
