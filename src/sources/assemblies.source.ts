/**
 * Amtliche Versammlungsdaten (Bericht B, Abschnitt 6): angezeigte Versammlungen und Aufzüge der Berliner Polizei.
 * Nur der JSON-Export ist offen; HTML und CSV stehen hinter einer Bot-Prüfung. Für andere Städte und für
 * Streikankündigungen der Gewerkschaften gibt es keine strukturierte Quelle (mit Grund am Ende).
 */
import { tr } from '@/core/i18n';
import { decodeEntities, parseDate } from '@/core/parse';
import { fetchSource, type SourceResult } from '@/core/source';
import type { Bi, SourceDef } from '@/core/types';

const BERLIN = 'https://www.berlin.de/polizei/service/versammlungsbehoerde/versammlungen-aufzuege/index.php/index/all.json?q=';
export const BERLIN_PAGE = 'https://www.berlin.de/polizei/service/versammlungsbehoerde/versammlungen-aufzuege/';

export interface BerlinAssembly {
  /** Kennung der Polizei Berlin */
  id: string;
  /** Kalendertag in Berlin (JJJJ-MM-TT) */
  day: string;
  from: string | null; to: string | null;
  /** Beginn und Ende (UTC, ms); ohne Uhrzeit der ganze Tag */
  start: number | null; end: number | null;
  /** Thema laut Anzeige; Veranstalter und Teilnehmer nennt die Quelle nicht */
  topic: string;
  plz: string; street: string; route: string;
}

export interface BerlinList {
  items: BerlinAssembly[];
  /** Gesamtzahl laut Antwort; weicht sie von der Liste ab, ist die Antwort unvollständig */
  count: number | null;
  complete: boolean;
}

const ZONE = { zone: 'Europe/Berlin' };
const clock = (s: unknown) => (typeof s === 'string' && /^\d{1,2}:\d{2}$/.test(s.trim()) ? s.trim().padStart(5, '0') : null);

/** Wirft, wenn `index` fehlt; eine leere Liste ist gültig („keine angezeigten Versammlungen“). */
export function parseBerlinAssemblies(body: any): BerlinList {
  if (!Array.isArray(body?.index)) throw new Error('Versammlungen: index fehlt');
  const items: BerlinAssembly[] = [];
  for (const r of body.index) {
    const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(r?.datum ?? '').trim());
    const id = r?.id != null ? String(r.id) : '';
    if (!m || !id) continue;
    const day = `${m[3]}-${m[2]}-${m[1]}`;
    const from = clock(r.von);
    const to = clock(r.bis);
    const dayStart = parseDate(`${r.datum} 00:00`, ZONE);
    let start = from ? parseDate(`${r.datum} ${from}`, ZONE) : dayStart;
    let end = to ? parseDate(`${r.datum} ${to}`, ZONE) : null;
    if (start != null && end != null && end <= start) end += 86_400_000; // über Mitternacht
    if (end == null && dayStart != null) end = parseDate(`${r.datum} 23:59`, ZONE);
    if (start == null) start = dayStart;
    items.push({
      id, day, from, to, start, end,
      // Live 18.12.2026: Themen enthalten HTML-Entitäten (z. B. „Du&#703;&#257;&#702;“ für Duʿāʾ)
      topic: decodeEntities(String(r.thema ?? '')).replace(/\s+/g, ' ').trim(),
      plz: String(r.plz ?? '').trim(), street: String(r.strasse_nr ?? '').replace(/\s+/g, ' ').trim(),
      route: String(r.aufzugsstrecke ?? '').replace(/\s+/g, ' ').trim(),
    });
  }
  const count = Number.isFinite(Number(body?.results?.count)) ? Number(body.results.count) : null;
  return { items, count, complete: count == null || count <= body.index.length };
}

/** Die Polizei aktualisiert die Liste zweimal täglich; Abruf höchstens stündlich. */
export const fetchBerlinAssemblies = (signal?: AbortSignal, cacheTtlSec = 3600): Promise<SourceResult<BerlinList>> =>
  fetchSource('berlin-versammlungen', { url: BERLIN, expect: 'json', signal, cacheTtlSec, timeoutMs: 30_000, validate: (b) => parseBerlinAssemblies(b) });

const unavailable = (d: { id: string; name: string; publisher: string; homepage: string; purpose: Bi; note: Bi }): SourceDef => ({
  id: d.id, name: d.name, publisher: d.publisher, homepage: d.homepage, license: 'Nicht anwendbar', attribution: d.publisher,
  purpose: d.purpose, access: 'unavailable', accessNote: d.note, category: 'events', intervalSec: 0,
  test: async () => ({ ok: false, message: tr(d.note.de, d.note.en) }),
});

export default [
  {
    id: 'berlin-versammlungen', name: 'Versammlungen Berlin', publisher: 'Polizei Berlin, Versammlungsbehörde', category: 'events', access: 'free',
    purpose: { de: 'Angezeigte Versammlungen und Aufzüge in Berlin (amtlich)', en: 'Registered assemblies and marches in Berlin (official)' },
    homepage: BERLIN_PAGE, license: 'Land Berlin; Lizenz in der Antwort nicht genannt (vermutlich Datenlizenz Deutschland, nicht geprüft)',
    attribution: 'Quelle: Polizei Berlin, Versammlungsbehörde',
    accessNote: {
      de: 'Nur Berlin. Die Liste nennt Datum, Uhrzeit, Thema, PLZ und Straße, aber keine Koordinaten: Punkte stehen deshalb in der Stadtmitte, die Anschrift steht im Eintrag. Veranstalter und Teilnehmer nennt die Quelle nicht. Einträge bis 2034 sind Platzhalter; die App zeigt die nächsten 14 Tage.',
      en: 'Berlin only. The list gives date, time, topic, postcode and street but no coordinates: points are therefore placed at the city centre, the address is in the entry. The source names neither organisers nor participants. Entries up to 2034 are placeholders; the app shows the next 14 days.',
    },
    intervalSec: 6 * 3600, minIntervalSec: 3600, timeoutMs: 30_000,
    async test() {
      const { data } = await fetchBerlinAssemblies(undefined, 0);
      return { ok: true, count: data.items.length, message: tr(`${data.items.length} angezeigte Versammlungen`, `${data.items.length} registered assemblies`) };
    },
  },
  unavailable({
    id: 'versammlungen-andere', name: 'Versammlungsbehörden anderer Städte', publisher: 'Versammlungsbehörden der Länder und Kommunen', homepage: 'https://www.berlin.de/polizei/',
    purpose: { de: 'Angezeigte Versammlungen außerhalb Berlins, kommunale Veranstaltungskalender', en: 'Registered assemblies outside Berlin, municipal event calendars' },
    note: {
      de: 'Keine strukturierte amtliche Liste gefunden: Hamburg und München antworten mit 404, Nordrhein-Westfalen veröffentlicht nur Textseiten (Bericht B, nicht vollständig gesucht). Außerhalb Berlins stammen Proteste deshalb aus GDELT und Nachrichten und gelten als unbestätigter Medienhinweis.',
      en: 'No structured official list found: Hamburg and Munich answer 404, North Rhine-Westphalia only publishes text pages (report B, not searched exhaustively). Outside Berlin, protests therefore come from GDELT and news and count as unconfirmed media reports.',
    },
  }),
  unavailable({
    id: 'streikankuendigungen', name: 'Streikankündigungen der Gewerkschaften', publisher: 'ver.di, GDL, EVG', homepage: 'https://www.verdi.de/',
    purpose: { de: 'Offizielle Streikankündigungen', en: 'Official strike announcements' },
    note: {
      de: 'Keine Gewerkschaft bietet einen Feed an (ver.di, GDL und EVG: 404). Streiks kommen aus GDELT (CAMEO 143) und aus Nachrichtenmeldungen mit „Streik“ im Titel.',
      en: 'No union offers a feed (ver.di, GDL and EVG: 404). Strikes come from GDELT (CAMEO 143) and from news items with "strike" in the headline.',
    },
  }),
] satisfies SourceDef[] as SourceDef[];
