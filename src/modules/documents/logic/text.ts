import { DocumentError } from './errors';
import { MAX_PAGES, MAX_TEXT_CHARS, SECTION_CHARS } from './limits';

export interface Decoded { text: string; encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252' }

const decode = (bytes: Uint8Array, encoding: Decoded['encoding'], fatal = false): Decoded =>
  ({ text: new TextDecoder(encoding, { fatal }).decode(bytes), encoding });

/** UTF-16 ohne BOM: bei westlichem Text ist jedes zweite Byte 0 */
function guessUtf16(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const n = Math.min(bytes.length, 4096) & ~1;
  if (n < 4) return null;
  let even = 0, odd = 0;
  for (let i = 0; i < n; i += 2) { if (!bytes[i]) even++; if (!bytes[i + 1]) odd++; }
  const half = n / 2;
  if (odd > half * 0.6 && even < half * 0.05) return 'utf-16le';
  if (even > half * 0.6 && odd < half * 0.05) return 'utf-16be';
  return null;
}

/** Erkennt die Kodierung. null = keine Textdatei. */
export function decodeText(bytes: Uint8Array): Decoded | null {
  const [a, b, c] = bytes;
  let result: Decoded;
  const utf16 = a === 0xff && b === 0xfe ? 'utf-16le' : a === 0xfe && b === 0xff ? 'utf-16be' : guessUtf16(bytes);
  if (utf16) result = decode(bytes, utf16);
  else if (a === 0xef && b === 0xbb && c === 0xbf) result = decode(bytes, 'utf-8');
  else {
    try { result = decode(bytes, 'utf-8', true); } catch { result = decode(bytes, 'windows-1252'); }
  }
  return looksBinary(result.text) ? null : result;
}

function looksBinary(text: string): boolean {
  const n = Math.min(text.length, 65_536);
  let bad = 0;
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    if (c === 0) return true;
    if ((c < 32 && c !== 9 && c !== 10 && c !== 12 && c !== 13 && c !== 27) || (c >= 0x7f && c <= 0x9f && c !== 0x85) || c === 0xfffd) bad++;
  }
  return bad > n * 0.02;
}

// Steuerzeichen (auch die Treffermarken \u0001/\u0002 der Suche), unsichtbare Trennzeichen und Unicode-Tags, mit denen sich Text verstecken lässt
const INVISIBLE = /[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u0084\u0086-\u009f\u00ad\u200b\u2060\ufeff\u{e0000}-\u{e007f}]/gu;

/**
 * Bringt Text in die Form, in der er gespeichert wird: NFC, nur \n als Zeilenende, keine unsichtbaren Zeichen,
 * keine einzelnen Surrogate (der Rust-Kern lehnt sie ab). Danach wird er nicht mehr verändert, denn Fundstellen zeigen hinein.
 */
export const cleanText = (s: string): string => s
  .replace(/\r\n?|[\f\u0085\u2028\u2029]/g, '\n')
  .replace(INVISIBLE, '')
  .replace(/\p{Surrogate}/gu, '\ufffd')
  .replace(/[\u00a0\u202f]/g, ' ')
  .normalize('NFC');

export const countLetters = (s: string): number => {
  let n = 0;
  for (const _ of s.matchAll(/[\p{L}\p{N}]/gu)) n++;
  return n;
};

/** Wirft, sobald ein Dokument insgesamt zu viel Text liefert. */
export class TextBudget {
  private used = 0;
  add(chars: number) {
    this.used += chars;
    if (this.used > MAX_TEXT_CHARS) {
      throw new DocumentError('too_large', `Das Dokument enthält mehr als ${MAX_TEXT_CHARS / 1e6} Mio. Zeichen Text.`,
        `The document contains more than ${MAX_TEXT_CHARS / 1e6} million characters of text.`);
    }
  }
}

export const tooManyPages = (n: number) => new DocumentError('too_large',
  `Das Dokument hat ${n} Seiten, erlaubt sind ${MAX_PAGES}.`, `The document has ${n} pages; the limit is ${MAX_PAGES}.`);

export interface Sections { pages: string[]; labels: string[] }

/**
 * Teilt langen Text verlustfrei in Abschnitte (aneinandergehängt ergeben sie wieder den Text).
 * `breaks` nennt erlaubte Trennstellen, Standard: nach jedem Zeilenende. Beschriftet wird mit Zeilennummern.
 */
export function splitSections(text: string, breaks?: number[]): Sections {
  const pages: string[] = [], labels: string[] = [];
  let start = 0, line = 1, next = 0;
  while (start < text.length || !pages.length) {
    const limit = start + SECTION_CHARS;
    let end = text.length;
    if (text.length - start > SECTION_CHARS * 1.5) {
      if (breaks) {
        while (next < breaks.length && breaks[next] <= limit) next++;
        const last = next > 0 ? breaks[next - 1] : 0;
        end = last > start ? last : breaks[next] ?? text.length;
      } else {
        const nl = text.lastIndexOf('\n', limit - 1) + 1;
        end = nl > start ? nl : limit;
        if (nl <= start && /[\ud800-\udbff]/.test(text[end - 1])) end--; // Zeichenpaar nicht zerschneiden
      }
    }
    const page = text.slice(start, end);
    let newlines = 0;
    for (let i = page.indexOf('\n'); i >= 0; i = page.indexOf('\n', i + 1)) newlines++;
    const lastLine = line + newlines - (page.endsWith('\n') ? 1 : 0);
    pages.push(page);
    labels.push(`${line}–${lastLine}`);
    line += newlines;
    start = end;
  }
  if (pages.length > MAX_PAGES) throw tooManyPages(pages.length);
  return { pages, labels };
}

const WORDS = {
  de: new Set('der die das und ist nicht mit von dem den ein eine auf für wird wurde im zu sich des auch als bei nach oder werden sind'.split(' ')),
  en: new Set('the and of to is in that for with was on are as by this be from at which not have or an were has it'.split(' ')),
};

/** Grobe Sprachangabe anhand häufiger Wörter; undefined, wenn nicht eindeutig. */
export function detectLanguage(pages: string[]): 'de' | 'en' | undefined {
  let sample = '';
  for (const p of pages) { sample += p.slice(0, 20_000 - sample.length) + ' '; if (sample.length >= 20_000) break; }
  let de = 0, en = 0, total = 0;
  for (const [w] of sample.toLowerCase().matchAll(/\p{L}+/gu)) { total++; if (WORDS.de.has(w)) de++; if (WORDS.en.has(w)) en++; }
  if (Math.max(de, en) < 3 || Math.max(de, en) < total * 0.05) return undefined;
  return de > en * 1.5 ? 'de' : en > de * 1.5 ? 'en' : undefined;
}
