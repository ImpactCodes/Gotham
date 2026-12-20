import { corrupt, DocumentError } from './errors';
import type { Extracted } from './plain';
import { cleanText, TextBudget } from './text';
import { attr, scanXml } from './xml';
import { coreProperties, SafeZip } from './zip';

const EXCEL = { de: 'Die Excel-Datei', en: 'The Excel file' };
const MAX_COLUMN = 16_384;

type NumberKind = 'number' | 'date' | 'time' | 'datetime' | 'percent';

/** Eingebaute Zahlenformate, deren Muster nicht in styles.xml steht */
function builtinKind(id: number): NumberKind {
  if (id === 9 || id === 10) return 'percent';
  if ((id >= 14 && id <= 17) || (id >= 27 && id <= 31) || id === 36 || (id >= 50 && id <= 58)) return 'date';
  if ((id >= 18 && id <= 21) || (id >= 32 && id <= 35) || (id >= 45 && id <= 47)) return 'time';
  return id === 22 ? 'datetime' : 'number';
}

export function formatKind(code: string): NumberKind {
  const section = code.replace(/"[^"]*"|\\.|_.|\*./g, '').split(';')[0];
  // [Red], [$€-407] entfernen, [h], [mm] und [ss] (Dauer) behalten
  const bare = section.replace(/\[(?!(?:h+|m+|s+)\])[^\]]*\]/gi, '').replace(/General|Standard/gi, '');
  const time = /[hs]/i.test(bare), date = /[yd]/i.test(bare) || (!time && /m/i.test(bare));
  if (date) return time ? 'datetime' : 'date';
  return time ? 'time' : bare.includes('%') ? 'percent' : 'number';
}

/** Excel-Zeitzahl als ISO-Text. Berücksichtigt den 29.02.1900, den es nur in Excel gibt. */
export function excelDate(serial: number, kind: NumberKind, date1904: boolean): string | null {
  if (serial < 0 || serial > 2_958_466) return null;
  if (kind === 'time' && serial >= 1) { // Dauer, z. B. [h]:mm
    const s = Math.round(serial * 86_400);
    return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':');
  }
  const days = date1904 ? serial + 1462 : serial < 60 ? serial + 1 : serial;
  const iso = new Date(Math.round((days - 25_569) * 86_400) * 1000).toISOString();
  const time = iso.slice(11, 19);
  if (kind === 'time') return time;
  return time === '00:00:00' ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${time}`;
}

/** 0.30000000000000004 → 0.3: Excel rechnet mit 15 gültigen Stellen */
const trimNumber = (n: number) => String(Number(n.toPrecision(15)));

function formatNumber(raw: string, kind: NumberKind, date1904: boolean): string {
  const n = Number(raw);
  if (!raw.trim() || !Number.isFinite(n)) return raw;
  if (kind === 'percent') return `${trimNumber(n * 100)} %`;
  return (kind === 'number' ? null : excelDate(n, kind, date1904)) ?? trimNumber(n);
}

function columnOf(ref: string): number {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i) & ~32;
    if (c < 65 || c > 90) break;
    n = n * 26 + c - 64;
  }
  return n;
}

async function readStyles(zip: SafeZip, path: string | undefined): Promise<NumberKind[]> {
  if (!path || !zip.has(path)) return [];
  const custom = new Map<number, NumberKind>(), kinds: NumberKind[] = [];
  let inCellXfs = false;
  scanXml(await zip.text(path), {
    open(name, attrs) {
      if (name === 'numFmt') custom.set(Number(attr(attrs, 'numFmtId')), formatKind(attr(attrs, 'formatCode') ?? ''));
      else if (name === 'cellXfs') inCellXfs = true;
      else if (name === 'xf' && inCellXfs) {
        const id = Number(attr(attrs, 'numFmtId') ?? 0);
        kinds.push(custom.get(id) ?? builtinKind(id));
      }
    },
    close(name) { if (name === 'cellXfs') inCellXfs = false; },
  });
  return kinds;
}

async function readSharedStrings(zip: SafeZip, path: string | undefined): Promise<string[]> {
  if (!path || !zip.has(path)) return [];
  const out: string[] = [];
  let text = '', inText = false, phonetic = false;
  scanXml(await zip.text(path), {
    open(name) { if (name === 'si') text = ''; else if (name === 't') inText = true; else if (name === 'rPh') phonetic = true; },
    text(t) { if (inText && !phonetic) text += t; },
    close(name) { if (name === 'si') out.push(text); else if (name === 't') inText = false; else if (name === 'rPh') phonetic = false; },
  });
  return out;
}

interface Workbook { shared: string[]; styles: NumberKind[]; date1904: boolean; budget: TextBudget }

/** Blatt als Text: Zeilen mit \n, Spalten mit \t. Formeln erscheinen mit ihrem gespeicherten Ergebnis. */
function readSheet(xml: string, { shared, styles, date1904, budget }: Workbook): string {
  const rows: string[] = [];
  let row = '', rowNumber = 0, lastRow = 0;
  let written = 1;   // Spalte, in der `row` gerade endet
  let column = 0;    // Spalte der aktuellen Zelle
  let style = 0, type = 'n', value = '', collecting = false, phonetic = false;
  const cellText = () => {
    if (type === 's') return shared[Number(value)] ?? '';
    if (type === 'b') return value === '1' ? 'TRUE' : 'FALSE';
    return type === 'n' ? formatNumber(value, styles[style] ?? 'number', date1904) : value;
  };
  scanXml(xml, {
    open(name, attrs) {
      if (name === 'row') {
        row = ''; written = 1; column = 0;
        rowNumber = Number(attr(attrs, 'r')) || rowNumber + 1;
      } else if (name === 'c') {
        const ref = attr(attrs, 'r');
        column = ref ? columnOf(ref) : column + 1;
        style = Number(attr(attrs, 's') ?? 0);
        type = attr(attrs, 't') ?? 'n';
        value = '';
      } else if (name === 'v' || name === 't') collecting = true;
      else if (name === 'rPh') phonetic = true;
    },
    text(t) { if (collecting && !phonetic) value += t; },
    close(name) {
      if (name === 'v' || name === 't') collecting = false;
      else if (name === 'rPh') phonetic = false;
      else if (name === 'c') {
        if (value === '' || column < written || column > MAX_COLUMN) return;
        const text = cleanText(cellText()).replace(/[\t\n]+/g, ' ').trim();
        budget.add(column - written + text.length + 1);
        row += '\t'.repeat(column - written) + text;
        written = column;
      } else if (name === 'row' && row.trim()) {
        if (rows.length && rowNumber > lastRow + 1) rows.push(''); // Lücke als eine Leerzeile
        rows.push(row);
        lastRow = rowNumber;
      }
    },
  });
  return rows.join('\n');
}

export async function extractXlsx(bytes: Uint8Array, onProgress: (done: number, total: number) => void): Promise<Extracted> {
  const zip = await SafeZip.open(bytes);
  try {
    const main = await zip.mainPart('xl/workbook.xml');
    const relations = await zip.relations(main);
    const sheets: { name: string; path?: string; hidden: boolean }[] = [];
    let date1904 = false;
    scanXml(await zip.text(main), {
      open(name, attrs) {
        if (name === 'workbookPr') date1904 = /^(1|true)$/.test(attr(attrs, 'date1904') ?? '');
        if (name !== 'sheet') return;
        // Nur das Attribut mit Präfix (r:id) verweist auf das Blatt
        const id = /\s\w+:id\s*=\s*["']([^"']*)/.exec(attrs)?.[1];
        const relation = relations.find((r) => r.id === id);
        if (relation && relation.type !== 'worksheet') return; // Diagrammblätter haben keine Zellen
        sheets.push({ name: attr(attrs, 'name') ?? `Tabelle ${sheets.length + 1}`, path: relation?.path, hidden: (attr(attrs, 'state') ?? 'visible') !== 'visible' });
      },
    });
    if (!sheets.length) throw new Error('Keine Tabellenblätter gefunden');

    const part = (type: string) => relations.find((r) => r.type === type)?.path;
    const book: Workbook = { styles: await readStyles(zip, part('styles')), shared: await readSharedStrings(zip, part('sharedStrings')), date1904, budget: new TextBudget() };
    const pages: string[] = [];
    for (const [i, sheet] of sheets.entries()) {
      onProgress(i, sheets.length);
      if (!sheet.path || !zip.has(sheet.path)) throw new Error(`Blatt "${sheet.name}" fehlt im Archiv`);
      pages.push(readSheet(await zip.text(sheet.path), book));
    }
    const hiddenSheets = sheets.filter((s) => s.hidden).map((s) => s.name);
    return { pages, meta: { pageUnit: 'sheet', pageLabels: sheets.map((s) => s.name), ...(hiddenSheets.length && { hiddenSheets }), ...await coreProperties(zip) } };
  } catch (e) {
    throw e instanceof DocumentError && e.code !== 'corrupt' ? e : corrupt(EXCEL, e);
  }
}
