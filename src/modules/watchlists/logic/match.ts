/**
 * Stichwörter und Ausschlussbegriffe. Verglichen wird wortweise in der Vergleichsform der Nachrichtenlogik (`foldText`):
 * Groß-/Kleinschreibung, Umlaute, ß und Akzente spielen keine Rolle. Jeder Treffer liefert die getroffenen Wörter im Original
 * und einen Ausschnitt, damit die Erklärung eines Alarms zeigen kann, was wo stand.
 */
import { cleanText, foldText } from '@/modules/news/logic/normalize';
import type { KeywordHit } from './types';

interface Part {
  raw: string;
  tokens: string[];
  /** letztes Wort nur als Wortanfang („Strom*“) */
  prefix: boolean;
  /** erstes Wort nur als Wortende („*energie“) */
  suffix: boolean;
}
export interface Term { raw: string; parts: Part[] }

/** `A + B` → beide Teile müssen vorkommen; `"x y"` → Wortfolge; `*` am Anfang oder Ende eines Teils. Leere Begriffe → null. */
export function parseTerm(raw: string): Term | null {
  const parts = raw.split(/\s\+\s|^\+|\+$/).map((p) => p.trim()).filter(Boolean).flatMap((p): Part[] => {
    const text = p.replace(/^["„“”']+|["„“”']+$/g, '').trim();
    const suffix = text.startsWith('*'), prefix = text.endsWith('*');
    const tokens = foldText(text.replace(/\*/g, ' ')).split(' ').filter(Boolean);
    return tokens.length ? [{ raw: p, tokens, prefix, suffix }] : [];
  });
  return parts.length ? { raw: raw.trim(), parts } : null;
}
export const parseTerms = (list: readonly string[]) => list.map(parseTerm).filter((t): t is Term => !!t);

/** Ein Text in Vergleichsform mit Zuordnung zu den Wörtern des Originals */
export interface Prepared { original: string; tokens: string[]; spans: [number, number][] | null }

export function prepare(text: string | null | undefined): Prepared {
  const original = cleanText(text);
  const tokens = foldText(original).split(' ').filter(Boolean);
  // Wörter des Originals in derselben Zerlegung wie foldText (Buchstaben, Ziffern, Zeichen mit Akzent)
  const base = original.normalize('NFKC');
  const spans = [...base.matchAll(/[\p{L}\p{N}\p{M}]+/gu)].map((m): [number, number] => [m.index, m.index + m[0].length]);
  return { original: base, tokens, spans: spans.length === tokens.length ? spans : null };
}

const tokenHit = (t: string, want: string, first: boolean, last: boolean, part: Part) =>
  t === want || (last && part.prefix && t.startsWith(want)) || (first && part.suffix && t.endsWith(want)) || (first && last && part.prefix && part.suffix && t.includes(want));

/** Index des ersten Worts, an dem der Teil trifft, sonst -1 */
function find(p: Prepared, part: Part): number {
  const n = part.tokens.length;
  outer: for (let i = 0; i + n <= p.tokens.length; i++) {
    for (let k = 0; k < n; k++) if (!tokenHit(p.tokens[i + k], part.tokens[k], k === 0, k === n - 1, part)) continue outer;
    return i;
  }
  return -1;
}

const EXCERPT = 60;
function excerpt(p: Prepared, at: number, n: number): { matched: string; excerpt: string } {
  if (!p.spans) {
    const words = p.tokens.slice(at, at + n).join(' ');
    return { matched: words, excerpt: words };
  }
  const start = p.spans[at][0], end = p.spans[at + n - 1][1];
  const from = Math.max(0, start - EXCERPT), to = Math.min(p.original.length, end + EXCERPT);
  return {
    matched: p.original.slice(start, end),
    excerpt: `${from > 0 ? '…' : ''}${p.original.slice(from, to).trim()}${to < p.original.length ? '…' : ''}`,
  };
}

export type Fields = { field: KeywordHit['field']; text: Prepared }[];

/** Treffer eines Begriffs in den Feldern (alle Teile müssen vorkommen), sonst null */
export function matchTerm(term: Term, fields: Fields): KeywordHit | null {
  const found: { field: KeywordHit['field']; matched: string; excerpt: string }[] = [];
  for (const part of term.parts) {
    let hit: (typeof found)[number] | null = null;
    for (const f of fields) {
      const at = find(f.text, part);
      if (at >= 0) { hit = { field: f.field, ...excerpt(f.text, at, part.tokens.length) }; break; }
    }
    if (!hit) return null;
    found.push(hit);
  }
  return { term: term.raw, field: found[0].field, matched: found.map((f) => f.matched).join(' + '), excerpt: [...new Set(found.map((f) => f.excerpt))].join(' · ') };
}

/** Alle treffenden Begriffe (für die Erklärung), höchstens `max` */
export function matchAll(terms: Term[], fields: Fields, max = 6): KeywordHit[] {
  const out: KeywordHit[] = [];
  for (const t of terms) {
    const hit = matchTerm(t, fields);
    if (hit) out.push(hit);
    if (out.length >= max) break;
  }
  return out;
}

/** Prüft eine Liste auf Schreibfehler, bevor sie gespeichert wird. Leere Liste = in Ordnung. */
export function termProblems(list: readonly string[]): string[] {
  return list.flatMap((raw) => {
    if (!raw.trim()) return [];
    if (!parseTerm(raw)) return [`„${raw}“ enthält kein Wort`];
    if (/(^|\s)\*(\s|$)/.test(raw)) return [`„${raw}“: einzelnes * trifft alles`];
    return [];
  });
}
