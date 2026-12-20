/**
 * Katalog aller Reihen aus Anforderung 27 mit Quelle, Lizenz, Frequenz, Nennverzögerung und Verfügbarkeit.
 * Grundlage: Bericht D (`docs/research/D-economy-registry.md`) und die Proben. Was ohne freie, geprüfte Quelle ist, steht mit
 * Grund als `unavailable` (Entscheidung 1 des Nutzers: kein Yahoo; DAX nicht verfügbar; Gold und Silber monatlich von der Weltbank).
 */
import type { Bi } from '@/core/types';
import type { SeriesDef, SeriesGroup } from './types';

const FRED_ATTR = 'Quelle: FRED, Federal Reserve Bank of St. Louis';
const FRED_LICENSE = 'FRED-Nutzungsbedingungen';
const WB_ATTR = 'World Bank Commodity Price Data (The Pink Sheet), CC BY 4.0';
const ECB_ATTR = 'Quelle: Europäische Zentralbank';

const FRED_DAILY: Bi = { de: 'Tageswerte an Handelstagen, bei FRED am folgenden Werktag', en: 'Daily values on trading days, at FRED on the next business day' };
const POINTS: Bi = { de: 'Punkte', en: 'points' };

/** DAX und Euro Stoxx: Begründung nach Entscheidung 1 und Bericht D */
const NO_EUROPEAN_INDEX: Bi = {
  de: 'Nicht verfügbar: Für europäische Aktienindizes gibt es keine freie, offizielle Quelle ohne Schlüssel. Die Bundesbank-API ist für Programme gesperrt (Enodia-Prüfung), Stooq zeigt eine JavaScript-Prüfung, LBMA und Börsendaten sind lizenzpflichtig, und die Gratisstufe von Twelve Data enthält keine Indizes. Yahoo liefert die Kurse nur inoffiziell und verbietet automatischen Abruf; nach Entscheidung des Nutzers wird es nicht verwendet.',
  en: 'Not available: there is no free, official keyless source for European stock indices. The Bundesbank API is blocked for programs (Enodia check), Stooq shows a JavaScript check, exchange data is licensed, and the Twelve Data free tier has no indices. Yahoo only provides the prices unofficially and forbids automated access; per user decision it is not used.',
};

const fx = (cur: string, de: string, en: string, decimals: number, verification: SeriesDef['verification']): SeriesDef => ({
  id: `fx-eur-${cur.toLowerCase()}`, name: { de: `Euro in ${de} (EUR/${cur})`, en: `Euro in ${en} (EUR/${cur})` }, group: 'fx', unit: cur,
  frequency: 'business-daily', decimals,
  delay: { de: 'Referenzkurs des Tages, veröffentlicht gegen 16 Uhr MEZ; keine Werte an Wochenenden und TARGET-Feiertagen', en: 'Reference rate of the day, published around 16:00 CET; none on weekends and TARGET holidays' },
  updates: { de: 'werktäglich (TARGET-Geschäftstage)', en: 'every TARGET business day' },
  availability: 'ok', sources: ['ecb-data', 'frankfurter'], license: 'Freie Weiterverwendung mit Quellenangabe (EZB)', attribution: `${ECB_ATTR} (Referenzkurse)`,
  verification, note: { de: 'Referenzkurse dienen nur der Information, keine Handelskurse (EZB).', en: 'Reference rates are for information only, not trading rates (ECB).' },
});

export const SERIES: readonly SeriesDef[] = [
  /* ── Aktienindizes ── */
  {
    id: 'sp500', name: { de: 'S&P 500', en: 'S&P 500' }, group: 'indices', unit: 'pts', unitLabel: POINTS, frequency: 'business-daily', decimals: 2,
    delay: { de: 'Tagesschluss, 1 Handelstag verzögert (Probe vom 17.12.: letzter Wert 16.12.)', en: 'Daily close, 1 trading day delayed (sample of 17 Dec: last value 16 Dec)' },
    updates: FRED_DAILY, availability: 'ok', sources: ['fred'], license: `${FRED_LICENSE}; © S&P Dow Jones Indices LLC, nur persönlich und nichtkommerziell`,
    attribution: `${FRED_ATTR}; S&P Dow Jones Indices LLC`, verification: 'sample',
    historyNote: { de: 'FRED führt den S&P 500 nur für die letzten 10 Jahre.', en: 'FRED only carries the last 10 years of the S&P 500.' },
  },
  {
    id: 'nasdaq', name: { de: 'NASDAQ Composite', en: 'NASDAQ Composite' }, group: 'indices', unit: 'pts', unitLabel: POINTS, frequency: 'business-daily', decimals: 2,
    delay: { de: 'Tagesschluss, 1 Handelstag verzögert', en: 'Daily close, 1 trading day delayed' },
    updates: FRED_DAILY, availability: 'ok', sources: ['fred'], license: `${FRED_LICENSE}; © Nasdaq, Inc., nur persönlich und nichtkommerziell`,
    attribution: `${FRED_ATTR}; Nasdaq, Inc.`, verification: 'report',
  },
  {
    id: 'djia', name: { de: 'Dow Jones Industrial Average', en: 'Dow Jones Industrial Average' }, group: 'indices', unit: 'pts', unitLabel: POINTS, frequency: 'business-daily', decimals: 2,
    delay: { de: 'Tagesschluss, 1 Handelstag verzögert (wie S&P 500 bei FRED)', en: 'Daily close, 1 trading day delayed (like the S&P 500 at FRED)' },
    updates: FRED_DAILY, availability: 'ok', sources: ['fred'], license: `${FRED_LICENSE}; © S&P Dow Jones Indices LLC, nur persönlich und nichtkommerziell`,
    attribution: `${FRED_ATTR}; S&P Dow Jones Indices LLC`, verification: 'doc',
    historyNote: { de: 'FRED führt den Dow Jones nur für die letzten 10 Jahre.', en: 'FRED only carries the last 10 years of the Dow Jones.' },
  },
  {
    id: 'nikkei225', name: { de: 'Nikkei 225', en: 'Nikkei 225' }, group: 'indices', unit: 'pts', unitLabel: POINTS, frequency: 'business-daily', decimals: 2,
    delay: { de: 'Tagesschluss in Tokio, bei FRED etwa 1 Handelstag verzögert', en: 'Daily close in Tokyo, at FRED about 1 trading day delayed' },
    updates: FRED_DAILY, availability: 'ok', sources: ['fred'], license: `${FRED_LICENSE}; © Nikkei Inc., nur persönlich und nichtkommerziell`,
    attribution: `${FRED_ATTR}; Nikkei Inc.`, verification: 'doc',
  },
  {
    id: 'dax', name: { de: 'DAX', en: 'DAX' }, group: 'indices', unit: 'pts', unitLabel: POINTS, frequency: 'business-daily', decimals: 2,
    delay: { de: 'nicht verfügbar', en: 'not available' }, updates: { de: 'nicht verfügbar', en: 'not available' },
    availability: 'unavailable', reason: NO_EUROPEAN_INDEX, sources: [], license: '–', attribution: '–', verification: 'report',
  },
  {
    id: 'eurostoxx50', name: { de: 'Euro Stoxx 50', en: 'Euro Stoxx 50' }, group: 'indices', unit: 'pts', unitLabel: POINTS, frequency: 'business-daily', decimals: 2,
    delay: { de: 'nicht verfügbar', en: 'not available' }, updates: { de: 'nicht verfügbar', en: 'not available' },
    availability: 'unavailable', reason: NO_EUROPEAN_INDEX, sources: [], license: '–', attribution: '–', verification: 'report',
  },

  /* ── Wechselkurse ── */
  fx('USD', 'US-Dollar', 'US dollars', 4, 'sample'),
  fx('GBP', 'Britischen Pfund', 'pounds sterling', 4, 'doc'),
  fx('CHF', 'Schweizer Franken', 'Swiss francs', 4, 'doc'),
  fx('JPY', 'Yen', 'yen', 2, 'sample'),
  fx('CNY', 'Renminbi', 'renminbi', 4, 'doc'),
  {
    id: 'fx-eur-usd-hourly', name: { de: 'EUR/USD stündlich', en: 'EUR/USD hourly' }, group: 'fx', unit: 'USD', frequency: 'hour', decimals: 5,
    delay: { de: 'Stundenwerte laut Twelve Data; Verzögerung der Gratisstufe nicht geprüft', en: 'Hourly values per Twelve Data; free-tier delay not verified' },
    updates: { de: 'stündlich, nur mit eigenem Schlüssel', en: 'hourly, own key only' }, availability: 'key',
    reason: { de: 'Nur mit eigenem kostenlosem Schlüssel von Twelve Data (als „twelvedata" hinterlegen); ohne Schlüssel gibt es nur die täglichen EZB-Referenzkurse.', en: 'Only with your own free Twelve Data key (store as "twelvedata"); without a key only the daily ECB reference rates are available.' },
    sources: ['twelvedata'], license: 'Nutzungsbedingungen von Twelve Data', attribution: 'Daten: Twelve Data', verification: 'doc',
  },

  /* ── Edelmetalle (Entscheidung 1: monatlich, Weltbank) ── */
  {
    id: 'gold', name: { de: 'Gold (Monatsdurchschnitt)', en: 'Gold (monthly average)' }, group: 'precious-metals', unit: 'USD/troy oz', frequency: 'monthly', decimals: 2,
    delay: { de: 'Monatsdurchschnitt, veröffentlicht Anfang des Folgemonats (etwa 2 Werktage nach Monatsende); keine Tageskurse', en: 'Monthly average, published early in the following month (about 2 business days after month end); no daily prices' },
    updates: { de: 'monatlich (Pink Sheet der Weltbank)', en: 'monthly (World Bank Pink Sheet)' }, availability: 'ok', sources: ['worldbank-commodities'],
    license: 'CC BY 4.0', attribution: WB_ATTR, verification: 'doc',
    note: { de: 'Tageskurse gibt es ohne Schlüssel nur inoffiziell (Yahoo); nach Entscheidung des Nutzers monatlich von der Weltbank. Tabellenaufbau der Excel-Datei nicht als Probe vorhanden.', en: 'Daily prices are only available unofficially without a key (Yahoo); per user decision monthly from the World Bank. The Excel layout is not available as a sample.' },
  },
  {
    id: 'silver', name: { de: 'Silber (Monatsdurchschnitt)', en: 'Silver (monthly average)' }, group: 'precious-metals', unit: 'USD/troy oz', frequency: 'monthly', decimals: 2,
    delay: { de: 'Monatsdurchschnitt, veröffentlicht Anfang des Folgemonats (etwa 2 Werktage nach Monatsende); keine Tageskurse', en: 'Monthly average, published early in the following month (about 2 business days after month end); no daily prices' },
    updates: { de: 'monatlich (Pink Sheet der Weltbank)', en: 'monthly (World Bank Pink Sheet)' }, availability: 'ok', sources: ['worldbank-commodities'],
    license: 'CC BY 4.0', attribution: WB_ATTR, verification: 'doc',
    note: { de: 'Wie Gold: monatlich nach Entscheidung des Nutzers.', en: 'Like gold: monthly per user decision.' },
  },

  /* ── Öl und Gas ── */
  {
    id: 'brent', name: { de: 'Rohöl Brent', en: 'Brent crude oil' }, group: 'oil-gas', unit: 'USD/Barrel', frequency: 'business-daily', decimals: 2,
    delay: { de: 'Spotpreis (EIA), etwa 2 Tage verzögert (Probe vom 17.12.: letzter Wert 15.12.)', en: 'Spot price (EIA), about 2 days delayed (sample of 17 Dec: last value 15 Dec)' },
    updates: { de: 'werktäglich (EIA über FRED)', en: 'every business day (EIA via FRED)' }, availability: 'ok', sources: ['fred'],
    license: `${FRED_LICENSE}; Daten der U.S. Energy Information Administration (gemeinfrei)`, attribution: `${FRED_ATTR}; U.S. EIA`, verification: 'sample',
  },
  {
    id: 'wti', name: { de: 'Rohöl WTI', en: 'WTI crude oil' }, group: 'oil-gas', unit: 'USD/Barrel', frequency: 'business-daily', decimals: 2,
    delay: { de: 'Spotpreis Cushing (EIA), etwa 2 Tage verzögert', en: 'Cushing spot price (EIA), about 2 days delayed' },
    updates: { de: 'werktäglich (EIA über FRED)', en: 'every business day (EIA via FRED)' }, availability: 'ok', sources: ['fred'],
    license: `${FRED_LICENSE}; Daten der U.S. Energy Information Administration (gemeinfrei)`, attribution: `${FRED_ATTR}; U.S. EIA`, verification: 'report',
  },
  {
    id: 'gas-henry-hub', name: { de: 'Erdgas Henry Hub (USA)', en: 'Natural gas Henry Hub (US)' }, group: 'oil-gas', unit: 'USD/MMBtu', frequency: 'business-daily', decimals: 2,
    delay: { de: 'Spotpreis (EIA), etwa 2 Tage verzögert', en: 'Spot price (EIA), about 2 days delayed' },
    updates: { de: 'werktäglich (EIA über FRED)', en: 'every business day (EIA via FRED)' }, availability: 'ok', sources: ['fred'],
    license: `${FRED_LICENSE}; Daten der U.S. Energy Information Administration (gemeinfrei)`, attribution: `${FRED_ATTR}; U.S. EIA`, verification: 'report',
  },
  {
    id: 'gas-europe', name: { de: 'Erdgas Europa (Monatsdurchschnitt)', en: 'Natural gas Europe (monthly average)' }, group: 'oil-gas', unit: 'USD/MMBtu', frequency: 'monthly', decimals: 2,
    delay: { de: 'Monatsdurchschnitt, veröffentlicht Anfang des Folgemonats', en: 'Monthly average, published early in the following month' },
    updates: { de: 'monatlich (Pink Sheet der Weltbank)', en: 'monthly (World Bank Pink Sheet)' }, availability: 'ok', sources: ['worldbank-commodities'],
    license: 'CC BY 4.0', attribution: WB_ATTR, verification: 'doc',
    note: { de: 'Europäischer Großhandelspreis laut Weltbank (Spalte „Natural gas, Europe"); einen freien Tageswert für TTF gibt es ohne Schlüssel nicht.', en: 'European wholesale price per World Bank (column "Natural gas, Europe"); no free keyless daily TTF value exists.' },
  },

  /* ── Strom ── */
  {
    id: 'power-de', name: { de: 'Strompreis Day-Ahead Deutschland/Luxemburg', en: 'Day-ahead power price Germany/Luxembourg' }, group: 'power', unit: 'EUR/MWh', frequency: 'quarterhour', decimals: 2,
    delay: { de: 'Ergebnis der Day-Ahead-Auktion: Preise für den Folgetag ab etwa 13 Uhr MEZ, Viertelstundenwerte; enthält deshalb Werte für morgen', en: 'Day-ahead auction result: prices for the next day from about 13:00 CET, quarter-hour values; therefore includes values for tomorrow' },
    updates: { de: 'täglich nach der Auktion; Energy-Charts nahezu sofort, SMARD einige Stunden später', en: 'daily after the auction; Energy-Charts almost immediately, SMARD a few hours later' },
    availability: 'ok', sources: ['energy-charts', 'smard', 'entsoe'], license: 'CC BY 4.0', attribution: 'Bundesnetzagentur | SMARD.de; Energy-Charts (Fraunhofer ISE), CC BY 4.0',
    verification: 'sample',
    note: { de: 'Bis 1 Woche Viertelstundenwerte von Energy-Charts, darüber SMARD in gröberer Auflösung (Stunde, Tag, Woche, Monat). ENTSO-E springt nur mit eigenem Schlüssel ein.', en: 'Up to 1 week quarter-hour values from Energy-Charts, beyond that SMARD at a coarser resolution (hour, day, week, month). ENTSO-E only steps in with your own key.' },
  },

  /* ── Industriemetalle ── */
  {
    id: 'copper', name: { de: 'Kupfer (Monatsdurchschnitt)', en: 'Copper (monthly average)' }, group: 'industrial-metals', unit: 'USD/t', frequency: 'monthly', decimals: 0,
    delay: { de: 'Monatsdurchschnitt (IWF), etwa 6 Wochen verzögert (Probe vom 17.12.: letzter Wert Oktober)', en: 'Monthly average (IMF), about 6 weeks delayed (sample of 17 Dec: last value October)' },
    updates: { de: 'monatlich (IWF-Rohstoffpreise über FRED)', en: 'monthly (IMF commodity prices via FRED)' }, availability: 'ok', sources: ['fred'],
    license: `${FRED_LICENSE}; Daten des IWF (Primary Commodity Prices)`, attribution: `${FRED_ATTR}; IMF Primary Commodity Prices`, verification: 'sample',
  },
  {
    id: 'aluminium', name: { de: 'Aluminium (Monatsdurchschnitt)', en: 'Aluminium (monthly average)' }, group: 'industrial-metals', unit: 'USD/t', frequency: 'monthly', decimals: 0,
    delay: { de: 'Monatsdurchschnitt (IWF), etwa 6 Wochen verzögert', en: 'Monthly average (IMF), about 6 weeks delayed' },
    updates: { de: 'monatlich (IWF-Rohstoffpreise über FRED)', en: 'monthly (IMF commodity prices via FRED)' }, availability: 'ok', sources: ['fred'],
    license: `${FRED_LICENSE}; Daten des IWF (Primary Commodity Prices)`, attribution: `${FRED_ATTR}; IMF Primary Commodity Prices`, verification: 'report',
  },
  {
    id: 'iron-ore', name: { de: 'Eisenerz (Monatsdurchschnitt)', en: 'Iron ore (monthly average)' }, group: 'steel', unit: 'USD/dmtu', frequency: 'monthly', decimals: 2,
    delay: { de: 'Monatsdurchschnitt, veröffentlicht Anfang des Folgemonats', en: 'Monthly average, published early in the following month' },
    updates: { de: 'monatlich (Pink Sheet der Weltbank)', en: 'monthly (World Bank Pink Sheet)' }, availability: 'ok', sources: ['worldbank-commodities'],
    license: 'CC BY 4.0', attribution: WB_ATTR, verification: 'doc',
    note: { de: 'Rohstoff der Stahlerzeugung (Spalte „Iron ore, cfr spot"); die Einheit kommt aus der Datei.', en: 'Raw material of steelmaking (column "Iron ore, cfr spot"); the unit is taken from the file.' },
  },
  {
    id: 'steel-ppi-us', name: { de: 'Erzeugerpreisindex Eisen und Stahl (USA)', en: 'Producer price index iron and steel (US)' }, group: 'steel', unit: 'Index 1982=100', frequency: 'monthly', decimals: 1,
    delay: { de: 'Monatswert (BLS), etwa 2 bis 6 Wochen verzögert (Probe vom 17.12.: letzter Wert November); vorläufige Werte werden später revidiert', en: 'Monthly value (BLS), about 2 to 6 weeks delayed (sample of 17 Dec: last value November); preliminary values are revised later' },
    updates: { de: 'monatlich (U.S. Bureau of Labor Statistics über FRED)', en: 'monthly (U.S. Bureau of Labor Statistics via FRED)' }, availability: 'ok', sources: ['fred'],
    license: `${FRED_LICENSE}; Daten des U.S. Bureau of Labor Statistics (gemeinfrei)`, attribution: `${FRED_ATTR}; U.S. BLS (WPU101)`, verification: 'sample',
    note: { de: 'Stahlpreisentwicklung als US-Erzeugerpreisindex; einen freien europäischen Stahlpreis ohne Schlüssel gibt es laut Bericht D nicht.', en: 'Steel price trend as the US producer price index; per report D there is no free keyless European steel price.' },
  },

  /* ── Inflation ── */
  {
    id: 'hicp-de', name: { de: 'Inflation Deutschland (HICP, Jahresrate)', en: 'Inflation Germany (HICP, annual rate)' }, group: 'inflation', unit: '%', frequency: 'monthly', decimals: 1, rate: true,
    delay: { de: 'Monatswert etwa zweieinhalb Wochen nach Monatsende (Novemberwert am 17.12.2026)', en: 'Monthly value about two and a half weeks after month end (November value on 17 Dec 2026)' },
    updates: { de: 'monatlich (Eurostat; EZB als Ersatz)', en: 'monthly (Eurostat; ECB as fallback)' }, availability: 'ok', sources: ['eurostat', 'ecb-data'],
    license: 'CC BY 4.0 (Eurostat); EZB: Weiterverwendung mit Quellenangabe', attribution: 'Quelle: Eurostat (prc_hicp_minr); Ersatz: EZB (HICP)', verification: 'sample',
    note: { de: 'Harmonisierter Verbraucherpreisindex nach ECOICOP 2 (seit 2026); kann vom nationalen VPI abweichen.', en: 'Harmonised index of consumer prices under ECOICOP 2 (since 2026); may differ from the national CPI.' },
  },
  {
    id: 'hicp-ea', name: { de: 'Inflation Euroraum (HICP, Jahresrate)', en: 'Inflation euro area (HICP, annual rate)' }, group: 'inflation', unit: '%', frequency: 'monthly', decimals: 1, rate: true,
    delay: { de: 'Monatswert etwa zweieinhalb Wochen nach Monatsende; Schnellschätzungen sind nicht enthalten', en: 'Monthly value about two and a half weeks after month end; flash estimates are not included' },
    updates: { de: 'monatlich (Eurostat; EZB als Ersatz)', en: 'monthly (Eurostat; ECB as fallback)' }, availability: 'ok', sources: ['eurostat', 'ecb-data'],
    license: 'CC BY 4.0 (Eurostat); EZB: Weiterverwendung mit Quellenangabe', attribution: 'Quelle: Eurostat (prc_hicp_minr); Ersatz: EZB (HICP)', verification: 'sample',
  },

  /* ── Handel ── */
  {
    id: 'trade-de-exports', name: { de: 'Warenausfuhr Deutschland', en: 'Goods exports Germany' }, group: 'trade', unit: 'USD', frequency: 'annual', decimals: 0,
    delay: { de: 'Jahreswert nach Meldung Deutschlands an die UN, meist 1 bis 2 Jahre verzögert', en: 'Annual value as reported by Germany to the UN, usually 1 to 2 years delayed' },
    updates: { de: 'jährlich (UN Comtrade, öffentliche Vorschau)', en: 'annually (UN Comtrade, public preview)' }, availability: 'ok', sources: ['comtrade-preview'],
    license: 'UN-Comtrade-Nutzungsbedingungen', attribution: 'Quelle: UN Comtrade Database', verification: 'report',
    historyNote: { de: 'Die Vorschau nimmt höchstens 12 Jahre je Abruf; „Max" zeigt deshalb 12 Jahre.', en: 'The preview takes at most 12 years per request; "Max" therefore shows 12 years.' },
  },
  {
    id: 'trade-de-imports', name: { de: 'Wareneinfuhr Deutschland', en: 'Goods imports Germany' }, group: 'trade', unit: 'USD', frequency: 'annual', decimals: 0,
    delay: { de: 'Jahreswert nach Meldung Deutschlands an die UN, meist 1 bis 2 Jahre verzögert', en: 'Annual value as reported by Germany to the UN, usually 1 to 2 years delayed' },
    updates: { de: 'jährlich (UN Comtrade, öffentliche Vorschau)', en: 'annually (UN Comtrade, public preview)' }, availability: 'ok', sources: ['comtrade-preview'],
    license: 'UN-Comtrade-Nutzungsbedingungen', attribution: 'Quelle: UN Comtrade Database', verification: 'doc',
    historyNote: { de: 'Die Vorschau nimmt höchstens 12 Jahre je Abruf; „Max" zeigt deshalb 12 Jahre.', en: 'The preview takes at most 12 years per request; "Max" therefore shows 12 years.' },
  },
  {
    id: 'transits-suez', name: { de: 'Durchfahrten Suezkanal', en: 'Transits Suez Canal' }, group: 'trade', unit: 'ships/day', unitLabel: { de: 'Schiffe/Tag', en: 'ships/day' }, frequency: 'daily', decimals: 0,
    delay: { de: 'Tageswert aus AIS, etwa 4 Tage verzögert (Probe vom 17.12.: letzter Tag 13.12.)', en: 'Daily value from AIS, about 4 days delayed (sample of 17 Dec: last day 13 Dec)' },
    updates: { de: 'wöchentlich (IMF PortWatch)', en: 'weekly (IMF PortWatch)' }, availability: 'ok', sources: ['imf-portwatch'],
    license: 'CC BY 4.0 (PortWatch-Bedingungen)', attribution: 'IMF PortWatch (portwatch.imf.org), University of Oxford', verification: 'sample',
    note: { de: 'Zahl der Durchfahrten von Handelsschiffen nach AIS (Kennung chokepoint1); Daten ab 2019.', en: 'Number of merchant ship transits from AIS (id chokepoint1); data from 2019.' },
  },
  {
    id: 'transits-panama', name: { de: 'Durchfahrten Panamakanal', en: 'Transits Panama Canal' }, group: 'trade', unit: 'ships/day', unitLabel: { de: 'Schiffe/Tag', en: 'ships/day' }, frequency: 'daily', decimals: 0,
    delay: { de: 'Tageswert aus AIS, etwa 4 Tage verzögert (Probe vom 17.12.: letzter Tag 13.12.)', en: 'Daily value from AIS, about 4 days delayed (sample of 17 Dec: last day 13 Dec)' },
    updates: { de: 'wöchentlich (IMF PortWatch)', en: 'weekly (IMF PortWatch)' }, availability: 'ok', sources: ['imf-portwatch'],
    license: 'CC BY 4.0 (PortWatch-Bedingungen)', attribution: 'IMF PortWatch (portwatch.imf.org), University of Oxford', verification: 'sample',
    note: { de: 'Zahl der Durchfahrten von Handelsschiffen nach AIS (Kennung chokepoint2); Daten ab 2019.', en: 'Number of merchant ship transits from AIS (id chokepoint2); data from 2019.' },
  },

  /* ── Gesamtwirtschaft ── */
  {
    id: 'gdp-de', name: { de: 'Bruttoinlandsprodukt Deutschland', en: 'Gross domestic product Germany' }, group: 'macro', unit: 'USD', frequency: 'annual', decimals: 0,
    delay: { de: 'Jahreswert, im Lauf des Folgejahres (Probe: Stand 11.11.2026, letzter Wert 2025)', en: 'Annual value, during the following year (sample: updated 11 Nov 2026, latest value 2025)' },
    updates: { de: 'mehrmals im Jahr (Weltbank, World Development Indicators)', en: 'several times a year (World Bank, World Development Indicators)' }, availability: 'ok', sources: ['worldbank'],
    license: 'CC BY 4.0', attribution: 'Quelle: Weltbank, World Development Indicators (NY.GDP.MKTP.CD)', verification: 'sample',
    note: { de: 'In laufenden US-Dollar; Wechselkursschwankungen verändern den Wert.', en: 'In current US dollars; exchange rate swings change the value.' },
  },
  {
    id: 'gdp-growth-de', name: { de: 'Reales BIP-Wachstum Deutschland (mit Prognose)', en: 'Real GDP growth Germany (with projections)' }, group: 'macro', unit: '%', frequency: 'annual', decimals: 1, rate: true,
    delay: { de: 'Jahreswert aus dem World Economic Outlook (April und Oktober); Jahre ab dem laufenden sind Prognosen des IWF', en: 'Annual value from the World Economic Outlook (April and October); years from the current one on are IMF projections' },
    updates: { de: 'zweimal im Jahr (IWF)', en: 'twice a year (IMF)' }, availability: 'ok', sources: ['imf-datamapper'],
    license: 'IWF-Nutzungsbedingungen', attribution: 'Quelle: IWF, World Economic Outlook (NGDP_RPCH)', verification: 'sample',
    note: { de: 'Prognosewerte sind als solche gekennzeichnet; auch das Vorjahr kann noch eine Schätzung des IWF sein.', en: 'Projections are marked as such; the previous year may still be an IMF estimate too.' },
  },
];

export const GROUPS: readonly { id: SeriesGroup; name: Bi }[] = [
  { id: 'indices', name: { de: 'Aktienindizes', en: 'Stock indices' } },
  { id: 'fx', name: { de: 'Wechselkurse', en: 'Exchange rates' } },
  { id: 'precious-metals', name: { de: 'Edelmetalle', en: 'Precious metals' } },
  { id: 'oil-gas', name: { de: 'Öl und Gas', en: 'Oil and gas' } },
  { id: 'power', name: { de: 'Strom', en: 'Power' } },
  { id: 'industrial-metals', name: { de: 'Industriemetalle', en: 'Industrial metals' } },
  { id: 'steel', name: { de: 'Stahl', en: 'Steel' } },
  { id: 'inflation', name: { de: 'Inflation', en: 'Inflation' } },
  { id: 'trade', name: { de: 'Handel', en: 'Trade' } },
  { id: 'macro', name: { de: 'Gesamtwirtschaft', en: 'Macroeconomy' } },
];

const byId = new Map(SERIES.map((s) => [s.id, s]));
export const seriesDef = (id: string): SeriesDef | null => byId.get(id) ?? null;

/** Wirtschaftsnachrichten kommen aus dem Nachrichtenmodul (Kategorie „economy"); hier wird nichts abgerufen */
export const ECONOMY_NEWS_CATEGORY = 'economy';
