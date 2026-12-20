import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';

export type BBox = [west: number, south: number, east: number, north: number];
export type Severity = 0 | 1 | 2 | 3 | 4; // 0 neutral, 1 Info, 2 erhöht, 3 hoch, 4 kritisch
export interface Bi { de: string; en: string }

/** Einheitliches Geo-Objekt aller Kartenebenen. */
export interface GeoItem {
  id: string;                  // stabil: `${sourceId}:${nativeId}`
  layerId: string;
  lat: number; lon: number;    // bei Flächen/Linien ein repräsentativer Punkt
  geometry?: GeoJSON.Geometry; // nur für Linien/Flächen
  title: string;
  summary?: string;
  severity?: Severity;
  status?: string;
  category?: string;           // Untertyp, steuert Icon und Filter
  eventTime?: number; publishedAt?: number; fetchedAt: number;
  country?: string;            // ISO-3166 alpha-2
  region?: string;
  url?: string;
  sourceId: string; sourceName: string;
  color?: string;              // überschreibt die Ebenenfarbe
  value?: number; unit?: string; // Messwert für Beschriftung/Heatmap
  props?: Record<string, unknown>; // Rohfelder für den Inspector
  /**
   * Quellenübergreifender Schlüssel desselben Vorgangs (z. B. eine amtliche Ereignisnummer). Zwischen Ebenen, die per
   * `LayerDef.relatedTo` verbunden sind, zählt ein gleicher Schlüssel als derselbe Datensatz. Nur setzen, wenn er sicher ist.
   */
  dedupeKey?: string;
  groupKey?: string;           // fasst Meldungen zusammen (z. B. Konfliktkennung), landet in events.group_key
}

export type LayerCategory =
  | 'geopolitics' | 'security' | 'aviation' | 'maritime' | 'nature' | 'infrastructure' | 'germany' | 'own';

export type LayerIcon =
  | 'dot' | 'square' | 'diamond' | 'triangle' | 'ring' | 'cross' | 'megaphone' | 'flame' | 'wave' | 'wind' | 'bolt'
  | 'shield' | 'camera' | 'plane' | 'ship' | 'anchor' | 'building' | 'warning' | 'radiation' | 'volcano' | 'quake'
  | 'train' | 'road' | 'pin' | 'people' | 'document' | 'jet' | 'drone' | 'airbase' | 'radio';

export interface RasterSpec {
  tiles: string[]; tileSize?: number; minzoom?: number; maxzoom?: number;
  attribution: string; opacity?: number; bounds?: BBox;
}

export interface LayerContext { bbox: BBox; zoom: number; from: number; to: number; live: boolean; signal: AbortSignal }

export interface LayerDef extends Bi {
  id: string;
  category: LayerCategory;
  order?: number;
  /**
   * point: Symbole mit Clustering · area: Flächen/Linien (geometry) · heat: Heatmap aus value ·
   * raster: Kacheln · custom: eigenes Modul zeichnet
   */
  render: 'point' | 'area' | 'heat' | 'raster' | 'custom';
  icon?: LayerIcon;
  color: string;               // CSS-Variable oder Hex aus der Palette
  cluster?: boolean;           // Standard: true bei point
  label?: boolean;             // Titel ab mittlerem Zoom beschriften
  sourceIds: string[];
  /** Für einstellbare Intervalle als Getter schreiben: `get refreshSec() { return … }`. 0 = nur einmal laden. */
  refreshSec: number;
  bboxDependent?: boolean;     // bei Kartenbewegung neu laden
  minZoom?: number;            // darunter: Hinweis „hineinzoomen"
  timeFiltered?: boolean;      // Zeitraum-Leiste wirkt auf eventTime
  /** Zeitlose Referenz- oder Eigendaten (Häfen, Kabel, eigene Marker): bleiben in der Historienansicht unverändert sichtbar. */
  timeless?: boolean;
  /** Verwandte Ebenen. Bei doppelten Datensätzen behält die hier genannte Ebene das Objekt. */
  relatedTo?: string[];
  persist?: boolean;           // Objekte in `events` speichern (Historie/Suche)
  coverage: Bi;
  quality: 'official' | 'research' | 'media' | 'community' | 'derived';
  description: Bi;
  attribution?: string;
  /** Grund, warum die Ebene derzeit nicht nutzbar ist; null = nutzbar. Wird vor dem Laden geprüft. */
  blocked?: () => Bi | null;
  defaultOn?: boolean;
  load?: (ctx: LayerContext) => Promise<GeoItem[]>;
  raster?: (ctx: { live: boolean; to: number }) => Promise<RasterSpec> | RasterSpec;
  inspector?: string;          // Fensterart für Klicks (Standard: 'geoitem')
}

export interface SourceDef {
  id: string; name: string; publisher: string;
  purpose: Bi;
  homepage: string; docsUrl?: string;
  license: string; attribution: string; termsUrl?: string;
  access: 'free' | 'key' | 'paid' | 'unavailable';
  accessNote?: Bi;             // Einrichtungsschritte oder Grund der Nichtverfügbarkeit
  secrets?: string[];          // benötigte Secret-Namen
  optionalSecrets?: string[];
  category:
    | 'news' | 'events' | 'conflict' | 'nature' | 'weather' | 'aviation' | 'maritime' | 'webcam' | 'tv'
    | 'economy' | 'infrastructure' | 'registry' | 'geo' | 'ai';
  intervalSec: number; minIntervalSec?: number; timeoutMs?: number;
  /**
   * Mindestabstand in Sekunden, bevor eine ausschnittsabhängige Ebene nach einer Kartenbewegung einen **anderen** Ausschnitt
   * bei dieser Quelle abfragt (`minIntervalSec` gilt für dieselbe Abfrage). Standard: 10 s, höchstens `minIntervalSec`; bei
   * Quellen mit `dailyQuota` `minIntervalSec`. 0 für Listen, die ganz geladen und nur lokal ausgeschnitten werden.
   */
  minViewportGapSec?: number;
  /** Abrufe je UTC-Tag. Echte x-ratelimit-Header haben Vorrang. Für einstellbare Werte als Getter schreiben. */
  dailyQuota?: number;
  defaultEnabled?: boolean;    // Standard: true bei free, sonst false
  /** Echter Verbindungstest: lädt wenig Daten und meldet, was ankam. */
  test: () => Promise<{ ok: boolean; message: string; count?: number }>;
}

export interface ViewDef extends Bi {
  id: string; icon: LucideIcon; order: number;
  group: 'monitor' | 'intel' | 'system';
  nav?: 'main' | 'more';       // Standard: main; more = Menü „Mehr"
  /** map: Weltkarte links, `Side` rechts · full: `Main` füllt die Fläche */
  layout: 'map' | 'full';
  Side?: ComponentType; Main?: ComponentType; MapOverlay?: ComponentType;
  onEnter?: () => void;
  shortcut?: string;           // Aktions-ID aus shortcuts.ts
}

export interface PanelDef extends Bi {
  id: string; icon: LucideIcon;
  Component: ComponentType<{ detached?: boolean }>;
  minHeight?: number; headerExtra?: ComponentType;
}

export interface WindowDef {
  kind: string; width: number; height?: number;
  title?: (props: any) => string;
  icon?: LucideIcon; tone?: 'default' | 'telemetry';
  Component: ComponentType<{ windowId: string; props: any }>;
}

export interface CommandDef extends Bi {
  id: string; icon?: LucideIcon; group?: Bi; keywords?: string; shortcut?: string;
  run: () => void | Promise<void>;
}

/** Hintergrunddienst eines Moduls. `start` liefert die Stopp-Funktion. */
export interface ServiceDef {
  id: string;
  leaderOnly: boolean;         // true: läuft nur im führenden Fenster
  start(): () => void;
}
