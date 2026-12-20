import { create } from 'zustand';
import { beforeClose } from './close-guard';
import { rpc, type RpcOptions } from './rpc';
import { keepUnsaved, sameJson, takeUnsaved } from './unsaved';

export type MapMode = 'tactical' | 'streets' | 'standard' | 'satellite' | 'terrain' | 'topographic';
export interface ModelPrice { in: number; out: number; cacheRead?: number; cacheWrite?: number }
/** Filter des Panels „Intelligence Feed“ */
export interface NewsFeedFilterSetting { scope: 'all' | 'DE' | 'WORLD'; category: string; important: boolean }
/** Spalte im Newsroom */
export interface NewsColumnSetting { id: string; scope?: 'DE' | 'WORLD'; category?: string }

/**
 * Alle Einstellungen mit Standardwert. Modulspezifische Schlüssel mit Präfix „modul.name" hier ergänzen. Ein Schlüssel, den ein
 * Modul schon über `getCustom`/`useCustom` liest, bekommt hier genau dessen Rückfallwert: Der Eintrag hier hat Vorrang.
 */
export const DEFAULTS = {
  'general.language': 'de' as 'de' | 'en',
  'general.startView': 'global',
  'general.firstRunDone': false,
  'general.restoreSession': true,

  'appearance.theme': 'gotham' as 'gotham' | 'graphite' | 'midnight' | 'contrast',
  'appearance.fontSize': 13,
  'appearance.density': 'compact' as 'compact' | 'normal' | 'comfortable',
  'appearance.scale': 1,
  'appearance.animations': true,

  'workspace.active': 'default',

  'map.mode': 'tactical' as MapMode,
  'map.globe': false,
  'map.buildings3d': false,
  'map.graticule': true,
  'map.labels': true,
  'map.view': { lon: 10.4, lat: 51.2, zoom: 4.7, bearing: 0, pitch: 0 },
  'map.activeLayers': [] as string[],
  'map.layerFavorites': [] as string[],
  'map.collapsedCategories': [] as string[],
  'map.layersInitialised': false,
  'map.layerPanelOpen': true,
  'map.layerOpacity': {} as Record<string, number>,
  'map.clustering': true,
  'map.units': 'metric' as 'metric' | 'nautical' | 'imperial',
  'map.providers': {} as Partial<Record<MapMode, string>>,
  'map.playbackSpeed': 1,
  'map.heatLayers': [] as string[], // Ebenen als Heatmap (map/logic/engine.ts)

  'news.tickerSpeed': 60,
  'news.tickerEnabledDe': true,
  'news.tickerEnabledWorld': true,
  'news.disabledFeeds': [] as string[],
  'news.customFeeds': [] as unknown[],
  'news.refreshSec': 180,
  'news.hiddenCategories': [] as string[],
  'news.highlightBreaking': true,
  'news.feedFilter': { scope: 'all', category: 'all', important: false } as NewsFeedFilterSetting,
  'news.columns': [
    { id: 'de', scope: 'DE' },
    { id: 'de-sh', scope: 'DE', category: 'schleswig-holstein' },
    { id: 'de-police', scope: 'DE', category: 'police' },
    { id: 'world', scope: 'WORLD' },
    { id: 'world-conflict', scope: 'WORLD', category: 'conflict' },
  ] as NewsColumnSetting[],

  'tv.channel': '',
  'tv.favorites': [] as string[],
  'tv.volume': 0.5,
  'tv.muted': true,
  'tv.autoplay': true,
  'tv.quality': 'auto',
  'tv.hiddenChannels': [] as string[],
  'radio.startMuted': false, // Weltradio: Ton erst nach Klick; stumm starten nur auf Wunsch
  'discord.presence': false, // Discord-Status „Palantir GOTHAM“ mit Logo über die lokale Discord-Schnittstelle; ohne Inhalte; standardmäßig aus (OPSEC, Entscheidung 19.12.)

  'cams.autoRefresh': true,
  'cams.maxConcurrent': 9,
  'cams.region': 'de',
  'cams.refreshSec': 60,
  'cams.wallLayout': 4 as 1 | 2 | 4 | 6 | 9 | 16,
  'cams.activeWall': '',
  'cams.wallSlots': [] as (string | null)[], // Kamera je Platz der Kamerawand
  'cams.panelMode': 'grid' as 'grid' | 'live',
  'cams.table': {} as Record<string, unknown>, // Spalten und Sortierung der Kameratabelle (TableLayout aus src/ui)

  'aviation.mode': 'balanced' as 'eco' | 'balanced' | 'live' | 'high' | 'custom',
  'aviation.customSec': 60,
  'aviation.provider': 'adsblol',
  'aviation.dailyBudget': 500,
  'aviation.interpolate': true,
  'aviation.labels': true,
  'aviation.showGround': false,
  'aviation.typeFilter': [] as string[],
  'aviation.retentionHours': 24,

  'maritime.mode': 'native' as 'native' | 'embed',
  'maritime.refreshSec': 60,
  'maritime.retentionHours': 24,
  'maritime.provider': 'digitraffic',
  'maritime.categories': [] as string[],
  'maritime.embedRegion': '',

  'ai.enabled': true,
  'ai.model.fast': '',
  'ai.model.standard': '',
  'ai.model.deep': '',
  'ai.budgetDailyUsd': 2,
  'ai.budgetMonthlyUsd': 20,
  'ai.confirmBeforeSend': true,
  'ai.offline': false,
  'ai.defaultMode': 'standard' as 'fast' | 'standard' | 'deep',
  'ai.background': false, // kostenpflichtige Hintergrundanalysen nur nach Aktivierung
  'ai.promptCaching': true,
  'ai.prices': {} as Record<string, ModelPrice>,
  'ai.allowUnknownPrice': false, // Modelle ohne bekannten Preis nur nach ausdrücklicher Freigabe
  'ai.strictTools': true,
  'ai.maxToolRounds': 6,
  'ai.maxRetries': 3,
  'ai.budgetDailyTokens': 200000,
  'ai.budgetMonthlyTokens': 2000000,
  'ai.modelList': { at: 0, models: [] } as { at: number; models: unknown[] },
  'ai.webSearch.maxUses': 5, // Websuchen je Anfrage, nur wenn der Nutzer die Websuche für die Anfrage freigibt
  'ai.webSearch.blockedDomains': [] as string[],
  'ai.webSearch.usdPerSearch': null as number | null, // null: Preis aus der Preistabelle

  'notifications.desktop': true,
  'notifications.minPriority': 'normal',
  'notifications.breakingNews': false,
  'notifications.watchlists': true,

  'privacy.eventsDays': 90,
  'privacy.newsDays': 60,
  'privacy.logDays': 14,
  'privacy.searchHistory': true,
  'privacy.embedConsent': {} as Record<string, boolean>, // Zustimmung je eingebettetem Drittanbieter

  'backup.auto': false,
  'backup.intervalDays': 7,
  'backup.keep': 5,
  'backup.lastAt': 0,

  'search.fuzzy': true,
  'search.aiExpansion': false,

  'graph.layout': 'force',
  'graph.includeProposed': true,

  'documents.ocr': true,
  'documents.ocrLanguages': ['deu', 'eng'] as string[],

  'address.radiusM': 1000,
  'address.categories': [] as string[],

  'economy.favorites': [] as string[],

  'hotspots.baselineDays': 14,

  'reports.format': 'pdf',
  'reports.author': '',

  'performance.maxMarkers': 10000,
  'performance.pauseHidden': true,
  'performance.reducedRefresh': false,

  'shortcuts.overrides': {} as Record<string, string>,

  'cv.enabled': true,
  'cv.fps': 4,
  'cv.confidence': 0.45,
  // Leere Liste = alle zehn Klassen. „Zug" ist ab Werk aus: Auf Straßenkameras meldete das Modell Züge auf leerer Straße (Entscheidung des Nutzers, 18.12.).
  'cv.classes': ['person', 'car', 'truck', 'bus', 'motorcycle', 'bicycle', 'ship', 'aircraft', 'animal'] as string[],
  'cv.resolution': 640,
  'cv.showBoxes': true,
  'cv.showStats': true,
  'cv.backend': 'auto' as 'auto' | 'webgpu' | 'wasm',
  'cv.adaptive': true, // Bildrate bei Last dynamisch senken
  // Quellen, deren Bedingungen Analyse nicht allgemein erlauben, für die der Nutzer aber eine eigene Erlaubnis des Anbieters eingeholt hat.
  // Laut Nutzer am 19.12.2026 für Windy, foto-webcam.eu, YouTube, SkylineWebcams (schriftlich, nicht-kommerziell) sowie livespotting,
  // ipcamlive, feratel und wetter.com (Privatprojekt) eingeholt (Entscheidung des Nutzers); jederzeit in den Einstellungen widerrufbar.
  'cv.analysisGrants': ['windy', 'foto-webcam', 'youtube', 'skylinewebcams', 'livespotting', 'ipcamlive', 'feratel', 'wettercom'] as string[],
  // Angezeigte Quellen der Einstellung „Quellen mit eigener Erlaubnis“, auch ausgeschaltete (U21). null = die Standardliste
  // `cv.analysisGrants` oben; wirksam ist immer nur `cv.analysisGrants`.
  'cv.analysisGrantList': null as string[] | null,
  // Tag der Eintragung (ms seit 1970) je nachträglich hinzugefügter Quelle; die Standardquellen tragen den 19.12.2026.
  // null schreibt die Einstellungsseite beim Zurücksetzen (gleichbedeutend mit leer).
  'cv.analysisGrantDates': {} as Record<string, number> | null,
  'cv.showTracks': true, // Bewegungsspuren über Livebildern (U21); reine Anzeige, nichts wird gespeichert

  'gdelt.windowHours': 6, // Zeitfenster der GDELT-Abfragen, die Quelle begrenzt auf 1 bis 48
  'protests.announceDays': 14, // angekündigte Versammlungen so viele Tage voraus, die Logik begrenzt auf 1 bis 60

  'ops.layout': 'germany',
  'ops.monitor': null as number | null,
  'ops.city': { name: 'Berlin', lat: 52.52, lon: 13.405 },
  'ops.customLayouts': {} as Record<string, unknown>,
};

export type SettingsShape = typeof DEFAULTS;
export type SettingKey = keyof SettingsShape;

interface SettingsState {
  values: SettingsShape;
  loaded: boolean;
  load(): Promise<void>;
  set<K extends SettingKey>(key: K, value: SettingsShape[K]): void;
  reset(key: SettingKey): void;
}

const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('gotham-settings');
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const pending = new Map<string, unknown>();

/* ── Fensterlokale Einstellungen ──────────────────────────────────────── */
/** Schlüssel, die nur in diesem Fenster gelten */
const local = new Set<string>();
/** davon schon mit eigenem Wert (sonst übernimmt `load()` den geteilten Stand als Startwert) */
const ownValue = new Set<string>();
/** letzter geteilter Stand lokaler Schlüssel (gespeichert oder aus einem anderen Fenster) */
const shared = new Map<string, unknown>();
const LOCAL_STORE = 'gotham.window-local:';

/** Gleicher Grundtyp wie der Standard; sonst gilt der Wert als beschädigt */
function fits(key: string, value: unknown): boolean {
  const standard = (DEFAULTS as Record<string, unknown>)[key];
  return standard == null || (value != null && typeof standard === typeof value && Array.isArray(standard) === Array.isArray(value));
}
function readLocal(key: string): { value: unknown } | null {
  try {
    const raw = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(LOCAL_STORE + key);
    if (raw == null) return null;
    const value: unknown = JSON.parse(raw);
    return fits(key, value) ? { value } : null;
  } catch {
    return null; // beschädigt oder nicht verfügbar: Startwert
  }
}
function writeLocal(key: string, value: unknown) {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(LOCAL_STORE + key, JSON.stringify(value));
  } catch (e) {
    console.error('Fensterlokale Einstellung nicht gemerkt', key, e); // gilt weiter, nur ein Neuladen vergisst sie
  }
}

/** Schreibvorgänge, deren Antwort noch aussteht (beim Entladen: vielleicht nie angekommen) */
const sending = new Map<string, unknown>();

async function write(key: string, opts?: RpcOptions) {
  timers.delete(key);
  if (!pending.has(key)) return;
  const value = pending.get(key);
  pending.delete(key);
  sending.set(key, value);
  try {
    if (opts) await rpc('settings.set', { key, value }, opts);
    else await rpc('settings.set', { key, value });
  } catch (e) {
    console.error('Einstellung nicht gespeichert', key, e);
  } finally {
    if (sending.get(key) === value) sending.delete(key);
  }
}

/**
 * Offene Schreibvorgänge sofort ausführen (Fenster wird geschlossen oder verborgen). `keepalive`: Die Anfragen sollen das
 * Entladen der Seite überdauern (nur im Browser wirksam, siehe `rpc`).
 */
export const flushSettings = (opts?: RpcOptions) =>
  Promise.all([...timers].map(([key, timer]) => { clearTimeout(timer); return write(key, opts); }));

/* ── Neuladen kurz nach einer Änderung (FIX4) ─────────────────────────── */
const UNSAVED = 'settings';
/** Merkt sich beim Entladen, was noch nicht sicher gespeichert ist (wartend oder unterwegs); siehe `unsaved.ts`. */
function keepUnsavedSettings() {
  const values = Object.fromEntries([...sending, ...pending]); // wartend ist neuer als unterwegs
  keepUnsaved(UNSAVED, Object.keys(values).length ? values : null);
}
let unsavedChecked = false;
/**
 * Beim ersten Laden: Werte, die vor dem Neuladen dieses Fensters nicht mehr gespeichert wurden. Nur, was der Kern noch nicht
 * hat (sonst kam der Schreibvorgang doch an) und was dieses Fenster nicht selbst gerade schreibt; fensterlokale Schlüssel nie.
 */
function unsavedBeforeReload(stored: Record<string, unknown>): [string, unknown][] {
  if (unsavedChecked) return [];
  unsavedChecked = true;
  const values = takeUnsaved<Record<string, unknown>>(UNSAVED);
  if (!values || typeof values !== 'object') return [];
  return Object.entries(values).filter(([key, value]) =>
    !local.has(key) && !pending.has(key) && !sending.has(key) && fits(key, value) && !sameJson(stored[key], value));
}

export const useSettings = create<SettingsState>((set, get) => ({
  values: { ...DEFAULTS },
  loaded: false,
  async load() {
    const stored = await rpc('settings.all', {});
    // Werte mit falschem Grundtyp (beschädigt oder aus alter Version) fallen auf den Standard zurück
    const valid = Object.entries(stored).filter(([key, value]) => fits(key, value));
    // vor dem Neuladen geändert, aber nicht mehr gespeichert: gilt und wird jetzt einmal geschrieben
    const replay = unsavedBeforeReload(stored);
    const values = { ...DEFAULTS, ...Object.fromEntries(valid), ...Object.fromEntries(replay), ...Object.fromEntries(pending) } as Record<string, unknown>;
    // Fensterlokale Schlüssel: der gespeicherte Wert ist der geteilte Stand; ohne eigenen Wert ist er der Startwert
    for (const key of local) {
      shared.set(key, values[key]);
      if (ownValue.has(key)) values[key] = (get().values as Record<string, unknown>)[key];
      else { ownValue.add(key); writeLocal(key, values[key]); }
    }
    set({ values: values as SettingsShape, loaded: true });
    for (const [key, value] of replay) {
      channel?.postMessage({ key, value }); // andere offene Fenster kennen den Wert noch nicht
      pending.set(key, value);
      void write(key);
    }
  },
  set(key, value) {
    if (Object.is(get().values[key], value)) return;
    set({ values: { ...get().values, [key]: value } });
    if (local.has(key)) {
      // gilt nur hier: weder speichern noch an andere Fenster senden; ein Neuladen des Fensters behält ihn
      ownValue.add(key);
      writeLocal(key, value);
      return;
    }
    channel?.postMessage({ key, value });
    pending.set(key, value);
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => void write(key), 400));
  },
  reset(key) { get().set(key, DEFAULTS[key] as never); },
}));

// Andere Fenster derselben Anwendung synchron halten; fensterlokale Schlüssel nehmen nur den geteilten Stand zur Kenntnis
if (channel) {
  channel.onmessage = (e) => {
    const { key, value } = (e.data ?? {}) as { key?: unknown; value?: unknown };
    if (typeof key !== 'string') return;
    if (local.has(key)) { shared.set(key, value); return; }
    useSettings.setState((s) => ({ values: { ...s.values, [key]: value } }));
  };
}
if (typeof window !== 'undefined') {
  // Neuladen oder Schließen: erst synchron merken, dann senden. Kommt der Schreibvorgang nicht an (IPC im Desktop-Fenster,
  // zu groß für keepalive), trägt ihn der nächste Start dieses Fensters nach; kam er an, schreibt der Start nichts.
  window.addEventListener('pagehide', () => { keepUnsavedSettings(); void flushSettings({ keepalive: true }); });
  // Verborgen (minimiert, anderer Tab, oft auch vor dem Schließen): gleich speichern statt nach der Wartezeit
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void flushSettings({ keepalive: true }); });
  // Desktop-Fenster: Die Hülle schließt erst, wenn das hier fertig ist (close-guard.ts, FIX5)
  beforeClose(() => flushSettings());
}

export const useSetting = <K extends SettingKey>(key: K) => useSettings((s) => s.values[key]) as SettingsShape[K];
export const getSetting = <K extends SettingKey>(key: K) => useSettings.getState().values[key] as SettingsShape[K];
export const setSetting = <K extends SettingKey>(key: K, value: SettingsShape[K]) => useSettings.getState().set(key, value);

/** `?window=` dieses Fensters; null im Hauptfenster */
export function windowTarget(): string | null {
  if (typeof location === 'undefined') return null;
  try {
    return new URLSearchParams(location.search).get('window');
  } catch {
    return null;
  }
}
/** Operations-Fenster: `?window=ops` oder `?window=ops:<layout>` */
export const isOpsWindowTarget = (target: string | null | undefined): boolean => !!target && (target === 'ops' || target.startsWith('ops:'));

/**
 * Im Operations-Fenster gelten diese Einstellungen nur für das Fenster selbst (Wunsch U11): Ebenenliste, Kartenausschnitt
 * und die Panel-Vorgaben eines Layouts. Dort werden sie weder gespeichert noch an andere Fenster gesendet, Änderungen anderer
 * Fenster kommen nicht an, ein Neuladen des Fensters behält sie (sessionStorage). Das Hauptfenster bleibt so, wie es ist.
 * Alle übrigen Einstellungen teilen sich die Fenster wie bisher.
 */
export const OPS_WINDOW_LOCAL: readonly SettingKey[] = ['map.activeLayers', 'map.view', 'map.layerPanelOpen', 'news.feedFilter', 'tv.channel', 'cams.region'];
/**
 * Startwerte im Operations-Fenster, wo es den Stand des Hauptfensters nicht übernimmt: Die Ebenen bestimmt das Layout.
 * Sonst lüde das Fenster beim Start zuerst alle Ebenen des Hauptfensters ein zweites Mal.
 */
const OPS_WINDOW_START: Partial<SettingsShape> = { 'map.activeLayers': [] };

/**
 * Macht Einstellungen in diesem Fenster lokal (siehe `OPS_WINDOW_LOCAL`). Startwert: was sich das Fenster vor einem Neuladen
 * gemerkt hat, sonst `start`, sonst der geteilte Stand beim Laden. Im Operations-Fenster geschieht das beim Import von selbst.
 */
export function localizeSettings(keys: readonly SettingKey[], start: Partial<SettingsShape> = {}): void {
  const current = useSettings.getState().values as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const key of keys) {
    if (local.has(key)) continue;
    local.add(key);
    shared.set(key, current[key]);
    const remembered = readLocal(key);
    if (remembered) patch[key] = remembered.value;
    else if (key in start) patch[key] = (start as Record<string, unknown>)[key];
    else continue;
    ownValue.add(key);
  }
  if (Object.keys(patch).length) useSettings.setState((s) => ({ values: { ...s.values, ...patch } }));
}

/** Gilt diese Einstellung nur in diesem Fenster? */
export const isWindowLocal = (key: SettingKey): boolean => local.has(key);

/** Geteilter Stand einer Einstellung, auch wenn sie in diesem Fenster lokal ist (z. B. die Ebenen des Hauptfensters) */
export function getSharedSetting<K extends SettingKey>(key: K): SettingsShape[K] {
  return (local.has(key) ? (shared.has(key) ? shared.get(key) : DEFAULTS[key]) : getSetting(key)) as SettingsShape[K];
}

/** Hebt fensterlokale Einstellungen wieder auf; die Werte gehen auf den geteilten Stand zurück. Für Tests. */
export function clearWindowLocal(): void {
  const patch: Record<string, unknown> = {};
  for (const key of local) {
    patch[key] = shared.has(key) ? shared.get(key) : (DEFAULTS as Record<string, unknown>)[key];
    try { if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(LOCAL_STORE + key); } catch { /* nicht verfügbar */ }
  }
  local.clear();
  ownValue.clear();
  shared.clear();
  if (Object.keys(patch).length) useSettings.setState((s) => ({ values: { ...s.values, ...patch } }));
}

if (isOpsWindowTarget(windowTarget())) localizeSettings(OPS_WINDOW_LOCAL, OPS_WINDOW_START);

/**
 * Freie Schlüssel für modulinterne Werte, die keine eigene Zeile in DEFAULTS brauchen ("modul.name").
 * `fallback` muss bei Objekten und Arrays eine Konstante auf Modulebene sein, sonst rendert die Komponente endlos.
 */
export const useCustom = <T>(key: string, fallback: T): T =>
  useSettings((s) => ((s.values as Record<string, unknown>)[key] as T | undefined) ?? fallback);
export const getCustom = <T>(key: string, fallback: T): T =>
  ((useSettings.getState().values as Record<string, unknown>)[key] as T | undefined) ?? fallback;
export const setCustom = <T>(key: string, value: T): void => useSettings.getState().set(key as SettingKey, value as never);
