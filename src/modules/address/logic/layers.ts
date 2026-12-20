/**
 * Ladefunktionen der Ebenen „Öffentliche Einrichtungen" und „Restaurants und Gewerbe" (`src/layers/germany-public.layers.ts`).
 * Nur der sichtbare Ausschnitt, nur ab der Zoomstufe der Ebene; darunter zeigt die Laufzeit den Zustand `zoom`.
 * Woher die Objekte gerade stammen (Overpass-Instanz, Zwischenspeicher, Photon als Teilergebnis), steht in
 * `usePoiLayerStatus()[layerId].origin`.
 */
import { create } from 'zustand';
import { tr } from '@/core/i18n';
import { SourceError, useSources } from '@/core/source';
import type { BBox, Bi, GeoItem, LayerContext } from '@/core/types';
import { OVERPASS_INSTANCES } from '@/sources/poi.source';
import { placeItem } from './nearby';
import { chainText, failureText } from './overpass';
import { PoiError } from './parse';
import { searchPois } from './poi';
import type { PoiCategory, PoiFailureInfo, PoiOrigin, ProviderRun } from './types';

/**
 * Festes Zeitlimit einer Ladung: Danach endet sie mit Daten, Teilergebnis oder dem Fehler „Zeitüberschreitung“, auch wenn ein
 * Abruf im Kern noch wartet (Takt des Hosts, Schlange der Overpass-Abfragen). U15 sah über 200 s „lädt“.
 */
export const POI_LAYER_BUDGET_MS = 60_000;

/** Größter Ausschnitt in Grad, den eine Ebene abfragt (bei Zoom 13 auf 1920 px rund 0,35°) */
export const MAX_SPAN_DEG = { lon: 0.8, lat: 0.5 };
/** Rasterschritte je Grad (0,01°) */
const STEPS = 100;

/** Ausschnitt nach außen auf 0,01° runden: kleine Verschiebungen treffen den Zwischenspeicher. */
export function snapBBox([w, s, e, n]: BBox): BBox {
  // Kleiner Spielraum gegen Rundungsfehler: 10.12 bleibt 10.12 und wird nicht zu 10.11
  const down = (v: number) => Math.floor(v * STEPS + 1e-6) / STEPS;
  const up = (v: number) => Math.ceil(v * STEPS - 1e-6) / STEPS;
  const r = (v: number) => Math.round(v * 1e4) / 1e4;
  return [r(Math.max(-180, down(w))), r(Math.max(-90, down(s))), r(Math.min(180, up(e))), r(Math.min(90, up(n)))];
}

export interface PoiLayerStatus {
  at: number;
  runs: ProviderRun[];
  /** Kategorien ohne Antwort; bei einem Teilausfall bleibt die Ebene sichtbar, dieser Eintrag nennt den Rest */
  failures: PoiFailureInfo[];
  /** nicht vollständig: Teilausfall, Photon als Teilergebnis oder Höchstzahl der Antwort erreicht */
  partial: boolean;
  /** Kategorien, die nur als Teilergebnis beantwortet sind (Photon) */
  subset: PoiCategory[];
  /** Woher die angezeigten Objekte stammen, z. B. „OpenStreetMap über maps.mail.ru (VK Maps)"; null ohne Antwort */
  origin: PoiOrigin | null;
}
/** Anbieter, Herkunft und Teilausfall je Ebene, für Ebenen-Info und Deutschland-Ansicht */
export const usePoiLayerStatus = create<Record<string, PoiLayerStatus>>(() => ({}));

/** Herkunft einer POI-Ebene in Worten, z. B. für die Ebenen-Info; null, solange nichts geladen ist */
export function poiLayerOrigin(layerId: string): Bi | null {
  return usePoiLayerStatus.getState()[layerId]?.origin?.label ?? null;
}

/** Sperrgrund: keine Overpass-Instanz, kein Photon und kein Geoapify mit Schlüssel nutzbar */
export function poiGate(): Bi | null {
  const { byId } = useSources.getState();
  const overpass = OVERPASS_INSTANCES.map((i) => byId[i.sourceId]);
  const geoapify = byId.geoapify;
  const photon = byId.photon;
  if (overpass.some((s) => !s) || !geoapify) return null; // Quellen noch nicht geladen: Laden entscheidet
  const geoReady = geoapify.enabled && !geoapify.missingSecrets.length;
  if (overpass.some((s) => s!.enabled) || geoReady || photon?.enabled) return null;
  return {
    de: 'Alle Overpass-Instanzen und Photon sind abgeschaltet und für Geoapify ist kein Schlüssel hinterlegt (Einstellungen, Quellen).',
    en: 'All Overpass instances and Photon are disabled and no Geoapify key is stored (settings, sources).',
  };
}

const NAMES: Record<string, string> = { overpass: 'Overpass', geoapify: 'Geoapify', photon: 'Photon' };

function layerError(f: PoiFailureInfo, all: PoiFailureInfo[], runs: ProviderRun[]): SourceError {
  const text = failureText(f.failure, f.retryAt);
  const kind = f.failure === 'rate_limited' ? 'rate_limited' : f.failure === 'quota' ? 'quota' : f.failure === 'blocked' ? 'blocked'
    : f.failure === 'offline' ? 'offline' : f.failure === 'disabled' ? 'disabled' : f.failure === 'missing_secret' ? 'missing_secret'
    : f.failure === 'timeout' || f.failure === 'server_timeout' ? 'timeout' : f.failure === 'bad_payload' || f.failure === 'unavailable' ? 'bad_payload' : 'http';
  const name = NAMES[f.provider] ?? f.provider;
  const chain = f.tried?.length ? chainText(f.tried) : null;
  const photon = runs.find((r) => r.provider === 'photon' && (r.status === 'error' || r.status === 'skipped'));
  const more = all.length > 1 ? tr(` (und ${all.length - 1} weitere)`, ` (and ${all.length - 1} more)`) : '';
  const message = [
    `${name}: ${tr(text.de, text.en)}${more}`,
    chain ? tr(`Ausweichkette: ${chain.de}.`, `Fallback chain: ${chain.en}.`) : '',
    photon?.reason ? tr(`Photon: ${photon.reason.de}`, `Photon: ${photon.reason.en}`) : '',
  ].filter(Boolean).join(' ');
  const sourceId = f.tried?.find((a) => a.status === 'error')?.sourceId ?? f.provider;
  return new PoiError(f.failure, new SourceError(kind, sourceId, message, { status: f.status, retryAt: f.retryAt }), f.attempts, f.tried);
}

/**
 * Einrichtungen der Kategorien im Ausschnitt. Fällt alles aus, wirft die Ebene den genauen Ausfall (Zustand „Fehler");
 * fällt nur ein Teil aus oder antwortet nur Photon, zeigt sie, was da ist, und nennt Herkunft und Lücke in `usePoiLayerStatus`.
 */
export async function poiLayer(layerId: string, cats: readonly PoiCategory[], ctx: Pick<LayerContext, 'bbox' | 'signal'>): Promise<GeoItem[]> {
  const bbox = snapBBox(ctx.bbox);
  const lonSpan = bbox[2] >= bbox[0] ? bbox[2] - bbox[0] : bbox[2] - bbox[0] + 360;
  if (lonSpan > MAX_SPAN_DEG.lon || bbox[3] - bbox[1] > MAX_SPAN_DEG.lat) {
    throw new SourceError('http', 'overpass', tr('Ausschnitt zu groß für Einrichtungen; bitte hineinzoomen.', 'View too large for facilities; please zoom in.'));
  }
  // Ausschnitte über die Datumsgrenze verstehen die Anbieter nicht; ehrlich melden statt „keine Treffer"
  if (bbox[2] < bbox[0]) {
    throw new SourceError('http', 'overpass', tr('Ausschnitte über die Datumsgrenze werden nicht abgefragt.', 'Views across the date line are not queried.'));
  }
  const s = await searchPois({ kind: 'bbox', bbox }, cats, { signal: ctx.signal, overpassRetries: 0, budgetMs: POI_LAYER_BUDGET_MS });
  const failed = new Set(s.failures.flatMap((f) => f.categories));
  const answered = cats.filter((c) => !failed.has(c));
  usePoiLayerStatus.setState({
    [layerId]: {
      at: Date.now(), runs: s.runs, failures: s.failures, subset: s.subset, origin: s.origin,
      partial: (failed.size > 0 && answered.length > 0) || s.subset.length > 0 || !!s.origin?.partial,
    },
  });
  if (s.failures.length && !answered.length) throw layerError(s.failures[0], s.failures, s.runs);
  return s.places.map((p) => placeItem(p, layerId));
}
