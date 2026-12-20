/**
 * GDELT 2.0 Events (15-Minuten-Export, Bericht B 2a): Lesen der Exportdateien und CAMEO-Begriffe.
 *
 * Eine Zeile ist ein maschinell aus Nachrichten kodiertes Ereignis, kein geprüftes Ereignis. Mehrere Zeilen können aus
 * demselben Artikel stammen und dieselbe Veranstaltung beschreiben (die Probe hat zwei Zeilen mit gleicher Adresse).
 * Akteursnamen werden bewusst nicht übernommen: Sie können Personen sein (Anforderung 12, keine Identifizierung).
 */
import { fipsToIso2, iso3ToIso2, parseCsv } from '@/core/parse';
import type { Bi } from '@/core/types';

export const GDELT_COLUMNS = 61;

/** Spalten (0-basiert), geprüft gegen 20261217210000.export.CSV (Bericht B) */
const C = {
  id: 0, sqlDate: 1, actor1Country: 7, actor1Type: 12, actor2Country: 17, actor2Type: 22, code: 26, root: 28, quad: 29, goldstein: 30,
  mentions: 31, sources: 32, articles: 33, tone: 34, geoType: 51, geoName: 52, geoCountry: 53, geoAdm1: 54, lat: 56, lon: 57, featureId: 58,
  dateAdded: 59, url: 60,
} as const;

/** Genauigkeit des Handlungsorts. GDELT-Typ 1 ist nur das Land: kein Ereignispunkt. */
export type GeoPrecision = 'city' | 'region' | 'country';

export interface GdeltRow {
  id: string;
  /** Ereignistag laut GDELT (JJJJ-MM-TT) */
  day: string;
  /** Aufnahme in GDELT (UTC, ms); entspricht dem Stempel der Exportdatei */
  addedAt: number;
  root: string; code: string; quad: number;
  goldstein: number | null; tone: number | null;
  /** Nennungen, Quellen und Artikel laut GDELT im 15-Minuten-Fenster; Schätzungen des Anbieters */
  mentions: number; sources: number; articles: number;
  /** CAMEO-Akteurstypen (z. B. LAB, CVL, GOV) und Länder; keine Namen */
  actorTypes: string[];
  actorCountries: string[];
  geoType: number;
  precision: GeoPrecision | null;
  /** Ortsname wie von GDELT: „Stadt, Region, Land“ */
  place: string;
  /** Stadt bzw. Region (erstes Glied von `place`) */
  placeLabel: string;
  /** Region (ADM1-Name), soweit erkennbar */
  regionLabel: string | null;
  country: string | null;   // ISO alpha-2 aus FIPS
  adm1: string;
  lat: number | null; lon: number | null;
  featureId: string;
  url: string;
}

export interface GdeltParseResult {
  rows: GdeltRow[];
  /** Zeilen der Datei insgesamt */
  total: number;
  /** übersprungen: falsche Spaltenzahl, alte Meldungen (Ereignistag weit vor der Aufnahme), außerhalb der gewünschten Codes */
  malformed: number;
  oldDated: number;
}

const num = (s: string): number | null => {
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const ymd = (s: string) => (/^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : '');
const stampMs = (s: string): number | null => {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
};

/** Ereignistag mehr als zwei Tage vor der Aufnahme: alte Geschichte, die wieder auftaucht (Bericht B: 7 von 1158 Zeilen) */
const OLD_MS = 2 * 86_400_000;

function precisionOf(type: number): GeoPrecision | null {
  if (type === 1) return 'country';
  if (type === 2 || type === 5) return 'region';
  if (type === 3 || type === 4) return 'city';
  return null;
}

/**
 * Liest eine entpackte Exportdatei (TAB, ohne Kopfzeile, ohne Anführungszeichen). `roots` begrenzt auf CAMEO-Grundcodes
 * („14“ = Protest). Wirft, wenn die Datei Zeilen hat, aber keine einzige die erwarteten 61 Spalten.
 */
export function parseGdeltExport(text: string, opts: { roots?: ReadonlySet<string> } = {}): GdeltParseResult {
  const table = parseCsv(text, { delimiter: '\t', quote: '' });
  const out: GdeltParseResult = { rows: [], total: table.length, malformed: 0, oldDated: 0 };
  for (const f of table) {
    if (f.length !== GDELT_COLUMNS) { out.malformed++; continue; }
    const root = f[C.root].padStart(2, '0');
    if (opts.roots && !opts.roots.has(root)) continue;
    const day = ymd(f[C.sqlDate]);
    const addedAt = stampMs(f[C.dateAdded]);
    if (!day || addedAt == null || !f[C.id]) { out.malformed++; continue; }
    if (Date.parse(`${day}T00:00:00Z`) < addedAt - OLD_MS) { out.oldDated++; continue; }
    const geoType = Number(f[C.geoType]) || 0;
    const lat = num(f[C.lat]);
    const lon = num(f[C.lon]);
    const valid = lat != null && lon != null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);
    const place = f[C.geoName].trim();
    const parts = place.split(',').map((p) => p.trim()).filter(Boolean);
    const precision = precisionOf(geoType);
    out.rows.push({
      id: f[C.id], day, addedAt, root, code: f[C.code], quad: Number(f[C.quad]) || 0,
      goldstein: num(f[C.goldstein]), tone: num(f[C.tone]),
      mentions: Number(f[C.mentions]) || 0, sources: Number(f[C.sources]) || 0, articles: Number(f[C.articles]) || 0,
      actorTypes: [f[C.actor1Type], f[C.actor2Type]].filter(Boolean),
      actorCountries: [...new Set([f[C.actor1Country], f[C.actor2Country]].map((c) => iso3ToIso2(c)).filter((c): c is string => !!c))],
      geoType, precision: valid ? precision : precision === 'country' ? 'country' : null,
      place, placeLabel: parts[0] ?? '', regionLabel: precision === 'city' && parts.length >= 3 ? parts[parts.length - 2].replace(/\s*\(general\)$/i, '') : precision === 'region' ? parts[0] ?? null : null,
      country: fipsToIso2(f[C.geoCountry]), adm1: f[C.geoAdm1],
      // Landesmittelpunkt (Typ 1) ist kein Ereignisort
      lat: valid && precision !== 'country' ? lat : null, lon: valid && precision !== 'country' ? lon : null,
      featureId: f[C.featureId], url: f[C.url].trim(),
    });
  }
  if (out.total > 0 && out.malformed === out.total) throw new Error(`GDELT-Export: keine Zeile mit ${GDELT_COLUMNS} Spalten`);
  return out;
}

/** Zeitstempel der Exportdatei aus ihrer Adresse */
export const stampOf = (url: string): string | null => /\/(\d{14})\.export\.CSV\.zip$/i.exec(url)?.[1] ?? null;
export const stampTime = (stamp: string): number | null => stampMs(stamp);
/** Stempel `steps` × 15 Minuten vor `stamp` */
export function stampBefore(stamp: string, steps: number): string {
  const t = stampMs(stamp)! - steps * 900_000;
  return new Date(t).toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

/* ── CAMEO ────────────────────────────────────────────────────────────── */
export type ProtestKind = 'dissent' | 'demonstration' | 'hunger-strike' | 'strike' | 'blockade' | 'riot' | 'assembly';
export type ProtestFamily = 'protest' | 'strike';

export const KIND_LABEL: Record<ProtestKind, Bi> = {
  dissent: { de: 'Politischer Protest', en: 'Political dissent' },
  demonstration: { de: 'Demonstration', en: 'Demonstration' },
  'hunger-strike': { de: 'Hungerstreik', en: 'Hunger strike' },
  strike: { de: 'Streik oder Boykott', en: 'Strike or boycott' },
  blockade: { de: 'Blockade', en: 'Blockade' },
  riot: { de: 'Gewaltsamer Protest', en: 'Violent protest' },
  assembly: { de: 'Versammlung', en: 'Assembly' },
};

/** CAMEO 140–145 → Art */
export function protestKind(code: string): ProtestKind | null {
  switch (code.slice(0, 3)) {
    case '140': return 'dissent';
    case '141': return 'demonstration';
    case '142': return 'hunger-strike';
    case '143': return 'strike';
    case '144': return 'blockade';
    case '145': return 'riot';
    default: return null;
  }
}
export const familyOf = (kind: ProtestKind): ProtestFamily => (kind === 'strike' ? 'strike' : 'protest');

/** Vierte Stelle der CAMEO-Codes 1411–1454: Anliegen laut Kodierung */
const PURPOSE: Record<string, Bi> = {
  '1': { de: 'für einen Führungswechsel', en: 'for leadership change' },
  '2': { de: 'für einen Politikwechsel', en: 'for policy change' },
  '3': { de: 'für Rechte', en: 'for rights' },
  '4': { de: 'für einen Wandel der Institutionen', en: 'for change in institutions' },
};
export const protestPurpose = (code: string): Bi | null => (/^14[1-5][1-4]$/.test(code) ? PURPOSE[code[3]] : null);

/** CAMEO-Akteurstypen, die einen Hinweis auf die Beteiligten geben (Gruppen, keine Personen) */
export const ACTOR_TYPE_LABEL: Record<string, Bi> = {
  LAB: { de: 'Beschäftigte, Gewerkschaften', en: 'Labour, unions' },
  EDU: { de: 'Bildung, Studierende', en: 'Education, students' },
  CVL: { de: 'Zivilbevölkerung', en: 'Civilians' },
  OPP: { de: 'Opposition', en: 'Opposition' },
  GOV: { de: 'Regierung', en: 'Government' },
  MED: { de: 'Medien', en: 'Media' },
  REL: { de: 'Religiöse Gruppen', en: 'Religious groups' },
  BUS: { de: 'Wirtschaft', en: 'Business' },
  AGR: { de: 'Landwirtschaft', en: 'Agriculture' },
  HLH: { de: 'Gesundheitswesen', en: 'Health' },
  JUD: { de: 'Justiz', en: 'Judiciary' },
  REF: { de: 'Geflüchtete', en: 'Refugees' },
  ENV: { de: 'Umweltgruppen', en: 'Environmental groups' },
  HRI: { de: 'Menschenrechtsgruppen', en: 'Human rights groups' },
  ELI: { de: 'Eliten', en: 'Elites' },
  MOD: { de: 'Gemäßigte', en: 'Moderates' },
  RAD: { de: 'Radikale', en: 'Radicals' },
};

/** CAMEO-Grundcodes */
export const ROOT_LABEL: Record<string, Bi> = {
  '01': { de: 'Öffentliche Erklärung', en: 'Public statement' },
  '02': { de: 'Appell', en: 'Appeal' },
  '03': { de: 'Absicht zur Zusammenarbeit', en: 'Intent to cooperate' },
  '04': { de: 'Konsultation', en: 'Consultation' },
  '05': { de: 'Diplomatische Zusammenarbeit', en: 'Diplomatic cooperation' },
  '10': { de: 'Forderung', en: 'Demand' },
  '11': { de: 'Missbilligung', en: 'Disapproval' },
  '12': { de: 'Ablehnung', en: 'Rejection' },
  '13': { de: 'Drohung', en: 'Threat' },
  '14': { de: 'Protest', en: 'Protest' },
  '15': { de: 'Demonstration militärischer Stärke', en: 'Exhibit force posture' },
  '16': { de: 'Abbau von Beziehungen', en: 'Reduce relations' },
  '17': { de: 'Zwang', en: 'Coerce' },
  '18': { de: 'Angriff', en: 'Assault' },
  '19': { de: 'Kampfhandlung', en: 'Fight' },
  '20': { de: 'Massengewalt', en: 'Mass violence' },
};
