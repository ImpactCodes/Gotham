/**
 * Zusammenfassung für die Deutschland-Ansicht (U12): je Thema aus Anforderung 07.7 die zuständige Ebene mit Zustand,
 * Zählern und Abrufzeit, dazu Kennzahlen des Verkehrs. Die Ebenen selbst liegen in mehreren Ebenendateien.
 */
import { useMemo } from 'react';
import { inBBox, useLayers, type LayerState, type LayerStatus } from '@/core/layer-runtime';
import { useMap } from '@/core/store';
import type { BBox, Bi, GeoItem } from '@/core/types';
import { usePoiLayerStatus, type PoiLayerStatus } from '@/modules/address/logic/layers';
import { RAIL_AVAILABILITY } from './rail';
import { trafficStats, useAutobahnStatus } from './traffic';
import type { AutobahnStatus, RailAvailability, TrafficStats } from './types';

export interface GermanyTopic extends Bi {
  /** Kennung des Themas */
  id: string;
  /** zuständige Ebene */
  layerId: string;
  /** nur Objekte dieser Kategorie zählen (Polizei und Feuerwehr teilen sich eine Ebene) */
  category?: string;
  /** Datei der Ebene, zur Orientierung */
  file: string;
}

/** Anforderung 07.7 in der dort genannten Reihenfolge, jedes Thema mit genau einer Ebene */
export const GERMANY_TOPICS: readonly GermanyTopic[] = [
  { id: 'police', de: 'Polizeipressemitteilungen', en: 'Police press releases', layerId: 'news-police', category: 'police', file: 'news.layers.ts' },
  { id: 'fire', de: 'Feuerwehrberichte', en: 'Fire service reports', layerId: 'news-police', category: 'fire', file: 'news.layers.ts' },
  { id: 'dwd', de: 'DWD-Warnungen', en: 'DWD warnings', layerId: 'dwd-warnings', file: 'germany-hazards.layers.ts' },
  { id: 'flood', de: 'Hochwasserwarnungen', en: 'Flood warnings', layerId: 'flood-warnings-de', file: 'germany-hazards.layers.ts' },
  { id: 'pegel', de: 'PEGELONLINE-Messstellen', en: 'PEGELONLINE gauges', layerId: 'water-levels', file: 'germany-hazards.layers.ts' },
  { id: 'news', de: 'Regionale Nachrichten', en: 'Regional news', layerId: 'news-de', file: 'news.layers.ts' },
  { id: 'traffic', de: 'Verkehrsstörungen', en: 'Traffic disruptions', layerId: 'de-traffic', file: 'germany-public.layers.ts' },
  { id: 'roadworks', de: 'Öffentliche Baustellen', en: 'Public roadworks', layerId: 'de-roadworks', file: 'germany-public.layers.ts' },
  { id: 'rail', de: 'Bahnverkehrsmeldungen', en: 'Rail traffic notices', layerId: 'de-rail', file: 'germany-public.layers.ts' },
  { id: 'facilities', de: 'Öffentliche Einrichtungen', en: 'Public facilities', layerId: 'de-facilities', file: 'germany-public.layers.ts' },
  { id: 'business', de: 'Restaurants und Gewerbe', en: 'Restaurants and businesses', layerId: 'de-business', file: 'germany-public.layers.ts' },
  { id: 'webcams', de: 'Öffentliche Webcams', en: 'Public webcams', layerId: 'webcams', file: 'webcams.layers.ts' },
];

/** Weitere Deutschland-Ebenen, die nicht in 07.7 stehen, für die Ansicht aber dazugehören */
export const GERMANY_EXTRA_LAYERS = ['civil-warnings', 'dwd-radar', 'air-quality', 'radiation'] as const;

export interface TopicSummary extends Bi {
  id: string;
  layerId: string;
  /** off: Ebene nicht aktiv; sonst wie `LayerState.status` */
  status: LayerStatus;
  total: number;
  visible: number;
  fetchedAt: number | null;
  stale: boolean;
  /** Grund bei blocked, zoom, empty; Fehlermeldung bei error */
  note: Bi | null;
  error: string | null;
  /**
   * Nur Einrichtungen und Gewerbe: woher die Objekte gerade stammen, z. B. „OpenStreetMap über maps.mail.ru (VK Maps)" oder
   * „Photon (komoot), Teilergebnis …"; null bei anderen Themen oder ohne Antwort
   */
  origin: Bi | null;
  /** Nur Einrichtungen und Gewerbe: nicht vollständig (Teilausfall, Photon, Höchstzahl erreicht) */
  partial: boolean;
}

export interface GermanySummary {
  topics: TopicSummary[];
  /** aus den Objekten von `de-traffic` und `de-roadworks` (nur aktive Ebenen) */
  traffic: TrafficStats;
  /** Lücken der Autobahn-API je Ebene */
  autobahn: Record<string, AutobahnStatus>;
  /** Anbieter und Teilausfälle der Einrichtungsebenen */
  poi: Record<string, PoiLayerStatus>;
  rail: RailAvailability;
  active: number;
  failed: number;
}

const OFF: LayerState = { status: 'off', items: [], total: 0, visible: 0, stale: false, historic: false };

const count = (items: GeoItem[], keep: (i: GeoItem) => boolean) => items.reduce((n, i) => n + (keep(i) ? 1 : 0), 0);

/**
 * Rein rechnerisch aus den Ebenenzuständen; für Tests und Nicht-React-Aufrufer. `bbox` ist der Kartenausschnitt, nur für
 * Themen nötig, die sich eine Ebene teilen (Polizei und Feuerwehr).
 */
export function germanySummary(
  states: Record<string, LayerState>, autobahn: Record<string, AutobahnStatus> = {}, poi: Record<string, PoiLayerStatus> = {}, bbox?: BBox,
): GermanySummary {
  const topics = GERMANY_TOPICS.map((t): TopicSummary => {
    const s = states[t.layerId] ?? OFF;
    // Gefilterte Themen zählen nur ihre Kategorie (im Zeitraum geladene Objekte der Ebene)
    const total = t.category ? count(s.items, (i) => i.category === t.category) : s.total;
    const visible = !t.category ? s.visible
      : bbox ? count(s.items, (i) => i.category === t.category && inBBox(bbox, i.lon, i.lat)) : Math.min(total, s.visible);
    // Herkunft nur, solange die Ebene Objekte aus diesem Abruf zeigt (nicht bei Zoomsperre, Fehler oder ausgeschaltet)
    const p = s.status === 'ok' || s.status === 'empty' ? poi[t.layerId] : undefined;
    return {
      id: t.id, de: t.de, en: t.en, layerId: t.layerId, status: s.status, total, visible,
      fetchedAt: s.fetchedAt ?? null, stale: s.stale, note: s.note ?? null, error: s.error?.message ?? null,
      origin: p?.origin?.label ?? null, partial: !!p?.partial,
    };
  });
  const trafficItems = [...(states['de-traffic']?.items ?? []), ...(states['de-roadworks']?.items ?? [])];
  const layers = [...new Set(GERMANY_TOPICS.map((t) => t.layerId))];
  return {
    topics, traffic: trafficStats(trafficItems), autobahn, poi, rail: RAIL_AVAILABILITY,
    active: layers.filter((id) => (states[id]?.status ?? 'off') !== 'off').length,
    failed: layers.filter((id) => ['error', 'blocked'].includes(states[id]?.status ?? 'off')).length,
  };
}

/** Hook für die Deutschland-Ansicht. Aktualisiert sich mit jeder Änderung der Ebenen. */
export function useGermanySummary(): GermanySummary {
  const states = useLayers();
  const autobahn = useAutobahnStatus();
  const poi = usePoiLayerStatus();
  const bbox = useMap((s) => s.bbox);
  return useMemo(() => germanySummary(states, autobahn, poi, bbox), [states, autobahn, poi, bbox]);
}
