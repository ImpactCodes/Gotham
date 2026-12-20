/**
 * Deutschland: Verkehr, Baustellen, Bahn, Einrichtungen und Gewerbe (Anforderung 07.7).
 *
 * Die übrigen Punkte aus 07.7 liegen in anderen Ebenendateien und werden hier nicht gedoppelt: Polizei und Feuerwehr
 * (`news-police`), regionale Nachrichten (`news-de`), DWD (`dwd-warnings`), Hochwasser (`flood-warnings-de`), PEGELONLINE
 * (`water-levels`), Webcams (`webcams`). Zuordnung für die Deutschland-Ansicht: `GERMANY_TOPICS` in `modules/germany/logic`.
 */
import { sourceInterval } from '@/core/source';
import type { Bi, LayerDef } from '@/core/types';
import { BUSINESSES, PUBLIC_FACILITIES } from '@/modules/address/logic/categories';
import { poiGate, poiLayer } from '@/modules/address/logic/layers';
import { railLayer } from '@/modules/germany/logic/rail';
import { trafficLayer } from '@/modules/germany/logic/traffic';
import { FEEDS } from '@/modules/news/logic/feeds';
import { OVERPASS_INSTANCES } from '@/sources/poi.source';

const MOTORWAYS: Bi = {
  de: 'Nur Bundesautobahnen. Für Bundes-, Landes- und Gemeindestraßen gibt es keine bundesweite freie Quelle.',
  en: 'Federal motorways only. There is no free nationwide source for other roads.',
};
const OSM: Bi = {
  de: 'Weltweit, so vollständig wie OpenStreetMap am Ort; nur im sichtbaren Ausschnitt.',
  en: 'Worldwide, as complete as OpenStreetMap locally; only in the visible view.',
};
const AUTOBAHN_ATTRIBUTION = 'Die Autobahn GmbH des Bundes, verkehr.autobahn.de (Datenlizenz Deutschland – Namensnennung 2.0)';
const POI_ATTRIBUTION = '© OpenStreetMap-Mitwirkende, ODbL 1.0 (Overpass, Photon) · mit Schlüssel: Powered by Geoapify';
/** Overpass-Ausweichkette, Photon als Teilergebnis, Geoapify mit Schlüssel (`sources/poi.source.ts`, `geocoding.source.ts`) */
const POI_SOURCES = [...OVERPASS_INSTANCES.map((i) => i.sourceId), 'photon', 'geoapify'];
const NEWS_DE = [...new Set(FEEDS.filter((f) => f.scope === 'DE').map((f) => f.source))];

const base = { category: 'germany', render: 'point' } as const;

export default [
  {
    ...base, id: 'de-traffic', de: 'Verkehrsstörungen', en: 'Traffic disruptions', order: 80, icon: 'warning', color: 'var(--sev-3)',
    sourceIds: ['autobahn'], get refreshSec() { return sourceInterval('autobahn', 300); }, persist: true,
    coverage: MOTORWAYS, quality: 'official', attribution: AUTOBAHN_ATTRIBUTION,
    description: {
      de: 'Staus, stockender Verkehr, Gefahren und Sperrungen der Autobahn GmbH, alle fünf Minuten. Gesperrte Strecken sind kritisch markiert, angekündigte Sperrungen eine Stufe niedriger. Der Streckenverlauf erscheint als Linie.',
      en: 'Traffic jams, slow traffic, hazards and closures from Autobahn GmbH, every five minutes. Blocked sections are marked critical, announced closures one level lower. The affected section is drawn as a line.',
    },
    load: (ctx) => trafficLayer('de-traffic', ['closure', 'warning'], ctx),
  },
  {
    ...base, id: 'de-roadworks', de: 'Öffentliche Baustellen', en: 'Public roadworks', order: 81, icon: 'road', color: 'var(--warn)',
    sourceIds: ['autobahn'], get refreshSec() { return Math.max(1800, sourceInterval('autobahn', 300)); }, persist: true,
    // Eine Baustelle mit Sperrung steht auch in der Sperrungsliste: Dann behält „Verkehrsstörungen" sie
    relatedTo: ['de-traffic'],
    coverage: MOTORWAYS, quality: 'official', attribution: AUTOBAHN_ATTRIBUTION,
    description: {
      de: 'Baustellen auf Bundesautobahnen mit Zeitraum und Fahrstreifen laut Autobahn GmbH, alle 30 Minuten. Baustellen mit Sperrung erscheinen unter „Verkehrsstörungen".',
      en: 'Roadworks on federal motorways with period and lanes from Autobahn GmbH, every 30 minutes. Roadworks with a closure appear under "Traffic disruptions".',
    },
    load: (ctx) => trafficLayer('de-roadworks', ['roadworks'], ctx),
  },
  {
    ...base, id: 'de-rail', de: 'Bahnverkehrsmeldungen', en: 'Rail traffic notices', order: 82, icon: 'train', color: 'var(--series-4)',
    sourceIds: NEWS_DE, refreshSec: 60, timeFiltered: true, quality: 'media', inspector: 'article',
    attribution: 'Jeweilige Redaktion (Nachrichtenfeeds); Ort aus dem Titel',
    coverage: { de: 'Deutschland, soweit Nachrichten darüber berichten', en: 'Germany, as far as news report on it' },
    description: {
      de: 'Nachrichtenmeldungen über Störungen, Sperrungen und Streiks im Bahnverkehr mit eindeutigem Ort, letzte 48 Stunden. Keine amtliche Lage: Störungsmeldungen der Bahn gibt es nur mit eigenem Zugang zum DB API Marketplace. Ist „Nachrichten Deutschland" aktiv, erscheint eine Meldung dort statt hier.',
      en: 'News reports about disruptions, closures and strikes in rail traffic with an unambiguous place, last 48 hours. Not an official picture: rail disruption notices require your own DB API Marketplace access. With "News Germany" active, a report appears there instead.',
    },
    load: (ctx) => railLayer('de-rail', ctx),
  },
  {
    ...base, id: 'de-facilities', de: 'Öffentliche Einrichtungen', en: 'Public facilities', order: 83, icon: 'building', color: 'var(--info)',
    sourceIds: POI_SOURCES, refreshSec: 0, bboxDependent: true, minZoom: 13, timeless: true, label: true,
    coverage: OSM, quality: 'community', attribution: POI_ATTRIBUTION, blocked: poiGate,
    description: {
      de: 'Polizei- und Feuerwehrwachen, Rettungswachen, Krankenhäuser, Apotheken und Bahnhöfe aus OpenStreetMap, ab Zoomstufe 13. Mit Geoapify-Schlüssel über Geoapify, sonst über die erste erreichbare von vier öffentlichen Overpass-Instanzen; antwortet keine, zeigt Photon ein gekennzeichnetes Teilergebnis. Ergebnisse bleiben 30 Minuten je Kachel gespeichert; Ausfälle werden mit Grund genannt.',
      en: 'Police and fire stations, ambulance stations, hospitals, pharmacies and railway stations from OpenStreetMap, from zoom level 13. With a Geoapify key via Geoapify, otherwise via the first reachable of four public Overpass instances; if none answers, Photon shows a marked partial result. Results are cached for 30 minutes per tile; failures are named with their reason.',
    },
    load: (ctx) => poiLayer('de-facilities', PUBLIC_FACILITIES, ctx),
  },
  {
    ...base, id: 'de-business', de: 'Restaurants und Gewerbe', en: 'Restaurants and businesses', order: 84, icon: 'dot', color: 'var(--series-3)',
    sourceIds: POI_SOURCES, refreshSec: 0, bboxDependent: true, minZoom: 15, timeless: true, label: true,
    coverage: OSM, quality: 'community', attribution: POI_ATTRIBUTION, blocked: poiGate,
    description: {
      de: 'Restaurants, Pizzerien, Imbisse, Supermärkte, Tankstellen, Hotels und Werkstätten aus OpenStreetMap, wegen der Menge erst ab Zoomstufe 15. Nur Einrichtungen und Gewerbe, keine privaten Einträge. Ohne Geoapify-Schlüssel über die erste erreichbare öffentliche Overpass-Instanz, sonst Photon als gekennzeichnetes Teilergebnis (höchstens 50 nächste Objekte).',
      en: 'Restaurants, pizzerias, fast food, supermarkets, fuel stations, hotels and car repair from OpenStreetMap, because of their number only from zoom level 15. Facilities and businesses only, no private entries. Without a Geoapify key via the first reachable public Overpass instance, otherwise Photon as a marked partial result (at most 50 nearest objects).',
    },
    load: (ctx) => poiLayer('de-business', BUSINESSES, ctx),
  },
] satisfies LayerDef[] as LayerDef[];
