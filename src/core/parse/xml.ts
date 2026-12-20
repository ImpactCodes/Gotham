import { decodeEntities } from './entities';
import { ParseError } from './errors';

export interface XmlNode {
  /** Name ohne Präfix */
  local: string;
  prefix: string;
  /** aufgelöster Namensraum, '' wenn keiner erklärt ist */
  ns: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** eigener Text ohne den der Kindelemente */
  text: string;
  /** false, wenn das schließende Tag fehlt (abgeschnittene Antwort) */
  closed: boolean;
}

const ATTR = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const MAX_DEPTH = 500;

/**
 * Ende des Tags ab `<`; Anführungszeichen zählen nur nach `=`. In XML steht `<` weder in einem Tag noch in einem Attributwert.
 * Kommt es trotzdem, brach das Tag ab (gekürzte Antwort, z. B. `<media:content url="https://i.gu` direkt vor dem nächsten
 * `<item>`), und dort beginnt das nächste: `broken`. null, wenn der Text vor dem Ende des Tags aufhört.
 */
const tagEnd = (s: string, start: number): { at: number; broken: boolean } | null => {
  let quote = '';
  let prev = '';
  for (let i = start + 1; i < s.length; i++) {
    const c = s[i];
    if (c === '<') return { at: i, broken: true };
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '>') return { at: i, broken: false };
    else if ((c === '"' || c === "'") && prev === '=') quote = c;
    if (c > ' ') prev = c;
  }
  return null;
};

/**
 * Kleiner, nachsichtiger XML-Leser ohne DOM, damit er auch im Worker läuft. Abgeschnittene Dokumente liefern, was bis dahin
 * vollständig war (`closed`); mitten im Tag abgebrochene Tags werden verworfen. DOCTYPE wird übersprungen; eigene oder externe
 * Entities werden nie aufgelöst.
 */
export const parseXml = (source: string): XmlNode => {
  const s = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const doc: XmlNode = { local: '', prefix: '', ns: '', attrs: {}, children: [], text: '', closed: true };
  const stack: { node: XmlNode; scope: Record<string, string> }[] = [{ node: doc, scope: { xml: 'http://www.w3.org/XML/1998/namespace' } }];
  let pos = 0;

  while (pos < s.length) {
    const top = stack[stack.length - 1];
    const lt = s.indexOf('<', pos);
    const text = s.slice(pos, lt < 0 ? s.length : lt);
    if (text) top.node.text += decodeEntities(text);
    if (lt < 0) break;

    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      if (end < 0) break;
      pos = end + 3;
    } else if (s.startsWith('<![CDATA[', lt)) {
      const start = lt + 9;
      const end = s.indexOf(']]>', start);
      const next = s.indexOf('<![CDATA[', start);
      if (end >= 0 && (next < 0 || end < next)) {
        top.node.text += s.slice(start, end);
        pos = end + 3;
      } else {
        // Ende fehlt: beim nächsten Tag der Feed-Ebene weiterlesen statt den ganzen Rest zu verschlucken
        const resume = /<\/?[A-Za-z]+:[A-Za-z]|<\/(?:item|entry)>|<(?:guid|pubDate|published|updated)\b/g;
        resume.lastIndex = start;
        const at = resume.exec(s)?.index ?? s.length;
        top.node.text += s.slice(start, at);
        pos = at;
      }
    } else if (s.startsWith('<!', lt)) {
      const bracket = s.indexOf('[', lt);
      const gt = s.indexOf('>', lt);
      const end = bracket >= 0 && bracket < gt ? s.indexOf(']', bracket) : lt;
      const close = end < 0 ? -1 : s.indexOf('>', end);
      if (close < 0) break;
      pos = close + 1;
    } else if (s.startsWith('<?', lt)) {
      const end = s.indexOf('?>', lt);
      if (end < 0) break;
      pos = end + 2;
    } else if (s[lt + 1] === '/') {
      const tag = tagEnd(s, lt);
      if (!tag) break;
      // Abgebrochenes End-Tag („</gdacs:alertscor“ vor dem nächsten „<item>“): überspringen, nichts schließen
      if (tag.broken) {
        pos = tag.at;
        continue;
      }
      const end = tag.at;
      const name = s.slice(lt + 2, end).trim();
      for (let i = stack.length - 1; i > 0; i--) {
        const n = stack[i].node;
        if ((n.prefix ? `${n.prefix}:${n.local}` : n.local) !== name) continue;
        n.closed = true;
        // Kinder nicht geschlossener Elemente gehören wieder zur Ebene darüber
        for (let k = stack.length - 1; k > i; k--) stack[k - 1].node.children.push(...stack[k].node.children.splice(0));
        stack.length = i;
        break;
      }
      pos = end + 1;
    } else if (/[A-Za-z_]/.test(s[lt + 1] ?? '')) {
      const tag = tagEnd(s, lt);
      if (!tag) break;
      // Abgebrochenes Tag: verwerfen, damit es den Anfang des nächsten Eintrags nicht als Attributwert verschluckt
      if (tag.broken) {
        pos = tag.at;
        continue;
      }
      const end = tag.at;
      const selfClosing = s[end - 1] === '/';
      const body = s.slice(lt + 1, selfClosing ? end - 1 : end);
      const name = /^[^\s/]+/.exec(body)![0];
      const colon = name.indexOf(':');
      const prefix = colon < 0 ? '' : name.slice(0, colon);
      const attrs: Record<string, string> = {};
      let scope = top.scope;
      for (const [, key, dq, sq] of body.slice(name.length).matchAll(ATTR)) {
        const value = decodeEntities(dq ?? sq ?? '');
        attrs[key] = value;
        if (key === 'xmlns' || key.startsWith('xmlns:')) scope = { ...scope, [key.slice(6)]: value };
      }
      const node: XmlNode = { local: name.slice(colon + 1), prefix, ns: scope[prefix] ?? '', attrs, children: [], text: '', closed: selfClosing };
      top.node.children.push(node);
      if (!selfClosing) {
        if (stack.length > MAX_DEPTH) throw new ParseError('XML ist zu tief verschachtelt');
        stack.push({ node, scope });
      }
      pos = end + 1;
    } else {
      top.node.text += '<';
      pos = lt + 1;
    }
  }
  const root = doc.children[0];
  if (!root) throw new ParseError(s.trim() ? 'Antwort ist kein XML' : 'Leere Antwort');
  return root;
};

/** Text eines Elements und seiner Kindelemente. Bei gemischtem Inhalt steht der eigene Text zuerst. */
export const textOf = (node: XmlNode): string => [node.text, ...node.children.map(textOf)].join(' ').replace(/\s+/g, ' ').trim();
