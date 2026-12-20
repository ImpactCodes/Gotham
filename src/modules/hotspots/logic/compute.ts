/**
 * Global Event Hotspots (Anforderung 25): Regionen mit ungewöhnlich hoher öffentlicher Nachrichtenaktivität, berechnet nur
 * aus lokal Gespeichertem (Meldungen in `news_articles`, amtliche Warnungen in `events`). Keine eigenen Abrufe.
 *
 * Regionen: Länder (Land des Geschehens laut Titel) und Gebiete von 0,5° für Meldungen mit Ort auf Stadtebene. Meldungen mit
 * bloßer Landesangabe zählen nur im Land und dort mit halbem Gewicht; sie erscheinen nie als Punkt. Meldungen ohne erkennbaren
 * Ort (Regionalfeeds ohne Ortsangabe im Titel, Befund N13) zählen nirgends und stehen in `totals.unlocated`.
 *
 * Medienaufmerksamkeit und Gefahrenlage sind zwei getrennte Werte (`weights.ts`). Jeder Hotspot nennt seine Faktoren mit
 * Rohwert, Gewicht und Beitrag sowie die beitragenden Meldungen, damit Oberfläche und GOTHAM AI erklären können, warum eine
 * Region hervorgehoben ist.
 */
import type { Row } from '@/core/contracts';
import { countryByIso2, loadGazetteer, locate } from '@/core/parse';
import { fmtNum } from '@/core/format';
import { rpc } from '@/core/rpc';
import { getSetting } from '@/core/settings';
import type { BBox } from '@/core/types';
import { categoryLabel } from '@/modules/news/logic/categories';
import { feedById } from '@/modules/news/logic/feeds';
import { present } from '@/modules/news/logic/query';
import type { ArticleRow } from '@/modules/news/logic/types';
import { matchTerm, parseTerms, prepare } from '@/modules/watchlists/logic/match';
import { stateAt } from '@/modules/watchlists/logic/regions';
import { independentSources } from './independence';
import type {
  AttentionLevel, BaselineInfo, BaselineStatus, Factor, HazardItem, HazardLevel, Hotspot, HotspotOptions, HotspotRange, HotspotResult, StoryRef,
} from './types';
import {
  ATTENTION_LEVELS, ATTENTION_WEIGHTS, BASELINE_PSEUDO_STORIES, CELL_DEG, CHANGE_FULL_RATIO, COUNTRY_PRECISION_WEIGHT, HAZARD_COUNT_BONUS,
  HAZARD_COUNT_BONUS_MAX, HAZARD_LOOKBACK_MS, HAZARD_SEVERITY_SCORE, MAX_ARTICLES, MAX_RANGE_DAYS, MIN_BASELINE_DAYS, MIN_SOURCES, MIN_STORIES,
  OFFICIAL_WARNING_LAYERS, OFFICIAL_WARNING_SOURCES, RECENCY_HALF_LIFE, SOURCES_SCALE, SPARSE_BASELINE_STORIES, TOPIC_MIN_STORIES, UNUSUAL_RATIO,
} from './weights';

const DAY = 86_400_000;
const HAZARD_LEVELS: HazardLevel[] = ['none', 'minor', 'moderate', 'severe', 'extreme'];
const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
/** Zahl für Sätze: deutsche Schreibweise, höchstens eine Nachkommastelle */
const dec = (v: number) => { const r = round(v, 1); return fmtNum(r, Number.isInteger(r) ? 0 : 1); };
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const normLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

interface Located { row: ArticleRow; precision: 'city' | 'country'; country: string | null; cell: string | null }
interface Region {
  id: string; kind: 'country' | 'area'; country: string | null; cell?: [number, number];
  articles: Located[];
  hazards: HazardItem[];
}

export const cellOf = (lat: number, lon: number): [number, number] => [Math.floor(lat / CELL_DEG) * CELL_DEG, Math.floor(lon / CELL_DEG) * CELL_DEG];
export const cellKey = ([lat, lon]: [number, number]) => `area:${lat.toFixed(1)}:${lon.toFixed(1)}`;
export const cellBox = ([lat, lon]: [number, number]): BBox => [lon, lat, lon + CELL_DEG, lat + CELL_DEG];

export async function computeHotspots(range: HotspotRange, opts: HotspotOptions = {}): Promise<HotspotResult> {
  const now = opts.now ?? Date.now();
  if (!(Number.isFinite(range.from) && Number.isFinite(range.to) && range.to > range.from)) throw new RangeError('Zeitraum ungültig: „von“ muss vor „bis“ liegen');
  const to = range.to;
  const from = Math.max(range.from, to - MAX_RANGE_DAYS * DAY);
  const rangeMs = Math.max(to - from, 60_000);
  const baselineDays = Math.max(1, Math.min(90, Math.round(opts.baselineDays ?? getSetting('hotspots.baselineDays') ?? 14)));

  const [first] = await rpc('repo.list', { table: 'news_articles', orderBy: [{ col: 'fetched_at' }], limit: 1 });
  const storedSince: number | null = first?.fetched_at ?? null;
  const baseStart = Math.max(from - baselineDays * DAY, storedSince ?? from);
  const baseDays = Math.max(0, (from - baseStart) / DAY);
  const baseStatus: BaselineStatus = storedSince == null || baseDays <= 0 ? 'none' : baseDays < MIN_BASELINE_DAYS ? 'short' : 'ok';

  await loadGazetteer();
  const [rows, warnings, countryNow, countryBase, placedBase] = await Promise.all([
    rpc('repo.list', { table: 'news_articles', where: [['published_at', '>=', from], ['published_at', '<=', to]], orderBy: [{ col: 'published_at', desc: true }], limit: MAX_ARTICLES }) as Promise<ArticleRow[]>,
    rpc('events.query', { layerIds: OFFICIAL_WARNING_LAYERS, from: from - HAZARD_LOOKBACK_MS, to, limit: 5000 }),
    rpc('news.volume', { from, to: to + 1, bucketMs: to + 1 - from, byCountry: true }),
    baseStatus === 'none' ? Promise.resolve([]) : rpc('news.volume', { from: baseStart, to: from, bucketMs: from - baseStart, byCountry: true }),
    baseStatus === 'none' ? Promise.resolve([] as ArticleRow[])
      : rpc('repo.list', { table: 'news_articles', where: [['lat', 'notnull'], ['published_at', '>=', baseStart], ['published_at', '<', from]], limit: MAX_ARTICLES }) as Promise<ArticleRow[]>,
  ]);

  // ── Meldungen verorten ─────────────────────────────────────────────────
  const regions = new Map<string, Region>();
  const region = (id: string, kind: Region['kind'], country: string | null, cell?: [number, number]) =>
    regions.get(id) ?? regions.set(id, { id, kind, country, cell, articles: [], hazards: [] }).get(id)!;
  const totals = { articles: rows.length, considered: 0, notices: 0, unlocated: 0, countryOnly: 0, precise: 0, stories: 0, warnings: 0, regions: 0 };
  const allStories = new Set<string>();
  let tick = performance.now();
  for (const r of rows) {
    if (performance.now() - tick > 40) { await yieldToUi(); tick = performance.now(); }
    const feed = feedById(r.feed_id);
    // Automatische Einzelmeldungen (GDACS, USGS, Eurostat) sind amtliche Daten, keine Medienaufmerksamkeit
    if (feed?.notices) { totals.notices++; continue; }
    totals.considered++;
    const a = present(r, now);
    const regional = !!feed && (!!feed.region || feed.source === 'news-presseportal');
    if (r.lat != null && r.lon != null && Number.isFinite(r.lat) && Number.isFinite(r.lon)) {
      const country = a.scene.country ?? r.country ?? null;
      const cell = cellOf(r.lat, r.lon);
      const loc: Located = { row: r, precision: 'city', country, cell: cellKey(cell) };
      region(cellKey(cell), 'area', country, cell).articles.push(loc);
      if (country) region(`country:${country}`, 'country', country).articles.push(loc);
      totals.precise++;
    } else {
      const country = a.scene.country ?? (regional ? safeLocate(r.title) : null);
      if (!country) { totals.unlocated++; continue; }
      region(`country:${country}`, 'country', country).articles.push({ row: r, precision: 'country', country, cell: null });
      totals.countryOnly++;
    }
    allStories.add(r.cluster_id ?? r.id);
  }
  totals.stories = allStories.size;

  // ── amtliche Warnungen ─────────────────────────────────────────────────
  for (const e of warnings) {
    if (!OFFICIAL_WARNING_SOURCES.includes(e.source_id) || !activeDuring(e, from, to)) continue;
    totals.warnings++;
    const item: HazardItem = {
      kind: 'warning', id: e.id, title: e.title, source: e.props_json?.$?.sourceName ?? e.source_id, severity: Math.max(0, Math.min(4, e.severity ?? 0)),
      at: e.event_time ?? e.published_at ?? e.first_seen_at ?? null, url: e.url ?? null, basis: 'official',
    };
    if (e.lat != null && e.lon != null) { const cell = cellOf(e.lat, e.lon); region(cellKey(cell), 'area', e.country ?? null, cell).hazards.push(item); }
    if (e.country) region(`country:${e.country}`, 'country', e.country).hazards.push(item);
  }
  for (const s of opts.signals ?? []) {
    const items = signalItems(s);
    if (items.length) region(`country:${s.country}`, 'country', s.country).hazards.push(...items);
  }

  // ── Baseline je Region ─────────────────────────────────────────────────
  const storiesBy = (list: { country: string | null; stories: number }[]) => {
    const m = new Map<string, number>();
    for (const r of list) if (r.country) m.set(r.country.toUpperCase(), (m.get(r.country.toUpperCase()) ?? 0) + r.stories);
    return m;
  };
  const nowByCountry = storiesBy(countryNow), baseByCountry = storiesBy(countryBase);
  const baseByCell = new Map<string, Set<string>>();
  for (const r of placedBase) {
    if (feedById(r.feed_id)?.notices || r.lat == null || r.lon == null) continue;
    const k = cellKey(cellOf(r.lat, r.lon));
    (baseByCell.get(k) ?? baseByCell.set(k, new Set()).get(k)!).add(r.cluster_id ?? r.id);
  }
  const topics = topicMatcher(opts.topics ?? []);

  // ── Hotspots ───────────────────────────────────────────────────────────
  const out: Hotspot[] = [];
  let since = performance.now();
  for (const reg of regions.values()) {
    // Läuft im Fenster: lange Rechnungen in Stücken, damit die Oberfläche bedienbar bleibt
    if (performance.now() - since > 40) { await yieldToUi(); since = performance.now(); }
    const h = buildHotspot(reg, { from, to, rangeMs, baseDays, baseStatus, nowByCountry, baseByCountry, baseByCell, topics });
    const candidate = (h.counts.stories >= MIN_STORIES && h.counts.independentSources >= MIN_SOURCES) || HAZARD_LEVELS.indexOf(h.hazard.level) >= 2;
    if (candidate) out.push(h);
  }
  out.sort((a, b) => b.attention.score - a.attention.score || b.hazard.score - a.hazard.score || a.id.localeCompare(b.id));
  const hotspots = out.slice(0, Math.max(1, opts.limit ?? 60));
  // Gebiete ohne Ortsnamen aus Meldungen (nur Warnungen): nächster Ort des Ortsverzeichnisses in Deutschland
  for (const h of hotspots) {
    if (h.kind !== 'area' || !h.label.startsWith('Gebiet ')) continue;
    const near = await stateAt(h.lat, h.lon, 40).catch(() => null);
    if (near) {
      h.label = `Raum ${near.place} (${near.state.name})`;
      h.explanation[0] = h.explanation[0].replace(/^Gebiet [^:]+:/, `${h.label}:`);
    }
  }
  totals.regions = hotspots.length;
  const note = baseStatus === 'ok'
    ? `Baseline: ${dec(baseDays)} Tage gespeicherter Meldungen vor dem Zeitraum.`
    : baseStatus === 'short'
      ? `Baseline noch nicht belastbar: Gespeichert seit ${new Date(storedSince!).toISOString().slice(0, 10)}, vor dem Zeitraum liegen erst ${dec(baseDays)} von mindestens ${MIN_BASELINE_DAYS} Tagen. Ob ein Aufkommen ungewöhnlich ist, lässt sich noch nicht sagen.`
      : 'Baseline noch nicht belastbar: Vor dem Zeitraum hat die App noch keine Meldungen gespeichert.';
  return {
    range: { from, to }, rangeClamped: from > range.from, generatedAt: now,
    baseline: { status: baseStatus, storedSince, days: round(baseDays, 2), from: baseStart, note },
    hotspots, totals, truncated: rows.length >= MAX_ARTICLES,
    weights: { ...ATTENTION_WEIGHTS },
  };
}

const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function safeLocate(title: string): string | null {
  try { return locate(title)?.country ?? null; } catch { return null; }
}

/** Gilt die Warnung im Zeitraum? Beginn im Zeitraum, oder vorher begonnen und von der Quelle im Zeitraum noch geführt. */
export function activeDuring(e: Row, from: number, to: number): boolean {
  const start = e.event_time ?? e.published_at ?? e.first_seen_at ?? e.fetched_at;
  if (start == null || start > to) return false;
  if (e.ended_at != null && e.ended_at < from) return false;
  const expires = e.props_json?.expires;
  if (typeof expires === 'number' && expires < from) return false;
  if (start >= from) return true;
  return (e.last_seen_at ?? e.fetched_at) >= from;
}

function signalItems(s: NonNullable<HotspotOptions['signals']>[number]): HazardItem[] {
  const out: HazardItem[] = [];
  if (s.travelLevel != null && s.travelLevel >= 3) {
    out.push({ kind: 'signal', id: `travel:${s.country}`, title: `Reisewarnung Stufe ${s.travelLevel} des US-Außenministeriums`, source: 'U.S. Department of State', severity: s.travelLevel >= 4 ? 3 : 2, at: null, url: null, basis: 'official' });
  }
  for (const b of s.airspaceBulletins) out.push({ kind: 'signal', id: `czib:${b}`, title: `Luftraum-Bulletin ${b} (EASA)`, source: 'EASA', severity: 2, at: null, url: null, basis: 'official' });
  if (s.ucdp && s.ucdp.events > 0) {
    out.push({
      kind: 'signal', id: `ucdp:${s.country}`, title: `${s.ucdp.events} dokumentierte Konfliktereignisse, ${s.ucdp.deaths} Todesopfer (UCDP, zeitversetzt)`,
      source: 'UCDP', severity: s.ucdp.deaths >= 25 ? 3 : 2, at: s.ucdp.coversTo, url: null, basis: 'research',
    });
  }
  return out;
}

type TopicMatcher = { active: boolean; test: (r: ArticleRow) => boolean; label: string };
function topicMatcher(list: string[]): TopicMatcher {
  const cats = new Set(list.filter((t) => /^[a-z-]+$/.test(t) && categoryLabel(t) !== t));
  const terms = parseTerms(list.filter((t) => !cats.has(t)));
  return {
    active: cats.size + terms.length > 0,
    label: list.join(', '),
    test: (r) => cats.has(r.category) || terms.some((t) => !!matchTerm(t, [{ field: 'title', text: prepare(r.title) }, { field: 'summary', text: prepare(r.summary) }])),
  };
}

interface BuildCtx {
  from: number; to: number; rangeMs: number; baseDays: number; baseStatus: BaselineStatus;
  nowByCountry: Map<string, number>; baseByCountry: Map<string, number>; baseByCell: Map<string, Set<string>>; topics: TopicMatcher;
}

function buildHotspot(reg: Region, c: BuildCtx): Hotspot {
  // Meldungsgruppen der Region
  const groups = new Map<string, Located[]>();
  for (const l of reg.articles) {
    const k = l.row.cluster_id ?? l.row.id;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(l);
  }
  const stories = [...groups].map(([clusterId, list]) => {
    list.sort((a, b) => b.row.published_at - a.row.published_at || a.row.id.localeCompare(b.row.id));
    const lead = list.find((l) => l.precision === 'city') ?? list[0];
    const latest = Math.max(...list.map((l) => l.row.published_at));
    return { clusterId, list, lead, latest, precise: list.some((l) => l.precision === 'city'), independent: independentSources(list.map((l) => l.row)) };
  }).sort((a, b) => b.latest - a.latest || a.clusterId.localeCompare(b.clusterId));
  const rowsAll = reg.articles.map((l) => l.row);
  const independent = independentSources(rowsAll);
  const storyCount = stories.length;
  const precise = stories.filter((s) => s.precise).length;
  const weighted = stories.reduce((n, s) => n + (s.precise ? 1 : COUNTRY_PRECISION_WEIGHT), 0);
  const factors: Factor[] = [];
  const factor = (id: Factor['id'], label: Factor['label'], raw: number | null, value: number | null, note: string) => {
    const weight = ATTENTION_WEIGHTS[id];
    factors.push({ id, label, raw: raw == null ? null : round(raw, 3), value: value == null ? null : round(value, 3), weight, contribution: round((value ?? 0) * weight * 100, 1), note });
  };

  // Unabhängige Quellen
  factor('sources', { de: 'Unabhängige Quellen', en: 'Independent sources' }, independent, storyCount ? 1 - Math.exp(-(independent - 1) / SOURCES_SCALE) : 0,
    `${independent} unabhängige Quelle(n) aus ${reg.articles.length} Meldungen von ${new Set(rowsAll.map((r) => r.publisher)).size} Redaktionen; Übernahmen derselben Meldung zählen einmal`);

  // Veränderung gegenüber der Baseline
  const baseline = baselineOf(reg, c, storyCount);
  if (baseline.status === 'ok' && baseline.ratio != null) {
    factor('change', { de: 'Veränderung zur Baseline', en: 'Change vs. baseline' }, baseline.ratio, clamp01(Math.log2(Math.max(baseline.ratio, 1e-9)) / Math.log2(CHANGE_FULL_RATIO)),
      `${dec(baseline.observedPerDay)} Meldungsgruppen je Tag gegenüber ${dec(baseline.expectedPerDay!)} im Mittel der ${dec(baseline.days)} Tage davor (×${dec(baseline.ratio)})${baseline.sparse ? '; wenige Vergleichsmeldungen, Verhältnis unsicher' : ''}`
      + (baseline.basis === 'country' ? '; gezählt nach gespeicherter Länderangabe' : '; gezählt über Meldungen mit Ort im Gebiet'));
  } else {
    factor('change', { de: 'Veränderung zur Baseline', en: 'Change vs. baseline' }, null, null, 'Baseline noch nicht belastbar: zu kurze eigene Historie, keine Aussage über Ungewöhnlichkeit');
  }

  // Aktualität
  const half = Math.min(RECENCY_HALF_LIFE.maxMs, Math.max(RECENCY_HALF_LIFE.minMs, c.rangeMs * RECENCY_HALF_LIFE.share));
  const recency = storyCount ? stories.reduce((n, s) => n + 0.5 ** (Math.max(0, c.to - s.latest) / half), 0) / storyCount : 0;
  const newest = stories[0]?.latest;
  factor('recency', { de: 'Aktualität', en: 'Recency' }, newest != null ? (c.to - newest) / 3_600_000 : null, recency,
    newest != null ? `neueste Meldung vor ${dec((c.to - newest) / 3_600_000)} h; Halbwertszeit ${dec(half / 3_600_000)} h` : 'keine Meldungen');

  // Geografische Genauigkeit
  factor('precision', { de: 'Geografische Genauigkeit', en: 'Geographic precision' }, storyCount ? precise / storyCount : null, storyCount ? weighted / storyCount : 0,
    `${precise} von ${storyCount} Meldungsgruppen mit Ort auf Stadtebene; ${storyCount - precise} nur mit Landesangabe (Gewicht ${dec(COUNTRY_PRECISION_WEIGHT)})`);

  // Thema
  const byCat = new Map<string, number>();
  for (const s of stories) byCat.set(s.lead.row.category, (byCat.get(s.lead.row.category) ?? 0) + 1);
  const [dominant, domCount] = [...byCat].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [null, 0];
  const matched = c.topics.active ? stories.filter((s) => s.list.some((l) => c.topics.test(l.row))).length : null;
  const share = storyCount ? (matched ?? domCount) / storyCount : 0;
  const damp = Math.min(1, storyCount / TOPIC_MIN_STORIES);
  factor('topic', { de: 'Thematische Übereinstimmung', en: 'Topical match' }, share, share * damp,
    matched != null
      ? `${matched} von ${storyCount} Meldungsgruppen passen zum Thema (${c.topics.label})`
      : `${domCount} von ${storyCount} Meldungsgruppen im vorherrschenden Thema „${dominant ? categoryLabel(dominant) : '–'}“`);

  const score = factors.reduce((n, f) => n + f.contribution, 0);
  const level: AttentionLevel = ATTENTION_LEVELS.find((l) => score / 100 >= l.min)!.level;
  const unusual = baseline.status !== 'ok' || baseline.ratio == null ? null : baseline.ratio >= UNUSUAL_RATIO && storyCount >= MIN_STORIES;

  // Gefahrenlage
  const hazards = [...new Map(reg.hazards.map((h) => [h.id, h])).values()].sort((a, b) => b.severity - a.severity || (b.at ?? 0) - (a.at ?? 0));
  const maxSev = hazards[0]?.severity ?? 0;
  const hazardScore = hazards.length ? Math.min(1, HAZARD_SEVERITY_SCORE[maxSev] + Math.min(HAZARD_COUNT_BONUS_MAX, HAZARD_COUNT_BONUS * (hazards.length - 1))) : 0;

  const label = labelOf(reg, stories.map((s) => s.lead));
  const center = centerOf(reg, stories.map((s) => s.lead));
  const h: Hotspot = {
    id: reg.id, kind: reg.kind, label, country: reg.country, lat: center.lat, lon: center.lon, bbox: reg.cell ? cellBox(reg.cell) : null,
    attention: { score: round(score, 1), level, unusual, factors, complete: baseline.status === 'ok' },
    hazard: { score: round(hazardScore * 100, 1), level: HAZARD_LEVELS[maxSev], items: hazards.slice(0, 30) },
    counts: { articles: reg.articles.length, stories: storyCount, independentSources: independent, preciseStories: precise, countryOnlyStories: storyCount - precise, weightedStories: round(weighted, 1) },
    publishers: [...new Set(rowsAll.map((r) => r.publisher))].slice(0, 20),
    baseline,
    topic: { dominant, share: round(share, 3), matched },
    stories: stories.slice(0, 25).map((s): StoryRef => ({
      clusterId: s.clusterId, title: s.lead.row.title, url: s.lead.row.url, publisher: s.lead.row.publisher,
      publishedAt: s.lead.row.published_at !== s.lead.row.fetched_at ? s.lead.row.published_at : null, fetchedAt: s.lead.row.fetched_at,
      articles: s.list.length, independent: s.independent, precision: s.precise ? 'city' : 'country', place: s.lead.row.place, category: s.lead.row.category,
      lat: s.precise ? s.lead.row.lat : null, lon: s.precise ? s.lead.row.lon : null,
    })),
    explanation: [],
  };
  h.explanation = explainLines(h);
  return h;
}

function baselineOf(reg: Region, c: BuildCtx, storyCount: number): BaselineInfo {
  const days = c.rangeMs / DAY;
  if (reg.kind === 'country') {
    const code = (reg.country ?? '').toUpperCase();
    const observed = (c.nowByCountry.get(code) ?? storyCount) / days;
    if (c.baseStatus !== 'ok') return { status: c.baseStatus, basis: 'country', days: c.baseDays, baselineStories: null, expectedPerDay: null, observedPerDay: observed, ratio: null, sparse: false };
    const base = c.baseByCountry.get(code) ?? 0;
    const expected = (base + BASELINE_PSEUDO_STORIES) / c.baseDays;
    return { status: 'ok', basis: 'country', days: c.baseDays, baselineStories: base, expectedPerDay: expected, observedPerDay: observed, ratio: observed / expected, sparse: base < SPARSE_BASELINE_STORIES };
  }
  const observed = new Set(reg.articles.map((l) => l.row.cluster_id ?? l.row.id)).size / days;
  if (c.baseStatus !== 'ok') return { status: c.baseStatus, basis: 'placed', days: c.baseDays, baselineStories: null, expectedPerDay: null, observedPerDay: observed, ratio: null, sparse: false };
  const base = c.baseByCell.get(reg.id)?.size ?? 0;
  const expected = (base + BASELINE_PSEUDO_STORIES) / c.baseDays;
  return { status: 'ok', basis: 'placed', days: c.baseDays, baselineStories: base, expectedPerDay: expected, observedPerDay: observed, ratio: observed / expected, sparse: base < SPARSE_BASELINE_STORIES };
}

function labelOf(reg: Region, leads: Located[]): string {
  if (reg.kind === 'country') return countryByIso2(reg.country)?.de ?? reg.country ?? 'Unbekanntes Land';
  const counts = new Map<string, number>();
  for (const l of leads) if (l.row.place) counts.set(l.row.place, (counts.get(l.row.place) ?? 0) + 1);
  const places = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'de')).map(([p]) => p);
  if (!places.length) {
    const [lat, lon] = reg.cell!;
    return `Gebiet ${(lat + CELL_DEG / 2).toFixed(2)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon + CELL_DEG / 2).toFixed(2)}° ${lon >= 0 ? 'O' : 'W'}`;
  }
  return places.length === 1 ? `${places[0]} und Umgebung` : `${places.slice(0, 2).join(', ')}${places.length > 2 ? ` u. a. (${places.length} Orte)` : ''}`;
}

function centerOf(reg: Region, leads: Located[]): { lat: number; lon: number } {
  if (reg.cell) return { lat: reg.cell[0] + CELL_DEG / 2, lon: reg.cell[1] + CELL_DEG / 2 };
  const c = countryByIso2(reg.country);
  if (c?.lat != null && c.lon != null) return { lat: c.lat, lon: normLon(c.lon) };
  const placed = leads.filter((l) => l.precision === 'city');
  if (placed.length) return { lat: placed.reduce((n, l) => n + l.row.lat!, 0) / placed.length, lon: placed.reduce((n, l) => n + l.row.lon!, 0) / placed.length };
  return { lat: Number.NaN, lon: Number.NaN };
}

const fmtPct = (v: number) => `${Math.round(v)}`;
function explainLines(h: Hotspot): string[] {
  const lines: string[] = [];
  lines.push(`${h.label}: Medienaufmerksamkeit ${h.attention.level === 'very_high' ? 'sehr hoch' : h.attention.level === 'high' ? 'hoch' : h.attention.level === 'elevated' ? 'erhöht' : 'gering'} (${fmtPct(h.attention.score)} von 100); Gefahrenlage: ${h.hazard.level === 'none' ? 'keine amtliche Warnung' : `${h.hazard.items.length} Warnung(en), höchste Stufe ${h.hazard.items[0]?.severity}`}. Beide Werte sind getrennt berechnet.`);
  lines.push(h.attention.unusual == null
    ? 'Ungewöhnlich hoch? Nicht beurteilbar: Baseline noch nicht belastbar.'
    : h.attention.unusual ? `Ungewöhnlich hoch: ${dec(h.baseline.ratio!)}-faches des üblichen Aufkommens.` : `Nicht ungewöhnlich: ${dec(h.baseline.ratio!)}-faches des üblichen Aufkommens (Schwelle ${UNUSUAL_RATIO}).`);
  for (const f of h.attention.factors) lines.push(`${f.label.de}: ${f.note} → ${f.value == null ? 'nicht bewertet' : `${dec(f.contribution)} Punkte (Gewicht ${Math.round(f.weight * 100)} %)`}.`);
  for (const w of h.hazard.items.slice(0, 5)) lines.push(`Warnung (${w.basis === 'official' ? 'amtlich' : 'Forschungsdaten, zeitversetzt'}): ${w.title} – ${w.source}, Stufe ${w.severity}.`);
  if (h.kind === 'country' && h.counts.countryOnlyStories) lines.push(`${h.counts.countryOnlyStories} Meldungsgruppe(n) nennen nur das Land; sie sind geringer gewichtet und nicht als Punkt gezeichnet.`);
  for (const s of h.stories.slice(0, 5)) lines.push(`Meldung: „${s.title}“ (${s.publisher}${s.articles > 1 ? `, ${s.articles} Meldungen, ${s.independent} unabhängig` : ''}).`);
  return lines;
}
