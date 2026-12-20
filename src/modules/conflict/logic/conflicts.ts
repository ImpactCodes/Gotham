/**
 * Konfliktmonitor (Anforderung 13, Abnahmekriterium 14): Liste der Konflikte und Konfliktakte.
 *
 * Grundlage der Liste sind Wikidata (laufende bewaffnete Konflikte seit 2000) und die Candidate-Daten von UCDP.
 * Eine gemeinsame Kennung zwischen beiden gibt es nicht. UCDP-Zahlen hängen an einem Wikidata-Konflikt deshalb nur über
 * das Land; das steht als `link: 'country'` dabei. UCDP-Konflikte in Ländern ohne Wikidata-Eintrag erscheinen selbst.
 *
 * Jede Angabe der Akte trägt Quelle, Art (`media` aktuell, `research` zeitversetzt, `official`, `reference`) und Stand.
 * Felder ohne Datengrundlage bleiben leer und nennen den Grund. Es gibt keinen erzeugten Fließtext.
 */
import { db } from '@/core/db';
import { countryByIso2 } from '@/core/parse';
import { isAbort } from '@/core/source';
import type { Bi } from '@/core/types';
import { fetchCzibs } from '@/sources/airspace.source';
import {
  fetchDisplacement, fetchHdxDatasets, fetchReliefReports, fetchUcdpApiEvents, fetchWikidataConflicts, fetchWikiSummary, loadUcdpRecent, type UcdpRecent,
} from '@/sources/conflict.source';
import { fetchGdeltDoc } from '@/sources/gdelt.source';
import { fetchEuSanctions } from '@/sources/sanctions.source';
import { fetchUsTravel, LEVEL_LABEL, RISK_LABEL } from '@/sources/travel.source';
import { feedById, type ArticleRow } from '@/modules/news/logic';
import { VIOLENCE_LABEL, type UcdpEvent, type WikidataConflict } from './parse';
import { countryName, failedStatus, fold, okStatus, skippedStatus, sourceRef, type DataKind, type FetchStatus, type SourceRef } from './shared';

const DAY = 86_400_000;

/* ── Typen ────────────────────────────────────────────────────────────── */
export interface UcdpAggregate {
  conflictIds: string[];
  events: number;
  deaths: { best: number; low: number; high: number };
  firstEventAt: number | null; lastEventAt: number | null;
  /** Candidate-Fassungen, z. B. 26.0.10 */
  versions: string[];
}

export interface ConflictSummary {
  /** `wikidata:Q…` oder `ucdp:<conflict_new_id>` */
  id: string;
  origin: 'wikidata' | 'ucdp';
  name: string;
  description: string | null;
  countries: string[];
  start: number | null;
  lat: number | null; lon: number | null;
  /** öffentlich dokumentierte Beteiligte (Wikidata P710 bzw. UCDP-Seiten), nie Einzelpersonen */
  parties: string[];
  qid: string | null;
  wiki: { de: string | null; en: string | null };
  /** UCDP-Zahlen der letzten Candidate-Monate; Zuordnung über das Land (Wikidata) oder die Konfliktkennung (UCDP) */
  ucdp: UcdpAggregate | null;
  link: 'country' | 'identity' | null;
  violence: Bi[];
  sources: SourceRef[];
}

export interface ConflictList {
  conflicts: ConflictSummary[];
  sources: FetchStatus[];
  /** Zeitraum der UCDP-Daten: zeitversetzter Forschungsdatensatz */
  ucdp: { versions: string[]; coversFrom: number | null; coversTo: number | null; guessed: boolean } | null;
  generatedAt: number;
}

export interface Fact<T> {
  value: T;
  source: SourceRef;
  kind: DataKind;
  /** Stand der Daten (Ereignis, Veröffentlichung, Jahr), nicht der Abruf */
  asOf: number | null;
  fetchedAt: number | null;
  url?: string | null;
  note?: Bi;
}
export interface Section<T> { facts: Fact<T>[]; empty: Bi | null }

export interface MediaItem { title: string; url: string; publisher: string | null; publishedAt: number | null; query?: string }
export interface ResearchEvent {
  id: string; date: number | null; place: string; adm1: string; country: string | null; violence: Bi;
  deaths: { best: number; low: number; high: number }; dyad: string; sideA: string; sideB: string; sources: string[]; precision: UcdpEvent['precision'];
}
export interface ResearchStats { events: number; deaths: { best: number; low: number; high: number }; byViolence: { violence: Bi; events: number; deaths: number }[]; byMonth: { month: string; events: number; deaths: number }[] }
export interface HumanitarianFact { label: Bi; value: number | string; unit: Bi | null; country: string | null }
export interface Reaction { type: 'sanctions' | 'travel' | 'airspace' | 'news'; title: string; detail: string | null }
export interface Party { name: string; side: 'a' | 'b' | null; qid: string | null }

export interface ConflictFile {
  id: string;
  summary: ConflictSummary;
  name: Section<string>;
  countries: Section<{ iso2: string; name: Bi | null }>;
  parties: Section<Party>;
  background: Section<{ title: string; extract: string; lang: string }>;
  /** Politische Entwicklung (Medienmeldungen, Zuordnung über Stichwörter) */
  political: Section<MediaItem>;
  /** Veröffentlichte Ereignisse: Forschungsdaten (zeitversetzt) und aktuelle Medienmeldungen getrennt */
  events: { research: Section<ResearchEvent>; researchStats: Section<ResearchStats>; media: Section<MediaItem> };
  humanitarian: Section<HumanitarianFact>;
  /** Diplomatische Verhandlungen (Medienmeldungen, Zuordnung über Stichwörter) */
  negotiations: Section<MediaItem>;
  /** Internationale Reaktionen: Sanktionen, Reisewarnungen, Luftraum (amtlich) und Medienmeldungen */
  reactions: Section<Reaction>;
  sources: { ref: SourceRef; status: FetchStatus }[];
  updated: { sourceId: string; fetchedAt: number | null; asOf: number | null; delay: Bi | null }[];
  generatedAt: number;
}

/* ── Liste ────────────────────────────────────────────────────────────── */
const UCDP_DELAY: Bi = {
  de: 'Forschungsdatensatz: monatlich, etwa 1–2 Monate nach Monatsende veröffentlicht; nur Ereignisse mit Todesopfern.',
  en: 'Research dataset: monthly, published about 1–2 months after the month ends; only events with fatalities.',
};

function aggregate(events: UcdpEvent[], versions: string[]): UcdpAggregate | null {
  if (!events.length) return null;
  const times = events.flatMap((e) => (e.start != null ? [e.start] : []));
  return {
    conflictIds: [...new Set(events.map((e) => e.conflictId))],
    events: events.length,
    deaths: events.reduce((d, e) => ({ best: d.best + e.deaths.best, low: d.low + e.deaths.low, high: d.high + e.deaths.high }), { best: 0, low: 0, high: 0 }),
    firstEventAt: times.length ? Math.min(...times) : null, lastEventAt: times.length ? Math.max(...times) : null, versions,
  };
}

function fromWikidata(c: WikidataConflict, ucdp: UcdpRecent | null): ConflictSummary {
  const related = ucdp ? ucdp.events.filter((e) => e.country && c.countries.includes(e.country)) : [];
  const agg = aggregate(related, ucdp?.files.map((f) => f.version) ?? []);
  return {
    id: `wikidata:${c.qid}`, origin: 'wikidata', name: c.name, description: c.description, countries: c.countries, start: c.start, lat: c.lat, lon: c.lon,
    parties: c.parties.map((p) => p.name), qid: c.qid, wiki: { de: c.dewiki, en: c.enwiki }, ucdp: agg, link: agg ? 'country' : null,
    violence: [...new Set(related.map((e) => e.violence))].map((v) => VIOLENCE_LABEL[v]),
    sources: [sourceRef('conflict-wikidata', 'reference'), ...(agg ? [sourceRef('ucdp', 'research')] : [])],
  };
}

function fromUcdp(conflictId: string, events: UcdpEvent[], versions: string[]): ConflictSummary {
  const first = events[0];
  const located = events.filter((e) => e.lat != null);
  const countries = [...new Set(events.flatMap((e) => (e.country ? [e.country] : [])))];
  return {
    id: `ucdp:${conflictId}`, origin: 'ucdp', name: first.conflictName, description: VIOLENCE_LABEL[first.violence].de, countries,
    start: null, lat: located.length ? located.reduce((s, e) => s + e.lat!, 0) / located.length : null,
    lon: located.length ? located.reduce((s, e) => s + e.lon!, 0) / located.length : null,
    parties: [...new Set(events.flatMap((e) => [e.sideA, e.sideB]).filter((s) => s && s !== 'Civilians'))],
    qid: null, wiki: { de: null, en: null }, ucdp: aggregate(events, versions), link: 'identity',
    violence: [...new Set(events.map((e) => e.violence))].map((v) => VIOLENCE_LABEL[v]), sources: [sourceRef('ucdp', 'research')],
  };
}

let listMemo: { at: number; promise: Promise<ConflictList> } | null = null;
/** Für Tests */
export const resetConflictCache = () => { listMemo = null; };

/** Alle Konflikte; Wikidata einmal täglich, UCDP die zwei neuesten Candidate-Monate. Wirft nur bei Abbruch. */
export function listConflicts(opts: { signal?: AbortSignal; fresh?: boolean } = {}): Promise<ConflictList> {
  if (!opts.fresh && listMemo && Date.now() - listMemo.at < 10 * 60_000) return listMemo.promise;
  const promise = (async (): Promise<ConflictList> => {
    const sources: FetchStatus[] = [];
    const [wd, ucdp] = await Promise.all([
      fetchWikidataConflicts(opts.signal).then((r) => { sources.push(okStatus('conflict-wikidata', r.data.length, r.fetchedAt, r.stale)); return r.data; }, (e) => {
        if (isAbort(e)) throw e;
        sources.push(failedStatus('conflict-wikidata', e));
        return null;
      }),
      loadUcdpRecent(2, opts.signal).then((r) => {
        sources.push(okStatus('ucdp', r.events.length, r.fetchedAt, r.stale, r.guessed ? 'Download-Seite nicht lesbar; Dateinamen aus dem Monat erschlossen' : null));
        return r;
      }, (e) => {
        if (isAbort(e)) throw e;
        sources.push(failedStatus('ucdp', e));
        return null;
      }),
    ]);
    const versions = ucdp?.files.map((f) => f.version) ?? [];
    const conflicts = (wd ?? []).map((c) => fromWikidata(c, ucdp));
    const covered = new Set(conflicts.flatMap((c) => c.countries));
    const byConflict = new Map<string, UcdpEvent[]>();
    for (const e of ucdp?.events ?? []) {
      if (!e.conflictId || (e.country && covered.has(e.country))) continue;
      byConflict.set(e.conflictId, [...(byConflict.get(e.conflictId) ?? []), e]);
    }
    for (const [id, events] of byConflict) conflicts.push(fromUcdp(id, events, versions));
    conflicts.sort((a, b) => (b.ucdp?.deaths.best ?? -1) - (a.ucdp?.deaths.best ?? -1) || a.name.localeCompare(b.name));
    return {
      conflicts, sources, generatedAt: Date.now(),
      ucdp: ucdp ? { versions, coversFrom: ucdp.coversFrom, coversTo: ucdp.coversTo, guessed: ucdp.guessed } : null,
    };
  })();
  listMemo = { at: Date.now(), promise };
  promise.catch(() => { if (listMemo?.promise === promise) listMemo = null; });
  return promise;
}

/* ── Akte ─────────────────────────────────────────────────────────────── */
const empty = <T>(de: string, en: string): Section<T> => ({ facts: [], empty: { de, en } });
const section = <T>(facts: Fact<T>[], de: string, en: string): Section<T> => (facts.length ? { facts, empty: null } : empty(de, en));

/** Zuordnung von Meldungen über Stichwörter; die Reihenfolge entscheidet bei mehreren Treffern */
const NEGOTIATION = /verhandl|gespräche?\b|waffenruhe|waffenstillstand|friedens(?:plan|gespräch|abkommen|prozess|verhandl)|vermittl|abkommen|\btalks\b|negotiat|ceasefire|truce|peace (?:deal|plan|process|talks|agreement)|mediat|accord\b/iu;
const REACTION = /sanktion|verurteil|sicherheitsrat|resolution|embargo|hilfspaket|condemn|sanction|security council|\bun resolution\b|aid package/iu;
const POLITICAL = /\bwahl|regierung|präsident|parlament|minister|putsch|opposition|rücktritt|election|government|president|parliament|\bcoup\b|prime minister|cabinet|resign/iu;

const newsRef = (sourceId: string) => sourceRef(sourceId, 'media');

function countryTerms(countries: string[]): string[] {
  return countries.flatMap((iso) => {
    const c = countryByIso2(iso);
    return c ? [c.de, c.en, ...c.alt].filter((n) => n.length >= 4) : [];
  });
}

export interface ConflictFileOptions {
  signal?: AbortSignal;
  /** GDELT DOC abfragen (gedrosselt; Standard: ja) */
  media?: boolean;
  /** Medienmeldungen der letzten Tage (Standard 14) */
  newsDays?: number;
  now?: number;
}

/**
 * Konfliktakte nach Anforderung 13. `id` aus `listConflicts()`. Null, wenn es den Konflikt nicht (mehr) gibt.
 * Wirft nur bei Abbruch; jede Quelle meldet ihren Zustand in `sources`.
 */
export async function conflictFile(id: string, opts: ConflictFileOptions = {}): Promise<ConflictFile | null> {
  const now = opts.now ?? Date.now();
  const { signal } = opts;
  const list = await listConflicts({ signal });
  const summary = list.conflicts.find((c) => c.id === id);
  if (!summary) return null;
  const statuses: FetchStatus[] = [...list.sources];
  const status = (s: FetchStatus) => { statuses.push(s); };
  const guard = async <T>(sourceId: string, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (e) {
      if (isAbort(e)) throw e;
      status(failedStatus(sourceId, e));
      return null;
    }
  };

  // UCDP-Ereignisse aus dem gemeinsamen Abruf der Liste (zwischengespeichert)
  const ucdp = await guard('ucdp', () => loadUcdpRecent(2, signal));
  const ucdpEvents = !ucdp ? [] : summary.origin === 'ucdp'
    ? ucdp.events.filter((e) => `ucdp:${e.conflictId}` === id)
    : ucdp.events.filter((e) => e.country && summary.countries.includes(e.country));
  const ucdpRef = sourceRef('ucdp', 'research');
  const ucdpAsOf = ucdp?.coversTo ?? null;

  const iso3 = summary.countries.map((c) => countryByIso2(c)?.iso3).filter((c): c is string => !!c);
  const wikiLang: 'de' | 'en' | null = summary.wiki.de ? 'de' : summary.wiki.en ? 'en' : null;
  const terms = countryTerms(summary.countries);
  const docQuery = terms.length ? `"${countryByIso2(summary.countries[0])?.en ?? terms[0]}" (war OR conflict OR fighting OR ceasefire)` : null;
  const relatedConflicts = [...new Set(ucdpEvents.map((e) => e.conflictId))].slice(0, 3);

  const [wiki, displacement, hdx, relief, news, doc, sanctions, travel, czibs, apiEvents] = await Promise.all([
    wikiLang ? guard('conflict-wikipedia', async () => {
      const r = await fetchWikiSummary(wikiLang, summary.wiki[wikiLang]!, signal);
      status(okStatus('conflict-wikipedia', r ? 1 : 0, r?.fetchedAt ?? now, r?.stale ?? false));
      return r;
    }) : Promise.resolve((status(skippedStatus('conflict-wikipedia', 'Kein Wikipedia-Artikel verknüpft')), null)),
    summary.countries.length ? guard('unhcr', async () => {
      const r = await fetchDisplacement(signal, now);
      const items = r.data.items.filter((f) => f.iso2 && summary.countries.includes(f.iso2));
      status(okStatus('unhcr', items.length, r.fetchedAt, r.stale));
      return { ...r, items };
    }) : Promise.resolve(null),
    iso3.length ? guard('hdx', async () => {
      const r = await fetchHdxDatasets(iso3[0], { signal });
      status(okStatus('hdx', r.data.datasets.length, r.fetchedAt, r.stale));
      return r;
    }) : Promise.resolve(null),
    iso3.length ? guard('reliefweb', async () => {
      const r = await fetchReliefReports(iso3[0], { signal });
      status(okStatus('reliefweb', r.data.length, r.fetchedAt, r.stale));
      return r;
    }) : Promise.resolve(null),
    guard('news', async () => {
      const rows = await db.list<ArticleRow>('news_articles', {
        where: [['published_at', '>=', now - (opts.newsDays ?? 14) * DAY], ['scope', '=', 'WORLD']], orderBy: [{ col: 'published_at', desc: true }], limit: 5000,
      });
      const re = terms.length ? new RegExp(`(?:^|[^\\p{L}])(?:${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?:$|[^\\p{L}])`, 'iu') : null;
      const hits = rows.filter((a) => (a.country && summary.countries.includes(a.country)) || (re && re.test(a.title)) || fold(a.title).includes(fold(summary.name)));
      status(okStatus('news', hits.length, now));
      return hits;
    }),
    opts.media !== false && docQuery ? guard('gdelt-doc', async () => {
      const r = await fetchGdeltDoc(docQuery, { timespan: '3d', max: 20, signal });
      status(okStatus('gdelt-doc', r.data.length, r.fetchedAt, r.stale));
      return r;
    }) : Promise.resolve((status(skippedStatus('gdelt-doc', opts.media === false ? 'Nicht angefragt' : 'Kein Land bekannt')), null)),
    summary.countries.length ? guard('eu-sanctionsmap', async () => {
      const r = await fetchEuSanctions(signal);
      const regimes = r.data.filter((x) => x.country && summary.countries.includes(x.country));
      status(okStatus('eu-sanctionsmap', regimes.length, r.fetchedAt, r.stale));
      return { ...r, data: regimes };
    }) : Promise.resolve(null),
    summary.countries.length ? guard('us-travel', async () => {
      const r = await fetchUsTravel(signal);
      const list = r.data.advisories.filter((a) => summary.countries.includes(a.country));
      status(okStatus('us-travel', list.length, r.fetchedAt, r.stale));
      return { ...r, data: list };
    }) : Promise.resolve(null),
    summary.countries.length ? guard('easa-czib', async () => {
      const r = await fetchCzibs(signal);
      const list = r.data.filter((c) => c.active && c.country && summary.countries.includes(c.country));
      status(okStatus('easa-czib', list.length, r.fetchedAt, r.stale));
      return { ...r, data: list };
    }) : Promise.resolve(null),
    relatedConflicts.length ? guard('ucdp-api', async () => {
      const results = [];
      for (const cid of relatedConflicts) results.push(await fetchUcdpApiEvents(cid, { from: now - 730 * DAY, signal }));
      const events = results.flatMap((r) => r.data);
      status(okStatus('ucdp-api', events.length, results[0]?.fetchedAt ?? now, results.some((r) => r.stale)));
      return { events, fetchedAt: results[0]?.fetchedAt ?? now };
    }) : Promise.resolve(null),
  ]);

  /* Bezeichnung, Länder, Parteien */
  const wdRef = sourceRef('conflict-wikidata', 'reference');
  const wdAt = list.sources.find((s) => s.sourceId === 'conflict-wikidata')?.fetchedAt ?? null;
  const ucdpAt = ucdp?.fetchedAt ?? null;
  const nameFacts: Fact<string>[] = summary.origin === 'wikidata'
    ? [{ value: summary.name, source: wdRef, kind: 'reference', asOf: null, fetchedAt: wdAt, url: summary.qid ? `https://www.wikidata.org/wiki/${summary.qid}` : null }]
    : [{ value: summary.name, source: ucdpRef, kind: 'research', asOf: ucdpAsOf, fetchedAt: ucdpAt, note: { de: 'Bezeichnung des UCDP-Konflikts (Konfliktparteien)', en: 'UCDP conflict name (parties)' } }];

  const countryFacts: Fact<{ iso2: string; name: Bi | null }>[] = summary.countries.map((iso2) => ({
    value: { iso2, name: countryName(iso2) }, source: summary.origin === 'wikidata' ? wdRef : ucdpRef, kind: summary.origin === 'wikidata' ? 'reference' : 'research',
    asOf: summary.origin === 'wikidata' ? null : ucdpAsOf, fetchedAt: summary.origin === 'wikidata' ? wdAt : ucdpAt,
  }));

  const partyFacts: Fact<Party>[] = [];
  if (summary.origin === 'wikidata') {
    for (const p of summary.parties) partyFacts.push({ value: { name: p, side: null, qid: null }, source: wdRef, kind: 'reference', asOf: null, fetchedAt: wdAt, note: { de: 'Teilnehmer laut Wikidata (P710)', en: 'Participant per Wikidata (P710)' } });
  }
  const dyads = new Map<string, UcdpEvent>();
  for (const e of ucdpEvents) if (!dyads.has(e.dyadId)) dyads.set(e.dyadId, e);
  for (const e of dyads.values()) {
    const note: Bi = summary.origin === 'wikidata'
      ? { de: `UCDP-Konfliktpaar „${e.dyadName}“ im selben Land; Zuordnung über das Land, nicht über eine gemeinsame Kennung.`, en: `UCDP dyad "${e.dyadName}" in the same country; linked by country, not by a shared identifier.` }
      : { de: `UCDP-Konfliktpaar „${e.dyadName}“`, en: `UCDP dyad "${e.dyadName}"` };
    for (const [name, side] of [[e.sideA, 'a'], [e.sideB, 'b']] as const) {
      if (!name || partyFacts.some((f) => f.value.name === name && f.source.id === 'ucdp')) continue;
      partyFacts.push({ value: { name, side, qid: null }, source: ucdpRef, kind: 'research', asOf: ucdpAsOf, fetchedAt: ucdpAt, note });
    }
  }

  /* Hintergrund */
  const background: Section<{ title: string; extract: string; lang: string }> = wiki?.data.extract
    ? { facts: [{ value: { title: wiki.data.title, extract: wiki.data.extract, lang: wiki.data.lang }, source: sourceRef('conflict-wikipedia', 'reference'), kind: 'reference', asOf: wiki.data.revisedAt, fetchedAt: wiki.fetchedAt, url: wiki.data.url, note: { de: 'Kurzfassung des Wikipedia-Artikels, CC BY-SA 4.0', en: 'Summary of the Wikipedia article, CC BY-SA 4.0' } }], empty: null }
    : wikiLang
      ? empty('Wikipedia-Artikel nicht abrufbar oder ohne Kurzfassung.', 'Wikipedia article not available or without summary.')
      : empty('Kein Wikipedia-Artikel verknüpft; ein Hintergrundtext wird nicht erzeugt.', 'No Wikipedia article linked; no background text is generated.');

  /* Ereignisse: Forschung */
  const allResearch = [...ucdpEvents, ...(apiEvents?.events ?? []).filter((e) => !ucdpEvents.some((x) => x.id === e.id))];
  const researchEvents: Fact<ResearchEvent>[] = allResearch
    .sort((a, b) => (b.start ?? 0) - (a.start ?? 0)).slice(0, 100)
    .map((e) => ({
      value: {
        id: e.id, date: e.start, place: e.place, adm1: e.adm1, country: e.country, violence: VIOLENCE_LABEL[e.violence], deaths: { best: e.deaths.best, low: e.deaths.low, high: e.deaths.high },
        dyad: e.dyadName, sideA: e.sideA, sideB: e.sideB, sources: e.sourceOffices, precision: e.precision,
      },
      source: ucdpEvents.includes(e) ? ucdpRef : sourceRef('ucdp-api', 'research'), kind: 'research', asOf: e.start, fetchedAt: ucdpEvents.includes(e) ? ucdpAt : apiEvents?.fetchedAt ?? null,
      note: UCDP_DELAY,
    }));
  const stats = (events: UcdpEvent[]): ResearchStats => {
    const byMonth = new Map<string, { events: number; deaths: number }>();
    const byViolence = new Map<number, { events: number; deaths: number }>();
    for (const e of events) {
      const m = e.start != null ? new Date(e.start).toISOString().slice(0, 7) : 'unbekannt';
      const a = byMonth.get(m) ?? { events: 0, deaths: 0 };
      byMonth.set(m, { events: a.events + 1, deaths: a.deaths + e.deaths.best });
      const v = byViolence.get(e.violence) ?? { events: 0, deaths: 0 };
      byViolence.set(e.violence, { events: v.events + 1, deaths: v.deaths + e.deaths.best });
    }
    return {
      events: events.length, deaths: events.reduce((d, e) => ({ best: d.best + e.deaths.best, low: d.low + e.deaths.low, high: d.high + e.deaths.high }), { best: 0, low: 0, high: 0 }),
      byViolence: [...byViolence].map(([v, x]) => ({ violence: VIOLENCE_LABEL[v as 1 | 2 | 3], ...x })),
      byMonth: [...byMonth].sort(([a], [b]) => a.localeCompare(b)).map(([month, x]) => ({ month, ...x })),
    };
  };
  const researchStats: Section<ResearchStats> = allResearch.length
    ? { facts: [{ value: stats(allResearch), source: ucdpRef, kind: 'research', asOf: ucdpAsOf, fetchedAt: ucdpAt, note: { ...UCDP_DELAY, de: `${UCDP_DELAY.de}${summary.link === 'country' ? ' Zuordnung über das Land.' : ''}`, en: `${UCDP_DELAY.en}${summary.link === 'country' ? ' Linked by country.' : ''}` } }], empty: null }
    : empty(
      ucdp ? 'UCDP meldet in den letzten Candidate-Monaten keine Ereignisse mit Todesopfern für diese Länder.' : 'UCDP nicht abrufbar.',
      ucdp ? 'UCDP reports no fatal events for these countries in the latest candidate months.' : 'UCDP not available.',
    );

  /* Medienmeldungen: Nachrichten (lokal) und GDELT DOC; nach Stichwörtern verteilt */
  const negotiations: Fact<MediaItem>[] = [];
  const political: Fact<MediaItem>[] = [];
  const mediaEvents: Fact<MediaItem>[] = [];
  const reactionNews: Fact<Reaction>[] = [];
  for (const a of news ?? []) {
    const fact = { value: { title: a.title, url: a.url, publisher: a.publisher, publishedAt: a.published_at }, source: newsRef(feedSource(a)), kind: 'media' as const, asOf: a.published_at, fetchedAt: a.fetched_at, url: a.url };
    if (NEGOTIATION.test(a.title)) negotiations.push(fact);
    else if (REACTION.test(a.title)) reactionNews.push({ ...fact, value: { type: 'news', title: a.title, detail: a.publisher } });
    else if (POLITICAL.test(a.title)) political.push(fact);
    else mediaEvents.push(fact);
  }
  for (const a of doc?.data ?? []) {
    const fact = { value: { title: a.title, url: a.url, publisher: a.domain, publishedAt: a.seenAt, query: docQuery ?? undefined }, source: sourceRef('gdelt-doc', 'media'), kind: 'media' as const, asOf: a.seenAt, fetchedAt: doc!.fetchedAt, url: a.url, note: { de: `GDELT-Suche: ${docQuery}`, en: `GDELT search: ${docQuery}` } };
    if (NEGOTIATION.test(a.title)) negotiations.push(fact);
    else mediaEvents.push(fact);
  }
  const NO_MEDIA_DE = 'Keine passende Medienmeldung in den gespeicherten Nachrichten der letzten Tage';
  const NO_MEDIA_EN = 'No matching media report in the stored news of the last days';

  /* Humanitäre Auswirkungen */
  const humanitarian: Fact<HumanitarianFact>[] = [];
  const PEOPLE: Bi = { de: 'Personen', en: 'people' };
  for (const f of displacement?.items ?? []) {
    const asOf = Date.UTC(f.year, 11, 31);
    const add = (label: Bi, value: number | null) => {
      if (value != null) humanitarian.push({ value: { label, value, unit: PEOPLE, country: f.iso2 }, source: sourceRef('unhcr', 'official'), kind: 'official', asOf, fetchedAt: displacement!.fetchedAt, note: { de: `Jahreswert ${f.year}, Herkunftsland ${f.name}`, en: `Annual figure ${f.year}, country of origin ${f.name}` } });
    };
    add({ de: 'Geflüchtete', en: 'Refugees' }, f.refugees);
    add({ de: 'Asylsuchende', en: 'Asylum seekers' }, f.asylumSeekers);
    add({ de: 'Binnenvertriebene', en: 'Internally displaced people' }, f.idps);
  }
  if (allResearch.length) {
    const d = stats(allResearch).deaths;
    humanitarian.push({ value: { label: { de: 'Todesopfer laut UCDP (beste Schätzung)', en: 'Fatalities per UCDP (best estimate)' }, value: d.best, unit: { de: `Personen (Spanne ${d.low}–${d.high})`, en: `people (range ${d.low}–${d.high})` }, country: null }, source: ucdpRef, kind: 'research', asOf: ucdpAsOf, fetchedAt: ucdpAt, note: UCDP_DELAY });
  }
  for (const r of relief?.data ?? []) {
    humanitarian.push({ value: { label: { de: 'Lagebericht', en: 'Situation report' }, value: r.title, unit: null, country: r.country }, source: sourceRef('reliefweb', 'official'), kind: 'official', asOf: r.publishedAt, fetchedAt: relief!.fetchedAt, url: r.url, note: r.sources.length ? { de: `Herausgeber: ${r.sources.join(', ')}`, en: `Publisher: ${r.sources.join(', ')}` } : undefined });
  }
  for (const d of hdx?.data.datasets ?? []) {
    humanitarian.push({ value: { label: { de: 'Datensatz', en: 'Dataset' }, value: d.title, unit: null, country: summary.countries[0] ?? null }, source: sourceRef('hdx', 'reference'), kind: 'reference', asOf: d.modifiedAt, fetchedAt: hdx!.fetchedAt, url: d.url, note: { de: `${d.organization ?? 'unbekannte Organisation'}; Lizenz: ${d.license ?? 'nicht angegeben'}`, en: `${d.organization ?? 'unknown organisation'}; licence: ${d.license ?? 'not stated'}` } });
  }

  /* Internationale Reaktionen */
  const reactions: Fact<Reaction>[] = [];
  for (const r of sanctions?.data ?? []) {
    reactions.push({ value: { type: 'sanctions', title: r.title, detail: [r.adoptedBy ? `beschlossen von ${r.adoptedBy}` : null, `${r.legalActs.length} Rechtsakte`].filter(Boolean).join(' · ') }, source: sourceRef('eu-sanctionsmap', 'official'), kind: 'official', asOf: r.amendedAt, fetchedAt: sanctions!.fetchedAt, url: r.url });
  }
  for (const a of travel?.data ?? []) {
    reactions.push({ value: { type: 'travel', title: `${a.name}: ${LEVEL_LABEL[a.level].de}`, detail: a.risks.map((k) => RISK_LABEL[k].de).join(', ') || null }, source: sourceRef('us-travel', 'official'), kind: 'official', asOf: a.updatedAt ?? a.publishedAt, fetchedAt: travel!.fetchedAt, url: a.url, note: { de: 'Sicht der US-Regierung', en: 'US government view' } });
  }
  for (const c of czibs?.data ?? []) {
    reactions.push({ value: { type: 'airspace', title: `${c.number}: ${c.title}`, detail: c.validUntil ? `gültig bis ${new Date(c.validUntil).toISOString().slice(0, 10)}` : null }, source: sourceRef('easa-czib', 'official'), kind: 'official', asOf: c.revisedAt ?? c.issuedAt, fetchedAt: czibs!.fetchedAt, url: c.url });
  }
  reactions.push(...reactionNews);

  /* Quellen und Stand */
  const latest = new Map<string, FetchStatus>();
  for (const s of statuses) latest.set(s.sourceId, s);
  const kindOf: Record<string, DataKind> = {
    ucdp: 'research', 'ucdp-api': 'research', 'conflict-wikidata': 'reference', 'conflict-wikipedia': 'reference', hdx: 'reference', unhcr: 'official', reliefweb: 'official',
    'eu-sanctionsmap': 'official', 'us-travel': 'official', 'easa-czib': 'official', news: 'media', 'gdelt-doc': 'media',
  };
  const asOf: Record<string, number | null> = {
    ucdp: ucdpAsOf, 'conflict-wikipedia': wiki?.data.revisedAt ?? null,
    unhcr: displacement?.items.length ? Date.UTC(Math.max(...displacement.items.map((i) => i.year)), 11, 31) : null,
  };
  const delay: Record<string, Bi> = {
    ucdp: UCDP_DELAY, 'ucdp-api': { de: 'Jährliches GED: Daten bis zum Ende des Vorjahres.', en: 'Annual GED: data up to the end of the previous year.' },
    unhcr: { de: 'Jahreswerte; keine aktuellen Bewegungen.', en: 'Annual figures; no current movements.' },
  };

  return {
    id, summary,
    name: section(nameFacts, 'Keine Bezeichnung', 'No name'),
    countries: section(countryFacts, 'Die Quelle nennt kein Land (Wikidata P17 fehlt).', 'The source names no country (Wikidata P17 missing).'),
    parties: section(partyFacts, 'Keine dokumentierten Beteiligten in Wikidata oder UCDP.', 'No documented participants in Wikidata or UCDP.'),
    background,
    political: section(political, `${NO_MEDIA_DE} (Stichwörter: Wahl, Regierung, Präsident …).`, `${NO_MEDIA_EN} (keywords: election, government, president …).`),
    events: {
      research: section(researchEvents, ucdp ? 'Keine UCDP-Ereignisse in den letzten Candidate-Monaten.' : 'UCDP nicht abrufbar.', ucdp ? 'No UCDP events in the latest candidate months.' : 'UCDP not available.'),
      researchStats,
      media: section(mediaEvents, NO_MEDIA_DE, NO_MEDIA_EN),
    },
    humanitarian: section(humanitarian, 'Keine humanitären Angaben abrufbar (UNHCR, HDX; ReliefWeb nur mit Appname).', 'No humanitarian information available (UNHCR, HDX; ReliefWeb only with appname).'),
    negotiations: section(negotiations, `${NO_MEDIA_DE} (Stichwörter: Verhandlung, Waffenruhe, Abkommen …).`, `${NO_MEDIA_EN} (keywords: talks, ceasefire, agreement …).`),
    reactions: section(reactions, 'Keine Sanktionen, Reisewarnungen, Luftraumwarnungen oder Meldungen zu Reaktionen gefunden.', 'No sanctions, travel advisories, airspace bulletins or reports on reactions found.'),
    sources: [...latest.values()].map((s) => ({ ref: sourceRef(s.sourceId, kindOf[s.sourceId] ?? 'media'), status: s })),
    updated: [...latest.values()].map((s) => ({ sourceId: s.sourceId, fetchedAt: s.fetchedAt, asOf: asOf[s.sourceId] ?? null, delay: delay[s.sourceId] ?? null })),
    generatedAt: now,
  };
}

/** Quelle einer gespeicherten Meldung (Feed-Anbieter); unbekannte Feeds zählen als eigene Feeds */
const feedSource = (a: ArticleRow): string => feedById(a.feed_id)?.source ?? 'news-custom';
