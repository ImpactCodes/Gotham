import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./rpc', async (original) => ({ ...(await original<typeof import('./rpc')>()), rpc }));

import { getLayer, inBBox, refreshLayer, setLayer, startLayerRuntime, viewportGapSec } from './layer-runtime';
import { register } from './registry-store';
import { backoffSec } from './scheduler';
import { clearWindowLocal, DEFAULTS, getSharedSetting, localizeSettings, useSettings } from './settings';
import { CoreError } from './rpc';
import { fetchSource, SourceError } from './source';
import { useMap } from './store';
import { netResponse, resetCore, rpcMock, sourceDef, type RpcHandlers } from './testing';
import type { GeoItem, LayerDef } from './types';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 17, 12);
const item = (id: string, p: Partial<GeoItem> = {}): GeoItem =>
  ({ id, layerId: 'a', lat: 52, lon: 10, title: id, fetchedAt: Date.now(), sourceId: 'src', sourceName: 'src', ...p });
const layer = (id: string, load: LayerDef['load'], p: Partial<LayerDef> = {}): LayerDef => ({
  id, de: id, en: id, category: 'nature', render: 'point', color: '#fff', sourceIds: ['src'], refreshSec: 60,
  coverage: { de: '', en: '' }, quality: 'official', description: { de: '', en: '' }, load, ...p,
});
const core = (h: RpcHandlers = {}) => rpc.mockImplementation(rpcMock(h));
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

let stop = () => {};
async function start(...layers: LayerDef[]) {
  register('layers', layers);
  useSettings.setState({ values: { ...DEFAULTS, 'map.layersInitialised': true, 'map.activeLayers': layers.map((l) => l.id) }, loaded: true });
  stop = startLayerRuntime();
  await settle(1);
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  rpc.mockReset();
  core();
  resetCore([sourceDef('src')]);
  useMap.setState({ bbox: [0, 45, 20, 60], zoom: 5, preset: '24h', playhead: null });
});
afterEach(() => { stop(); vi.useRealTimers(); });

describe('Dubletten', () => {
  it('zeigt gleiche Kennungen nur einmal, die verwandte Ebene behält das Objekt', async () => {
    await start(
      layer('a', async () => [item('x'), item('x'), item('y')], { order: 1, relatedTo: ['b'] }),
      layer('b', async () => [item('x'), item('z')], { order: 2 }),
    );
    expect(getLayer('b').items.map((i) => i.id)).toEqual(['x', 'z']);
    expect(getLayer('a').items.map((i) => i.id)).toEqual(['y']);
    expect(getLayer('a').total + getLayer('b').total).toBe(3);
    setLayer('b', false);
    expect(getLayer('b').status).toBe('off');
    expect(getLayer('a').items.map((i) => i.id)).toEqual(['x', 'y']);
  });
  it('nutzt dedupeKey nur zwischen verwandten Ebenen', async () => {
    const load = (id: string) => async () => [item(id, { dedupeKey: 'GLIDE-1' })];
    await start(layer('a', load('1'), { order: 1 }), layer('b', load('2'), { order: 2, relatedTo: ['a'] }), layer('c', load('3'), { order: 3 }));
    expect([getLayer('a').total, getLayer('b').total, getLayer('c').total]).toEqual([1, 0, 1]);
  });
});

describe('Zähler und Zeitraum', () => {
  it('zählt geladen und sichtbar getrennt und folgt Karte und Zeitraum', async () => {
    await start(layer('a', async () => [
      item('nah', { eventTime: NOW - HOUR }), item('fern', { lon: 100, eventTime: NOW - HOUR }),
      item('alt', { eventTime: NOW - 48 * HOUR }), item('geplant', { eventTime: NOW + 24 * HOUR }),
    ], { timeFiltered: true }));
    expect(getLayer('a')).toMatchObject({ status: 'ok', total: 4, visible: 2 });
    expect(getLayer('a').items.map((i) => i.id)).toEqual(['nah', 'fern', 'geplant']);
    useMap.setState({ bbox: [90, 45, 110, 60] });
    await settle(150);
    expect(getLayer('a').visible).toBe(1);
    useMap.setState({ preset: '7d' });
    await settle(150);
    expect(getLayer('a').items).toHaveLength(4);
  });
  it('rechnet Ausschnitte über die Datumsgrenze richtig', () => {
    expect(inBBox([170, -10, 190, 10], -175, 0)).toBe(true);
    expect(inBBox([170, -10, -170, 10], -175, 0)).toBe(true);
    expect(inBBox([170, -10, 190, 10], 0, 0)).toBe(false);
    expect(inBBox([-200, -90, 200, 90], 5, 0)).toBe(true);
  });
  it('behält Array und Objekte, wenn sich nur die Abrufzeit ändert, auch bei 10.000 Objekten', async () => {
    let n = 0;
    await start(layer('a', async () => Array.from({ length: 10_000 }, (_, i) => item(`i${i}`, { props: { v: i === 5 ? n : 0 } }))));
    const first = getLayer('a');
    await settle(1000);
    await refreshLayer('a');
    expect(getLayer('a').items).toBe(first.items);
    n = 1;
    await refreshLayer('a');
    expect(getLayer('a').items).not.toBe(first.items);
    expect(getLayer('a').items[6]).toBe(first.items[6]);
  });
});

describe('Fehlerisolation', () => {
  it('eine defekte Ebene stört keine andere', async () => {
    await start(
      layer('kaputt', () => { throw new TypeError('defekt'); }),
      layer('gesperrt', async () => { throw new SourceError('blocked', 'src', 'Sperrseite'); }),
      layer('pruefung', async () => [], { blocked: () => { throw new Error('x'); } }),
      layer('leer', async () => []),
      layer('gut', async () => [item('1')]),
    );
    expect(getLayer('kaputt')).toMatchObject({ status: 'error', error: { kind: 'bad_payload' } });
    expect(getLayer('gesperrt')).toMatchObject({ status: 'blocked', error: { kind: 'blocked' } });
    expect(getLayer('pruefung').status).toBe('blocked');
    expect(getLayer('leer').status).toBe('empty');
    expect(getLayer('gut')).toMatchObject({ status: 'ok', total: 1, stale: false });
  });
  it('behält nach einem Fehler die letzten Daten mit ihrer Abrufzeit und erholt sich', async () => {
    let ok = true;
    await start(layer('a', async () => { if (!ok) throw new SourceError('offline', 'src', 'weg'); return [item('1')]; }));
    const before = getLayer('a').fetchedAt;
    ok = false;
    await settle(60_000);
    expect(getLayer('a')).toMatchObject({ status: 'error', stale: true, total: 1, fetchedAt: before, error: { kind: 'offline' } });
    ok = true;
    await settle(61_000);
    expect(getLayer('a')).toMatchObject({ status: 'ok', stale: false });
  });
  it('kennzeichnet Daten aus abgelaufenem Cache', async () => {
    core({ 'net.fetch': () => netResponse([1], { fromCache: true, stale: true, fetchedAt: 5000 }) });
    await start(layer('a', async (ctx) => {
      const r = await fetchSource('src', { url: 'https://example.org', expect: 'json', signal: ctx.signal, validate: (b) => b as number[] });
      return r.data.map((n) => item(String(n), { fetchedAt: r.fetchedAt }));
    }));
    expect(getLayer('a')).toMatchObject({ status: 'ok', stale: true, fetchedAt: 5000 });
  });
  it('eine Kartenbewegung umgeht die Wartezeit nach einem Fehler nicht (Review Punkt 12)', async () => {
    const load = vi.fn(async () => { throw new SourceError('http', 'src', 'HTTP 500'); });
    await start(layer('a', load, { bboxDependent: true }));
    expect(load).toHaveBeenCalledTimes(1);
    // backoffSec(1, 60) = 60 s Wartezeit; Bewegungen in dieser Zeit lösen keinen Abruf aus
    for (let i = 1; i <= 5; i++) {
      useMap.setState({ bbox: [i * 25, 45, i * 25 + 20, 60] });
      await settle(5_000);
    }
    expect(load).toHaveBeenCalledTimes(1);
    // nach Ablauf der Wartezeit lädt der Planer selbst, mit dem dann aktuellen Ausschnitt
    await settle(40_000);
    expect(load).toHaveBeenCalledTimes(2);
    // ein ausdrückliches Neuladen bleibt sofort möglich
    await refreshLayer('a');
    expect(load).toHaveBeenCalledTimes(3);
  });
  it('wartet nach Fehlern zunehmend länger', () => {
    expect([1, 2, 3].map((n) => backoffSec(n, 60))).toEqual([60, 120, 240]);
    expect(backoffSec(20, 60)).toBe(1800);
    expect(backoffSec(1, 86_400)).toBe(60);
  });
});

describe('Laden', () => {
  it('lädt nur aktive Ebenen und fordert unter minZoom zum Hineinzoomen auf', async () => {
    const off = vi.fn(async () => []);
    const deep = vi.fn(async () => [item('1')]);
    register('layers', [layer('aus', off)]);
    await start(layer('tief', deep, { minZoom: 8 }));
    expect(off).not.toHaveBeenCalled();
    expect(deep).not.toHaveBeenCalled();
    expect(getLayer('tief').status).toBe('zoom');
    useMap.setState({ zoom: 9 });
    await settle(800); // Ruhe nach der Bewegung (MOVE_SETTLE_MS)
    expect(getLayer('tief').status).toBe('ok');
  });
  it('entprellt Kartenbewegungen und verwirft überholte Abrufe', async () => {
    const done: ((v: GeoItem[]) => void)[] = [];
    const signals: AbortSignal[] = [];
    const boxes: number[][] = [];
    const load = vi.fn((ctx: { bbox: number[]; signal: AbortSignal }) => { boxes.push(ctx.bbox); signals.push(ctx.signal); return new Promise<GeoItem[]>((r) => done.push(r)); });
    await start(layer('a', load, { bboxDependent: true }));
    done[0]([item('start')]);
    await settle(1);
    for (let i = 1; i <= 5; i++) { useMap.setState({ bbox: [i, 45, 20 + i, 60] }); await settle(50); }
    expect(load).toHaveBeenCalledTimes(1);
    await settle(800);
    // eine Ladung für den zuletzt gewählten Ausschnitt
    expect(load).toHaveBeenCalledTimes(2);
    expect(boxes[1]).toEqual([5, 45, 25, 60]);
    // „Neu laden“ bricht die laufende Ladung ab; deren späte Antwort wird verworfen
    void refreshLayer('a');
    await settle(1);
    expect(load).toHaveBeenCalledTimes(3);
    expect(signals[1].aborted).toBe(true);
    done[2]([item('neu')]);
    done[1]([item('alt')]);
    await settle(1);
    expect(getLayer('a').items.map((i) => i.id)).toEqual(['neu']);
  });
  it('speichert bei persist nur neue und geänderte Objekte', async () => {
    let title = 'A';
    await start(layer('a', async () => [item('1', { title }), item('2')], { persist: true }));
    await settle(1);
    await refreshLayer('a');
    title = 'B';
    await refreshLayer('a');
    const sent = rpc.mock.calls.filter(([c]) => c === 'events.upsert_many').map(([, a]) => a.events.map((e: { id: string }) => e.id));
    expect(sent).toEqual([['1', '2'], ['1']]);
  });
  it('sendet beim Speichern nur gelieferte Werte, damit ein ärmerer Abruf nichts Bekanntes löscht (Befund 9)', async () => {
    await start(layer('a', async () => [item('karg'), item('voll', { severity: 0, summary: 'S', status: 'aktiv', country: 'DE', eventTime: 5, url: 'https://x.example' })], { persist: true }));
    await settle(1);
    const events: Record<string, unknown>[] = rpc.mock.calls.find(([c]) => c === 'events.upsert_many')![1].events;
    const [karg, voll] = ['karg', 'voll'].map((id) => events.find((e) => e.id === id)!);
    for (const key of ['severity', 'summary', 'status', 'event_time', 'published_at', 'country', 'region', 'url', 'group_key', 'geometry_json', 'type']) {
      expect(karg[key], key).toBeUndefined();
    }
    expect(karg).toMatchObject({ id: 'karg', layer_id: 'a', source_id: 'src', title: 'karg', lat: 52, lon: 10 });
    expect(voll).toMatchObject({ severity: 0, summary: 'S', status: 'aktiv', country: 'DE', event_time: 5, url: 'https://x.example' });
  });
});

describe('Ende eines Ereignisses und geleerte Felder (N6)', () => {
  type Seen = { layerId: string; groups: { sourceId: string; ids: string[]; seenAt: number; complete: boolean }[] };
  const sightings = (): Seen[] => rpc.mock.calls.filter(([c]) => c === 'events.mark_seen').map(([, a]) => a);
  const saved = (): Record<string, any>[] => rpc.mock.calls.filter(([c]) => c === 'events.upsert_many').flatMap(([, a]) => a.events);
  /** Ebene, deren Objekte aus einem Abruf über `fetchSource` stammen, wie bei echten Adaptern */
  const listed = (source = 'src', extra: Partial<GeoItem> = {}): NonNullable<LayerDef['load']> => async ({ signal }) => {
    const r = await fetchSource(source, { url: `https://example.org/${source}`, expect: 'json', signal, validate: (b) => b as (string | Partial<GeoItem> & { id: string })[] });
    return r.data.map((x) => (typeof x === 'string' ? item(x, { sourceId: source, fetchedAt: r.fetchedAt, ...extra }) : item(x.id, { sourceId: source, fetchedAt: r.fetchedAt, ...extra, ...x })));
  };

  it('meldet nach jedem vollständigen Abruf, was die Quelle noch führt, auch wenn sich nichts geändert hat', async () => {
    let list = ['1', '2'];
    core({ 'net.fetch': () => netResponse(list, { fetchedAt: Date.now() }) });
    await start(layer('a', listed(), { persist: true }));
    await settle(1);
    expect(sightings()).toEqual([{ layerId: 'a', groups: [{ sourceId: 'src', ids: ['1', '2'], seenAt: NOW, complete: true }] }]);
    list = ['2'];
    await settle(1000);
    const later = Date.now();
    await refreshLayer('a');
    await settle(1);
    // die zurückgezogene Warnung wird nicht mehr geschrieben: nur diese Meldung sagt dem Kern, dass sie fehlt
    expect(saved().map((e) => e.id)).toEqual(['1', '2']);
    expect(later).toBeGreaterThan(NOW + 1000);
    expect(sightings()[1]).toEqual({ layerId: 'a', groups: [{ sourceId: 'src', ids: ['2'], seenAt: later, complete: true }] });
    list = [];
    await refreshLayer('a');
    await settle(1);
    expect(sightings()[2].groups).toEqual([{ sourceId: 'src', ids: [], seenAt: expect.any(Number), complete: true }]);
  });

  it('wertet einen veralteten Stand nicht als Abruf', async () => {
    core({ 'net.fetch': () => netResponse(['1'], { fromCache: true, stale: true, fetchedAt: NOW - HOUR, staleReason: { code: 'http_status', status: 503, message: 'x' } }) });
    await start(layer('a', listed(), { persist: true }));
    await settle(1);
    expect(getLayer('a')).toMatchObject({ total: 1, stale: true });
    expect(sightings()).toEqual([]);
  });

  it('wertet einen fehlgeschlagenen Abruf nicht als leere Liste', async () => {
    core({ 'net.fetch': () => { throw new CoreError({ code: 'http_status', message: 'HTTP 500', detail: { status: 500 } }); } });
    await start(layer('a', listed(), { persist: true }));
    await settle(1);
    expect(getLayer('a').status).toBe('error');
    expect(sightings()).toEqual([]);
  });

  it('beendet nichts für eine Quelle, von der ein Teilabruf scheiterte, den der Adapter selbst abfängt', async () => {
    resetCore([sourceDef('src'), sourceDef('zwei')]);
    core({ 'net.fetch': (r) => { if (r.url.endsWith('/zwei')) throw new CoreError({ code: 'timeout', message: 'timeout' }); return netResponse(['1']); } });
    const [first, second] = [listed('src'), listed('zwei')];
    const load: LayerDef['load'] = async (ctx) => [...await first(ctx), ...await second(ctx).catch(() => [])];
    await start(layer('a', load, { persist: true, sourceIds: ['src', 'zwei'] }));
    await settle(1);
    expect(getLayer('a')).toMatchObject({ status: 'ok', total: 1 });
    // die zweite Quelle lieferte nichts: Das ist kein „alles beendet", sie taucht gar nicht als vollständig auf
    expect(sightings()).toEqual([{ layerId: 'a', groups: [{ sourceId: 'src', ids: ['1'], seenAt: expect.any(Number), complete: true }] }]);
  });

  it.each([
    ['nur den Kartenausschnitt lädt', { bboxDependent: true }],
    ['erst ab einer Zoomstufe lädt', { minZoom: 3 }],
    ['nach dem Zeitraum lädt', { timeFiltered: true }],
  ] as [string, Partial<LayerDef>][])('meldet keinen Bestand für eine Ebene, die %s', async (_, p) => {
    core({ 'net.fetch': () => netResponse(['1']) });
    await start(layer('a', listed(), { persist: true, ...p }));
    await settle(1);
    expect(saved().map((e) => e.id)).toEqual(['1']);
    expect(sightings()).toEqual([]);
  });

  it('hält eine Liste nie für vollständig, wenn der Adapter das Signal nicht weiterreicht', async () => {
    await start(layer('a', async () => [item('1')], { persist: true }));
    await settle(1);
    expect(sightings()).toEqual([{ layerId: 'a', groups: [{ sourceId: 'src', ids: ['1'], seenAt: NOW, complete: false }] }]);
  });

  it('leert Felder, die dieselbe Quelle für dasselbe Objekt nicht mehr liefert', async () => {
    let list: unknown[] = [{ id: 'w', title: 'Sturmflut', summary: 'Gefahr', status: 'aktiv', region: 'Kiel', url: 'https://x.example', eventTime: 5, severity: 3 }, { id: 'x', summary: 'bleibt' }];
    core({ 'net.fetch': () => netResponse(list) });
    await start(layer('a', listed(), { persist: true }));
    await settle(1);
    expect(saved().every((e) => e.clear === undefined)).toBe(true);
    list = [{ id: 'w', title: 'Entwarnung', severity: 0 }, { id: 'x', summary: 'bleibt' }];
    await refreshLayer('a');
    await settle(1);
    const update = saved().at(-1)!;
    expect(update).toMatchObject({ id: 'w', title: 'Entwarnung', severity: 0 });
    expect([...update.clear].sort()).toEqual(['event_time', 'region', 'status', 'summary', 'url']);
    expect(saved()).toHaveLength(3);
  });

  it('leert nichts, wenn ein Teilabruf der Quelle scheiterte (Einzelheiten fehlen dann nur diesmal)', async () => {
    let detail = true;
    core({ 'net.fetch': (r) => { if (r.url.endsWith('/detail') && !detail) throw new CoreError({ code: 'timeout', message: 'timeout' }); return netResponse(['w']); } });
    const base = listed();
    const load: LayerDef['load'] = async (ctx) => {
      const items = await base(ctx);
      const text = await fetchSource('src', { url: 'https://example.org/detail', expect: 'json', signal: ctx.signal, validate: () => 'Gefahr' }).then((r) => r.data, () => undefined);
      return items.map((i) => ({ ...i, summary: text }));
    };
    await start(layer('a', load, { persist: true }));
    await settle(1);
    expect(saved()[0]).toMatchObject({ id: 'w', summary: 'Gefahr' });
    detail = false;
    await refreshLayer('a');
    await settle(1);
    expect(saved().at(-1)).toMatchObject({ id: 'w' });
    expect(saved().at(-1)!.clear).toBeUndefined();
    expect(sightings().at(-1)!.groups[0].complete).toBe(false);
  });
});

describe('Historie', () => {
  const row = (id: string, t: number) => ({ id, layer_id: 'a', source_id: 'src', title: id, type: '', severity: 1, event_time: t, fetched_at: t, lat: 52, lon: 10, props_json: { $: { sourceName: 'Quelle' }, mag: 3 } });

  it('zeigt nur gespeicherte Ereignisse des Zeitraums und nie Live-Daten', async () => {
    const load = vi.fn(async () => [item('live')]);
    core({ 'events.query': () => [row('im', NOW - 30 * HOUR), row('danach', NOW - 20 * HOUR)] });
    await start(layer('a', load, { persist: true }), layer('ohne', async () => [item('l2')]), layer('kabel', async () => [item('k')], { timeless: true }));
    load.mockClear();
    useMap.setState({ playhead: NOW - 24 * HOUR });
    expect(getLayer('a').items).toEqual([]);
    await settle(1);
    expect(getLayer('a')).toMatchObject({ status: 'ok', historic: true, total: 1 });
    expect(getLayer('a').items[0]).toMatchObject({ id: 'im', sourceName: 'Quelle', props: { mag: 3 } });
    expect(getLayer('ohne')).toMatchObject({ status: 'blocked', items: [] });
    expect(getLayer('ohne').note?.de).toContain('kein Verlauf');
    expect(getLayer('kabel')).toMatchObject({ status: 'ok', historic: false, total: 1 });
    expect(load).not.toHaveBeenCalled();
    useMap.setState({ playhead: null });
    expect(getLayer('a').items.map((i) => i.id)).toEqual(['live']);
  });
  it('ordnet Ereignisse ohne eigene Zeit dem ersten Abruf zu, nicht dem letzten', async () => {
    // zuerst vor 30 Stunden gesehen, seither bei jedem Abruf wieder: Der Kern liefert es für das alte Fenster
    const undated = { ...row('ohne-zeit', NOW - 30 * HOUR), event_time: null, published_at: null, first_seen_at: NOW - 30 * HOUR, fetched_at: NOW - HOUR };
    core({ 'events.query': () => [undated] });
    await start(layer('a', async () => [], { persist: true }));
    useMap.setState({ playhead: NOW - 24 * HOUR });
    await settle(1);
    expect(getLayer('a')).toMatchObject({ status: 'ok', historic: true, total: 1 });
    expect(getLayer('a').items[0]).toMatchObject({ id: 'ohne-zeit', fetchedAt: NOW - HOUR });
  });
  it('meldet klar, wenn nichts gespeichert ist', async () => {
    await start(layer('a', async () => [item('live')], { persist: true }));
    useMap.setState({ playhead: NOW - 240 * HOUR });
    await settle(1);
    expect(getLayer('a')).toMatchObject({ status: 'empty', historic: true });
    expect(getLayer('a').note?.de).toContain('nichts gespeichert');
  });
});

describe('storedFreshness (Ebenen, die nur Gespeichertes lesen)', () => {
  it('nimmt den letzten erfolgreichen Abruf der Quellen, nicht das Alter des neuesten Objekts', async () => {
    const { storedFreshness } = await import('./layer-runtime');
    const { useSources } = await import('./source');
    const now = Date.UTC(2026, 11, 19, 0, 28);
    const before = useSources.getState().byId;
    try {
      useSources.setState({ byId: { ...before, 'src-a': { ...(before['src-a'] ?? {}), lastOkAt: now - 40_000 } as any, 'src-b': { ...(before['src-b'] ?? {}), lastOkAt: now - 3_600_000 } as any } });
      expect(storedFreshness({ sourceIds: ['src-a', 'src-b'] }, now)).toBe(now - 40_000);
      expect(storedFreshness({ sourceIds: ['src-b'] }, now)).toBe(now - 3_600_000);
      // Quelle ohne bekannten Abruf: das erfolgreiche Lesen gilt
      expect(storedFreshness({ sourceIds: ['unbekannt'] }, now)).toBe(now);
      // Uhrabweichung: nie in der Zukunft
      useSources.setState({ byId: { ...before, 'src-c': { lastOkAt: now + 5_000 } as any } });
      expect(storedFreshness({ sourceIds: ['src-c'] }, now)).toBe(now);
    } finally {
      useSources.setState({ byId: before });
    }
  });
});

describe('Operations-Fenster: eigene Ebenenliste, geteilter Zwischenspeicher (FIX2)', () => {
  afterEach(() => clearWindowLocal());

  it('lädt nur die Ebenen dieses Fensters; Umschalten speichert und sendet nichts, die Liste des Hauptfensters bleibt', async () => {
    const loads = { a: 0, b: 0 };
    register('layers', [layer('a', async () => { loads.a++; return [item('x')]; }), layer('b', async () => { loads.b++; return [item('y')]; })]);
    // geteilter Stand (Hauptfenster): a ist an
    useSettings.setState({ values: { ...DEFAULTS, 'map.layersInitialised': true, 'map.activeLayers': ['a'] }, loaded: true });
    localizeSettings(['map.activeLayers'], { 'map.activeLayers': [] });
    stop = startLayerRuntime();
    await settle(1);
    expect(loads).toEqual({ a: 0, b: 0 });
    expect(getLayer('a').status).toBe('off');
    setLayer('b', true);
    await settle(1);
    expect(loads).toEqual({ a: 0, b: 1 });
    expect(getLayer('b').status).toBe('ok');
    await settle(1000);
    expect(rpc.mock.calls.filter(([c]) => c === 'settings.set')).toEqual([]);
    expect(getSharedSetting('map.activeLayers')).toEqual(['a']);
  });

  it('planmäßige Abrufe nehmen eine gespeicherte Antwort bis zum halben Intervall; „Neu laden“ und Adapter ohne Speicher nicht', async () => {
    const asked: { url: string; ttl: number | undefined }[] = [];
    core({ 'net.fetch': (r) => { asked.push({ url: r.url, ttl: r.cacheTtlSec }); return netResponse(['1']); } });
    const load = (path: string, cacheTtlSec?: number): NonNullable<LayerDef['load']> => async ({ signal }) => {
      const r = await fetchSource('src', { url: `https://example.org/${path}`, expect: 'json', signal, cacheTtlSec, validate: (b) => b as string[] });
      return r.data.map((id) => item(`${path}-${id}`, { fetchedAt: r.fetchedAt }));
    };
    await start(layer('slow', load('slow'), { refreshSec: 600 }), layer('nocache', load('nocache', 0), { refreshSec: 600 }), layer('fast', load('fast'), { refreshSec: 60 }));
    const ttlOf = (url: string) => asked.filter((a) => a.url.endsWith(url)).map((a) => a.ttl);
    // Standard der Quelle 30 s; die Ebene alle 600 s: eine Antwort bis 300 s alt (auch aus einem anderen Fenster) genügt
    expect(ttlOf('/slow')).toEqual([300]);
    expect(ttlOf('/nocache')).toEqual([0]);
    // Intervall 60 s: die Hälfte ist nicht mehr als der Standard
    expect(ttlOf('/fast')).toEqual([30]);
    await refreshLayer('slow');
    expect(ttlOf('/slow')).toEqual([300, 30]);
    await settle(601_000);
    expect(ttlOf('/slow')).toEqual([300, 30, 300]);
    expect(ttlOf('/nocache')).toEqual([0, 0]);
  });

  it('gilt eine gespeicherte Antwort innerhalb dieser Dauer als frisch, mit ihrer echten Abrufzeit', async () => {
    const fetchedAt = NOW - 200_000;
    core({ 'net.fetch': () => netResponse(['1'], { fromCache: true, fetchedAt }) });
    await start(layer('slow', async ({ signal }) => {
      const r = await fetchSource('src', { url: 'https://example.org/slow', expect: 'json', signal, validate: (b) => b as string[] });
      return r.data.map((id) => item(id, { fetchedAt: r.fetchedAt }));
    }, { refreshSec: 600 }));
    expect(getLayer('slow')).toMatchObject({ status: 'ok', stale: false, fetchedAt });
  });
});

describe('Nachladen nach Kartenbewegung (FIX5)', () => {
  const EUROPE: [number, number, number, number] = [0, 45, 20, 60];
  const AMERICA: [number, number, number, number] = [-120, 25, -70, 50];
  const move = (bbox: [number, number, number, number], zoom = 5) => useMap.setState({ bbox, zoom });
  /** Ebene, die je Ausschnitt beim Anbieter abfragt (Adresse mit Ausschnitt), und die Zahl der Abrufe */
  function perView(sourceId: string) {
    const urls: string[] = [];
    core({ 'net.fetch': (r) => { urls.push(r.url); return netResponse([r.url]); } });
    const load: NonNullable<LayerDef['load']> = async ({ bbox, signal }) => {
      const r = await fetchSource(sourceId, { url: `https://example.org/q?bbox=${bbox.join(',')}`, expect: 'json', signal, validate: (b) => b as string[] });
      return [item(`v:${bbox.join(',')}`, { fetchedAt: r.fetchedAt, lat: (bbox[1] + bbox[3]) / 2, lon: (bbox[0] + bbox[2]) / 2 })];
    };
    return { urls, load };
  }

  it('Standardabstand für andere Ausschnitte: 10 s, nie mehr als minIntervalSec; Kontingent: minIntervalSec; Listen: 0', () => {
    expect(viewportGapSec(sourceDef('a', { minIntervalSec: 600 }))).toBe(10);
    expect(viewportGapSec(sourceDef('a', { minIntervalSec: 2 }))).toBe(2);
    expect(viewportGapSec(sourceDef('a'))).toBe(0);
    expect(viewportGapSec(sourceDef('a', { minIntervalSec: 900, dailyQuota: 200 }))).toBe(900);
    expect(viewportGapSec(sourceDef('a', { minIntervalSec: 600, minViewportGapSec: 0 }))).toBe(0);
    expect(viewportGapSec(undefined)).toBe(0);
  });

  it('Kontinentwechsel lädt sofort nach kurzer Ruhe, nicht erst nach dem Mindestabstand der Quellen (600 s)', async () => {
    resetCore([sourceDef('liste', { minIntervalSec: 600, minViewportGapSec: 0 }), sourceDef('windy', { minIntervalSec: 60 })]);
    const seen: Record<string, number[][]> = { liste: [], windy: [] };
    const catalog = layer('katalog', async ({ bbox }) => { seen.liste.push(bbox); return [item('k')]; }, { sourceIds: ['liste'], bboxDependent: true, refreshSec: 600 });
    const windy = layer('windy', async ({ bbox }) => { seen.windy.push(bbox); return [item('w')]; }, { sourceIds: ['windy'], bboxDependent: true, refreshSec: 480 });
    await start(catalog, windy);
    expect(seen.liste).toEqual([EUROPE]);
    // Liste, die ganz geladen und lokal ausgeschnitten wird: gleich nach der Ruhe
    await settle(2_000);
    move(AMERICA, 4.2);
    await settle(400);
    expect(seen.liste).toHaveLength(1); // noch in Bewegung bzw. Ruhezeit
    await settle(400);
    expect(seen.liste).toEqual([EUROPE, AMERICA]);
    // Quelle mit Abruf je Ausschnitt (minIntervalSec 60): frühestens 10 s nach dem letzten Laden
    expect(seen.windy).toEqual([EUROPE]);
    await settle(8_000);
    expect(seen.windy).toEqual([EUROPE, AMERICA]);
  });

  it('verschiedene Ausschnitte frühestens im Abstand minViewportGapSec, Abrufe des Anbieters entsprechend', async () => {
    resetCore([sourceDef('svc', { minIntervalSec: 300 })]);
    const { urls, load } = perView('svc');
    await start(layer('a', load, { sourceIds: ['svc'], bboxDependent: true, refreshSec: 600 }));
    expect(urls).toHaveLength(1);
    // alle 2 s ein neuer Ausschnitt, eine Minute lang: höchstens ein Abruf je 10 s
    for (let i = 1; i <= 30; i++) { move([i * 10 - 180, -10, i * 10 - 160, 10]); await settle(2_000); }
    await settle(12_000);
    expect(urls.length).toBeGreaterThanOrEqual(6);
    expect(urls.length).toBeLessThanOrEqual(8);
    // der zuletzt gewählte Ausschnitt ist geladen
    expect(urls.at(-1)).toContain([300 - 180, -10, 300 - 160, 10].join(','));
  });

  it('dasselbe Gebiet hin und her löst keinen neuen Abruf aus', async () => {
    resetCore([sourceDef('svc', { minIntervalSec: 300 })]);
    const { urls, load } = perView('svc');
    await start(layer('a', load, { sourceIds: ['svc'], bboxDependent: true, refreshSec: 600 }));
    const B: [number, number, number, number] = [40, 45, 60, 60];
    expect(urls).toHaveLength(1);
    await settle(20_000);
    move(B);
    await settle(1_000);
    expect(urls).toHaveLength(2); // neuer Ausschnitt: geladen, ohne 300 s zu warten
    expect(getLayer('a').items.map((i) => i.id)).toEqual([`v:${B.join(',')}`]);
    // zurück, wieder hin, kleine Verschiebungen innerhalb: kein Abruf, die Ebene zeigt den Stand des jeweiligen Ausschnitts
    move([2, 46, 18, 58]);
    await settle(1_000);
    expect(getLayer('a').items.map((i) => i.id)).toEqual([`v:${EUROPE.join(',')}`]);
    move(B);
    await settle(1_000);
    move([41, 46, 59, 59]);
    await settle(1_000);
    move(EUROPE);
    await settle(1_000);
    move(B);
    await settle(30_000);
    expect(urls).toHaveLength(2);
    expect(getLayer('a').items.map((i) => i.id)).toEqual([`v:${B.join(',')}`]);
    // nach Ablauf von minIntervalSec gilt der alte Stand nicht mehr: dann wird neu gefragt
    await settle(300_000);
    move(EUROPE);
    await settle(1_000);
    expect(urls).toHaveLength(3);
    expect(urls.at(-1)).toContain(EUROPE.join(','));
  });

  it('startet neben einer laufenden Ladung keine zweite und lädt den neuen Ausschnitt danach', async () => {
    resetCore([sourceDef('liste', { minIntervalSec: 600, minViewportGapSec: 0 })]);
    const done: ((v: GeoItem[]) => void)[] = [];
    const signals: AbortSignal[] = [];
    const boxes: number[][] = [];
    const load = vi.fn((ctx: { bbox: number[]; signal: AbortSignal }) => { boxes.push(ctx.bbox); signals.push(ctx.signal); return new Promise<GeoItem[]>((r) => done.push(r)); });
    await start(layer('a', load, { sourceIds: ['liste'], bboxDependent: true }));
    move(AMERICA);
    await settle(5_000);
    expect(load).toHaveBeenCalledTimes(1);
    expect(signals[0].aborted).toBe(false);
    done[0]([item('europa')]);
    await settle(1);
    expect(load).toHaveBeenCalledTimes(2);
    expect(boxes[1]).toEqual(AMERICA);
    done[1]([item('amerika')]);
    await settle(1);
    expect(getLayer('a').items.map((i) => i.id)).toEqual(['amerika']);
  });

  it('Quellen mit Tageskontingent behalten ihren Mindestabstand auch für andere Ausschnitte', async () => {
    resetCore([sourceDef('flug', { minIntervalSec: 30, dailyQuota: 500 })]);
    const { urls, load } = perView('flug');
    await start(layer('a', load, { sourceIds: ['flug'], bboxDependent: true, refreshSec: 600 }));
    for (let i = 1; i <= 60; i++) { move([i * 5 - 180, -10, i * 5 - 160, 10]); await settle(2_000); }
    await settle(1_000);
    // 121 s Bewegung, Abstand 30 s: höchstens 1 + 4 Abrufe
    expect(urls.length).toBeLessThanOrEqual(5);
    expect(urls.length).toBeGreaterThanOrEqual(4);
  });
});

describe('Nachladen nach Kartenbewegung: gemerkter Stand und laufende Ladung (FIX5)', () => {
  it('zeigt nach Rückkehr den gemerkten Stand, auch wenn die Ladung des anderen Ausschnitts erst danach fertig wird', async () => {
    resetCore([sourceDef('svc', { minIntervalSec: 300, minViewportGapSec: 0 })]);
    const A: [number, number, number, number] = [0, 45, 20, 60];
    const B: [number, number, number, number] = [40, 45, 60, 60];
    const pending: { bbox: number[]; resolve: () => void }[] = [];
    core({ 'net.fetch': (r) => new Promise((resolve) => pending.push({ bbox: [], resolve: () => resolve(netResponse([r.url])) })) });
    const load: NonNullable<LayerDef['load']> = async ({ bbox, signal }) => {
      const r = await fetchSource('svc', { url: `https://example.org/q?bbox=${bbox.join(',')}`, expect: 'json', signal, validate: (b) => b as string[] });
      return [item(`v:${bbox.join(',')}`, { fetchedAt: r.fetchedAt })];
    };
    register('layers', [layer('a', load, { sourceIds: ['svc'], bboxDependent: true, refreshSec: 600 })]);
    useSettings.setState({ values: { ...DEFAULTS, 'map.layersInitialised': true, 'map.activeLayers': ['a'] }, loaded: true });
    stop = startLayerRuntime();
    await settle(1);
    pending[0].resolve();
    await settle(1);
    expect(getLayer('a').items.map((i) => i.id)).toEqual([`v:${A.join(',')}`]);
    useMap.setState({ bbox: B });
    await settle(800);
    expect(pending).toHaveLength(2); // B lädt
    useMap.setState({ bbox: A });
    await settle(800);
    expect(getLayer('a').items.map((i) => i.id)).toEqual([`v:${A.join(',')}`]);
    pending[1].resolve(); // B kommt nach der Rückkehr an
    await settle(800);
    expect(getLayer('a').items.map((i) => i.id)).toEqual([`v:${A.join(',')}`]);
    expect(pending).toHaveLength(2);
  });
});
