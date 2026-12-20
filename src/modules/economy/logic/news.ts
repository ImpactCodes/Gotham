/**
 * Wirtschaftsnachrichten und Merkliste. Die Meldungen ruft das Nachrichtenmodul ab und ordnet sie der Kategorie „economy" zu;
 * hier wird nur gelesen, nichts doppelt abgerufen.
 */
import { getSetting, setSetting, useSetting } from '@/core/settings';
import { loadNews, useNews, type NewsQuery, type NewsState } from '@/modules/news/logic';
import { ECONOMY_NEWS_CATEGORY, seriesDef } from './catalog';

/** Abfrage für Feed oder Liste der Wirtschaftsnachrichten */
export const economyNewsQuery = (limit = 50): NewsQuery => ({ category: ECONOMY_NEWS_CATEGORY, limit });

/** Gespeicherte Wirtschaftsmeldungen, gruppiert wie im Newsroom */
export const useEconomyNews = (limit = 50): NewsState => useNews(economyNewsQuery(limit));
export const loadEconomyNews = (limit = 50) => loadNews(economyNewsQuery(limit), getSetting('news.hiddenCategories').filter((c) => c !== ECONOMY_NEWS_CATEGORY));

/* ── Merkliste (Einstellung economy.favorites) ────────────────────────── */
export const useFavorites = (): string[] => useSetting('economy.favorites');
export const isFavorite = (id: string): boolean => getSetting('economy.favorites').includes(id);
export function toggleFavorite(id: string): void {
  if (!seriesDef(id)) throw new RangeError(`Unbekannte Reihe: ${id}`);
  const list = getSetting('economy.favorites');
  setSetting('economy.favorites', list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
}
