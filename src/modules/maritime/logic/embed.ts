/**
 * Offiziell eingebettete Schiffskarte von VesselFinder (Betriebsart „embed", Anforderung 15).
 *
 * Dokumentiert ist das Einbettungsskript (Bericht A, https://www.vesselfinder.com/embed):
 *   <script>var width="100%";var height="400";var latitude="54.8";var longitude="9.4";var zoom="8";var names=false;</script>
 *   <script src="https://www.vesselfinder.com/aismap.js"></script>
 * Weitere Variablen: mmsi, imo, show_track, fleet. Das Skript schreibt einen iframe auf www.vesselfinder.com/aismap.
 * Mindestgröße 480 × 400 px. Die Einbettung ist kostenlos und werbefinanziert; die Daten-API ist kostenpflichtig und nicht angebunden.
 *
 * Diese Logik liefert nur Parameter. Die Oberfläche (U5) lädt die Karte isoliert: eigene Seite `public/embed/vesselfinder.html`
 * in einem Sandbox-Frame, die die Variablen aus ihrer Query setzt und `aismap.js` danach **synchron** lädt (das Skript schreibt
 * beim Laden in das Dokument; dynamisch nachgeladen würde es ignoriert). Vorher braucht es die Zustimmung des Nutzers.
 */
import { useSources } from '@/core/source';
import { useMap } from '@/core/store';
import type { BBox, Bi } from '@/core/types';
import { validImo } from './ais';
import { bboxCenter, embedRegionFor, isRegionId, regionById } from './coverage';
import { embedConsent, EMBED_CONSENT_KEY, embedRegionSetting } from './settings';
import type { EmbedRegion, EmbedRegionId } from './types';

export const VESSELFINDER = {
  name: 'VesselFinder',
  docsUrl: 'https://www.vesselfinder.com/embed',
  scriptUrl: 'https://www.vesselfinder.com/aismap.js',
  /** Seite der Oberfläche im Sandbox-Frame (U5, `public/embed/vesselfinder.html`) */
  page: '/embed/vesselfinder.html',
  minWidth: 480,
  minHeight: 400,
  consentKey: EMBED_CONSENT_KEY,
  /** Content-Security-Policy, die die Einbettung braucht */
  csp: { 'frame-src': ['https://www.vesselfinder.com'], 'script-src': ['https://www.vesselfinder.com'] },
  attribution: 'Schiffskarte: VesselFinder (offizielle Einbettung)',
  terms: {
    de: 'Kostenlose, werbefinanzierte Einbettung des Anbieters. Die Karte erscheint unverändert in einem isolierten Rahmen; Logo, Hinweise und Werbung bleiben sichtbar. Die App liest, speichert und verarbeitet keine Daten aus der Karte. Beim Laden erhält VesselFinder IP-Adresse und Browserdaten, deshalb lädt sie erst nach Zustimmung. Die Daten-API von VesselFinder ist kostenpflichtig und nicht angebunden.',
    en: 'Free, ad-supported embed offered by the provider. The map appears unchanged in an isolated frame; logo, notices and ads stay visible. The app does not read, store or process any data from the map. Loading it sends IP address and browser data to VesselFinder, so it only loads after consent. The VesselFinder data API is paid and not connected.',
  } satisfies Bi,
} as const;

/** Variablen des offiziellen Skripts, in dieser Form vor `aismap.js` zu setzen */
export interface VesselFinderVars {
  width: string;
  height: string;
  latitude: string;
  longitude: string;
  zoom: string;
  names: boolean;
  mmsi?: string;
  imo?: string;
  show_track?: boolean;
}

export interface EmbedConfig {
  /** Region aus Anforderung 15 oder null (freier Ausschnitt) */
  region: EmbedRegion | null;
  title: Bi;
  center: { lat: number; lon: number; zoom: number };
  vars: VesselFinderVars;
  scriptUrl: string;
  /** Adresse für den Sandbox-Frame: lokale Seite mit den Variablen als Query */
  pageUrl: string;
  docsUrl: string;
  minWidth: number;
  minHeight: number;
  /** false: Vor dem Laden um Zustimmung bitten (`setEmbedConsent(true)`) */
  consent: boolean;
  /** false: Quelle „vesselfinder-embed" im Quellenmanager abgeschaltet; dann nicht laden */
  enabled: boolean;
  consentKey: string;
  attribution: string;
  terms: Bi;
}

/** Quelle im Quellenmanager (`src/sources/maritime.source.ts`) */
export const EMBED_SOURCE = 'vesselfinder-embed';

export type EmbedTarget = EmbedRegionId | EmbedRegion | { lat: number; lon: number; zoom: number };

export interface EmbedOptions {
  width?: string;
  height?: string;
  /** Schiffsnamen auf der Karte (Standard wie im Beispiel des Anbieters: aus) */
  names?: boolean;
  /** einem Schiff folgen; ungültige Kennungen werden verworfen */
  mmsi?: string;
  imo?: string;
  showTrack?: boolean;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const coord = (v: number, lim: number) => String(Math.round(clamp(v, -lim, lim) * 10_000) / 10_000);
/** CSS-Größe für die Variablen: Prozent oder Pixel, sonst der Standard */
const size = (v: string | undefined, fallback: string) => (v && /^\d{1,4}(?:%|px)?$/.test(v.trim()) ? v.trim() : fallback);

function targetOf(target: EmbedTarget | null | undefined, bbox: BBox, zoom: number): { region: EmbedRegion | null; lat: number; lon: number; zoom: number } {
  if (typeof target === 'string') {
    const r = regionById(target);
    if (!r) throw new RangeError(`Unbekannte Region: ${target}`);
    return { region: r, lat: r.lat, lon: r.lon, zoom: r.zoom };
  }
  if (target && 'id' in target && isRegionId(target.id)) return { region: target, lat: target.lat, lon: target.lon, zoom: target.zoom };
  if (target) return { region: null, lat: target.lat, lon: target.lon, zoom: target.zoom };
  const chosen = embedRegionSetting() ?? embedRegionFor(bbox);
  if (chosen) return { region: chosen, lat: chosen.lat, lon: chosen.lon, zoom: chosen.zoom };
  const c = bboxCenter(bbox);
  return { region: null, lat: c.lat, lon: c.lon, zoom };
}

/**
 * Parameter der offiziellen Einbettung. Ohne Ziel: eingestellte Region, sonst die Region zum Kartenausschnitt, sonst die Kartenmitte.
 */
export function embedConfig(target?: EmbedTarget | null, opts: EmbedOptions = {}): EmbedConfig {
  const map = useMap.getState();
  const t = targetOf(target, map.bbox, Math.round(map.zoom));
  const zoom = Math.round(clamp(t.zoom, 2, 18));
  const vars: VesselFinderVars = {
    width: size(opts.width, '100%'), height: size(opts.height, '100%'),
    latitude: coord(t.lat, 85), longitude: coord(t.lon, 180), zoom: String(zoom), names: opts.names ?? false,
  };
  const mmsi = opts.mmsi?.trim();
  const imo = opts.imo?.trim();
  if (mmsi && /^\d{9}$/.test(mmsi)) vars.mmsi = mmsi;
  if (imo && validImo(imo)) vars.imo = imo;
  if ((vars.mmsi || vars.imo) && opts.showTrack) vars.show_track = true;
  const query = new URLSearchParams(Object.entries(vars).map(([k, v]) => [k, String(v)]));
  return {
    region: t.region,
    title: t.region ? { de: t.region.de, en: t.region.en } : { de: `Ausschnitt ${vars.latitude}° N, ${vars.longitude}° O`, en: `View ${vars.latitude}° N, ${vars.longitude}° E` },
    center: { lat: Number(vars.latitude), lon: Number(vars.longitude), zoom },
    vars, scriptUrl: VESSELFINDER.scriptUrl, pageUrl: `${VESSELFINDER.page}?${query.toString()}`, docsUrl: VESSELFINDER.docsUrl,
    minWidth: VESSELFINDER.minWidth, minHeight: VESSELFINDER.minHeight, consent: embedConsent(), consentKey: VESSELFINDER.consentKey,
    enabled: useSources.getState().byId[EMBED_SOURCE]?.enabled !== false,
    attribution: VESSELFINDER.attribution, terms: VESSELFINDER.terms,
  };
}

/** Adresse für den Sandbox-Frame der Oberfläche (`public/embed/vesselfinder.html?latitude=…`) */
export const embedUrl = (target?: EmbedTarget | null, opts: EmbedOptions = {}): string => embedConfig(target, opts).pageUrl;
