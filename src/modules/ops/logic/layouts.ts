/**
 * Die neun Layouts des Operations Mode (Anforderung 30). Sie bestehen nur aus vorhandenen Bereichen: der Karte, registrierten
 * Panels, Seitenleisten der Kartenansichten und ganzen Ansichten. Neue Datenwege gibt es hier nicht.
 *
 * Bereichskennungen: `map` · `panel:<panel>` · `side:<ansicht>` (Seitenleiste einer Kartenansicht) · `main:<ansicht>` (ganze Ansicht).
 */
import { Building2, Cctv, FlaskConical, Flag, Globe2, Newspaper, Plane, Ship, Waves, type LucideIcon } from 'lucide-react';
import { registry } from '@/core/registry-store';
import type { NewsFeedFilterSetting, SettingsShape } from '@/core/settings';
import type { BBox, Bi } from '@/core/types';
import { CHANNELS } from '@/modules/tv/logic';

/* ── Kennungen ────────────────────────────────────────────────────────── */
export const OPS_LAYOUT_IDS = ['germany', 'global', 'north-germany', 'city', 'newsroom', 'research', 'camera-wall', 'aviation', 'maritime'] as const;
export type OpsLayoutId = (typeof OPS_LAYOUT_IDS)[number];
export const isOpsLayoutId = (v: unknown): v is OpsLayoutId => typeof v === 'string' && (OPS_LAYOUT_IDS as readonly string[]).includes(v);

/** Bereich eines Layouts */
export type AreaId = string;
export type AreaKind = 'map' | 'panel' | 'side' | 'main';
export type TickerId = 'ticker-de' | 'ticker-world';
export const TICKER_IDS: readonly TickerId[] = ['ticker-de', 'ticker-world'];
export const isTickerId = (v: unknown): v is TickerId => v === 'ticker-de' || v === 'ticker-world';

export interface OpsSlot { area: AreaId; share: number }
export interface OpsColumn { id: string; share: number; slots: OpsSlot[] }
export interface OpsArrangement { columns: OpsColumn[]; tickers: TickerId[] }

/** Höchstens so viele Spalten und Bereiche je Spalte: mehr ist auf einem Monitor nicht mehr lesbar. */
export const MAX_COLUMNS = 4;
export const MAX_SLOTS = 5;

export interface OpsCity { name: string; lat: number; lon: number }
export interface MapTarget { lon: number; lat: number; zoom: number; bbox?: BBox }

/* ── Geteilte Einstellungen, die ein Layout setzt und die beim Verlassen zurückkehren ── */
export const SNAPSHOT_KEYS = ['map.activeLayers', 'map.view', 'map.layerPanelOpen', 'news.feedFilter', 'tv.channel', 'cams.region'] as const;
export type SnapshotKey = (typeof SNAPSHOT_KEYS)[number];
export type Snapshot = { [K in SnapshotKey]: SettingsShape[K] };
type PrefKey = Exclude<SnapshotKey, 'map.activeLayers' | 'map.view'>;
export type Prefs = Partial<{ [K in PrefKey]: SettingsShape[K] }>;
export interface PrefContext {
  tvChannel: string; tvHidden: readonly string[];
  /** gewählte Stadt (`ops.city`); fehlt sie (z. B. nur zur Beschreibung des Layouts), belegt CITY nur die Region vor */
  city?: OpsCity;
}

export interface OpsLayoutDef extends Bi {
  id: OpsLayoutId;
  /** Name wie in Anforderung 30 */
  label: string;
  /** Kurzform für schmale Leisten */
  short: string;
  /** Alt + diese Ziffer wechselt im Operations Mode hierher */
  key: number;
  icon: LucideIcon;
  /** Inhalt laut Anforderung 30 */
  brief: Bi;
  arrangement: OpsArrangement;
  /** Kartenebenen. null: Das Layout hat keine Karte und lässt die Ebenen, wie sie sind. */
  layers: readonly string[] | null;
  /** Kartenausschnitt beim Öffnen; null ohne Karte */
  map: ((city: OpsCity) => MapTarget) | null;
  /** Ausschnitt in Worten */
  place: (city: OpsCity) => Bi;
  /** Vorgaben für Panels (geteilte Einstellungen) */
  prefs: (ctx: PrefContext) => Prefs;
}

/* ── Vorgaben ─────────────────────────────────────────────────────────── */
const feed = (scope: NewsFeedFilterSetting['scope'], category = 'all'): NewsFeedFilterSetting => ({ scope, category, important: false });

/** Bleibt der Sender in der gewünschten Gruppe, bleibt er; sonst der erste sichtbare, direkt abspielbare dieser Gruppe. */
function channelIn(group: 'de' | 'int', ctx: PrefContext): string | undefined {
  const now = CHANNELS.find((c) => c.id === ctx.tvChannel);
  if (now && now.group === group && !ctx.tvHidden.includes(now.id)) return undefined;
  return CHANNELS.find((c) => c.group === group && c.playback !== 'external' && !ctx.tvHidden.includes(c.id))?.id;
}
const withTv = (prefs: Prefs, channel: string | undefined): Prefs => (channel ? { ...prefs, 'tv.channel': channel } : prefs);
/** Auf einem Wandbildschirm bleibt das Ebenenmenü zu; es lässt sich jederzeit öffnen. */
const MAP_PREFS: Prefs = { 'map.layerPanelOpen': false };

const col = (id: string, share: number, ...slots: [AreaId, number][]): OpsColumn => ({ id, share, slots: slots.map(([area, s]) => ({ area, share: s })) });

const GERMANY_BOX: BBox = [5.6, 47.0, 15.3, 55.2];
const NORTH_BOX: BBox = [8.35, 53.35, 11.35, 55.05];

/* ── Die neun Layouts ─────────────────────────────────────────────────── */
export const LAYOUTS: Record<OpsLayoutId, OpsLayoutDef> = {
  germany: {
    id: 'germany', label: 'GERMANY', short: 'DE', key: 1, icon: Flag, de: 'Deutschland', en: 'Germany',
    brief: {
      de: 'Deutschlandkarte, regionale Nachrichten, Wetterwarnungen, deutsche Fernsehsender und öffentliche Webcams.',
      en: 'Map of Germany, regional news, weather warnings, German TV channels and public webcams.',
    },
    arrangement: { columns: [col('a', 62, ['map', 1]), col('b', 38, ['panel:live-tv', 34], ['panel:webcams', 33], ['panel:news-feed', 33])], tickers: ['ticker-de'] },
    layers: ['dwd-warnings', 'civil-warnings', 'flood-warnings-de', 'news-de', 'news-police', 'webcams', 'webcams-open'],
    map: () => ({ lon: 10.45, lat: 51.15, zoom: 5.6, bbox: GERMANY_BOX }),
    place: () => ({ de: 'Deutschland', en: 'Germany' }),
    prefs: (ctx) => withTv({ ...MAP_PREFS, 'news.feedFilter': feed('DE'), 'cams.region': 'de' }, channelIn('de', ctx)),
  },
  global: {
    id: 'global', label: 'GLOBAL', short: 'GLOBAL', key: 2, icon: Globe2, de: 'Weltlage', en: 'Global',
    brief: {
      de: 'Weltkarte, internationale Nachrichten, öffentliche Konfliktberichte und globale Ereignisse.',
      en: 'World map, international news, public conflict reports and global events.',
    },
    arrangement: { columns: [col('a', 64, ['map', 1]), col('b', 36, ['panel:news-feed', 45], ['side:conflict', 55])], tickers: ['ticker-world'] },
    layers: ['news-world', 'conflict-zones', 'conflict-regions', 'international-crises', 'earthquakes', 'disasters', 'tropical-cyclones'],
    map: () => ({ lon: 18, lat: 24, zoom: 1.75 }),
    place: () => ({ de: 'Welt', en: 'World' }),
    prefs: () => ({ ...MAP_PREFS, 'news.feedFilter': feed('WORLD') }),
  },
  'north-germany': {
    id: 'north-germany', label: 'NORTH GERMANY', short: 'NORTH', key: 3, icon: Waves, de: 'Norddeutschland', en: 'Northern Germany',
    brief: {
      de: 'Flensburger Förde, Kiel, Hamburg, maritime Informationen, ziviler Flugverkehr, regionale Nachrichten, Wetter und Hafen-Webcams.',
      en: 'Flensburg Fjord, Kiel, Hamburg, maritime information, civil air traffic, regional news, weather and harbour webcams.',
    },
    arrangement: {
      // 50/25/25: bei 1920 px rund 480 px je Seitenspalte statt 400 (Webcams, Nachrichten, Luftfahrt, Häfen)
      columns: [col('a', 50, ['map', 1]), col('b', 25, ['panel:webcams', 55], ['panel:news-feed', 45]), col('c', 25, ['panel:aviation-stats', 50], ['panel:ports', 50])],
      tickers: ['ticker-de'],
    },
    layers: ['aviation-live', 'airports', 'maritime-ports', 'maritime-weather', 'dwd-warnings', 'news-de', 'news-police', 'webcams', 'webcams-open'],
    map: () => ({ lon: 9.85, lat: 54.2, zoom: 7.6, bbox: NORTH_BOX }),
    place: () => ({ de: 'Flensburger Förde, Kiel, Hamburg', en: 'Flensburg Fjord, Kiel, Hamburg' }),
    prefs: () => ({ ...MAP_PREFS, 'news.feedFilter': feed('DE', 'schleswig-holstein'), 'cams.region': 'de' }),
  },
  city: {
    id: 'city', label: 'CITY', short: 'CITY', key: 4, icon: Building2, de: 'Stadt', en: 'City',
    brief: {
      de: 'Ausgewählte Stadt mit öffentlichen Einrichtungen, Webcams, Wetter, lokalen Nachrichten und Umgebungssuche.',
      en: 'Selected city with public facilities, webcams, weather, local news and nearby search.',
    },
    arrangement: { columns: [col('a', 60, ['map', 1]), col('b', 40, ['panel:webcams', 34], ['panel:address', 36], ['panel:news-feed', 30])], tickers: ['ticker-de'] },
    layers: ['de-facilities', 'webcams', 'webcams-open', 'dwd-warnings', 'dwd-radar', 'news-de', 'news-police'],
    map: (city) => ({ lon: city.lon, lat: city.lat, zoom: 13.2 }),
    place: (city) => ({ de: city.name, en: city.name }),
    // Webcams mit der gewählten Stadt vorbelegen: `cams.region` ist Region und Stadt (`de:Berlin`, src/modules/webcams/filters.ts)
    prefs: (ctx) => ({ ...MAP_PREFS, 'news.feedFilter': feed('DE'), 'cams.region': ctx.city?.name.trim() ? `de:${ctx.city.name.trim()}` : 'de' }),
  },
  newsroom: {
    id: 'newsroom', label: 'NEWSROOM', short: 'NEWS', key: 5, icon: Newspaper, de: 'Newsroom', en: 'Newsroom',
    brief: {
      de: 'Großer Live-TV-Player, mehrere Nachrichtenfeeds, Breaking News und beide Nachrichtenticker.',
      en: 'Large live TV player, several news feeds, breaking news and both news tickers.',
    },
    arrangement: { columns: [col('a', 58, ['panel:live-tv', 64], ['panel:news-feed', 36]), col('b', 42, ['main:news', 1])], tickers: ['ticker-de', 'ticker-world'] },
    layers: null, map: null,
    place: () => ({ de: 'ohne Karte', en: 'no map' }),
    prefs: () => ({}),
  },
  research: {
    id: 'research', label: 'RESEARCH', short: 'RESEARCH', key: 6, icon: FlaskConical, de: 'Recherche', en: 'Research',
    brief: {
      de: 'Beziehungsgraph, Dokumentenansicht, Rechercheakte und Claude-Assistent.',
      en: 'Relationship graph, document view, research file and Claude assistant.',
    },
    arrangement: { columns: [col('a', 54, ['main:graph', 58], ['main:documents', 42]), col('b', 46, ['panel:case', 42], ['panel:ai', 58])], tickers: [] },
    layers: null, map: null,
    place: () => ({ de: 'ohne Karte', en: 'no map' }),
    prefs: () => ({}),
  },
  'camera-wall': {
    id: 'camera-wall', label: 'CAMERA WALL', short: 'CAMS', key: 7, icon: Cctv, de: 'Kamerawand', en: 'Camera wall',
    brief: {
      de: 'Mehrere ausgewählte und freigegebene Kameraansichten.',
      en: 'Several selected and approved camera views.',
    },
    arrangement: { columns: [col('a', 1, ['panel:camera-wall', 1])], tickers: [] },
    layers: null, map: null,
    place: () => ({ de: 'ohne Karte', en: 'no map' }),
    prefs: () => ({}),
  },
  aviation: {
    id: 'aviation', label: 'AVIATION', short: 'AIR', key: 8, icon: Plane, de: 'Luftfahrt', en: 'Aviation',
    brief: {
      de: 'Ziviler Flugverkehr, Luftverkehrsstatistiken, Flughäfen und Wetter.',
      en: 'Civil air traffic, air traffic statistics, airports and weather.',
    },
    arrangement: { columns: [col('a', 64, ['map', 1]), col('b', 36, ['side:aviation', 62], ['panel:aviation-stats', 38])], tickers: [] },
    layers: ['aviation-live', 'airports', 'airfields', 'aviation-weather'],
    map: () => ({ lon: 10.0, lat: 53.75, zoom: 7.3, bbox: [8.4, 52.9, 11.6, 54.9] }),
    place: () => ({ de: 'Hamburg und Schleswig-Holstein', en: 'Hamburg and Schleswig-Holstein' }),
    prefs: () => MAP_PREFS,
  },
  maritime: {
    id: 'maritime', label: 'MARITIME', short: 'SEA', key: 9, icon: Ship, de: 'Schifffahrt', en: 'Maritime',
    brief: {
      de: 'Ziviler Schiffsverkehr, Hafeninformationen und maritime Wetterdaten.',
      en: 'Civil shipping, port information and maritime weather data.',
    },
    arrangement: { columns: [col('a', 64, ['map', 1]), col('b', 36, ['side:maritime', 64], ['panel:ports', 36])], tickers: [] },
    layers: ['maritime-live', 'maritime-ports', 'maritime-weather', 'maritime-density-annual'],
    map: () => ({ lon: 15.5, lat: 57.4, zoom: 4.6, bbox: [3.0, 53.2, 30.5, 61.2] }),
    place: () => ({ de: 'Nordsee und Ostsee bis zum Finnischen Meerbusen', en: 'North Sea and Baltic to the Gulf of Finland' }),
    prefs: () => MAP_PREFS,
  },
};

export const LAYOUT_LIST: readonly OpsLayoutDef[] = OPS_LAYOUT_IDS.map((id) => LAYOUTS[id]);
export const layoutByKey = (key: number): OpsLayoutDef | undefined => LAYOUT_LIST.find((l) => l.key === key);

/* ── Bereiche ─────────────────────────────────────────────────────────── */
/** Zerlegt eine Bereichskennung. null bei unbekannter Art. */
export function parseArea(id: AreaId): { kind: AreaKind; ref: string } | null {
  if (id === 'map') return { kind: 'map', ref: 'map' };
  const at = id.indexOf(':');
  if (at < 1) return null;
  const kind = id.slice(0, at);
  const ref = id.slice(at + 1);
  if (!ref || (kind !== 'panel' && kind !== 'side' && kind !== 'main')) return null;
  return { kind, ref };
}

export interface AreaInfo extends Bi {
  id: AreaId;
  kind: AreaKind;
  ref: string;
  /** In diesem Build registriert und darstellbar */
  available: boolean;
  icon: LucideIcon | null;
}

const KIND_NAME: Record<AreaKind, Bi> = {
  map: { de: 'Karte', en: 'Map' },
  panel: { de: 'Panel', en: 'Panel' },
  side: { de: 'Seitenleiste', en: 'Sidebar' },
  main: { de: 'Ansicht', en: 'View' },
};
export const kindName = (k: AreaKind): Bi => KIND_NAME[k];

/** Ansichten, die nicht als Bereich taugen: der Operations Mode selbst und Kennungen ohne eigene Fläche */
const NOT_AREA = new Set(['ops', 'global', 'map']);

/** Name, Symbol und Verfügbarkeit eines Bereichs aus der Registry */
export function areaInfo(id: AreaId): AreaInfo {
  const p = parseArea(id);
  if (!p) return { id, kind: 'panel', ref: id, de: id, en: id, available: false, icon: null };
  if (p.kind === 'map') {
    const view = registry.views.get('map');
    return { id, ...p, de: 'Karte', en: 'Map', available: !!view?.Main, icon: view?.icon ?? null };
  }
  if (p.kind === 'panel') {
    const panel = registry.panels.get(p.ref);
    const ticker = isTickerId(p.ref);
    return { id, ...p, de: panel?.de ?? p.ref, en: panel?.en ?? p.ref, available: !!panel && !ticker, icon: panel?.icon ?? null };
  }
  const view = registry.views.get(p.ref);
  const ok = !!view && !NOT_AREA.has(p.ref) && (p.kind === 'side' ? view.layout === 'map' && !!view.Side : view.layout === 'full' && !!view.Main);
  const suffix = p.kind === 'side' ? { de: ' · Seitenleiste', en: ' · sidebar' } : { de: '', en: '' };
  return { id, ...p, de: `${view?.de ?? p.ref}${suffix.de}`, en: `${view?.en ?? p.ref}${suffix.en}`, available: ok, icon: view?.icon ?? null };
}

/** Alle Bereiche, die sich in diesem Build einem Layout hinzufügen lassen */
export function areaCatalog(): AreaInfo[] {
  const ids: AreaId[] = ['map'];
  for (const p of registry.panels.values()) if (!isTickerId(p.id)) ids.push(`panel:${p.id}`);
  for (const v of registry.views.values()) {
    if (NOT_AREA.has(v.id)) continue;
    if (v.layout === 'map' && v.Side) ids.push(`side:${v.id}`);
    if (v.layout === 'full' && v.Main) ids.push(`main:${v.id}`);
  }
  return ids.map(areaInfo).filter((a) => a.available);
}

/** Alle Bereiche eines Layouts in Lesereihenfolge */
export const areasOf = (a: OpsArrangement): AreaId[] => a.columns.flatMap((c) => c.slots.map((s) => s.area));
export const hasMap = (a: OpsArrangement) => a.columns.some((c) => c.slots.some((s) => s.area === 'map'));
