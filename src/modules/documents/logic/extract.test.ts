import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { DocumentError, type DocumentErrorCode } from './errors';
import { extractBytes } from './extract-core';
import { latin1, makeDocx, makeEncryptedPdf, makePdf, makeXlsx, utf8 } from './test-files';
import type { DocumentMeta } from './types';

const read = async (bytes: Uint8Array, name: string, opts?: Parameters<typeof extractBytes>[2]) => {
  const doc = await extractBytes(bytes, name, opts);
  return { ...doc, meta: doc.meta as unknown as DocumentMeta };
};
const fails = async (bytes: Uint8Array, name: string, code: DocumentErrorCode, opts?: Parameters<typeof extractBytes>[2]) => {
  const error = await extractBytes(bytes, name, opts).then(() => null, (e) => e);
  expect(error).toBeInstanceOf(DocumentError);
  expect(error.code).toBe(code);
  return error as DocumentError;
};
const p = (text: string, before = '') => `<w:p><w:r>${before}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

describe('PDF', () => {
  it('liefert Text je Seite mit stabilen Positionen und Umlauten', async () => {
    const doc = await read(makePdf(['Prüfbericht für Müller & Söhne\nZeile zwei\n\n\nNeuer Absatz', 'Zweite Seite: Straße, Größe']), 'bericht.pdf');
    expect(doc.mime).toBe('application/pdf');
    expect(doc.pages).toEqual(['Prüfbericht für Müller & Söhne\nZeile zwei\n\nNeuer Absatz', 'Zweite Seite: Straße, Größe']);
    const at = doc.pages[1].indexOf('Straße');
    expect(doc.pages[1].slice(at, at + 6)).toBe('Straße');
    expect(doc.meta.pageUnit).toBe('page');
    expect(Buffer.from(doc.dataBase64, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
  });
  it('meldet Scan, Passwort und Beschädigung unterschiedlich', async () => {
    expect((await fails(makePdf([null, null]), 'scan.pdf', 'no_text')).canOcr).toBe(true);
    await fails(makeEncryptedPdf(), 'geheim.pdf', 'encrypted');
    await fails(latin1('%PDF-1.4\nkaputt'), 'kaputt.pdf', 'corrupt');
  });
  it('nennt einzelne Seiten ohne Text und kann Scans ohne Text importieren', async () => {
    const doc = await read(makePdf(['Diese Seite enthält genug lesbaren Text.', null]), 'gemischt.pdf');
    expect(doc.meta.textlessPages).toEqual([2]);
    expect((await read(makePdf([null]), 'scan.pdf', { allowNoText: true })).pages).toEqual(['']);
  });
});

describe('DOCX', () => {
  it('trennt an ausdrücklichen und von Word gesetzten Seitenumbrüchen', async () => {
    const explicit = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    const doc = await read(await makeDocx(p('Erste Seite über Köln') + explicit + p('Zweite Seite', '<w:lastRenderedPageBreak/>') + p('Dritte Seite', '<w:lastRenderedPageBreak/>')), 'a.docx');
    expect(doc.pages).toEqual(['Erste Seite über Köln', 'Zweite Seite', 'Dritte Seite']);
  });
  it('liest Tabellen zeilenweise', async () => {
    const cell = (t: string) => `<w:tc>${p(t)}</w:tc>`;
    const doc = await read(await makeDocx(`<w:tbl><w:tr>${cell('Name')}${cell('Ort')}</w:tr><w:tr>${cell('Jörg')}${cell('Kiel')}</w:tr></w:tbl>${p('Ende')}`), 't.docx');
    expect(doc.pages[0]).toContain('Name\tOrt\nJörg\tKiel');
  });
  it('lädt keine eingebetteten oder externen Bilder', async () => {
    const image = (id: string) => `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip ${id}/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    const type = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
    const doc = await read(await makeDocx(p('Mit Bildern') + image('r:embed="b1"') + image('r:link="b2"'), {
      'word/_rels/document.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="b1" Type="${type}" Target="media/a.png"/><Relationship Id="b2" Type="${type}" Target="http://127.0.0.1:9/a.png" TargetMode="External"/></Relationships>`,
      'word/media/a.png': 'x',
    }), 'b.docx');
    expect(doc.pages).toEqual(['Mit Bildern']);
  });
  it('lehnt Makros, abgeschnittene und verschlüsselte Dateien ab', async () => {
    await fails(await makeDocx(p('x'), { 'word/vbaProject.bin': 'x' }), 'm.docx', 'macros');
    const ok = await makeDocx(p('Text'));
    await fails(ok.slice(0, ok.length - 60), 'kaputt.docx', 'corrupt');
    const ole = new Uint8Array(2048);
    ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    await fails(ole, 'alt.doc', 'legacy_office');
    ole.set([...'EncryptedPackage'].flatMap((c) => [c.charCodeAt(0), 0]), 1024);
    await fails(ole, 'geheim.docx', 'encrypted');
  });
});

describe('XLSX', () => {
  it('liefert je Blatt eine Seite mit Datum, Prozent, Lücken und versteckten Blättern', async () => {
    const doc = await read(await makeXlsx({
      Umsätze: '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Größe &amp; Maß</t></is></c></row><row r="2"><c r="A2" s="1"><v>45292</v></c><c r="B2" s="2"><v>0.125</v></c><c r="C2"><f>1+1</f><v>0.30000000000000004</v></c></row>',
      'Versteckt 1': '<row r="5"><c r="B5" t="b"><v>1</v></c></row>',
    }, ['Müller']), 'zahlen.xlsx');
    expect(doc.pages).toEqual(['Müller\t\tGröße & Maß\n2024-01-01\t12.5 %\t0.3', '\tTRUE']);
    expect(doc.meta).toMatchObject({ pageUnit: 'sheet', pageLabels: ['Umsätze', 'Versteckt 1'], hiddenSheets: ['Versteckt 1'] });
  });
  it('erkennt Zip-Bomben am Verzeichnis und an gefälschten Größen', async () => {
    const z = new JSZip();
    z.file('[Content_Types].xml', '<Types/>');
    z.file('xl/workbook.xml', new Uint8Array(60 * 1024 * 1024));
    const bomb = await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    expect(bomb.length).toBeLessThan(200_000);
    await fails(bomb, 'bombe.xlsx', 'zip_bomb');
    // angegebene Größe im Verzeichnis auf 100 Byte fälschen
    const forged = await makeXlsx({ A: `<row r="1"><c r="A1"><v>${'1'.repeat(500_000)}</v></c></row>` });
    const view = new DataView(forged.buffer, forged.byteOffset, forged.byteLength);
    for (let i = 0; i < forged.length - 46; i++) {
      if (view.getUint32(i, true) === 0x02014b50 && view.getUint32(i + 24, true) > 400_000) view.setUint32(i + 24, 100, true);
    }
    await fails(forged, 'gefaelscht.xlsx', 'zip_bomb');
  });
});

describe('Textformate', () => {
  const text = 'Grüße aus Köln – schön';
  it.each([
    ['utf-8', utf8(text)], ['utf-8', new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(text)])],
    ['utf-16le', new Uint8Array([0xff, 0xfe, ...[...text].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])])],
    ['utf-16be', new Uint8Array([0xfe, 0xff, ...[...text].flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255])])],
    ['windows-1252', latin1(text.replace('–', '\x96'))],
  ])('erkennt %s', async (encoding, bytes) => {
    const doc = await read(bytes, 'a.txt');
    expect(doc.pages).toEqual([text]);
    expect(doc.meta.encoding).toBe(encoding);
  });
  it('TXT trennt an Seitenvorschüben, Markdown bleibt Markdown', async () => {
    expect((await read(utf8('Seite eins\fSeite zwei'), 'a.txt')).pages).toEqual(['Seite eins', 'Seite zwei']);
    expect((await read(utf8('# Überschrift'), 'a.md')).mime).toBe('text/markdown');
  });
  it('teilt langen Text verlustfrei und ohne Zeichenpaare zu zerschneiden', async () => {
    const lines = 'Zeile mit Text\n'.repeat(30_000);
    const doc = await read(utf8(lines), 'lang.txt');
    expect(doc.pages.length).toBeGreaterThan(3);
    expect(doc.pages.join('')).toBe(lines);
    expect(doc.meta.pageLabels![0]).toMatch(/^1–\d+$/);
    const emoji = await read(utf8('a' + '😀'.repeat(120_000)), 'e.txt');
    expect(emoji.pages.every((s) => !/\p{Surrogate}/u.test(s))).toBe(true);
  });
  it('CSV: Trennzeichen, Kopf, Zeilenumbruch im Feld, ungleiche Spalten', async () => {
    const doc = await read(utf8('Name;Ort;Notiz\nJörg;Köln;"a\nb"\nAnna;Kiel\n'), 'a.csv');
    expect(doc.meta).toMatchObject({ format: 'csv', delimiter: ';', columns: ['Name', 'Ort', 'Notiz'], rows: 2 });
    expect(doc.meta.warnings?.[0].code).toBe('csv_columns');
  });
  it('JSON behält große Zahlen, ungültiges JSON ist beschädigt', async () => {
    const doc = await read(utf8(`{"id":12345678901234567890,"leer":[],"t":"${'ü,{'.repeat(400)}"}`), 'a.json');
    expect(doc.pages[0]).toContain('"id": 12345678901234567890,\n');
    expect(doc.pages[0]).toContain('"leer": []');
    await fails(utf8('{"a": 1'), 'a.json', 'corrupt');
    expect((await read(utf8(`{"a":"x${String.fromCharCode(0x2028)}y"}`), 'a.json')).meta.format).toBe('json');
    expect((await read(utf8('{"a":1}\n{"a":2}\n'), 'a.jsonl')).pages).toEqual(['{"a":1}\n{"a":2}\n']);
  });
  it('GeoJSON: Objekte mit Eigenschaften und Ausdehnung', async () => {
    const geo = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'Köln' }, geometry: { type: 'Point', coordinates: [6.96, 50.94] } }] };
    const doc = await read(utf8(JSON.stringify(geo)), 'orte.json');
    expect(doc.mime).toBe('application/geo+json');
    expect(doc.pages[0]).toBe('Objekt 1\nname: Köln\nPoint: 50.94, 6.96');
    expect(doc.meta).toMatchObject({ featureCount: 1, bbox: [6.96, 50.94, 6.96, 50.94] });
  });
});

describe('Typprüfung', () => {
  it('folgt dem Inhalt, nicht der Endung', async () => {
    const doc = await read(makePdf(['Das ist in Wahrheit ein PDF mit Text.']), 'notiz.txt');
    expect(doc).toMatchObject({ mime: 'application/pdf', fileName: 'notiz.txt.pdf' });
    expect(doc.meta.warnings?.[0].code).toBe('extension');
    expect((await fails(utf8('<!DOCTYPE html><p>Fehler 404</p>'), 'bericht.pdf', 'type_mismatch')).message).toContain('HTML');
  });
  it('lehnt Leeres, Unbekanntes und Archive ab', async () => {
    await fails(new Uint8Array(), 'a.txt', 'empty');
    await fails(utf8(' \n '), 'a.txt', 'empty');
    await fails(Uint8Array.from({ length: 500 }, (_, i) => (i * 37) % 256), 'a.bin', 'unsupported');
    await fails(await new JSZip().file('a.txt', 'x').generateAsync({ type: 'uint8array' }), 'a.zip', 'unsupported');
  });
  it('Bild ohne OCR: eigener Hinweis; riesige Fläche wird abgelehnt', async () => {
    const png = (w: number, h: number) => { const b = new Uint8Array(33); b.set([0x89, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]); const v = new DataView(b.buffer); v.setUint32(16, w); v.setUint32(20, h); return b; };
    expect((await fails(png(10, 10), 'a.png', 'no_text')).canOcr).toBe(true);
    await fails(png(50_000, 50_000), 'a.png', 'too_large');
  });
});
