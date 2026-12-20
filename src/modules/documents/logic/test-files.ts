/** Erzeugt kleine echte Dateien für die Tests. Wird von der App nicht importiert. */
import JSZip from 'jszip';

export const utf8 = (s: string) => new TextEncoder().encode(s);
export const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

const escapePdf = (s: string) => s.replace(/[\\()]/g, '\\$&');

/** PDF mit einer Textseite je Eintrag (Zeilen mit \n); null = Seite nur mit Bild wie bei einem Scan */
export function makePdf(pages: (string | null)[], extra: { trailer?: string; info?: string } = {}): Uint8Array {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  const kids = pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ');
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  add('<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\nA\nendstream');
  pages.forEach((text, i) => {
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`);
    const content = text === null ? 'q 500 0 0 700 40 40 cm /Im1 Do Q'
      : `BT /F1 12 Tf 14 TL 50 780 Td ${text.split('\n').map((l) => l ? `(${escapePdf(l)}) Tj T*` : 'T*').join(' ')} ET`;
    add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  if (extra.info) add(extra.info);
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${extra.info ? `/Info ${objects.length} 0 R ` : ''}${extra.trailer ?? ''} >>\nstartxref\n${xref}\n%%EOF`;
  return latin1(out);
}

/** Verschlüsselt mit einem Benutzerpasswort, das niemand kennt */
export const makeEncryptedPdf = () => {
  const key = 'ab'.repeat(32);
  return makePdf(['geheim'], { trailer: `/Encrypt << /Filter /Standard /V 1 /R 2 /O <${key}> /U <${key}> /P -4 >> /ID [<00112233445566778899aabbccddeeff> <00112233445566778899aabbccddeeff>]` });
};

const zip = async (files: Record<string, string | Uint8Array>) => {
  const z = new JSZip();
  for (const [name, content] of Object.entries(files)) z.file(name, content);
  return z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
};

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rels = (items: [id: string, type: string, target: string, external?: boolean][]) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target, external]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;

export const makeDocx = (body: string, more: Record<string, string> = {}) => zip({
  '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
  '_rels/.rels': rels([['rId1', 'officeDocument', 'word/document.xml']]),
  'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}"><w:body>${body}</w:body></w:document>`,
  ...more,
});

/** sheets: Name → XML innerhalb von <sheetData> */
export const makeXlsx = (sheets: Record<string, string>, shared: string[] = [], more: Record<string, string> = {}) => {
  const names = Object.keys(sheets);
  return zip({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    '_rels/.rels': rels([['rId1', 'officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"${n.startsWith('Versteckt') ? ' state="hidden"' : ''}/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': rels([...names.map((_, i) => [`rId${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`] as [string, string, string]),
      ['s1', 'sharedStrings', 'sharedStrings.xml'], ['s2', 'styles', 'styles.xml'], ['x1', 'externalLink', 'http://127.0.0.1:9/extern.xlsx', true]]),
    'xl/sharedStrings.xml': `<sst>${shared.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`,
    'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd\\.mm\\.yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="10"/></cellXfs></styleSheet>',
    ...Object.fromEntries(Object.values(sheets).map((data, i) => [`xl/worksheets/sheet${i + 1}.xml`, `<worksheet><sheetData>${data}</sheetData></worksheet>`])),
    ...more,
  });
};
