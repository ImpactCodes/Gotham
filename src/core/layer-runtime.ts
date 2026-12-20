/**
 * Laufzeit der Kartenebenen: lädt nur aktive Ebenen, isoliert Fehler, filtert nach Zeitraum, entfernt Dubletten
 * über Ebenen hinweg und zählt sichtbare und geladene Objekte.
 *
 * Aktiv sind die Ebenen aus `map.activeLayers`. Im Operations-Fenster ist diese Liste fensterlokal (`settings.ts`,
 * `OPS_WINDOW_LOCAL`): Es lädt nur seine eigenen Ebenen und ändert die des Hauptfensters nicht.
 * Geteilter Zwischenspeicher: Planmäßige Abrufe nehmen eine Antwort aus dem Speicher des Kerns, solange sie jünger als das
 * halbe Intervall der Ebene ist (`SHARE_FACTOR`). Haben zwei Fenster dieselbe Ebene an, ruft so meist nur eines beim
 * Anbieter ab; die Abrufzeit bleibt die echte. „Neu laden“ fragt immer beim Anbieter.
 *
 * Nachladen nach Kartenbewegung (FIX5, `considerMove`): Ein neuer Ausschnitt, den der zuletzt geladene nicht abdeckt, lädt nach
 * kurzer Ruhe (`MOVE_SETTLE_MS`) sofort, frühestens aber `minViewportGapSec` der Quellen nach dem letzten Laden der Ebene und nie
 * neben einer noch laufenden Ladung. `minIntervalSec` gilt nur für dieselbe Abfrage: Ein kürzlich geladener Ausschnitt, der den
 * neuen abdeckt, liefert seinen Stand ohne neuen Abruf.
 */
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { bus } from './bus';
import type { EventField, EventInput, EventSighting, Row } from './contracts';
import { tr } from './i18n';
import { registry } from './registry-store';
import { rpc } from './rpc';
import { registerJob, runJob, runningSince, waitingUntil } from './scheduler';
import { getSetting, setSetting, useSettings } from './settings';
import { addImported, isAbort, shareFetches, sourceInterval, SourceError, toSourceError, traceFetches, useSources, type FetchTrace } from './source';
import { timeWindow, useMap } from './store';
import type { BBox, Bi, GeoItem, LayerContext, LayerDef, RasterSpec, Severity, SourceDef } from './types';

/**
 * off · loading (noch keine Daten) · ok · empty (Abruf erfolgreich, keine Treffer) · error (Abruf fehlgeschlagen) ·
 * blocked (gesperrt, deaktiviert, Schlüssel fehlt oder in dieser Ansicht nicht nutzbar) · zoom (erst näher heran)
 */
export type LayerStatus = 'off' | 'loading' | 'ok' | 'empty' | 'error' | 'blocked' | 'zoom';
export interface LayerState {
  status: LayerStatus;
  /** im Zeitraum, ohne Dubletten; neues Array nur bei echten Änderungen */
  items: GeoItem[];
  total: number;        // geladen, ohne Dubletten
  visible: number;      // davon im Zeitraum und im Kartenausschnitt
  raster?: RasterSpec;
  error?: SourceError;
  fetchedAt?: number;   // letzter erfolgreicher Abruf
  stale: boolean;       // Daten stammen nicht aus dem letzten Abrufversuch
  historic: boolean;    // Daten kommen aus der lokalen Historie
  note?: Bi;            // Begründung für blocked, zoom und empty
}

type Mode = 'live' | 'history';
interface Dataset { items: GeoItem[]; fetchedAt: number; stale: boolean; raster?: RasterSpec; from?: number; to?: number }
interface View { bbox: BBox; zoom: number }
/** Ein geladener Ausschnitt mit seinem Stand: dieselbe Abfrage wird innerhalb von `minIntervalSec` nicht wiederholt. */
interface Query extends View { at: number; data: Dataset }
interface Runtime {
  def: LayerDef;
  data: Record<Mode, Dataset | null>;
  error: Record<Mode, SourceError | null>;
  view: View | null;   // Ausschnitt des letzten Abrufs
  startedAt: number;
  /** zuletzt geladene Ausschnitte, deren Ladung beim Anbieter abfragte; neuester zuerst */
  recent: Query[];
  /** Nachladen nach einer Bewegung wartet, bis die laufende Ladung fertig ist */
  moveQueued: boolean;
  /** nächster Lauf fragt beim Anbieter, nicht im Zwischenspeicher (Neu laden) */
  fresh: boolean;
  moveTimer?: ReturnType<typeof setTimeout>;
  rasterTimer?: ReturnType<typeof setTimeout>;
  stop: () => void;
}

const NONE: GeoItem[] = [];
const OFF: LayerState = { status: 'off', items: NONE, total: 0, visible: 0, stale: false, historic: false };
const NO_HISTORY: Bi = { de: 'Für diese Ebene wird kein Verlauf gespeichert.', en: 'No history is stored for this layer.' };
const NOTHING_STORED: Bi = { de: 'Für diesen Zeitraum ist nichts gespeichert.', en: 'Nothing is stored for this period.' };
const NO_HITS: Bi = { de: 'Die Quelle meldet derzeit keine Objekte.', en: 'The source currently reports no objects.' };
const NO_HITS_PERIOD: Bi = { de: 'Keine Objekte im gewählten Zeitraum.', en: 'No objects in the selected period.' };
const ZOOM_IN: Bi = { de: 'Zum Laden hineinzoomen.', en: 'Zoom in to load.' };

const HISTORY_LIMIT = 50_000;
const PERSIST_CHUNK = 2000;
const HOUR = 3_600_000;
/**
 * Anteil des Ebenenintervalls, für den eine gespeicherte Antwort (auch aus einem anderen Fenster) einem planmäßigen Abruf genügt.
 * Bei der Hälfte ist eine Antwort beim nächsten eigenen Lauf schon zu alt; die Daten sind höchstens anderthalb Intervalle alt.
 */
const SHARE_FACTOR = 0.5;
/** Ruhe nach dem Ende einer Kartenbewegung, bevor Ebenen nachladen */
export const MOVE_SETTLE_MS = 700;
/** Standardabstand zwischen Abfragen verschiedener Ausschnitte bei einer Quelle (`SourceDef.minViewportGapSec`) */
export const VIEWPORT_GAP_SEC = 10;
/** Länger wartet ein Nachladen nach Bewegung nicht auf eine laufende Ladung derselben Ebene; dann bricht es sie ab wie früher. */
const MOVE_WAIT_MAX_MS = 30_000;
/** So viele geladene Ausschnitte merkt sich eine Ebene */
const RECENT_VIEWS = 4;

const useStates = create<Record<string, LayerState>>(() => ({}));
const active = new Map<string, Runtime>();

/* ── Hilfen ───────────────────────────────────────────────────────────── */
const sameArray = <T>(a: readonly T[], b: readonly T[]) => a === b || (a.length === b.length && a.every((x, i) => x === b[i]));

function deepEqual(a: any, b: any): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && deepEqual(a[k], b[k]));
}
const sameItem = (a: GeoItem, b: GeoItem) => deepEqual(a.fetchedAt === b.fetchedAt ? a : { ...a, fetchedAt: b.fetchedAt }, b);

/** Liegt der Punkt im Ausschnitt? Versteht Ausschnitte über die Datumsgrenze und „abgewickelte" Längen der Karte. */
export function inBBox([w, s, e, n]: BBox, lon: number, lat: number): boolean {
  if (lat < s || lat > n) return false;
  const width = e >= w ? e - w : e - w + 360;
  return width >= 360 || (((lon - w) % 360) + 360) % 360 <= width;
}
const covers = (outer: BBox, inner: BBox) => outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];

const extents = new WeakMap<GeoJSON.Geometry, BBox>();
function extentOf(g: GeoJSON.Geometry): BBox {
  let box = extents.get(g);
  if (box) return box;
  const b: BBox = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = (c: any): void => {
    if (typeof c[0] === 'number') {
      b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]);
    } else c.forEach(walk);
  };
  const visit = (x: GeoJSON.Geometry) => (x.type === 'GeometryCollection' ? x.geometries.forEach(visit) : walk(x.coordinates));
  visit(g);
  extents.set(g, (box = b));
  return box;
}
function isVisible(item: GeoItem, view: BBox): boolean {
  if (inBBox(view, item.lon, item.lat)) return true;
  if (!item.geometry || item.geometry.type === 'Point') return false;
  const [w, s, e, n] = extentOf(item.geometry);
  if (s > view[3] || n < view[1]) return false;
  return inBBox([w, -90, e, 90], view[0], 0) || inBBox([view[0], -90, view[2], 90], w, 0);
}

/** Entfernt unbrauchbare und innerhalb der Lieferung doppelte Objekte. */
function clean(items: GeoItem[], def: LayerDef): GeoItem[] {
  const seen = new Set<string>();
  const out = items.filter((i) => {
    if (!i?.id || seen.has(i.id) || !Number.isFinite(i.lat) || !Number.isFinite(i.lon) || Math.abs(i.lat) > 90 || Math.abs(i.lon) > 180) return false;
    seen.add(i.id);
    return true;
  });
  if (items.length && !out.length) {
    throw new SourceError('bad_payload', def.sourceIds[0] ?? def.id, tr(`${items.length} Objekte ohne gültige Kennung oder Koordinaten`, `${items.length} objects without valid id or coordinates`));
  }
  return out;
}

/** Felder eines Objekts, die in `events` geleert werden können, mit ihrem Spaltennamen. */
const CLEARABLE: [keyof GeoItem, EventField][] = [
  ['summary', 'summary'], ['status', 'status'], ['severity', 'severity'], ['category', 'type'], ['eventTime', 'event_time'], ['publishedAt', 'published_at'],
  ['geometry', 'geometry_json'], ['country', 'country'], ['region', 'region'], ['url', 'url'], ['groupKey', 'group_key'],
];

/**
 * Behält unveränderte Objekte, damit nur echte Änderungen neue Referenzen erzeugen. `dropped` nennt je geändertem Objekt die
 * Felder, die der vorige Abruf derselben Ebene noch enthielt und dieser nicht mehr.
 */
function reconcile(prev: GeoItem[], next: GeoItem[]): { items: GeoItem[]; changed: GeoItem[]; dropped: Map<string, EventField[]> } {
  const old = new Map(prev.map((i) => [i.id, i]));
  const changed: GeoItem[] = [];
  const dropped = new Map<string, EventField[]>();
  const items = next.map((item) => {
    const before = old.get(item.id);
    if (before && sameItem(before, item)) {
      before.fetchedAt = item.fetchedAt; // nur die Abrufzeit ist neu: fortschreiben, ohne die Karte neu zu zeichnen
      return before;
    }
    changed.push(item);
    const gone = before && before.sourceId === item.sourceId ? CLEARABLE.filter(([key]) => before[key] != null && item[key] == null).map(([, field]) => field) : [];
    if (gone.length) dropped.set(item.id, gone);
    return item;
  });
  return { items: sameArray(prev, items) ? prev : items, changed, dropped };
}

/** Was ein Live-Abruf dem Verlauf mitteilt: Geändertes, bewusst zu leerende Felder und den Bestand je Quelle. */
interface Outcome { changed: GeoItem[]; clear: Map<string, EventField[]>; seen: EventSighting[] }
const NOTHING: Outcome = { changed: [], clear: new Map(), seen: [] };

/**
 * Leitet aus einem gelungenen Live-Abruf ab, was er über den Bestand der Quellen sagt (Befund N6).
 * - Vollständig ist die Liste einer Quelle nur, wenn die Ebene unabhängig von Kartenausschnitt, Zoom und Zeitraum lädt und in
 *   diesem Lauf jeder Abruf der Quelle gelang und frisch war. Fängt ein Adapter den Fehler eines Teilabrufs ab, steht die
 *   Quelle in `trace.failed`. Reicht er das Signal nicht weiter, gibt es keinen Beleg und damit nie „vollständig".
 * - Nur aus einer vollständigen Liste folgt, dass ein fehlendes Ereignis beendet ist. Für Ebenen, bei denen das nie gilt
 *   (Luftfahrt, Umgebungssuche, Nachrichten nach Zeitraum), wird kein Bestand gemeldet.
 * - Felder werden nur geleert, wenn die Quelle zuverlässig abgerufen wurde: Sonst fehlen Einzelheiten nur diesmal.
 */
function assess(def: LayerDef, items: GeoItem[], dropped: Map<string, EventField[]>, trace: FetchTrace): Pick<Outcome, 'clear' | 'seen'> {
  const viewFree = !def.bboxDependent && def.minZoom == null;
  const whole = viewFree && !def.timeFiltered;
  const reliable = (sourceId: string) => !trace.failed.has(sourceId) && trace.some((t) => t.sourceId === sourceId) && trace.every((t) => t.sourceId !== sourceId || !t.stale);
  const clear = new Map<string, EventField[]>();
  if (viewFree) for (const i of items) if (dropped.has(i.id) && reliable(i.sourceId)) clear.set(i.id, dropped.get(i.id)!);
  if (!whole) return { clear, seen: [] };
  const lists = new Map<string, GeoItem[]>(trace.map((t) => [t.sourceId, []]));
  for (const i of items) {
    if (!lists.has(i.sourceId)) lists.set(i.sourceId, []);
    lists.get(i.sourceId)!.push(i);
  }
  const seen: EventSighting[] = [];
  for (const [sourceId, list] of lists) {
    const times = trace.filter((t) => t.sourceId === sourceId).map((t) => t.fetchedAt);
    const complete = reliable(sourceId);
    // eine leere Liste sagt nur etwas, wenn sie vollständig ist
    if (!list.length && !complete) continue;
    seen.push({ sourceId, ids: list.map((i) => i.id), seenAt: Math.min(...(times.length ? times : list.map((i) => i.fetchedAt))), complete });
  }
  return { clear, seen };
}

/** Verwandte Ebenen zuerst, sonst Reihenfolge der Registrierung: bestimmt, welche Ebene eine Dublette behält. */
function ranked(): Runtime[] {
  const out: Runtime[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    const rt = active.get(id);
    if (!rt || seen.has(id)) return;
    seen.add(id);
    rt.def.relatedTo?.forEach(visit);
    out.push(rt);
  };
  for (const id of registry.layers.keys()) visit(id);
  return out;
}
const related = (a: LayerDef, b: LayerDef) => !!(a.relatedTo?.includes(b.id) || b.relatedTo?.includes(a.id));

const mode = (): Mode => (timeWindow().live ? 'live' : 'history');
/** Raster und zeitlose Ebenen nutzen in jeder Ansicht ihre eigene Ladefunktion. */
const modeOf = (def: LayerDef, m: Mode): Mode => (def.render === 'raster' || def.timeless ? 'live' : m);

function gateOf(def: LayerDef, m: Mode): { status: 'blocked' | 'zoom'; note: Bi } | null {
  const reason = def.blocked?.();
  if (reason) return { status: 'blocked', note: reason };
  if (def.minZoom != null && useMap.getState().zoom < def.minZoom) return { status: 'zoom', note: ZOOM_IN };
  if (modeOf(def, m) === 'history' && !def.persist) return { status: 'blocked', note: NO_HISTORY };
  return null;
}
function safeGate(def: LayerDef, m: Mode) {
  try {
    return gateOf(def, m);
  } catch (e) {
    console.error(`Ebene ${def.id}: Prüfung fehlgeschlagen`, e);
    return { status: 'blocked' as const, note: { de: 'Die Verfügbarkeit ließ sich nicht prüfen.', en: 'Availability could not be checked.' } };
  }
}

/* ── Zustand berechnen ────────────────────────────────────────────────── */
let lastInput: (GeoItem[] | null)[] = [];
let lastRank: Runtime[] = [];
let owned = new Map<Runtime, GeoItem[]>();

function dedupe(ranks: Runtime[], input: (GeoItem[] | null)[]) {
  if (sameArray(ranks, lastRank) && sameArray(input, lastInput)) return;
  lastRank = ranks;
  lastInput = input;
  owned = new Map();
  const ids = new Set<string>();
  const keys = new Map<string, LayerDef[]>();
  ranks.forEach((rt, n) => {
    const items = input[n];
    if (!items) return;
    const kept = items.filter((i) => !ids.has(i.id) && !(i.dedupeKey && keys.get(i.dedupeKey)?.some((d) => related(d, rt.def))));
    for (const i of kept) {
      ids.add(i.id);
      if (!i.dedupeKey) continue;
      const list = keys.get(i.dedupeKey);
      if (!list) keys.set(i.dedupeKey, [rt.def]);
      else if (!list.includes(rt.def)) list.push(rt.def);
    }
    owned.set(rt, kept.length === items.length ? items : kept);
  });
}

/** Erste Sichtung gespeicherter Ereignisse ohne eigene Zeit: ihr Platz auf der Zeitachse (die Abrufzeit wandert mit jedem Abruf). */
const firstSeen = new WeakMap<GeoItem, number>();
const timeOf = (i: GeoItem) => i.eventTime ?? i.publishedAt ?? firstSeen.get(i) ?? i.fetchedAt;

/** Berechnet alle Ebenenzustände neu und schreibt nur, was sich geändert hat. */
function rebuild() {
  const win = timeWindow();
  const current: Mode = win.live ? 'live' : 'history';
  const { bbox } = useMap.getState();
  const ranks = ranked();
  const gates = ranks.map((rt) => safeGate(rt.def, current));
  dedupe(ranks, ranks.map((rt, n) => (gates[n] ? null : rt.data[modeOf(rt.def, current)]?.items ?? null)));

  const before = useStates.getState();
  const next: Record<string, LayerState> = {};
  let dirty = Object.keys(before).length !== ranks.length;
  ranks.forEach((rt, n) => {
    const { def } = rt;
    const m = modeOf(def, current);
    const gate = gates[n];
    const prev = before[def.id];
    let state: LayerState;
    if (gate) {
      state = { ...OFF, status: gate.status, note: gate.note, historic: m === 'history' };
    } else {
      const data = rt.data[m];
      const error = rt.error[m] ?? undefined;
      const all = owned.get(rt) ?? NONE;
      let items = all;
      // Live bleiben angekündigte Ereignisse in der Zukunft sichtbar; historisch zählt nur das Fenster selbst.
      if (m === 'history') items = all.filter((i) => { const t = timeOf(i); return t >= win.from && t <= win.to; });
      else if (def.timeFiltered && win.from > 0) items = all.filter((i) => timeOf(i) >= win.from);
      if (items.length === all.length) items = all;
      if (prev && sameArray(prev.items, items)) items = prev.items;
      if (!items.length) items = NONE;

      const pending = !data || (m === 'history' && !(data.from! <= win.from && data.to! >= win.to));
      const total = m === 'history' ? items.length : all.length;
      const status: LayerStatus = error ? (['blocked', 'missing_secret', 'disabled'].includes(error.kind) ? 'blocked' : 'error')
        : pending ? 'loading'
        : items.length || data.raster || def.render === 'raster' || !def.load ? 'ok' : 'empty';
      state = {
        status, items, total,
        visible: items.reduce((c, i) => c + (isVisible(i, bbox) ? 1 : 0), 0),
        raster: data?.raster,
        error,
        fetchedAt: data?.fetchedAt || undefined,
        stale: !!data && (!!error || data.stale),
        historic: m === 'history' || (def.render === 'raster' && !def.timeless && !win.live),
        note: status !== 'empty' ? undefined : m === 'history' ? NOTHING_STORED : total ? NO_HITS_PERIOD : NO_HITS,
      };
    }
    const same = prev && (Object.keys(state) as (keyof LayerState)[]).every((k) => Object.is(state[k], prev[k]));
    next[def.id] = same ? prev : state;
    if (!same) dirty = true;
  });
  if (dirty) useStates.setState(next, true);
}

/* ── Laden ────────────────────────────────────────────────────────────── */
async function persist(def: LayerDef, { changed, clear, seen }: Outcome) {
  // Nur gelieferte Werte senden: Fehlendes bleibt `undefined` und fällt beim Versand weg. Der Kern behält dafür den
  // gespeicherten Wert, statt Ort, Land oder Schwere mit null und 0 zu überschreiben (Befund 9). Was dieselbe Quelle für
  // dasselbe Objekt nicht mehr liefert, steht in `clear` und wird gezielt geleert (Befund N6).
  const toEvent = (i: GeoItem): EventInput => ({
    id: i.id, layer_id: def.id, source_id: i.sourceId, type: i.category, title: i.title, summary: i.summary, status: i.status,
    severity: i.severity, event_time: i.eventTime, published_at: i.publishedAt, fetched_at: i.fetchedAt,
    lat: i.lat, lon: i.lon, geometry_json: i.geometry, country: i.country, region: i.region, url: i.url,
    group_key: i.groupKey,
    // "$" hält die Felder, für die es in `events` keine Spalte gibt
    props_json: { ...i.props, $: { sourceName: i.sourceName, color: i.color, value: i.value, unit: i.unit, dedupeKey: i.dedupeKey } },
    clear: clear.get(i.id),
  });
  try {
    let inserted = 0;
    for (let n = 0; n < changed.length; n += PERSIST_CHUNK) {
      inserted += (await rpc('events.upsert_many', { events: changed.slice(n, n + PERSIST_CHUNK).map(toEvent) })).inserted;
    }
    // Nach dem Schreiben, damit neue Ereignisse schon vorhanden sind: Unverändertes wird nicht erneut gespeichert, also
    // erfährt der Kern nur hier, dass eine Warnung weiter gilt oder aus der Liste der Quelle verschwunden ist.
    const ended = seen.length ? (await rpc('events.mark_seen', { layerId: def.id, groups: seen })).ended : 0;
    if (inserted || ended) bus.emit('data:changed', { table: 'events' });
    if (inserted && def.sourceIds.length === 1) await addImported(def.sourceIds[0], inserted);
  } catch (e) {
    // Anzeige bleibt nutzbar, nur der Verlauf hat eine Lücke
    console.error(`Ebene ${def.id}: Verlauf nicht gespeichert`, e);
  }
}

function fromEvent(r: Row): GeoItem {
  const { $: extra = {}, ...props } = (r.props_json ?? {}) as Record<string, any>;
  const opt = <T>(v: T | null | undefined) => v ?? undefined;
  const item: GeoItem = {
    id: r.id, layerId: r.layer_id, lat: r.lat, lon: r.lon, geometry: opt(r.geometry_json), title: r.title, summary: opt(r.summary),
    severity: r.severity as Severity, status: opt(r.status), category: r.type || undefined, eventTime: opt(r.event_time), publishedAt: opt(r.published_at),
    fetchedAt: r.fetched_at, country: opt(r.country), region: opt(r.region), url: opt(r.url), groupKey: opt(r.group_key), sourceId: r.source_id,
    sourceName: extra.sourceName ?? registry.sources.get(r.source_id)?.name ?? r.source_id,
    color: opt(extra.color), value: opt(extra.value), unit: opt(extra.unit), dedupeKey: opt(extra.dedupeKey), props,
  };
  if (r.first_seen_at != null) firstSeen.set(item, r.first_seen_at);
  return item;
}

/** Gespeicherte Ereignisse samt Vor- und Nachlauf, damit die Wiedergabe nicht für jeden Schritt neu abfragt. */
async function loadHistory(def: LayerDef): Promise<Dataset> {
  const { from, to } = timeWindow();
  const span = Math.max(to - from, HOUR);
  const query = (a: number, b: number) => rpc('events.query', { layerIds: [def.id], from: a, to: b, limit: HISTORY_LIMIT });
  let range = { from: Math.max(0, from - span), to: to + span };
  let rows = await query(range.from, range.to);
  if (rows.length >= HISTORY_LIMIT) {
    range = { from, to };
    rows = await query(from, to);
  }
  const items = rows.filter((r) => r.lat != null && r.lon != null).map(fromEvent);
  return { items, fetchedAt: rows.reduce((t, r) => Math.max(t, r.fetched_at ?? 0), 0), stale: false, ...range };
}

/**
 * Stand einer Ebene, die nur Gespeichertes liest (z. B. Nachrichten mit Ort): der letzte erfolgreiche Abruf ihrer Quellen.
 * Früher galt die Abrufzeit des neuesten Objekts; kam eine Stunde lang keine passende neue Meldung, hieß die Ebene „veraltet“,
 * obwohl ihre Quelle gerade erst erfolgreich abgerufen war. Ohne bekannten Abruf zählt das erfolgreiche Lesen selbst.
 */
export function storedFreshness(def: Pick<LayerDef, 'sourceIds'>, now = Date.now()): number {
  const byId = useSources.getState().byId;
  const okAt = def.sourceIds.map((id) => byId[id]?.lastOkAt ?? 0).filter((t) => t > 0);
  return okAt.length ? Math.min(now, Math.max(...okAt)) : now;
}

async function loadLive(rt: Runtime, signal: AbortSignal, fresh: boolean): Promise<{ data: Dataset; record: Outcome; traced: boolean; view: View }> {
  const { def } = rt;
  const { from, to, live } = timeWindow();
  const { bbox, zoom } = useMap.getState();
  const prev = rt.data.live;
  const view: View = { bbox, zoom };
  rt.view = view; // gilt schon während der Ladung: Bewegungen innerhalb lösen keine zweite aus
  const trace = traceFetches(signal);
  if (!fresh) shareFetches(signal, intervalOf(def) * SHARE_FACTOR);
  if (def.render === 'raster') {
    const spec = await def.raster?.({ live, to });
    if (!spec) throw new SourceError('bad_payload', def.sourceIds[0] ?? def.id, tr('Keine Kacheln verfügbar', 'No tiles available'));
    const raster = prev?.raster && deepEqual(prev.raster, spec) ? prev.raster : spec;
    return { data: { items: NONE, fetchedAt: trace.length ? Math.min(...trace.map((t) => t.fetchedAt)) : Date.now(), stale: trace.some((t) => t.stale), raster }, record: NOTHING, traced: false, view };
  }
  const ctx: LayerContext = { bbox, zoom, from, to, live, signal };
  const loaded = def.load ? clean(await def.load(ctx), def) : NONE;
  const { items, changed, dropped } = reconcile(prev?.items ?? NONE, loaded);
  // Ohne weitergereichtes Signal bleibt nur der letzte Stand der beteiligten Quellen
  const stale = trace.length ? trace.some((t) => t.stale) : def.sourceIds.some((id) => useSources.getState().byId[id]?.lastStale);
  const fetchedAt = trace.length ? Math.min(...trace.map((t) => t.fetchedAt)) : storedFreshness(def);
  return { data: { items, fetchedAt, stale }, record: { changed, ...assess(def, loaded, dropped, trace) }, traced: trace.length > 0, view };
}

async function load(rt: Runtime, signal: AbortSignal): Promise<void> {
  const { def } = rt;
  const m = modeOf(def, mode());
  if (safeGate(def, mode())) return rebuild();
  rt.startedAt = Date.now();
  const fresh = rt.fresh;
  rt.fresh = false;
  if (!rt.data[m]) rebuild(); // „lädt" anzeigen
  try {
    let record = NOTHING;
    let data: Dataset;
    let traced = false;
    let view: View | null = null;
    if (m === 'history') data = await loadHistory(def);
    else ({ data, record, traced, view } = await loadLive(rt, signal, fresh));
    if (signal.aborted) return;
    rt.data[m] = data;
    rt.error[m] = null;
    if (view) {
      // Inzwischen kann ein gemerkter Stand eingesetzt worden sein: Ausschnitt und Daten gehören zusammen
      rt.view = view;
      // Nur Ladungen, die selbst abfragten: Listen, die ganz geladen und lokal ausgeschnitten werden, schneiden beim nächsten Mal frisch aus
      if (def.bboxDependent && traced && !data.stale) remember(rt, { ...view, at: rt.startedAt, data });
    }
    rebuild();
    // Ein veralteter Stand ist kein Abruf: weder speichern noch als Bestand der Quelle werten
    if (def.persist && m === 'live' && !data.stale && (record.changed.length || record.seen.length)) void persist(def, record);
  } catch (e) {
    if (signal.aborted || isAbort(e)) return;
    const error = toSourceError(e, def.sourceIds[0] ?? def.id);
    if (!(e instanceof SourceError)) console.error(`Ebene ${def.id}`, e);
    rt.error[m] = error;
    if (error.kind === 'disabled') rt.data[m] = null; // bewusst abgeschaltet: nichts Altes weiter anzeigen
    rebuild();
    throw error; // Wartezeit bestimmt der Scheduler
  } finally {
    // Eine Bewegung wartete auf diese Ladung: jetzt mit dem dann aktuellen Ausschnitt prüfen (nach dem Abschluss im Planer)
    if (rt.moveQueued) { rt.moveQueued = false; setTimeout(() => considerMove(rt), 0); }
  }
}

const jobId = (id: string) => `layer:${id}`;
const reload = (rt: Runtime) => void runJob(jobId(rt.def.id));
/** Ausdrückliches Neuladen (Nutzer, Quelle, Zeitraum, Katalog): gemerkte Stände gelten nicht mehr */
const renew = (rt: Runtime) => { rt.recent = []; reload(rt); };

function intervalOf(def: LayerDef): number {
  if (def.refreshSec <= 0 || modeOf(def, mode()) === 'history') return 0;
  return def.sourceIds.reduce((sec, id, n) => Math.max(sec, sourceInterval(id, n ? 0 : def.refreshSec)), 0) || def.refreshSec;
}

function activate(def: LayerDef) {
  const rt: Runtime = {
    def, data: { live: null, history: null }, error: { live: null, history: null }, view: null, startedAt: 0, fresh: false, recent: [], moveQueued: false, stop: () => {},
  };
  active.set(def.id, rt);
  const unregister = registerJob({ id: jobId(def.id), intervalSec: () => intervalOf(def), run: (signal) => load(rt, signal) });
  rt.stop = () => { clearTimeout(rt.moveTimer); clearTimeout(rt.rasterTimer); unregister(); };
}

function syncActive() {
  const wanted = new Set(getSetting('map.activeLayers'));
  for (const [id, rt] of active) if (!wanted.has(id)) { rt.stop(); active.delete(id); }
  for (const id of wanted) {
    const def = registry.layers.get(id);
    if (def && !active.has(id)) activate(def);
  }
  rebuild();
}

/* ── Reaktion auf Karte, Zeit und Quellen ─────────────────────────────── */
function throttle(fn: () => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;
  const run = () => { timer = undefined; last = Date.now(); fn(); };
  return Object.assign(() => { timer ??= setTimeout(run, Math.max(0, last + ms - Date.now())); }, { cancel: () => { clearTimeout(timer); timer = undefined; } });
}

/**
 * Mindestabstand in Sekunden, bevor eine Ebene nach einer Bewegung einen anderen Ausschnitt bei dieser Quelle abfragt:
 * `minViewportGapSec`, sonst 10 s, aber nie mehr als `minIntervalSec` (für dieselbe Abfrage gilt nicht weniger). Quellen mit
 * Tageskontingent (Flugdaten, Open-Meteo) behalten ihren vollen `minIntervalSec`: Ihre Kontingentregeln rechnen damit.
 */
export function viewportGapSec(src: Pick<SourceDef, 'minIntervalSec' | 'minViewportGapSec' | 'dailyQuota'> | undefined): number {
  if (!src) return 0;
  if (src.minViewportGapSec != null && Number.isFinite(src.minViewportGapSec)) return Math.max(0, src.minViewportGapSec);
  const min = Math.max(0, src.minIntervalSec ?? 0);
  return src.dailyQuota ? min : Math.min(VIEWPORT_GAP_SEC, min);
}
const sourceDefs = (def: LayerDef) => def.sourceIds.map((id) => registry.sources.get(id));
/** Abstand für einen anderen Ausschnitt (größter der Quellen) */
const viewportGapMs = (def: LayerDef) => Math.max(0, ...sourceDefs(def).map(viewportGapSec)) * 1000;
/** Abstand für dieselbe Abfrage (größter `minIntervalSec` der Quellen) */
const sameQueryGapMs = (def: LayerDef) => Math.max(0, ...sourceDefs(def).map((d) => d?.minIntervalSec ?? 0)) * 1000;
/** Deckt der geladene Ausschnitt den gewünschten ab, bei kaum anderem Zoom? Dann ist es dieselbe Abfrage. */
const sameQuery = (loaded: View, wanted: View) => covers(loaded.bbox, wanted.bbox) && Math.abs(wanted.zoom - loaded.zoom) < 1;

function remember(rt: Runtime, q: Query) {
  rt.recent = [q, ...rt.recent.filter((r) => !(covers(q.bbox, r.bbox) && Math.abs(q.zoom - r.zoom) < 1))].slice(0, RECENT_VIEWS);
}
/** Stand eines kürzlich geladenen Ausschnitts, der den gewünschten abdeckt und jünger als `minIntervalSec` ist. */
function restoreRecent(rt: Runtime, view: View): boolean {
  const now = Date.now();
  const gap = sameQueryGapMs(rt.def);
  rt.recent = rt.recent.filter((q) => now - q.at < gap);
  const hit = rt.recent.find((q) => sameQuery(q, view));
  if (!hit) return false;
  rt.view = { bbox: hit.bbox, zoom: hit.zoom };
  rt.data.live = hit.data;
  rebuild();
  return true;
}

function cancelMove(rt: Runtime) {
  clearTimeout(rt.moveTimer);
  rt.moveTimer = undefined;
  rt.moveQueued = false;
}
/** Nachladen nach Bewegung; neben einer laufenden Ladung derselben Ebene wird gewartet, bis sie fertig ist. */
function moveLoad(rt: Runtime) {
  rt.moveTimer = undefined;
  if (active.get(rt.def.id) !== rt) return;
  const since = runningSince(jobId(rt.def.id));
  if (since != null && Date.now() - since < MOVE_WAIT_MAX_MS) { rt.moveQueued = true; return; }
  reload(rt);
}

/** Fehler, bei denen eine Kartenbewegung keinen neuen Abruf auslösen darf */
const WAITING = ['rate_limited', 'quota', 'blocked', 'disabled', 'missing_secret'];

/** Prüft nach einer Bewegung, ob und wann eine Ebene neu lädt (Regeln oben in der Datei). */
function considerMove(rt: Runtime) {
  const { def } = rt;
  if (active.get(def.id) !== rt) return;
  if (modeOf(def, mode()) === 'history' || safeGate(def, mode())) return;
  if (rt.error.live && WAITING.includes(rt.error.live.kind)) return;
  // Nach einem Fehler gilt die Wartezeit des Planers auch für Bewegungen; danach lädt er selbst den dann aktuellen Ausschnitt
  if (waitingUntil(jobId(def.id))) return;
  const { bbox, zoom } = useMap.getState();
  const view: View = { bbox, zoom };
  // Zurück in den geladenen Ausschnitt: ein noch wartendes Nachladen entfällt
  if (rt.view && (!def.bboxDependent || sameQuery(rt.view, view))) { cancelMove(rt); return; }
  if (rt.view && restoreRecent(rt, view)) {
    cancelMove(rt);
    // Eine laufende Ladung für einen anderen Ausschnitt ersetzt den Stand gleich wieder: danach erneut prüfen
    if (runningSince(jobId(def.id)) != null) rt.moveQueued = true;
    return;
  }
  if (rt.moveQueued) return; // wartet schon auf die laufende Ladung
  clearTimeout(rt.moveTimer);
  rt.moveTimer = setTimeout(() => moveLoad(rt), Math.max(0, rt.startedAt + viewportGapMs(def) - Date.now()));
}

function onMoved() {
  for (const rt of active.values()) considerMove(rt);
}

function loadUncovered() {
  const { from, to, live } = timeWindow();
  if (live) return;
  for (const rt of active.values()) {
    if (modeOf(rt.def, 'history') !== 'history' || safeGate(rt.def, 'history')) continue;
    const d = rt.data.history;
    if (!d || d.from! > from || d.to! < to) reload(rt);
  }
}

let stopRuntime: (() => void) | null = null;

/** Startet die Laufzeit in diesem Fenster. Mehrfacher Aufruf ist wirkungslos. Voraussetzung: Einstellungen und Quellen sind geladen. */
export function startLayerRuntime(): () => void {
  if (stopRuntime) return stopRuntime;
  if (useSettings.getState().loaded && !getSetting('map.layersInitialised')) {
    const defaults = [...registry.layers.values()].filter((d) => d.defaultOn).map((d) => d.id);
    setSetting('map.activeLayers', [...new Set([...getSetting('map.activeLayers'), ...defaults])]);
    setSetting('map.layersInitialised', true);
  }

  const recount = throttle(rebuild, 120);
  const fetchHistory = throttle(loadUncovered, 250);
  let moveTimer: ReturnType<typeof setTimeout> | undefined;
  const offs = [
    useSettings.subscribe((s, p) => { if (s.values['map.activeLayers'] !== p.values['map.activeLayers']) syncActive(); }),
    useMap.subscribe((s, p) => {
      if (s.bbox !== p.bbox || s.zoom !== p.zoom) {
        recount();
        clearTimeout(moveTimer);
        moveTimer = setTimeout(onMoved, MOVE_SETTLE_MS);
      }
      if (s.preset === p.preset && s.playhead === p.playhead && s.customFrom === p.customFrom && s.customTo === p.customTo) return;
      const live = timeWindow(s).live;
      if (live !== timeWindow(p).live) {
        // Zeitabhängige Kacheln (Radar) gehören zur bisherigen Ansicht
        for (const rt of active.values()) if (rt.def.render === 'raster' && !rt.def.timeless) rt.data.live = null;
        rebuild(); // sofort: Live-Daten dürfen nie als historisch erscheinen
        for (const rt of active.values()) if (!rt.def.timeless) renew(rt);
        return;
      }
      recount();
      if (live) { for (const rt of active.values()) if (rt.def.timeFiltered) renew(rt); }
      else {
        fetchHistory();
        for (const rt of active.values()) if (rt.def.render === 'raster') reloadRaster(rt);
      }
    }),
    useSources.subscribe((s, p) => {
      for (const rt of active.values()) {
        const changed = rt.def.sourceIds.some((id) => {
          const [a, b] = [s.byId[id], p.byId[id]];
          return a && b && (a.enabled !== b.enabled || a.missingSecrets.join() !== b.missingSecrets.join());
        });
        if (changed) renew(rt);
      }
    }),
    bus.on('layers:refresh', ({ layerId }) => { for (const rt of active.values()) if (!layerId || rt.def.id === layerId) { rt.fresh = true; renew(rt); } }),
  ];
  const slide = setInterval(() => {
    if (timeWindow().live) rebuild(); // Zeitfenster wandert mit
    onMoved(); // Ebenen, deren Sperrgrund inzwischen entfallen ist, nachladen
  }, 60_000);
  syncActive();

  stopRuntime = () => {
    offs.forEach((off) => off());
    clearInterval(slide);
    clearTimeout(moveTimer);
    recount.cancel();
    fetchHistory.cancel();
    for (const rt of active.values()) rt.stop();
    active.clear();
    rebuild();
    stopRuntime = null;
  };
  return stopRuntime;
}

/** Zeitabhängige Kacheln während der Wiedergabe höchstens zweimal je Sekunde neu bestimmen. */
function reloadRaster(rt: Runtime) {
  rt.rasterTimer ??= setTimeout(() => { rt.rasterTimer = undefined; reload(rt); }, 500);
}

/* ── Öffentliche Schnittstelle ────────────────────────────────────────── */
export const useLayer = (id: string): LayerState => useStates((s) => s[id] ?? OFF);
export const getLayer = (id: string): LayerState => useStates.getState()[id] ?? OFF;
/** Zustände aller aktiven Ebenen; für die Karten-Engine per `subscribeLayers` */
export const useLayers = () => useStates((s) => s);
export const subscribeLayers = (fn: (now: Record<string, LayerState>, before: Record<string, LayerState>) => void) => useStates.subscribe(fn);

export function setLayer(id: string, on: boolean) {
  const list = getSetting('map.activeLayers');
  if (list.includes(id) !== on) setSetting('map.activeLayers', on ? [...list, id] : list.filter((x) => x !== id));
}
/** Lädt eine Ebene sofort neu, beim Anbieter und nicht aus dem Zwischenspeicher */
export function refreshLayer(id: string): Promise<void> {
  const rt = active.get(id);
  if (rt) { rt.fresh = true; rt.recent = []; }
  return runJob(jobId(id));
}

/** Für die Statusleiste */
export const useLayerSummary = () =>
  useStates(useShallow((s) => {
    const list = Object.values(s);
    return {
      active: list.length,
      objects: list.reduce((n, l) => n + l.total, 0),
      visible: list.reduce((n, l) => n + l.visible, 0),
      failed: list.filter((l) => l.status === 'error' || l.status === 'blocked').length,
      fetchedAt: list.reduce((t, l) => (l.historic ? t : Math.max(t, l.fetchedAt ?? 0)), 0) || null,
    };
  }));
