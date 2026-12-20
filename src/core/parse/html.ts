import { decodeEntities } from './entities';

const BLOCK = new Set(
  ('address article aside blockquote br caption dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p ' +
    'pre section table tr ul').split(' '),
);
/** Inhalt dieser Elemente ist kein lesbarer Text. */
const HIDDEN = new Set(['script', 'style', 'noscript', 'template', 'head', 'iframe', 'object', 'svg']);

/** Ende des Tags ab `<`; Anführungszeichen zählen nur nach `=`. Liefert -1, wenn das Tag abgeschnitten ist. */
export const tagEnd = (s: string, start: number): number => {
  let quote = '';
  let prev = '';
  for (let i = start + 1; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '>') return i;
    else if ((c === '"' || c === "'") && prev === '=') quote = c;
    if (c > ' ') prev = c;
  }
  return -1;
};

/** Liest HTML als reinen Text. Es entsteht kein DOM, also wird nichts ausgeführt oder nachgeladen. */
export const htmlToText = (html: string): string => {
  let out = '';
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf('<', pos);
    if (lt < 0) {
      out += html.slice(pos);
      break;
    }
    out += html.slice(pos, lt);
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end < 0) break;
      pos = end + 3;
      continue;
    }
    if (!/[A-Za-z/!?]/.test(html[lt + 1] ?? '')) {
      out += '<'; // „a < b“ ist kein Tag
      pos = lt + 1;
      continue;
    }
    const end = tagEnd(html, lt);
    if (end < 0) break;
    const m = /^<(\/?)([A-Za-z][A-Za-z0-9]*)/.exec(html.slice(lt, lt + 40));
    pos = end + 1;
    if (!m) continue;
    const tag = m[2].toLowerCase();
    if (BLOCK.has(tag)) out += '\n';
    else if (tag === 'td' || tag === 'th') out += ' ';
    if (!m[1] && HIDDEN.has(tag) && html[end - 1] !== '/') {
      const close = new RegExp(`</${tag}\\s*>`, 'gi');
      close.lastIndex = pos;
      if (!close.exec(html)) break;
      pos = close.lastIndex;
    }
  }
  return decodeEntities(out)
    .replace(/[­​﻿]/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[ \n]*/g, '\n')
    .trim();
};
