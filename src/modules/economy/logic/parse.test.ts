/** Parser gegen die Proben aus Bericht D: Lücken, Formate, Fehler mit HTTP 200, leere Antworten. */
import { describe, expect, it } from 'vitest';
import { unzip } from '@/core/parse/zip';
import {
  chokepointPoints, ecbPoints, parseChokepointDays, parseChokepoints, parseComtradePartners, parseComtradeTotals, parseEcbCsv, parseEnergyChartsPower,
  parseEnergyChartsPrice, parseEnergyChartsSignal, parseEntsoePrices, parseEurostat, parseFredCsv, parseFredInfo, parseFrankfurter, parseImf,
  parseIodaEvents, parseIodaSummary, parsePinkSheet, parsePinkSheetLink, parsePowerPlants, parseRadarOutages, parseSmardIndex, parseSmardSeries,
  parseTwelveData, parseWorldBank, pinkSheetSeries, ProviderStatusError,
} from './parse';
import {
  comtradeRow, ecbHicpCsv, eurostatFull, FRED_WITH_GAPS, PINK_PAGE, pinkSheetXlsx, SAMPLE_NOW, sample, sampleText, smardIndex, smardSeries,
} from './fixtures.test-util';

describe('FRED (fredgraph.csv)', () => {
  it('Proben: Tageswerte und Monatswerte mit Zeitraum je Frequenz', () => {
    const sp = parseFredCsv(sampleText('fred_SP500.csv'), 'SP500', 'business-daily');
    expect(sp.points.map((p) => [p.period, p.v])).toEqual([['2026-12-14', 6984.58], ['2026-12-15', 6893.46], ['2026-12-16', 6974.08]]);
    expect(sp.missing).toEqual([]);
    const cu = parseFredCsv(sampleText('fred_PCOPPUSDM.csv'), 'PCOPPUSDM', 'monthly');
    expect(cu.points.map((p) => p.period)).toEqual(['2026-08', '2026-09', '2026-10']);
    expect(cu.points[2].v).toBeCloseTo(14507.97, 2);
    const steel = parseFredCsv(sampleText('fred_WPU101.csv'), 'WPU101', 'monthly');
    expect(steel.points.at(-1)).toMatchObject({ period: '2026-11', v: 399.467 });
    expect(parseFredCsv(sampleText('fred_DCOILBRENTEU.csv'), 'DCOILBRENTEU', 'business-daily').points.at(-1)).toMatchObject({ period: '2026-12-15', v: 83.33 });
  });
  it('Lücken: „." und leere Werte werden fehlend gemeldet, nicht als 0 und nicht interpoliert', () => {
    const r = parseFredCsv(FRED_WITH_GAPS, 'SP500', 'business-daily');
    expect(r.points).toHaveLength(3);
    expect(r.missing).toEqual(['2026-12-17', '2026-12-18']);
    expect(r.points.every((p) => Number.isFinite(p.v) && p.v > 0)).toBe(true);
  });
  it('falsche Reihe, HTML oder kaputtes Datum ist ein Fehler; nur Kopfzeile heißt „keine Werte"', () => {
    expect(() => parseFredCsv(sampleText('fred_SP500.csv'), 'NASDAQCOM', 'business-daily')).toThrow(/Kopfzeile/);
    expect(() => parseFredCsv('<html></html>', 'SP500', 'business-daily')).toThrow();
    expect(() => parseFredCsv('observation_date,SP500\n16.12.2026,1\n', 'SP500', 'business-daily')).toThrow(/Datum/);
    expect(parseFredCsv('observation_date,SP500\n', 'SP500', 'business-daily')).toEqual({ points: [], missing: [] });
    expect(parseFredCsv('DATE,SP500\n2026-12-16,1\n', 'SP500', 'business-daily').points).toHaveLength(1);
  });
  it('FRED-API: last_updated mit Zeitzone', () => {
    const info = parseFredInfo({ seriess: [{ id: 'SP500', observation_end: '2026-12-16', last_updated: '2026-12-16 19:11:03-06', title: 'S&P 500' }] });
    expect(info.lastUpdated).toBe(Date.parse('2026-12-17T01:11:03Z'));
    expect(() => parseFredInfo({ error_code: 400, error_message: 'Bad Request.  The value for variable api_key is not registered.' })).toThrow(/api_key/);
  });
});

describe('EZB und Frankfurter', () => {
  it('Referenzkurse aus der Probe, getrennt nach Währung', () => {
    const rows = parseEcbCsv(sampleText('ecb_exr.csv'));
    expect(rows).toHaveLength(4);
    expect(ecbPoints(rows, (r) => r.currency === 'USD', 'business-daily').points.map((p) => [p.period, p.v])).toEqual([['2026-12-16', 1.0704], ['2026-12-17', 1.0711]]);
    expect(ecbPoints(rows, (r) => r.currency === 'JPY', 'business-daily').points.at(-1)!.v).toBe(172.65);
  });
  it('HICP aus der Probe (Euroraum 2026-11: 3,7 %)', () => {
    const rows = parseEcbCsv(ecbHicpCsv());
    const anr = ecbPoints(rows, (r) => r.key.endsWith('.ANR') && r.refArea === 'U2', 'monthly');
    expect(anr.points).toEqual([{ t: Date.UTC(2026, 10, 1), v: 3.7, period: '2026-11' }]);
  });
  it('fehlende Spalten sind ein Fehler, leerer Wert fehlend', () => {
    expect(() => parseEcbCsv('A,B\n1,2\n')).toThrow(/Spalten/);
    const rows = parseEcbCsv('KEY,CURRENCY,TIME_PERIOD,OBS_VALUE\nEXR.D.USD.EUR.SP00.A,USD,2026-12-24,\n');
    expect(ecbPoints(rows, () => true, 'business-daily')).toEqual({ points: [], missing: ['2026-12-24'] });
  });
  it('Frankfurter: Probe „latest" und Zeitreihe; andere Basis ist ein Fehler', () => {
    expect(parseFrankfurter(sample('frankfurter_latest.json'), 'USD').points).toEqual([{ t: Date.UTC(2026, 11, 17), v: 1.0711, period: '2026-12-17' }]);
    const ts = parseFrankfurter({ amount: 1, base: 'EUR', start_date: '2026-12-15', end_date: '2026-12-17', rates: { '2026-12-16': { USD: 1.0704 }, '2026-12-17': { USD: 1.0711 } } }, 'USD');
    expect(ts.points.map((p) => p.v)).toEqual([1.0704, 1.0711]);
    expect(() => parseFrankfurter({ base: 'USD', date: '2026-12-17', rates: {} }, 'USD')).toThrow(/Basis/);
    expect(() => parseFrankfurter({ message: 'not found' }, 'USD')).toThrow(/not found/);
  });
});

describe('Eurostat (JSON-stat)', () => {
  it('Probe mit Dimensionen: Deutschland 2026-11 2,7 %, Euroraum 3,7 %', () => {
    const { byGeo, updated } = parseEurostat(eurostatFull());
    expect(byGeo.DE.points.map((p) => [p.period, p.v])).toEqual([['2026-10', 2.9], ['2026-11', 2.7]]);
    expect(byGeo.EA.points.map((p) => [p.period, p.v])).toEqual([['2026-10', 4.0], ['2026-11', 3.7]]);
    expect(updated).toBe(Date.parse('2026-12-17T11:00:00+0100'));
  });
  it('gekürzte Probe ohne Dimensionen ist unvollständig; fehlende Zelle ist fehlend', () => {
    expect(() => parseEurostat(sample('eurostat_hicp_minr.json'))).toThrow(/unvollständig/);
    const sparse = { ...eurostatFull(), value: { 0: 4.0, 1: 3.7, 3: 2.7 } };
    expect(parseEurostat(sparse).byGeo.DE).toEqual({ points: [{ t: Date.UTC(2026, 10, 1), v: 2.7, period: '2026-11' }], missing: ['2026-10'] });
    expect(() => parseEurostat({ error: [{ status: 400, label: 'Invalid geo' }] })).toThrow(/Invalid geo/);
  });
});

describe('Weltbank, IWF', () => {
  it('Weltbank-Probe: BIP Deutschland 2025 und 2024, Stand der Daten', () => {
    const r = parseWorldBank(sample('worldbank.json'));
    expect(r.rows.map((x) => [x.iso3, x.iso2, x.year])).toEqual([['DEU', 'DE', '2025'], ['DEU', 'DE', '2024']]);
    expect(r.rows[0].value).toBe(5050922925047.05);
    expect(r.lastUpdated).toBe(Date.UTC(2026, 10, 11));
    expect(r.pages).toBe(22);
  });
  it('Weltbank meldet Fehler mit HTTP 200; null-Daten sind „keine Treffer"', () => {
    expect(() => parseWorldBank([{ message: [{ id: '120', key: 'Invalid value', value: 'The provided parameter value is not valid' }] }])).toThrow(/not valid/);
    expect(parseWorldBank([{ page: 1, pages: 1, total: 0, lastupdated: '2026-11-11' }, null]).rows).toEqual([]);
  });
  it('IWF-Probe: Jahre ab dem Prognosejahr sind gekennzeichnet', () => {
    const r = parseImf(sample('imf_datamapper.json'), 'NGDP_RPCH', 'DEU', 2030);
    expect(r.points.map((p) => [p.period, p.v, !!p.projection])).toEqual([['2029', 0.9, false], ['2030', 0.7, true], ['2031', 0.6, true]]);
    expect(parseImf(sample('imf_datamapper.json'), 'NGDP_RPCH', 'FRA', 2026).points).toEqual([]);
    expect(() => parseImf({}, 'NGDP_RPCH', 'DEU', 2026)).toThrow(/values/);
  });
});

describe('Energy-Charts, SMARD, ENTSO-E', () => {
  it('Energy-Charts-Proben: Preis, Erzeugung, Ampel', () => {
    const p = parseEnergyChartsPrice(sample('energycharts_price.json'), SAMPLE_NOW);
    expect(p.points.map((x) => x.v)).toEqual([129.13, 126.99, 133.46]);
    expect(p.points[0]).toMatchObject({ t: 1797289200000, period: periodOfQuarter(1797289200000) });
    expect(p).toMatchObject({ unit: 'EUR / MWh', deprecated: false, license: expect.stringMatching(/CC BY 4\.0/) });
    const pw = parseEnergyChartsPower(sample('energycharts_public_power.json'));
    expect(Object.keys(pw.types)).toEqual(['Hydro pumped storage consumption', 'Cross border electricity trading']);
    expect(pw.types['Cross border electricity trading'][2]).toBe(-10331.7);
    const sig = parseEnergyChartsSignal(sample('energycharts_signal.json'));
    expect([sig.signal, sig.share[0], sig.substitute]).toEqual([[2, 2, 2], 86.8, false]);
  });
  it('fehlender Preis in der Vergangenheit ist fehlend, in der Zukunft noch nicht veröffentlicht', () => {
    const body = { unix_seconds: [100, 200, 4_000_000_000], price: [1, null, null], unit: 'EUR / MWh' };
    const r = parseEnergyChartsPrice(body, 300_000);
    expect(r.points).toHaveLength(1);
    expect(r.missing).toHaveLength(1);
    expect(() => parseEnergyChartsPrice({ unix_seconds: [1], price: [] })).toThrow(/price/);
  });
  it('SMARD-Proben (gekürzt gespeichert): Index aufsteigend, Viertelstundenpreise', () => {
    const idx = parseSmardIndex(smardIndex());
    expect(idx[0]).toBe(1538344800000);
    expect(idx.every((t, i) => i === 0 || t > idx[i - 1])).toBe(true);
    const s = parseSmardSeries(smardSeries(), 'quarterhour', SAMPLE_NOW);
    expect(s.points[0]).toMatchObject({ t: 1797202800000, v: 179.62 });
    expect(s.points.length).toBeGreaterThan(30);
    expect(s.missing).toEqual([]);
    const withNull = parseSmardSeries({ series: [[1000, 5], [2000, null], [9e12, null]] }, 'hour', 5000);
    expect([withNull.points.length, withNull.missing.length]).toEqual([1, 1]);
    expect(() => parseSmardSeries({ meta_data: {} }, 'hour')).toThrow(/series/);
  });
  it('ENTSO-E: A03 lässt gleiche Werte aus (Kodierung, keine Schätzung); „No matching data" ist leer', () => {
    const xml = `<?xml version="1.0"?><Publication_MarketDocument xmlns="urn:iec62325.351:tc57wg16:451-3:publicationdocument:7:3">
      <TimeSeries><curveType>A03</curveType><Period><timeInterval><start>2026-12-17T23:00Z</start><end>2026-12-18T01:00Z</end></timeInterval>
      <resolution>PT15M</resolution><Point><position>1</position><price.amount>100.5</price.amount></Point>
      <Point><position>4</position><price.amount>90</price.amount></Point></Period></TimeSeries></Publication_MarketDocument>`;
    const r = parseEntsoePrices(xml);
    expect(r.resolution).toBe('quarterhour');
    expect(r.points.map((p) => p.v)).toEqual([100.5, 100.5, 100.5, 90, 90, 90, 90, 90]);
    const ack = '<Acknowledgement_MarketDocument><Reason><code>999</code><text>No matching data found for Data item</text></Reason></Acknowledgement_MarketDocument>';
    expect(parseEntsoePrices(ack).points).toEqual([]);
    expect(() => parseEntsoePrices('<Acknowledgement_MarketDocument><Reason><code>401</code><text>Unauthorized</text></Reason></Acknowledgement_MarketDocument>')).toThrow(/Unauthorized/);
  });
  it('Twelve Data: Werte und Fehler mit HTTP 200', () => {
    const r = parseTwelveData({ meta: { symbol: 'EUR/USD' }, values: [{ datetime: '2026-12-17 15:00:00', close: '1.07110' }, { datetime: '2026-12-17 14:00:00', close: '1.07050' }], status: 'ok' });
    expect(r.points.map((p) => [p.period, p.v])).toEqual([['2026-12-17T14:00Z', 1.0705], ['2026-12-17T15:00Z', 1.0711]]);
    expect(() => parseTwelveData({ code: 429, message: 'You have run out of API credits', status: 'error' })).toThrow(ProviderStatusError);
  });
});

/** Viertelstunde der Probe als Zeitraum (UTC) */
function periodOfQuarter(t: number) {
  return `${new Date(t).toISOString().slice(0, 16)}Z`;
}

describe('Weltbank Pink Sheet', () => {
  it('Link aus der Seite; ohne Link Fehler', () => {
    expect(parsePinkSheetLink(PINK_PAGE)).toBe('https://thedocs.worldbank.org/en/doc/74e8be41ceb20fa0da750cda2f6b9e4e-0050012026/related/CMO-Historical-Data-Monthly.xlsx');
    expect(() => parsePinkSheetLink('<html><body>Commodity Markets</body></html>')).toThrow(/nicht gefunden/);
  });
  it('Monatsreihen nach Spaltennamen, Einheit, Stand und Lücke „…" (erfundene Testwerte)', async () => {
    const sheet = parsePinkSheet(await unzip(await pinkSheetXlsx({ goldGapAt: 5 })));
    expect(sheet.updated).toBe(Date.UTC(2026, 11, 2));
    expect(sheet.periods[0]).toBe('2025-11');
    expect(sheet.periods.at(-1)).toBe('2026-11');
    const gold = pinkSheetSeries(sheet, { exact: 'Gold' });
    expect(gold.unit).toBe('($/troy oz)');
    expect(gold.points).toHaveLength(12);
    expect(gold.missing).toEqual(['2026-04']);
    expect(pinkSheetSeries(sheet, { prefix: 'Iron ore' }).column).toBe('Iron ore, cfr spot');
    expect(pinkSheetSeries(sheet, { exact: 'Natural gas, Europe' }).points[0].v).toBe(10);
    expect(() => pinkSheetSeries(sheet, { exact: 'Platinum' })).toThrow(/fehlt/);
  });
  it('ohne Spalte „Gold" oder ohne Blatt „Monthly Prices" ein Fehler', async () => {
    expect(() => parsePinkSheet([])).toThrow(/Arbeitsmappe/);
    const files = await unzip(await pinkSheetXlsx({ withoutGold: true }));
    expect(() => parsePinkSheet(files)).toThrow(/Gold/);
  });
});

describe('IODA, Cloudflare Radar', () => {
  it('IODA-Proben: Ereignisse je Land mit Beginn und Ende, Zusammenfassung', () => {
    const ev = parseIodaEvents(sample('ioda_events.json'));
    expect(ev.map((e) => [e.country, e.datasource])).toEqual([['BW', 'bgp'], ['PF', 'ping-slash24']]);
    expect(ev[0]).toMatchObject({ name: 'Botswana', start: 1796328000000, end: (1796328000 + 1213200) * 1000 });
    expect(parseIodaSummary(sample('ioda_summary.json')).map((s) => [s.country, s.events])).toEqual([['TN', 2], ['PF', 1]]);
    expect(parseIodaEvents({ ...sample('ioda_events.json'), data: [] })).toEqual([]);
    expect(() => parseIodaEvents({ ...sample('ioda_events.json'), error: 'Invalid parameter' })).toThrow(/Invalid/);
    expect(() => parseIodaEvents(sample('ioda_summary.json'))).toThrow(/Antworttyp/);
  });
  it('Cloudflare: Ausfälle je Land; success=false ist ein Fehler', () => {
    const body = { success: true, errors: [], result: { annotations: [{ id: 'a1', startDate: '2026-12-16T10:00:00Z', endDate: null, locations: ['IR'], description: 'Test', outage: { outageCause: 'GOVERNMENT_DIRECTED', outageType: 'NATIONWIDE' }, asns: [] }] } };
    expect(parseRadarOutages(body)).toEqual([{ id: 'a1', countries: ['IR'], start: Date.parse('2026-12-16T10:00:00Z'), end: null, description: 'Test', cause: 'GOVERNMENT_DIRECTED', type: 'NATIONWIDE', url: null, asns: [] }]);
    expect(() => parseRadarOutages({ success: false, errors: [{ code: 9106, message: 'Missing X-Auth-Key' }] })).toThrow(/X-Auth-Key/);
  });
});

describe('UN Comtrade, PortWatch, WRI', () => {
  it('Comtrade-Probe (gekürzt): Weltsumme je Jahr; Partner ohne Welt', () => {
    const { body, row } = comtradeRow();
    expect(body.count).toBe(230);
    expect(parseComtradeTotals({ ...body, data: [row] }, 'X').points).toEqual([{ t: Date.UTC(2023, 0, 1), v: 1_500_000_000_000, period: '2023' }]);
    expect(parseComtradeTotals({ ...body, data: [row] }, 'M').points).toEqual([]);
    const partners = parseComtradePartners({ data: [row, { ...row, partnerCode: 251, partnerDesc: 'France', primaryValue: 2e11 }, { ...row, partnerCode: 842, partnerDesc: 'USA', primaryValue: 3e11 }] }, 'X');
    expect(partners.map((p) => p.code)).toEqual([842, 251]);
    expect(() => parseComtradeTotals({ error: 'Invalid reporterCode' }, 'X')).toThrow(/Invalid/);
  });
  it('PortWatch-Proben: Engpässe und Tageswerte; ArcGIS-Fehler mit HTTP 200', () => {
    expect(parseChokepoints(sample('portwatch_chdb.json')).list.map((c) => [c.portId, c.name])).toEqual([['chokepoint1', 'Suez Canal'], ['chokepoint2', 'Panama Canal']]);
    const d = parseChokepointDays(sample('portwatch_dc.json'));
    expect(d.days.map((x) => [x.date, x.portId, x.nTotal])).toEqual([['2026-12-13', 'chokepoint1', 37], ['2026-12-13', 'chokepoint2', 27]]);
    expect(d.more).toBe(true);
    expect(() => parseChokepointDays({ error: { code: 400, message: 'Invalid query' } })).toThrow(/Invalid query/);
    const days = [{ ...d.days[0], date: '2026-12-10' }, d.days[0]];
    expect(chokepointPoints(days, 'chokepoint1')).toMatchObject({ missing: ['2026-12-11', '2026-12-12'] });
  });
  it('WRI: nur Summen je Land', () => {
    const csv = 'country,country_long,name,gppd_idnr,capacity_mw,latitude,longitude,primary_fuel,year_of_capacity_data\nDEU,Germany,A,X1,100,52,10,Coal,2019\nDEU,Germany,B,X2,50,51,9,Wind,2018\nFRA,France,C,X3,abc,48,2,Gas,\n';
    const r = parsePowerPlants(csv);
    expect(r).toEqual([{ iso3: 'DEU', name: 'Germany', plants: 2, capacityMw: 150, byFuel: { Coal: 100, Wind: 50 }, dataYear: 2019 }]);
    expect(JSON.stringify(r)).not.toMatch(/latitude|X1/);
    expect(() => parsePowerPlants('a,b\n1,2\n')).toThrow(/Spalten/);
  });
});
