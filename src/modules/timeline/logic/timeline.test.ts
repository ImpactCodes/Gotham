import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row } from '@/core/contracts';
import { useMap } from '@/core/store';
import { advance, axisRange, buildTimeline, condense, earliestStored, historicalAt, usePlayback, type PlacedEntry } from './index';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 1);
const range = { from: T0, to: T0 + 24 * HOUR };

const ev = (id: string, p: Row): Row => ({ id, layer_id: 'seismic', source_id: 's', title: id, severity: 0, event_time: null, published_at: null, fetched_at: T0 + 23 * HOUR, first_seen_at: T0 + 22 * HOUR, ...p });
const art = (id: string, h: number, p: Row = {}): Row => ({ id, title: id, category: 'politics', published_at: T0 + h * HOUR, fetched_at: T0 + h * HOUR + 5000, ...p });

/**
 * Bildet den Rust-Kern nach (Schema 2): events.query ordnet nach COALESCE(event_time, published_at, first_seen_at),
 * events.histogram zählt nur Ereignisse mit eigener Zeit, news.volume liefert Artikel (n) und Meldungen (stories).
 */
function core(tables: Record<string, Row[]>, graph: Row = { nodes: [], edges: [], truncated: false }) {
  const match = (r: Row, [col, op, v]: any[]) => ({
    '=': () => r[col] === v, '!=': () => r[col] !== v, '>=': () => r[col] >= v, '<': () => r[col] < v,
    in: () => v.includes(r[col]), isnull: () => r[col] == null, notnull: () => r[col] != null,
  } as Record<string, () => boolean>)[op]();
  const time = (r: Row) => r.event_time ?? r.published_at ?? r.first_seen_at;
  const dated = (r: Row) => r.event_time ?? r.published_at;
  rpc.mockImplementation(async (cmd: string, a: any) => {
    const events = (tables.events ?? []).filter((r) => !a.layerIds || a.layerIds.includes(r.layer_id));
    if (cmd === 'events.query') return events.filter((r) => time(r) >= a.from && time(r) <= a.to).sort((x, y) => time(y) - time(x)).slice(0, a.limit);
    if (cmd === 'events.histogram') {
      const w = Math.ceil((a.to - a.from) / a.buckets);
      return Array.from({ length: a.buckets }, (_, i) => ({ t: a.from + i * w, n: events.filter((r) => dated(r) != null && dated(r) < a.to && Math.floor((dated(r) - a.from) / w) === i).length }));
    }
    if (cmd === 'news.volume') {
      const bucket = (r: Row) => a.from + Math.floor((r.published_at - a.from) / a.bucketMs) * a.bucketMs;
      const rows = (tables.news_articles ?? []).filter((r) => r.published_at >= a.from && r.published_at < a.to);
      const keys = [...new Set(rows.map((r) => `${bucket(r)}|${a.byCountry === false ? '' : r.country ?? ''}`))];
      return keys.map((key) => {
        const [t, country] = key.split('|');
        const part = rows.filter((r) => `${bucket(r)}|${a.byCountry === false ? '' : r.country ?? ''}` === key);
        return { t: Number(t), country: country || null, n: part.length, stories: new Set(part.map((r) => r.cluster_id ?? r.id)).size, publishers: new Set(part.map((r) => r.publisher)).size };
      });
    }
    if (cmd === 'graph.case') return graph;
    if (cmd === 'repo.list') {
      const rows = (tables[a.table] ?? []).filter((r) => (a.where ?? []).every((w: any[]) => match(r, w)));
      const o = a.orderBy?.[0];
      if (o) rows.sort((x, y) => (o.desc ? -1 : 1) * (x[o.col] - y[o.col]));
      return rows.slice(0, a.limit);
    }
    throw new Error(`unerwartet: ${cmd}`);
  });
}

beforeEach(() => { rpc.mockReset(); });

describe('buildTimeline', () => {
  it('hält Ereignis-, Veröffentlichungs- und Abrufzeit getrennt und setzt Undatiertes nicht auf die Achse', async () => {
    core({ events: [
      ev('a', { event_time: T0 + HOUR, published_at: T0 + 2 * HOUR }),
      ev('b', { published_at: T0 + 3 * HOUR }),
      ev('c', {}),
    ] });
    const t = await buildTimeline(range, { buckets: 24, include: { news: false } });
    expect(t.entries.map((e) => [e.refId, e.at, e.basis])).toEqual([['a', T0 + HOUR, 'event'], ['b', T0 + 3 * HOUR, 'published']]);
    expect(t.entries[0]).toMatchObject({ publishedAt: T0 + 2 * HOUR, fetchedAt: T0 + 23 * HOUR });
    expect(t.undated.map((e) => [e.refId, e.at])).toEqual([['c', null]]);
    expect(t.histogram.reduce((s, b) => s + b.total, 0)).toBe(2);
    expect(t.histogram[23].total).toBe(0); // Abrufzeit von c
    expect(t.histogram[22].total).toBe(0); // erste Sichtung von c
  });

  it('zählt eine Agenturmeldung in zehn Zeitungen als eine Meldung (Befund 10)', async () => {
    core({ news_articles: [
      ...Array.from({ length: 10 }, (_, i) => art(`dpa${i}`, 5, { cluster_id: 'c-dpa', publisher: `Zeitung ${i}`, country: i < 5 ? 'DE' : null })),
      art('eigen', 5.5, { publisher: 'Blatt', country: 'DE' }),
      art('spät', 9, { cluster_id: 'c-dpa', publisher: 'Nachzügler' }),
    ] });
    const t = await buildTimeline(range, { buckets: 24, include: { events: false } });
    expect(t.histogram[5]).toMatchObject({ news: 2, total: 2 });
    expect(t.histogram[9].news).toBe(1);
    expect(t.entries).toHaveLength(12); // die Liste zeigt weiterhin jede Veröffentlichung
  });

  it('findet Undatiertes über die erste Sichtung, auch wenn die Liste gekürzt ist', async () => {
    core({ events: [
      ...Array.from({ length: 20 }, (_, i) => ev(`e${i}`, { event_time: T0 + 23 * HOUR + i })),
      ev('früh', { first_seen_at: T0 + HOUR, fetched_at: T0 + 30 * HOUR }),
      ev('außerhalb', { first_seen_at: T0 - HOUR, fetched_at: T0 + 2 * HOUR }),
    ] });
    const t = await buildTimeline(range, { buckets: 24, limit: 5, include: { news: false } });
    expect(t.undated.map((e) => e.refId)).toEqual(['früh']);
    expect(t.histogram.reduce((s, b) => s + b.events, 0)).toBe(20);
  });

  it('zählt auch bei gekürzter Liste vollständig und meldet die Kürzung', async () => {
    core({ events: [...Array.from({ length: 50 }, (_, i) => ev(`e${i}`, { event_time: T0 + i * 60_000 })), ev('x', {}), ev('y', { fetched_at: T0, first_seen_at: T0 })] });
    const t = await buildTimeline(range, { buckets: 24, limit: 10, include: { news: false } });
    expect(t.histogram[0].events).toBe(50);
    expect(t.histogram[23].events).toBe(0);
    expect(t.loadedFrom.events).toBe(T0 + 41 * 60_000);
    expect(t.undated).toHaveLength(2);
  });

  it('ordnet Spuren nach Kategorie und führt Fallobjekte ohne Doppelzählung zusammen', async () => {
    core({
      events: [ev('a', { event_time: T0 + HOUR }), ev('w', { layer_id: 'weather', event_time: T0 + HOUR })],
      news_articles: [art('n', 5)],
      case_items: [
        { id: 'i1', case_id: 'k', kind: 'event', ref_id: 'a', label: 'a', added_at: T0 + 9 * HOUR },
        { id: 'i2', case_id: 'k', kind: 'document', ref_id: 'd', label: 'Akte', added_at: T0 + 9 * HOUR },
      ],
      claims: [{ id: 'q', case_id: 'k', predicate: 'Vertrag', value: '5 Mio.', status: 'open', valid_from: T0 + 2 * HOUR }],
    }, {
      nodes: [{ id: '1', name: 'A' }, { id: '2', name: 'B' }], truncated: false,
      edges: [{ id: 'r', from_id: '1', to_id: '2', type: 'owns', valid_from: T0 + 4 * HOUR }, { id: 'r2', from_id: '1', to_id: '2', type: 'x' }],
    });
    const t = await buildTimeline(range, { caseId: 'k', buckets: 24 });
    expect(t.lanes.map((l) => l.id)).toEqual(['case:claim', 'case:relationship', 'layer:seismic', 'layer:weather', 'news:politics']);
    expect(t.entries.find((e) => e.refId === 'a')?.inCase).toBe(true);
    expect(t.entries.find((e) => e.refId === 'r')?.title).toBe('A – owns – B');
    expect(t.histogram[1]).toMatchObject({ events: 2, caseItems: 0 });
    expect(t.histogram.reduce((s, b) => s + b.total, 0)).toBe(5);
    expect(t.undated.map((e) => e.title)).toEqual(['Akte']);
  });

  it('trennt Ausfall eines Teils von „keine Einträge"', async () => {
    core({ news_articles: [art('n', 5)] });
    const ok = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (cmd: string, a: any) => { if (cmd === 'events.query') throw new Error('db'); return ok(cmd, a); });
    const t = await buildTimeline(range);
    expect(t.errors.events?.message).toBe('db');
    expect(t.errors.news).toBeUndefined();
    expect(t.entries).toHaveLength(1);
    rpc.mockRejectedValue(new Error('Kern nicht erreichbar'));
    await expect(buildTimeline(range)).rejects.toThrow('Kern nicht erreichbar');
    await expect(buildTimeline({ from: 5, to: 5 })).rejects.toThrow('leer');
  });

  it('findet den ältesten gespeicherten Zeitpunkt', async () => {
    core({ events: [ev('a', { event_time: T0 + HOUR })], news_articles: [art('n', 0.5)] });
    expect(await earliestStored()).toBe(T0 + HOUR / 2);
    core({});
    expect(await earliestStored()).toBeNull();
  });
});

describe('condense', () => {
  it('begrenzt die Markierungen und zählt gleiche Herkunft einmal', () => {
    const entries = Array.from({ length: 10_000 }, (_, i) =>
      ({ id: `e${i}`, at: i, severity: i % 4, originKey: i < 100 ? 'dpa' : null }) as PlacedEntry);
    const marks = condense(entries, 0, 10_000, 100);
    expect(marks).toHaveLength(100);
    expect(marks[0]).toMatchObject({ count: 100, independent: 1, severity: 3, from: 0, to: 100 });
    expect(marks.reduce((s, m) => s + m.count, 0)).toBe(10_000);
    expect(condense(entries.slice(7, 8), 0, 10_000, 100)[0].at).toBe(7);
  });
});

describe('Wiedergabe', () => {
  const NOW = T0 + 24 * HOUR;
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    useMap.setState({ preset: '24h', playhead: null });
    usePlayback.setState({ speed: HOUR, earliest: null });
  });
  afterEach(() => { usePlayback.getState().pause(); vi.useRealTimers(); });
  const head = () => useMap.getState().playhead;

  it('spielt ab Beginn der Achse, pausiert und setzt fort', () => {
    const p = usePlayback.getState();
    p.play();
    expect(head()).toBe(T0);
    vi.advanceTimersByTime(2000);
    expect(head()).toBe(T0 + 2 * HOUR);
    p.pause();
    vi.advanceTimersByTime(5000);
    expect(head()).toBe(T0 + 2 * HOUR);
    p.setSpeed(6 * HOUR);
    p.play();
    vi.advanceTimersByTime(1000);
    expect(head()).toBe(T0 + 8 * HOUR);
    expect(historicalAt()).toBe(T0 + 8 * HOUR);
  });

  it('springt am Ende der Achse nicht in die Gegenwart und endet bei „jetzt" live', () => {
    const s = { preset: 'custom', customFrom: T0, customTo: T0 + 2 * HOUR, playhead: null } as const;
    useMap.setState(s);
    usePlayback.getState().play();
    vi.advanceTimersByTime(10_000);
    expect(head()).toBe(T0 + 2 * HOUR);
    expect(usePlayback.getState().playing).toBe(false);
    expect(advance(NOW - 10, 20, { from: T0, to: NOW + 50 }, NOW)).toEqual({ playhead: null, stop: 'live' });
  });

  it('hält an, wenn andere Stellen auf live schalten', () => {
    usePlayback.getState().play();
    useMap.getState().setTime({ playhead: null });
    vi.advanceTimersByTime(1000);
    expect(usePlayback.getState().playing).toBe(false);
    expect(head()).toBeNull();
  });

  it('Schritte, Datumswahl und Rückkehr zu live', () => {
    const p = usePlayback.getState();
    p.step(-1);
    expect(head()).toBe(NOW - HOUR);
    p.step(1);
    expect(head()).toBeNull();
    p.seek(T0 - 100 * HOUR);
    const axis = axisRange(useMap.getState(), NOW, null);
    expect(axis.from).toBeLessThan(head()!);
    expect(axis.to).toBeGreaterThan(head()!);
    p.seek(NOW + HOUR);
    expect(head()).toBeNull();
    useMap.setState({ preset: 'custom', customFrom: T0, customTo: T0 + HOUR });
    expect(historicalAt()).toBe(T0 + HOUR);
    p.goLive();
    expect(historicalAt()).toBeNull();
  });

  it('setzt nur ganze Millisekunden (der Kern erwartet i64 in events.query)', () => {
    // Echte Uhren liefern gebrochene Werte (performance.now, Ziehen auf der Leiste)
    let clock = 1000.3;
    const perf = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    try {
      usePlayback.getState().setSpeed(60_000);
      usePlayback.getState().play();
      for (const step of [250.37, 249.81, 251.06]) { clock += step; vi.advanceTimersByTime(250); }
      expect(Number.isInteger(head())).toBe(true);
      // je Takt höchstens eine halbe Millisekunde Rundung
      expect(Math.abs(head()! - (T0 + (250.37 + 249.81 + 251.06) * 60))).toBeLessThanOrEqual(1.5);
    } finally { perf.mockRestore(); }
    expect(advance(T0 + 0.6, 10.2, range, NOW).playhead).toBe(T0 + 11);
    usePlayback.getState().seek(T0 + 1234.5);
    expect(head()).toBe(T0 + 1235);
    usePlayback.getState().step(-1);
    expect(Number.isInteger(head())).toBe(true);
  });

  it('begrenzt „Alle" auf vorhandene Daten', () => {
    const s = { ...useMap.getState(), preset: 'all' as const };
    expect(axisRange(s, NOW, T0)).toEqual({ from: T0, to: NOW });
    expect(axisRange(s, NOW, null).from).toBe(T0);
  });
});
