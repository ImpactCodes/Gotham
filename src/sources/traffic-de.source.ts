/**
 * Verkehr in Deutschland (Anforderung 07.7, Bericht C 4): Autobahn-API des Bundes für Warnungen, Sperrungen und Baustellen.
 * Bahnmeldungen gibt es ohne DB-Zugang nicht als freie Schnittstelle; die nicht nutzbaren Wege stehen mit Grund am Ende.
 */
import { tr } from '@/core/i18n';
import { fetchSource, type SourceResult } from '@/core/source';
import type { Bi, SourceDef } from '@/core/types';
import { parseAutobahnList, parseAutobahnRoads } from '@/modules/germany/logic/parse';
import type { TrafficEvent, TrafficKind } from '@/modules/germany/logic/types';

const AUTOBAHN = 'https://verkehr.autobahn.de/o/autobahn';

/** Zwischenspeicher je Dienst: Warnungen ändern sich im Minutentakt, Baustellen selten. */
export const AUTOBAHN_TTL_SEC: Record<TrafficKind, number> = { warning: 240, closure: 540, roadworks: 1500 };

/** Alle Autobahnen mit Meldungen; einen Tag zwischengespeichert. */
export const fetchAutobahnRoads = (signal?: AbortSignal, cacheTtlSec = 86_400): Promise<SourceResult<string[]>> =>
  fetchSource('autobahn', { url: `${AUTOBAHN}/`, expect: 'json', signal, cacheTtlSec, validate: (b) => parseAutobahnRoads(b) });

/** Meldungen eines Dienstes für eine Autobahn */
export const fetchAutobahnService = (road: string, kind: TrafficKind, signal?: AbortSignal, cacheTtlSec?: number): Promise<SourceResult<TrafficEvent[]>> =>
  fetchSource('autobahn', {
    url: `${AUTOBAHN}/${encodeURIComponent(road)}/services/${kind}`, expect: 'json', signal, cacheTtlSec: cacheTtlSec ?? AUTOBAHN_TTL_SEC[kind],
    validate: (b, m) => parseAutobahnList(b, kind, road, m.fetchedAt),
  });

const unavailable = (d: Pick<SourceDef, 'id' | 'name' | 'publisher' | 'homepage' | 'license'> & { purpose: Bi; note: Bi; docsUrl?: string }): SourceDef => ({
  id: d.id, name: d.name, publisher: d.publisher, homepage: d.homepage, docsUrl: d.docsUrl, license: d.license, attribution: d.publisher,
  purpose: d.purpose, access: 'unavailable', accessNote: d.note, category: 'infrastructure', intervalSec: 0,
  test: async () => ({ ok: false, message: tr(d.note.de, d.note.en) }),
});

export default [
  {
    id: 'autobahn', name: 'Autobahn-API', publisher: 'Die Autobahn GmbH des Bundes', category: 'infrastructure', access: 'free',
    purpose: { de: 'Verkehrsmeldungen, Sperrungen und Baustellen auf Bundesautobahnen', en: 'Traffic warnings, closures and roadworks on federal motorways' },
    homepage: 'https://verkehr.autobahn.de/', docsUrl: 'https://autobahn.api.bund.dev/',
    license: 'Datenlizenz Deutschland – Namensnennung 2.0 (laut Portal, nicht erneut geprüft)', attribution: 'Die Autobahn GmbH des Bundes, verkehr.autobahn.de',
    accessNote: {
      de: 'Kein Schlüssel. Je Autobahn und Dienst ein Abruf (rund 100 Autobahnen); GOTHAM fragt höchstens vier gleichzeitig ab und speichert Warnungen 4 min, Sperrungen 9 min und Baustellen 25 min. Nur Bundesautobahnen, keine Bundes-, Landes- oder Gemeindestraßen.',
      en: 'No key. One request per motorway and service (about 100 motorways); GOTHAM asks at most four at a time and caches warnings for 4 min, closures for 9 min and roadworks for 25 min. Federal motorways only, no other roads.',
    },
    intervalSec: 300, minIntervalSec: 60, timeoutMs: 15_000,
    async test() {
      const { data: roads } = await fetchAutobahnRoads(undefined, 0);
      const { data: a1 } = await fetchAutobahnService(roads.includes('A1') ? 'A1' : roads[0], 'warning', undefined, 0);
      return { ok: true, count: roads.length, message: tr(`${roads.length} Autobahnen, ${a1.length} Warnungen auf der A1`, `${roads.length} motorways, ${a1.length} warnings on the A1`) };
    },
  },
  unavailable({
    id: 'db-timetables', name: 'DB Timetables / RIS', publisher: 'Deutsche Bahn AG (DB API Marketplace)', license: 'DB API Marketplace, Bedingungen je Schnittstelle',
    homepage: 'https://developers.deutschebahn.com/', purpose: { de: 'Störungen und Verspätungen im Bahnverkehr', en: 'Rail disruptions and delays' },
    note: {
      de: 'Verlangt ein Konto im DB API Marketplace mit Client-ID und Schlüssel (ohne Zugang HTTP 401). Ohne Zugang sind Endpunkte und Bedingungen nicht prüfbar, deshalb nicht angebunden. Bahnmeldungen kommen bis dahin aus Nachrichten.',
      en: 'Requires a DB API Marketplace account with client id and key (HTTP 401 without). Endpoints and terms cannot be verified without access, so it is not connected. Until then rail notices come from news.',
    },
  }),
  unavailable({
    id: 'strecken-info', name: 'strecken-info.de', publisher: 'DB InfraGO AG', license: 'Keine veröffentlichte Lizenz',
    homepage: 'https://strecken-info.de/', purpose: { de: 'Baustellen und Störungen im Schienennetz', en: 'Construction and disruptions in the rail network' },
    note: {
      de: 'Nur die interne Schnittstelle der Webseite (nicht dokumentiert, CORS nur für die eigene Seite, keine Lizenz). Rechtlich unklar, deshalb nicht angebunden.',
      en: 'Only the undocumented internal interface of the website (CORS for its own site only, no licence). Legally unclear, so it is not connected.',
    },
  }),
  unavailable({
    id: 'gtfs-de-rt', name: 'GTFS-Realtime Deutschland (gtfs.de)', publisher: 'gtfs.de', license: 'CC BY 4.0',
    homepage: 'https://gtfs.de/', purpose: { de: 'Echtzeitdaten des Nah- und Fernverkehrs', en: 'Real-time data of local and long-distance transport' },
    note: {
      de: 'Frei und lizenziert, aber 9 MB Protobuf je Abruf und ein Decoder, den die App nicht mitbringt. Liefert Verspätungen je Fahrt, keine Störungsmeldungen. Nicht angebunden.',
      en: 'Free and licensed, but 9 MB of protobuf per request and a decoder the app does not ship. Provides delays per trip, no disruption notices. Not connected.',
    },
  }),
  unavailable({
    id: 'db-transport-rest', name: 'db.transport.rest', publisher: 'Gemeinschaftsprojekt (derhuerst)', license: 'ISC (Software)',
    homepage: 'https://v6.db.transport.rest/', purpose: { de: 'Fahrplan und Verspätungen der Bahn', en: 'Rail timetable and delays' },
    note: {
      de: 'Die Hosts v5 und v6.db.transport.rest lösen am 17.12.2026 nicht mehr auf; der Dienst ist eingestellt.',
      en: 'The hosts v5 and v6.db.transport.rest no longer resolved on 17.12.2026; the service has been shut down.',
    },
  }),
] satisfies SourceDef[];
