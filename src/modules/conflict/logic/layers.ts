/**
 * Ladefunktionen der Ebenen Geopolitik (07.1) und Sicherheitslage (07.2), außer den Protest-Ebenen.
 *
 * Angaben für ein ganzes Land (Reisewarnung, Sanktionen, Luftraum, Flucht) stehen am Mittelpunkt des Landes und tragen
 * `props.precision = 'country'`: Das ist kein Ereignisort. Fehlt ein gültiger Mittelpunkt, gibt es keinen Punkt.
 * Ereignisse (UCDP, GDELT) erscheinen nur mit Orts- oder Regionsgenauigkeit, nie am Landesmittelpunkt.
 */
import { db } from '@/core/db';
import { isAbort } from '@/core/source';
import type { GeoItem, LayerContext, Severity } from '@/core/types';
import { fetchCzibs, type Czib } from '@/sources/airspace.source';
import { fetchDisplacement, fetchPeaceMissions, fetchReliefDisasters, fetchWikidataConflicts, loadUcdpRecent } from '@/sources/conflict.source';
import { gdeltWindow, gdeltWindowHours } from '@/sources/gdelt.source';
import { loadCivilWarnings, loadGdacs } from '@/sources/hazards.source';
import { fetchEuSanctions, type SanctionRegime } from '@/sources/sanctions.source';
import { fetchUsTravel, LEVEL_LABEL, RISK_LABEL, type TravelAdvisory, type TravelRisk } from '@/sources/travel.source';
import { feedById, groupArticles, type ArticleRow } from '@/modules/news/logic';
import { ROOT_LABEL, type GdeltRow } from '@/modules/protests/logic/gdelt';
import { VIOLENCE_LABEL, type UcdpEvent } from './parse';
import { countryAnchor, fold, retireLater } from './shared';

const DAY = 86_400_000;

/** Punkt am Landesmittelpunkt für Angaben über ein ganzes Land */
function countryItem(iso2: string, item: Omit<GeoItem, 'lat' | 'lon' | 'country'>): GeoItem | null {
  const at = countryAnchor(iso2);
  if (!at) return null;
  return { ...item, lat: at.lat, lon: at.lon, country: iso2, props: { ...item.props, precision: 'country', countryName: at.name } };
}

/* ── Konfliktzonen (Wikidata) ─────────────────────────────────────────── */
export async function conflictZonesLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const { data, fetchedAt } = await fetchWikidataConflicts(ctx.signal);
  return data.flatMap((c) => {
    if (c.lat == null || c.lon == null) return [];
    return [{
      id: `conflict-wikidata:${c.qid}`, layerId: 'conflict-zones', lat: c.lat, lon: c.lon, title: c.name,
      summary: [c.description, c.start ? `seit ${new Date(c.start).getUTCFullYear()}` : null].filter(Boolean).join(' · ') || undefined,
      severity: 3 as Severity, status: 'ongoing', category: 'armed-conflict', fetchedAt, country: c.countries.length === 1 ? c.countries[0] : undefined,
      url: `https://www.wikidata.org/wiki/${c.qid}`, sourceId: 'conflict-wikidata', sourceName: 'Wikidata', groupKey: `wikidata:${c.qid}`,
      props: { conflictId: `wikidata:${c.qid}`, qid: c.qid, countries: c.countries, parties: c.parties.map((p) => p.name), start: c.start, precision: 'representative', wiki: { de: c.dewiki, en: c.enwiki } },
    }];
  });
}

/* ── UCDP: Regionen und Ereignisse ────────────────────────────────────── */
const ucdpSeverity = (deaths: number): Severity => (deaths >= 25 ? 4 : deaths >= 10 ? 3 : deaths >= 1 ? 2 : 1);
const placed = (e: UcdpEvent) => e.lat != null && e.lon != null && (e.precision === 'city' || e.precision === 'region');

/** Aggregiert je Land und Provinz: Zahl der Ereignisse und Todesopfer der neuesten Candidate-Monate */
export async function conflictRegionsLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const r = await loadUcdpRecent(2, ctx.signal);
  const groups = new Map<string, UcdpEvent[]>();
  for (const e of r.events) {
    if (!placed(e)) continue;
    const key = `${e.country ?? fold(e.countryName)}:${fold(e.adm1 || e.countryName)}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const versions = r.files.map((f) => f.version);
  return [...groups].map(([key, list]) => {
    const deaths = list.reduce((n, e) => n + e.deaths.best, 0);
    const last = Math.max(...list.map((e) => e.start ?? 0));
    const conflicts = [...new Set(list.map((e) => e.conflictName))];
    return {
      id: `ucdp:region:${key}`, layerId: 'conflict-regions', lat: list.reduce((s, e) => s + e.lat!, 0) / list.length, lon: list.reduce((s, e) => s + e.lon!, 0) / list.length,
      title: `${list[0].adm1 || list[0].countryName}: ${list.length} Ereignisse, ${deaths} Todesopfer`,
      summary: `${conflicts.slice(0, 3).join('; ')}${conflicts.length > 3 ? ` (+${conflicts.length - 3})` : ''} · UCDP ${versions.join(', ')}`,
      severity: ucdpSeverity(deaths), status: 'research', category: 'conflict-region', eventTime: last || undefined, fetchedAt: r.fetchedAt,
      country: list[0].country ?? undefined, region: list[0].adm1 || undefined, value: deaths, unit: 'Todesopfer', sourceId: 'ucdp', sourceName: 'UCDP',
      props: {
        events: list.length, deaths, conflicts, versions, coversFrom: r.coversFrom, coversTo: r.coversTo, precision: 'region', aggregated: true,
        byViolence: [1, 2, 3].map((v) => ({ violence: VIOLENCE_LABEL[v as 1 | 2 | 3], events: list.filter((e) => e.violence === v).length })).filter((x) => x.events),
      },
    };
  });
}

export async function conflictEventsLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const r = await loadUcdpRecent(2, ctx.signal);
  const versions = r.files.map((f) => f.version);
  return r.events.filter(placed).map((e) => ({
    id: `ucdp:${e.id}`, layerId: 'conflict-events', lat: e.lat!, lon: e.lon!, title: e.conflictName,
    summary: `${e.place || e.adm1}${e.adm1 && e.place !== e.adm1 ? `, ${e.adm1}` : ''} · ${e.deaths.best} Todesopfer (${e.deaths.low}–${e.deaths.high}) · ${VIOLENCE_LABEL[e.violence].de}`,
    severity: ucdpSeverity(e.deaths.best), status: e.status ?? 'research', category: `violence-${e.violence}`, eventTime: e.start ?? undefined, fetchedAt: r.fetchedAt,
    country: e.country ?? undefined, region: e.adm1 || undefined, value: e.deaths.best, unit: 'Todesopfer', sourceId: 'ucdp', sourceName: 'UCDP', groupKey: `ucdp:${e.conflictId}`,
    props: {
      dyad: e.dyadName, sideA: e.sideA, sideB: e.sideB, violence: VIOLENCE_LABEL[e.violence], deaths: e.deaths, sources: e.sources, sourceOffices: e.sourceOffices,
      wherePrec: e.wherePrec, precision: e.precision, end: e.end, versions, conflictId: `ucdp:${e.conflictId}`,
    },
  }));
}

/* ── Flucht (UNHCR) ───────────────────────────────────────────────────── */
export async function displacementLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const r = await fetchDisplacement(ctx.signal);
  return r.data.items.flatMap((f) => {
    const total = (f.refugees ?? 0) + (f.asylumSeekers ?? 0) + (f.idps ?? 0);
    if (!f.iso2 || total < 1000) return [];
    const item = countryItem(f.iso2, {
      id: `unhcr:${f.iso3}`, layerId: 'displacement', title: `${f.name}: ${total.toLocaleString('de-DE')} Vertriebene (${f.year})`,
      summary: `Geflüchtete ${(f.refugees ?? 0).toLocaleString('de-DE')} · Asylsuchende ${(f.asylumSeekers ?? 0).toLocaleString('de-DE')} · Binnenvertriebene ${(f.idps ?? 0).toLocaleString('de-DE')} (Herkunftsland, Jahreswert)`,
      severity: (total >= 1_000_000 ? 4 : total >= 100_000 ? 3 : total >= 10_000 ? 2 : 1) as Severity, category: 'displacement', eventTime: Date.UTC(f.year, 11, 31),
      fetchedAt: r.fetchedAt, value: total, unit: 'Personen', sourceId: 'unhcr', sourceName: 'UNHCR',
      url: `https://www.unhcr.org/refugee-statistics/`,
      props: { year: f.year, refugees: f.refugees, asylumSeekers: f.asylumSeekers, idps: f.idps, returnedRefugees: f.returnedRefugees, returnedIdps: f.returnedIdps, stateless: f.stateless, otherInNeed: f.otherInNeed },
    });
    return item ? [item] : [];
  });
}

/* ── Humanitäre Krisen: GDACS Orange/Rot, ReliefWeb mit Appname ───────── */
export async function humanitarianLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const [gdacs, relief] = await Promise.allSettled([
    loadGdacs(['EQ', 'TC', 'FL', 'VO', 'DR', 'WF', 'TS'], 'humanitarian-crises', ctx.signal),
    fetchReliefDisasters(ctx.signal),
  ]);
  for (const r of [gdacs, relief]) if (r.status === 'rejected' && isAbort(r.reason)) throw r.reason;
  const items: GeoItem[] = [];
  if (gdacs.status === 'fulfilled') items.push(...gdacs.value.filter((i) => (i.severity ?? 0) >= 3 && i.status === 'current'));
  if (relief.status === 'fulfilled') {
    for (const d of relief.value.data) {
      const base = {
        id: `reliefweb:${d.id}`, layerId: 'humanitarian-crises', title: d.name, summary: d.types.join(', ') || undefined, severity: 3 as Severity,
        status: d.status ?? 'current', category: 'humanitarian', eventTime: d.createdAt ?? undefined, fetchedAt: relief.value.fetchedAt,
        url: d.url ?? undefined, sourceId: 'reliefweb', sourceName: 'ReliefWeb', props: { types: d.types, countries: d.countries, glide: d.glide },
      };
      const item = d.lat != null && d.lon != null && d.primary
        ? { ...base, lat: d.lat, lon: d.lon, country: d.primary, props: { ...base.props, precision: 'country' } }
        : d.primary ? countryItem(d.primary, base) : null;
      if (item) items.push(item);
    }
  }
  // Ohne GDACS bleibt nur ReliefWeb; ist es nicht freigeschaltet, ist das Ergebnis der GDACS-Fehler
  if (gdacs.status === 'rejected' && relief.status === 'rejected') throw gdacs.reason;
  if (gdacs.status === 'rejected' && !items.length) throw gdacs.reason;
  return items;
}

/* ── Friedensmissionen (Wikidata) ─────────────────────────────────────── */
export async function peacekeepingLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const { data, fetchedAt } = await fetchPeaceMissions(ctx.signal);
  return data.flatMap((m) => {
    const base = {
      id: `conflict-wikidata:${m.qid}`, layerId: 'peacekeeping', title: m.name, summary: [m.description, m.start ? `seit ${new Date(m.start).getUTCFullYear()}` : null].filter(Boolean).join(' · ') || undefined,
      category: 'peace-mission', fetchedAt, url: `https://www.wikidata.org/wiki/${m.qid}`, sourceId: 'conflict-wikidata', sourceName: 'Wikidata',
      props: { qid: m.qid, countries: m.countries, start: m.start, wiki: { de: m.dewiki, en: m.enwiki } },
    };
    if (m.lat != null && m.lon != null) return [{ ...base, lat: m.lat, lon: m.lon, country: m.countries.length === 1 ? m.countries[0] : undefined, props: { ...base.props, precision: 'representative' } }];
    const item = m.countries.length === 1 ? countryItem(m.countries[0], base) : null;
    return item ? [item] : [];
  });
}

/* ── Reisewarnungen und Sicherheitswarnungen ──────────────────────────── */
const LEVEL_COLOR = { 1: 'var(--sev-1)', 2: 'var(--sev-2)', 3: 'var(--sev-3)', 4: 'var(--sev-4)' } as const;

function advisoryItem(a: TravelAdvisory, layerId: string, fetchedAt: number): GeoItem | null {
  return countryItem(a.country, {
    id: `us-travel:${a.country}`, layerId, title: `${a.name}: ${LEVEL_LABEL[a.level].de}`,
    summary: a.risks.length ? `Gefahren: ${a.risks.map((r) => RISK_LABEL[r].de).join(', ')}` : undefined, severity: a.level as Severity, color: LEVEL_COLOR[a.level],
    status: `level-${a.level}`, category: 'travel-advisory', eventTime: a.updatedAt ?? a.publishedAt ?? undefined, publishedAt: a.publishedAt ?? undefined, fetchedAt,
    url: a.url ?? undefined, sourceId: 'us-travel', sourceName: 'U.S. Department of State', dedupeKey: `us-travel:${a.country}`,
    props: { level: a.level, levelLabel: LEVEL_LABEL[a.level], risks: a.risks.map((r) => RISK_LABEL[r]), note: 'Sicht der US-Regierung für US-Bürger' },
  });
}

export async function travelLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const { data, fetchedAt } = await fetchUsTravel(ctx.signal);
  return data.advisories.map((a) => advisoryItem(a, 'travel-advisories', fetchedAt)).filter((i): i is GeoItem => !!i);
}

/** Gefahren, die als internationale Sicherheitswarnung gelten */
export const SECURITY_RISKS: TravelRisk[] = ['armed-conflict', 'terrorism', 'civil-unrest', 'kidnapping', 'wrongful-detention'];

/** Hinweise ab Stufe 3 mit Sicherheitsgefahr; gleiche Kennung wie die Reisewarnung, damit beide Ebenen nicht doppeln */
export async function securityWarningsLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const { data, fetchedAt } = await fetchUsTravel(ctx.signal);
  return data.advisories
    .filter((a) => a.level >= 3 && a.risks.some((r) => SECURITY_RISKS.includes(r)))
    .map((a) => advisoryItem(a, 'security-warnings', fetchedAt)).filter((i): i is GeoItem => !!i);
}

/* ── Sanktionen ───────────────────────────────────────────────────────── */
export async function sanctionsLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const { data, fetchedAt } = await fetchEuSanctions(ctx.signal);
  const byCountry = new Map<string, SanctionRegime[]>();
  for (const r of data) if (r.country) byCountry.set(r.country, [...(byCountry.get(r.country) ?? []), r]);
  return [...byCountry].flatMap(([iso2, list]) => {
    const amended = Math.max(...list.map((r) => r.amendedAt ?? 0));
    const item = countryItem(iso2, {
      id: `eu-sanctionsmap:${iso2}`, layerId: 'sanctions', title: `Sanktionen: ${list[0].countryName ?? iso2} (${list.length} ${list.length === 1 ? 'Regime' : 'Regime'})`,
      summary: list.map((r) => `${r.title}${r.adoptedBy ? ` (${r.adoptedBy})` : ''}`).join(' · '), severity: 2, category: 'sanctions',
      publishedAt: amended || undefined, fetchedAt, url: list[0].url, sourceId: 'eu-sanctionsmap', sourceName: 'EU Sanctions Map',
      props: { regimes: list.map((r) => ({ id: r.id, title: r.title, adoptedBy: r.adoptedBy, amendedAt: r.amendedAt, expiresAt: r.expiresAt, url: r.url, legalActs: r.legalActs.length })) },
    });
    return item ? [item] : [];
  });
}

/* ── Luftraum (EASA CZIB) ─────────────────────────────────────────────── */
function czibItem(c: Czib, layerId: string, fetchedAt: number): GeoItem | null {
  if (!c.country) return null;
  return countryItem(c.country, {
    id: `easa-czib:${c.id}`, layerId, title: `${c.title} (${c.number})`,
    summary: [c.area, c.validUntil ? `gültig bis ${new Date(c.validUntil).toISOString().slice(0, 10)}` : null].filter(Boolean).join(' · ') || undefined,
    severity: 3, status: c.status.toLowerCase(), category: 'airspace', eventTime: c.revisedAt ?? c.issuedAt ?? undefined, publishedAt: c.revisedAt ?? c.issuedAt ?? undefined,
    fetchedAt, url: c.url, sourceId: 'easa-czib', sourceName: 'EASA', dedupeKey: `easa-czib:${c.id}`,
    props: { number: c.number, revision: c.revision, area: c.area, issuedAt: c.issuedAt, revisedAt: c.revisedAt, validUntil: c.validUntil },
  });
}

/** Aktive Bulletins. Fehlt ein Bulletin in einer frischen, nicht leeren Liste, gilt es im Verlauf als zurückgezogen (N6). */
export async function airspaceLayer(ctx: Pick<LayerContext, 'signal'>, now = Date.now()): Promise<GeoItem[]> {
  const r = await fetchCzibs(ctx.signal);
  const items = r.data.filter((c) => c.active).map((c) => czibItem(c, 'airspace-restrictions', r.fetchedAt)).filter((i): i is GeoItem => !!i);
  if (!r.stale && r.data.length) {
    const inactive = new Map(r.data.filter((c) => !c.active).map((c) => [`easa-czib:${c.id}`, c.status]));
    retireLater('airspace-restrictions', new Set(items.map((i) => i.id)), { from: 0, to: now + DAY }, (row) => {
      const status = inactive.get(row.id);
      return status
        ? { status: 'expired', reason: { de: `EASA führt das Bulletin als „${status}“.`, en: `EASA lists the bulletin as "${status}".` } }
        : { status: 'withdrawn', reason: { de: 'Nicht mehr in der Liste der EASA.', en: 'No longer in the EASA list.' } };
    }, now);
  }
  return items;
}
/** Bulletins ohne Land (Meeresgebiete): keine Kartenpunkte, aber für Listen */
export const bulletinsWithoutCountry = (list: Czib[]) => list.filter((c) => c.active && !c.country);

/* ── Internationale Krisen (abgeleitet) ───────────────────────────────── */
/**
 * Länder mit amtlichen Warnsignalen höchster Stufe: US-Reisewarnung Stufe 4 oder aktives EASA-Bulletin.
 * Keine eigene Bewertung; jedes Signal steht mit Quelle und Stand im Objekt.
 */
export async function crisesLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const [travel, czib] = await Promise.allSettled([fetchUsTravel(ctx.signal), fetchCzibs(ctx.signal)]);
  for (const r of [travel, czib]) if (r.status === 'rejected' && isAbort(r.reason)) throw r.reason;
  if (travel.status === 'rejected' && czib.status === 'rejected') throw travel.reason;
  const signals = new Map<string, { source: string; title: string; at: number | null; url: string | null }[]>();
  const add = (iso2: string, s: { source: string; title: string; at: number | null; url: string | null }) => signals.set(iso2, [...(signals.get(iso2) ?? []), s]);
  if (travel.status === 'fulfilled') {
    for (const a of travel.value.data.advisories) if (a.level === 4) add(a.country, { source: 'us-travel', title: `${LEVEL_LABEL[4].de} (US-Außenministerium)`, at: a.updatedAt, url: a.url });
  }
  if (czib.status === 'fulfilled') {
    for (const c of czib.value.data) if (c.active && c.country) add(c.country, { source: 'easa-czib', title: `${c.number}: ${c.title}`, at: c.revisedAt ?? c.issuedAt, url: c.url });
  }
  const fetchedAt = Math.min(...[travel, czib].flatMap((r) => (r.status === 'fulfilled' ? [r.value.fetchedAt] : [])));
  const partial = travel.status === 'rejected' ? 'us-travel' : czib.status === 'rejected' ? 'easa-czib' : null;
  const items = [...signals].flatMap(([iso2, list]) => {
    const kinds = new Set(list.map((s) => s.source));
    const item = countryItem(iso2, {
      id: `crisis:${iso2}`, layerId: 'international-crises', title: `${countryAnchor(iso2)?.name.de ?? iso2}: ${list.length} amtliche${list.length === 1 ? 's' : ''} Warnsignal${list.length === 1 ? '' : 'e'}`,
      summary: list.map((s) => s.title).join(' · '), severity: (kinds.size >= 2 ? 4 : 3) as Severity, category: 'crisis', fetchedAt,
      sourceId: list[0].source, sourceName: [...kinds].map((k) => (k === 'us-travel' ? 'US Department of State' : 'EASA')).join(', '),
      props: { signals: list, derived: true, missingSource: partial },
    });
    return item ? [item] : [];
  });
  // Eine Quelle ausgefallen und nichts gefunden: „Abruf fehlgeschlagen“
  if (!items.length && travel.status === 'rejected') throw travel.reason;
  if (!items.length && czib.status === 'rejected') throw czib.reason;
  return items;
}

/* ── Zivilschutz (NINA, wie „Bevölkerungswarnungen“) ──────────────────── */
export async function civilProtectionLayer(ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  return (await loadCivilWarnings(ctx.signal)).map((i) => ({ ...i, layerId: 'civil-protection' }));
}

/* ── Medienbasierte Ebenen aus den gespeicherten Nachrichten ──────────── */
export const DIPLOMACY = /gipfel|verhandl|außenminist|aussenminist|botschafter|diplomat|staatsbesuch|abkommen|waffenruhe|waffenstillstand|\bsummit\b|\btalks\b|foreign minister|ambassador|diplomat|state visit|treaty|accord\b|ceasefire|truce|negotiat/iu;
/**
 * „Manöver“ nur als eigenes Wort oder mit militärischem Vorderglied: Ausweich-, Überhol- oder Wendemanöver sind Verkehrsmeldungen
 * (Live-Prüfung 18.12.2026: „Mutter stirbt nach Ausweichmanöver“ stand unter Übungen).
 */
export const EXERCISE = /(?<!\p{L})(?:nato-|militär|groß|marine|see|luftwaffen|herbst|frühjahrs|winter|truppen|flotten|kriegs|heeres|armee|bundeswehr-?)?manövern?s?(?!\p{L})|militärübung|großübung|nato-übung|übung der (?:bundeswehr|nato|marine|luftwaffe)|military (?:exercise|drill)s?|joint (?:military )?exercises?|naval (?:exercise|drill)s?|\bwar ?games\b|live-fire (?:exercise|drill)s?/iu;
export const MILITARY = /militär|armee|truppen|soldat|bundeswehr|\bnato\b|verteidigung|rüstung|waffenliefer|kampfjet|kriegsschiff|marine\b|luftwaffe|\bmilitary\b|\barmy\b|\btroops\b|\bsoldiers?\b|\bdefen[cs]e\b|\bmissiles?\b|\bwarships?\b|\bnavy\b|air force|\bweapons?\b|\barms (?:deal|deliver)/iu;

const NEWS_HOURS = 48;

/**
 * Meldungen mit sicherem Ort aus der Nachrichtendatenbank. Kennung `news:<Gruppe>` wie in „Nachrichten Welt“:
 * Sind beide Ebenen an, erscheint jede Meldung nur einmal.
 */
async function newsLayer(layerId: string, ctx: Pick<LayerContext, 'from'>, keep: (title: string, category: string) => boolean): Promise<GeoItem[]> {
  const rows = await db.list<ArticleRow>('news_articles', {
    where: [['lat', 'notnull'], ['published_at', '>=', Math.max(ctx.from, Date.now() - NEWS_HOURS * 3_600_000)]],
    orderBy: [{ col: 'published_at', desc: true }], limit: 5000,
  });
  return groupArticles(rows.filter((r) => keep(r.title, r.category))).map(({ id, lead, articles, independent, publishers }) => ({
    id: `news:${id}`, layerId, lat: lead.lat!, lon: lead.lon!, title: lead.title, summary: lead.summary ?? undefined,
    severity: (lead.breaking ? 3 : 1) as Severity, category: lead.category, publishedAt: lead.dateUnknown ? undefined : lead.published_at, fetchedAt: lead.fetched_at,
    country: lead.country ?? undefined, region: lead.region ?? undefined, url: lead.url, sourceId: feedById(lead.feed_id)?.source ?? 'news-custom', sourceName: lead.publisher,
    groupKey: id, props: { articleId: lead.id, place: lead.place, articles: articles.length, independent, publishers, kind: 'media' },
  }));
}

export const diplomacyNewsLayer = (ctx: Pick<LayerContext, 'from'>) => newsLayer('diplomacy', ctx, (t, c) => c === 'diplomacy' || DIPLOMACY.test(t));
export const militaryNewsLayer = (ctx: Pick<LayerContext, 'from'>) => newsLayer('military-news', ctx, (t) => MILITARY.test(t) && !EXERCISE.test(t));
export const exercisesLayer = (ctx: Pick<LayerContext, 'from'>) => newsLayer('exercises', ctx, (t) => EXERCISE.test(t));

/* ── GDELT: politische und diplomatische Ereignisse je Ort und Tag ────── */
export const POLITICAL_ROOTS = new Set(['01', '02', '03', '10', '11', '12', '13']);
export const DIPLOMATIC_ROOTS = new Set(['04', '05', '16']);

/**
 * Fasst kodierte Ereignisse je Ort und Tag zusammen. Nur Orte mit Stadt- oder Regionsgenauigkeit und mindestens zwei
 * verschiedenen Artikeln: einzelne Zeilen sind zu oft Fehlkodierungen.
 */
export function aggregateGdelt(rows: GdeltRow[], roots: ReadonlySet<string>, layerId: string, prefix: string, fetchedAt: number, minArticles = 2): GeoItem[] {
  const groups = new Map<string, GdeltRow[]>();
  for (const r of rows) {
    if (!roots.has(r.root) || r.lat == null || r.lon == null || (r.precision !== 'city' && r.precision !== 'region')) continue;
    const key = `${r.day}:${r.featureId || `${r.lat.toFixed(2)},${r.lon.toFixed(2)}`}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups].flatMap(([key, list]) => {
    const urls = [...new Set(list.map((r) => r.url).filter(Boolean))];
    if (urls.length < minArticles) return [];
    const byRoot = new Map<string, number>();
    for (const r of list) byRoot.set(r.root, (byRoot.get(r.root) ?? 0) + 1);
    const top = [...byRoot].sort((a, b) => b[1] - a[1]);
    const lead = list[0];
    return [{
      id: `gdelt-events:${prefix}:${key}`, layerId, lat: lead.lat!, lon: lead.lon!,
      title: `${lead.placeLabel || lead.place}: ${list.length} kodierte Ereignisse`,
      summary: top.slice(0, 3).map(([root, n]) => `${ROOT_LABEL[root]?.de ?? root} ${n}`).join(' · '),
      severity: (top[0][0] === '13' || top[0][0] === '16' ? 2 : 1) as Severity, status: 'unconfirmed', category: top[0][0],
      publishedAt: Math.max(...list.map((r) => r.addedAt)), fetchedAt,
      country: lead.country ?? undefined, region: lead.regionLabel ?? undefined, url: urls[0], sourceId: 'gdelt-events', sourceName: 'GDELT',
      props: {
        events: list.length, articles: urls.length, urls: urls.slice(0, 10), roots: top.map(([root, n]) => ({ root, label: ROOT_LABEL[root], count: n })),
        precision: lead.precision, place: lead.place, day: lead.day, kind: 'media-coded', note: 'Maschinell aus Nachrichten kodiert, nicht geprüft',
      },
    }];
  });
}

export async function gdeltLayer(layerId: string, roots: ReadonlySet<string>, prefix: string, ctx: Pick<LayerContext, 'signal'>): Promise<GeoItem[]> {
  const w = await gdeltWindow(gdeltWindowHours(), ctx.signal);
  return aggregateGdelt(w.rows, roots, layerId, prefix, w.fetchedAt);
}

/** Zeitraum der Nachrichten- und Medienebenen in Tagen */
export const MEDIA_WINDOW_DAYS = NEWS_HOURS / 24;
