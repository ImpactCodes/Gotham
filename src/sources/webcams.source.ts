/** Quellen der Webcams und der offizielle YouTube-Player (auch für TV). Die offenen Behördenlisten stehen in webcams-open.source.ts. */
import { tr } from '@/core/i18n';
import { fetchSource } from '@/core/source';
import type { Bi, SourceDef } from '@/core/types';
import { youtubeOembedUrl } from '@/modules/tv/logic/youtube';
import { OPEN_PROVIDERS } from '@/modules/webcams/logic/open-providers';
import { CALTRANS_LICENSE, FOTOWEBCAM_TERMS } from '@/modules/webcams/logic/open-parsers';
import { baseCameras, digitrafficCameras, LINK_SOURCE, tflCameras, WINDY_COURTESY, windyCameras } from '@/modules/webcams/logic/providers';
import { SKYLINE_LICENSE, SKYLINE_SOURCE } from '@/modules/webcams/logic/skyline';

/** Erlaubnis der Anbieter livespotting, IPCamLive, feratel und wetter.com an den Nutzer (Entscheidung 19.12.2026, Paket CAM4) */
const PERMIT_LICENSE = 'Einbinden und Objekterkennung für privates, nicht-kommerzielles Projekt mit Erlaubnis des Anbieters (19.12.2026)';

const counted = (n: number) => ({ ok: n > 0, count: n, message: tr(`${n} Kameras empfangen`, `${n} cameras received`) });
const providerTest = (sourceId: string) => async () => counted((await OPEN_PROVIDERS.find((p) => p.sourceId === sourceId)!.load()).length);

const unavailable = (d: Pick<SourceDef, 'id' | 'name' | 'publisher' | 'homepage' | 'license'>, note: Bi): SourceDef => ({
  ...d, attribution: d.publisher, purpose: { de: 'Webcams', en: 'Webcams' }, access: 'unavailable', accessNote: note,
  category: 'webcam', intervalSec: 0, test: async () => ({ ok: false, message: tr(note.de, note.en) }),
});

const defs: SourceDef[] = [
  {
    id: 'youtube', name: 'YouTube-Player', publisher: 'Google Ireland Ltd.', category: 'webcam',
    purpose: { de: 'Livestreams von Kamerabetreibern und Sendern im offiziellen Player', en: 'Live streams of camera operators and broadcasters in the official player' },
    homepage: 'https://www.youtube.com/', docsUrl: 'https://developers.google.com/youtube/player_parameters', termsUrl: 'https://www.youtube.com/t/terms',
    license: 'YouTube-Nutzungsbedingungen; Rechte bei den Betreibern', attribution: 'YouTube', access: 'free', intervalSec: 6 * 3600,
    accessNote: { de: 'Beim Abspielen verbindet sich die App direkt mit YouTube.', en: 'During playback the app connects directly to YouTube.' },
    async test() {
      const id = baseCameras().find((c) => c.youtubeId)?.youtubeId ?? '';
      const { data } = await fetchSource('youtube', {
        url: youtubeOembedUrl(id), expect: 'json', cacheTtlSec: 0, staleIfError: false,
        validate: (b) => { if (typeof b?.title !== 'string') throw new Error('Titel fehlt'); return b.title as string; },
      });
      return { ok: true, count: 1, message: tr(`Einbettbar: ${data}`, `Embeddable: ${data}`) };
    },
  },
  {
    id: 'foto-webcam', name: 'foto-webcam.eu', publisher: 'foto-webcam.eu (Gerhard Keuschnig, Florian Radlherr)', category: 'webcam',
    purpose: { de: 'Hochauflösende Standbilder von Webcams in Deutschland und den Alpen, etwa alle 10 bis 30 Minuten', en: 'High-resolution still images from webcams in Germany and the Alps, about every 10 to 30 minutes' },
    homepage: 'https://www.foto-webcam.eu/', docsUrl: 'https://www.foto-webcam.eu/webcam/include/metadata.php', termsUrl: 'https://www.foto-webcam.eu/impressum/',
    license: 'Einbindung je Kamera erlaubt (Webcam-Infos); keine offene Lizenz', attribution: `Bilder: www.foto-webcam.eu. ${FOTOWEBCAM_TERMS}`,
    access: 'free', intervalSec: 600, minIntervalSec: 120,
    accessNote: { de: 'Jedes Bild verlinkt auf die Kameraseite; das Bild wird nie beschnitten. Partnerkameras anderer Seiten werden nicht übernommen.', en: 'Each image links to the camera page and is never cropped. Partner cameras from other sites are not included.' },
    test: providerTest('foto-webcam'),
  },
  {
    id: 'bretten-webcams', name: 'Webcams Stadt Bretten', publisher: 'Stadt Bretten', category: 'webcam',
    purpose: { de: 'Standbilder vom Marktplatz und Pfeiferturm in Bretten', en: 'Still images of the market square and Pfeiferturm in Bretten' },
    homepage: 'https://www.bretten.de/stadt-rathaus-verwaltung/webcams-marktplatz-und-pfeiferturm', docsUrl: 'https://www.govdata.de/',
    license: 'CC BY 4.0 (Open Data Baden-Württemberg)', attribution: 'Stadt Bretten, CC BY 4.0', access: 'free', intervalSec: 600, minIntervalSec: 60,
    async test() {
      const r = await fetchSource('bretten-webcams', {
        url: 'https://www.bretten.de/sites/default/files/Webcm_Mark/image.jpg', expect: 'bytes', cacheTtlSec: 0, staleIfError: false,
        validate: (b: Uint8Array) => { if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error('kein JPEG'); return b.length; },
      });
      const name = Object.keys(r.headers).find((k) => k.toLowerCase() === 'last-modified');
      return { ok: true, count: 1, message: tr(`Bild empfangen, Stand ${name ? r.headers[name] : 'unbekannt'}`, `Image received, as of ${name ? r.headers[name] : 'unknown'}`) };
    },
  },
  {
    id: SKYLINE_SOURCE, name: 'SkylineWebcams', publisher: 'VisioRay S.r.l. (SkylineWebcams)', category: 'webcam',
    purpose: { de: 'Webcams in Deutschland, Österreich und der Schweiz als offizielles Einbett-Bild mit Link zum Livevideo', en: 'Webcams in Germany, Austria and Switzerland as official embed image with a link to the live video' },
    homepage: 'https://www.skylinewebcams.com/de/webcam/deutschland.html', docsUrl: 'https://www.skylinewebcams.com/de/support/faq.html',
    termsUrl: 'https://www.skylinewebcams.com/de/terms-of-use.html', license: SKYLINE_LICENSE, attribution: 'SkylineWebcams', access: 'free',
    intervalSec: 120, minIntervalSec: 60,
    accessNote: {
      de: 'Eingebettet wird das offizielle Bild (alle 2 Minuten neu); das Livevideo mit Ton gibt es nur auf skylinewebcams.com (Link je Kamera). Kameras „Aus dem Web“ zeigt GOTHAM über den Original-YouTube-Strom.',
      en: 'The official image (renewed every 2 minutes) is embedded; the live video with sound is only on skylinewebcams.com (link per camera). For "From the web" cameras GOTHAM shows the original YouTube stream.',
    },
    async test() {
      const c = baseCameras().find((x) => x.sourceId === SKYLINE_SOURCE && x.embed === 'image' && x.url);
      if (!c?.url) return { ok: false, message: tr('Keine Kamera in der Liste', 'No camera in the list') };
      const { data } = await fetchSource(SKYLINE_SOURCE, {
        url: c.url, expect: 'bytes', cacheTtlSec: 0, staleIfError: false,
        validate: (b: Uint8Array) => { if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error('kein JPEG'); return b.length; },
      });
      const n = baseCameras().filter((x) => x.sourceId === SKYLINE_SOURCE && x.kind !== 'external').length;
      return { ok: true, count: n, message: tr(`${n} Kameras, Einbett-Bild empfangen (${data} Byte)`, `${n} cameras, embed image received (${data} bytes)`) };
    },
  },
  {
    id: 'hamburg-webcam', name: 'Hamburg Webcam (Nikolaifleet)', publisher: 'TRAVANTO Ferienwohnungen GmbH', category: 'webcam',
    purpose: { de: 'Kamerabild vom Nikolaifleet an der Holzbrücke in Hamburg', en: 'Camera image of the Nikolaifleet at Holzbrücke in Hamburg' },
    homepage: 'https://www.hamburg-webcam.com/', termsUrl: 'https://www.hamburg-webcam.com/hamburg-webcam-auf-der-eigenen-homepage.html',
    license: 'Einbindung privat und gewerblich erlaubt, nur mit Link auf hamburg-webcam.com', attribution: 'Hamburg Webcam – hamburg-webcam.com',
    access: 'free', intervalSec: 60, minIntervalSec: 10,
    accessNote: { de: 'Jedes Bild verlinkt auf hamburg-webcam.com (Bedingung des Betreibers).', en: 'Each image links to hamburg-webcam.com (condition of the operator).' },
    async test() {
      const { data } = await fetchSource('hamburg-webcam', {
        url: 'https://www.hamburg-webcam.com/webcam/images/image_1.jpg', expect: 'bytes', cacheTtlSec: 0, staleIfError: false,
        validate: (b: Uint8Array) => { if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error('kein JPEG'); return b.length; },
      });
      return { ok: true, count: 1, message: tr(`Bild empfangen (${data} Byte)`, `Image received (${data} bytes)`) };
    },
  },
  {
    id: 'mpifr-webcam', name: 'Webcam Radioteleskop Effelsberg', publisher: 'Max-Planck-Institut für Radioastronomie', category: 'webcam',
    purpose: { de: 'Kamerabild des 100-m-Radioteleskops Effelsberg, alle 10 Sekunden neu', en: 'Camera image of the 100 m Effelsberg radio telescope, renewed every 10 seconds' },
    homepage: 'https://www.mpifr-bonn.mpg.de/effelsberg/webcam', termsUrl: 'https://creativecommons.org/licenses/by-sa/4.0/deed.de',
    license: 'CC BY-SA 4.0', attribution: 'Quelle: Max-Planck-Institut für Radioastronomie, CC BY-SA 4.0', access: 'free', intervalSec: 60, minIntervalSec: 10,
    accessNote: { de: 'Bilder und Video der Webcam-Seite stehen laut MPIfR unter CC BY-SA 4.0; die Quelle steht als Link am Bild.', en: 'According to the MPIfR, images and video of the webcam page are licensed CC BY-SA 4.0; the source is linked at the image.' },
    async test() {
      const c = baseCameras().find((x) => x.sourceId === 'mpifr-webcam' && x.url);
      if (!c?.url) return { ok: false, message: tr('Keine Kamera in der Liste', 'No camera in the list') };
      const r = await fetchSource('mpifr-webcam', {
        url: c.url, expect: 'bytes', cacheTtlSec: 0, staleIfError: false,
        validate: (b: Uint8Array) => { if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error('kein JPEG'); return b.length; },
      });
      const name = Object.keys(r.headers).find((k) => k.toLowerCase() === 'last-modified');
      return { ok: true, count: 1, message: tr(`Bild empfangen (${r.data} Byte), Stand ${name ? r.headers[name] : 'unbekannt'}`, `Image received (${r.data} bytes), as of ${name ? r.headers[name] : 'unknown'}`) };
    },
  },
  {
    id: 'livespotting', name: 'livespotting Live-Webcams', publisher: 'livespotting', category: 'webcam',
    purpose: { de: 'Livevideo deutscher livespotting-Kameras (Küste, Inseln, Städte, Häfen) bis 4K', en: 'Live video from German livespotting cameras (coast, islands, cities, ports) up to 4K' },
    homepage: 'https://livespotting.tv/deutschland', termsUrl: 'https://livespotting.com/de/agb',
    license: PERMIT_LICENSE, attribution: 'Livestream: livespotting', access: 'free', intervalSec: 3600, minIntervalSec: 60,
    accessNote: {
      de: 'Erlaubnis des Anbieters an den Nutzer (privates, nicht-kommerzielles Projekt, 19.12.2026). Abgespielt wird der öffentlich ausgelieferte Strom, den auch der livespotting-Player lädt; keine Anmeldung, kein Token.',
      en: 'Permission of the provider to the user (private, non-commercial project, 19 Dec 2026). Plays the publicly delivered stream that the livespotting player also loads; no login, no token.',
    },
    async test() {
      const cams = baseCameras().filter((x) => x.sourceId === 'livespotting' && x.url);
      if (!cams[0]?.url) return { ok: false, message: tr('Keine Kamera in der Liste', 'No camera in the list') };
      await fetchSource('livespotting', {
        url: cams[0].url, expect: 'text', cacheTtlSec: 0, staleIfError: false,
        validate: (b: string) => { if (!String(b).trimStart().startsWith('#EXTM3U')) throw new Error('keine HLS-Wiedergabeliste'); return true; },
      });
      return { ok: true, count: cams.length, message: tr(`${cams.length} Kameras, Strom erreichbar`, `${cams.length} cameras, stream reachable`) };
    },
  },
  {
    id: 'ipcamlive', name: 'IPCamLive', publisher: 'IPCamLive', category: 'webcam',
    purpose: { de: 'Livevideo von Kameras, deren Besitzer IPCamLive nutzen, im offiziellen Player', en: 'Live video from cameras whose owners use IPCamLive, in the official player' },
    homepage: 'https://www.ipcamlive.com/', termsUrl: 'https://www.ipcamlive.com/terms',
    license: PERMIT_LICENSE, attribution: 'IPCamLive', access: 'free', intervalSec: 3600, minIntervalSec: 60,
    accessNote: {
      de: 'Erlaubnis des Anbieters an den Nutzer (privates, nicht-kommerzielles Projekt, 19.12.2026). Eingebunden wird der offizielle Player; Kameras, deren Besitzer das Einbetten nicht gebucht oder untersagt hat, sind nicht aufgenommen.',
      en: 'Permission of the provider to the user (private, non-commercial project, 19 Dec 2026). The official player is embedded; cameras whose owners have not booked or have forbidden embedding are not included.',
    },
    async test() {
      const cams = baseCameras().filter((x) => x.sourceId === 'ipcamlive' && x.url);
      if (!cams[0]?.url) return { ok: false, message: tr('Keine Kamera in der Liste', 'No camera in the list') };
      const { data } = await fetchSource('ipcamlive', {
        url: cams[0].url, expect: 'text', cacheTtlSec: 0, staleIfError: false,
        validate: (b: string) => { if (!/var available\s*=\s*[01]\b/.test(String(b))) throw new Error('kein IPCamLive-Player'); return /var available\s*=\s*1\b/.test(String(b)); },
      });
      return { ok: true, count: cams.length, message: tr(`${cams.length} Kameras, Player erreichbar${data ? '' : ', Kamera derzeit nicht verfügbar'}`, `${cams.length} cameras, player reachable${data ? '' : ', camera currently unavailable'}`) };
    },
  },
  {
    id: 'dwd-webcams', name: 'DWD-Webcams', publisher: 'Deutscher Wetterdienst', category: 'webcam',
    purpose: { de: 'Webcams an neun DWD-Standorten (u. a. Hamburg, Warnemünde, Offenbach), Standbild 1920 px alle 10 Minuten', en: 'Webcams at nine DWD sites (incl. Hamburg, Warnemünde, Offenbach), 1920 px still every 10 minutes' },
    homepage: 'https://opendata.dwd.de/weather/webcam/', termsUrl: 'https://www.dwd.de/DE/service/rechtliche_hinweise/rechtliche_hinweise_node.html',
    license: 'CC BY 4.0', attribution: 'Quelle: Deutscher Wetterdienst, CC BY 4.0', access: 'free', intervalSec: 600, minIntervalSec: 120,
    accessNote: { de: 'Offene Daten des DWD; jedes Bild trägt die Quellenangabe.', en: 'Open data of the DWD; every image carries the attribution.' },
    async test() {
      const cams = baseCameras().filter((x) => x.sourceId === 'dwd-webcams' && x.url);
      if (!cams[0]?.url) return { ok: false, message: tr('Keine Kamera in der Liste', 'No camera in the list') };
      const r = await fetchSource('dwd-webcams', {
        url: cams[0].url, expect: 'bytes', cacheTtlSec: 0, staleIfError: false,
        validate: (b: Uint8Array) => { if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error('kein JPEG'); return b.length; },
      });
      const name = Object.keys(r.headers).find((k) => k.toLowerCase() === 'last-modified');
      return { ok: true, count: cams.length, message: tr(`${cams.length} Kameras, Bild empfangen, Stand ${name ? r.headers[name] : 'unbekannt'}`, `${cams.length} cameras, image received, as of ${name ? r.headers[name] : 'unknown'}`) };
    },
  },
  {
    id: 'blickfix', name: 'BlickFix Live-Webcams', publisher: 'KS-Medien GmbH (BlickFix)', category: 'webcam',
    purpose: { de: 'Livevideo in Full HD und Wetterbilder alle 10 Minuten aus dem Berchtesgadener Land, Chiemgau und Tölzer Land im offiziellen Player', en: 'Full HD live video and weather images every 10 minutes from the Berchtesgaden, Chiemgau and Bad Tölz regions in the official player' },
    homepage: 'https://www.blickfix.eu/live-streams/', termsUrl: 'https://www.blickfix.eu/impressum/',
    license: 'Offizieller Einbettungscode für fremde Websites; keine offene Lizenz', attribution: 'Webcam: BlickFix', access: 'free', intervalSec: 3600, minIntervalSec: 60,
    accessNote: {
      de: 'BlickFix bietet auf jeder Kameraseite einen Einbettungscode für fremde Websites an; GOTHAM zeigt genau diesen Player. Geprüft wird nur die Player-Seite, nicht der Strom.',
      en: 'BlickFix offers an embed code for third-party websites on every camera page; GOTHAM shows exactly this player. Only the player page is checked, not the stream.',
    },
    async test() {
      const cams = baseCameras().filter((x) => x.sourceId === 'blickfix' && x.embed === 'iframe' && x.url);
      if (!cams[0]?.url) return { ok: false, message: tr('Keine Kamera in der Liste', 'No camera in the list') };
      await fetchSource('blickfix', {
        url: cams[0].url, expect: 'text', cacheTtlSec: 0, staleIfError: false,
        validate: (b: string) => { if (!/<video[\s>]/i.test(String(b))) throw new Error('kein Videoplayer auf der Seite'); return true; },
      });
      return { ok: true, count: cams.length, message: tr(`${cams.length} Kameras, Player erreichbar`, `${cams.length} cameras, player reachable`) };
    },
  },
  {
    id: 'digitraffic-cams', name: 'Digitraffic Straßenkameras', publisher: 'Fintraffic', category: 'webcam',
    purpose: { de: 'Standbilder finnischer Straßenkameras', en: 'Still images from Finnish road cameras' },
    homepage: 'https://www.digitraffic.fi/', docsUrl: 'https://www.digitraffic.fi/en/road-traffic/', license: 'CC BY 4.0',
    attribution: 'Quelle: Fintraffic / digitraffic.fi, CC BY 4.0', access: 'free', intervalSec: 600, minIntervalSec: 60,
    test: async () => counted((await digitrafficCameras()).length),
  },
  {
    id: 'tfl-jamcams', name: 'TfL JamCams', publisher: 'Transport for London', category: 'webcam',
    purpose: { de: 'Standbilder und kurze Mitschnitte Londoner Verkehrskameras', en: 'Still images and short clips from London traffic cameras' },
    homepage: 'https://tfl.gov.uk/', docsUrl: 'https://api.tfl.gov.uk/',
    license: 'TfL Open Data', attribution: 'Powered by TfL Open Data', access: 'free', intervalSec: 600, minIntervalSec: 60, timeoutMs: 30_000,
    test: async () => counted((await tflCameras()).length),
  },
  {
    id: 'caltrans-cctv', name: 'Caltrans CCTV', publisher: 'California Department of Transportation', category: 'webcam',
    purpose: { de: 'Standbilder und Livevideo kalifornischer Verkehrskameras, alle zwölf Bezirke', en: 'Still images and live video from Californian traffic cameras, all twelve districts' },
    homepage: 'https://cwwp2.dot.ca.gov/vm/streamlist.htm', docsUrl: 'https://cwwp2.dot.ca.gov/documentation/cctv/cctv.htm',
    license: 'Öffentliche Daten ohne ausdrückliche offene Lizenz', attribution: `Caltrans. ${CALTRANS_LICENSE}`,
    access: 'free', intervalSec: 3600, minIntervalSec: 300, timeoutMs: 30_000,
    test: providerTest('caltrans-cctv'),
  },
  {
    id: 'windy', name: 'Windy Webcams', publisher: 'Windyty SE', category: 'webcam',
    purpose: { de: 'Weltweite Webcams im Kartenausschnitt und die beliebtesten Kameras in Deutschland', en: 'Worldwide webcams in the map view and the most popular cameras in Germany' },
    homepage: 'https://www.windy.com/webcams', docsUrl: 'https://api.windy.com/webcams/docs', termsUrl: 'https://api.windy.com/webcams/terms',
    license: 'Windy Webcams API Terms; keine Objekterkennung', attribution: WINDY_COURTESY, access: 'key', secrets: ['windy'],
    accessNote: {
      de: 'Kostenlosen Schlüssel auf api.windy.com anlegen und hier eintragen. Freier Tarif: Bildadressen gelten 10 Minuten, höchstens 1.000 Kameras je Abfrage (Versatz), 300 Abrufe je Minute laut Antwort.',
      en: 'Create a free key at api.windy.com and enter it here. Free tier: image addresses valid for 10 minutes, at most 1,000 cameras per query (offset), 300 requests per minute per response headers.',
    },
    intervalSec: 480, minIntervalSec: 60,
    test: async () => counted((await windyCameras([8, 52, 12, 55])).length),
  },
  {
    id: 'webcam-links', name: 'Kameraverweise (nur extern)', publisher: 'Betreiber laut Kamera', category: 'webcam',
    purpose: { de: 'Verweise auf Kameras, deren Bild nur auf der Seite des Betreibers erscheint', en: "Links to cameras whose image is shown only on the operator's site" },
    homepage: 'https://www.luebeck-tourismus.de/service/webcam-und-wetter', license: 'Keine Einbettung; nur Verweis', attribution: 'Betreiber laut Kamera',
    access: 'free', intervalSec: 0,
    accessNote: { de: 'Die App ruft hier nichts ab; ein Klick öffnet die Seite des Betreibers.', en: "The app fetches nothing here; a click opens the operator's page." },
    test: async () => {
      const n = baseCameras().filter((c) => c.sourceId === LINK_SOURCE).length;
      return { ok: n > 0, count: n, message: tr(`${n} Verweise, kein Abruf nötig`, `${n} links, no request needed`) };
    },
  },
  unavailable(
    { id: 'panomax', name: 'PANOMAX', publisher: 'Panomax GmbH', homepage: 'https://www.panomax.com/', license: 'Keine offene Lizenz' },
    { de: 'Keine offenen Nutzungsbedingungen für die Schnittstelle gefunden.', en: 'No open terms for the interface found.' },
  ),
  unavailable(
    { id: 'autobahn-webcams', name: 'Autobahn-Webcams', publisher: 'Autobahn GmbH des Bundes', homepage: 'https://verkehr.autobahn.de/', license: 'Nicht zutreffend' },
    { de: 'Die Schnittstelle lieferte am 17. und 19.12.2026 für alle geprüften Autobahnen leere Listen.', en: 'On 17 and 19 Dec 2026 the interface returned empty lists for all motorways tested.' },
  ),
];
export default defs;
