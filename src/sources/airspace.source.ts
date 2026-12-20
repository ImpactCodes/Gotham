/**
 * Veröffentlichte Luftraumbeschränkungen (Bericht B, Abschnitt 5): Conflict Zone Information Bulletins (CZIB) der EASA,
 * nur als HTML-Liste verfügbar. Nicht nutzbar und mit Grund geführt: GPSJam (Entscheidung des Nutzers), SafeAirspace
 * und europäische NOTAM (EAD, nur mit Konto).
 */
import { tr } from '@/core/i18n';
import { countryToIso2, htmlToText } from '@/core/parse';
import { fetchSource, type SourceResult } from '@/core/source';
import type { Bi, SourceDef } from '@/core/types';

const EASA_LIST = 'https://www.easa.europa.eu/en/domains/air-operations/czibs';

export interface Czib {
  /** Nummer ohne Revision, z. B. CZIB-2022-01; bleibt über Revisionen gleich */
  id: string;
  /** vollständige Nummer mit Revision, z. B. CZIB-2022-01R14 */
  number: string;
  revision: number | null;
  status: string;
  active: boolean;
  title: string;
  /** ISO alpha-2, wenn der Titel genau ein Land nennt; Meeresgebiete haben keins */
  country: string | null;
  /** Teilgebiet laut Titel („Baluchistan and Khyber Pakhtunkhwa provinces“) */
  area: string | null;
  issuedAt: number | null; revisedAt: number | null; validUntil: number | null;
  url: string;
}

const NUMBER = /((?:CZIB[-‐ ]?)?(\d{4})[-‐ ](\d{2})(?:\s*-?\s*R\s?(\d{1,2}))?)\s+Status:\s*([A-Za-z-]+)(?:\s+view)?/g;
const DATE = /(\d{2})\/(\d{2})\/(\d{4})/g;

const dmy = (d: string, m: string, y: string) => Date.UTC(+y, +m - 1, +d);

/** „Airspace of the Russian Federation“ → RU; „… Pakistan – Baluchistan …“ → PK mit Teilgebiet */
export function czibCountry(title: string): { country: string | null; area: string | null } {
  const subject = title.replace(/^airspace (?:of|over)\s+(?:the\s+)?/i, '').trim();
  const [head, ...rest] = subject.split(/\s+[–—-]\s+/);
  const country = countryToIso2(head) ?? countryToIso2(head.replace(/^the\s+/i, ''));
  return { country, area: rest.length ? rest.join(' – ').trim() : null };
}

interface Piece { number: string; year: string; seq: string; rev: string | undefined; status: string; at: number; end: number }

function build(p: Piece, segment: string): Czib | null {
  const dates = [...segment.matchAll(DATE)].map((m) => dmy(m[1], m[2], m[3]));
  const title = segment.replace(DATE, ' ').replace(/\s+/g, ' ').trim();
  if (!title) return null;
  const id = `CZIB-${p.year}-${p.seq}`;
  const { country, area } = czibCountry(title);
  const revision = p.rev != null ? Number(p.rev) : null;
  return {
    id, number: `${id}${revision != null ? `-R${revision}` : ''}`, revision, status: p.status, active: /^active$/i.test(p.status),
    title, country, area, issuedAt: dates[0] ?? null, revisedAt: dates[1] ?? null, validUntil: dates[2] ?? null,
    url: `${EASA_LIST}/${id.toLowerCase()}${revision != null ? `-r${revision}` : ''}`,
  };
}

function pieces(text: string): Piece[] {
  return [...text.matchAll(NUMBER)].map((m) => ({ number: m[1], year: m[2], seq: m[3], rev: m[4], status: m[5], at: m.index, end: m.index + m[0].length }));
}

/**
 * Liest die Liste. Mit Tabellenzeilen ist jede Zeile ein Bulletin. Als reiner Text (wie die Probe) ist die Reihenfolge
 * der Spalten nicht sicher: Ob Titel und Daten vor oder hinter der Nummer stehen, entscheidet das Ausgabejahr, das in der
 * Nummer steckt (CZIB-2022-01 wurde 2022 ausgegeben). Bei der Probe passt das in allen Fällen nur für „Daten und Titel
 * vor der Nummer“.
 */
export function parseCzibList(html: string): Czib[] {
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => htmlToText(m[1]).replace(/\s+/g, ' ').trim());
  const fromRows = rows.flatMap((row) => {
    const found = pieces(row);
    if (found.length !== 1) return [];
    const p = found[0];
    return [build(p, `${row.slice(0, p.at)} ${row.slice(p.end)}`)].filter((c): c is Czib => !!c);
  });
  if (fromRows.length) return dedupe(fromRows);

  const text = htmlToText(html).replace(/\s+/g, ' ').trim();
  const found = pieces(text);
  if (!found.length) return [];
  const before = found.map((p, i) => text.slice(i ? found[i - 1].end : 0, p.at));
  const after = found.map((p, i) => text.slice(p.end, i + 1 < found.length ? found[i + 1].at : text.length));
  const score = (segments: string[]) => found.reduce((n, p, i) => {
    const year = /(\d{2})\/(\d{2})\/(\d{4})/.exec(segments[i])?.[3];
    return n + (year === p.year ? 1 : year ? -1 : 0);
  }, 0);
  const segments = score(after) > score(before) ? after : before;
  return dedupe(found.map((p, i) => build(p, segments[i])).filter((c): c is Czib => !!c && (c.issuedAt != null || /airspace/i.test(c.title))));
}

/** Eine Nummer kann mit älteren Revisionen auftauchen: die höchste Revision gilt */
function dedupe(list: Czib[]): Czib[] {
  const best = new Map<string, Czib>();
  for (const c of list) {
    const b = best.get(c.id);
    if (!b || (c.revision ?? -1) > (b.revision ?? -1)) best.set(c.id, c);
  }
  return [...best.values()];
}

/** Täglich genügt; die Seite ist rund 680 KB groß. Leere Liste heißt „keine Bulletins erkannt“. */
export const fetchCzibs = (signal?: AbortSignal, cacheTtlSec = 43_200): Promise<SourceResult<Czib[]>> =>
  fetchSource('easa-czib', {
    url: EASA_LIST, expect: 'text', signal, cacheTtlSec, timeoutMs: 45_000,
    validate: (b: string) => {
      if (!/<html|<body|<table|<div/i.test(b)) throw new Error('keine HTML-Seite');
      return parseCzibList(b);
    },
  });

const unavailable = (d: { id: string; name: string; publisher: string; homepage: string; license: string; purpose: Bi; note: Bi }): SourceDef => ({
  id: d.id, name: d.name, publisher: d.publisher, homepage: d.homepage, license: d.license, attribution: d.publisher,
  purpose: d.purpose, access: 'unavailable', accessNote: d.note, category: 'aviation', intervalSec: 0,
  test: async () => ({ ok: false, message: tr(d.note.de, d.note.en) }),
});

export default [
  {
    id: 'easa-czib', name: 'EASA Conflict Zone Information Bulletins', publisher: 'European Union Aviation Safety Agency', category: 'aviation', access: 'free',
    purpose: { de: 'Veröffentlichte Warnungen und Beschränkungen für Lufträume über Konfliktgebieten', en: 'Published warnings and restrictions for airspace over conflict zones' },
    homepage: EASA_LIST, license: 'EASA, Urheberrecht; übernommen werden nur Fakten (Nummer, Gebiet, Daten)', attribution: 'European Union Aviation Safety Agency (EASA)',
    accessNote: {
      de: 'Nur als HTML-Seite (rund 680 KB), kein Feed; die App liest Nummer, Status, Gebiet und Daten. Ändert die EASA den Seitenaufbau, meldet die Quelle „keine Bulletins erkannt“. Maßgeblich ist das Bulletin selbst.',
      en: 'HTML page only (about 680 KB), no feed; the app reads number, status, area and dates. If EASA changes the page layout, the source reports "no bulletins recognised". The bulletin itself is authoritative.',
    },
    intervalSec: 86_400, minIntervalSec: 3600, timeoutMs: 45_000,
    async test() {
      const { data } = await fetchCzibs(undefined, 0);
      const active = data.filter((c) => c.active).length;
      return data.length
        ? { ok: true, count: data.length, message: tr(`${data.length} Bulletins, davon ${active} aktiv`, `${data.length} bulletins, ${active} active`) }
        : { ok: false, count: 0, message: tr('Seite geladen, aber keine Bulletins erkannt (Seitenaufbau geändert?)', 'Page loaded but no bulletins recognised (layout changed?)') };
    },
  },
  unavailable({
    id: 'gpsjam', name: 'GPSJam', publisher: 'GPSJAM.org (John Wiseman)', homepage: 'https://gpsjam.org/', license: 'Keine Lizenz genannt',
    purpose: { de: 'Regionale GPS- und GNSS-Störungen aus ADS-B-Daten', en: 'Regional GPS and GNSS interference from ADS-B data' },
    note: {
      de: 'Nicht verwendet (Entscheidung des Nutzers vom 17.12.2026): Die Daten sind technisch abrufbar, der Betreiber nennt aber keine Lizenz und keine Erlaubnis für die Weiterverwendung. Bis eine Erlaubnis vorliegt, bleibt die Ebene „Regionale GPS- und GNSS-Störungen“ leer. Eine andere freie Quelle gibt es nicht; airplanes.live verlangt inzwischen einen Schlüssel.',
      en: 'Not used (user decision of 17 Dec 2026): the data can technically be fetched, but the operator states no licence and no permission for reuse. Until permission is granted, the layer "Regional GPS and GNSS interference" stays empty. There is no other free source; airplanes.live now requires a key.',
    },
  }),
  unavailable({
    id: 'safeairspace', name: 'SafeAirspace.net', publisher: 'OPSGROUP', homepage: 'https://safeairspace.net/', license: 'Nicht geprüft',
    purpose: { de: 'Risikoeinstufung von Lufträumen', en: 'Airspace risk ratings' },
    note: {
      de: 'Nur als Webseite; der Feed ist gültig, enthält aber keine Einträge, die WordPress-Schnittstelle ist leer. Nicht automatisch nutzbar.',
      en: 'Website only; the feed is valid but has no entries, the WordPress interface is empty. Not usable automatically.',
    },
  }),
  unavailable({
    id: 'ead-notam', name: 'Europäische NOTAM (EAD)', publisher: 'EUROCONTROL European AIS Database', homepage: 'https://www.ead.eurocontrol.int/', license: 'Nur mit Konto',
    purpose: { de: 'Luftraumbeschränkungen und Sperrgebiete als NOTAM', en: 'Airspace restrictions and restricted areas as NOTAM' },
    note: {
      de: 'Zugang nur mit registriertem Konto; ein Konto wird nicht angelegt. Veröffentlichte Beschränkungen kommen deshalb aus den EASA-Bulletins, Sperrungen von US-Flughäfen aus der FAA (Luftfahrt).',
      en: 'Access only with a registered account; no account is created. Published restrictions therefore come from EASA bulletins, US airport closures from the FAA (aviation).',
    },
  }),
] satisfies SourceDef[] as SourceDef[];
