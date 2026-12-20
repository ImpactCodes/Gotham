/**
 * Gemeinsame Erstquelle einer Meldung (N11): Pressestellen von Polizei, Feuerwehr und Zoll. Drei Blätter, die dieselbe
 * Polizeimeldung umformulieren, sind keine drei unabhängigen Bestätigungen.
 *
 * Gezählt wird nur, wo der Text die Behörde als Quelle seiner Angaben nennt („teilte die Polizei mit“, „laut Polizei“,
 * „sagte ein Polizeisprecher“) oder die Meldung selbst von der Dienststelle stammt (Kopf „POL-IZ:“ bei Presseportal).
 * Eine bloße Erwähnung („Die Polizei sperrte die Straße“) ist keine Herkunftsangabe.
 */
import { cleanText } from './normalize';

export type FirstSource = 'Polizei' | 'Feuerwehr' | 'Zoll';
const ORDER: FirstSource[] = ['Polizei', 'Feuerwehr', 'Zoll'];

/** Kopf der Presseportal-Meldungen: Kürzel der Dienststelle vor dem Doppelpunkt */
const STATION: [FirstSource, RegExp][] = [
  ['Polizei', /^(?:POL|BPOL\p{L}*|LKA|BKA)\b[-\s\p{L}]*:/u],
  ['Feuerwehr', /^(?:FW|FFW|KFV|LFV)\b[-\s\p{L}]*:/u],
  ['Zoll', /^(?:HZA|ZOLL)\b[-\s\p{L}]*:/u],
];

const POLICE = String.raw`(?:(?:Bundes|Landes|Kriminal|Wasserschutz|Autobahn)polizei|Polizei)(?:direktion|inspektion|präsidium|revier|station|dienststelle|sprecher|sprecherin)?`;
const FIRE = String.raw`(?:Berufs|Werk)?[Ff]euerwehr(?:sprecher|sprecherin)?|Freiwillige[nr]? Feuerwehr`;
const CUSTOMS = String.raw`(?:Hauptzollamt|Zoll(?:fahndung|fahndungsamt|sprecher|sprecherin)?)`;
const VERB_PAST = String.raw`(?:mitteilte|berichtete|meldete|sagte|bestätigte|erklärte|angab)`;
const VERB = String.raw`(?:teilte|teilt|meldete|meldet|berichtete|berichtet|bestätigte|bestätigt|erklärte|erklärt|sagte|sagt)`;

/** Stellen, an denen der Text die Behörde als Quelle nennt; Gruppe 1 ist die Behörde. */
const attribution = (authority: string) => [
  // „teilte die Polizei am Donnerstag mit“, „teilte ein Sprecher der Polizei mit“
  String.raw`\bteilte\s+(?:die|der|ein|eine)\s+(?:Sprecher(?:in)?\s+der\s+)?(${authority})\b[^.!?]{0,80}?\bmit\b`,
  // „wie die Polizei mitteilte“
  String.raw`\bwie\s+(?:die|der|ein|eine)\s+(?:Sprecher(?:in)?\s+der\s+)?(${authority})\b[^.!?]{0,80}?\b${VERB_PAST}\b`,
  // „laut Polizei“, „nach Angaben der Polizei“, „nach Polizeiangaben“
  String.raw`\b(?:laut|nach\s+(?:Angaben|Auskunft|Informationen)\s+(?:der|des|von|eines|einer))\s+(?:Sprecher(?:in)?\s+der\s+)?(${authority})\b`,
  String.raw`\b(?:der|dem|des)\s+(${authority})\s+zufolge\b`,
  // „Die Polizei teilte mit“, „sagte ein Polizeisprecher“, „sagte eine Sprecherin der Feuerwehr“
  String.raw`\b(?:die|der)\s+(${authority})\s+${VERB}\b`,
  String.raw`\b${VERB}\s+(?:die|der|ein|eine)\s+(?:Sprecher(?:in)?\s+der\s+)?(${authority})\b`,
].map((p) => new RegExp(p, 'iu'));

const PATTERNS: [FirstSource, RegExp[]][] = [
  ['Polizei', [
    ...attribution(POLICE),
    /\b(?:nach|laut)\s+Polizeiangaben\b/iu,
    /\bPolizeisprecher(?:in)?\b/u,
    /\baccording to (?:the |local )?police\b/iu,
    /\bpolice (?:said|say|says|told|reported|confirmed)\b/iu,
    /\bpolice spokes(?:man|woman|person)\b/iu,
  ]],
  ['Feuerwehr', [
    ...attribution(FIRE),
    /\b(?:nach|laut)\s+Feuerwehrangaben\b/iu,
    /\bFeuerwehrsprecher(?:in)?\b/u,
    /\baccording to (?:the )?fire (?:service|department|brigade)\b/iu,
    /\bfire (?:service|department|brigade|officials) (?:said|say|says|told|reported|confirmed)\b/iu,
  ]],
  ['Zoll', attribution(CUSTOMS)],
];

/** Erstquellen in fester Reihenfolge, z. B. ['Polizei']. Leer, wenn der Text keine nennt. */
export function firstSources(title: string, summary?: string | null): FirstSource[] {
  const head = cleanText(title);
  const text = `${head}\n${cleanText(summary)}`;
  const found = new Set<FirstSource>();
  for (const [source, re] of STATION) if (re.test(head)) found.add(source);
  for (const [source, list] of PATTERNS) if (list.some((re) => re.test(text))) found.add(source);
  return ORDER.filter((s) => found.has(s));
}
