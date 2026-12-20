/** Typisierter Ereignisbus. Module sprechen hierüber miteinander, nicht über direkte Importe. */
import type { BBox, GeoItem } from './types';

export interface AiContextRef {
  kind: 'entity' | 'document' | 'article' | 'event' | 'case' | 'geoitem' | 'report';
  id: string; label: string; data?: unknown;
}

export interface BusEvents {
  'map:flyTo': { lon: number; lat: number; zoom?: number; marker?: boolean; label?: string };
  'map:fitBounds': { bbox: BBox; padding?: number };
  /** temporäre Ergebnisebene; eine leere Liste entfernt sie */
  'map:highlight': { items: GeoItem[]; title?: string };
  'map:select': { item: GeoItem };
  'graph:open': { entityIds: string[]; expand?: boolean; title?: string };
  'search:open': { query: string; filters?: Record<string, unknown> };
  /** Zeitleiste öffnen: Zeitraum und optional die Einträge, die hervorgehoben werden sollen */
  'timeline:open': { from?: number; to?: number; ids?: string[]; title?: string };
  'ai:ask': { prompt: string; context?: AiContextRef[]; send?: boolean };
  'case:changed': { caseId: string };
  /** Geht auch an andere Fenster. table '*' = beliebige Tabellen (z. B. nach Rückgängig), 'secrets' = Zugangsdaten. */
  'data:changed': { table: string; id?: string };
  /** Geht auch an andere Fenster. */
  'news:new': { ids: string[] };
  'layers:refresh': { layerId?: string };
  'panel:focus': { panelId: string };
}

type EventName = keyof BusEvents;
type Handler<K extends EventName> = (p: BusEvents[K]) => void;

/** Ereignisse über Datenänderungen betreffen alle Fenster, Bedienereignisse nur das eigene. */
const SHARED: ReadonlySet<EventName> = new Set<EventName>(['data:changed', 'news:new']);
/**
 * Aufträge an ein Modul, das eventuell erst durch denselben Klick geladen wird. Ohne Empfänger wartet der letzte
 * Auftrag, bis sich einer anmeldet. Diese Ereignisse darf deshalb nur das ausführende Modul abonnieren.
 */
const STICKY: ReadonlySet<EventName> = new Set<EventName>(['map:flyTo', 'map:fitBounds', 'map:highlight', 'graph:open', 'search:open', 'timeline:open', 'ai:ask']);
const STICKY_MS = 30_000;

const handlers = new Map<EventName, Set<Handler<any>>>();
const waiting = new Map<EventName, { payload: any; until: number }>();
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('gotham-bus');

function deliver(type: EventName, payload: unknown) {
  // Kopie: Ein Empfänger darf sich beim Aufruf abmelden
  for (const fn of [...(handlers.get(type) ?? [])]) {
    try { fn(payload as never); } catch (e) { console.error(`bus:${type}`, e); }
  }
}

export const bus = {
  on<K extends EventName>(type: K, fn: Handler<K>): () => void {
    if (!handlers.has(type)) handlers.set(type, new Set());
    handlers.get(type)!.add(fn);
    const held = waiting.get(type);
    if (held) {
      waiting.delete(type);
      if (held.until > Date.now()) queueMicrotask(() => deliver(type, held.payload));
    }
    return () => { handlers.get(type)?.delete(fn); };
  },
  emit<K extends EventName>(type: K, payload: BusEvents[K]) {
    if (STICKY.has(type) && !bus.has(type)) waiting.set(type, { payload, until: Date.now() + STICKY_MS });
    deliver(type, payload);
    if (SHARED.has(type)) channel?.postMessage({ type, payload });
  },
  /** Gibt es im eigenen Fenster einen Empfänger? */
  has: (type: EventName) => (handlers.get(type)?.size ?? 0) > 0,
};

if (channel) {
  channel.onmessage = (e: MessageEvent<{ type: EventName; payload: unknown }>) => {
    if (SHARED.has(e.data?.type)) deliver(e.data.type, e.data.payload);
  };
}
