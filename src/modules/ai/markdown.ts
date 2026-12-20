/**
 * Antworten der KI als Markdown, aber sicher (Anforderung 23.3, Sicherheitsregeln aus 34):
 *  - `marked` in einer eigenen Instanz: rohes HTML im Text wird als Text ausgegeben, Bilder werden nie geladen (nur ihr
 *    Alternativtext erscheint), Links bekommen keine Ziel-URL im `href`, sondern `data-href`; geöffnet wird nur per Klick
 *    über `openExternal` (http, https, mailto).
 *  - Danach DOMPurify (eigene Instanz) mit einer kurzen Liste erlaubter Elemente und Attribute: keine Skripte, keine Stile,
 *    keine Ereignisattribute, keine Formulare.
 *  - Zitatmarken entstehen erst nach der Bereinigung aus Platzhaltern, die nur Ziffern tragen; der Text der KI kann sie
 *    nicht nachbilden, weil die Platzhalterzeichen vorher aus ihm entfernt werden.
 */
import createDOMPurify from 'dompurify';
import { Marked } from 'marked';

const OPEN = '\uE000';
const CLOSE = '\uE001';
/** Webzitate: eigene Platzhalter, damit Dokument- und Webmarken nie verwechselt werden */
const WOPEN = '\uE002';
const WCLOSE = '\uE003';
const MARKER = /\uE000(\d+(?:,\d+)*)\uE001|\uE002(\d+(?:,\d+)*)\uE003/g;
const PRIVATE = /[\uE000-\uE003]/g;
const HAS_PRIVATE = /[\uE000-\uE003]/;

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Nur diese Ziele öffnen sich per Klick (über `openExternal`). */
export const safeLink = (href: string | null | undefined): string | null => {
  if (!href) return null;
  try {
    const u = new URL(href);
    return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
};

const md = new Marked({ gfm: true, breaks: true, async: false });
md.use({
  renderer: {
    // Rohes HTML aus dem Modelltext erscheint als sichtbarer Text, nie als Markup
    html({ text }) { return escape(text); },
    image({ text, href }) {
      const target = safeLink(href);
      return `<span class="ai-md-img" title="${escape(target ?? '')}">[${escape(text || 'Bild')}]</span>`;
    },
    link({ href, title, tokens }) {
      const label = this.parser.parseInline(tokens);
      const target = safeLink(href);
      if (!target) return `<span class="ai-md-badlink">${label}</span>`;
      return `<a data-href="${escape(target)}" title="${escape(title ? `${title} · ${target}` : target)}" tabindex="0" role="link">${label}</a>`;
    },
  },
});

let purifier: ReturnType<typeof createDOMPurify> | null = null;
function purify(html: string): string {
  if (!purifier) {
    purifier = createDOMPurify(window);
    purifier.addHook('afterSanitizeAttributes', (node) => {
      // Nur geprüfte Ziele behalten; ein `href` gibt es nie, damit kein Klick die Anwendung verlässt
      if (node.hasAttribute('data-href') && !safeLink(node.getAttribute('data-href'))) node.removeAttribute('data-href');
      node.removeAttribute('href');
      // Platzhalter der Zitatmarken gehören nur in Text, nie in Attribute
      for (const a of [...node.attributes]) if (HAS_PRIVATE.test(a.value)) node.setAttribute(a.name, a.value.replace(PRIVATE, ''));
    });
  }
  return purifier.sanitize(html, {
    ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'span', 'input'],
    ALLOWED_ATTR: ['data-href', 'title', 'class', 'align', 'start', 'type', 'checked', 'disabled', 'tabindex', 'role'],
    ALLOW_DATA_ATTR: false,
    ADD_ATTR: ['data-href'],
    FORBID_TAGS: ['style', 'script', 'iframe', 'object', 'embed', 'form', 'img', 'svg', 'math'],
    RETURN_TRUSTED_TYPE: false,
  }) as string;
}

export interface CiteInfo {
  verified: boolean;
  /** Kurztext für den Tooltip */
  title: string;
}

/** Globus aus Linien (wie lucide „globe“), per DOM gebaut: kein fremdes Markup, keine Bildquelle */
const SVG = 'http://www.w3.org/2000/svg';
function globeIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  for (const [k, v] of [['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2.4'], ['stroke-linecap', 'round'], ['aria-hidden', 'true'], ['class', 'ai-cite-globe']]) svg.setAttribute(k, v);
  const c = document.createElementNS(SVG, 'circle');
  c.setAttribute('cx', '12'); c.setAttribute('cy', '12'); c.setAttribute('r', '10');
  const p1 = document.createElementNS(SVG, 'path');
  p1.setAttribute('d', 'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20');
  const p2 = document.createElementNS(SVG, 'path');
  p2.setAttribute('d', 'M2 12h20');
  svg.append(c, p1, p2);
  return svg;
}

/**
 * Antwort in Stücken (`segments` der Logik) zu sicherem HTML. Hinter jedem Stück mit Quellen steht eine Zitatmarke.
 * `cite(n)` liefert, ob Verweis `n` belegt ist; unbelegte Marken sehen anders aus. Webzitate (`webRefs`, eigene Zählung)
 * erscheinen als „W1“ mit Globus und sind nie „belegt“ oder „unbelegt“: `webCite(n)` liefert nur den Tooltip.
 */
export function answerHtml(
  segments: { text: string; refs: number[]; webRefs?: number[] }[],
  cite: (n: number) => CiteInfo | null,
  webCite: (n: number) => string | null = () => null,
): string {
  const source = segments.map((s) => s.text.replace(PRIVATE, '')
    + (s.refs.length ? `${OPEN}${s.refs.join(',')}${CLOSE}` : '')
    + (s.webRefs?.length ? `${WOPEN}${s.webRefs.join(',')}${WCLOSE}` : '')).join('');
  const html = purify(md.parse(source, { async: false }) as string);
  if (!HAS_PRIVATE.test(html)) return html;
  // Marken nur in Textknoten ersetzen, über das DOM: so kann keine Marke ein Attribut aufbrechen
  const box = document.createElement('template');
  box.innerHTML = html;
  const walker = document.createTreeWalker(box.content, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (HAS_PRIVATE.test((n as Text).data)) texts.push(n as Text);
  for (const node of texts) {
    const frag = document.createDocumentFragment();
    let last = 0;
    const data = node.data;
    for (const m of data.matchAll(MARKER)) {
      frag.append(data.slice(last, m.index).replace(PRIVATE, ''));
      if (m[1]) {
        for (const raw of m[1].split(',')) {
          const n = Number(raw);
          const info = cite(n);
          if (!info) continue;
          const b = document.createElement('button');
          b.type = 'button';
          b.className = info.verified ? 'ai-cite' : 'ai-cite is-unverified';
          b.dataset.ref = String(n);
          b.title = info.title;
          b.textContent = info.verified ? String(n) : `${n}?`;
          frag.append(b);
        }
      } else if (m[2]) {
        for (const raw of m[2].split(',')) {
          const n = Number(raw);
          const title = webCite(n);
          if (title == null) continue;
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'ai-cite is-web';
          b.dataset.webref = String(n);
          b.title = title;
          b.append(globeIcon(), document.createTextNode(`W${n}`));
          frag.append(b);
        }
      }
      last = (m.index ?? 0) + m[0].length;
    }
    frag.append(data.slice(last).replace(PRIVATE, ''));
    node.replaceWith(frag);
  }
  return box.innerHTML;
}

/** Laufender Text während des Streamings (ohne Zitatmarken). */
export const streamHtml = (text: string): string => purify(md.parse(text.replace(PRIVATE, ''), { async: false }) as string);
