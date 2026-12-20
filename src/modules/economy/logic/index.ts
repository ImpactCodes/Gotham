/**
 * Öffentliche Logik des Wirtschaftsmoduls (Anforderung 27) für U10. Komponenten importieren nur von hier.
 *
 *   const r = await series('brent', '1Y');           // Werte, Quelle, tatsächliche Verzögerung, Veränderung mit Vergleichsperiode
 *   const view = useSeries('hicp-de', '5Y');           // Hook: status 'loading' | 'ok' | 'empty' | 'unavailable' | 'missing_secret' | 'error'
 *   rangesFor('gold');                                 // ['1Y', '5Y', 'MAX']: nur Zeiträume, die die Frequenz hergibt
 *   catalog();                                         // alle Reihen mit Zeiträumen und aktueller Verfügbarkeit
 *   useEconomyNews(30);                                // Wirtschaftsnachrichten aus dem Nachrichtenmodul (Kategorie „economy")
 *
 * Zustände: `status: 'unavailable'` (DAX, Euro Stoxx: Grund in `reason`, kein Abruf) · `SourceError` = Abruf fehlgeschlagen
 * (`kind: 'missing_secret'` = Schlüssel nötig) · `status: 'empty'` = Abruf erfolgreich, keine Werte im Zeitraum.
 * Es gibt keine interpolierten Werte; fehlende stehen in `missing`. `unofficial` ist immer false (Entscheidung 1).
 */
export type {
  Availability, Change, Chokepoint, ChokepointDay, DelayInfo, Frequency, OutageEvent, Point, PowerCountry, PowerSnapshot, RadarOutage, Range,
  SeriesDef, SeriesGroup, SeriesResult, SourceCredit, TradePartner, Verification,
} from './types';
export { ECONOMY_NEWS_CATEGORY, GROUPS, SERIES, seriesDef } from './catalog';
export {
  availabilityNow, catalog, clearSeriesCache, credit, delayInfo, rangesFor, series, TTL_SEC, useSeries,
  type SeriesOptions, type SeriesView, type SeriesViewStatus,
} from './series';
export { changeText, currentPoint, filterRange, PERIOD_MS, RANGE_LABEL, RANGES, rangesForFrequency, rangeStart } from './ranges';
export { periodLabel } from './period';
export { economyNewsQuery, isFavorite, loadEconomyNews, toggleFavorite, useEconomyNews, useFavorites } from './news';
export { chokepointStats, FUEL_LABEL, moneyText, ONGOING_MS, outageItems, type ChokepointStats } from './items';
export { tradePartners, chokepointOverview } from './trade';
// Stromversorgung und Internetstörungen ohne Kartenebene (Wunsch U10)
export { outages, outageWindow, powerSupplySnapshot, type OutagesResult, type PowerSupplyResult } from './layers';
