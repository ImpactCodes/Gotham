import { parseDate } from './date';
import { decodeEntities } from './entities';
import { ParseError } from './errors';
import { htmlToText } from './html';
import { parseXml, textOf, type XmlNode } from './xml';

export interface FeedItem {
  /** guid, atom:id oder rdf:about; ersatzweise Link, sonst ein Hash aus Titel, Datum und Text */
  id: string;
  title: string;
  /** Kurztext ohne HTML, '' wenn der Feed keinen liefert */
  summary: string;
  url: string | null;
  /** Veröffentlichungszeit laut Feed; null, wenn sie fehlt oder unlesbar ist */
  publishedAt: number | null;
  categories: string[];
  author: string | null;
  image: string | null;
  lat: number | null;
  lon: number | null;
}

export interface FeedOptions {
  /** Adresse des Feeds, Grundlage für relative Links */
  baseUrl?: string;
  /** Zeitzone für Zeitangaben ohne Zone, siehe parseDate */
  zone?: string;
}

const NAMESPACES: Record<string, string> = {
  'purl.org/rss/1.0': '', 'my.netscape.com/rdf/simple/0.9': '', 'backend.userland.com/rss2': '',
  'www.w3.org/2005/atom': 'atom', 'purl.org/atom/ns': 'atom',
  'purl.org/dc/elements/1.1': 'dc', 'purl.org/dc/terms': 'dcterms', 'purl.org/rss/1.0/modules/content': 'content', 'search.yahoo.com/mrss': 'media',
  'www.georss.org/georss': 'georss', 'www.opengis.net/gml': 'gml', 'www.w3.org/2003/01/geo/wgs84_pos': 'geo',
  'www.w3.org/1999/02/22-rdf-syntax-ns': 'rdf', 'www.itunes.com/dtds/podcast-1.0.dtd': 'itunes',
};

/** Einheitlicher Name wie 'media:content', unabhängig vom Präfix, das der Feed verwendet */
const keyOf = (n: XmlNode): string => {
  const known = NAMESPACES[n.ns.toLowerCase().replace(/^https?:\/\//, '').replace(/[/#]+$/, '')];
  const prefix = known ?? n.prefix.toLowerCase();
  return prefix ? `${prefix}:${n.local}` : n.local;
};

const childrenOf = (n: XmlNode, key: string): XmlNode[] => n.children.filter((c) => c.closed && keyOf(c) === key);
const child = (n: XmlNode, ...keys: string[]): XmlNode | undefined => {
  for (const key of keys) {
    const hit = childrenOf(n, key).find((c) => c.text.trim() || c.children.length);
    if (hit) return hit;
  }
  return undefined;
};
const raw = (n: XmlNode | undefined): string => n?.text.trim() ?? '';

/** Atom kennzeichnet reinen Text; RSS nicht, dort steckt in Titeln wie in Texten häufig HTML. */
const readText = (n: XmlNode | undefined): string => {
  if (!n) return '';
  if (n.attrs.type === 'xhtml' || (n.children.length && !n.text.trim())) return textOf(n);
  if (keyOf(n).startsWith('atom:') && (n.attrs.type ?? 'text') === 'text') return n.text.replace(/\s+/g, ' ').trim();
  return htmlToText(n.text);
};

const webUrl = (href: string | undefined, bases: string[]): string | null => {
  const value = href?.trim();
  if (!value) return null;
  for (const base of [undefined, ...bases]) {
    if (!URL.canParse(value, base)) continue;
    const url = new URL(value, base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  }
  return null;
};

const atomLink = (n: XmlNode, rel: string): string | undefined =>
  childrenOf(n, 'atom:link').find((l) => (l.attrs.rel ?? 'alternate') === rel && l.attrs.href && (rel !== 'enclosure' || l.attrs.type?.startsWith('image/')))
    ?.attrs.href;

const isImage = (n: XmlNode): boolean =>
  n.attrs.medium === 'image' || /^image\//i.test(n.attrs.type ?? '') ||
  (!n.attrs.medium && !n.attrs.type && /\.(jpe?g|png|webp|gif|avif)(\?|$)/i.test(n.attrs.url ?? ''));

const findImage = (item: XmlNode, bases: string[]): string | null => {
  const media = [item, ...childrenOf(item, 'media:group')];
  const width = (n: XmlNode) => Number(n.attrs.width) || 0;
  const largest = (key: string, from: XmlNode[], ok: (n: XmlNode) => boolean) =>
    from.flatMap((m) => childrenOf(m, key)).filter((n) => n.attrs.url && ok(n)).sort((a, b) => width(b) - width(a))[0]?.attrs.url;
  for (const href of [
    largest('media:content', media, isImage),
    childrenOf(item, 'enclosure').find(isImage)?.attrs.url,
    atomLink(item, 'enclosure'),
    largest('media:thumbnail', [...media, ...media.flatMap((m) => childrenOf(m, 'media:content'))], () => true),
    childrenOf(item, 'itunes:image')[0]?.attrs.href,
  ]) {
    const url = webUrl(href, bases);
    if (url) return url;
  }
  for (const key of ['content:encoded', 'atom:content', 'description', 'atom:summary']) {
    for (const [tag] of (child(item, key)?.text ?? '').matchAll(/<img\b[^>]*>/gi)) {
      if (/\b(width|height)\s*=\s*["']?1["'\s/>]/i.test(tag)) continue; // Zählpixel
      const src = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(tag);
      const url = webUrl(decodeEntities(src?.[1] ?? src?.[2] ?? ''), bases);
      if (url) return url;
    }
  }
  return null;
};

type Point = [lat: number, lon: number];
/** 0/0 steht in Feeds für „unbekannt“, nicht für den Golf von Guinea. */
const valid = (lat: number, lon: number): Point | null =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0) ? [lat, lon] : null;

const findPoint = (item: XmlNode): Point | null => {
  const numbers = (s: string) => s.split(/[\s,]+/).filter(Boolean).map(Number);
  const where = child(item, 'georss:where');
  const gml = where && child(where, 'gml:Point');
  const pos = numbers(raw(child(item, 'georss:point')) || (gml ? raw(child(gml, 'gml:pos')) : ''));
  if (pos.length >= 2) return valid(pos[0], pos[1]);

  const geo = child(item, 'geo:Point') ?? item;
  const lat = raw(child(geo, 'geo:lat'));
  const lon = raw(child(geo, 'geo:long', 'geo:lon'));
  if (lat && lon) return valid(Number(lat), Number(lon));

  // Flächen und Linien: Mitte des umschließenden Rechtecks
  const line = numbers(raw(child(item, 'georss:box', 'georss:polygon', 'georss:line')));
  if (line.length < 4 || line.length % 2 || line.some((n) => !Number.isFinite(n))) return null;
  const lats = line.filter((_, i) => i % 2 === 0);
  let lons = line.filter((_, i) => i % 2 === 1);
  if (Math.max(...lons) - Math.min(...lons) > 180) lons = lons.map((l) => (l < 0 ? l + 360 : l)); // über den 180. Längengrad
  const mid = (Math.min(...lons) + Math.max(...lons)) / 2;
  return valid((Math.min(...lats) + Math.max(...lats)) / 2, mid > 180 ? mid - 360 : mid);
};

/** FNV-1a, 64 Bit */
const hash = (s: string): string => {
  let h = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(s)) h = BigInt.asUintN(64, (h ^ BigInt(byte)) * 0x100000001b3n);
  return h.toString(16).padStart(16, '0');
};

const DATE_KEYS = ['pubDate', 'atom:published', 'dc:date', 'dcterms:issued', 'dcterms:created', 'atom:updated', 'dcterms:modified'];

/**
 * Einträge in Dokumentreihenfolge, jeder mit seinen Feldern als `children`.
 *
 * In vollständigen Feeds sind das genau die Kindelemente jedes `<item>`/`<entry>`. In gekürzten oder beschädigten Feeds fehlen
 * Enden: Hinter `<description>Anriss…` ohne `</description>` hängt der XML-Leser alle folgenden Felder darunter, und der nächste
 * Eintrag beginnt mitten in diesem Feld. Schließt danach noch ein äußeres Element (`</channel>`), stehen die Felder als lose
 * Geschwister hinter einem leeren Eintrag. Beides wird hier aufgelöst: Felder gehören zum zuletzt begonnenen, nicht
 * geschlossenen Eintrag, ein neuer Eintrag beendet den vorigen. Vollständige Felder behalten ihre Kindelemente.
 */
const entriesOf = (root: XmlNode, wanted: string): XmlNode[] => {
  const entries: { node: XmlNode; fields: XmlNode[] }[] = [];
  type Open = (typeof entries)[number] | null;
  const walk = (n: XmlNode, current: Open): Open => {
    for (const c of n.children) {
      if (keyOf(c) === wanted) {
        const entry: { node: XmlNode; fields: XmlNode[] } = { node: c, fields: [] };
        entries.push(entry);
        const last = walk(c, entry);
        current = c.closed ? null : last;
      } else if (current) {
        current.fields.push(c);
        if (!c.closed) current = walk(c, current);
      } else {
        current = walk(c, null);
      }
    }
    return current;
  };
  walk(root, null);
  return entries.map(({ node, fields }) => (fields.length === node.children.length && fields.every((f, i) => f === node.children[i]) ? node : { ...node, children: fields }));
};

const readItem = (item: XmlNode, feedBases: string[], zone: string | undefined): FeedItem | null => {
  const ownBase = webUrl(item.attrs['xml:base'], feedBases);
  const bases = ownBase ? [ownBase, ...feedBases] : feedBases;
  const title = readText(child(item, 'title', 'atom:title', 'media:title', 'dc:title')).replace(/\s+/g, ' ');
  const summary =
    readText(child(item, 'description', 'atom:summary')) || readText(child(item, 'content:encoded', 'atom:content', 'media:description', 'dc:description'));
  const guid = child(item, 'guid');
  const permalink = guid && guid.attrs.isPermaLink !== 'false' && /^https?:\/\//i.test(raw(guid)) ? raw(guid) : undefined;
  const url = webUrl(raw(child(item, 'link')) || atomLink(item, 'alternate') || permalink, bases);
  if (!title && !summary && !url) return null;

  let publishedAt: number | null = null;
  for (const key of DATE_KEYS) {
    publishedAt = parseDate(raw(child(item, key)), { zone });
    if (publishedAt != null) break;
  }
  const categories = [
    ...childrenOf(item, 'category').map(readText),
    ...childrenOf(item, 'atom:category').map((c) => c.attrs.term || c.attrs.label || ''),
    ...childrenOf(item, 'dc:subject').map(readText),
  ];
  const person = child(item, 'atom:author');
  const author = (person ? raw(child(person, 'atom:name')) : '') || readText(child(item, 'dc:creator', 'author', 'itunes:author'));
  const point = findPoint(item);
  return {
    id: raw(guid) || raw(child(item, 'atom:id')) || item.attrs['rdf:about']?.trim() || url || hash(`${title}\n${publishedAt ?? ''}\n${summary}`),
    title, summary, url, publishedAt,
    categories: [...new Set(categories.map((c) => c.trim()).filter(Boolean))],
    author: author || null,
    image: findImage(item, bases),
    lat: point?.[0] ?? null,
    lon: point?.[1] ?? null,
  };
};

/**
 * Liest RSS 0.9x/2.0, RSS 1.0 (RDF) und Atom. Ein gültiger Feed ohne Einträge ergibt [], alles andere wirft ParseError,
 * damit eine Fehler- oder Sperrseite mit HTTP 200 nicht als „keine Meldungen“ durchgeht. Bei abgeschnittenen Antworten
 * zählen nur Felder, deren Ende angekommen ist.
 */
export const parseFeed = (xml: string, opts: FeedOptions = {}): FeedItem[] => {
  const root = parseXml(xml);
  const kind = keyOf(root);
  const channel = root.children.find((c) => keyOf(c) === 'channel');
  if (!(kind === 'rss' && channel) && kind !== 'rdf:RDF' && kind !== 'atom:feed') throw new ParseError(`Antwort ist kein Feed (Wurzelelement <${root.local}>)`);

  const head = channel ?? root;
  const bases = [root.attrs['xml:base'], opts.baseUrl, raw(child(head, 'link')), atomLink(head, 'alternate'), atomLink(head, 'self')].filter(
    (b): b is string => !!b && URL.canParse(b),
  );
  const wanted = kind === 'atom:feed' ? 'atom:entry' : 'item';
  return entriesOf(root, wanted).flatMap((n) => readItem(n, bases, opts.zone) ?? []);
};
