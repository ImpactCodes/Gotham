/**
 * Offizielle Kameralisten mit offener oder ausdrücklicher Freigabe (Paket CAM2). Große Listen lädt der Katalog nur, wenn der
 * Kartenausschnitt ihre Abdeckung berührt; kleine (`eager`) auch für das Kamerapanel ohne Kartenausschnitt. Der Kern speichert
 * jede Antwort (`cacheTtlSec`), der Katalog hält die gelesene Liste `ttlMs` lang im Speicher.
 */
import { fetchSource } from '@/core/source';
import type { BBox } from '@/core/types';
import {
  parseA22, parseCaltrans, parseCalgary, parseCita, parseDgt, parseDriveBc, parseFotoWebcam, parseIdot, parseSct, parseToronto, parseUsgs,
  parseVegagerdin, parseVegvesen, parseWsdot,
} from './open-parsers';
import type { Camera } from './types';

export type OpenGroup =
  | 'fotowebcam' | 'norway' | 'iceland' | 'luxembourg' | 'catalonia' | 'spain' | 'a22' | 'bc' | 'calgary' | 'toronto' | 'california'
  | 'washington' | 'illinois' | 'usgs';

export interface OpenProvider {
  group: OpenGroup;
  sourceId: string;
  /** Abdeckung [W, S, E, N]; der Katalog lädt die Liste, sobald der Ausschnitt sie berührt */
  bbox: BBox;
  /** klein genug, um ohne Kartenausschnitt geladen zu werden (Kamerapanel, Kamerawand) */
  eager?: boolean;
  /** so lange gilt die gelesene Liste im Speicher als aktuell */
  ttlMs: number;
  load: (signal?: AbortSignal) => Promise<Camera[]>;
}

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Ein Abruf, dessen Antwort der Parser prüft und umwandelt. `stale` zeigt sich über den Fehlerzustand der Quelle. */
async function list(sourceId: string, url: string, expect: 'json' | 'xml', ttlSec: number, parse: (b: any, at: number) => Camera[], signal?: AbortSignal, timeoutMs?: number) {
  const r = await fetchSource(sourceId, { url, expect, cacheTtlSec: ttlSec, signal, timeoutMs, validate: (b, m) => parse(b, m.fetchedAt) });
  return r.data;
}

/** Caltrans veröffentlicht je Bezirk eine Liste. Fallen einzelne Bezirke aus, gelten die übrigen; fallen alle aus, der erste Fehler. */
async function caltrans(signal?: AbortSignal): Promise<Camera[]> {
  const districts = Array.from({ length: 12 }, (_, i) => i + 1);
  const results = await Promise.allSettled(districts.map((d) => fetchSource('caltrans-cctv', {
    url: `https://cwwp2.dot.ca.gov/data/d${d}/cctv/cctvStatusD${String(d).padStart(2, '0')}.json`, expect: 'json', cacheTtlSec: HOUR / 1000,
    signal, timeoutMs: 30_000, validate: (b, m) => parseCaltrans(b, m.fetchedAt),
  })));
  const ok = results.flatMap((r) => (r.status === 'fulfilled' ? r.value.data : []));
  if (!ok.length) {
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  }
  return ok;
}

const IDOT = 'https://services2.arcgis.com/aIrBD8yn1TDTEXoz/arcgis/rest/services/TrafficCamerasTM_Public/FeatureServer/0/query';
const IDOT_PAGE = 1000;
/** Der Dienst liefert höchstens 1.000 Einträge je Abruf (`exceededTransferLimit`); höchstens acht Seiten */
async function idot(signal?: AbortSignal): Promise<Camera[]> {
  const out: Camera[] = [];
  for (let page = 0; page < 8; page++) {
    const r = await fetchSource('idot-cams', {
      url: `${IDOT}?where=1%3D1&outFields=OBJECTID,ImgPath,CameraLocation,CameraDirection,SnapShot,AgeInMinutes&outSR=4326&f=json&resultOffset=${page * IDOT_PAGE}&resultRecordCount=${IDOT_PAGE}`,
      expect: 'json', cacheTtlSec: 600, signal, validate: (b, m) => ({ cams: parseIdot(b, m.fetchedAt), more: b?.exceededTransferLimit === true }),
    });
    out.push(...r.data.cams);
    if (!r.data.more) break;
  }
  return out;
}

export const OPEN_PROVIDERS: readonly OpenProvider[] = [
  {
    group: 'fotowebcam', sourceId: 'foto-webcam', bbox: [-180, -90, 180, 90], eager: true, ttlMs: 10 * MIN,
    load: (signal) => list('foto-webcam', 'https://www.foto-webcam.eu/webcam/include/metadata.php', 'json', 600, parseFotoWebcam, signal),
  },
  {
    group: 'norway', sourceId: 'vegvesen-cams', bbox: [4, 57.5, 31.5, 71.5], ttlMs: 6 * HOUR,
    load: (signal) => list('vegvesen-cams', 'https://ogckart-sn1.atlas.vegvesen.no/ows?service=WFS&version=2.0.0&request=GetFeature&typeNames=datex_3_1:CctvSimple_v2&outputFormat=application/json', 'json', 6 * 3600, parseVegvesen, signal, 60_000),
  },
  {
    group: 'iceland', sourceId: 'vegagerdin-cams', bbox: [-25, 63, -13, 67], eager: true, ttlMs: 6 * HOUR,
    load: (signal) => list('vegagerdin-cams', 'https://gagnaveita.vegagerdin.is/api/vefmyndavelar2014_1', 'json', 6 * 3600, parseVegagerdin, signal),
  },
  {
    group: 'luxembourg', sourceId: 'cita-cams', bbox: [5.7, 49.4, 6.6, 50.2], eager: true, ttlMs: 24 * HOUR,
    load: (signal) => list('cita-cams', 'https://www.cita.lu/kml/cameras.kml', 'xml', 24 * 3600, parseCita, signal),
  },
  {
    group: 'catalonia', sourceId: 'sct-cams', bbox: [0.1, 40.5, 3.4, 42.9], eager: true, ttlMs: 24 * HOUR,
    load: (signal) => list('sct-cams', 'https://www.gencat.cat/transit/opendata/cameres.xml', 'xml', 24 * 3600, parseSct, signal),
  },
  {
    group: 'spain', sourceId: 'dgt-cams', bbox: [-18.5, 27.5, 4.5, 44], ttlMs: 24 * HOUR,
    load: (signal) => list('dgt-cams', 'https://nap.dgt.es/datex2/v3/dgt/DevicePublication/camaras_datex2_v37.xml', 'xml', 24 * 3600, parseDgt, signal, 60_000),
  },
  {
    group: 'a22', sourceId: 'a22-cams', bbox: [10.9, 45.3, 11.6, 47.1], eager: true, ttlMs: 24 * HOUR,
    load: (signal) => list('a22-cams', 'https://tourism.api.opendatahub.com/v1/WebcamInfo?source=a22&pagesize=100', 'json', 24 * 3600, parseA22, signal),
  },
  {
    group: 'bc', sourceId: 'drivebc-cams', bbox: [-139.1, 48.2, -114, 60], ttlMs: 10 * MIN,
    load: (signal) => list('drivebc-cams', 'https://www.drivebc.ca/api/webcams/', 'json', 600, parseDriveBc, signal),
  },
  {
    group: 'calgary', sourceId: 'calgary-cams', bbox: [-114.4, 50.8, -113.8, 51.3], eager: true, ttlMs: 24 * HOUR,
    load: (signal) => list('calgary-cams', 'https://data.calgary.ca/resource/k7p9-kppz.json?$limit=1000', 'json', 24 * 3600, parseCalgary, signal),
  },
  {
    group: 'toronto', sourceId: 'toronto-cams', bbox: [-79.7, 43.55, -79.1, 43.9], eager: true, ttlMs: 24 * HOUR,
    load: (signal) => list('toronto-cams', 'https://ckan0.cf.opendata.inter.prod-toronto.ca/datastore/dump/824d2986-2fe0-4513-bdfb-e37e2499e7a9?format=json', 'json', 24 * 3600, parseToronto, signal),
  },
  { group: 'california', sourceId: 'caltrans-cctv', bbox: [-124.5, 32.5, -114, 42], ttlMs: HOUR, load: caltrans },
  {
    group: 'washington', sourceId: 'wsdot-cams', bbox: [-124.9, 45.5, -116.9, 49.1], ttlMs: HOUR,
    load: (signal) => list('wsdot-cams', 'https://data.wsdot.wa.gov/mobile/Cameras.json', 'json', 3600, parseWsdot, signal),
  },
  { group: 'illinois', sourceId: 'idot-cams', bbox: [-91.6, 36.9, -87, 42.6], ttlMs: 10 * MIN, load: idot },
  {
    group: 'usgs', sourceId: 'usgs-hivis', bbox: [-180, 17, -64, 72], ttlMs: 15 * MIN,
    load: (signal) => list('usgs-hivis', 'https://api.waterdata.usgs.gov/nims/v0/cameras', 'json', 900, parseUsgs, signal),
  },
];

export const OPEN_GROUPS = OPEN_PROVIDERS.map((p) => p.group);
export const providerOf = (group: string): OpenProvider | undefined => OPEN_PROVIDERS.find((p) => p.group === group);

/** Berühren sich zwei Ausschnitte? Über die Datumsgrenze hinweg als zwei Hälften. */
export function intersects([aw, as, ae, an]: BBox, [bw, bs, be, bn]: BBox): boolean {
  if (as > bn || an < bs) return false;
  const spans = (w: number, e: number): [number, number][] => (e >= w ? [[w, e]] : [[w, 180], [-180, e]]);
  return spans(aw, ae).some(([x1, x2]) => spans(bw, be).some(([y1, y2]) => x1 <= y2 && y1 <= x2));
}
