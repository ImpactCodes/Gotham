/**
 * Kartenebenen Schifffahrt (Anforderung 07.4 und 15).
 *
 * Alle Schiffs-Ebenen teilen sich einen Abruf je Intervall (`modules/maritime/logic/feed.ts`) und laden nur bei sichtbarer
 * Karte und in einem Ausschnitt, für den es native Daten geben kann (`vesselGate`): Digitraffic deckt nur finnische Gewässer
 * ab. Anderswo steht die Ebene mit Grund auf „gesperrt" und verweist auf die eingebettete VesselFinder-Karte, statt eine leere
 * See als „keine Schiffe" zu zeigen. Dieselben Schiffe liefern „Live-Schiffsverkehr" und die Fachebenen mit derselben Kennung
 * (`digitraffic-ais:mmsi`); über `relatedTo` behalten die Fachebenen ihre Schiffe. Militärisch gekennzeichnete Schiffe kommen nicht vor.
 * Was AIS nicht unterscheidet (Container, Kreuzfahrt, Fähren) und wofür keine freie Quelle geprüft ist (Seeunfälle), nennt den Grund.
 */
import type { Bi, LayerDef } from '@/core/types';
import { INDISTINGUISHABLE } from '@/modules/maritime/logic/ais';
import { DIGITRAFFIC_AREA } from '@/modules/maritime/logic/coverage';
import { maritimeIntervalSec } from '@/modules/maritime/logic/feed';
import {
  densityLayer, isSailing, portLayer, portStatsLayer, seamarkRaster, vesselGate, vesselLayer, weatherLayer,
} from '@/modules/maritime/logic/layers';

const FINLAND: Bi = {
  de: `Nur ${DIGITRAFFIC_AREA.name.de}. Keine deutschen oder dänischen Gewässer; dort die Live-Karte von VesselFinder im eigenen Fenster (Schiffsradar).`,
  en: `Only ${DIGITRAFFIC_AREA.name.en}. No German or Danish waters; use the VesselFinder live map in its own window there (ship radar).`,
};
const WORLD: Bi = { de: 'Weltweit, Häfen der PortWatch-Datenbank', en: 'Worldwide, ports of the PortWatch database' };
const AIS_ATTRIBUTION = 'Fintraffic / digitraffic.fi (CC BY 4.0)';

const vessels = {
  category: 'maritime', render: 'point', cluster: false, label: true, sourceIds: ['digitraffic-ais'] as string[],
  coverage: FINLAND, quality: 'official', inspector: 'vessel', attribution: AIS_ATTRIBUTION, blocked: vesselGate,
} as const;

const SPECIALISED = ['maritime-cargo', 'maritime-tanker', 'maritime-passenger', 'maritime-fishing', 'maritime-sailing'];

const notDistinguishable = (note: Bi) => () => note;

export default [
  {
    ...vessels, id: 'maritime-live', de: 'Live-Schiffsverkehr', en: 'Live ship traffic', order: 10, icon: 'ship', color: 'var(--cat-maritime)',
    get refreshSec() { return maritimeIntervalSec(); }, relatedTo: SPECIALISED,
    description: {
      de: 'Ziviler Schiffsverkehr aus AIS, von den Schiffen selbst gemeldet und von Fintraffic empfangen. Farbe nach Schiffstyp; zwischen den Abrufen rechnet die Karte Schiffe in Fahrt aus Kurs und Fahrt weiter und kennzeichnet Schätzungen. Positionen in Fahrt gelten nach 10 min als veraltet und fallen nach 30 min weg, vor Anker oder festgemacht nach 30 min bzw. 2 h.',
      en: 'Civil ship traffic from AIS, reported by the ships themselves and received by Fintraffic. Colour by ship type; between requests the map extrapolates moving ships from course and speed and marks estimates. Positions under way count as outdated after 10 min and are dropped after 30 min, at anchor or moored after 30 min and 2 h.',
    },
    load: (ctx) => vesselLayer('maritime-live', ctx),
  },
  {
    ...vessels, id: 'maritime-cargo', de: 'Frachtschiffe', en: 'Cargo ships', order: 20, icon: 'ship', color: 'var(--series-1)',
    get refreshSec() { return maritimeIntervalSec(); },
    description: {
      de: 'AIS-Typ 70–79. Darunter fallen Container-, Massengut-, Stückgut- und Ro-Ro-Schiffe; AIS unterscheidet sie nicht.',
      en: 'AIS type 70–79. This includes container, bulk, general cargo and ro-ro ships; AIS does not distinguish them.',
    },
    load: (ctx) => vesselLayer('maritime-cargo', ctx, (v) => v.category === 'cargo'),
  },
  {
    ...vessels, id: 'maritime-container', de: 'Containerschiffe', en: 'Container ships', order: 30, icon: 'ship', color: 'var(--series-1)',
    refreshSec: 0, blocked: notDistinguishable(INDISTINGUISHABLE.container.note),
    description: INDISTINGUISHABLE.container.note,
  },
  {
    ...vessels, id: 'maritime-tanker', de: 'Tanker', en: 'Tankers', order: 40, icon: 'ship', color: 'var(--series-6)',
    get refreshSec() { return maritimeIntervalSec(); },
    description: {
      de: 'AIS-Typ 80–89 (Öl-, Chemikalien- und Gastanker). Die Gefahrgutkategorie A–D steht im Inspektor, sofern gemeldet.',
      en: 'AIS type 80–89 (oil, chemical and gas tankers). The hazard category A–D is shown in the inspector when reported.',
    },
    load: (ctx) => vesselLayer('maritime-tanker', ctx, (v) => v.category === 'tanker'),
  },
  {
    ...vessels, id: 'maritime-passenger', de: 'Passagierschiffe', en: 'Passenger ships', order: 50, icon: 'ship', color: 'var(--series-2)',
    get refreshSec() { return maritimeIntervalSec(); },
    description: {
      de: 'AIS-Typ 60–69. Fähren, Kreuzfahrt- und Ausflugsschiffe melden denselben Typ und erscheinen alle hier.',
      en: 'AIS type 60–69. Ferries, cruise ships and excursion boats report the same type and all appear here.',
    },
    load: (ctx) => vesselLayer('maritime-passenger', ctx, (v) => v.category === 'passenger'),
  },
  {
    ...vessels, id: 'maritime-cruise', de: 'Kreuzfahrtschiffe', en: 'Cruise ships', order: 60, icon: 'ship', color: 'var(--series-2)',
    refreshSec: 0, blocked: notDistinguishable(INDISTINGUISHABLE.cruise.note),
    description: INDISTINGUISHABLE.cruise.note,
  },
  {
    ...vessels, id: 'maritime-ferries', de: 'Fähren', en: 'Ferries', order: 70, icon: 'ship', color: 'var(--series-2)',
    refreshSec: 0, blocked: notDistinguishable(INDISTINGUISHABLE.ferry.note),
    description: INDISTINGUISHABLE.ferry.note,
  },
  {
    ...vessels, id: 'maritime-fishing', de: 'Fischereifahrzeuge', en: 'Fishing vessels', order: 80, icon: 'ship', color: 'var(--series-8)',
    get refreshSec() { return maritimeIntervalSec(); },
    description: {
      de: 'AIS-Typ 30. Kleine Fischereifahrzeuge ohne AIS-Pflicht fehlen.',
      en: 'AIS type 30. Small fishing vessels without AIS obligation are missing.',
    },
    load: (ctx) => vesselLayer('maritime-fishing', ctx, (v) => v.category === 'fishing'),
  },
  {
    ...vessels, id: 'maritime-sailing', de: 'Segelboote', en: 'Sailing boats', order: 90, icon: 'ship', color: 'var(--series-7)',
    get refreshSec() { return maritimeIntervalSec(); },
    description: {
      de: 'AIS-Typ 36 (Segelfahrzeug), dazu Sportboote und Schiffe ohne Typ mit dem Status „in Fahrt unter Segel". Viele Segelyachten melden sich nur als Sportboot (37) ohne Status und erscheinen dann im Live-Schiffsverkehr; Boote ohne AIS fehlen ganz.',
      en: 'AIS type 36 (sailing), plus pleasure craft and vessels without type reporting "under way sailing". Many sailing yachts only report as pleasure craft (37) without status and then appear in live ship traffic; boats without AIS are missing.',
    },
    load: (ctx) => vesselLayer('maritime-sailing', ctx, isSailing),
  },
  {
    id: 'maritime-ports', de: 'Häfen', en: 'Ports', category: 'maritime', order: 100, render: 'point', icon: 'anchor', color: 'var(--text-2)',
    label: true, sourceIds: ['imf-portwatch'], refreshSec: 86_400, timeless: true, coverage: WORLD, quality: 'research',
    attribution: 'IMF PortWatch (portwatch.imf.org), University of Oxford',
    description: {
      de: 'Häfen aus der Hafendatenbank von IMF PortWatch mit UN/LOCODE, Land, Anlaufzahlen nach Schiffsart, wichtigsten Warengruppen und Anteil am Seehandel des Landes. Wird täglich neu geladen; der Anbieter aktualisiert wöchentlich.',
      en: 'Ports from the IMF PortWatch port database with UN/LOCODE, country, port call counts by ship type, main commodity groups and share of the country\'s maritime trade. Reloaded daily; the provider updates weekly.',
    },
    load: (ctx) => portLayer(ctx),
  },
  {
    id: 'maritime-routes', de: 'Öffentliche Schifffahrtsrouten', en: 'Public shipping routes', category: 'maritime', order: 110, render: 'raster',
    icon: 'wave', color: 'var(--info)', sourceIds: ['openseamap'], refreshSec: 0, timeless: true, minZoom: 6,
    coverage: { de: 'Weltweit, dichte Erfassung in Europa', en: 'Worldwide, dense coverage in Europe' }, quality: 'community', attribution: '© OpenSeaMap contributors',
    description: {
      de: 'Seezeichen, Fahrwasser, Verkehrstrennungsgebiete und Tonnen aus OpenSeaMap als Kartenkacheln. Gemeinschaftsdaten, nicht amtlich und nicht zur Navigation. Ab Zoomstufe 6.',
      en: 'Seamarks, fairways, traffic separation schemes and buoys from OpenSeaMap as map tiles. Community data, not official and not for navigation. From zoom level 6.',
    },
    raster: () => seamarkRaster(),
  },
  {
    // „Schiffsverkehrsdichte“ als Jahresmittel für europäische Gewässer: `maritime-density-annual` (EMODnet, emodnet.layers.ts)
    ...vessels, id: 'maritime-density', de: 'Schiffsdichte live (Finnland)', en: 'Live ship density (Finland)', order: 120, render: 'heat', label: false,
    inspector: undefined, icon: 'dot', color: 'var(--cat-maritime)', bboxDependent: true, quality: 'derived',
    get refreshSec() { return maritimeIntervalSec(); },
    description: {
      de: 'Zahl der Schiffe je Rasterzelle (1° bis 0,1° nach Zoom) aus demselben Abruf wie die Schiffs-Ebenen. Momentaufnahme, kein Mittel über die Zeit, und nur dort, wo native AIS-Daten vorliegen.',
      en: 'Number of ships per grid cell (1° to 0.1° by zoom) from the same request as the vessel layers. A snapshot, not an average over time, and only where native AIS data exists.',
    },
    load: (ctx) => densityLayer(ctx),
  },
  {
    id: 'maritime-casualties', de: 'Veröffentlichte Seeunfälle', en: 'Published marine casualties', category: 'maritime', order: 130, render: 'point',
    icon: 'warning', color: 'var(--warn)', sourceIds: [], refreshSec: 0, coverage: { de: 'Keine Quelle angebunden', en: 'No source connected' },
    quality: 'official',
    blocked: () => ({
      de: 'Keine geprüfte freie Quelle: Keine der geprüften Quellen (Berichte A bis D) liefert veröffentlichte Seeunfälle mit Ort als Daten. Untersuchungsberichte (z. B. der Bundesstelle für Seeunfalluntersuchung) und die IMO-Datenbank GISIS sind nicht geprüft; GISIS verlangt eine Anmeldung.',
      en: 'No verified free source: none of the verified sources (reports A to D) provides published marine casualties with location as data. Investigation reports (e.g. of the German Federal Bureau of Maritime Casualty Investigation) and the IMO database GISIS are not verified; GISIS requires a login.',
    }),
    description: {
      de: 'Veröffentlichte Seeunfälle mit Ort. Derzeit ohne Datengrundlage; der Grund steht im Ebenenmenü.',
      en: 'Published marine casualties with location. Currently without a data basis; the reason is shown in the layer menu.',
    },
  },
  {
    id: 'maritime-port-stats', de: 'Hafenstatistiken', en: 'Port statistics', category: 'maritime', order: 140, render: 'heat', icon: 'dot',
    color: 'var(--series-3)', sourceIds: ['imf-portwatch'], refreshSec: 86_400, timeless: true, coverage: WORLD, quality: 'research',
    attribution: 'IMF PortWatch (portwatch.imf.org), University of Oxford',
    description: {
      de: 'Schiffsanläufe je Hafen als Heatmap, aufgeschlüsselt nach Container, Massengut, Stückgut, Ro-Ro und Tanker (Zähler der PortWatch-Hafendatenbank, Bezugszeitraum dort beschrieben). Keine tagesaktuellen Zahlen.',
      en: 'Port calls per port as a heat map, broken down by container, dry bulk, general cargo, ro-ro and tanker (counts of the PortWatch port database, reference period described there). Not daily figures.',
    },
    load: (ctx) => portStatsLayer(ctx),
  },
  {
    id: 'maritime-weather', de: 'Seegang', en: 'Sea state', category: 'maritime', order: 150, render: 'point', icon: 'wave', color: 'var(--info)',
    label: true, sourceIds: ['open-meteo-marine'], refreshSec: 3600,
    coverage: { de: '18 feste Punkte in Nord- und Ostsee, Kattegat, Skagerrak und finnischen Gewässern', en: '18 fixed points in the North Sea, Baltic, Kattegat, Skagerrak and Finnish waters' },
    quality: 'research', attribution: 'Weather data by Open-Meteo.com (CC BY 4.0)',
    description: {
      de: 'Wellenhöhe und mittlere Wellenrichtung aus dem Seegangsmodell von Open-Meteo, stündlich, vor den priorisierten Revieren. Modellwerte, keine Messungen; Farbe nach Wellenhöhe (unter 1 m, bis 2,5 m, bis 4 m, darüber).',
      en: 'Wave height and mean wave direction from the Open-Meteo wave model, hourly, off the priority areas. Model values, not measurements; colour by wave height (below 1 m, up to 2.5 m, up to 4 m, above).',
    },
    load: (ctx) => weatherLayer(ctx),
  },
] satisfies LayerDef[] as LayerDef[];
