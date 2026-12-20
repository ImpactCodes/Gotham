import { registry } from '@/core/registry-store';
import { useSources } from '@/core/source';
import type { GeoItem, LayerContext, LayerDef } from '@/core/types';
import { ensureGroup, loadGroup, loadProvidersIn, useCatalog, visibleIn, type CatalogGroup } from '@/modules/webcams/logic/catalog';
import { OPEN_PROVIDERS } from '@/modules/webcams/logic/open-providers';
import { LISTED_AT, WINDY_COURTESY } from '@/modules/webcams/logic/providers';
import { imageTime, STATUS, statusOf } from '@/modules/webcams/logic/status';
import type { Camera, CameraCheck } from '@/modules/webcams/logic/types';
import { listFavorites } from '@/modules/webcams/logic/walls';

export function cameraItem(c: Camera, layerId: string, check?: CameraCheck, favorite = false): GeoItem {
  const status = statusOf(c, check);
  return {
    id: `webcam:${c.id}`, layerId, lat: c.lat, lon: c.lon, title: c.name,
    summary: [c.city, c.operator].filter(Boolean).join(' · '),
    status, category: c.kind, color: STATUS[status].color, country: c.country, region: c.city,
    eventTime: imageTime(c, check), fetchedAt: check?.at ?? c.fetchedAt ?? LISTED_AT, url: c.pageUrl || undefined,
    sourceId: c.sourceId, sourceName: registry.sources.get(c.sourceId)?.name ?? (c.operator || 'Eigene Kamera'),
    props: {
      cameraId: c.id, favorite, kind: c.kind, embed: c.embed, license: c.license, analysisAllowed: c.analysisAllowed,
      // weit herausgezoomt kleine Symbole, ab Zoom 8 volle Größe (overlays.ts, `far`)
      farScale: FAR_SCALE,
      ...(c.alternatives?.length ? { alternatives: c.alternatives.length } : {}),
    },
  };
}

const favoritesOrNone = () => listFavorites().catch((e) => { console.error('Kamerafavoriten nicht geladen', e); return new Set<string>(); });
function toItems(cameras: Camera[], layerId: string, favorites: Set<string>): GeoItem[] {
  const { checks } = useCatalog.getState();
  return visibleIn(cameras).map((c) => cameraItem(c, layerId, checks[c.id], favorites.has(c.id)));
}

/**
 * Lädt mehrere Gruppen für eine Ebene. Scheitert eine, zeigt die Ebene die übrigen (die Ablaufverfolgung der Laufzeit
 * vermerkt die Quelle als gescheitert); scheitern alle, gilt der erste Fehler.
 */
const loadGroups = (groups: CatalogGroup[], layerId: string) => async ({ signal }: LayerContext): Promise<GeoItem[]> => {
  const [results, favorites] = await Promise.all([
    Promise.allSettled(groups.map((g) => (g === 'base' ? loadGroup(g, { signal }) : ensureGroup(g)))),
    favoritesOrNone(),
  ]);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed.length === results.length) throw failed[0].reason;
  const { groups: all } = useCatalog.getState();
  return toItems(groups.flatMap((g) => all[g]), layerId, favorites);
};

/*
 * Keine eigene Obergrenze (FIX4): Die Ebene gibt alle Kameras im Ausschnitt weiter, damit Zähler und Liste stimmen. Begrenzt wird
 * nur beim Zeichnen, in der Karten-Engine (`performance.maxMarkers`, Standard 10.000 je Ebene): Kameras im Ausschnitt haben
 * Vorrang, und das Ebenenmenü kennzeichnet es („sichtbar/geladen+“, „N gezeichnet“). Vorher kürzte die Ebene still auf 8.000 in
 * Reihenfolge der Listen, auch Kameras mitten im Ausschnitt.
 */
const OPEN_ONLY = OPEN_PROVIDERS.filter((p) => p.group !== 'fotowebcam');

/**
 * Keine Gruppierung (Wunsch des Nutzers vom 19.12.2026, ersetzt „beim Herauszoomen gruppieren“ aus 08.2): Jede Kamera steht auch
 * weit herausgezoomt an ihrem Ort. Überlappung ist erlaubt (die Engine blendet bei `cluster: false` nichts durch Kollision aus),
 * Beschriftungen gibt es nicht, die Symbole sind weit draußen klein.
 */
const common = {
  category: 'infrastructure', render: 'point', icon: 'camera', color: '#40f58b', cluster: false, timeless: true, inspector: 'webcam',
} as const;
const FAR_SCALE = 0.45;

const layers: LayerDef[] = [
  {
    ...common, id: 'webcams', de: 'Webcams', en: 'Webcams', order: 80, sourceIds: ['youtube', 'foto-webcam', 'bretten-webcams', 'webcam-links'], refreshSec: 300, quality: 'community', defaultOn: true,
    coverage: { de: 'Ausgewählte Städte weltweit, Schwerpunkt Deutschland und Alpen', en: 'Selected cities worldwide, focus on Germany and the Alps' },
    description: {
      de: 'Geprüfte öffentliche Kameras (YouTube-Livestreams der Betreiber, foto-webcam.eu, Stadt Bretten) und eigene Kameras. Die Farbe zeigt den Status.',
      en: 'Verified public cameras (operators’ YouTube live streams, foto-webcam.eu, town of Bretten) and your own cameras. Colour shows the status.',
    },
    attribution: 'YouTube; Bilder: www.foto-webcam.eu; Stadt Bretten (CC BY 4.0)', load: loadGroups(['base', 'fotowebcam'], 'webcams'),
  },
  {
    ...common, id: 'webcams-finland', de: 'Straßenkameras Finnland', en: 'Road cameras Finland', order: 81, sourceIds: ['digitraffic-cams'], refreshSec: 600, quality: 'official',
    coverage: { de: 'Finnland', en: 'Finland' }, attribution: 'Fintraffic / digitraffic.fi, CC BY 4.0',
    description: { de: 'Standbilder der finnischen Straßenkameras, etwa alle zehn Minuten.', en: 'Still images from Finnish road cameras, about every ten minutes.' },
    load: async ({ signal }) => { const [, f] = await Promise.all([loadGroup('finland', { signal }), favoritesOrNone()]); return toItems(useCatalog.getState().groups.finland, 'webcams-finland', f); },
  },
  {
    ...common, id: 'webcams-london', de: 'Verkehrskameras London', en: 'Traffic cameras London', order: 82, sourceIds: ['tfl-jamcams'], refreshSec: 600, quality: 'official',
    coverage: { de: 'London', en: 'London' }, attribution: 'Powered by TfL Open Data',
    description: { de: 'Standbilder der Londoner Verkehrskameras. Das Bildalter wird beim Öffnen geprüft.', en: 'Still images from London traffic cameras. Image age is checked on opening.' },
    load: async ({ signal }) => { const [, f] = await Promise.all([loadGroup('london', { signal }), favoritesOrNone()]); return toItems(useCatalog.getState().groups.london, 'webcams-london', f); },
  },
  {
    ...common, id: 'webcams-open', de: 'Verkehrs- und Wetterkameras (offene Daten)', en: 'Traffic and weather cameras (open data)', order: 83,
    sourceIds: OPEN_ONLY.map((p) => p.sourceId), refreshSec: 600, bboxDependent: true, quality: 'official', defaultOn: true,
    coverage: {
      de: 'Norwegen, Island, Luxemburg, Spanien, Katalonien, Brennerautobahn, British Columbia, Calgary, Toronto, Kalifornien, Washington, Illinois, USGS-Pegelkameras',
      en: 'Norway, Iceland, Luxembourg, Spain, Catalonia, Brenner motorway, British Columbia, Calgary, Toronto, California, Washington, Illinois, USGS gauge cameras',
    },
    description: {
      de: 'Kameras der Straßen- und Gewässerbehörden mit offener Lizenz oder ausdrücklicher Freigabe. Große Listen lädt die App erst, wenn der Ausschnitt sie ab Zoom 4 berührt; danach bleiben sie auch weit herausgezoomt sichtbar.',
      en: 'Cameras of road and water authorities under an open licence or explicit permission. Large lists are loaded once the view touches them at zoom 4 or more; after that they stay visible when zoomed out.',
    },
    attribution: 'Statens vegvesen (NLOD); Vegagerðin (CC BY 4.0); CITA; Servei Català de Trànsit; DGT (CC BY); Autostrada del Brennero via Open Data Hub; DriveBC (OGL-BC); City of Calgary; City of Toronto (OGL-Toronto); Caltrans; WSDOT; Illinois DOT (CC BY-SA 2.0); U.S. Geological Survey',
    async load({ bbox, zoom, signal }) {
      const [cams, favorites] = await Promise.all([loadProvidersIn(bbox, { signal, groups: OPEN_ONLY.map((p) => p.group), loadLarge: zoom >= 4 }), favoritesOrNone()]);
      return toItems(cams, 'webcams-open', favorites);
    },
  },
  {
    ...common, id: 'webcams-windy', de: 'Windy Webcams', en: 'Windy webcams', order: 84, sourceIds: ['windy'], refreshSec: 480, bboxDependent: true, quality: 'community',
    coverage: {
      de: 'Alle Windy-Kameras in Deutschland und den Nachbarländern (Österreich, Schweiz, Niederlande, Belgien, Luxemburg, Frankreich, Dänemark, Polen, Tschechien) bei jedem Zoom, sobald der Ausschnitt das Land berührt, je Land einmal am Tag geladen; weltweit die 100 bis 200 beliebtesten im Ausschnitt',
      en: 'All Windy cameras in Germany and its neighbours (Austria, Switzerland, Netherlands, Belgium, Luxembourg, France, Denmark, Poland, Czechia) at every zoom once the view touches the country, loaded once a day per country; worldwide the 100 to 200 most popular in view',
    },
    attribution: WINDY_COURTESY,
    description: {
      de: 'Kameras aus dem Windy-Verzeichnis, jede mit Link zur Seite bei Windy. Benötigt einen eigenen Schlüssel. Positionen kommen aus dem Länderkatalog; Bild und Player holt die App erst beim Öffnen (gültig zehn Minuten).',
      en: 'Cameras from the Windy directory, each linked to its Windy page. Requires your own key. Positions come from the country catalogue; image and player are fetched only when opened (valid for ten minutes).',
    },
    blocked: () => {
      const s = useSources.getState().byId.windy;
      return !s || s.missingSecrets.length ? { de: 'Windy-Schlüssel fehlt (Einstellungen, Quellen).', en: 'Windy key missing (settings, sources).' }
        : s.enabled ? null : { de: 'Windy ist deaktiviert.', en: 'Windy is disabled.' };
    },
    async load({ bbox, zoom, signal }) {
      const [cams, favorites] = await Promise.all([loadGroup('windy', { bbox, zoom, signal }), favoritesOrNone()]);
      return toItems(cams, 'webcams-windy', favorites);
    },
  },
];
export default layers;
