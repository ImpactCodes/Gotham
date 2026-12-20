/**
 * Kartenebenen Wirtschaft und Infrastruktur (Anforderung 07.6).
 *
 * Datengrundlage je Ebene: Weltbank (BIP je Land), IMF PortWatch (Handelshäfen, Engpässe), WRI Global Power Plant Database
 * (Kraftwerkskapazität, nur je Land summiert), Energy-Charts (Stromversorgung Deutschland), IODA und optional Cloudflare Radar
 * (Internetstörungen), OpenRailwayMap (Schienennetz). Für Industriegebiete, Handelswege und Gasspeicher gibt es keine freie,
 * geprüfte Quelle: Diese Ebenen nennen den Grund statt erfundener Daten. Handelshäfen nutzen dieselben Kennungen wie die
 * Hafen-Ebene der Schifffahrt; über `relatedTo` erscheint ein Hafen nur einmal.
 */
import type { Bi, LayerDef } from '@/core/types';
import {
  chokepointsLayer, gdpLayer, NO_DATA, outagesLayer, powerPlantsLayer, powerSupplyLayer, radarGate, radarLayer, railRaster, tradePortsLayer,
} from '@/modules/economy/logic/layers';

const WORLD: Bi = { de: 'Weltweit', en: 'Worldwide' };
const COUNTRY_LEVEL: Bi = {
  de: 'Länderwerte stehen am Mittelpunkt des Landes und sind keine Ortsangabe.',
  en: 'Country values are placed at the centre of the country and are not a location.',
};
const blockedLayer = (note: Bi) => () => note;

const base = { category: 'infrastructure', render: 'point', defaultOn: false } as const;

export default [
  {
    ...base, id: 'economic-centers', de: 'Wirtschaftszentren (Länder nach BIP)', en: 'Economic centres (countries by GDP)', order: 10, icon: 'diamond',
    color: 'var(--cat-infrastructure)', label: true, sourceIds: ['worldbank'], refreshSec: 86_400, timeless: true, coverage: WORLD, quality: 'official',
    attribution: 'Weltbank, World Development Indicators (CC BY 4.0)',
    description: {
      de: `Bruttoinlandsprodukt je Land in laufenden US-Dollar (Weltbank, jüngstes Jahr der letzten sechs), mit Rang. Ein Verzeichnis einzelner Wirtschaftsstandorte oder Städte gibt es nicht als freie, geprüfte Quelle; die Ebene zeigt deshalb Länder. ${COUNTRY_LEVEL.de}`,
      en: `Gross domestic product per country in current US dollars (World Bank, latest year of the last six), with rank. A directory of individual business locations or cities is not available as a free, verified source; the layer therefore shows countries. ${COUNTRY_LEVEL.en}`,
    },
    load: (ctx) => gdpLayer(ctx),
  },
  {
    ...base, id: 'industrial-areas', de: 'Industriegebiete', en: 'Industrial areas', order: 20, icon: 'building', color: 'var(--cat-infrastructure)',
    sourceIds: [], refreshSec: 0, coverage: { de: 'Keine Quelle angebunden', en: 'No source connected' }, quality: 'community',
    blocked: blockedLayer(NO_DATA.industrial),
    description: { de: 'Industrie- und Gewerbeflächen. Derzeit ohne Datengrundlage; der Grund steht im Ebenenmenü.', en: 'Industrial and commercial areas. Currently without a data basis; the reason is shown in the layer menu.' },
  },
  {
    ...base, id: 'trade-ports', de: 'Handelshäfen', en: 'Trade ports', order: 30, icon: 'anchor', color: 'var(--series-5)', label: true,
    sourceIds: ['imf-portwatch'], refreshSec: 86_400, timeless: true, relatedTo: ['maritime-ports'], coverage: { de: 'Weltweit, Häfen der PortWatch-Datenbank mit Frachtanläufen', en: 'Worldwide, ports of the PortWatch database with cargo calls' },
    quality: 'research', attribution: 'IMF PortWatch (portwatch.imf.org), University of Oxford',
    description: {
      de: 'Häfen mit Anläufen von Container-, Massengut-, Stückgut-, Ro-Ro- und Tankschiffen sowie ihrem Anteil am Seehandel des Landes (IMF PortWatch). Dieselben Häfen wie in „Häfen" der Schifffahrt: Ist jene Ebene aktiv, erscheint jeder Hafen nur dort. Der Anbieter aktualisiert wöchentlich.',
      en: 'Ports with calls of container, dry bulk, general cargo, ro-ro and tanker ships and their share of the country\'s maritime trade (IMF PortWatch). The same ports as in "Ports" of the maritime category: when that layer is active, each port appears only there. The provider updates weekly.',
    },
    load: (ctx) => tradePortsLayer(ctx),
  },
  {
    ...base, id: 'trade-routes', de: 'Internationale Handelswege', en: 'International trade routes', order: 40, icon: 'wave', color: 'var(--series-5)',
    sourceIds: [], refreshSec: 0, coverage: { de: 'Keine Quelle angebunden', en: 'No source connected' }, quality: 'research',
    blocked: blockedLayer(NO_DATA.routes),
    description: { de: 'Linien der großen See- und Landhandelswege. Derzeit ohne Datengrundlage; der Grund und verwandte Ebenen stehen im Ebenenmenü.', en: 'Lines of the major sea and land trade routes. Currently without a data basis; the reason and related layers are shown in the layer menu.' },
  },
  {
    ...base, id: 'energy-infrastructure', de: 'Energieinfrastruktur (aggregiert)', en: 'Energy infrastructure (aggregated)', order: 50, icon: 'bolt',
    color: 'var(--series-3)', label: true, sourceIds: ['wri-gppd'], refreshSec: 0, timeless: true, coverage: WORLD, quality: 'research',
    attribution: 'World Resources Institute, Global Power Plant Database v1.3 (CC BY 4.0)',
    description: {
      de: `Installierte Kraftwerksleistung je Land, aufgeteilt nach Energieträgern, aus der Global Power Plant Database des WRI (Stand 2021, nicht mehr gepflegt; etwa 12 MB, nur beim Einschalten geladen). Nur Summen je Land, keine einzelnen Anlagen. ${COUNTRY_LEVEL.de}`,
      en: `Installed power plant capacity per country, split by fuel, from the WRI Global Power Plant Database (as of 2021, no longer maintained; about 12 MB, loaded only when switched on). Totals per country only, no individual plants. ${COUNTRY_LEVEL.en}`,
    },
    load: (ctx) => powerPlantsLayer(ctx),
  },
  {
    ...base, id: 'energy-supply', de: 'Energieversorgungslage', en: 'Energy supply situation', order: 60, icon: 'flame', color: 'var(--warn)',
    sourceIds: ['agsi'], refreshSec: 0, coverage: { de: 'Keine Quelle angebunden', en: 'No source connected' }, quality: 'official',
    blocked: blockedLayer(NO_DATA.energySupply),
    description: { de: 'Füllstände der Gasspeicher in Europa. Derzeit ohne Zugang; der Grund steht im Ebenenmenü.', en: 'Gas storage levels in Europe. Currently without access; the reason is shown in the layer menu.' },
  },
  {
    ...base, id: 'internet-outages', de: 'Internetstörungen', en: 'Internet outages', order: 70, icon: 'warning', color: 'var(--sev-3)', label: true,
    sourceIds: ['ioda'], refreshSec: 600, persist: true, coverage: { de: 'Weltweit, je Land', en: 'Worldwide, per country' }, quality: 'research',
    attribution: 'IODA, Internet Intelligence Lab, Georgia Tech / CAIDA',
    description: {
      de: `Von IODA erkannte Störungen der Internet-Erreichbarkeit je Land im gewählten Zeitraum (höchstens 7 Tage), aus BGP-Routen, aktiven Messungen und Darknet-Verkehr; mehrere Messverfahren zu einem Land sind zusammengefasst. Eine Erkennung ist eine statistische Auffälligkeit, keine bestätigte Abschaltung. „Andauernd" heißt: Das letzte Ereignis endete höchstens 30 Minuten vor dem Abruf. ${COUNTRY_LEVEL.de}`,
      en: `Disruptions of internet reachability per country detected by IODA in the selected period (at most 7 days), from BGP routes, active probing and darknet traffic; several methods for one country are merged. A detection is a statistical anomaly, not a confirmed shutdown. "Ongoing" means the last event ended at most 30 minutes before the request. ${COUNTRY_LEVEL.en}`,
    },
    load: (ctx) => outagesLayer(ctx),
  },
  {
    ...base, id: 'internet-outages-radar', de: 'Internetausfälle (Cloudflare Radar)', en: 'Internet outages (Cloudflare Radar)', order: 75, icon: 'warning',
    color: 'var(--sev-4)', label: true, sourceIds: ['cloudflare-radar'], refreshSec: 900, persist: true, coverage: { de: 'Weltweit, je Land; nur mit eigenem Schlüssel', en: 'Worldwide, per country; own key only' },
    quality: 'research', attribution: 'Cloudflare Radar (CC BY-NC 4.0)', blocked: radarGate,
    description: {
      de: `Von Cloudflare beschriebene Internetausfälle der letzten 7 Tage mit Ursache (z. B. behördlich angeordnet, Stromausfall, Kabelschaden). Nur mit eigenem kostenlosem API-Token. ${COUNTRY_LEVEL.de}`,
      en: `Internet outages of the last 7 days described by Cloudflare with their cause (e.g. government directed, power outage, cable cut). Own free API token only. ${COUNTRY_LEVEL.en}`,
    },
    load: (ctx) => radarLayer(ctx),
  },
  {
    ...base, id: 'power-supply', de: 'Stromversorgungslage', en: 'Power supply situation', order: 80, icon: 'bolt', color: 'var(--series-3)', label: true,
    sourceIds: ['energy-charts'], refreshSec: 900, coverage: { de: 'Deutschland', en: 'Germany' }, quality: 'research',
    attribution: 'Energy-Charts, Fraunhofer ISE (CC BY 4.0)',
    description: {
      de: 'Momentaufnahme für Deutschland: Netzlast, Anteil erneuerbarer Energien an der Last, Saldo des grenzüberschreitenden Stromhandels und die Ökostrom-Ampel von Energy-Charts (letzte Viertelstunde mit Wert). Die Ampel zeigt den Anteil erneuerbarer Energien, nicht die Versorgungssicherheit. Andere Länder sind nicht geprüft.',
      en: 'Snapshot for Germany: grid load, renewable share of load, balance of cross-border power trade and the Energy-Charts green power signal (latest quarter-hour with a value). The signal shows the renewable share, not supply security. Other countries are not verified.',
    },
    load: (ctx) => powerSupplyLayer(ctx),
  },
  {
    ...base, id: 'trade-chokepoints', de: 'Internationale Handelsengpässe', en: 'International trade chokepoints', order: 90, icon: 'diamond', color: 'var(--warn)',
    label: true, sourceIds: ['imf-portwatch'], refreshSec: 86_400, coverage: { de: 'Weltweit, Kanäle und Meerengen der PortWatch-Liste', en: 'Worldwide, canals and straits of the PortWatch list' },
    quality: 'derived', attribution: 'IMF PortWatch (portwatch.imf.org), University of Oxford',
    description: {
      de: 'Kanäle und Meerengen (Suez, Panama, Bab el-Mandeb, Hormus u. a.) mit dem Mittel der täglichen Durchfahrten der letzten sieben Tage und der Veränderung gegenüber den sieben Tagen davor, berechnet aus den Tageswerten von IMF PortWatch (etwa 4 Tage verzögert, wöchentlich aktualisiert). Eine Veränderung erscheint nur bei vollständigen Wochen.',
      en: 'Canals and straits (Suez, Panama, Bab el-Mandeb, Hormuz and others) with the mean daily transits of the last seven days and the change against the seven days before, computed from IMF PortWatch daily values (about 4 days delayed, updated weekly). A change is shown only for complete weeks.',
    },
    load: (ctx) => chokepointsLayer(ctx),
  },
  {
    id: 'public-transport', de: 'Öffentliche Verkehrsverbindungen (Schiene)', en: 'Public transport links (rail)', category: 'infrastructure', order: 100,
    render: 'raster', icon: 'train', color: 'var(--series-4)', sourceIds: ['openrailwaymap'], refreshSec: 0, timeless: true, defaultOn: false,
    coverage: { de: 'Weltweit, dichte Erfassung in Europa', en: 'Worldwide, dense coverage in Europe' }, quality: 'community',
    attribution: 'Daten © OpenStreetMap contributors, Kacheln: OpenRailwayMap (CC BY-SA 2.0)',
    description: {
      de: 'Schienennetz aus OpenStreetMap als Kartenkacheln von OpenRailwayMap (Strecken, Bahnhöfe). Gemeinschaftsdaten, keine Fahrpläne oder Verbindungsauskunft. Beim Einschalten prüft die App eine Kachel; antwortet der Server nicht mit einem Bild, steht die Ebene mit Grund auf Fehler. Bahnstörungen in Deutschland zeigt „Bahnverkehrsmeldungen".',
      en: 'Railway network from OpenStreetMap as OpenRailwayMap map tiles (lines, stations). Community data, no timetables or journey planning. When switched on, the app checks one tile; if the server does not answer with an image, the layer shows an error with its reason. Rail disruptions in Germany are in "Rail traffic notices".',
    },
    raster: () => railRaster(),
  },
] satisfies LayerDef[] as LayerDef[];
