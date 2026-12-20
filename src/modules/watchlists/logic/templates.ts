/**
 * Die acht Beispielthemen aus Anforderung 24 als wählbare Vorlagen. Keine ist von selbst aktiv: Erst `createFromTemplate`
 * legt eine Watchlist an. Stichwörter in deutscher und englischer Schreibweise, weil die gespeicherten Feeds beides enthalten.
 */
import type { Bi } from '@/core/types';
import { saveWatchlist } from './store';
import type { Watchlist, WatchlistInput } from './types';

export interface WatchlistTemplate extends Bi {
  id: string;
  description: Bi;
  input: Omit<WatchlistInput, 'name'>;
}

export const WATCHLIST_TEMPLATES: WatchlistTemplate[] = [
  {
    id: 'infrastructure-sh', de: 'Infrastrukturprojekte in Schleswig-Holstein', en: 'Infrastructure projects in Schleswig-Holstein',
    description: { de: 'Bau, Ausbau und Planung von Straßen, Schienen, Brücken, Häfen und Netzen in Schleswig-Holstein.', en: 'Construction and planning of roads, rail, bridges, ports and networks in Schleswig-Holstein.' },
    input: {
      include: ['Infrastruktur*', 'Brücke*', '*brücke', 'Autobahn*', '"A 20"', 'A20', 'A7', 'Fehmarnbelt*', 'Bahnstrecke*', 'Schienen*', 'Ausbau*', 'Neubau*', 'Baustelle*', 'Planfeststellung*', 'Glasfaser*', 'Hafen*', 'Stromtrasse*', 'Umspannwerk*'],
      exclude: ['Lego'], regions: ['DE-SH'], windowHours: 72, intervalSec: 1800, priority: 'normal',
    },
  },
  {
    id: 'conflicts', de: 'Internationale Konfliktentwicklungen', en: 'International conflict developments',
    description: { de: 'Kampfhandlungen, Waffenruhen und militärische Entwicklungen weltweit.', en: 'Fighting, ceasefires and military developments worldwide.' },
    // Kein einzelnes „war“ (trifft das deutsche „war“) und kein einzelnes „Offensive“ (im Sport alltäglich): U10 sah
    // „FC Bayern macht gegen Werder Schritt aus dem Tief“ als Konfliktmeldung. Dazu Ausschlüsse für eindeutige Sportbegriffe.
    input: {
      include: [
        'Krieg*', 'Waffenruhe', 'Waffenstillstand*', 'Militäroffensive', 'Bodenoffensive', 'Gegenoffensive', 'Großoffensive', 'Luftangriff*', 'Raketenangriff*',
        'Drohnenangriff*', 'Truppen*', 'Gefecht*', 'Kampfhandlung*', '"the war"', '"civil war"', '"war crimes"', 'warfare', 'ceasefire', 'truce', 'airstrike*',
        '"military offensive"', '"ground offensive"', 'counteroffensive', 'troops', 'missile*', 'shelling', 'clashes',
      ],
      exclude: [
        'Krieg der Sterne', 'Star Wars', 'Preiskrieg', 'Rosenkrieg', 'Bundesliga', '"Champions League"', '"Europa League"', '"DFB-Pokal"', 'Spieltag*', 'Elfmeter',
      ],
      regions: [], sources: ['kind:news'], windowHours: 24, intervalSec: 900, priority: 'high',
    },
  },
  {
    id: 'energy-policy-de', de: 'Deutsche Energiepolitik', en: 'German energy policy',
    description: { de: 'Energiewende, Strom- und Gaspreise, Netze, Wasserstoff und Kraftwerke in Deutschland.', en: 'Energy transition, power and gas prices, grids, hydrogen and power plants in Germany.' },
    input: {
      include: ['Energiepolitik', 'Energiewende', 'Strompreis*', 'Gaspreis*', 'Netzentgelt*', 'Wasserstoff*', 'Windkraft*', 'Windenergie', 'Windpark*', 'Solar*', 'Photovoltaik', 'Kraftwerk*', 'Heizungsgesetz', 'Gebäudeenergiegesetz', 'Bundesnetzagentur', 'Netzausbau', 'Stromnetz*', 'LNG', 'Kohleausstieg', 'Atomkraft'],
      exclude: [], regions: ['DE'], windowHours: 48, intervalSec: 1800, priority: 'normal',
    },
  },
  {
    id: 'tenders', de: 'Öffentliche Ausschreibungen', en: 'Public tenders',
    description: {
      de: 'Meldungen über Vergaben und Ausschreibungen. Hinweis: Vergabeplattformen (TED, bund.de) sind keine angebundene Quelle; die Vorlage wertet nur Nachrichten aus.',
      en: 'News about procurement and tenders. Note: procurement platforms (TED, bund.de) are not a connected source; this template only evaluates news.',
    },
    input: {
      include: ['Ausschreibung*', 'Vergabe*', 'Auftragsvergabe', '"öffentlicher Auftrag"', '"öffentliche Aufträge"', 'Rahmenvertrag', 'Vergabekammer', 'tender*', 'procurement'],
      exclude: ['Stellenausschreibung*'], regions: ['DE'], sources: ['kind:news'], windowHours: 72, intervalSec: 3600, priority: 'normal',
    },
  },
  {
    id: 'metal-engineering', de: 'Metall- und Maschinenbau', en: 'Metalworking and mechanical engineering',
    description: { de: 'Maschinenbau, Stahl- und Metallindustrie: Aufträge, Werke, Tarife, Verbände.', en: 'Mechanical engineering, steel and metal industry: orders, plants, wage deals, associations.' },
    input: {
      include: ['Maschinenbau*', 'Metallindustrie', '"Metall- und Elektroindustrie"', 'Stahl*', 'Stahlindustrie', 'Aluminium*', 'Gießerei*', 'Werkzeugmaschine*', '"IG Metall"', 'Gesamtmetall', 'VDMA', 'Auftragseingang*', 'Industrieproduktion', 'steel', 'machinery'],
      exclude: ['"Heavy Metal"', 'Wacken'], regions: ['DE'], windowHours: 72, intervalSec: 3600, priority: 'normal',
    },
  },
  {
    id: 'storms-north-de', de: 'Unwetter in Norddeutschland', en: 'Severe weather in northern Germany',
    description: { de: 'Sturm, Sturmflut, Starkregen, Glätte und Hochwasser in Schleswig-Holstein, Hamburg, Bremen, Niedersachsen und Mecklenburg-Vorpommern; Meldungen und amtliche Warnungen (DWD, NINA).', en: 'Storms, storm surges, heavy rain, ice and floods in northern Germany; news and official warnings (DWD, NINA).' },
    input: {
      include: ['Unwetter*', 'Sturm', 'Sturmböen', 'Orkan*', 'Sturmflut*', 'Starkregen', 'Gewitter*', 'Hagel*', 'Glätte', 'Glatteis*', 'Schneefall', 'Schneesturm', 'Hochwasser*', 'Überschwemmung*', 'Überflutung*', 'Tornado*', 'Unwetterwarnung*', 'Wetterwarnung*'],
      exclude: ['"Sturm auf"', 'Shitstorm', '"Sturm Graz"'], regions: ['DE-SH', 'DE-HH', 'DE-HB', 'DE-NI', 'DE-MV'], windowHours: 24, intervalSec: 600, priority: 'high',
    },
  },
  {
    id: 'trade', de: 'Internationale Handelsbeziehungen', en: 'International trade relations',
    description: { de: 'Handelsabkommen, Zölle, Exportkontrollen und Sanktionen.', en: 'Trade agreements, tariffs, export controls and sanctions.' },
    input: {
      include: ['Handelsabkommen', 'Freihandel*', 'Zölle', 'Zoll + Handel*', 'Strafzoll*', 'Strafzölle', 'Importzoll*', 'Handelsstreit*', 'Handelskrieg*', 'Exportkontrolle*', 'Exportverbot*', 'Sanktion*', 'WTO', 'tariff*', '"trade deal"', '"trade war"', '"export controls"', 'sanction*'],
      exclude: [], regions: [], windowHours: 48, intervalSec: 1800, priority: 'normal',
    },
  },
  {
    id: 'ai-technology', de: 'Neue KI-Modelle und Technologieentwicklungen', en: 'New AI models and technology developments',
    description: { de: 'Sprachmodelle, KI-Anbieter, Halbleiter und Quantencomputer.', en: 'Language models, AI providers, semiconductors and quantum computing.' },
    input: {
      include: ['"Künstliche Intelligenz"', 'KI', 'KI-Modell*', 'Sprachmodell*', 'OpenAI', 'Anthropic', 'Claude', 'ChatGPT', 'Gemini', 'DeepSeek', 'Mistral', '"artificial intelligence"', '"AI model"', '"language model"', 'Halbleiter*', 'Chipfabrik*', 'semiconductor*', 'Quantencomputer*', '"quantum computing"'],
      exclude: [], regions: [], sources: ['kind:news'], windowHours: 48, intervalSec: 1800, priority: 'normal',
    },
  },
];

export const templateById = (id: string) => WATCHLIST_TEMPLATES.find((t) => t.id === id) ?? null;

/** Legt eine Watchlist nach Vorlage an. Name und Einstellungen lassen sich danach frei ändern. */
export async function createFromTemplate(id: string, overrides: Partial<WatchlistInput> = {}): Promise<Watchlist> {
  const t = templateById(id);
  if (!t) throw new Error(`Unbekannte Vorlage „${id}“`);
  return saveWatchlist({ name: t.de, ...t.input, notify: true, enabled: true, ...overrides } as WatchlistInput);
}
