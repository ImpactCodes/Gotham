/** Erkennt die Nachrichtenagentur hinter einer Meldung. */
import { cleanText } from './normalize';

const AGENCIES: [string, string][] = [
  ['dpa', 'dpa(?:-AFX|-infocom|[-/]\\p{Ll}{2,6})*'],
  ['AFP', 'AFP'],
  ['Reuters', 'Reuters|REUTERS|rtr'],
  ['AP', 'AP|Associated Press'],
  ['epd', 'epd'],
  ['KNA', 'KNA'],
  ['APA', 'APA'],
];
const ANY = AGENCIES.map(([, p]) => p).join('|');
const LIST = `(?:${ANY})(?:\\s*(?:,|/|\\+|und|and|et|&)\\s*(?:${ANY}))*`;

/** Nur Stellen, die eine Herkunft angeben. Ein Bericht über eine Agentur ist keine Agenturmeldung. */
const PATTERNS = [
  // „Berlin (dpa) –", „(AFP, Reuters)"
  `\\(\\s*(${LIST})\\s*\\)`,
  // „Quelle: dpa", „Mit Material von AFP"
  `(?:[Qq]uellen?|[Ss]ources?|[Mm]it (?:Material|Informationen|Agenturmaterial) (?:von|der)|[Ww]ith (?:reporting|material) (?:by|from)|[Aa]vec)\\s*:?\\s+(?:der\\s+|the\\s+)?(${LIST})(?![\\p{L}\\p{N}])`,
  // „laut dpa", „according to Reuters", „told AP"
  `(?:[Ll]aut|[Nn]ach (?:Angaben|Informationen) (?:von|der)|[Aa]ccording to|[Tt]old|[Ss]elon|(?:teilte|sagte|berichtet|berichtete|meldet|meldete) (?:der |die )?(?:Nachrichtenagentur |Deutschen Presse-Agentur )?)\\s*(?:der |the |l')?(?:Nachrichtenagentur |news agency )?(${LIST})(?![\\p{L}\\p{N}-])`,
  // „…, meldet die Nachrichtenagentur AFP", „AFP reported"
  `(?:Nachrichtenagentur(?:en)?|news agency|agence)\\s+(${LIST})(?![\\p{L}\\p{N}-])`,
  `(?<![\\p{L}\\p{N}])(${LIST}) (?:reported|reports|berichtet|berichtete|meldet|meldete)(?![\\p{L}])`,
].map((p) => new RegExp(p, 'gu'));

const BYLINE = new RegExp(`^\\s*(?:[\\p{L} .]+(?:,| mit| with)\\s*)?(${LIST})\\s*$`, 'u');
const NAMES = AGENCIES.map(([name, p]) => [name, new RegExp(`(?<![\\p{L}\\p{N}])(?:${p})(?![\\p{L}\\p{N}])`, 'u')] as const);

/** Kennungen in fester Reihenfolge, z. B. ['dpa', 'AFP']. `author` ist das Autorenfeld des Feeds. */
export function detectAgencies(text: string, author?: string | null): string[] {
  const found = new Set<string>();
  const add = (s: string) => { for (const [name, re] of NAMES) if (re.test(s)) found.add(name); };
  const t = cleanText(text);
  for (const re of PATTERNS) for (const m of t.matchAll(re)) add(m[1]);
  const by = author ? BYLINE.exec(cleanText(author)) : null;
  if (by) add(by[1]);
  if (/Deutschen? Presse-Agentur/.test(t)) found.add('dpa');
  return AGENCIES.map(([name]) => name).filter((name) => found.has(name));
}
