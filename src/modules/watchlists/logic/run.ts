/**
 * Ein Lauf einer Watchlist: wertet die lokal gespeicherten Meldungen und Ereignisse des Zeitraums aus (keine eigenen Abrufe),
 * vergleicht mit dem letzten Lauf (neu, geändert, entfallen) und legt Alarme an.
 *
 * Deduplizierung (Anforderung 22, Befunde N1/N11): Einheit ist die Meldungsgruppe des Nachrichtenmoduls (`cluster_id`).
 * Übernahmen derselben Meldung (gleiche Agentur, gleicher Verlag oder Senderverbund, gleiche Erstquelle, wortgleicher Titel,
 * kopierter Text) zählen über `countIndependent` als eine Herkunft und lösen keinen zweiten Alarm aus. Steht dieselbe
 * Agenturmeldung in einer anderen Gruppe (gleicher Titel oder kopierter Text), gilt sie als Dublette der zuerst gemeldeten.
 * Eine Gruppe meldet sich erneut nur, wenn sich etwas Wesentliches ändert: zweite bzw. dritte unabhängige Herkunft,
 * Eilmeldung; bei Ereignissen höhere Stufe, anderer Status oder Ende.
 */
import type { Row } from '@/core/contracts';
import { db } from '@/core/db';
import { fmtDateTime } from '@/core/format';
import { loadGazetteer } from '@/core/parse';
import { CoreError, rpc } from '@/core/rpc';
import { copiedText, countIndependent, fingerprint, type Fingerprint } from '@/modules/news/logic/cluster';
import { isDateUnknown, toClusterInput } from '@/modules/news/logic/ingest';
import { present } from '@/modules/news/logic/query';
import type { ArticleRow, NewsArticle } from '@/modules/news/logic/types';
import { briefingWanted, runBriefing } from './briefing';
import { allowArticle, allowEvent, parseSources, type SourceFilter } from './filters';
import { matchAll, matchTerm, parseTerms, prepare, type Fields, type Term } from './match';
import { watchlistNotifier } from './notifier';
import { loadRegionData, parseRegion, regionHit, sceneCountryOf, type RegionFacts, type RegionSpec } from './regions';
import { readState, toWatchlist } from './store';
import {
  priorityRank, PRIORITIES, type AlertExplanation, type AlertRow, type ChangeKind, type KeywordHit, type RegionHit, type RunResult,
  type StoryState, type WatchPriority, type Watchlist, type WatchState,
} from './types';

const HOUR = 3_600_000;
/** Höchstens so viele Meldungen je Lauf; darüber ist der Zeitraum zu groß gewählt (Ergebnis `truncated`) */
export const MAX_ARTICLES = 20_000;
export const MAX_EVENTS = 5000;
/** Ereignisse, die vor dem Zeitraum begonnen haben und noch gelten (Warnungen), werden so weit zurück gesucht */
export const EVENT_LOOKBACK_MS = 7 * 24 * HOUR;
/** Ab so vielen unabhängigen Herkünften meldet sich eine Gruppe erneut (2 = bestätigt durch eine zweite Redaktion, 3 = „wichtig“ wie im Nachrichtenmodul) */
export const INDEPENDENT_STEPS = [2, 3];
/** Meldungen je Arbeitsschritt, danach kurze Pause für die Oberfläche */
const CHUNK = 250;
/** Höchstens so viele Gruppen im Vergleichsstand */
const MAX_STATE = 5000;
const BREAKING_MS = 3 * HOUR;

export interface RunOptions {
  now?: number;
  /** Desktop-Benachrichtigung (gedrosselt). Standard: ja */
  notify?: boolean;
  /** nur laufen, wenn die Watchlist aktiv ist (Hintergrunddienst) */
  onlyEnabled?: boolean;
}

interface Candidate {
  kind: 'news' | 'event';
  id: string;
  key: string;
  title: string;
  source: string;
  url: string | null;
  time: number;
  timeBasis: AlertExplanation['window']['basis'];
  publishedAt: number | null;
  fetchedAt: number | null;
  dateUnknown: boolean;
  severity: number | null;
  status: string | null;
  fields: Fields;
  region: RegionFacts;
  row: Row;
  article?: NewsArticle;
  print?: Fingerprint;
  /** Auswertung */
  ok: boolean;
  keywords: KeywordHit[];
  regionHit: RegionHit | null;
  sourceRule: string | null;
  excludedBy: string | null;
}

interface Story {
  key: string;
  kind: 'news' | 'event';
  members: Candidate[];
  matched: Candidate[];
  trigger: Candidate;
  independent: number;
  publishers: string[];
  agencies: string[];
  titleKeys: string[];
  breaking: boolean;
  duplicateOf?: string;
  copies: Story[];
}

/** Laufende Läufe je Watchlist (Ende der Warteschlange) */
const running = new Map<string, Promise<void>>();

/**
 * Führt die Watchlist aus. Ohne Treffer und ohne Änderung entstehen keine Alarme; der Vergleichsstand wird trotzdem gespeichert.
 * Je Watchlist läuft höchstens ein Lauf zur Zeit (Wunsch U10): Ein zweiter Aufruf, etwa „Jetzt prüfen“ während des
 * Hintergrundlaufs nach dem Anlegen, wartet und vergleicht dann mit dessen Stand; `afterConcurrentRun` sagt das.
 */
export async function runWatchlist(id: string, opts: RunOptions = {}): Promise<RunResult> {
  const before = running.get(id);
  let release!: () => void;
  const mine = new Promise<void>((resolve) => { release = resolve; });
  const tail = (before ?? Promise.resolve()).then(() => mine);
  running.set(id, tail);
  try {
    if (before) await before;
    const result = await runOnce(id, opts);
    return before ? { ...result, afterConcurrentRun: true } : result;
  } finally {
    release();
    if (running.get(id) === tail) running.delete(id);
  }
}

async function runOnce(id: string, opts: RunOptions): Promise<RunResult> {
  const now = opts.now ?? Date.now();
  const row = await rpc('repo.get', { table: 'watchlists', id });
  const empty = (skipped: RunResult['skipped'], previousRunAt: number | null = null): RunResult => ({
    watchlistId: id, at: now, previousRunAt, matched: 0, scanned: { articles: 0, events: 0 }, truncated: false,
    diff: { new: [], changed: [], removed: [], duplicates: [] }, alerts: [], notified: 0, skipped,
  });
  if (!row) return empty('not_found');
  const wl = toWatchlist(row);
  if (opts.onlyEnabled && !wl.enabled) return empty('disabled', wl.lastRunAt);
  const prev = readState(row);
  const from = now - wl.windowHours * HOUR;

  const include = parseTerms(wl.include);
  const exclude = parseTerms(wl.exclude);
  const regions = wl.regions.map(parseRegion).filter((r): r is RegionSpec => !!r);
  const filter = parseSources(wl.sources);
  if (regions.length) await Promise.all([loadGazetteer(), loadRegionData()]);

  const [articles, events] = await Promise.all([
    filter.kinds.has('news')
      ? rpc('repo.list', { table: 'news_articles', where: [['published_at', '>=', from], ['published_at', '<=', now]], orderBy: [{ col: 'published_at', desc: true }], limit: MAX_ARTICLES }) as Promise<ArticleRow[]>
      : Promise.resolve([] as ArticleRow[]),
    filter.kinds.has('events') ? rpc('events.query', { from: from - EVENT_LOOKBACK_MS, to: now, limit: MAX_EVENTS }) : Promise.resolve([] as Row[]),
  ]);

  const ctx = { wl, include, exclude, regions, filter, from, now };
  // In Stücken mit Pausen: der Lauf geschieht im führenden Fenster und darf die Oberfläche nicht blockieren
  const newsCandidates: Candidate[] = [];
  for (let i = 0; i < articles.length; i += CHUNK) {
    newsCandidates.push(...await Promise.all(articles.slice(i, i + CHUNK).map((a) => evaluateArticle(a, ctx))));
    if (i + CHUNK < articles.length) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  const eventCandidates = (await Promise.all(events.map((e) => evaluateEvent(e, ctx)))).filter((c): c is Candidate => !!c);
  const stories = [...groupNews(newsCandidates, now), ...groupEvents(eventCandidates)].filter((s) => s.matched.length);
  markDuplicates(stories, prev);

  const result: RunResult = {
    watchlistId: id, at: now, previousRunAt: wl.lastRunAt, matched: stories.filter((s) => !s.duplicateOf).length,
    scanned: { articles: articles.length, events: events.length },
    truncated: articles.length >= MAX_ARTICLES || events.length >= MAX_EVENTS,
    diff: { new: [], changed: [], removed: [], duplicates: [] }, alerts: [], notified: 0,
  };

  // ── Vergleich mit dem letzten Lauf ─────────────────────────────────────
  const drafts: { story: Story | null; key: string; change: ChangeKind; changes: string[]; version: string; title: string; old?: StoryState }[] = [];
  const current = new Map(stories.map((s) => [s.key, s]));
  for (const s of stories) {
    const old = prev?.stories[s.key];
    const ref = { key: s.key, title: s.trigger.title, kind: s.kind };
    if (s.duplicateOf) {
      if (!old) result.diff.duplicates.push({ ...ref, duplicateOf: s.duplicateOf });
      continue;
    }
    if (!old || old.duplicateOf) {
      result.diff.new.push(ref);
      drafts.push({ story: s, key: s.key, change: 'new', changes: [prev ? `Neu seit dem letzten Lauf (${stamp(prev.at)})` : 'Erster Lauf dieser Watchlist'], version: '', title: s.trigger.title });
      continue;
    }
    const changes = changesOf(s, old);
    if (changes.length) {
      // Auslöser ist die neue Information: die jüngste treffende Meldung einer bisher nicht beteiligten Redaktion
      const added = s.kind === 'news' ? s.matched.filter((m) => !old.publishers.includes(m.source)) : [];
      if (added.length) s.trigger = added[added.length - 1];
      result.diff.changed.push({ ...ref, changes: changes.map((c) => c.text) });
      drafts.push({ story: s, key: s.key, change: 'changed', changes: changes.map((c) => c.text), version: changes.map((c) => c.version).join('|'), title: s.trigger.title, old });
    }
  }
  for (const [key, old] of Object.entries(prev?.stories ?? {})) {
    if (current.has(key) || old.duplicateOf) continue;
    const reason = await removalReason(key, old, events, from);
    result.diff.removed.push({ key, title: old.title, kind: old.kind, reason });
    if (reason === 'ended') drafts.push({ story: null, key, change: 'ended', changes: ['Von der Quelle beendet oder aufgehoben'], version: '', title: old.title, old });
  }

  // ── Alarme ─────────────────────────────────────────────────────────────
  const prepared = drafts.map((d) => toAlert(d, wl, ctx, prev, now));
  const keys = prepared.map((a) => a.dedupe_key);
  const known = new Set<string>();
  for (let i = 0; i < keys.length; i += 500) {
    for (const r of await rpc('repo.list', { table: 'alerts', where: [['dedupe_key', 'in', keys.slice(i, i + 500)]], limit: 500 })) known.add(r.dedupe_key);
  }
  for (const a of prepared) {
    if (known.has(a.dedupe_key)) continue;
    try {
      result.alerts.push(await db.save<AlertRow>('alerts', a, { actor: 'system' }));
    } catch (e) {
      // Ein anderes Fenster hat denselben Alarm gerade angelegt
      if (!(e instanceof CoreError && e.code === 'conflict')) throw e;
    }
  }

  // ── Vergleichsstand speichern ──────────────────────────────────────────
  const state: WatchState = { v: 1, at: now, stories: {} };
  for (const s of [...stories].sort((a, b) => b.trigger.time - a.trigger.time).slice(0, MAX_STATE)) state.stories[s.key] = snapshot(s);
  await db.save('watchlists', { id, state_json: state, last_run_at: now }, { actor: 'system' });

  if (opts.notify !== false && result.alerts.length) result.notified = watchlistNotifier().offer(wl, result.alerts);
  if (result.alerts.length && briefingWanted(wl)) await runBriefing(wl, result.alerts);
  return result;
}

/* ── Auswertung einzelner Einträge ─────────────────────────────────────── */
type Ctx = { wl: Watchlist; include: Term[]; exclude: Term[]; regions: RegionSpec[]; filter: SourceFilter; from: number; now: number };

async function evaluateArticle(r: ArticleRow, ctx: Ctx): Promise<Candidate> {
  const a = present(r, ctx.now);
  const title = prepare(r.title), summary = prepare(r.summary);
  const regional = !!a.feed && (!!a.feed.region || a.feed.source === 'news-presseportal');
  const c: Candidate = {
    kind: 'news', id: r.id, key: `news:${r.cluster_id ?? r.id}`, title: r.title, source: r.publisher, url: r.url,
    time: r.published_at, timeBasis: a.dateUnknown ? 'fetched' : 'published', publishedAt: a.dateUnknown ? null : r.published_at, fetchedAt: r.fetched_at,
    dateUnknown: a.dateUnknown, severity: null, status: null, row: r, article: a,
    fields: [{ field: 'title', text: title }, { field: 'summary', text: summary }],
    region: {
      // Regionalfeeds speichern das Land des Feeds; das Land des Geschehens nennt dann nur der Titel (N13)
      sceneCountry: a.scene.country ?? (regional && ctx.regions.length ? sceneCountryOf(r.title) : null),
      feedCountry: a.feedOrigin.country, feedRegion: a.feed?.region ?? a.feedOrigin.region,
      lat: r.lat, lon: r.lon, place: r.place, eventCountry: null, eventState: null, text: `${r.title}\n${r.summary ?? ''}`,
    },
    ok: false, keywords: [], regionHit: null, sourceRule: null, excludedBy: null,
  };
  return judge(c, ctx, allowArticle(ctx.filter, r, a.feed));
}

/** Gilt das Ereignis im Zeitraum? Beginn im Zeitraum oder noch offen und zuletzt im Zeitraum gesehen. */
function eventTime(e: Row, from: number, now: number): { time: number; basis: AlertExplanation['window']['basis'] } | null {
  // Von der Quelle beendet (Warnung aufgehoben): nicht mehr aktuell, der Vergleich meldet es als „Beendet“
  if (e.ended_at != null && e.ended_at <= now) return null;
  const start = e.event_time ?? e.published_at ?? e.first_seen_at ?? e.fetched_at;
  if (start >= from && start <= now) return { time: start, basis: e.event_time != null ? 'event' : e.published_at != null ? 'published' : 'seen' };
  const expires = e.props_json?.expires;
  const seen = e.last_seen_at ?? e.fetched_at;
  if (seen >= from && (typeof expires !== 'number' || expires > now)) return { time: seen, basis: 'seen' };
  return null;
}

async function evaluateEvent(e: Row, ctx: Ctx): Promise<Candidate | null> {
  const t = eventTime(e, ctx.from, ctx.now);
  if (!t) return null;
  const dedupe = e.props_json?.$?.dedupeKey;
  const c: Candidate = {
    kind: 'event', id: e.id, key: `event:${typeof dedupe === 'string' && dedupe ? dedupe : e.id}`, title: e.title,
    source: e.props_json?.$?.sourceName ?? e.source_id, url: e.url ?? null, time: t.time, timeBasis: t.basis,
    publishedAt: e.published_at ?? null, fetchedAt: e.fetched_at ?? null, dateUnknown: e.event_time == null && e.published_at == null,
    severity: e.severity ?? 0, status: e.status ?? null, row: e,
    fields: [{ field: 'title', text: prepare(e.title) }, { field: 'summary', text: prepare(e.summary) }, { field: 'type', text: prepare(e.type) }, { field: 'region', text: prepare(e.region) }],
    region: {
      sceneCountry: null, feedCountry: null, feedRegion: null, lat: e.lat ?? null, lon: e.lon ?? null, place: null,
      eventCountry: e.country ?? null, eventState: typeof e.props_json?.state === 'string' ? e.props_json.state : null, text: `${e.title}\n${e.region ?? ''}`,
    },
    ok: false, keywords: [], regionHit: null, sourceRule: null, excludedBy: null,
  };
  return judge(c, ctx, allowEvent(ctx.filter, e));
}

async function judge(c: Candidate, ctx: Ctx, allowed: { ok: boolean; rule: string | null }): Promise<Candidate> {
  if (!allowed.ok) return c;
  c.sourceRule = allowed.rule;
  // Ausschlussbegriffe gelten für Titel und Anriss der einzelnen Meldung
  const excluded = ctx.exclude.find((t) => matchTerm(t, c.fields));
  if (excluded) { c.excludedBy = excluded.raw; return c; }
  if (ctx.include.length) {
    c.keywords = matchAll(ctx.include, c.fields);
    if (!c.keywords.length) return c;
  }
  if (ctx.regions.length) {
    for (const spec of ctx.regions) {
      c.regionHit = await regionHit(spec, c.region);
      if (c.regionHit) break;
    }
    if (!c.regionHit) return c;
  }
  c.ok = true;
  return c;
}

/* ── Gruppen ──────────────────────────────────────────────────────────── */
function groupNews(list: Candidate[], now: number): Story[] {
  const groups = new Map<string, Candidate[]>();
  for (const c of list) {
    const g = groups.get(c.key);
    if (g) g.push(c); else groups.set(c.key, [c]);
  }
  return [...groups].map(([key, members]): Story => {
    members.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
    const matched = members.filter((m) => m.ok);
    const rows = members.map((m) => m.row as ArticleRow);
    for (const m of members) m.print = fingerprint(toClusterInput(m.row as ArticleRow));
    return {
      key, kind: 'news', members, matched, trigger: matched[0] ?? members[0],
      independent: countIndependent(rows.map(toClusterInput)),
      publishers: [...new Set(rows.map((r) => r.publisher))],
      agencies: [...new Set(rows.flatMap((r) => r.agency?.split(',').filter(Boolean) ?? []))],
      titleKeys: [...new Set(members.map((m) => m.print!.titleKey).filter(Boolean))],
      breaking: rows.some((r) => r.priority >= 2 && !isDateUnknown(r) && now - r.published_at <= BREAKING_MS),
      copies: [],
    };
  });
}

function groupEvents(list: Candidate[]): Story[] {
  const groups = new Map<string, Candidate[]>();
  for (const c of list) {
    const g = groups.get(c.key);
    if (g) g.push(c); else groups.set(c.key, [c]);
  }
  return [...groups].map(([key, members]): Story => {
    members.sort((a, b) => (b.severity ?? 0) - (a.severity ?? 0) || a.time - b.time);
    const matched = members.filter((m) => m.ok);
    return {
      key, kind: 'event', members, matched, trigger: matched[0] ?? members[0], independent: new Set(members.map((m) => m.row.source_id)).size,
      publishers: [...new Set(members.map((m) => m.source))], agencies: [], titleKeys: [], breaking: false, copies: [],
    };
  });
}

/**
 * Dieselbe Agenturmeldung in zwei Gruppen (die Gruppierung trennt im Zweifel): wortgleicher Titel oder kopierter Text.
 * Die zuerst gemeldete Gruppe behält den Alarm, die spätere wird als Dublette vermerkt.
 */
function markDuplicates(stories: Story[], prev: WatchState | null) {
  const news = stories.filter((s) => s.kind === 'news').sort((a, b) => a.trigger.time - b.trigger.time || a.key.localeCompare(b.key));
  const oldKeys = new Map<string, string>();
  for (const [key, st] of Object.entries(prev?.stories ?? {})) if (!st.duplicateOf) for (const t of st.titleKeys) oldKeys.set(t, key);
  const primary: Story[] = [];
  for (const s of news) {
    if (prev?.stories[s.key] && !prev.stories[s.key].duplicateOf) { primary.push(s); continue; }
    const byTitle = s.matched.map((m) => oldKeys.get(m.print!.titleKey)).find((k) => k && k !== s.key);
    const byText = primary.find((p) => p.matched.some((x) => s.matched.some((y) => (x.print!.titleKey !== '' && x.print!.titleKey === y.print!.titleKey) || copiedText(x.print!, y.print!))));
    const of = byTitle ?? byText?.key;
    if (of) {
      s.duplicateOf = of;
      byText?.copies.push(s);
    } else primary.push(s);
  }
}

/* ── Änderungen ───────────────────────────────────────────────────────── */
function changesOf(s: Story, old: StoryState): { text: string; version: string }[] {
  const out: { text: string; version: string }[] = [];
  if (s.kind === 'news') {
    const step = INDEPENDENT_STEPS.filter((n) => old.independent < n && s.independent >= n).pop();
    if (step) {
      const added = s.publishers.filter((p) => !old.publishers.includes(p));
      out.push({ text: `Unabhängige Herkünfte: ${old.independent} → ${s.independent}${added.length ? ` (neu: ${added.join(', ')})` : ''}`, version: `o${step}` });
    }
    if (s.breaking && !old.breaking) out.push({ text: 'Von einer Redaktion als Eilmeldung gekennzeichnet', version: 'breaking' });
  } else {
    const sev = s.trigger.severity ?? 0;
    if (sev > (old.severity ?? 0)) out.push({ text: `Stufe ${old.severity ?? 0} → ${sev}`, version: `s${sev}` });
    if ((s.trigger.status ?? null) !== old.status && s.trigger.status) out.push({ text: `Status ${old.status ?? 'unbekannt'} → ${s.trigger.status}`, version: `st:${s.trigger.status}` });
    if (s.trigger.title !== old.title) out.push({ text: `Neuer Wortlaut: „${s.trigger.title}“ (vorher „${old.title}“)`, version: `t:${hash(s.trigger.title)}` });
  }
  return out;
}

async function removalReason(key: string, old: StoryState, events: Row[], from: number): Promise<RunResult['diff']['removed'][number]['reason']> {
  if (old.kind === 'event') {
    const id = key.slice('event:'.length);
    const row = events.find((e) => e.id === id || e.props_json?.$?.dedupeKey === id) ?? await rpc('repo.get', { table: 'events', id }).catch(() => null);
    if (!row) return old.lastAt < from ? 'expired' : 'deleted';
    if (row.ended_at != null) return 'ended';
    return old.lastAt < from ? 'expired' : 'filtered';
  }
  return old.lastAt < from ? 'expired' : 'filtered';
}

function snapshot(s: Story): StoryState {
  return {
    kind: s.kind, title: s.trigger.title, independent: s.independent, articles: s.members.length, publishers: s.publishers.slice(0, 50),
    titleKeys: s.titleKeys.slice(0, 20), severity: s.kind === 'event' ? s.trigger.severity : null, status: s.kind === 'event' ? s.trigger.status : null,
    breaking: s.breaking, lastAt: Math.max(...s.members.map((m) => m.time)), ...(s.duplicateOf ? { duplicateOf: s.duplicateOf } : {}),
  };
}

/* ── Alarm ────────────────────────────────────────────────────────────── */
const PREFIX: Record<ChangeKind, string> = { new: '', changed: 'Aktualisiert: ', ended: 'Beendet: ' };

function alertPriority(wl: Watchlist, s: Story | null, change: ChangeKind): WatchPriority {
  if (change === 'ended') return 'low';
  let rank = priorityRank(wl.priority);
  const sev = s?.kind === 'event' ? s.trigger.severity ?? 0 : 0;
  if (sev >= 4) rank = Math.max(rank, 3);
  else if (sev >= 3) rank = Math.max(rank, 2);
  if (s?.breaking) rank = Math.max(rank, 2);
  return PRIORITIES[rank];
}

function toAlert(d: { story: Story | null; key: string; change: ChangeKind; changes: string[]; version: string; title: string; old?: StoryState }, wl: Watchlist, ctx: Ctx, prev: WatchState | null, now: number): Omit<AlertRow, 'id' | 'created_at' | 'read_at'> {
  const s = d.story;
  const t = s?.trigger;
  const explanation: AlertExplanation = {
    v: 1, watchlist: { id: wl.id, name: wl.name }, change: d.change, changes: d.changes, previousRunAt: prev?.at ?? null, runAt: now,
    story: {
      key: d.key, kind: s?.kind ?? d.old!.kind, title: t?.title ?? d.title, url: t?.url ?? null, independent: s?.independent ?? d.old?.independent ?? 0,
      articles: s?.members.length ?? d.old?.articles ?? 0, publishers: s?.publishers ?? d.old?.publishers ?? [], agencies: s?.agencies ?? [],
      copies: s ? [
        ...s.members.filter((m) => m !== t && m.ok).map((m) => ({ title: m.title, publisher: m.source })),
        ...s.copies.flatMap((c) => c.matched.map((m) => ({ title: m.title, publisher: m.source }))),
      ].slice(0, 20) : [],
    },
    trigger: t ? {
      refKind: t.kind === 'news' ? 'article' : 'event', refId: t.id, title: t.title, source: t.source, url: t.url, publishedAt: t.publishedAt,
      fetchedAt: t.fetchedAt, dateUnknown: t.dateUnknown, severity: t.severity, status: t.status,
    } : { refKind: d.old!.kind === 'news' ? 'article' : 'event', refId: d.key.replace(/^(news|event):/, ''), title: d.title, source: d.old?.publishers[0] ?? '', url: null, publishedAt: null, fetchedAt: null, dateUnknown: false, severity: d.old?.severity ?? null, status: 'ended' },
    keywords: t?.keywords ?? [],
    region: t?.regionHit ?? null,
    sourceRule: t?.sourceRule ?? null,
    window: { hours: wl.windowHours, from: ctx.from, time: t?.time ?? d.old?.lastAt ?? now, basis: t?.timeBasis ?? 'seen' },
    exclusions: {
      checked: wl.exclude,
      excludedCopies: s ? s.members.filter((m) => m.excludedBy).map((m) => ({ title: m.title, publisher: m.source, term: m.excludedBy! })).slice(0, 10) : [],
    },
  };
  return {
    watchlist_id: wl.id, title: `${PREFIX[d.change]}${t?.title ?? d.title}`, explanation: JSON.stringify(explanation),
    ref_kind: explanation.trigger.refKind, ref_id: explanation.trigger.refId, url: explanation.trigger.url,
    priority: alertPriority(wl, s, d.change),
    dedupe_key: `wl:${wl.id}:${d.change}:${d.key}${d.version ? `:${d.version}` : ''}`,
  };
}

const stamp = (t: number) => fmtDateTime(t);
function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}
