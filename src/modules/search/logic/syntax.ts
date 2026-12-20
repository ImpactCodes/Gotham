/**
 * Liest die Suchsyntax so, wie der Kern sie liest (`crates/gotham-core/src/search.rs`, `lex`), und prüft sie vorab.
 * Der Kern lehnt keine Abfrage ab: Ein offenes Anführungszeichen, ein unlesbares Datum oder `type:` ohne Wert deutet er
 * stillschweigend um. Für die Oberfläche ist das eine ungültige Abfrage mit benennbarem Fehler.
 */
import type { Bi } from '@/core/types';
import type { QueryProblem, TextPart } from './types';

export const SEARCH_FIELDS = ['type', 'kind', 'country', 'source', 'location', 'after', 'before'] as const;
export type SearchField = (typeof SEARCH_FIELDS)[number];
/** So viele Zeichen liest der Kern; der Rest entfällt. */
export const MAX_QUERY_CHARS = 2000;

export interface Token {
  kind: 'word' | 'phrase' | 'and' | 'or' | 'not' | 'minus' | 'lparen' | 'rparen' | 'field';
  start: number; end: number;
  /** Wort ohne `*`, Phrase ohne Anführungszeichen, bei Feldern der Wert */
  text: string;
  field?: SearchField;
  prefix?: boolean;
  /** Phrase oder Feldwert in Anführungszeichen ohne schließendes Zeichen */
  unclosed?: boolean;
  /** Klammertiefe vor dem Token */
  depth: number;
}

const QUOTES = '"\u201C\u201D\u201E';
const isSpace = (c: string) => /\s/u.test(c);
const isField = (f: string): f is SearchField => (SEARCH_FIELDS as readonly string[]).includes(f);

/** Zerlegt wie der Lexer des Kerns; Positionen sind UTF-16-Stellen im übergebenen Text. */
export function tokenize(input: string): Token[] {
  const out: Token[] = [];
  let depth = 0;
  let i = 0;
  const n = input.length;
  while (i < n) {
    const c = input[i];
    if (isSpace(c)) { i++; continue; }
    if (c === '(') { out.push({ kind: 'lparen', start: i, end: i + 1, text: c, depth }); depth++; i++; continue; }
    if (c === ')') { depth = Math.max(0, depth - 1); out.push({ kind: 'rparen', start: i, end: i + 1, text: c, depth }); i++; continue; }
    if (QUOTES.includes(c)) {
      let j = i + 1;
      while (j < n && !QUOTES.includes(input[j])) j++;
      out.push({ kind: 'phrase', start: i, end: Math.min(n, j + 1), text: input.slice(i + 1, j), unclosed: j >= n, depth });
      i = j + 1;
      continue;
    }
    if (c === '-' && i + 1 < n && !isSpace(input[i + 1]) && (i === 0 || isSpace(input[i - 1]) || input[i - 1] === '(')) {
      out.push({ kind: 'minus', start: i, end: i + 1, text: c, depth });
      i++;
      continue;
    }
    let j = i;
    while (j < n && !isSpace(input[j]) && input[j] !== '(' && input[j] !== ')' && !QUOTES.includes(input[j])) j++;
    const word = input.slice(i, j);
    const colon = word.indexOf(':');
    const name = colon > 0 ? word.slice(0, colon).toLowerCase() : '';
    if (isField(name)) {
      const value = word.slice(colon + 1);
      if (!value && j < n && input[j] === '"') {
        let k = j + 1;
        while (k < n && input[k] !== '"') k++;
        out.push({ kind: 'field', field: name, start: i, end: Math.min(n, k + 1), text: input.slice(j + 1, k), unclosed: k >= n, depth });
        i = k + 1;
      } else {
        out.push({ kind: 'field', field: name, start: i, end: j, text: value, depth });
        i = j;
      }
      continue;
    }
    i = j;
    if (word === 'AND' || word === 'UND' || word === '&&') out.push({ kind: 'and', start: j - word.length, end: j, text: word, depth });
    else if (word === 'OR' || word === 'ODER' || word === '||' || word === '|') out.push({ kind: 'or', start: j - word.length, end: j, text: word, depth });
    else if (word === 'NOT' || word === 'NICHT') out.push({ kind: 'not', start: j - word.length, end: j, text: word, depth });
    else out.push({ kind: 'word', start: j - word.length, end: j, text: word.replaceAll('*', ''), prefix: word.endsWith('*'), depth });
  }
  return out;
}

/** Kalender der Oberfläche. Tests übergeben einen eigenen, die App nutzt die Zeitzone des Fensters. */
export interface Calendar {
  /** Mitternacht des Tages in Epoch-Millisekunden */
  midnight(year: number, month: number, day: number): number;
  /** Versatz östlich von UTC in Minuten zum Zeitpunkt `t` */
  offsetMin(t: number): number;
}
export const LOCAL_CALENDAR: Calendar = {
  midnight: (y, m, d) => new Date(y, m - 1, d).getTime(),
  offsetMin: (t) => -new Date(t).getTimezoneOffset(),
};

/** `YYYY`, `YYYY-MM` oder `YYYY-MM-DD` wie im Kern; null bei allem anderen, auch beim 30. Februar. */
export function parseDay(value: string): { year: number; month: number; day: number } | null {
  const parts = value.trim().split('-');
  if (parts.length > 3 || parts.some((p) => !/^\d{1,4}$/.test(p))) return null;
  const [year, month = 1, day = 1] = parts.map(Number);
  if (parts[0].length !== 4 || month < 1 || month > 12 || day < 1) return null;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day > last ? null : { year, month, day };
}

export interface QueryFilters {
  type: string[]; kind: string[]; country: string[]; source: string[]; location: string[];
  /** ausgeschlossene Werte (`-country:DE`), nach Feld */
  excluded: Partial<Record<SearchField, string[]>>;
}

export interface QueryAnalysis {
  tokens: Token[];
  problems: QueryProblem[];
  /** true, wenn keine Fehler vorliegen */
  ok: boolean;
  /** Suchwörter und Wortgruppen ohne ausgeschlossene, für die Hervorhebung */
  terms: { text: string; prefix: boolean }[];
  filters: QueryFilters;
  /** Datumsgrenzen aus dem Text im Kalender der Oberfläche; `before` ausschließlich */
  after: number | null; before: number | null;
  /** Text für den Kern: wie eingegeben, aber ohne die Datumsfilter, die oben schon als Zahl stehen */
  coreText: string;
  /** Versatz für Datumsfilter, die im Text bleiben mussten (in Klammern oder neben ODER) */
  tzOffsetMin: number;
  /** Es gibt etwas zu suchen: ein Wort, eine Wortgruppe oder ein Filter */
  hasContent: boolean;
}

const problem = (code: QueryProblem['code'], level: QueryProblem['level'], de: string, en: string, t?: { start: number; end: number }): QueryProblem =>
  ({ code, level, message: { de, en }, start: t?.start, end: t?.end });

const FIELD_NAME: Record<SearchField, Bi> = {
  type: { de: 'Typ', en: 'type' }, kind: { de: 'Art', en: 'kind' }, country: { de: 'Land', en: 'country' }, source: { de: 'Quelle', en: 'source' },
  location: { de: 'Ort', en: 'location' }, after: { de: 'ab', en: 'after' }, before: { de: 'vor', en: 'before' },
};

/** Prüft die Abfrage und zieht heraus, was die Oberfläche selbst braucht. Ruft den Kern nicht auf. */
export function analyzeQuery(text: string, calendar: Calendar = LOCAL_CALENDAR, now = Date.now()): QueryAnalysis {
  const input = text.normalize('NFC');
  const tokens = tokenize(input.slice(0, MAX_QUERY_CHARS));
  const problems: QueryProblem[] = [];
  const filters: QueryFilters = { type: [], kind: [], country: [], source: [], location: [], excluded: {} };
  const terms: { text: string; prefix: boolean }[] = [];
  let after: number | null = null;
  let before: number | null = null;
  let tzAt: number | null = null;
  const remove: [number, number][] = [];

  if (input.length > MAX_QUERY_CHARS) {
    problems.push(problem('too_long', 'warning', `Die Abfrage ist länger als ${MAX_QUERY_CHARS} Zeichen; der Rest wird nicht gelesen.`,
      `The query is longer than ${MAX_QUERY_CHARS} characters; the rest is not read.`, { start: MAX_QUERY_CHARS, end: input.length }));
  }

  let open = 0;
  tokens.forEach((t, i) => {
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    // Verneinungen direkt vor dem Token: jede kehrt die vorige um
    let negations = 0;
    for (let k = i - 1; k >= 0 && (tokens[k].kind === 'minus' || tokens[k].kind === 'not'); k--) negations++;
    const negated = negations % 2 === 1;

    if (t.kind === 'lparen') open++;
    if (t.kind === 'rparen') {
      if (open === 0) problems.push(problem('unbalanced_paren', 'error', 'Schließende Klammer ohne öffnende.', 'Closing parenthesis without an opening one.', t));
      else open--;
    }
    if (t.unclosed) {
      problems.push(problem('unclosed_quote', 'error', 'Ein Anführungszeichen ist nicht geschlossen.', 'A quotation mark is not closed.', t));
    }
    if (t.kind === 'and' || t.kind === 'or') {
      const leftOk = prev && !['and', 'or', 'not', 'minus', 'lparen'].includes(prev.kind);
      const rightOk = next && !['and', 'or', 'rparen'].includes(next.kind);
      if (!leftOk || !rightOk) {
        problems.push(problem('dangling_operator', 'error', `„${t.text}“ braucht davor und danach einen Suchbegriff.`, `"${t.text}" needs a search term before and after it.`, t));
      }
    }
    if ((t.kind === 'not' || t.kind === 'minus') && (!next || ['and', 'or', 'rparen'].includes(next.kind))) {
      problems.push(problem('dangling_operator', 'error', `Nach „${t.text}“ fehlt der Begriff, der ausgeschlossen werden soll.`, `"${t.text}" is not followed by the term to exclude.`, t));
    }
    if (t.kind === 'word' && t.text && !negated) terms.push({ text: t.text, prefix: !!t.prefix });
    if (t.kind === 'phrase' && t.text.trim() && !negated) terms.push({ text: t.text.trim(), prefix: false });
    if (t.kind === 'word') {
      const m = /^([a-zäöü]{2,12}):\S/iu.exec(input.slice(t.start, t.end));
      if (m && !/^(https?|mailto|tel|urn|doi)$/i.test(m[1])) {
        problems.push(problem('unknown_field', 'warning',
          `„${m[1]}:“ ist kein Suchfeld und wird als Text gesucht. Felder: ${SEARCH_FIELDS.join(', ')}.`,
          `"${m[1]}:" is not a search field and is searched as text. Fields: ${SEARCH_FIELDS.join(', ')}.`, t));
      }
    }
    if (t.kind !== 'field' || !t.field) return;

    const value = t.text.trim();
    if (!value) {
      problems.push(problem('empty_field', 'error', `Nach „${t.field}:“ fehlt der Wert.`, `"${t.field}:" has no value.`, t));
      return;
    }
    if (t.field === 'after' || t.field === 'before') {
      const day = parseDay(value);
      if (!day) {
        problems.push(problem('bad_date', 'error',
          `„${value}“ ist kein Datum. Erwartet wird JJJJ, JJJJ-MM oder JJJJ-MM-TT (${FIELD_NAME[t.field].de}).`,
          `"${value}" is not a date. Expected YYYY, YYYY-MM or YYYY-MM-DD (${FIELD_NAME[t.field].en}).`, t));
        return;
      }
      const ms = calendar.midnight(day.year, day.month, day.day);
      tzAt ??= ms;
      // In Klammern, neben ODER oder mehrfach verneint: der Kern wertet aus, die Stelle bleibt im Text.
      const first = tokens[i - negations] ?? t;
      const left = tokens[i - negations - 1];
      const beside = (x?: Token) => x?.kind === 'or';
      if (t.depth > 0 || negations > 1 || beside(left) || beside(next)) return;
      // „nicht ab X“ heißt „vor X“ und umgekehrt
      if ((t.field === 'after') !== negated) after = after == null ? ms : Math.max(after, ms);
      else before = before == null ? ms : Math.min(before, ms);
      let from = first.start;
      let to = t.end;
      // ein ausdrückliches UND verliert seinen Partner und geht mit
      if (left?.kind === 'and') from = left.start;
      else if (next?.kind === 'and' && (!left || left.kind === 'lparen')) to = next.end;
      remove.push([from, to]);
      return;
    }
    const values = t.field === 'source' || t.field === 'location' ? [value] : value.split(/[|,]/).map((v) => v.trim()).filter(Boolean);
    if (negated) (filters.excluded[t.field] ??= []).push(...values);
    else filters[t.field].push(...values);
  });
  if (open > 0) problems.push(problem('unbalanced_paren', 'error', 'Eine Klammer ist nicht geschlossen.', 'A parenthesis is not closed.'));
  if (after != null && before != null && after >= before) {
    problems.push(problem('empty_range', 'error', 'Der Zeitraum ist leer: „after“ liegt nicht vor „before“.', 'The time range is empty: "after" is not earlier than "before".'));
  }

  let coreText = input;
  for (const [from, to] of remove.sort((a, b) => b[0] - a[0])) coreText = `${coreText.slice(0, from)} ${coreText.slice(to)}`;
  coreText = coreText.replace(/\s+/g, ' ').trim();

  const hasContent = tokens.some((t) => (t.kind === 'word' && !!t.text) || (t.kind === 'phrase' && !!t.text.trim()) || (t.kind === 'field' && !!t.text.trim()));
  return {
    tokens, problems, ok: !problems.some((p) => p.level === 'error'), terms, filters, after, before, coreText,
    tzOffsetMin: calendar.offsetMin(tzAt ?? now), hasContent,
  };
}

/* ── Hervorhebung ─────────────────────────────────────────────────────── */
const MARK_START = '\u0001';
const MARK_END = '\u0002';

/** Zerlegt den Ausschnitt des Kerns an seinen Markierungen. Der Text bleibt Text: nie als HTML einsetzen. */
export function snippetParts(snippet: string): TextPart[] {
  const out: TextPart[] = [];
  let match = false;
  let buf = '';
  const flush = () => { if (buf) out.push({ text: buf, match }); buf = ''; };
  for (const ch of snippet) {
    if (ch === MARK_START) { flush(); match = true; }
    else if (ch === MARK_END) { flush(); match = false; }
    else buf += ch;
  }
  flush();
  return out;
}
export const plainSnippet = (snippet: string) => snippet.replaceAll(MARK_START, '').replaceAll(MARK_END, '');

/** Vergleichsform wie im Suchindex: ohne Groß-/Kleinschreibung und Akzente, ß als ss. `map[k]` ist die Stelle im Original. */
function fold(text: string): { folded: string; map: number[] } {
  let folded = '';
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const piece = text[i].normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ß', 'ss');
    for (const c of piece) { folded += c; map.push(i); }
  }
  return { folded, map };
}

/** Markiert Suchwörter im Titel: ganze Wörter, bei `wort*` den Wortanfang, Wortgruppen als Ganzes. */
export function highlight(text: string, terms: { text: string; prefix: boolean }[]): TextPart[] {
  if (!text) return [];
  const { folded, map } = fold(text);
  const marked = new Array<boolean>(text.length).fill(false);
  const isLetter = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  for (const term of terms) {
    const needle = fold(term.text).folded.trim();
    if (!needle) continue;
    for (let at = folded.indexOf(needle); at >= 0; at = folded.indexOf(needle, at + 1)) {
      const end = at + needle.length;
      if (isLetter(folded[at - 1])) continue;
      if (!term.prefix && isLetter(folded[end])) continue;
      for (let k = map[at]; k <= map[end - 1]; k++) marked[k] = true;
    }
  }
  const out: TextPart[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = out.at(-1);
    if (last && last.match === marked[i]) last.text += text[i];
    else out.push({ text: text[i], match: marked[i] });
  }
  return out;
}
