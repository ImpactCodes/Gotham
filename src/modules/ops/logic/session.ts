/**
 * Sitzung des Operations Mode: Layout der laufenden Sitzung, Anwenden eines Layouts, Wiederherstellen.
 *
 * Seit FIX2 gelten Kartenebenen, Kartenausschnitt und die Panel-Vorgaben eines Layouts (`SNAPSHOT_KEYS`) im Operations-Fenster
 * nur dort (`OPS_WINDOW_LOCAL` in `@/core/settings`). Ein Layout ändert das Hauptfenster also nicht mehr, und beim Verlassen ist
 * dort nichts zurückzunehmen. Die Sitzung (`ops.session`, gespeichert) hält das Layout über ein Neuladen fest und zeigt dem
 * Hauptfenster, dass der Operations Mode läuft. Einen Schnappschuss bekommen nur noch Schlüssel, die das Operations-Fenster
 * mit dem Hauptfenster teilt (heute keiner); Sitzungen älterer Fassungen mit Schnappschuss werden wie bisher zurückgespielt,
 * auch vom Hauptfenster, wenn das Fenster ohne Verlassen schloss oder die App während des Operations Mode beendet wurde.
 */
import { bus } from '@/core/bus';
import { registry } from '@/core/registry-store';
import { flushSettings, getCustom, getSetting, getSharedSetting, isWindowLocal, OPS_WINDOW_LOCAL, setCustom, setSetting } from '@/core/settings';
import { arrangementOf, getCustomLayout, layersOf } from './arrange';
import { areasOf, hasMap, isOpsLayoutId, LAYOUTS, SNAPSHOT_KEYS, type OpsCity, type OpsLayoutId, type Prefs, type Snapshot, type SnapshotKey } from './layouts';

const SESSION_KEY = 'ops.session';

export interface OpsSession {
  v: 1;
  layout: OpsLayoutId;
  startedAt: number;
  /** Stand vor dem Start; nur gültige Einträge, fehlende werden beim Wiederherstellen übergangen */
  snapshot: Partial<Snapshot>;
}

/* ── Prüfen ───────────────────────────────────────────────────────────── */
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const CHECK: { [K in SnapshotKey]: (v: unknown) => boolean } = {
  'map.activeLayers': (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  'map.view': (v) => isObj(v) && ['lon', 'lat', 'zoom'].every((k) => typeof v[k] === 'number' && Number.isFinite(v[k])),
  'map.layerPanelOpen': (v) => typeof v === 'boolean',
  'news.feedFilter': (v) => isObj(v) && typeof v.scope === 'string' && typeof v.category === 'string',
  'tv.channel': (v) => typeof v === 'string',
  'cams.region': (v) => typeof v === 'string',
};

function sanitizeSession(raw: unknown): OpsSession | null {
  if (!isObj(raw) || !isOpsLayoutId(raw.layout) || !isObj(raw.snapshot)) return null;
  const snapshot: Partial<Record<SnapshotKey, unknown>> = {};
  for (const k of SNAPSHOT_KEYS) if (k in raw.snapshot && CHECK[k](raw.snapshot[k])) snapshot[k] = raw.snapshot[k];
  return { v: 1, layout: raw.layout, startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : Date.now(), snapshot: snapshot as Partial<Snapshot> };
}

export const getSession = (): OpsSession | null => sanitizeSession(getCustom<unknown>(SESSION_KEY, null));

/**
 * Aktueller Stand der Einstellungen, die ein Layout ändern kann und die das Operations-Fenster mit dem Hauptfenster teilt.
 * Fensterlokale (`OPS_WINDOW_LOCAL`) fehlen: Das Operations-Fenster ändert sie im Hauptfenster nicht, und ein Zurückspielen
 * nähme dort Änderungen des Nutzers während des Operations Mode zurück.
 */
export function takeSnapshot(): Partial<Snapshot> {
  const out: Partial<Record<SnapshotKey, unknown>> = {};
  for (const k of SNAPSHOT_KEYS) if (!OPS_WINDOW_LOCAL.includes(k)) out[k] = structuredClone(getSetting(k));
  return out as Partial<Snapshot>;
}

/**
 * Beginnt eine Sitzung oder setzt die laufende fort (nach Neuladen des Fensters). Der Schnappschuss entsteht nur beim Beginn,
 * sonst enthielte er schon die Werte des Operations Mode.
 */
export function beginSession(layout: OpsLayoutId): OpsSession {
  const now = getSession();
  if (now) return now;
  const s: OpsSession = { v: 1, layout, startedAt: Date.now(), snapshot: takeSnapshot() };
  setCustom(SESSION_KEY, s);
  return s;
}

/** Merkt das aktuelle Layout in der Sitzung (überlebt ein Neuladen des Fensters) */
export function setSessionLayout(layout: OpsLayoutId): void {
  const s = getSession();
  if (s && s.layout !== layout) setCustom(SESSION_KEY, { ...s, layout });
}

/** Stellt den Stand vor dem Start wieder her und beendet die Sitzung. false: Es lief keine. */
export async function restoreSession(): Promise<boolean> {
  const s = getSession();
  if (!s) return false;
  for (const k of SNAPSHOT_KEYS) {
    const v = s.snapshot[k];
    if (v !== undefined) setSetting(k, v as never);
  }
  setCustom(SESSION_KEY, null);
  await flushSettings();
  return true;
}

/* ── Layout anwenden (im Operations-Fenster) ──────────────────────────── */
/** Vorgaben nur für Bereiche, die im Layout wirklich stehen */
const PREF_AREAS: Record<keyof Prefs, string[]> = {
  'map.layerPanelOpen': ['map'],
  'news.feedFilter': ['panel:news-feed'],
  'tv.channel': ['panel:live-tv', 'main:tv'],
  'cams.region': ['panel:webcams'],
};

export interface Applied {
  /**
   * eingeschaltete Ebenen; null = Layout ohne Karte. Dann sind im Operations-Fenster (eigene Ebenenliste) nur noch eigene Daten
   * an, damit es ohne Karte nichts abruft; anderswo bleibt die Liste unverändert.
   */
  layers: string[] | null;
  /** Ebenen des Layouts, die es in diesem Build nicht gibt */
  missingLayers: string[];
  /** angesteuerter Ausschnitt; null = keine Karte */
  target: { lon: number; lat: number; zoom: number } | null;
}

/**
 * Setzt Ebenen, Panel-Vorgaben und Kartenausschnitt eines Layouts. Eigene Daten (Markierungen, Orte, Notizen) bleiben an,
 * im Operations-Fenster auch die, die im Hauptfenster an sind. Die Karte startet am Ziel (`map.view`) und rückt nach dem
 * Laden genau auf den Ausschnitt (`map:fitBounds`). Im Operations-Fenster gilt alles nur dort.
 */
export function applyLayout(id: OpsLayoutId, city: OpsCity): Applied {
  const def = LAYOUTS[id];
  const custom = getCustomLayout(id);
  const arrangement = arrangementOf(id, custom);
  const areas = areasOf(arrangement);
  const withMap = hasMap(arrangement);
  const wanted = layersOf(id, custom);
  let layers: string[] | null = null;
  let missingLayers: string[] = [];
  const windowLocal = isWindowLocal('map.activeLayers');
  const ownData = () => [...new Set([
    ...getSetting('map.activeLayers'),
    ...(windowLocal ? getSharedSetting('map.activeLayers') : []),
  ])].filter((l) => registry.layers.get(l)?.category === 'own');
  if (withMap && wanted) {
    missingLayers = wanted.filter((l) => !registry.layers.has(l));
    layers = [...new Set([...wanted.filter((l) => registry.layers.has(l)), ...ownData()])];
    setSetting('map.activeLayers', layers);
  } else if (!withMap && windowLocal) {
    setSetting('map.activeLayers', ownData());
  }
  const prefs = def.prefs({ tvChannel: getSetting('tv.channel'), tvHidden: getSetting('tv.hiddenChannels'), city });
  for (const [key, value] of Object.entries(prefs) as [keyof Prefs, Prefs[keyof Prefs]][]) {
    if (value !== undefined && PREF_AREAS[key].some((a) => areas.includes(a))) setSetting(key, value as never);
  }
  let target: Applied['target'] = null;
  if (withMap) {
    // Ein gespeicherter Ausschnitt gilt genau so; der Standard rückt nach dem Laden auf sein Gebiet (passt sich der Fläche an)
    const standard = custom?.view ? null : def.map?.(city) ?? null;
    const t = custom?.view ?? standard;
    if (t) {
      target = { lon: t.lon, lat: t.lat, zoom: t.zoom };
      setSetting('map.view', { lon: t.lon, lat: t.lat, zoom: t.zoom, bearing: 0, pitch: 0 });
      const bbox = standard?.bbox;
      if (bbox) bus.emit('map:fitBounds', { bbox, padding: 24 });
      else bus.emit('map:flyTo', { lon: t.lon, lat: t.lat, zoom: t.zoom });
    }
  }
  return { layers, missingLayers, target };
}
