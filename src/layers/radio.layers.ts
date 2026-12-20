/**
 * Weltradio (Paket RADIO): Internetradiosender aus Radio Browser als Kartenebene. Klick öffnet das Senderfenster (`inspector:
 * 'radio'`, baut die Oberfläche); gespielt wird über den Kern (radio.rs), nie direkt aus dem Webview.
 */
import type { LayerDef } from '@/core/types';
import { RADIO_ATTRIBUTION, RADIO_LAYER, radioLayer } from '@/modules/radio/logic/layer';
import { REGIONAL_ZOOM, VIEW_LIMIT } from '@/modules/radio/logic/catalog';
import { RADIO_SOURCE } from '@/sources/radio.source';

export default [
  {
    id: RADIO_LAYER, de: 'Weltradio', en: 'World radio', category: 'infrastructure', order: 90,
    // Wunsch an types.ts: eigenes Symbol 'radio' (Funkmast); bis dahin der Blitz
    render: 'point', icon: 'radio', color: 'var(--series-5)', cluster: true, label: false,
    sourceIds: [RADIO_SOURCE], refreshSec: 6 * 3600, bboxDependent: true, timeless: true, quality: 'community',
    coverage: {
      de: `Weltweit, höchstens ${VIEW_LIMIT} Sender je Ausschnitt nach Beliebtheit`,
      en: `Worldwide, at most ${VIEW_LIMIT} stations per view by popularity`,
    },
    description: {
      de: `Internetradiosender mit Standort aus dem freien Verzeichnis Radio Browser: nur Sender mit https-Adresse und MP3 oder AAC, die bei der letzten Prüfung des Verzeichnisses liefen. Weit herausgezoomt die weltweit beliebtesten Sender samt Nachrichten-, Wetter- und Verkehrssendern, ab Zoomstufe ${REGIONAL_ZOOM} zusätzlich alle Sender im Umkreis der Kartenmitte. Standort, Sprache und Schlagwörter tragen Nutzer ein, sie sind nicht geprüft. Klick öffnet das Senderfenster; dort abspielen. Die Farbe zeigt die Rubrik.`,
      en: `Internet radio stations with location from the free Radio Browser directory: only stations with an https address and MP3 or AAC that worked at the directory's last check. Zoomed out the most popular stations worldwide including news, weather and traffic stations, from zoom level ${REGIONAL_ZOOM} also every station around the map centre. Location, language and tags are entered by users and not verified. Click opens the station window; play it there. The colour shows the category.`,
    },
    attribution: RADIO_ATTRIBUTION,
    inspector: 'radio',
    load: (ctx) => radioLayer(ctx),
  },
] satisfies LayerDef[] as LayerDef[];
