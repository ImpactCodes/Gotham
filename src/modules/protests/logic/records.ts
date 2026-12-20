/**
 * Wandelt die Lieferungen der Quellen in einheitliche Protest-Einträge. Keine Personennamen: Von GDELT kommen nur
 * Akteurstypen, von ACLED weder Akteure noch Notizen, von Berlin nur Thema und Ort der Anzeige.
 */
import { countryByIso2 } from '@/core/parse';
import type { BerlinAssembly } from '@/sources/assemblies.source';
import type { GkgPlace } from '@/sources/gdelt.source';
import type { AcledEvent } from '@/modules/conflict/logic/parse';
import { dayOf, domainOf, fold } from '@/modules/conflict/logic/shared';
import type { ArticleRow, NewsFeed } from '@/modules/news/logic';
import { ACTOR_TYPE_LABEL, familyOf, protestKind, protestPurpose, type GdeltRow, type ProtestKind } from './gdelt';
import type { PlacePrecision, ProtestRecord } from './types';

const DAY_MS = 86_400_000;

/** Stadtmitte Berlin laut Ortsverzeichnis (Kreis 11000 „Berlin, Stadt“); die amtliche Liste hat keine Koordinaten */
export const BERLIN_CENTRE = { lat: 52.523, lon: 13.414 } as const;

const areaOf = (precision: PlacePrecision | null, label: string, country: string | null): ProtestRecord['area'] => {
  if ((precision === 'city' || precision === 'region') && label.trim()) {
    return { key: `${country ?? 'XX'}|${precision === 'city' ? 'c' : 'r'}:${fold(label)}`, label: label.trim(), precision };
  }
  const c = countryByIso2(country);
  return { key: `${country ?? 'XX'}|-`, label: c?.de ?? country ?? '', precision: 'country' };
};

/** Beginn und Ende eines Kalendertags in UTC oder Berliner Zeit */
export const dayBounds = (day: string, zone: 'UTC' | 'Europe/Berlin'): { start: number; end: number } => {
  const utc = Date.parse(`${day}T00:00:00Z`);
  if (zone === 'UTC') return { start: utc, end: utc + DAY_MS - 1 };
  // Mitternacht in Berlin liegt 1 oder 2 Stunden vor Mitternacht UTC
  const offset = (t: number) => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', hour: 'numeric' }).formatToParts(t);
    return Number(parts.find((p) => p.type === 'hour')?.value ?? 0) * 3_600_000;
  };
  const start = utc - offset(utc);
  return { start, end: start + DAY_MS - 1 };
};

const base = (p: Partial<ProtestRecord> & Pick<ProtestRecord, 'id' | 'sourceId' | 'origin' | 'kind' | 'day' | 'fetchedAt' | 'area'>): ProtestRecord => ({
  family: familyOf(p.kind), purpose: null, topic: null, groups: [], start: null, end: null, publishedAt: null, country: null, region: null,
  lat: null, lon: null, precision: null, address: null, url: null, title: null, summary: null, publisher: null, agency: null,
  announcement: false, cancellation: false, reportedArticles: null, reportedSources: null, placeId: null, ...p,
});

/* ── GDELT ────────────────────────────────────────────────────────────── */
export function gdeltRecord(r: GdeltRow, fetchedAt: number): ProtestRecord | null {
  const kind = protestKind(r.code);
  if (!kind) return null;
  const precision = r.precision;
  const drawable = precision !== 'country' && r.lat != null && r.lon != null;
  const { start, end } = dayBounds(r.day, 'UTC');
  return base({
    id: `gdelt-events:${r.id}`, sourceId: 'gdelt-events', origin: 'media', kind, purpose: protestPurpose(r.code),
    groups: [...new Set(r.actorTypes)].flatMap((t) => (ACTOR_TYPE_LABEL[t] ? [ACTOR_TYPE_LABEL[t]] : [])),
    day: r.day, start, end, publishedAt: r.addedAt, fetchedAt, country: r.country,
    area: areaOf(drawable ? precision : null, r.placeLabel, r.country), region: r.regionLabel,
    lat: drawable ? r.lat : null, lon: drawable ? r.lon : null, precision: drawable ? precision : precision === 'country' ? 'country' : null,
    url: r.url || null, publisher: domainOf(r.url), reportedArticles: r.articles || null, reportedSources: r.sources || null,
    placeId: r.featureId || (drawable ? `${r.lat},${r.lon}` : null),
  });
}

/* ── Versammlungsbehörde Berlin ───────────────────────────────────────── */
export function berlinRecord(a: BerlinAssembly, fetchedAt: number): ProtestRecord {
  const address = [[a.plz, a.street].filter(Boolean).join(' '), a.route ? `Aufzug: ${a.route}` : ''].filter(Boolean).join(' · ') || null;
  return base({
    id: `berlin-versammlungen:${a.id}`, sourceId: 'berlin-versammlungen', origin: 'official', kind: 'assembly',
    family: /streik|arbeitskampf/i.test(a.topic) ? 'strike' : 'protest',
    topic: a.topic || null, title: a.topic || null, day: a.day, start: a.start, end: a.end, fetchedAt, country: 'DE', region: 'Berlin',
    area: { key: 'DE|c:berlin', label: 'Berlin', precision: 'city' }, lat: BERLIN_CENTRE.lat, lon: BERLIN_CENTRE.lon, precision: 'city',
    address, publisher: 'Polizei Berlin', url: 'https://www.berlin.de/polizei/service/versammlungsbehoerde/versammlungen-aufzuege/',
    placeId: `berlin:${fold(address ?? '')}`,
  });
}

/* ── Nachrichten ──────────────────────────────────────────────────────── */
/** Schlagzeilen, die eine Protestform nennen. „Strike“ allein ist im Englischen oft ein Luftschlag und zählt nicht. */
const KINDS: [ProtestKind, RegExp][] = [
  ['hunger-strike', /hungerstreik|hunger strike/iu],
  ['strike', /(?:^|[^\p{L}])(?:\p{L}*streik(?:s|en|e)?|ausstand|arbeitsniederlegung)(?:$|[^\p{L}])|\b(?:general|national|nationwide|workers'?|teachers'?|nurses'?|doctors'?|rail|transport|dock|port|union|public[- ]sector)\s+strikes?\b|\bon strike\b|\bstrike action\b|\bwalk(?:-| )?outs?\b|\bgo(?:es|ing)? on strike\b|\bstrikers?\b/iu],
  ['riot', /krawall|ausschreitung|randale|\briots?\b|\brioters?\b|\bunrest\b/iu],
  ['blockade', /sitzblockade|blockade|blockier|\bblockades?\b|\bblocked roads?\b/iu],
  // „rally“ und „march“ nur mit Anliegen: sonst Börsenerholung oder Monat
  // „Demo“ auch am Wortende („Großdemo“), nicht in „Demokratie“
  ['demonstration', /demos?\b|\bdemonstr\p{L}*|kundgebung|protest(?!ant)\p{L}*|mahnwache|\brall(?:y|ies) (?:against|for|in support of|in protest)\b|\bmarch(?:es)? (?:against|for|in support of)\b|\bmarched\b/iu],
];
/** Zukunft: Aufruf oder Ankündigung */
const ANNOUNCE = /ruf(?:t|en)\b.{0,70}\bauf\b|aufruf|kündig\p{L}*\s.{0,40}\ban\b|angekündigt|geplant|plan(?:t|en)\b.{0,30}(?:demo|streik|protest)|soll(?:en)?\b.{0,30}stattfinden|\bcall(?:s|ed)? for\b|\bannounc\p{L}*|\bplann?ed\b|\bto stage\b|\bwill (?:strike|protest|march|rally)\b/iu;
const CANCEL = /abgesagt|abgeblasen|ausgesetzt|verschoben|\bcancel+ed\b|\bcalled off\b|\bpostponed\b|\bsuspended\b/iu;

export function newsKind(title: string): ProtestKind | null {
  for (const [kind, re] of KINDS) if (re.test(title)) return kind;
  return null;
}

export function newsRecord(a: ArticleRow, feed: Pick<NewsFeed, 'source' | 'scope'> | undefined, fetchedAt = a.fetched_at): ProtestRecord | null {
  const title = a.title?.trim() ?? '';
  const kind = newsKind(title);
  if (!kind) return null;
  const country = a.country?.toUpperCase() ?? null;
  const zone = country === 'DE' ? 'Europe/Berlin' : 'UTC';
  const day = dayOf(a.published_at, zone);
  const placed = a.lat != null && a.lon != null && !!a.place;
  return base({
    id: `news:${a.id}`, sourceId: feed?.source ?? 'news-custom', origin: feed?.source === 'news-presseportal' ? 'authority' : 'media',
    kind, topic: title, title, summary: a.summary, day, publishedAt: a.published_at, fetchedAt, country,
    area: areaOf(placed ? 'city' : null, a.place ?? '', country), region: a.region,
    lat: placed ? a.lat : null, lon: placed ? a.lon : null, precision: placed ? 'city' : country ? 'country' : null,
    url: a.url, publisher: a.publisher, agency: a.agency, announcement: ANNOUNCE.test(title), cancellation: CANCEL.test(title),
    placeId: placed ? `${a.lat},${a.lon}` : null,
  });
}

/* ── ACLED ────────────────────────────────────────────────────────────── */
const ACLED_KIND: Record<string, ProtestKind> = {
  'Peaceful protest': 'demonstration', 'Protest with intervention': 'demonstration', 'Excessive force against protesters': 'demonstration',
  'Violent demonstration': 'riot', 'Mob violence': 'riot',
};
export function acledRecord(e: AcledEvent, fetchedAt: number): ProtestRecord | null {
  const kind = ACLED_KIND[e.subEventType] ?? (e.eventType === 'Protests' ? 'demonstration' : e.eventType === 'Riots' ? 'riot' : null);
  if (!kind) return null;
  const precision: PlacePrecision | null = e.lat == null ? null : e.geoPrecision <= 2 ? 'city' : 'region';
  const label = precision === 'city' ? e.location : e.admin1;
  const { start, end } = dayBounds(e.day, 'UTC');
  return base({
    id: `acled:${e.id}`, sourceId: 'acled', origin: 'research', kind, topic: null, title: null, day: e.day, start, end,
    publishedAt: e.updatedAt, fetchedAt, country: e.country, region: e.admin1 || null, area: areaOf(precision, label, e.country),
    lat: precision ? e.lat : null, lon: precision ? e.lon : null, precision: precision ?? 'country', publisher: 'ACLED',
    url: 'https://acleddata.com/', placeId: precision ? `${e.lat},${e.lon}` : null,
  });
}

/* ── GDELT GKG (Altbestand, nur wenn eingeschaltet) ───────────────────── */
export function gkgRecord(p: GkgPlace, fetchedAt: number, countryOf: (place: string) => string | null): ProtestRecord {
  const country = countryOf(p.place);
  const label = p.place.split(',')[0]?.trim() ?? '';
  const day = p.publishedAt != null ? dayOf(p.publishedAt) : dayOf(fetchedAt);
  const drawable = p.precision !== 'country';
  return base({
    id: `gdelt-gkg:${fold(p.url).slice(0, 120)}:${fold(p.place)}`, sourceId: 'gdelt-gkg', origin: 'media', kind: 'dissent', day,
    publishedAt: p.publishedAt, fetchedAt, country, area: areaOf(drawable ? p.precision : null, label, country),
    lat: drawable ? p.lat : null, lon: drawable ? p.lon : null, precision: p.precision, url: p.url, publisher: domainOf(p.url),
    placeId: drawable ? `${p.lat},${p.lon}` : null,
  });
}
