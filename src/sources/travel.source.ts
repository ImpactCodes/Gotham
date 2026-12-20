/**
 * Reisewarnungen (Bericht B, Abschnitt 4). Das Auswärtige Amt steht hinter einer Bot-Prüfung (Enodia) und ist deshalb
 * nicht nutzbar; die Reisehinweise des US-Außenministeriums sind frei (Public Domain) und täglich ausreichend.
 */
import { tr } from '@/core/i18n';
import { countryToIso2, fipsToIso2, htmlToText, parseDate } from '@/core/parse';
import { fetchSource, type SourceResult } from '@/core/source';
import type { Bi, SourceDef } from '@/core/types';

const US_ADVISORIES = 'https://cadataapi.state.gov/api/TravelAdvisories';

export type TravelLevel = 1 | 2 | 3 | 4;
export const LEVEL_LABEL: Record<TravelLevel, Bi> = {
  1: { de: 'Stufe 1: Übliche Vorsicht', en: 'Level 1: Exercise normal precautions' },
  2: { de: 'Stufe 2: Erhöhte Vorsicht', en: 'Level 2: Exercise increased caution' },
  3: { de: 'Stufe 3: Reise überdenken', en: 'Level 3: Reconsider travel' },
  4: { de: 'Stufe 4: Nicht reisen', en: 'Level 4: Do not travel' },
};

/** Gefahren, die die Hinweise benennen (Schlüsselwörter aus dem Text, nicht die Kürzel des Ministeriums) */
export type TravelRisk = 'armed-conflict' | 'terrorism' | 'civil-unrest' | 'crime' | 'kidnapping' | 'wrongful-detention' | 'health' | 'natural-disaster';
export const RISK_LABEL: Record<TravelRisk, Bi> = {
  'armed-conflict': { de: 'Bewaffneter Konflikt', en: 'Armed conflict' },
  terrorism: { de: 'Terrorismus', en: 'Terrorism' },
  'civil-unrest': { de: 'Unruhen', en: 'Civil unrest' },
  crime: { de: 'Kriminalität', en: 'Crime' },
  kidnapping: { de: 'Entführung', en: 'Kidnapping' },
  'wrongful-detention': { de: 'Willkürliche Inhaftierung', en: 'Wrongful detention' },
  health: { de: 'Gesundheit', en: 'Health' },
  'natural-disaster': { de: 'Naturkatastrophe', en: 'Natural disaster' },
};
const RISKS: [TravelRisk, RegExp][] = [
  ['armed-conflict', /\barmed conflict\b/i],
  ['terrorism', /\bterroris[mt]/i],
  ['civil-unrest', /\b(?:civil )?unrest\b/i],
  ['crime', /\bcrime\b/i],
  ['kidnapping', /\bkidnapping|hostage/i],
  ['wrongful-detention', /\bwrongful(?:ly)? detain|wrongful detention/i],
  ['health', /\bhealth\b/i],
  ['natural-disaster', /\bnatural disaster/i],
];

export interface TravelAdvisory {
  /** Ein Eintrag je Land (ISO alpha-2); ein Hinweis für mehrere Gebiete erscheint je Land */
  country: string;
  name: string;
  level: TravelLevel;
  title: string;
  summary: string;
  risks: TravelRisk[];
  url: string | null;
  publishedAt: number | null; updatedAt: number | null;
}

/** JSON-Liste der Hinweise. Einträge ohne erkennbares Land oder ohne Stufe entfallen und werden gezählt. */
export function parseUsTravel(body: unknown): { advisories: TravelAdvisory[]; skipped: number } {
  if (!Array.isArray(body)) throw new Error('Reisehinweise: Liste erwartet');
  const out: TravelAdvisory[] = [];
  let skipped = 0;
  for (const a of body as any[]) {
    const title = typeof a?.Title === 'string' ? a.Title.trim() : '';
    const m = /^(.*?)\s+[-–]\s+Level\s+([1-4])\s*:\s*(.+)$/i.exec(title);
    if (!m) { skipped++; continue; }
    const fips: string[] = Array.isArray(a.Category) ? a.Category.map((c: unknown) => fipsToIso2(String(c))).filter((c: string | null): c is string => !!c) : [];
    const countries: string[] = [...new Set(fips.length ? fips : [countryToIso2(m[1])].filter((c): c is string => !!c))];
    if (!countries.length) { skipped++; continue; }
    const summary = htmlToText(String(a.Summary ?? '')).replace(/\s+/g, ' ').trim();
    const risks = RISKS.filter(([, re]) => re.test(summary)).map(([k]) => k);
    for (const country of countries) {
      out.push({
        country, name: m[1].trim(), level: Number(m[2]) as TravelLevel, title, summary, risks,
        url: typeof a.Link === 'string' ? a.Link : null, publishedAt: parseDate(a.Published), updatedAt: parseDate(a.Updated),
      });
    }
  }
  // Mehrere Hinweise für dasselbe Land: der höchste und neueste gilt
  const best = new Map<string, TravelAdvisory>();
  for (const a of out) {
    const b = best.get(a.country);
    if (!b || a.level > b.level || (a.level === b.level && (a.updatedAt ?? 0) > (b.updatedAt ?? 0))) best.set(a.country, a);
  }
  return { advisories: [...best.values()], skipped };
}

export const fetchUsTravel = (signal?: AbortSignal, cacheTtlSec = 6 * 3600): Promise<SourceResult<{ advisories: TravelAdvisory[]; skipped: number }>> =>
  fetchSource('us-travel', { url: US_ADVISORIES, expect: 'json', signal, cacheTtlSec, timeoutMs: 45_000, validate: (b) => parseUsTravel(b) });

export default [
  {
    id: 'us-travel', name: 'US Travel Advisories', publisher: 'U.S. Department of State', category: 'events', access: 'free',
    purpose: { de: 'Reisewarnstufen 1 bis 4 für rund 200 Länder mit benannten Gefahren', en: 'Travel advisory levels 1 to 4 for about 200 countries with named risks' },
    homepage: 'https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories.html', license: 'Public Domain (US Government)',
    attribution: 'U.S. Department of State, travel.state.gov',
    accessNote: {
      de: 'Sicht der US-Regierung für US-Bürger; die Einstufung kann von der des Auswärtigen Amts abweichen, das automatisch nicht abrufbar ist. Täglicher Abruf genügt.',
      en: 'The US government view for US citizens; the rating may differ from the German Foreign Office, which cannot be fetched automatically. A daily fetch is enough.',
    },
    intervalSec: 6 * 3600, minIntervalSec: 3600, timeoutMs: 45_000,
    async test() {
      const { data } = await fetchUsTravel(undefined, 0);
      const four = data.advisories.filter((a) => a.level === 4).length;
      return { ok: true, count: data.advisories.length, message: tr(`${data.advisories.length} Länder, davon ${four} mit Stufe 4`, `${data.advisories.length} countries, ${four} at level 4`) };
    },
  },
  {
    id: 'auswaertiges-amt', name: 'Auswärtiges Amt (Reise- und Sicherheitshinweise)', publisher: 'Auswärtiges Amt', category: 'events', access: 'unavailable',
    purpose: { de: 'Reisewarnungen und Sicherheitshinweise aus deutscher Sicht', en: 'Travel warnings and safety advice from the German perspective' },
    homepage: 'https://www.auswaertiges-amt.de/de/ReiseUndSicherheit', docsUrl: 'https://www.auswaertiges-amt.de/opendata/travelwarning',
    license: 'Nicht geprüft', attribution: 'Auswärtiges Amt',
    accessNote: {
      de: 'Auch die offene Schnittstelle /opendata/travelwarning liefert nur eine Bot-Prüfung („Enodia Verification“, HTTP 400). Sperren werden nicht umgangen. Reisewarnungen kommen deshalb vom US-Außenministerium.',
      en: 'Even the open interface /opendata/travelwarning only returns a bot check ("Enodia Verification", HTTP 400). Blocks are not bypassed. Travel warnings therefore come from the US Department of State.',
    },
    intervalSec: 0,
    test: async () => ({ ok: false, message: tr('Vom Anbieter gesperrt (Bot-Prüfung)', 'Blocked by the provider (bot check)') }),
  },
] satisfies SourceDef[] as SourceDef[];
