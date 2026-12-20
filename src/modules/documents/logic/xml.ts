/**
 * Kleiner XML-Leser für Office-Teile. Web Worker haben keinen DOMParser, und große Tabellenblätter
 * sollen nicht als Baum im Speicher liegen. DTDs werden abgelehnt, es gibt also keine eigenen Entitäten.
 */
export interface XmlHandler {
  open?(name: string, attrs: string): void;
  text?(text: string): void;
  close?(name: string): void;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export const decodeEntities = (s: string): string => !s.includes('&') ? s
  : s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (all, hex, dec, name) => {
    if (name) return ENTITIES[name.toLowerCase()];
    const code = parseInt(hex ?? dec, hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** Attributwert ohne Rücksicht auf das Namensraum-Präfix. */
export function attr(attrs: string, name: string): string | undefined {
  for (const m of attrs.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    if (m[1] === name || m[1].endsWith(`:${name}`)) return decodeEntities(m[2] ?? m[3]);
  }
  return undefined;
}

const until = (xml: string, mark: string, from: number) => {
  const i = xml.indexOf(mark, from);
  if (i < 0) throw new Error(`XML endet vor "${mark}"`);
  return i;
};

/** Ende des Tags; „>" innerhalb von Anführungszeichen zählt nicht. */
function tagEnd(xml: string, from: number): number {
  let quote = 0;
  for (let i = from; i < xml.length; i++) {
    const c = xml.charCodeAt(i);
    if (quote) { if (c === quote) quote = 0; } else if (c === 34 || c === 39) quote = c; else if (c === 62) return i;
  }
  throw new Error('XML endet innerhalb eines Tags');
}

export function scanXml(xml: string, h: XmlHandler): void {
  let pos = 0, depth = 0;
  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) break;
    if (lt > pos) h.text?.(decodeEntities(xml.slice(pos, lt)));
    if (xml.startsWith('<!--', lt)) { pos = until(xml, '-->', lt + 4) + 3; continue; }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = until(xml, ']]>', lt + 9);
      h.text?.(xml.slice(lt + 9, end));
      pos = end + 3; continue;
    }
    if (xml[lt + 1] === '?') { pos = until(xml, '?>', lt + 2) + 2; continue; }
    if (xml[lt + 1] === '!') throw new Error('XML mit DTD wird nicht gelesen');
    const gt = tagEnd(xml, lt + 1);
    const closing = xml[lt + 1] === '/', empty = xml[gt - 1] === '/';
    const body = xml.slice(lt + (closing ? 2 : 1), empty ? gt - 1 : gt);
    const space = body.search(/\s/);
    const full = space < 0 ? body : body.slice(0, space);
    const name = full.slice(full.indexOf(':') + 1);
    if (closing) { h.close?.(name); depth--; } else {
      h.open?.(name, space < 0 ? '' : body.slice(space));
      if (empty) h.close?.(name); else depth++;
    }
    pos = gt + 1;
  }
  if (depth !== 0) throw new Error('XML ist unvollständig');
}
