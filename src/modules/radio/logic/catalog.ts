/**
 * Weltradio: welche Sender die Karte zeigt. Weit herausgezoomt die weltweite Auswahl (beliebteste Sender plus Fachabfragen
 * wie Nachrichten und Wetter), ab Zoomstufe 4 zusätzlich eine Umkreisabfrage um die Kartenmitte. Höchstens 750 Sender je
 * Ausschnitt, nach Beliebtheit (Abrufe der letzten 24 Stunden laut Radio Browser).
 * Fachabfragen und Obergrenze nach God's Eye View (MIT, Copyright (c) 2026 Bilawal Sidhu), umgeschrieben; siehe THIRD_PARTY_NOTICES.md.
 */
import { create } from 'zustand';
import { SourceError } from '@/core/source';
import type { BBox } from '@/core/types';
import { searchStations } from '@/sources/radio.source';
import { centerOf, distanceKm, inBbox, mergeCatalog, rankByDistance, stepIn, topByClicks } from './stations';
import type { RadioCatalog, RadioStation, RadioView } from './types';

/** Obergrenze je Ausschnitt */
export const VIEW_LIMIT = 750;
/** Ab dieser Zoomstufe kommt die Umkreisabfrage dazu */
export const REGIONAL_ZOOM = 4;
/** Größter Umkreis der Umkreisabfrage */
export const MAX_RADIUS_KM = 2500;
const BROAD_LIMIT = 1500;
const SPECIAL_LIMIT = 200;
const REGION_LIMIT = 1000;
const HOURS_6 = 6 * 3600;
/** Fachabfragen der weltweiten Auswahl, damit Nachrichten-, Wetter- und Verkehrssender nicht hinter Musik verschwinden */
export const SPECIAL_TAGS = ['news', 'talk', 'weather', 'emergency', 'scanner', 'aviation', 'marine', 'traffic'] as const;

/* ── Warten mit Abbruch ───────────────────────────────────────────────── */
const aborted = () => new DOMException('Aborted', 'AbortError');
function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(aborted());
  return new Promise((resolve, reject) => {
    const stop = () => reject(aborted());
    signal.addEventListener('abort', stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/* ── Weltweite Auswahl ────────────────────────────────────────────────── */
let world: { at: number; promise: Promise<RadioCatalog> } | null = null;

async function fetchWorld(): Promise<RadioCatalog> {
  // nacheinander statt gleichzeitig: schont den Server, der Kern hält ohnehin 0,5 s Abstand je Host
  const broad = await searchStations({ limit: BROAD_LIMIT });
  const specials: RadioStation[][] = [];
  const failed: string[] = [];
  let stale = broad.stale;
  let fetchedAt = broad.fetchedAt;
  for (const tag of SPECIAL_TAGS) {
    try {
      const r = await searchStations({ tag, limit: SPECIAL_LIMIT });
      specials.push(r.data.stations);
      stale ||= r.stale;
      fetchedAt = Math.min(fetchedAt, r.fetchedAt);
    } catch (e) {
      // ohne Fachabfrage bleibt die Auswahl brauchbar, ist aber unvollständig
      if (e instanceof SourceError && (e.kind === 'disabled' || e.kind === 'quota')) throw e;
      failed.push(tag);
    }
  }
  return { stations: mergeCatalog(broad.data.stations, specials, VIEW_LIMIT), fetchedAt, stale, failed };
}

/** Weltweite Auswahl, 6 Stunden im Speicher. Ein Abbruch beendet nur das Warten, nicht den gemeinsamen Abruf. */
export function loadWorldCatalog(signal?: AbortSignal): Promise<RadioCatalog> {
  if (!world || Date.now() - world.at > HOURS_6 * 1000) {
    const promise = fetchWorld();
    world = { at: Date.now(), promise };
    // ein Fehlschlag soll den nächsten Versuch nicht 6 Stunden lang verhindern
    promise.catch(() => { if (world?.promise === promise) world = null; });
  }
  return abortable(world.promise, signal);
}

/* ── Umkreis ──────────────────────────────────────────────────────────── */
export interface RegionQuery { lat: number; lon: number; radiusKm: number; key: string }

const RADII = [25, 50, 100, 200, 400, 800, 1600, MAX_RADIUS_KM];

/**
 * Umkreis, der den Ausschnitt abdeckt, auf ein Raster gerundet: kleine Verschiebungen treffen dieselbe Abfrage und damit den
 * Zwischenspeicher. Der Radius wächst um die Rundung, damit der Ausschnitt abgedeckt bleibt (höchstens MAX_RADIUS_KM).
 */
export function regionFor(bbox: BBox): RegionQuery {
  const c = centerOf(bbox);
  const half = Math.max(distanceKm(c, { lat: bbox[3], lon: bbox[0] }), distanceKm(c, { lat: bbox[1], lon: bbox[2] }), distanceKm(c, { lat: bbox[3], lon: bbox[2] }));
  const base = RADII.find((r) => r >= half) ?? MAX_RADIUS_KM;
  const stepDeg = Math.max(0.05, base / 4 / 111);
  const snap = (v: number) => Math.round(v / stepDeg) * stepDeg;
  const lat = Math.max(-85, Math.min(85, snap(c.lat)));
  let lon = snap(c.lon);
  if (lon > 180) lon -= 360;
  if (lon < -180) lon += 360;
  const shift = distanceKm(c, { lat, lon });
  const radiusKm = RADII.find((r) => r >= half + shift) ?? MAX_RADIUS_KM;
  const fixed = (v: number) => Number(v.toFixed(3));
  return { lat: fixed(lat), lon: fixed(lon), radiusKm, key: `${fixed(lat)},${fixed(lon)},${radiusKm}` };
}

const regions = new Map<string, { at: number; promise: Promise<{ stations: RadioStation[]; fetchedAt: number; stale: boolean }> }>();
const REGION_MEMORY = 12;

/** Sender im Umkreis (nach Beliebtheit, höchstens 1.000), 6 Stunden gespeichert */
export function stationsNear(q: { lat: number; lon: number; radiusKm: number }, signal?: AbortSignal) {
  const radius = Math.max(1, Math.min(MAX_RADIUS_KM, q.radiusKm));
  const key = `${q.lat.toFixed(3)},${q.lon.toFixed(3)},${radius}`;
  let hit = regions.get(key);
  if (!hit || Date.now() - hit.at > HOURS_6 * 1000) {
    const promise = searchStations({ geo_lat: q.lat.toFixed(4), geo_long: q.lon.toFixed(4), geo_distance: Math.round(radius * 1000), limit: REGION_LIMIT })
      .then((r) => ({ stations: r.data.stations, fetchedAt: r.fetchedAt, stale: r.stale }));
    hit = { at: Date.now(), promise };
    regions.set(key, hit);
    promise.catch(() => { if (regions.get(key)?.promise === promise) regions.delete(key); });
    while (regions.size > REGION_MEMORY) regions.delete(regions.keys().next().value!);
  }
  return abortable(hit.promise, signal);
}

/* ── Ansicht ──────────────────────────────────────────────────────────── */
export const useRadioView = create<{ view: RadioView | null }>(() => ({ view: null }));

/** Sender für einen Kartenausschnitt; legt das Ergebnis in `useRadioView` ab (Senderliste, Tuner). */
export async function stationsForView(ctx: { bbox: BBox; zoom: number; signal?: AbortSignal }): Promise<RadioView> {
  const worldCatalog = await loadWorldCatalog(ctx.signal);
  let pool = worldCatalog.stations.filter((s) => inBbox(s, ctx.bbox));
  let fetchedAt = worldCatalog.fetchedAt;
  let stale = worldCatalog.stale;
  let scope: RadioView['scope'] = 'world';
  if (ctx.zoom >= REGIONAL_ZOOM) {
    const region = await stationsNear(regionFor(ctx.bbox), ctx.signal);
    const known = new Set(pool.map((s) => s.uuid));
    pool = pool.concat(region.stations.filter((s) => !known.has(s.uuid) && inBbox(s, ctx.bbox)));
    fetchedAt = Math.min(fetchedAt, region.fetchedAt);
    stale ||= region.stale;
    scope = 'region';
  }
  const view: RadioView = { stations: topByClicks(pool, VIEW_LIMIT), inView: pool.length, bbox: ctx.bbox, zoom: ctx.zoom, scope, fetchedAt, stale };
  if (!ctx.signal?.aborted) useRadioView.setState({ view });
  return view;
}

/** Senderliste des Tuners: nächste zur Kartenmitte zuerst */
export function tunerStations(view: RadioView | null = useRadioView.getState().view): RadioStation[] {
  return view ? rankByDistance(view.stations, centerOf(view.bbox)) : [];
}

/** Nächster oder vorheriger Sender im Tuner */
export const stepStation = (currentUuid: string | null | undefined, dir: 1 | -1, view?: RadioView | null) => stepIn(tunerStations(view), currentUuid, dir);

/** Nur für Tests */
export function resetCatalog() {
  world = null;
  regions.clear();
  useRadioView.setState({ view: null });
}
