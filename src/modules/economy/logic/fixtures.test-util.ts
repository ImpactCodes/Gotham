/**
 * Testdaten des Wirtschaftsmoduls. Grundlage sind die Proben in `docs/research/samples/`. Einige Proben sind beim Speichern
 * gekürzt worden (SMARD, Comtrade, EZB-HICP, Eurostat ohne Dimensionsangaben); sie werden hier nur so weit ergänzt, dass sie
 * wieder gültig sind. Ergänzte Zahlen und das Pink Sheet sind erfundene Testwerte und als solche benannt. Nur für Tests.
 */
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';

export const sampleText = (f: string) => readFileSync(`docs/research/samples/${f}`, 'utf8');
export const sample = (f: string) => JSON.parse(sampleText(f));

/** Zeitpunkt der Proben (Bericht D: 17.12.2026, abends) */
export const SAMPLE_NOW = Date.UTC(2026, 11, 17, 21, 0);

export const BLOCK = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div id="cf-chl">x</div></body></html>';

/** SMARD-Probe: nach dem letzten vollständigen Wertpaar abgeschnitten und geschlossen */
export function smardSeries() {
  const s = sampleText('smard_4169_series.json');
  return JSON.parse(`${s.slice(0, s.lastIndexOf('],[') + 1)}]}`);
}
export function smardIndex() {
  const s = sampleText('smard_index.json');
  return JSON.parse(`${s.slice(0, s.lastIndexOf(','))}]}`);
}

/** Comtrade-Probe: die erste Zeile bis zum letzten vollständigen Feld; `primaryValue` ist ein erfundener Testwert */
export function comtradeRow(extra: Record<string, unknown> = {}) {
  const s = sampleText('comtrade_preview.json');
  const body = JSON.parse(`${s.slice(0, s.lastIndexOf(',"qtyU'))}}]}`);
  return { body, row: { ...body.data[0], primaryValue: 1_500_000_000_000, ...extra } };
}

/** EZB-HICP-Probe: Zeilen sind gekürzt gespeichert; übernommen werden die Spalten bis OBS_VALUE (Form wie `detail=dataonly`) */
export function ecbHicpCsv() {
  return sampleText('ecb_hicp_new.csv').trim().split('\n').map((l) => l.split(',').slice(0, 9).join(',')).join('\n');
}

/** Eurostat-Probe mit den Dimensionsangaben, die JSON-stat verlangt (Reihenfolge der Gebiete wie bei Eurostat: Aggregat zuerst) */
export function eurostatFull() {
  const raw = sample('eurostat_hicp_minr.json');
  return {
    ...raw,
    dimension: {
      freq: { category: { index: { M: 0 } } }, unit: { category: { index: { RCH_A: 0 } } }, coicop18: { category: { index: { TOTAL: 0 } } },
      geo: { category: { index: { EA: 0, DE: 1 } } }, time: { category: { index: { '2026-10': 0, '2026-11': 1 } } },
    },
  };
}

/** FRED-CSV mit Lücken: die S&P-500-Probe plus zwei erfundene Zeilen ohne Wert („." und leer) */
export const FRED_WITH_GAPS = `${sampleText('fred_SP500.csv').trim()}\n2026-12-17,.\n2026-12-18,\n`;

/* ── Pink Sheet (erfundene Testwerte) ─────────────────────────────────── */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const col = (i: number) => String.fromCharCode(65 + i);

/**
 * Kleine Arbeitsmappe im Aufbau des CMO-Historical-Data-Monthly.xlsx (Blatt „Monthly Prices", Kopfzeile, Einheiten,
 * Monatszeilen „YYYYMmm"). Alle Zahlen sind erfundene Testwerte, keine echten Preise.
 */
export async function pinkSheetXlsx(opts: { months?: number; goldGapAt?: number; withoutGold?: boolean } = {}): Promise<Uint8Array> {
  const strings: string[] = [];
  const s = (text: string) => { let i = strings.indexOf(text); if (i < 0) { strings.push(text); i = strings.length - 1; } return i; };
  const names = ['Crude oil, Brent', 'Natural gas, Europe', 'Iron ore, cfr spot', opts.withoutGold ? 'Platinum' : 'Gold', 'Silver'];
  const units = ['($/bbl)', '($/mmbtu)', '($/dmtu)', '($/troy oz)', '($/troy oz)'];
  const rows: string[] = [];
  const row = (r: number, cells: string[]) => rows.push(`<row r="${r}">${cells.join('')}</row>`);
  const str = (r: number, c: number, text: string) => `<c r="${col(c)}${r}" t="s"><v>${s(text)}</v></c>`;
  const numCell = (r: number, c: number, v: number) => `<c r="${col(c)}${r}"><v>${v}</v></c>`;
  row(1, [str(1, 0, 'World Bank Commodity Price Data (The Pink Sheet)')]);
  row(2, [str(2, 0, 'Monthly prices in nominal US dollars, 1960 to present')]);
  row(4, [`<c r="A4" t="inlineStr"><is><t>Updated on December 02, 2026</t></is></c>`]);
  row(5, names.map((n, i) => str(5, i + 1, n)));
  row(6, units.map((u, i) => str(6, i + 1, u)));
  const months = opts.months ?? 13;
  for (let m = 0; m < months; m++) {
    const r = 7 + m;
    const y = 2025 + Math.floor((10 + m) / 12), mm = ((10 + m) % 12) + 1;
    const cells = [str(r, 0, `${y}M${String(mm).padStart(2, '0')}`)];
    [80 + m, 10 + m / 10, 100 + m, 2000 + 10 * m, 30 + m].forEach((v, i) => {
      if (i === 3 && opts.goldGapAt === m) cells.push(str(r, i + 1, '…'));
      else cells.push(numCell(r, i + 1, v));
    });
    row(r, cells);
  }
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('xl/workbook.xml', '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="AFOSHEET" sheetId="1" r:id="rId1"/><sheet name="Monthly Prices" sheetId="2" r:id="rId2"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="worksheet" Target="worksheets/sheet2.xml"/></Relationships>');
  zip.file('xl/worksheets/sheet1.xml', '<?xml version="1.0"?><worksheet><sheetData/></worksheet>');
  zip.file('xl/worksheets/sheet2.xml', `<?xml version="1.0"?><worksheet><sheetData>${rows.join('')}</sheetData></worksheet>`);
  zip.file('xl/sharedStrings.xml', `<?xml version="1.0"?><sst>${strings.map((t) => `<si><t>${esc(t)}</t></si>`).join('')}</sst>`);
  return zip.generateAsync({ type: 'uint8array' });
}

export const toBase64 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Seite „Commodity Markets" mit dem Link zur Monatsdatei (Pfad wie im Bericht D) */
export const PINK_PAGE = '<!DOCTYPE html><html><head><title>Commodity Markets</title></head><body><a href="https://thedocs.worldbank.org/en/doc/74e8be41ceb20fa0da750cda2f6b9e4e-0050012026/related/CMO-Historical-Data-Monthly.xlsx">Monthly prices</a></body></html>';
