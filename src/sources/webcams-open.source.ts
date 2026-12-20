/**
 * Offizielle Kameralisten mit offener Lizenz oder ausdrücklicher Freigabe (Paket CAM2) und geprüfte, aber nicht nutzbare
 * Kameraquellen mit Grund. Lizenzwortlaut, Abrufdatum und Proben: `docs/handover/CAM2.md`, `docs/research/samples/cam2_*`.
 */
import { tr } from '@/core/i18n';
import type { Bi, SourceDef } from '@/core/types';
import { OPEN_PROVIDERS, type OpenGroup } from '@/modules/webcams/logic/open-providers';
import {
  A22_LICENSE, CALGARY_LICENSE, CITA_LICENSE, DGT_LICENSE, DRIVEBC_ATTRIBUTION, IDOT_LICENSE, SCT_LICENSE, TORONTO_ATTRIBUTION,
  USGS_LICENSE, VEGAGERDIN_LICENSE, VEGVESEN_ATTRIBUTION, WSDOT_LICENSE,
} from '@/modules/webcams/logic/open-parsers';

/** Verbindungstest: lädt die ganze Liste des Anbieters (wie die Karte) und meldet die Zahl der Kameras */
const testOf = (group: OpenGroup) => async () => {
  const p = OPEN_PROVIDERS.find((x) => x.group === group)!;
  const cams = await p.load();
  return { ok: cams.length > 0, count: cams.length, message: tr(`${cams.length} Kameras empfangen`, `${cams.length} cameras received`) };
};

type Open = Omit<SourceDef, 'category' | 'access' | 'test' | 'purpose'> & { group: OpenGroup; purpose: Bi };
/**
 * Jede Liste wird ganz geladen und im Katalog gehalten (`ensureGroup`, Lebensdauer je Anbieter); die Ebene schneidet den Ausschnitt
 * nur lokal aus. Ein anderer Ausschnitt fragt also nichts neu ab und braucht keinen Abstand (`minViewportGapSec: 0`, FIX5).
 */
const open = (d: Open): SourceDef => {
  const { group, ...def } = d;
  return { minViewportGapSec: 0, ...def, category: 'webcam', access: 'free', test: testOf(group) };
};

const unavailable = (d: Pick<SourceDef, 'id' | 'name' | 'publisher' | 'homepage' | 'license'> & { termsUrl?: string }, note: Bi): SourceDef => ({
  ...d, attribution: d.publisher, purpose: { de: 'Webcams', en: 'Webcams' }, access: 'unavailable', accessNote: note,
  category: 'webcam', intervalSec: 0, test: async () => ({ ok: false, message: tr(note.de, note.en) }),
});

const defs: SourceDef[] = [
  open({
    group: 'norway', id: 'vegvesen-cams', name: 'Statens vegvesen Webkamera', publisher: 'Statens vegvesen (Norwegen)',
    purpose: { de: 'Standbilder norwegischer Straßenkameras (WFS CctvSimple_v2)', en: 'Still images of Norwegian road cameras (WFS CctvSimple_v2)' },
    homepage: 'https://www.vegvesen.no/trafikk/', docsUrl: 'https://dataut.vegvesen.no/dataset/9ac7a9d2-492c-427f-8936-5c3518ebd9dd', termsUrl: 'https://data.norge.no/nlod/en/2.0',
    license: 'NLOD 2.0', attribution: VEGVESEN_ATTRIBUTION, intervalSec: 6 * 3600, minIntervalSec: 600, timeoutMs: 60_000,
  }),
  open({
    group: 'iceland', id: 'vegagerdin-cams', name: 'Vegagerðin Vefmyndavélar', publisher: 'Icelandic Road and Coastal Administration (Vegagerðin)',
    purpose: { de: 'Standbilder isländischer Straßenkameras, je Station mehrere Blickrichtungen', en: 'Still images of Icelandic road cameras, several views per station' },
    homepage: 'https://umferdin.is/', docsUrl: 'https://www.vegagerdin.is/vegagerdin/gagnasafn/vefthjonustur/vefmyndavelar',
    termsUrl: 'https://www.vegagerdin.is/vegagerdin/gagnasafn/vefthjonustur/terms-and-conditions',
    license: 'CC BY 4.0', attribution: `${VEGAGERDIN_LICENSE}; Abrufzeit steht je Kamera`, intervalSec: 6 * 3600, minIntervalSec: 600,
  }),
  open({
    group: 'luxembourg', id: 'cita-cams', name: 'CITA Autobahnkameras', publisher: 'CITA – Administration des ponts et chaussées (Luxemburg)',
    purpose: { de: 'Standbilder der luxemburgischen Autobahnkameras', en: 'Still images of Luxembourg motorway cameras' },
    homepage: 'https://www.cita.lu/', docsUrl: 'https://data.public.lu/en/datasets/cita-cameras-autoroute/', termsUrl: 'https://www.cita.lu/en/faq.html',
    license: 'Liste CC0; Bilder laut CITA frei einbindbar', attribution: CITA_LICENSE, intervalSec: 24 * 3600, minIntervalSec: 600,
  }),
  open({
    group: 'catalonia', id: 'sct-cams', name: 'Servei Català de Trànsit, Kameras', publisher: 'Generalitat de Catalunya, Servei Català de Trànsit',
    purpose: { de: 'Standbilder der Verkehrskameras an katalanischen Straßen', en: 'Still images of traffic cameras on Catalan roads' },
    homepage: 'https://transit.gencat.cat/', docsUrl: 'https://analisi.transparenciacatalunya.cat/d/3tzz-6b9y',
    termsUrl: 'https://web.gencat.cat/ca/generalitat/dades-indicadors/dades-obertes/llicencies',
    license: "Llicència oberta d'ús d'informació – Catalunya", attribution: SCT_LICENSE, intervalSec: 24 * 3600, minIntervalSec: 600,
  }),
  open({
    group: 'spain', id: 'dgt-cams', name: 'DGT Kameras (DATEX II)', publisher: 'Dirección General de Tráfico (Spanien)',
    purpose: { de: 'Standbilder der Verkehrskameras im Straßennetz des Staates (ohne Katalonien und Baskenland)', en: 'Still images of traffic cameras on state roads (excluding Catalonia and the Basque Country)' },
    homepage: 'https://infocar.dgt.es/etraffic/', docsUrl: 'https://nap.dgt.es/dataset/camaras-dgt-datex2-v3-7', termsUrl: 'https://www.dgt.es/contenido/aviso-legal/',
    license: 'CC BY (Punto de Acceso Nacional)', attribution: DGT_LICENSE, intervalSec: 24 * 3600, minIntervalSec: 600, timeoutMs: 60_000,
  }),
  open({
    group: 'a22', id: 'a22-cams', name: 'Brennerautobahn A22 (Open Data Hub)', publisher: 'Autostrada del Brennero S.p.A. über NOI Techpark / Open Data Hub',
    purpose: { de: 'Standbilder der Kameras an der Brennerautobahn', en: 'Still images of the Brenner motorway cameras' },
    homepage: 'https://www.autobrennero.it/', docsUrl: 'https://tourism.api.opendatahub.com/', termsUrl: 'https://opendatahub.com/',
    license: 'Liste CC0 (Open Data Hub); Bilder © Autostrada del Brennero', attribution: A22_LICENSE, intervalSec: 24 * 3600, minIntervalSec: 600,
  }),
  open({
    group: 'bc', id: 'drivebc-cams', name: 'DriveBC Highway Cams', publisher: 'Province of British Columbia (DriveBC)',
    purpose: { de: 'Standbilder der Straßenkameras in British Columbia mit Aufnahmezeit', en: 'Still images of British Columbia highway cameras with capture time' },
    homepage: 'https://www.drivebc.ca/', docsUrl: 'https://www.drivebc.ca/api/webcams/', termsUrl: 'https://www2.gov.bc.ca/gov/content/data/policy-standards/data-policies/open-data/open-government-licence-bc',
    license: 'Open Government Licence – British Columbia', attribution: DRIVEBC_ATTRIBUTION, intervalSec: 600, minIntervalSec: 120,
  }),
  open({
    group: 'calgary', id: 'calgary-cams', name: 'City of Calgary Traffic Cameras', publisher: 'The City of Calgary',
    purpose: { de: 'Standbilder der Verkehrskameras in Calgary', en: 'Still images of Calgary traffic cameras' },
    homepage: 'https://www.calgary.ca/roads/traffic/cameras.html', docsUrl: 'https://data.calgary.ca/Transportation-Transit/Traffic-Cameras/k7p9-kppz',
    termsUrl: 'https://data.calgary.ca/stories/s/Open-Calgary-Terms-of-Use/u45n-7awa',
    license: 'Open Government Licence – City of Calgary', attribution: `${CALGARY_LICENSE}. Contains information licensed under the Open Government Licence – City of Calgary`,
    intervalSec: 24 * 3600, minIntervalSec: 600,
  }),
  open({
    group: 'toronto', id: 'toronto-cams', name: 'City of Toronto Traffic Cameras', publisher: 'City of Toronto',
    purpose: { de: 'Standbilder der Verkehrskameras in Toronto', en: 'Still images of Toronto traffic cameras' },
    homepage: 'https://www.toronto.ca/', docsUrl: 'https://open.toronto.ca/dataset/traffic-cameras/',
    termsUrl: 'https://www.toronto.ca/city-government/data-research-maps/open-data/open-data-licence/',
    license: 'Open Government Licence – Toronto', attribution: TORONTO_ATTRIBUTION, intervalSec: 24 * 3600, minIntervalSec: 600,
  }),
  open({
    group: 'washington', id: 'wsdot-cams', name: 'WSDOT Traffic Cameras', publisher: 'Washington State Department of Transportation',
    purpose: { de: 'Standbilder der Straßenkameras in Washington', en: 'Still images of Washington State highway cameras' },
    homepage: 'https://wsdot.com/travel/real-time/map/', docsUrl: 'https://data.wsdot.wa.gov/mobile/Cameras.json',
    termsUrl: 'https://wsdot.wa.gov/about/policies/travel-information-disclaimer', license: 'Keine offene Lizenz (öffentliche Verkehrsinformation)',
    attribution: WSDOT_LICENSE, intervalSec: 3600, minIntervalSec: 300,
  }),
  open({
    group: 'illinois', id: 'idot-cams', name: 'Illinois DOT Gateway Traffic Cameras', publisher: 'Illinois Department of Transportation',
    purpose: { de: 'Standbilder der Verkehrskameras in Illinois mit Bildalter', en: 'Still images of Illinois traffic cameras with image age' },
    homepage: 'https://travelmidwest.com/', docsUrl: 'https://www.arcgis.com/home/item.html?id=8a885da23dfb46caaa1827ad920fb5b1',
    termsUrl: 'https://creativecommons.org/licenses/by-sa/2.0/', license: 'CC BY-SA 2.0', attribution: IDOT_LICENSE, intervalSec: 600, minIntervalSec: 120,
  }),
  open({
    group: 'usgs', id: 'usgs-hivis', name: 'USGS HIVIS Pegelkameras', publisher: 'U.S. Geological Survey',
    purpose: { de: 'Standbilder der Kameras an Pegelmessstellen in den USA', en: 'Still images of cameras at US stream gauges' },
    homepage: 'https://apps.usgs.gov/hivis/', docsUrl: 'https://api.waterdata.usgs.gov/docs/nims/',
    termsUrl: 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits', license: 'U.S. Public Domain',
    attribution: `${USGS_LICENSE}. Credit: U.S. Geological Survey`, intervalSec: 900, minIntervalSec: 300,
  }),
  unavailable(
    { id: 'hamburg-verkehrskameras', name: 'Verkehrskameras Hamburg', publisher: 'Freie und Hansestadt Hamburg, Behörde für Verkehr und Mobilitätswende', homepage: 'https://api.hamburg.de/datasets/v1/verkehrskameras', license: 'Datenlizenz Deutschland Namensnennung 2.0 (nur Standorte)' },
    { de: 'Nur Standorte (18 Kameras, DL-DE/BY 2.0). Laut Geoportal Hamburg stehen die Kamerabilder „aufgrund von rechtlichen Vorgaben aktuell nicht zur Verfügung“ (19.12.2026).', en: 'Locations only (18 cameras, DL-DE/BY 2.0). According to Geoportal Hamburg the images are currently unavailable for legal reasons (19 Dec 2026).' },
  ),
  unavailable(
    { id: 'mobidata-bw-webcams', name: 'Webcam-Bilder Baden-Württemberg', publisher: 'Ministerium für Verkehr Baden-Württemberg (MobiData BW)', homepage: 'https://mobidata-bw.de/', license: 'Nur behördenintern' },
    { de: 'Laut MobiData BW werden die Webcam-Bilder „auf Grund der aktuellen sicherheitspolitischen Lage bis auf Weiteres nicht frei veröffentlicht“ (nur behördenintern, 19.12.2026).', en: 'According to MobiData BW the webcam images are not published for now due to the security situation (authorities only, 19 Dec 2026).' },
  ),
  unavailable(
    { id: 'bayerninfo-webcams', name: 'BayernInfo Verkehrskameras', publisher: 'Bayerisches Staatsministerium für Wohnen, Bau und Verkehr', homepage: 'https://www.bayerninfo.de/', license: 'Alle Rechte vorbehalten', termsUrl: 'https://www.bayerninfo.de/de/nutzungsbedingungen' },
    { de: 'Laut Nutzungsbedingungen ist die Verwendung in anderen elektronischen Publikationen nur mit Einwilligung erlaubt. Kameras öffnen sich auf bayerninfo.de.', en: 'The terms permit use in other electronic publications only with consent. Cameras open on bayerninfo.de.' },
  ),
  unavailable(
    { id: 'singapore-traffic-images', name: 'LTA Traffic Images (data.gov.sg)', publisher: 'Land Transport Authority Singapur', homepage: 'https://data.gov.sg/', license: 'Singapore Open Data Licence' },
    { de: 'Die Liste ist abrufbar (8 Kameras am 19.12.2026), der Bildserver images.data.gov.sg antwortet aber mit einer Cloudflare-Prüfseite (HTTP 403, cf-mitigated: challenge). Bilder lassen sich so nicht einbinden.', en: 'The list is available (8 cameras on 19 Dec 2026), but the image server answers with a Cloudflare challenge (HTTP 403). Images cannot be embedded.' },
  ),
  unavailable(
    { id: 'hk-td-cameras', name: 'Hong Kong Transport Department Traffic Snapshots', publisher: 'Transport Department Hong Kong / DATA.GOV.HK', homepage: 'https://data.gov.hk/', license: 'DATA.GOV.HK Terms of Use', termsUrl: 'https://data.gov.hk/en/terms-and-conditions' },
    { de: 'Die Standortliste ist abrufbar (1.016 Kameras), der Bildserver tdcctv.data.one.gov.hk lässt sich von hier aus nicht auflösen (DNS, 17. und 19.12.2026).', en: 'The location list is available (1,016 cameras), but the image server tdcctv.data.one.gov.hk does not resolve from here (DNS, 17 and 19 Dec 2026).' },
  ),
  unavailable(
    { id: 'ontario-511-cameras', name: 'Ontario 511 Cameras', publisher: 'Ontario Ministry of Transportation', homepage: 'https://511on.ca/', license: 'Open Government Licence – Ontario' },
    { de: 'Die Schnittstelle /api/v2/get/cameras antwortet ohne Schlüssel mit „Invalid Key“ (HTTP 400, 19.12.2026); ein Entwicklerschlüssel wäre beim Betreiber zu beantragen.', en: 'The interface answers "Invalid Key" without a key (HTTP 400, 19 Dec 2026); a developer key would have to be requested.' },
  ),
  unavailable(
    { id: 'nsw-livetraffic-cameras', name: 'Live Traffic NSW Cameras', publisher: 'Transport for NSW', homepage: 'https://www.livetraffic.com/', license: 'CC BY 4.0' },
    { de: 'Die Kameraschnittstelle des Open Data Hub von Transport for NSW braucht einen Schlüssel aus einem Nutzerkonto; die öffentliche Kameradatei antwortet mit HTTP 403.', en: 'The camera API of the Transport for NSW Open Data Hub needs a key from a user account; the public camera file answers HTTP 403.' },
  ),
  unavailable(
    { id: 'tarktee-cameras', name: 'Transpordiamet Tarktee Straßenkameras', publisher: 'Transpordiamet (Estland)', homepage: 'https://tarktee.transpordiamet.ee/', license: 'Nicht belegt' },
    { de: 'Die Kameradaten gibt es als DATEX II mit eigenem API-Schlüssel; eine offene Lizenz für die Bilder ist nicht belegt.', en: 'Camera data is offered as DATEX II with an API key; an open licence for the images is not documented.' },
  ),
];
export default defs;
