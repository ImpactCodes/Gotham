/**
 * Live-Schiffe vor Deutschland ohne AIS-Schlüssel: die Karte von VesselFinder in einem eigenen App-Fenster ohne App-Rechte
 * (Befehl `open_web_window` der Hülle, `src-tauri/src/web.rs`). Die App liest, speichert und verarbeitet nichts daraus.
 *
 * Adressformat, am 18.12.2026 geprüft (Abrufe über den Kern, Probe `docs/research/samples/vesselfinder_aismap_kiel.html`):
 * - Die Hauptseite `https://www.vesselfinder.com/?lat=…&lon=…&zoom=…` liest **keine** Kartenposition aus der Adresse. Der Server
 *   liefert dieselbe Seite (`_lsreq_=0`, `GMCB.emp2: false`); das Kartenskript nimmt den Ausschnitt aus `localStorage`
 *   (`vesselfinder-mapPosition`), aus Serverwerten oder `port_lat/port_lon`, sonst 30° N, 0° O, Zoom 3.
 * - Die Kartenseite der offiziellen Einbettung öffnet an der Stelle: `https://www.vesselfinder.com/aismap?zoom=…&lat=…&lon=…&…`
 *   (der Server setzt `mo={zoom, latitude, longitude, …}`, die Karte füllt das Fenster). Die Parameter sind genau die, die das
 *   dokumentierte Skript `aismap.js` aus den dokumentierten Variablen schreibt, in seiner Reihenfolge und mit seinen
 *   Standardwerten. Ohne `ra` (Adresse der einbettenden Seite) antwortet der Server mit HTTP 400; `ra` ist hier ehrlich die
 *   Adresse der App-Oberfläche (`http://tauri.localhost/`), wie sie das Skript in der früheren Einbettung gesendet hätte.
 *
 * Die Bedingungen der Einbettung (https://www.vesselfinder.com/embed) nennen „öffentlich zugängliche Websites“ und den
 * offiziellen Einbettungscode; das betrifft eine Desktop-App ebenso wie die frühere Einbettung (Entscheidung 4 des Nutzers).
 * Ohne diese Frage geht nur die Hauptseite (`VESSELFINDER_WINDOW.siteUrl`), dann aber ohne gewählten Ausschnitt.
 */
import { tr } from '@/core/i18n';
import { CoreError, IN_TAURI, rpc, shellCall } from '@/core/rpc';
import { useSources } from '@/core/source';
import { useMap } from '@/core/store';
import type { BBox, Bi } from '@/core/types';
import type { RpcError } from '@/core/contracts';
import { validImo } from './ais';
import { bboxCenter, embedRegionFor, isRegionId, regionById } from './coverage';
import type { EmbedTarget } from './embed';
import { embedRegionSetting } from './settings';
import type { EmbedRegion } from './types';

export const VESSELFINDER_WINDOW = {
  name: 'VesselFinder',
  host: 'www.vesselfinder.com',
  /** Kartenseite der offiziellen Einbettung; öffnet am übergebenen Ausschnitt */
  mapUrl: 'https://www.vesselfinder.com/aismap',
  /** Hauptseite: volle Website, aber ohne Ausschnitt aus der Adresse */
  siteUrl: 'https://www.vesselfinder.com/',
  docsUrl: 'https://www.vesselfinder.com/embed',
  /** `ra`: Adresse der Seite, von der aus die Karte geöffnet wird (Pflichtparameter des Anbieters) */
  referrer: 'http://tauri.localhost/',
  /** dokumentierter Bereich des Anfangszooms */
  minZoom: 3,
  maxZoom: 18,
  /** Quelle im Quellenmanager (`src/sources/maritime.source.ts`) */
  sourceId: 'vesselfinder-window',
  attribution: 'Schiffskarte: VesselFinder (eigenes Fenster)',
  action: { de: 'Live-Schiffe bei VesselFinder öffnen', en: 'Open live ships at VesselFinder' } satisfies Bi,
  terms: {
    de: 'Öffnet die Karte von VesselFinder in einem eigenen Fenster ohne Zugriff auf die App: eigene Cookies und eigener Speicher, Links in neuen Fenstern gehen in den Standardbrowser. VesselFinder erhält dabei IP-Adresse und Browserdaten und zeigt Werbung. Die App liest, speichert und verarbeitet keine Daten aus der Karte. Kostenloses Angebot des Anbieters; die Daten-API ist kostenpflichtig und nicht angebunden.',
    en: 'Opens the VesselFinder map in a separate window without access to the app: own cookies and storage, links opening new windows go to the default browser. VesselFinder receives IP address and browser data and shows ads. The app does not read, store or process any data from the map. Free offer of the provider; the data API is paid and not connected.',
  } satisfies Bi,
} as const;

export interface VesselFinderOptions {
  /** Schiffsnamen auf der Karte (Standard des Anbieters: aus) */
  names?: boolean;
  /** einem Schiff folgen; ungültige Kennungen werden verworfen. IMO hat beim Anbieter Vorrang vor MMSI. */
  mmsi?: string;
  imo?: string;
  /** Spur der letzten 24 Stunden (nur mit MMSI oder IMO) */
  showTrack?: boolean;
}

export interface VesselFinderLink {
  /** Adresse für `open_web_window` */
  url: string;
  title: Bi;
  /** Fenstertitel in der eingestellten Sprache */
  windowTitle: string;
  /** Region aus Anforderung 15, sonst null (freier Ausschnitt) */
  region: EmbedRegion | null;
  center: { lat: number; lon: number; zoom: number };
  /** Hauptseite des Anbieters (ohne Ausschnitt) */
  siteUrl: string;
  attribution: string;
  terms: Bi;
  /** false: Quelle im Quellenmanager abgeschaltet; `openVesselFinder` öffnet dann nichts */
  enabled: boolean;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const coord = (v: number, lim: number) => String(Math.round(clamp(v, -lim, lim) * 10_000) / 10_000);

function resolveTarget(target: EmbedTarget | null | undefined, bbox: BBox, zoom: number): { region: EmbedRegion | null; lat: number; lon: number; zoom: number } {
  if (typeof target === 'string') {
    const r = regionById(target);
    if (!r) throw new RangeError(`Unbekannte Region: ${target}`);
    return { region: r, lat: r.lat, lon: r.lon, zoom: r.zoom };
  }
  if (target && 'id' in target && isRegionId(target.id)) return { region: target, lat: target.lat, lon: target.lon, zoom: target.zoom };
  if (target) {
    if (![target.lat, target.lon, target.zoom].every(Number.isFinite)) throw new RangeError('Mittelpunkt und Zoom müssen Zahlen sein');
    return { region: null, lat: target.lat, lon: target.lon, zoom: target.zoom };
  }
  const chosen = embedRegionSetting() ?? embedRegionFor(bbox);
  if (chosen) return { region: chosen, lat: chosen.lat, lon: chosen.lon, zoom: chosen.zoom };
  const c = bboxCenter(bbox);
  return { region: null, lat: c.lat, lon: c.lon, zoom };
}

/** Kartenfläche des Fensters in Pixeln (Fenster 1.280 × 860, abzüglich Kopfzeile des Anbieters) */
const VIEW_PX = { width: 1280, height: 800 };

/** Kartenausschnitt (Rechteck) als Ziel: Mittelpunkt und der größte Zoom, bei dem das Rechteck ganz in die Kartenfläche passt */
export function bboxTarget(bbox: BBox): { lat: number; lon: number; zoom: number } {
  const [w, s, e, n] = bbox;
  const c = bboxCenter(bbox);
  const lonSpan = Math.max(1e-6, e >= w ? e - w : e - w + 360);
  // Breitengrade in Web-Mercator näherungsweise um 1/cos(Breite) gestreckt
  const latSpan = Math.max(1e-6, (n - s) / Math.max(0.2, Math.cos((c.lat * Math.PI) / 180)));
  const fit = (px: number, span: number) => Math.log2((360 * px) / 256 / span);
  return { lat: c.lat, lon: c.lon, zoom: Math.floor(Math.min(fit(VIEW_PX.width, lonSpan), fit(VIEW_PX.height, latSpan))) };
}

/**
 * Adresse der VesselFinder-Karte mit Mittelpunkt und Zoom. Ziel: Regions-ID, Region, `{ lat, lon, zoom }` oder leer
 * (eingestellte Region, sonst die Region zum Kartenausschnitt, sonst die Kartenmitte). Für ein Rechteck `bboxTarget(bbox)`.
 */
export function vesselFinderUrl(target?: EmbedTarget | null, opts: VesselFinderOptions = {}): string {
  return vesselFinderLink(target, opts).url;
}

export function vesselFinderLink(target?: EmbedTarget | null, opts: VesselFinderOptions = {}): VesselFinderLink {
  const map = useMap.getState();
  const t = resolveTarget(target, map.bbox, Math.round(map.zoom));
  const zoom = Math.round(clamp(t.zoom, VESSELFINDER_WINDOW.minZoom, VESSELFINDER_WINDOW.maxZoom));
  const lat = coord(t.lat, 85), lon = coord(t.lon, 180);
  const mmsi = opts.mmsi?.trim();
  const imo = opts.imo?.trim();
  const ship = { mmsi: mmsi && /^\d{9}$/.test(mmsi) ? mmsi : null, imo: imo && validImo(imo) ? imo : null };
  // Reihenfolge und Standardwerte wie in aismap.js für die dokumentierten Variablen
  const params: [string, string][] = [
    ['zoom', String(zoom)], ['lat', lat], ['lon', lon], ['width', '100%'], ['height', '600'], ['names', String(opts.names ?? false)],
    ...(ship.mmsi ? [['mmsi', ship.mmsi] as [string, string]] : []),
    ...(ship.imo ? [['imo', ship.imo] as [string, string]] : []),
    ['track', String(!!(opts.showTrack && (ship.mmsi || ship.imo)))],
    ['fleet', 'false'], ['fleet_name', 'false'], ['fleet_hide_old_positions', 'false'], ['clicktoact', 'false'], ['store_pos', 'true'],
    ['ra', VESSELFINDER_WINDOW.referrer],
  ];
  const url = `${VESSELFINDER_WINDOW.mapUrl}?${params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
  const place: Bi = t.region
    ? { de: t.region.de, en: t.region.en }
    : { de: `${lat.replace('.', ',')}° N, ${lon.replace('.', ',')}° O`, en: `${lat}° N, ${lon}° E` };
  const title: Bi = { de: `VesselFinder – ${place.de}`, en: `VesselFinder – ${place.en}` };
  return {
    url, title, windowTitle: tr(title.de, title.en), region: t.region, center: { lat: Number(lat), lon: Number(lon), zoom },
    siteUrl: VESSELFINDER_WINDOW.siteUrl, attribution: VESSELFINDER_WINDOW.attribution, terms: VESSELFINDER_WINDOW.terms,
    enabled: vesselFinderEnabled(),
  };
}

/**
 * Ausschnitt, den die Kartenseite laut Server zeigt (`var mo={zoom:11,latitude:54.41,longitude:10.2,…}`). Wirft, wenn die
 * Seite keine Kartenseite ist (Fehlerseite, Startseite, geänderter Aufbau).
 */
export function readMapPage(html: unknown): { zoom: number; lat: number; lon: number } {
  const text = typeof html === 'string' ? html : '';
  const mo = /var\s+mo\s*=\s*\{([^}]*)\}/.exec(text)?.[1];
  if (!mo) throw new Error('Kartenseite von VesselFinder nicht erkannt');
  const num = (k: string) => {
    const m = new RegExp(`(?:^|[,{\\s])${k}\\s*:\\s*"?(-?\\d+(?:\\.\\d+)?)"?`).exec(mo);
    return m ? Number(m[1]) : NaN;
  };
  const out = { zoom: num('zoom'), lat: num('latitude'), lon: num('longitude') };
  if (![out.zoom, out.lat, out.lon].every(Number.isFinite)) throw new Error('Kartenseite ohne Mittelpunkt oder Zoom');
  return out;
}

/** false: Quelle „VesselFinder (eigenes Fenster)“ im Quellenmanager abgeschaltet; dann nichts öffnen */
export function vesselFinderEnabled(): boolean {
  return useSources.getState().byId[VESSELFINDER_WINDOW.sourceId]?.enabled !== false;
}

const toCoreError = (e: unknown): unknown =>
  e && typeof e === 'object' && !(e instanceof Error) && 'code' in e ? new CoreError(e as RpcError) : e;

/**
 * Öffnet die Karte im eigenen Fenster der App (`'window'`). Außerhalb der Desktop-App (Vite im Browser) im Standardbrowser
 * (`'browser'`). Wirft `CoreError` (z. B. `forbidden_host`) oder `RangeError` (unbekannte Region), öffnet bei abgeschalteter
 * Quelle nichts (`'disabled'`).
 */
export async function openVesselFinder(target?: EmbedTarget | null, opts: VesselFinderOptions = {}): Promise<'window' | 'browser' | 'disabled'> {
  if (!vesselFinderEnabled()) return 'disabled';
  const link = vesselFinderLink(target, opts);
  try {
    if (IN_TAURI) {
      await shellCall('open_web_window', { url: link.url, title: link.windowTitle });
      return 'window';
    }
    await rpc('system.open_external', { url: link.url });
    return 'browser';
  } catch (e) {
    throw toCoreError(e);
  }
}
