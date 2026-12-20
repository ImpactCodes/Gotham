/**
 * Gruppierung nach Zeitpunkt (Tag), Region (Ort) und Thema (Art bzw. Thema der Anzeige) und Ableitung des Status
 * nach Anforderung 12. Die Zahl der Artikel und die Zahl der Veranstaltungen werden getrennt geführt.
 *
 * Status, in dieser Reihenfolge geprüft:
 *  1. Abgesagt: alle amtlichen Einträge vor dem Termin aus der Liste verschwunden, oder alle prüfbaren Meldungen melden eine Absage.
 *  2. Amtlich angezeigt (Berlin): nach dem Ende „Beendet“; läuft sie und berichtet eine unabhängige prüfbare Meldung, „Bestätigt“; sonst „Angemeldet“.
 *  3. Nur Medien: bestätigt mit kuratiertem Datensatz (ACLED), Pressemitteilung der Polizei oder mindestens zwei unabhängigen,
 *     prüfbaren Herkünften (gleiche Agentur, Verlag, Verbund, wortgleiche Schlagzeile zählen einmal). Bestätigt und vorbei: „Beendet“.
 *     Sonst „Angekündigt“, wenn alle prüfbaren Meldungen eine Ankündigung sind, oder „Unbestätigter Medienhinweis“.
 *     GDELT allein bestätigt nie: Die Zeilen sind maschinell kodiert und ohne Titel nicht auf Übernahmen prüfbar.
 */
import type { Bi } from '@/core/types';
import { countryName, fold, sourceRef, type DataKind, type SourceRef } from '@/modules/conflict/logic/shared';
import { KIND_LABEL, type ProtestFamily } from './gdelt';
import { countOrigins } from './origins';
import { dayBounds } from './records';
import type { ArticleRef, ProtestGroup, ProtestRecord, ProtestStatus } from './types';

const STOP = new Set(fold(`der die das den dem des ein eine einer und oder für gegen mit von vom zu zum zur in im an am auf aus bei nach über unter vor
demo demonstration demonstrationen kundgebung kundgebungen protest proteste mahnwache aufzug versammlung berlin streik warnstreik
the a an and of for against with in on at to protest protests rally march strike`).split(' '));
const topicTokens = (s: string | null) => new Set(fold(s ?? '').split(' ').filter((t) => t.length >= 4 && !STOP.has(t)));

const KIND_OF: Record<string, DataKind> = { official: 'official', authority: 'official', media: 'media', research: 'research' };

/** Schlüssel einer Anzeige: gleiches Thema am selben Tag ist eine Gruppe */
const officialKey = (r: ProtestRecord) => `${r.day}|${r.area.key}|assembly|${fold(r.topic ?? '').slice(0, 80)}`;
const mediaKey = (r: ProtestRecord) => `${r.day}|${r.area.key}|${r.family}`;

/** Meldung und Anzeige meinen dieselbe Versammlung: gleicher Tag und Ort, mindestens zwei gemeinsame kennzeichnende Wörter */
function matchesTopic(r: ProtestRecord, official: ProtestRecord): boolean {
  if (r.day !== official.day || r.area.key !== official.area.key || !r.title) return false;
  const a = topicTokens(r.title);
  let shared = 0;
  for (const t of topicTokens(official.topic)) if (a.has(t)) shared++;
  return shared >= 2;
}

const uniq = <T>(list: T[], key: (x: T) => string = String) => {
  const seen = new Set<string>();
  return list.filter((x) => { const k = key(x); if (seen.has(k)) return false; seen.add(k); return true; });
};

function countEvents(records: ProtestRecord[], official: boolean): ProtestGroup['events'] {
  if (official) {
    const live = records.filter((r) => r.origin === 'official' && !r.cancellation);
    const count = new Set(live.map((r) => `${r.start}|${r.end}|${fold(r.address ?? '')}`)).size;
    return {
      count, exact: true,
      basis: {
        de: `Amtlich angezeigt: ${count} Veranstaltung${count === 1 ? '' : 'en'} (gleiche Zeit und Anschrift zählt einmal${live.length > count ? `; ${live.length - count} doppelte Anzeige${live.length - count === 1 ? '' : 'n'}` : ''}).`,
        en: `Officially registered: ${count} event${count === 1 ? '' : 's'} (same time and address count once${live.length > count ? `; ${live.length - count} duplicate registration${live.length - count === 1 ? '' : 's'}` : ''}).`,
      },
    };
  }
  const places = new Set(records.flatMap((r) => (r.placeId ? [r.placeId] : [])));
  const count = Math.max(1, places.size);
  return {
    count, exact: false,
    basis: {
      de: `Geschätzt aus Medienberichten: ${count === 1 ? 'mindestens eine Veranstaltung' : `${count} genannte Orte`}. Die Zahl der Artikel sagt nichts über die Zahl der Veranstaltungen.`,
      en: `Estimated from media reports: ${count === 1 ? 'at least one event' : `${count} places named`}. The number of articles says nothing about the number of events.`,
    },
  };
}

function deriveStatus(records: ProtestRecord[], start: number | null, end: number | null, now: number): { status: ProtestStatus; reason: Bi } {
  const official = records.filter((r) => r.origin === 'official');
  const others = records.filter((r) => r.origin !== 'official');
  const checkable = others.filter((r) => r.origin !== 'media' || r.title);
  const past = end != null && now > end;

  if (official.length && official.every((r) => r.cancellation)) {
    return { status: 'cancelled', reason: { de: 'Vor dem Termin aus der amtlichen Liste entfernt (abgesagt oder zurückgezogen).', en: 'Removed from the official list before the date (cancelled or withdrawn).' } };
  }
  if (!official.length && checkable.length && checkable.every((r) => r.cancellation)) {
    return { status: 'cancelled', reason: { de: 'Alle prüfbaren Meldungen berichten von einer Absage; nicht amtlich bestätigt.', en: 'All verifiable reports mention a cancellation; not officially confirmed.' } };
  }
  const reports = checkable.filter((r) => !r.cancellation && !r.announcement);
  const { checkable: independent } = countOrigins(reports);

  if (official.length) {
    const after = start == null ? reports : reports.filter((r) => (r.publishedAt ?? 0) >= start);
    if (past) {
      return after.length
        ? { status: 'ended', reason: { de: `Angemeldeter Zeitraum vorbei; ${after.length} unabhängige Meldung(en) berichten.`, en: `Registered period over; ${after.length} independent report(s).` } }
        : { status: 'ended', reason: { de: 'Angemeldeter Zeitraum vorbei (amtliche Liste). Ob sie stattfand, meldet die Quelle nicht.', en: 'Registered period over (official list). The source does not say whether it took place.' } };
    }
    if (start != null && now >= start && after.length) {
      return { status: 'confirmed', reason: { de: 'Amtlich angemeldet und von einer unabhängigen Meldung seit Beginn berichtet.', en: 'Officially registered and reported by an independent report since it began.' } };
    }
    return { status: 'registered', reason: { de: 'Bei der Versammlungsbehörde angezeigt (amtliche Liste).', en: 'Registered with the assembly authority (official list).' } };
  }

  const research = reports.find((r) => r.origin === 'research');
  const authority = reports.find((r) => r.origin === 'authority');
  const confirmed = !!research || !!authority || independent >= 2;
  if (confirmed) {
    const why: Bi = research
      ? { de: 'Im kuratierten Datensatz ACLED erfasst.', en: 'Recorded in the curated ACLED dataset.' }
      : authority
        ? { de: 'Von einer Behörde (Polizei-Pressemitteilung) gemeldet.', en: 'Reported by an authority (police press release).' }
        : { de: `${independent} unabhängige, prüfbare Herkünfte berichten (gleiche Agentur, Verlag, Verbund oder wortgleiche Meldung zählt einmal).`, en: `${independent} independent, verifiable origins report it (same agency, publisher, network or identical report counts once).` };
    return past ? { status: 'ended', reason: { de: `Vorbei. ${why.de}`, en: `Over. ${why.en}` } } : { status: 'confirmed', reason: why };
  }
  const announced = checkable.filter((r) => !r.cancellation);
  if (announced.length && announced.every((r) => r.announcement)) {
    return { status: 'announced', reason: { de: 'Meldungen kündigen das Ereignis an; nicht amtlich angemeldet.', en: 'Reports announce the event; not officially registered.' } };
  }
  const gdelt = others.filter((r) => r.origin === 'media' && !r.title).length;
  return {
    status: 'unconfirmed',
    reason: independent === 1
      ? { de: 'Nur eine prüfbare Herkunft; keine unabhängige Bestätigung.', en: 'Only one verifiable origin; no independent confirmation.' }
      : { de: `Nur maschinell kodierte Hinweise (${gdelt} GDELT-Einträge); ohne Titel nicht auf Übernahmen prüfbar.`, en: `Only machine-coded hints (${gdelt} GDELT entries); without headlines not checkable for copies.` },
  };
}

function articlesOf(records: ProtestRecord[]): ArticleRef[] {
  const list = records.flatMap((r) => (r.url && r.origin !== 'official' && r.origin !== 'research'
    ? [{ url: r.url, title: r.title, publisher: r.publisher, publishedAt: r.publishedAt, sourceId: r.sourceId }] : []));
  return uniq(list.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0)), (a) => a.url.replace(/[?#].*$/, '').replace(/\/$/, ''));
}

function titleOf(records: ProtestRecord[], family: ProtestFamily): string {
  const official = records.find((r) => r.origin === 'official' && r.topic);
  if (official) return official.topic!;
  const headline = records.filter((r) => r.title).sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))[0];
  if (headline) return headline.title!;
  // Aus der Kodierung: Art, Anliegen, Ort. Kein frei formulierter Text.
  const lead = records[0];
  const kind = KIND_LABEL[records.find((r) => r.kind !== 'dissent')?.kind ?? lead.kind].de;
  const purpose = records.find((r) => r.purpose)?.purpose?.de;
  return `${family === 'strike' ? 'Streik' : kind}${purpose ? ` ${purpose}` : ''}${lead.area.label ? ` – ${lead.area.label}` : ''}`;
}

function build(key: string, family: ProtestFamily, records: ProtestRecord[], now: number): ProtestGroup {
  const official = records.some((r) => r.origin === 'official');
  const starts = records.flatMap((r) => (r.start != null ? [r.start] : []));
  const ends = records.flatMap((r) => (r.end != null ? [r.end] : []));
  // Bei Anzeigen bestimmen nur die amtlichen Zeiten Beginn und Ende
  const timed = official ? records.filter((r) => r.origin === 'official') : records;
  const start = official ? Math.min(...timed.map((r) => r.start ?? Infinity)) : starts.length ? Math.min(...starts) : null;
  const end = official ? Math.max(...timed.map((r) => r.end ?? -Infinity)) : ends.length ? Math.max(...ends) : null;
  const s = start != null && Number.isFinite(start) ? start : null;
  // Meldungen ohne Ereigniszeit: Der Tag der Meldung endet um Mitternacht (Berlin bzw. UTC)
  const lead0 = records[0];
  const bounds = dayBounds(lead0.day, lead0.country === 'DE' ? 'Europe/Berlin' : 'UTC');
  const e = end != null && Number.isFinite(end) ? end : bounds.end;
  const { status, reason } = deriveStatus(records, s, e, now);
  // Ohne Beginn (Medien nennen nur den Tag) gilt der Tag der Meldung als laufend, nicht als „bevorstehend“ (Wunsch 1 aus U12);
  // ein Aufruf („angekündigt“) ohne Termin bleibt bevorstehend
  const phase: ProtestGroup['phase'] = now > e ? 'past'
    : s != null ? (now >= s ? 'ongoing' : 'upcoming')
    : status !== 'announced' && now >= bounds.start ? 'ongoing' : 'upcoming';
  const placed = records.find((r) => r.origin === 'official' && r.lat != null)
    ?? records.find((r) => r.precision === 'city' && r.lat != null)
    ?? records.find((r) => r.precision === 'region' && r.lat != null);
  const lead = records[0];
  const articles = articlesOf(records);
  const reported = records.flatMap((r) => (r.reportedArticles != null ? [r.reportedArticles] : []));
  const { origins, checkable } = countOrigins(records);
  const published = records.flatMap((r) => (r.publishedAt != null ? [r.publishedAt] : []));
  return {
    id: `protest:${key}`, key, family, kinds: uniq(records.map((r) => r.kind)), status, statusReason: reason,
    phase,
    title: titleOf(records, family), topics: uniq(records.flatMap((r) => (r.topic ? [r.topic] : []))),
    purposes: uniq(records.flatMap((r) => (r.purpose ? [r.purpose] : [])), (b) => b.de),
    groups: uniq(records.flatMap((r) => r.groups), (b) => b.de),
    day: lead.day, start: s, end: e, country: lead.country, countryName: countryName(lead.country), area: lead.area,
    region: records.find((r) => r.region)?.region ?? null,
    lat: placed?.lat ?? null, lon: placed?.lon ?? null, precision: placed?.precision ?? 'country',
    addresses: uniq(records.flatMap((r) => (r.address ? [r.address] : []))),
    entries: records.length, events: countEvents(records, official),
    articles, articleCount: articles.length, reportedArticles: reported.length ? Math.max(...reported) : null,
    origins, checkableOrigins: checkable,
    sources: uniq(records.map((r) => r.sourceId)).map((id): SourceRef => sourceRef(id, KIND_OF[records.find((r) => r.sourceId === id)!.origin])),
    firstReportedAt: published.length ? Math.min(...published) : null,
    updatedAt: Math.max(...records.map((r) => Math.max(r.fetchedAt, r.publishedAt ?? 0))),
    records,
  };
}

/** Fasst Einträge zu Gruppen zusammen. Doppelte Einträge (gleiche Kennung) zählen einmal. */
export function groupRecords(input: ProtestRecord[], now = Date.now()): ProtestGroup[] {
  const records = uniq(input, (r) => r.id);
  const officialGroups = new Map<string, ProtestRecord[]>();
  for (const r of records) if (r.origin === 'official') officialGroups.set(officialKey(r), [...(officialGroups.get(officialKey(r)) ?? []), r]);
  const media = new Map<string, ProtestRecord[]>();
  for (const r of records) {
    if (r.origin === 'official') continue;
    const target = [...officialGroups.values()].find((g) => g.some((o) => matchesTopic(r, o)));
    if (target) target.push(r);
    else media.set(mediaKey(r), [...(media.get(mediaKey(r)) ?? []), r]);
  }
  const groups = [
    ...[...officialGroups].map(([key, list]) => build(key, list[0].family, list, now)),
    ...[...media].map(([key, list]) => build(key, list[0].family, list, now)),
  ];
  return groups.sort((a, b) => (b.start ?? b.updatedAt) - (a.start ?? a.updatedAt) || b.entries - a.entries);
}
