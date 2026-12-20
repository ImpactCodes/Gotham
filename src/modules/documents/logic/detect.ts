import { corrupt, DocumentError } from './errors';
import { decodeText, type Decoded } from './text';
import type { DocumentFormat } from './types';
import { encrypted, listZip } from './zip';

export interface Detected {
  format: DocumentFormat;
  mime: string;
  /** Dateiname, dessen Endung zum Inhalt passt: Der Kern leitet daraus den Ablagenamen ab. */
  fileName: string;
  renamed: boolean;
  decoded?: Decoded;
}

const FORMATS: Record<DocumentFormat, { mime: string; ext: string[] }> = {
  pdf: { mime: 'application/pdf', ext: ['pdf'] },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: ['docx'] },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: ['xlsx'] },
  txt: { mime: 'text/plain', ext: ['txt', 'text', 'log'] },
  md: { mime: 'text/markdown', ext: ['md', 'markdown'] },
  csv: { mime: 'text/csv', ext: ['csv', 'tsv'] },
  json: { mime: 'application/json', ext: ['json', 'jsonl', 'ndjson'] },
  geojson: { mime: 'application/geo+json', ext: ['geojson', 'json'] },
  png: { mime: 'image/png', ext: ['png'] },
  jpeg: { mime: 'image/jpeg', ext: ['jpg', 'jpeg'] },
  gif: { mime: 'image/gif', ext: ['gif'] },
  webp: { mime: 'image/webp', ext: ['webp'] },
  bmp: { mime: 'image/bmp', ext: ['bmp'] },
};

/** Für den Dateidialog (`<input accept>`). */
export const ACCEPTED_EXTENSIONS = [...new Set(Object.values(FORMATS).flatMap((f) => f.ext))].map((e) => `.${e}`);

/** Endungen, hinter denen nie reiner Text steckt */
const BINARY_EXT = new Set(['pdf', 'docx', 'xlsx', 'docm', 'xlsm', 'doc', 'xls', 'ppt', 'pptx', 'odt', 'ods', 'zip',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'avif']);

export const extensionOf = (name: string) => /\.([^./\\]+)$/.exec(name)?.[1].toLowerCase() ?? '';

const unsupported = (what: string, whatEn: string, hint = '', hintEn = '') => new DocumentError('unsupported',
  `${what} wird nicht unterstützt.${hint && ` ${hint}`}`, `${whatEn} is not supported.${hintEn && ` ${hintEn}`}`);

const SUPPORTED_DE = 'Möglich sind PDF, DOCX, XLSX, TXT, Markdown, CSV, JSON, GeoJSON und Bilder (PNG, JPEG, GIF, WebP, BMP).';
const SUPPORTED_EN = 'Supported are PDF, DOCX, XLSX, TXT, Markdown, CSV, JSON, GeoJSON and images (PNG, JPEG, GIF, WebP, BMP).';

function contains(bytes: Uint8Array, text: string, utf16 = false): boolean {
  const needle = utf16 ? Uint8Array.from([...text].flatMap((c) => [c.charCodeAt(0), 0])) : new TextEncoder().encode(text);
  for (let i = bytes.indexOf(needle[0]); i >= 0; i = bytes.indexOf(needle[0], i + 1)) {
    let k = 1;
    while (k < needle.length && bytes[i + k] === needle[k]) k++;
    if (k === needle.length) return true;
  }
  return false;
}

/** OLE-Container: verschlüsseltes OOXML oder altes Binärformat */
const oleError = (bytes: Uint8Array): DocumentError => contains(bytes, 'EncryptedPackage', true)
  ? encrypted()
  : new DocumentError('legacy_office',
    'Altes Office-Format (DOC, XLS oder PPT). Bitte in Office als DOCX oder XLSX speichern und erneut importieren.',
    'Legacy Office format (DOC, XLS or PPT). Please save it as DOCX or XLSX and import it again.');

function zipFormat(bytes: Uint8Array, ext: string): DocumentFormat {
  let names: string[];
  try {
    names = listZip(bytes).map((e) => e.name);
  } catch (e) {
    if (e instanceof DocumentError && e.code === 'corrupt' && (ext === 'docx' || ext === 'xlsx')) {
      throw corrupt(ext === 'docx' ? { de: 'Die Word-Datei', en: 'The Word file' } : { de: 'Die Excel-Datei', en: 'The Excel file' }, e.detail);
    }
    throw e;
  }
  if (names.some((n) => /(^|\/)(vbaProject\.bin|vbaData\.xml|macrosheets\/)/i.test(n))) {
    throw new DocumentError('macros',
      'Die Datei enthält Makros und wird nicht importiert. Bitte ohne Makros als DOCX oder XLSX speichern.',
      'The file contains macros and will not be imported. Please save it without macros as DOCX or XLSX.');
  }
  if (names.includes('[Content_Types].xml')) {
    if (names.includes('xl/workbook.bin')) throw unsupported('Das Binärformat XLSB', 'The binary format XLSB', 'Bitte als XLSX speichern.', 'Please save it as XLSX.');
    if (names.some((n) => /^word\/document\d*\.xml$/.test(n))) return 'docx';
    if (names.some((n) => /^xl\/workbook\d*\.xml$/.test(n))) return 'xlsx';
    if (names.some((n) => n.startsWith('ppt/'))) throw unsupported('PowerPoint', 'PowerPoint', 'Bitte als PDF speichern.', 'Please save it as PDF.');
  }
  if (names.includes('mimetype')) {
    throw unsupported('OpenDocument (ODT, ODS)', 'OpenDocument (ODT, ODS)', 'Bitte als DOCX, XLSX oder PDF speichern.', 'Please save it as DOCX, XLSX or PDF.');
  }
  throw unsupported('Ein ZIP-Archiv', 'A ZIP archive', 'Bitte die enthaltenen Dateien einzeln importieren.', 'Please import the contained files individually.');
}

function binaryFormat(bytes: Uint8Array, ext: string): DocumentFormat | null {
  const head = String.fromCharCode(...bytes.subarray(0, 1100));
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (head.startsWith('\xff\xd8\xff')) return 'jpeg';
  if (/^GIF8[79]a/.test(head)) return 'gif';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'webp';
  if (head.startsWith('BM') && bytes.length > 26 && head.slice(6, 10) === '\0\0\0\0') return 'bmp';
  if (head.startsWith('PK\x03\x04') || head.startsWith('PK\x05\x06')) return zipFormat(bytes, ext);
  if (head.startsWith('\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1')) throw oleError(bytes);
  if (head.startsWith('{\\rtf')) throw unsupported('RTF', 'RTF', 'Bitte als DOCX speichern.', 'Please save it as DOCX.');
  if (head.startsWith('II*\0') || head.startsWith('MM\0*')) throw unsupported('TIFF', 'TIFF', 'Bitte als PNG oder PDF speichern.', 'Please save it as PNG or PDF.');
  if (head.slice(4, 8) === 'ftyp') {
    throw unsupported('Dieses Bild- oder Videoformat (HEIC, AVIF, MP4)', 'This image or video format (HEIC, AVIF, MP4)',
      'Bilder bitte als JPEG oder PNG speichern.', 'Please save images as JPEG or PNG.');
  }
  if (head.startsWith('MZ') && contains(bytes.subarray(0, 4096), 'PE\0\0')) throw unsupported('Ein ausführbares Programm', 'An executable program');
  // Die PDF-Kennung darf in der Praxis irgendwo im ersten Kilobyte stehen
  const pdf = head.slice(0, 1024).indexOf('%PDF-');
  return pdf === 0 || (pdf > 0 && contains(bytes, '%%EOF')) ? 'pdf' : null;
}

const GEO_TYPE = /"type"\s*:\s*"(?:FeatureCollection|Feature|(?:Multi)?(?:Point|LineString|Polygon)|GeometryCollection)"/;

function parse(text: string): unknown { try { return JSON.parse(text); } catch { return undefined; } }

function textFormat(text: string, ext: string): DocumentFormat {
  if (ext === 'geojson') return 'geojson';
  const body = text.replace(/^\ufeff/, '').trim();
  const named = ['json', 'jsonl', 'ndjson'].includes(ext);
  if (named || (/^[[{]/.test(body) && /[\]}]$/.test(body))) {
    const geo = body.startsWith('{') && GEO_TYPE.test(body);
    const value = geo || !named ? parse(body) : undefined;
    if (geo && value && ['features', 'geometry', 'coordinates', 'geometries'].some((k) => k in (value as object))) return 'geojson';
    if (named || value !== undefined) return 'json';
  }
  if (ext === 'csv' || ext === 'tsv') return 'csv';
  return ext === 'md' || ext === 'markdown' ? 'md' : 'txt';
}

/** Bestimmt das Format aus dem Inhalt. Die Endung entscheidet nur zwischen Textarten (TXT, Markdown, CSV). */
export function detect(bytes: Uint8Array, fileName: string): Detected {
  if (!bytes.length) throw new DocumentError('empty', 'Die Datei ist leer (0 Byte).', 'The file is empty (0 bytes).');
  const ext = extensionOf(fileName);
  let format = binaryFormat(bytes, ext);
  let decoded: Decoded | undefined;
  if (!format) {
    decoded = decodeText(bytes) ?? undefined;
    if (!decoded) {
      if (BINARY_EXT.has(ext)) throw corrupt({ de: `Die Datei (.${ext})`, en: `The file (.${ext})` }, 'Kennung am Dateianfang fehlt');
      throw new DocumentError('unsupported', `Das Dateiformat wird nicht unterstützt. ${SUPPORTED_DE}`, `The file format is not supported. ${SUPPORTED_EN}`);
    }
    if (!decoded.text.trim()) throw new DocumentError('empty', 'Die Datei enthält nur Leerzeichen.', 'The file contains only whitespace.');
    if (BINARY_EXT.has(ext)) {
      const html = /^\s*<(!doctype html|html)/i.test(decoded.text);
      throw new DocumentError('type_mismatch',
        `Die Datei heißt .${ext}, enthält aber ${html ? 'eine Webseite (HTML), vermutlich eine gespeicherte Fehlerseite' : 'reinen Text'}.`,
        `The file is named .${ext} but contains ${html ? 'a web page (HTML), probably a saved error page' : 'plain text'}.`);
    }
    format = textFormat(decoded.text, ext);
  }
  const { mime, ext: allowed } = FORMATS[format];
  const renamed = !allowed.includes(ext);
  return { format, mime, decoded, renamed, fileName: renamed ? `${fileName}.${allowed[0]}` : fileName };
}
