/**
 * Alle geladenen Kameras mit Prüfergebnissen. Fehler einer Quelle betreffen nur deren Gruppe.
 * Große Anbieterlisten werden nach Kartenausschnitt geladen (`loadProvidersIn`), kleine beim ersten Bedarf. Dieselbe Kamera aus
 * mehreren Quellen erscheint nur einmal (dedupe.ts); die anderen Varianten hängen als `alternatives` am Gewinner.
 */
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { bus } from '@/core/bus';
import { getLayer, inBBox, refreshLayer } from '@/core/layer-runtime';
import { isAbort, toSourceError, useSources, type SourceError } from '@/core/source';
import type { BBox } from '@/core/types';
import { findDuplicates } from './dedupe';
import { intersects, OPEN_GROUPS, OPEN_PROVIDERS, providerOf, type OpenGroup } from './open-providers';
import {
  baseCameras, digitrafficCameras, fallbackOf, OWN_SOURCE, ownCameras, tflCameras, WINDY_CATALOG_COUNTRIES, WINDY_CATALOG_TTL_SEC, windyCameras, windyCatalog,
  windyCountry, type WindyCatalog,
} from './providers';
import { imageTime, statusOf } from './status';
import type { Camera, CameraAlternative, CameraCheck, CameraStatus } from './types';

/** Gruppen, die die Oberfläche einzeln kennt. base: geprüfte Liste und eigene Kameras */
export type CameraGroup = 'base' | 'finland' | 'london' | 'windy';
/** Alle Gruppen des Katalogs; `windyDe` sind die beliebtesten Windy-Kameras in Deutschland (ohne Kartenausschnitt) */
export type CatalogGroup = CameraGroup | OpenGroup | 'windyDe';

export const GROUP_LAYER: Record<CameraGroup, string> = {
  base: 'webcams', finland: 'webcams-finland', london: 'webcams-london', windy: 'webcams-windy',
};
/** Ebene, in der eine Gruppe auf der Karte erscheint. foto-webcam.eu gehört zur Standardebene „Webcams“. */
export const CATALOG_LAYER: Record<CatalogGroup, string> = {
  ...GROUP_LAYER, windyDe: 'webcams-windy', fotowebcam: 'webcams',
  ...Object.fromEntries(OPEN_GROUPS.filter((g) => g !== 'fotowebcam').map((g) => [g, 'webcams-open'])) as Record<Exclude<OpenGroup, 'fotowebcam'>, string>,
};
const UI_GROUPS: CameraGroup[] = ['base', 'finland', 'london', 'windy'];
export const CATALOG_GROUPS = [...UI_GROUPS, ...OPEN_GROUPS, 'windyDe'] as CatalogGroup[];
export const GROUP_SOURCE: Record<CatalogGroup, string> = {
  base: OWN_SOURCE, finland: 'digitraffic-cams', london: 'tfl-jamcams', windy: 'windy', windyDe: 'windy',
  ...Object.fromEntries(OPEN_PROVIDERS.map((p) => [p.group, p.sourceId])) as Record<OpenGroup, string>,
};
const REFRESH_MS = 5 * 60_000;

interface Catalog {
  groups: Record<CatalogGroup, Camera[]>;
  errors: Partial<Record<CatalogGroup, SourceError>>;
  loading: Partial<Record<CatalogGroup, boolean>>;
  checks: Record<string, CameraCheck>;
  /** ausgeblendete Dubletten: Kennung → Kennung der gezeigten Variante */
  hidden: Record<string, string>;
  /** gezeigte Kennung → weitere Quellen derselben Kamera */
  alternatives: Record<string, CameraAlternative[]>;
  /** letzter gelungener Abruf je Gruppe */
  loadedAt: Partial<Record<CatalogGroup, number>>;
}

function initialGroups(): Record<CatalogGroup, Camera[]> {
  const groups = { base: baseCameras(), finland: fallbackOf('digitraffic-cams'), london: fallbackOf('tfl-jamcams'), windy: [], windyDe: [] } as Partial<Record<CatalogGroup, Camera[]>>;
  for (const p of OPEN_PROVIDERS) groups[p.group] = fallbackOf(p.sourceId);
  return groups as Record<CatalogGroup, Camera[]>;
}
function duplicatesOf(groups: Record<CatalogGroup, Camera[]>): Pick<Catalog, 'hidden' | 'alternatives'> {
  const { hidden, alternatives } = findDuplicates(Object.values(groups).flat());
  return { hidden: Object.fromEntries(hidden), alternatives: Object.fromEntries(alternatives) };
}

export const useCatalog = create<Catalog>(() => {
  const groups = initialGroups();
  return { groups, errors: {}, loading: {}, checks: {}, loadedAt: {}, ...duplicatesOf(groups) };
});

/* ── Windy: Länderkataloge (ein Tag), Detailadressen beim Öffnen (zehn Minuten) ── */
const windyCatalogs = new Map<string, { at: number; data: WindyCatalog }>();
const windyCatalogLoads = new Map<string, Promise<WindyCatalog>>();
/** Letzter Fehlschlag je Land: bis `WINDY_CATALOG_RETRY_MS` vorbei ist, gilt er weiter, statt bei jedem Laden neu abzurufen */
const windyCatalogFailed = new Map<string, { at: number; error: unknown }>();
/** Kataloge laufen nacheinander (Land für Land); hier hängt sich der nächste an */
let windyCatalogQueue: Promise<unknown> = Promise.resolve();
/**
 * So lange wartet eine Ladung der Ebene auf Kataloge, die noch nicht im Speicher sind. Was danach ankommt, zeichnet die Ebene
 * nach (der erste volle Abruf des Tages dauert im Takt des Kerns, 1 Abruf/s, für alle zehn Länder einige Minuten).
 */
export const WINDY_CATALOG_WAIT_MS = 8000;
/** Pause nach einem gescheiterten Länderkatalog, bevor er erneut abgerufen wird */
export const WINDY_CATALOG_RETRY_MS = 5 * 60_000;
/** Nur für Tests */
export function resetWindyCatalogs(): void {
  windyCatalogs.clear(); windyCatalogLoads.clear(); windyCatalogFailed.clear(); windyCatalogQueue = Promise.resolve();
}
/**
 * Katalog eines Landes aus dem Speicher; sonst ein gemeinsamer Abruf, den ein einzelner Aufrufer nicht abbricht. Länder laden
 * nacheinander: So stehen im Takt des Kerns höchstens die Seiten eines Landes an (bis 8 gleichzeitig), und Abrufe beim Öffnen
 * einer Kamera warten Sekunden statt Minuten. Nach einem Fehlschlag gilt dieser `WINDY_CATALOG_RETRY_MS` lang weiter.
 */
export function windyCatalogCached(country: string): Promise<WindyCatalog> {
  const have = windyCatalogs.get(country);
  if (have && Date.now() - have.at < WINDY_CATALOG_TTL_SEC * 1000) return Promise.resolve(have.data);
  let p = windyCatalogLoads.get(country);
  if (p) return p;
  const failed = windyCatalogFailed.get(country);
  if (failed && Date.now() - failed.at < WINDY_CATALOG_RETRY_MS) return Promise.reject(failed.error);
  p = windyCatalogQueue.then(() => windyCatalog(country)).then(
    (data) => { windyCatalogs.set(country, { at: Date.now(), data }); windyCatalogFailed.delete(country); return data; },
    (error) => { windyCatalogFailed.set(country, { at: Date.now(), error }); throw error; },
  ).finally(() => windyCatalogLoads.delete(country));
  windyCatalogQueue = p.catch(() => undefined);
  windyCatalogLoads.set(country, p);
  return p;
}
const windyCatalogReady = (country: string) => {
  const have = windyCatalogs.get(country);
  return !!have && Date.now() - have.at < WINDY_CATALOG_TTL_SEC * 1000;
};

/** Wartet höchstens `ms` auf die Ergebnisse; was dann noch läuft, ist `null`. Bricht mit dem Signal des Aufrufers ab. */
async function settleWithin<T>(list: Promise<T>[], ms: number, signal?: AbortSignal): Promise<(PromiseSettledResult<T> | null)[]> {
  const out: (PromiseSettledResult<T> | null)[] = list.map(() => null);
  const all = Promise.all(list.map((p, i) => p.then(
    (value) => { out[i] = { status: 'fulfilled', value }; },
    (reason) => { out[i] = { status: 'rejected', reason }; },
  )));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await until(Promise.race([all, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]), signal);
  } finally {
    clearTimeout(timer);
  }
  return [...out];
}
/** frische Bild- und Player-Adressen geöffneter Windy-Kameras */
const windyDetails = new Map<string, Camera>();
const withDetail = (c: Camera): Camera => {
  const d = windyDetails.get(c.id);
  return d && (d.urlExpiresAt ?? 0) > Date.now() ? d : c;
};

/**
 * Windy im Kartenausschnitt: alle Kameras der berührten Katalogländer (Deutschland und die Nachbarländer, bei jedem Zoom; je Land
 * einmal am Tag geladen) und dazu die beliebtesten im Ausschnitt mit Bild (weltweit). Auf Kataloge, die noch nicht im Speicher
 * sind, wartet die Ladung höchstens `WINDY_CATALOG_WAIT_MS`; später ankommende zeichnen die Ebene nach. Scheitert alles, gilt
 * der erste Fehler.
 */
async function windyInView(signal?: AbortSignal, bbox?: BBox, zoom?: number): Promise<Camera[]> {
  if (!bbox) return [];
  // Reihenfolge von WINDY_CATALOG_COUNTRIES: Deutschland zuerst in die Schlange
  const countries = Object.entries(WINDY_CATALOG_COUNTRIES).filter(([, b]) => intersects(b, bbox)).map(([cc]) => cc);
  const loads = countries.map((cc) => windyCatalogCached(cc));
  const [catalogs, popular] = await Promise.all([
    settleWithin(loads, WINDY_CATALOG_WAIT_MS, signal),
    windyCameras(bbox, { signal, zoom }).then((cams) => ({ ok: true as const, cams }), (e) => ({ ok: false as const, e })),
  ]);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  // Noch unterwegs: im Hintergrund weiterladen und die Ebene danach neu zeichnen (aus dem Speicher, ohne neuen Katalogabruf)
  loads.forEach((p, i) => {
    if (catalogs[i] || windyCatalogReady(countries[i])) return;
    p.then(() => queueLayer(CATALOG_LAYER.windy), (e) => { if (!isAbort(e)) console.error(`Windy-Katalog ${countries[i]} nicht geladen`, e); });
  });
  const ok = catalogs.flatMap((r) => (r?.status === 'fulfilled' ? [r.value] : []));
  const pending = catalogs.some((r) => !r);
  if (!ok.length && !popular.ok) {
    const failed = catalogs.find((r): r is PromiseRejectedResult => r?.status === 'rejected');
    // Nichts zu zeigen; laufen Kataloge noch, zählt der Fehler der Liste nach Beliebtheit
    throw failed && !pending ? failed.reason : popular.e;
  }
  const byId = new Map<string, Camera>();
  for (const c of ok.flatMap((k) => k.cams)) byId.set(c.id, c);
  // die Liste mit Bild ersetzt den Katalogeintrag derselben Kamera
  if (popular.ok) for (const c of popular.cams) byId.set(c.id, c);
  return [...byId.values()].map(withDetail);
}

/** Ersetzt eine Kamera in allen Gruppen, etwa nach dem Nachladen der Bildadresse beim Öffnen */
export function putCamera(camera: Camera): void {
  if (camera.sourceId === 'windy') windyDetails.set(camera.id, camera);
  const { groups } = useCatalog.getState();
  const patch: Partial<Record<CatalogGroup, Camera[]>> = {};
  for (const g of CATALOG_GROUPS) {
    const i = groups[g].findIndex((c) => c.id === camera.id);
    if (i >= 0) patch[g] = groups[g].map((c, n) => (n === i ? camera : c));
  }
  if (Object.keys(patch).length) putGroups(patch);
}

type Loader = (signal?: AbortSignal, bbox?: BBox, zoom?: number) => Promise<Camera[]>;
const loaders: Record<CatalogGroup, Loader> = {
  base: async () => [...baseCameras(), ...(await ownCameras())],
  finland: digitrafficCameras,
  london: tflCameras,
  windy: windyInView,
  windyDe: async (signal) => (await windyCountry('DE', { signal })).map(withDetail),
  ...Object.fromEntries(OPEN_PROVIDERS.map((p) => [p.group, (signal?: AbortSignal) => p.load(signal)])) as Record<OpenGroup, Loader>,
};

/* ── Dubletten ────────────────────────────────────────────────────────── */
/** Setzt neue Listen, bestimmt die Dubletten neu und zeichnet Ebenen, deren sichtbare Kameras sich dadurch ändern. */
function putGroups(patch: Partial<Record<CatalogGroup, Camera[]>>, extra: Partial<Catalog> = {}): void {
  const before = useCatalog.getState();
  const groups = { ...before.groups, ...patch };
  const dupes = duplicatesOf(groups);
  useCatalog.setState({ ...extra, groups, ...dupes });
  const changed = new Set([...Object.keys(before.hidden), ...Object.keys(dupes.hidden)].filter((id) => before.hidden[id] !== dupes.hidden[id]));
  if (!changed.size) return;
  for (const g of CATALOG_GROUPS) {
    // die gerade geladene Gruppe zeichnet ihre Ebene ohnehin
    if (g in patch) continue;
    if (groups[g].some((c) => changed.has(c.id))) queueLayer(CATALOG_LAYER[g]);
  }
}

/** Lädt eine Gruppe. Bei Fehlern bleibt der letzte Stand erhalten, der Fehler steht im Katalog und wird geworfen. */
export async function loadGroup(group: CatalogGroup, opts: { signal?: AbortSignal; bbox?: BBox; zoom?: number } = {}): Promise<Camera[]> {
  useCatalog.setState((s) => ({ loading: { ...s.loading, [group]: true } }));
  try {
    const cameras = await loaders[group](opts.signal, opts.bbox, opts.zoom);
    const s = useCatalog.getState();
    putGroups({ [group]: cameras }, { errors: { ...s.errors, [group]: undefined }, loadedAt: { ...s.loadedAt, [group]: Date.now() } });
    return cameras;
  } catch (e) {
    if (!isAbort(e)) {
      const error = toSourceError(e, GROUP_SOURCE[group]);
      useCatalog.setState((s) => ({ errors: { ...s.errors, [group]: error } }));
    }
    throw e;
  } finally {
    useCatalog.setState((s) => ({ loading: { ...s.loading, [group]: false } }));
  }
}

const inflight = new Map<CatalogGroup, Promise<Camera[]>>();
/**
 * Lädt eine Anbieterliste nur, wenn der Speicherstand älter als `maxAgeMs` ist; gleichzeitige Aufrufe teilen sich einen Abruf.
 * Ein Abbruch durch einen Aufrufer bricht den gemeinsamen Abruf nicht ab.
 */
export function ensureGroup(group: CatalogGroup, maxAgeMs = providerOf(group)?.ttlMs ?? REFRESH_MS): Promise<Camera[]> {
  const { loadedAt, groups } = useCatalog.getState();
  if (Date.now() - (loadedAt[group] ?? 0) < maxAgeMs) return Promise.resolve(groups[group]);
  let p = inflight.get(group);
  if (!p) {
    p = loadGroup(group).finally(() => inflight.delete(group));
    inflight.set(group, p);
  }
  return p;
}

/** Wartet auf `p`, gibt bei Abbruch des Aufrufers aber sofort auf */
const until = <T>(p: Promise<T>, signal?: AbortSignal): Promise<T> => (!signal ? p : new Promise<T>((resolve, reject) => {
  const stop = () => reject(new DOMException('Aborted', 'AbortError'));
  if (signal.aborted) { stop(); return; }
  signal.addEventListener('abort', stop, { once: true });
  p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
}));

/** So lange wartet ein Ausschnitt höchstens auf eine Liste, die noch nie geladen wurde; danach zeigt er, was da ist */
export const FIRST_LOAD_WAIT_MS = 8_000;
/** Nach einem Fehler wird eine Liste so lange nicht bei jeder Kartenbewegung erneut abgefragt */
export const RETRY_AFTER_FAIL_MS = 2 * 60_000;
const failedAt = new Map<CatalogGroup, number>();
const watched = new WeakSet<Promise<Camera[]>>();

/**
 * Lädt eine Liste im Hintergrund (gemeinsamer Abruf über `ensureGroup`). Ist sie fertig, zeichnet ihre Ebene neu, denn der
 * Ausschnitt, der sie angestoßen hat, hat womöglich nicht auf sie gewartet. Ein Fehler wird vermerkt (`RETRY_AFTER_FAIL_MS`).
 */
function refreshInBackground(group: CatalogGroup): Promise<Camera[]> {
  const p = ensureGroup(group);
  if (!watched.has(p)) {
    watched.add(p);
    p.then(() => { failedAt.delete(group); queueLayer(CATALOG_LAYER[group]); }, (e) => { if (!isAbort(e)) failedAt.set(group, Date.now()); });
  }
  return p;
}

/** Wartet höchstens `ms` auf `p`; danach gilt der Stand, der schon da ist */
const atMost = (p: Promise<unknown>, ms: number) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms);
  p.then(() => undefined, () => undefined).finally(() => { clearTimeout(timer); resolve(); });
});

/**
 * Lädt alle offenen Anbieterlisten, deren Abdeckung den Ausschnitt berührt, und liefert deren Kameras im Ausschnitt.
 * `groups` begrenzt auf bestimmte Gruppen. Regeln (Norwegen-Befund, CAM4):
 *  - Einmal geladene Listen bleiben sichtbar, bis sie ersetzt werden: Ein Ausschnittswechsel schneidet nur lokal aus dem
 *    Speicher; eine abgelaufene Liste zeigt sofort ihren letzten Stand und wird im Hintergrund erneuert.
 *  - Auf eine noch nie geladene Liste wartet der Ausschnitt höchstens `waitMs` (Standard `FIRST_LOAD_WAIT_MS`); ist sie dann
 *    nicht da, erscheinen die übrigen sofort und die Ebene zeichnet sich neu, sobald die langsame fertig ist.
 *  - Eine fehlgeschlagene Liste wird erst nach `RETRY_AFTER_FAIL_MS` wieder abgefragt und verdrängt die anderen nie.
 *  - `loadLarge: false` (weit herausgezoomt): große Listen nur zeigen, wenn sie schon geladen sind; sonst ihre Grundauswahl.
 * Ein Fehler wird nur geworfen, wenn gar nichts zu zeigen ist und alle betroffenen Listen gescheitert sind.
 */
export async function loadProvidersIn(
  bbox: BBox, opts: { signal?: AbortSignal; groups?: readonly OpenGroup[]; loadLarge?: boolean; waitMs?: number } = {},
): Promise<Camera[]> {
  const wanted = OPEN_PROVIDERS.filter((p) => (!opts.groups || opts.groups.includes(p.group)) && intersects(p.bbox, bbox));
  const { loadedAt, errors: known } = useCatalog.getState();
  const now = Date.now();
  const firstLoads: Promise<Camera[]>[] = [];
  for (const p of wanted) {
    const loaded = loadedAt[p.group] != null;
    if (!loaded && opts.loadLarge === false && !p.eager) continue;
    if (loaded && now - loadedAt[p.group]! < p.ttlMs) continue;
    if (known[p.group] && now - (failedAt.get(p.group) ?? 0) < RETRY_AFTER_FAIL_MS) continue;
    const job = refreshInBackground(p.group);
    if (!loaded) firstLoads.push(job);
  }
  if (firstLoads.length) await until(atMost(Promise.allSettled(firstLoads), opts.waitMs ?? FIRST_LOAD_WAIT_MS), opts.signal);
  if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  // ohne Liste gilt die Grundauswahl des Anbieters
  const { groups, errors, loadedAt: done } = useCatalog.getState();
  const cams = wanted.flatMap((p) => groups[p.group]).filter((c) => inBBox(bbox, c.lon, c.lat));
  const failed = wanted.map((p) => errors[p.group]).filter((e) => !!e);
  if (!cams.length && wanted.length && failed.length === wanted.length && !wanted.some((p) => done[p.group])) throw failed[0];
  return cams;
}

export function cameraById(id: string): Camera | undefined {
  const { groups } = useCatalog.getState();
  for (const g of CATALOG_GROUPS) {
    const camera = groups[g].find((c) => c.id === id);
    if (camera) return camera;
  }
  return undefined;
}

const pendingLayers = new Set<string>();
let layerTimer: ReturnType<typeof setTimeout> | undefined;
function queueLayer(layer: string) {
  pendingLayers.add(layer);
  layerTimer ??= setTimeout(() => {
    layerTimer = undefined;
    const ids = [...pendingLayers];
    pendingLayers.clear();
    for (const id of ids) {
      if (getLayer(id).status !== 'off') refreshLayer(id).catch((e) => console.error(`Ebene ${id} nicht aktualisiert`, e));
    }
  }, 1000);
}
/** Zeichnet die Ebene der Kamera neu; ohne Kennung die Ebene der Grundliste. Mehrere Aufrufe werden zusammengefasst. */
export function redrawCamera(id?: string): void {
  const { groups } = useCatalog.getState();
  const group = id == null ? 'base' : CATALOG_GROUPS.find((g) => groups[g].some((c) => c.id === id));
  if (group) queueLayer(CATALOG_LAYER[group]);
}

/** Speichert ein Prüfergebnis und zeichnet die Ebene neu, wenn sich der angezeigte Status ändert. */
export function setCheck(id: string, check: CameraCheck): void {
  const camera = cameraById(id);
  const before = useCatalog.getState().checks[id];
  useCatalog.setState((s) => ({ checks: { ...s.checks, [id]: check } }));
  if (camera && statusOf(camera, before) !== statusOf(camera, check)) redrawCamera(id);
}

/* ── Abfrage für Komponenten ──────────────────────────────────────────── */
export interface CameraView extends Camera { status: CameraStatus; check?: CameraCheck; shownImageAt?: number }
export interface CameraFilter { bbox?: BBox; country?: string; text?: string; status?: CameraStatus[]; kinds?: Camera['kind'][] }
export interface Duplicates { hidden: Record<string, string>; alternatives: Record<string, CameraAlternative[]> }

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss');

/** Filtert Kameras; ausgeblendete Dubletten fehlen, ihre gezeigte Variante trägt sie unter `alternatives`. */
export function filterCameras(cameras: Camera[], checks: Record<string, CameraCheck>, f: CameraFilter, now = Date.now(), dupes?: Duplicates): CameraView[] {
  const words = f.text ? fold(f.text).split(/\s+/).filter(Boolean) : [];
  const out: CameraView[] = [];
  const seen = new Set<string>();
  for (const c of cameras) {
    if (seen.has(c.id) || dupes?.hidden[c.id]) continue;
    seen.add(c.id);
    if (f.country && c.country !== f.country) continue;
    if (f.bbox && !inBBox(f.bbox, c.lon, c.lat)) continue;
    if (f.kinds && !f.kinds.includes(c.kind)) continue;
    if (words.length) {
      const hay = fold(`${c.name} ${c.city ?? ''} ${c.operator}`);
      if (!words.every((w) => hay.includes(w))) continue;
    }
    const check = checks[c.id];
    const status = statusOf(c, check, now);
    if (f.status && !f.status.includes(status)) continue;
    const alternatives = dupes?.alternatives[c.id];
    out.push({ ...c, ...(alternatives ? { alternatives } : {}), status, check, shownImageAt: imageTime(c, check) });
  }
  return out;
}

/** Kameras einer Ebene ohne ausgeblendete Dubletten */
export function visibleIn(cameras: Camera[]): Camera[] {
  const { hidden, alternatives } = useCatalog.getState();
  return cameras.filter((c) => !hidden[c.id]).map((c) => (alternatives[c.id] ? { ...c, alternatives: alternatives[c.id] } : c));
}

function ensure(group: CatalogGroup, maxAgeMs = REFRESH_MS) {
  ensureGroup(group, maxAgeMs).catch(() => undefined); // Fehler steht im Katalog
}

/** Stand je offener Anbieterliste, für die Quellenzeile der Kameraansicht */
export interface ProviderState { group: CatalogGroup; sourceId: string; count: number; loading: boolean; error?: SourceError; loadedAt?: number }

/** Kameras aller Quellen, gefiltert. Das Filterobjekt darf bei jedem Rendern neu sein. */
export function useCameras(filter: CameraFilter = {}) {
  const { groups, errors, loading, checks, hidden, alternatives, loadedAt } = useCatalog();
  const windyReady = useSources((s) => !!s.byId.windy?.enabled && !s.byId.windy.missingSecrets.length);
  const key = JSON.stringify(filter);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const tick = () => {
      setNow(Date.now());
      ensure('base'); ensure('finland'); ensure('london');
      for (const p of OPEN_PROVIDERS) if (p.eager) ensure(p.group, p.ttlMs);
    };
    tick();
    const timer = setInterval(tick, 60_000);
    const off = bus.on('data:changed', ({ table }) => {
      if (table === 'webcam_sources' || table === '*') loadGroup('base').catch(() => undefined);
    });
    return () => { clearInterval(timer); off(); };
  }, []);

  // Deutschland-Schwerpunkt: die beliebtesten Windy-Kameras in Deutschland, sobald ein Schlüssel hinterlegt ist
  useEffect(() => {
    if (!windyReady) return;
    ensure('windyDe', 8 * 60_000);
    const timer = setInterval(() => ensure('windyDe', 8 * 60_000), 60_000);
    return () => clearInterval(timer);
  }, [windyReady]);

  const bboxKey = filter.bbox?.map((v) => v.toFixed(1)).join(',');
  useEffect(() => {
    if (!bboxKey) return;
    const bbox = bboxKey.split(',').map(Number) as BBox;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      loadProvidersIn(bbox, { signal: controller.signal }).catch(() => undefined);
      if (windyReady) loadGroup('windy', { bbox, signal: controller.signal }).catch(() => undefined);
    }, 800);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [windyReady, bboxKey]);

  const cameras = useMemo(
    () => filterCameras(CATALOG_GROUPS.flatMap((g) => groups[g]), checks, JSON.parse(key) as CameraFilter, now, { hidden, alternatives }),
    [groups, checks, key, now, hidden, alternatives],
  );
  // Die Oberfläche kennt nur die vier Grundgruppen einzeln; die übrigen stehen in `sources`
  const uiErrors: Partial<Record<CameraGroup, SourceError>> = {};
  for (const g of UI_GROUPS) if (errors[g]) uiErrors[g] = errors[g];
  const sources: ProviderState[] = [...OPEN_PROVIDERS.map((p) => p.group), 'windyDe' as const].map((g) => ({
    group: g, sourceId: GROUP_SOURCE[g], count: groups[g].length, loading: !!loading[g], error: errors[g], loadedAt: loadedAt[g],
  }));
  return { cameras, errors: uiErrors, sources, loading: CATALOG_GROUPS.some((g) => loading[g]) };
}
