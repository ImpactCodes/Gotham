/** Textstelle: Seite (1-basiert) und Zeichenbereich [start, end) in UTF-16-Einheiten des Seitentexts */
export interface DiffSpan { page: number; start: number; end: number; text: string }

/** Wortfolge innerhalb eines geänderten Absatzes. `before`/`after` sind Bereiche auf der jeweiligen Seite. */
export interface WordChange {
  type: 'equal' | 'insert' | 'delete';
  text: string;
  before?: [start: number, end: number];
  after?: [start: number, end: number];
}

export type DiffBlock =
  | { type: 'equal'; before: DiffSpan; after: DiffSpan }
  | { type: 'delete'; before: DiffSpan }
  | { type: 'insert'; after: DiffSpan }
  | { type: 'change'; before: DiffSpan; after: DiffSpan; words: WordChange[] };

export interface DiffStats {
  /** Absätze je Art */
  equal: number; changed: number; inserted: number; deleted: number;
  wordsInserted: number; wordsDeleted: number;
  /** 0 bis 1: Anteil des unveränderten Texts */
  similarity: number;
}
export interface TextDiff { blocks: DiffBlock[]; stats: DiffStats }
/** paragraph: Fließtext · line: Tabellen, CSV, JSON */
export type DiffUnit = 'paragraph' | 'line';

// ── Folgenvergleich ────────────────────────────────────────────────────────

/** Obergrenze der Änderungen je Abschnitt; darüber gilt der Abschnitt als ersetzt. Begrenzt Laufzeit und Speicher. */
const MAX_EDITS = 1200;
const MYERS_RANGE = 4000;

/** Kürzestes Änderungsskript nach Myers; füllt `match` und gibt false zurück, wenn MAX_EDITS nicht reicht. */
function myers(a: Int32Array, b: Int32Array, a0: number, a1: number, b0: number, b1: number, match: Int32Array): boolean {
  const n = a1 - a0, m = b1 - b0;
  const max = Math.min(n + m, MAX_EDITS);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) { x++; y++; }
      v[offset + k] = x;
      if (x < n || y < m) continue;
      // Rückweg
      for (let e = d, px = n, py = m; e >= 0; e--) {
        const row = trace[e], at = (key: number) => row[key + e + 1];
        const diagonal = px - py;
        const from = diagonal === -e || (diagonal !== e && at(diagonal - 1) < at(diagonal + 1)) ? diagonal + 1 : diagonal - 1;
        const sx = e ? at(from) : 0, sy = e ? sx - from : 0;
        while (px > sx && py > sy && a[a0 + px - 1] === b[b0 + py - 1]) match[a0 + --px] = b0 + --py;
        px = sx; py = sy;
      }
      return true;
    }
  }
  return false;
}

/** Elemente, die in beiden Bereichen genau einmal vorkommen, in gemeinsamer Reihenfolge (Patience-Verfahren) */
function anchors(a: Int32Array, b: Int32Array, a0: number, a1: number, b0: number, b1: number): [number, number][] {
  const seen = new Map<number, { count: number; at: number }>();
  for (let j = b0; j < b1; j++) { const s = seen.get(b[j]); if (s) s.count++; else seen.set(b[j], { count: 1, at: j }); }
  const inA = new Map<number, number>();
  for (let i = a0; i < a1; i++) inA.set(a[i], (inA.get(a[i]) ?? 0) + 1);
  const pairs: [number, number][] = [];
  for (let i = a0; i < a1; i++) { const s = seen.get(a[i]); if (s?.count === 1 && inA.get(a[i]) === 1) pairs.push([i, s.at]); }
  // längste aufsteigende Teilfolge nach Position in b
  const tails: number[] = [], previous = new Int32Array(pairs.length).fill(-1);
  pairs.forEach(([, j], p) => {
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pairs[tails[mid]][1] < j) lo = mid + 1; else hi = mid; }
    if (lo) previous[p] = tails[lo - 1];
    tails[lo] = p;
  });
  const out: [number, number][] = [];
  for (let p = tails.at(-1) ?? -1; p >= 0; p = previous[p]) out.push(pairs[p]);
  return out.reverse();
}

/** Ordnet jedem Element von `a` seinen Partner in `b` zu, −1 = keiner. Zuordnungen kreuzen sich nie. */
export function matchSequences(a: Int32Array, b: Int32Array): Int32Array {
  const match = new Int32Array(a.length).fill(-1);
  const stack: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (stack.length) {
    let [a0, a1, b0, b1] = stack.pop()!;
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) match[a0++] = b0++;
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) match[--a1] = --b1;
    if (a0 === a1 || b0 === b1) continue;
    if (a1 - a0 + b1 - b0 <= MYERS_RANGE && myers(a, b, a0, a1, b0, b1, match)) continue;
    const fixed = anchors(a, b, a0, a1, b0, b1);
    if (!fixed.length) { if (a1 - a0 + b1 - b0 > MYERS_RANGE) myers(a, b, a0, a1, b0, b1, match); continue; }
    let i = a0, j = b0;
    for (const [x, y] of fixed) { stack.push([i, x, j, y]); match[x] = y; i = x + 1; j = y + 1; }
    stack.push([i, a1, j, b1]);
  }
  return match;
}

// ── Absätze und Wörter ─────────────────────────────────────────────────────

/** Zerlegt Seiten in Absätze bzw. Zeilen mit stabilen Positionen. */
export function splitBlocks(pages: string[], unit: DiffUnit): DiffSpan[] {
  const separator = unit === 'line' ? /\n+/g : /\n[^\S\n]*\n\s*/g;
  const out: DiffSpan[] = [];
  pages.forEach((page, p) => {
    const add = (from: number, to: number) => {
      const raw = page.slice(from, to), text = raw.trim();
      if (!text) return;
      const start = from + raw.indexOf(text);
      out.push({ page: p + 1, start, end: start + text.length, text });
    };
    let start = 0;
    for (const m of page.matchAll(separator)) { add(start, m.index); start = m.index + m[0].length; }
    add(start, page.length);
  });
  return out;
}

const TOKEN = /\s+|[\p{L}\p{N}\p{M}_]+(?:[.,:'’/-][\p{L}\p{N}\p{M}_]+)*|[^\s\p{L}\p{N}\p{M}_]/gu;
const isWord = (t: string) => /[\p{L}\p{N}]/u.test(t);

/** Nummeriert gleiche Elemente gleich. Zeilenumbruch und Leerzeichen gelten als gleich, weil sich Umbrüche mit dem Layout ändern. */
class Ids {
  private readonly map = new Map<string, number>();
  of(items: string[]): Int32Array {
    return Int32Array.from(items, (raw) => {
      const key = raw.replace(/\s+/g, ' ');
      let id = this.map.get(key);
      if (id === undefined) this.map.set(key, id = this.map.size);
      return id;
    });
  }
}

function diffWords(before: DiffSpan, after: DiffSpan): WordChange[] {
  const a = before.text.match(TOKEN) ?? [], b = after.text.match(TOKEN) ?? [];
  const ids = new Ids();
  const match = matchSequences(ids.of(a), ids.of(b));
  // Einzelne gleiche Leer- und Satzzeichen zwischen zwei Änderungen zerhacken die Anzeige
  for (let i = 0; i < a.length;) {
    if (match[i] < 0) { i++; continue; }
    let end = i + 1;
    while (end < a.length && match[end] === match[end - 1] + 1) end++;
    const inner = i > 0 && end < a.length && match[i] > 0 && match[end - 1] < b.length - 1;
    if (inner && !a.slice(i, end).some(isWord)) match.fill(-1, i, end);
    i = end;
  }
  const out: WordChange[] = [];
  let posA = before.start, posB = after.start;
  const push = (type: WordChange['type'], text: string) => {
    if (!text) return;
    const last = out.at(-1);
    const change: WordChange = last?.type === type ? last : { type, text: '' };
    if (change !== last) out.push(change);
    change.text += text;
    if (type !== 'insert') { change.before = [change.before?.[0] ?? posA, posA + text.length]; posA += text.length; }
    if (type !== 'delete') { change.after = [change.after?.[0] ?? posB, posB + text.length]; posB += text.length; }
  };
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    const i0 = i, j0 = j;
    while (i < a.length && match[i] < 0) i++;
    const target = i < a.length ? match[i] : b.length;
    j = target;
    push('delete', a.slice(i0, i).join(''));
    push('insert', b.slice(j0, target).join(''));
    if (i < a.length) {
      // gleiche Wörter können verschieden lange Leerräume enthalten: beide Positionen getrennt fortschreiben
      const same = a[i], other = b[j];
      const last = out.at(-1);
      const change: WordChange = last?.type === 'equal' ? last : { type: 'equal', text: '', before: [posA, posA], after: [posB, posB] };
      if (change !== last) out.push(change);
      change.text += other;
      posA += same.length; posB += other.length;
      change.before![1] = posA; change.after![1] = posB;
      i++; j++;
    }
  }
  return out;
}

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Anteil gemeinsamer Wörter (Dice), ohne Rücksicht auf die Reihenfolge */
function similarity(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const counts = new Map<string, number>();
  for (const w of a) counts.set(w, (counts.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of b) { const n = counts.get(w); if (n) { shared++; counts.set(w, n - 1); } }
  return (2 * shared) / (a.length + b.length);
}

const SIMILAR = 0.4;
const MAX_PAIRING = 4_000;

/** Findet unter gelöschten und eingefügten Absätzen die geänderten Paare, ohne die Reihenfolge zu verletzen. */
function pairBlocks(deleted: DiffSpan[], inserted: DiffSpan[]): [number, number][] {
  const n = deleted.length, m = inserted.length;
  const wa = deleted.map((d) => words(d.text)), wb = inserted.map((d) => words(d.text));
  const pairs: [number, number][] = [];
  if (n * m > MAX_PAIRING) { // großer Umbau: nur gegenüberliegende Absätze vergleichen
    for (let i = 0; i < Math.min(n, m); i++) if (similarity(wa[i], wb[i]) >= SIMILAR) pairs.push([i, i]);
    return pairs;
  }
  const scores = wa.map((a) => wb.map((b) => { const s = similarity(a, b); return s >= SIMILAR ? s : 0; }));
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], scores[i][j] ? scores[i][j] + best[i + 1][j + 1] : 0);
  }
  for (let i = 0, j = 0; i < n && j < m;) {
    if (scores[i][j] && best[i][j] === scores[i][j] + best[i + 1][j + 1]) pairs.push([i++, j++]);
    else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  return pairs;
}

/** Vergleicht zwei Dokumente absatz- und wortweise. Reine Umbruch- und Seitenwechsel zählen nicht als Änderung. */
export function diffPages(before: string[], after: string[], unit: DiffUnit = 'paragraph'): TextDiff {
  const a = splitBlocks(before, unit), b = splitBlocks(after, unit);
  const ids = new Ids();
  const match = matchSequences(ids.of(a.map((s) => s.text)), ids.of(b.map((s) => s.text)));

  const blocks: DiffBlock[] = [];
  const stats: DiffStats = { equal: 0, changed: 0, inserted: 0, deleted: 0, wordsInserted: 0, wordsDeleted: 0, similarity: 1 };
  let same = 0;
  const gap = (deleted: DiffSpan[], inserted: DiffSpan[]) => {
    let i = 0, j = 0;
    const rest = (toI: number, toJ: number) => {
      for (; i < toI; i++) { blocks.push({ type: 'delete', before: deleted[i] }); stats.deleted++; stats.wordsDeleted += words(deleted[i].text).length; }
      for (; j < toJ; j++) { blocks.push({ type: 'insert', after: inserted[j] }); stats.inserted++; stats.wordsInserted += words(inserted[j].text).length; }
    };
    for (const [x, y] of pairBlocks(deleted, inserted)) {
      rest(x, y);
      const changes = diffWords(deleted[x], inserted[y]);
      for (const c of changes) {
        if (c.type === 'equal') same += c.text.length;
        else if (c.type === 'insert') stats.wordsInserted += words(c.text).length;
        else stats.wordsDeleted += words(c.text).length;
      }
      blocks.push({ type: 'change', before: deleted[x], after: inserted[y], words: changes });
      stats.changed++;
      i = x + 1; j = y + 1;
    }
    rest(deleted.length, inserted.length);
  };

  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    const i0 = i, j0 = j;
    while (i < a.length && match[i] < 0) i++;
    j = i < a.length ? match[i] : b.length;
    if (i > i0 || j > j0) gap(a.slice(i0, i), b.slice(j0, j));
    if (i < a.length) {
      blocks.push({ type: 'equal', before: a[i], after: b[j] });
      stats.equal++;
      same += b[j].text.length;
      i++; j++;
    }
  }
  const total = a.reduce((n, s) => n + s.text.length, 0) + b.reduce((n, s) => n + s.text.length, 0);
  stats.similarity = total ? Math.min(1, (2 * same) / total) : 1;
  return { blocks, stats };
}
