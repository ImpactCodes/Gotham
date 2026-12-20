import { corrupt } from './errors';
import { FEATURES_PER_PAGE, SECTION_CHARS } from './limits';
import { cleanText, splitSections, TextBudget, type Decoded } from './text';
import type { DocumentMeta, ImportWarning } from './types';

export interface Extracted { pages: string[]; meta: Omit<DocumentMeta, 'format'> }

const sections = (text: string, breaks?: number[]): Extracted => {
  const { pages, labels } = splitSections(text, breaks);
  return pages.length === 1 ? { pages, meta: { pageUnit: 'document' } } : { pages, meta: { pageUnit: 'lines', pageLabels: labels } };
};

/** TXT und Markdown. Seitenvorschübe (\f) trennen Seiten. */
export function extractPlain({ text, encoding }: Decoded): Extracted {
  new TextBudget().add(text.length);
  const parts = text.split('\f');
  if (parts.length > 1 && !parts.at(-1)!.trim()) parts.pop();
  const out: Extracted = parts.length > 1 ? { pages: parts.map(cleanText), meta: { pageUnit: 'page' } } : sections(cleanText(parts[0]));
  out.meta.encoding = encoding;
  return out;
}

interface CsvScan { ends: number[]; counts: number[]; header: string[]; openQuote: boolean }

/** Datensatzgrenzen und Spaltenzahlen; Zeilenumbrüche in Anführungszeichen trennen nicht. */
function scanCsv(text: string, delimiter: string, maxRecords = Infinity): CsvScan {
  const ends: number[] = [], counts: number[] = [], header: string[] = [];
  const delim = delimiter.charCodeAt(0);
  let fields = 1, fieldStart = 0, recordStart = 0, quoted = false, openQuote = false;
  const endField = (i: number) => {
    if (counts.length || header.length >= 500) return;
    const raw = text.slice(fieldStart, i).trim();
    header.push(/^".*"$/s.test(raw) ? raw.slice(1, -1).replaceAll('""', '"') : raw);
  };
  for (let i = 0; i <= text.length; i++) {
    const atEnd = i === text.length;
    const c = atEnd ? 10 : text.charCodeAt(i);
    if (quoted && !atEnd) {
      if (c === 34) { if (text.charCodeAt(i + 1) === 34) i++; else quoted = false; }
      continue;
    }
    if (atEnd) openQuote = quoted;
    if (c === 34 && i === fieldStart) quoted = true;
    else if (c === delim) { endField(i); fields++; fieldStart = i + 1; }
    else if (c === 10) {
      if (i > recordStart) { endField(i); counts.push(fields); }
      if (!atEnd || i > recordStart) ends.push(Math.min(i + 1, text.length));
      fields = 1;
      fieldStart = recordStart = i + 1;
      if (counts.length >= maxRecords) break;
    }
  }
  return { ends, counts, header, openQuote };
}

function detectDelimiter(text: string): string {
  let best = ',', bestScore = 0;
  for (const d of [';', ',', '\t', '|']) {
    const { counts } = scanCsv(text.slice(0, SECTION_CHARS), d, 50);
    const columns = counts[0] ?? 1;
    if (columns < 2) continue;
    const score = (counts.filter((n) => n === columns).length / counts.length) * 100 + Math.min(columns, 50);
    if (score > bestScore) { best = d; bestScore = score; }
  }
  return best;
}

/** CSV bleibt im Wortlaut; lange Dateien werden zwischen Datensätzen geteilt. */
export function extractCsv({ text: raw, encoding }: Decoded): Extracted {
  new TextBudget().add(raw.length);
  const text = cleanText(raw);
  const delimiter = detectDelimiter(text);
  const { ends, counts, header, openQuote } = scanCsv(text, delimiter);
  const warnings: ImportWarning[] = [];
  const uneven = counts.filter((n) => n !== counts[0]).length;
  if (openQuote) {
    warnings.push({ code: 'csv_quote', de: 'Ein Anführungszeichen wird nicht geschlossen; die Datei ist möglicherweise abgeschnitten.',
      en: 'A quotation mark is never closed; the file may be truncated.' });
  } else if (uneven) {
    warnings.push({ code: 'csv_columns', de: `${uneven} von ${counts.length} Zeilen haben eine andere Spaltenzahl als die Kopfzeile (${counts[0]}).`,
      en: `${uneven} of ${counts.length} rows have a different column count than the header (${counts[0]}).` });
  }
  const out = sections(text, ends);
  Object.assign(out.meta, { encoding, delimiter, columns: header, rows: Math.max(0, counts.length - 1), ...(warnings.length && { warnings }) });
  return out;
}

const JSON_FILE = { de: 'Die JSON-Datei', en: 'The JSON file' };

/** Bricht einzeiliges JSON um, ohne Werte anzufassen. JSON.parse + stringify würde große Zahlen verfälschen. */
export function indentJson(text: string): string {
  const out: string[] = [];
  let depth = 0;
  const newline = () => `\n${'  '.repeat(Math.min(depth, 40))}`;
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/gs)) {
    if (token === '{' || token === '[') {
      out.push(token);
      depth++;
      out.push(newline());
    } else if (token === '}' || token === ']') {
      depth--;
      if (out.at(-2) === '{' || out.at(-2) === '[') out.pop(); // leeres Objekt bleibt einzeilig
      else out.push(newline());
      out.push(token);
    } else if (token === ',') out.push(token, newline());
    else out.push(token === ':' ? ': ' : token);
  }
  return out.join('');
}

/** JSON und JSON Lines */
export function extractJson({ text: raw, encoding }: Decoded, jsonLines: boolean): Extracted {
  new TextBudget().add(raw.length);
  let text = cleanText(raw);
  // Geprüft wird das Original: cleanText macht aus U+2028 einen Zeilenumbruch, der in JSON-Texten ungültig wäre
  const lines = raw.split('\n').filter((l) => l.trim());
  try {
    if (jsonLines) for (const line of lines) JSON.parse(line);
    else JSON.parse(raw);
  } catch (e) {
    throw corrupt(JSON_FILE, e);
  }
  if (!jsonLines && text.length / lines.length > 1000) text = indentJson(text);
  const out = sections(text);
  out.meta.encoding = encoding;
  return out;
}

const GEOMETRIES = new Set(['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon', 'GeometryCollection']);
const GEOJSON_FILE = { de: 'Die GeoJSON-Datei', en: 'The GeoJSON file' };

/** Ganze Zahlen jenseits von 2^53 (Kennungen) als Text behalten, statt sie zu runden. */
const keepBigNumbers = (_key: string, value: unknown, context?: { source?: string }) =>
  typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value) && context?.source ? context.source : value;

type Box = [west: number, south: number, east: number, north: number];
const emptyBox = (): Box => [Infinity, Infinity, -Infinity, -Infinity];
const extend = (box: Box, [w, s, e, n]: Box) => {
  box[0] = Math.min(box[0], w); box[1] = Math.min(box[1], s);
  box[2] = Math.max(box[2], e); box[3] = Math.max(box[3], n);
};

function measure(geometry: any, box: Box, types: Set<string>) {
  if (!geometry || !GEOMETRIES.has(geometry.type)) return;
  types.add(geometry.type);
  if (geometry.type === 'GeometryCollection') {
    for (const g of geometry.geometries ?? []) measure(g, box, types);
    return;
  }
  const stack: unknown[] = [geometry.coordinates];
  while (stack.length) {
    const c = stack.pop();
    if (!Array.isArray(c)) continue;
    if (typeof c[0] === 'number' && typeof c[1] === 'number') extend(box, [c[0], c[1], c[0], c[1]]);
    else for (const x of c) stack.push(x);
  }
}

/** Je Objekt ein Absatz mit Eigenschaften und Lage. Vollständige Koordinaten stehen in der Originaldatei. */
export function extractGeoJson({ text, encoding }: Decoded): Extracted {
  const budget = new TextBudget();
  budget.add(text.length);
  let root: any;
  try { root = JSON.parse(text.replace(/^\ufeff/, ''), keepBigNumbers); } catch (e) { throw corrupt(GEOJSON_FILE, e); }
  const features: any[] | null = root?.type === 'FeatureCollection' && Array.isArray(root.features) ? root.features
    : root?.type === 'Feature' ? [root]
      : GEOMETRIES.has(root?.type) ? [{ type: 'Feature', properties: {}, geometry: root }] : null;
  if (!features) throw corrupt(GEOJSON_FILE, 'Kein FeatureCollection-, Feature- oder Geometrie-Objekt');

  const types = new Set<string>();
  const total = emptyBox();
  const blocks = features.map((f, i) => {
    const box = emptyBox();
    measure(f?.geometry, box, types);
    const lines = [`Objekt ${i + 1}${f?.id !== undefined ? ` (${f.id})` : ''}`];
    for (const [key, value] of Object.entries(f?.properties ?? {})) {
      if (value !== null && value !== '') lines.push(`${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}`);
    }
    if (Number.isFinite(box[0])) {
      const [w, s, e, n] = box;
      lines.push(`${f.geometry.type}: ${s}, ${w}${w === e && s === n ? '' : ` – ${n}, ${e}`}`);
      extend(total, box);
    }
    const block = cleanText(lines.join('\n'));
    budget.add(block.length);
    return block;
  });

  const pages: string[] = [], labels: string[] = [];
  for (let i = 0; i < blocks.length; i += FEATURES_PER_PAGE) {
    const part = blocks.slice(i, i + FEATURES_PER_PAGE);
    pages.push(part.join('\n\n'));
    labels.push(`${i + 1}–${i + part.length}`);
  }
  const meta: Extracted['meta'] = { pageUnit: 'features', pageLabels: labels, encoding, featureCount: features.length, geometryTypes: [...types] };
  if (Number.isFinite(total[0])) {
    meta.bbox = total;
    if (total[0] < -180 || total[2] > 180 || total[1] < -90 || total[3] > 90) {
      meta.warnings = [{ code: 'crs', de: 'Die Koordinaten sind keine Längen- und Breitengrade (WGS 84). Die Lage auf der Karte wäre falsch.',
        en: 'The coordinates are not longitude/latitude (WGS 84). Positions on the map would be wrong.' }];
    }
  }
  return { pages, meta };
}
