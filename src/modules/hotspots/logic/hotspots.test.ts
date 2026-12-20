/**
 * Hotspots (Anforderung 25): Baseline zu kurz → ehrlicher Hinweis statt Scheinwert, unabhängige Quellen gegenüber Übernahmen,
 * Landesgenauigkeit (geringer gewichtet, nie als Punkt), Warnmeldung hebt die Gefahrenlage und nicht die Medienaufmerksamkeit,
 * aufgeschlüsselte Faktoren und beitragende Meldungen, Kartenebenen. Weltmeldungen aus den Feed-Proben (Parser und Nachrichtenlogik);
 * Meldungen mit Ort in Kiel und Hamburg sind als Testeingaben gekennzeichnet.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/core/rpc', async (original) => ({ ...(await original<typeof import('@/core/rpc')>()), rpc }));

import type { Row } from '@/core/contracts';
import { loadGazetteer, parseFeed } from '@/core/parse';
import { DEFAULTS, useSettings } from '@/core/settings';
import { resetCore } from '@/core/testing';
import type { LayerContext } from '@/core/types';
import hotspotLayers, { heatItems } from '@/layers/hotspots.layers';
import { feedById } from '@/modules/news/logic';
import { countIndependent } from '@/modules/news/logic/cluster';
import { toArticle, toClusterInput } from '@/modules/news/logic/ingest';
import type { ArticleRow } from '@/modules/news/logic/types';
import { MemoryCore } from '@/modules/watchlists/logic/memory-core.test-util';
import { computeHotspots, hotspotBrief, independentSources, type Hotspot } from './index';
import { ATTENTION_WEIGHTS, MIN_BASELINE_DAYS } from './weights';

const H = 3_600_000, DAY = 24 * H;
const NOW = Date.UTC(2026, 11, 18, 12, 0);
const RANGE = { from: NOW - DAY, to: NOW };
const KIEL = { lat: 54.3233, lon: 10.1228, place: 'Kiel', country: 'DE', region: 'Schleswig-Holstein' };
const HAMBURG = { lat: 53.5511, lon: 9.9937, place: 'Hamburg', country: 'DE', region: null };

let core: MemoryCore;
let worldRows: ArticleRow[] = [];
let n = 0;

beforeAll(async () => {
  await loadGazetteer();
  for (const [file, id] of [['dw_en_top', 'dw-en-top'], ['guardian_world', 'guardian-world'], ['un_news', 'un-world'], ['aljazeera', 'aj'], ['gdacs', 'gdacs']] as const) {
    const feed = feedById(id)!;
    const items = parseFeed(readFileSync(`docs/research/samples/feed_${file}.xml`, 'utf8'), { baseUrl: feed.url });
    for (const d of await Promise.all(items.map((i) => toArticle(i, feed, Date.UTC(2026, 11, 17, 21, 10))))) if (d) worldRows.push(d.row);
  }
});

/** Gespeicherte Meldung (Testeingabe) */
function art(feedId: string, title: string, p: Partial<ArticleRow> = {}): ArticleRow {
  const feed = feedById(feedId)!;
  const id = `t${++n}`;
  return {
    id, feed_id: feedId, publisher: feed.publisher, title, summary: null, url: `https://example.org/${id}`, published_at: NOW - 2 * H, fetched_at: NOW - 2 * H + 60_000,
    scope: feed.scope, category: 'society', lang: 'de', region: null, country: null, lat: null, lon: null, place: null, priority: 0, cluster_id: id, agency: null, ...p,
  };
}
const warning = (p: Row = {}): Row => ({
  id: 'dwd-warnings:kiel-1', layer_id: 'dwd-warnings', source_id: 'dwd-warnings', type: 'STURMBÖEN', title: 'Amtliche UNWETTERWARNUNG vor ORKANBÖEN – Stadt Kiel',
  severity: 3, event_time: NOW - 3 * H, published_at: NOW - 3 * H, fetched_at: NOW - 3 * H, lat: 54.33, lon: 10.13, country: 'DE', region: 'Stadt Kiel',
  props_json: { state: 'SH', $: { sourceName: 'Deutscher Wetterdienst' } }, ...p,
});

/** Kiel: vier verschiedene Redaktionen, vier eigene Meldungen. Hamburg: eine Agenturmeldung bei fünf Verlagen plus eine weitere. */
function seedGermany(at = NOW - 2 * H) {
  core.insert('news_articles',
    art('shz', 'Kiel: Großbrand im Hafen – Feuerwehr mit 80 Kräften im Einsatz', { ...KIEL, published_at: at, category: 'schleswig-holstein' }),
    art('kn', 'Kieler Werft meldet Großauftrag für drei Fregatten', { ...KIEL, published_at: at - H, category: 'economy' }),
    art('spiegel-top', 'In Kiel streiken die Busfahrer ab Montag', { ...KIEL, published_at: at - 2 * H, category: 'economy', scope: 'DE' }),
    art('zdf-top', 'Sturmflut in Kiel: Kiellinie überspült', { ...KIEL, published_at: at - 3 * H, category: 'weather' }),
  );
  const title = 'In Hamburg beschließt der Senat neue Hafengebühren';
  for (const f of ['shz', 'kn', 'spiegel-top', 'zdf-top', 'ndr-sh']) core.insert('news_articles', art(f, title, { ...HAMBURG, cluster_id: 'agentur-hh', published_at: at, agency: 'dpa' }));
  core.insert('news_articles', art('shz', 'Hamburg: Neuer Elbtunnel-Abschnitt eröffnet', { ...HAMBURG, published_at: at - H, agency: 'dpa' }));
}

beforeEach(() => {
  n = 0;
  rpc.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
  resetCore();
  core = new MemoryCore();
  rpc.mockImplementation(core.rpc());
  core.insert('news_articles', ...worldRows.map((r) => ({ ...r, cluster_id: r.cluster_id ?? r.id, published_at: r.published_at === r.fetched_at ? r.published_at : NOW - 5 * H, fetched_at: NOW - 4 * H })));
});

const byId = (hs: Hotspot[], id: string) => hs.find((h) => h.id === id);

describe('Baseline', () => {
  it('sagt bei zu kurzer Historie „Baseline noch nicht belastbar“ statt einen Wert zu erfinden', async () => {
    seedGermany();
    // nichts vor dem Zeitraum gespeichert
    const none = await computeHotspots(RANGE, { now: NOW });
    expect(none.baseline.status).toBe('none');
    expect(none.baseline.note).toMatch(/Baseline noch nicht belastbar/);
    // zwei Tage Historie: weniger als die nötigen sieben
    core.insert('news_articles', art('kn', 'Kiel: ältere Meldung', { ...KIEL, published_at: NOW - 3 * DAY, fetched_at: NOW - 3 * DAY + 60_000 }));
    const r = await computeHotspots(RANGE, { now: NOW });
    expect(r.baseline.status).toBe('short');
    expect(r.baseline.note).toMatch(/Baseline noch nicht belastbar/);
    const kiel = byId(r.hotspots, 'area:54.0:10.0')!;
    expect(kiel.attention.unusual).toBeNull();
    expect(kiel.attention.complete).toBe(false);
    const change = kiel.attention.factors.find((f) => f.id === 'change')!;
    expect(change).toMatchObject({ value: null, raw: null, contribution: 0 });
    expect(change.note).toMatch(/Baseline noch nicht belastbar/);
    expect(kiel.baseline).toMatchObject({ status: 'short', ratio: null, expectedPerDay: null });
    expect(kiel.explanation.join('\n')).toContain('Nicht beurteilbar: Baseline noch nicht belastbar');
  });

  it('vergleicht mit dem eigenen Aufkommen, sobald genug Historie da ist', async () => {
    // 14 Tage Historie: in Kiel eine Meldung je Woche, in Hamburg täglich zwei
    core.insert('news_articles', art('shz', 'Erste gespeicherte Meldung', { ...HAMBURG, published_at: NOW - 16 * DAY, fetched_at: NOW - 16 * DAY + 60_000 }));
    for (let d = 1; d <= 14; d++) {
      const at = NOW - DAY - d * DAY + 5 * H;
      if (d % 7 === 0) core.insert('news_articles', art('kn', `Kiel Archivmeldung ${d}`, { ...KIEL, published_at: at, fetched_at: at + 60_000 }));
      for (const f of ['shz', 'zdf-top']) core.insert('news_articles', art(f, `Hamburg Archivmeldung ${d} ${f}`, { ...HAMBURG, published_at: at, fetched_at: at + 60_000 }));
    }
    seedGermany();
    core.insert('news_articles', art('zdf-top', 'Hamburg: Hafenfest im Juni', { ...HAMBURG, published_at: NOW - 5 * H }));
    const r = await computeHotspots(RANGE, { now: NOW });
    expect(r.baseline.status).toBe('ok');
    expect(r.baseline.days).toBeGreaterThanOrEqual(MIN_BASELINE_DAYS);
    const kiel = byId(r.hotspots, 'area:54.0:10.0')!;
    expect(kiel.baseline).toMatchObject({ status: 'ok', basis: 'placed', baselineStories: 2 });
    expect(kiel.baseline.ratio!).toBeGreaterThan(5);
    expect(kiel.attention.unusual).toBe(true);
    expect(kiel.attention.factors.find((f) => f.id === 'change')!.value).toBe(1);
    const hh = byId(r.hotspots, 'area:53.5:9.5')!;
    expect(hh.attention.unusual).toBe(false); // drei Gruppen bei sonst zwei je Tag: üblich
  });
});

describe('Unabhängige Quellen', () => {
  it('zählt eine Agenturmeldung bei fünf Verlagen als eine Quelle; Kopien machen keinen Hotspot', async () => {
    seedGermany();
    const r = await computeHotspots(RANGE, { now: NOW });
    const kiel = byId(r.hotspots, 'area:54.0:10.0')!;
    expect(kiel.counts).toMatchObject({ articles: 4, stories: 4, independentSources: 4 });
    // Hamburg hat mehr Meldungen (6), aber nur eine Herkunft: gleicher Titel, Agentur, Verlag
    expect(byId(r.hotspots, 'area:53.5:9.5')).toBeUndefined();
    const all = core.rows('news_articles').filter((a) => a.place === 'Hamburg') as ArticleRow[];
    expect(independentSources(all)).toBe(1);
    // Land: die vier eigenen Kieler Berichte bleiben vier Quellen, auch wenn dieselben Verlage die dpa-Meldung übernommen haben
    expect(byId(r.hotspots, 'country:DE')!.counts.independentSources).toBe(5);
    expect(kiel.attention.factors.find((f) => f.id === 'sources')!.raw).toBe(4);
  });

  it('zählt wie countIndependent des Nachrichtenmoduls', () => {
    const sets: ArticleRow[][] = [
      worldRows.slice(0, 6),
      [art('shz', 'Gleicher Titel A'), art('kn', 'Gleicher Titel A'), art('zdf-top', 'Anderer Titel B')],
      [art('ts-sh', 'Meldung eins', { cluster_id: 'c' }), art('ndr-sh', 'Meldung zwei', { cluster_id: 'c' }), art('shz', 'Laut Polizei brannte es in Kiel', { summary: 'Wie die Polizei mitteilte, brannte es.' }), art('kn', 'Feuer in Kiel', { summary: 'Laut Polizei brannte es in der Nacht.' })],
    ];
    for (const rows of sets) expect(independentSources(rows)).toBe(countIndependent(rows.map(toClusterInput)));
  });
});

describe('Geografische Genauigkeit', () => {
  it('gewichtet bloße Landesangaben geringer und zeichnet sie nie als Punkt', async () => {
    seedGermany();
    // zwei weitere Weltmeldungen, die nur das Land nennen (Testeingaben); dazu die Guardian-Probe zum Sudan
    core.insert('news_articles',
      art('dw-en-top', 'Sudan: fighting near El Fasher displaces thousands', { country: 'SD', scope: 'WORLD', lang: 'en', category: 'conflict' }),
      art('aj', 'Sudan army says it has retaken a key town', { country: 'SD', scope: 'WORLD', lang: 'en', category: 'conflict' }));
    const r = await computeHotspots(RANGE, { now: NOW });
    expect(r.totals.countryOnly).toBeGreaterThan(0); // Weltmeldungen mit Land im Titel
    const de = byId(r.hotspots, 'country:DE')!;
    expect(de.counts.preciseStories).toBe(de.counts.stories); // nur Meldungen mit Ort
    expect(de.attention.factors.find((f) => f.id === 'precision')!.value).toBe(1);
    // Land nur aus Weltmeldungen (Land im Titel, kein Ort): halbes Gewicht, keine Koordinaten, kein Gebiet
    const countryOnly = byId(r.hotspots, 'country:SD')!;
    expect(countryOnly.counts).toMatchObject({ stories: 3, preciseStories: 0, independentSources: 3 });
    const p = countryOnly.attention.factors.find((f) => f.id === 'precision')!;
    expect(p.raw).toBe(0);
    expect(p.value).toBe(0.5);
    expect(countryOnly.stories.every((s) => s.lat == null && s.precision === 'country')).toBe(true);
    expect(r.hotspots.some((h) => h.kind === 'area' && h.country === countryOnly.country)).toBe(false);
    // Heatmap nur aus Orten auf Stadtebene
    const heat = heatItems(r);
    expect(heat.length).toBeGreaterThan(0);
    const onlyCountry = new Set(r.hotspots.filter((h) => h.kind === 'country').flatMap((h) => h.stories.filter((s) => s.precision === 'country').map((s) => s.clusterId)));
    expect(heat.some((i) => onlyCountry.has(String(i.id).split(':').pop()!))).toBe(false);
    // Regionen-Ebene: Länder mit Umriss, kein Punkt am Landesmittelpunkt
    const ctx: LayerContext = { bbox: [-180, -85, 180, 85], zoom: 3, from: RANGE.from, to: RANGE.to, live: true, signal: new AbortController().signal };
    const items = await hotspotLayers.find((l) => l.id === 'intel-hotspots')!.load!(ctx);
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) expect(['Polygon', 'MultiPolygon']).toContain(i.geometry?.type);
    expect(items.find((i) => i.id === 'hotspot:country:DE')!.geometry!.type).toBe('MultiPolygon');
  });

  it('wertet automatische Einzelmeldungen (GDACS) nicht als Medienaufmerksamkeit', async () => {
    const r = await computeHotspots(RANGE, { now: NOW });
    expect(r.totals.notices).toBe(worldRows.filter((w) => w.feed_id === 'gdacs').length);
    expect(r.hotspots.flatMap((h) => h.stories).some((s) => /GDACS|earthquake/i.test(s.publisher))).toBe(false);
  });
});

describe('Medienaufmerksamkeit und Gefahrenlage getrennt', () => {
  it('eine amtliche Warnung hebt die Gefahrenlage, nicht die Medienaufmerksamkeit', async () => {
    seedGermany();
    const without = byId((await computeHotspots(RANGE, { now: NOW })).hotspots, 'area:54.0:10.0')!;
    core.insert('events', warning());
    const withWarning = byId((await computeHotspots(RANGE, { now: NOW })).hotspots, 'area:54.0:10.0')!;
    expect(withWarning.attention.score).toBe(without.attention.score);
    expect(withWarning.attention.factors).toEqual(without.attention.factors);
    expect(without.hazard).toMatchObject({ score: 0, level: 'none' });
    expect(withWarning.hazard).toMatchObject({ score: 70, level: 'severe' });
    expect(withWarning.hazard.items[0]).toMatchObject({ source: 'Deutscher Wetterdienst', severity: 3, basis: 'official' });
  });

  it('hebt eine Region nur wegen einer Warnung hervor, ohne Medienaufmerksamkeit zu erfinden; Länder-Signale ebenso', async () => {
    core.insert('events', warning({ id: 'dwd-warnings:sylt', lat: 54.9, lon: 8.3, title: 'Amtliche UNWETTERWARNUNG vor ORKANBÖEN – Sylt' }));
    core.insert('events', warning({ id: 'dwd-warnings:alt', event_time: NOW - 3 * DAY, published_at: NOW - 3 * DAY, fetched_at: NOW - 3 * DAY, ended_at: NOW - 2 * DAY, lat: 50, lon: 8 }));
    const r = await computeHotspots(RANGE, { now: NOW, signals: [{ country: 'SY', ucdp: { events: 40, deaths: 120, coversTo: NOW - 40 * DAY }, travelLevel: 4, airspaceBulletins: [] }] });
    const sylt = byId(r.hotspots, 'area:54.5:8.0')!;
    expect(sylt.attention.score).toBe(0);
    expect(sylt.counts.stories).toBe(0);
    expect(sylt.hazard.level).toBe('severe');
    expect(sylt.label).toMatch(/^Raum .+ \(Schleswig-Holstein\)$/); // Ortsname aus dem Ortsverzeichnis statt Koordinaten
    expect(byId(r.hotspots, 'area:50.0:8.0')).toBeUndefined(); // beendet vor dem Zeitraum
    const sy = byId(r.hotspots, 'country:SY')!;
    expect(sy.hazard.items.map((i) => i.basis)).toEqual(expect.arrayContaining(['official', 'research']));
    expect(sy.hazard.level).toBe('severe');
  });
});

describe('Erklärung', () => {
  it('schlüsselt Faktoren auf und nennt die beitragenden Meldungen', async () => {
    seedGermany();
    core.insert('events', warning());
    const r = await computeHotspots(RANGE, { now: NOW, topics: ['economy'] });
    const kiel = byId(r.hotspots, 'area:54.0:10.0')!;
    expect(kiel.label).toBe('Kiel und Umgebung');
    expect(kiel.attention.factors.map((f) => f.id)).toEqual(['sources', 'change', 'recency', 'precision', 'topic']);
    expect(kiel.attention.factors.reduce((s, f) => s + f.weight, 0)).toBeCloseTo(1);
    expect(kiel.attention.score).toBeCloseTo(kiel.attention.factors.reduce((s, f) => s + f.contribution, 0), 0);
    expect(kiel.topic.matched).toBe(2); // Werft und Streik: Wirtschaft
    expect(kiel.stories.map((s) => s.publisher)).toEqual(['Schleswig-Holsteinischer Zeitungsverlag', 'Madsack/KN', 'DER SPIEGEL', 'ZDF']);
    const brief = hotspotBrief(kiel, r);
    expect(brief.mediaAttention.factors).toHaveLength(5);
    expect(brief.hazard.warnings[0].basis).toBe('amtlich');
    expect(brief.caveats.join(' ')).toMatch(/Baseline noch nicht belastbar/);
    expect(r.weights).toEqual({ ...ATTENTION_WEIGHTS });
    expect(kiel.explanation.join('\n')).toMatch(/Unabhängige Quellen: 4 unabhängige Quelle\(n\)/);
  });

  it('lehnt einen ungültigen Zeitraum ab und kürzt „Alle“ auf 30 Tage', async () => {
    await expect(computeHotspots({ from: NOW, to: NOW - H }, { now: NOW })).rejects.toThrow(/Zeitraum/);
    const r = await computeHotspots({ from: 0, to: NOW }, { now: NOW });
    expect(r.rangeClamped).toBe(true);
    expect(r.range.from).toBe(NOW - 30 * DAY);
  });
});
