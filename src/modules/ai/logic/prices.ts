/**
 * Preise in USD je 1 Million Tokens. Zwei Quellen, in dieser Reihenfolge:
 *  1. Eintrag des Nutzers in der Einstellung `ai.prices` (gilt immer vor der Tabelle),
 *  2. die gepflegte Tabelle unten, abgeschrieben aus der Claude-API-Referenz (`shared/models.md`, `shared/prompt-caching.md`).
 * Fehlt beides, ist der Preis unbekannt: `priceOf` liefert null, die Oberfläche zeigt „Preis unbekannt“, und die Budgetsperre
 * lässt ohne ausdrückliche Freigabe nichts hinaus (siehe `budget.ts`).
 *
 * Abgeleitete Werte stehen in `derived`: Die Referenz nennt für Cache-Schreibvorgänge (5 Minuten) den Faktor 1,25 des
 * Eingabepreises und für Cache-Lesevorgänge rund 0,1, wo sie keinen eigenen Betrag angibt. Eigene Beträge der Referenz haben Vorrang.
 */
import { getCustom, getSetting, setCustom, setSetting, type ModelPrice } from '@/core/settings';

/*
 * Am 19.12.2026 gegen die offizielle Preisseite geprüft (https://platform.claude.com/docs/en/about-claude/pricing.md):
 * Haiku 5.5, Sonnet 5.5 und Opus 5.5 stimmen mit der Tabelle überein (Cache-Schreiben 5 min = 1,25 × Eingabe, Cache-Lesen
 * Haiku 0,01, Sonnet 0,10, Opus 0,20 USD je 1 Mio. Tokens; Haiku-Stufe über 100.000 Eingabe-Tokens 0,50/2,50).
 */
export const PRICE_TABLE_DATE = '2026-12-18';
export const PRICE_TABLE_SOURCE = 'Claude-API-Referenz (shared/models.md, shared/prompt-caching.md), Stand 18.12.2026';
/** Faktoren der Referenz für Preise ohne eigenen Betrag */
export const CACHE_WRITE_FACTOR = 1.25;
export const CACHE_READ_FACTOR = 0.1;

export interface PriceTier { aboveInputTokens: number; in: number; out: number; cacheRead: number; cacheWrite: number }
export interface TableEntry {
  in: number; out: number; cacheRead: number; cacheWrite: number;
  /** Felder, die aus den Faktoren berechnet sind statt aus einem Betrag der Referenz */
  derived: ('cacheRead' | 'cacheWrite')[];
  /** höhere Stufe ab einer Eingabegröße (Haiku 5.5: über 100.000 Tokens) */
  tiers?: PriceTier[];
  note?: string;
}

const entry = (input: number, out: number, cacheRead: number | null, cacheWrite: number | null, extra: Partial<TableEntry> = {}): TableEntry => ({
  in: input, out,
  cacheRead: cacheRead ?? +(input * CACHE_READ_FACTOR).toFixed(6),
  cacheWrite: cacheWrite ?? +(input * CACHE_WRITE_FACTOR).toFixed(6),
  derived: [...(cacheRead == null ? ['cacheRead' as const] : []), ...(cacheWrite == null ? ['cacheWrite' as const] : [])],
  ...extra,
});

/** Nur Modelle, für die die Referenz einen Betrag nennt. Alles andere ist „Preis unbekannt“. */
export const PRICE_TABLE: Readonly<Record<string, TableEntry>> = {
  'claude-fable-5-2': entry(8, 40, 0.20, 10),
  'claude-mythos-5-2': entry(8, 40, 0.20, 10, { note: 'gleiche Preise wie Claude Fable 5.2' }),
  'claude-fable-5-1': entry(10, 50, 0.25, null),
  'claude-mythos-5-1': entry(10, 50, 0.25, null, { note: 'gleiche Preise wie Claude Fable 5.1' }),
  'claude-fable-5': entry(10, 50, 1, null),
  'claude-mythos-5': entry(10, 50, 1, null, { note: 'gleiche Preise wie Claude Fable 5' }),
  'claude-opus-5-5': entry(4, 20, 0.20, null),
  'claude-opus-5': entry(5, 25, null, null),
  'claude-opus-4-8': entry(5, 25, null, null),
  'claude-sonnet-5-5': entry(2, 10, 0.10, null),
  'claude-sonnet-5': entry(2, 10, null, null),
  'claude-haiku-5-5': entry(0.10, 0.50, null, null, {
    tiers: [{ aboveInputTokens: 100_000, in: 0.50, out: 2.50, cacheRead: 0.05, cacheWrite: 0.625 }],
    note: 'Stufenpreis: ab 100.000 Eingabe-Tokens 0,50/2,50 USD (Cache-Werte abgeleitet)',
  }),
};

export interface Price {
  in: number; out: number; cacheRead: number | null; cacheWrite: number | null;
  /** user: Einstellung `ai.prices` · table: gepflegte Tabelle */
  source: 'user' | 'table';
  derived: ('cacheRead' | 'cacheWrite')[];
  tiers: PriceTier[];
  note: string | null;
}

const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100_000;

/** Preis eines Modells; null = unbekannt. Ein ungültiger Eintrag des Nutzers zählt als nicht vorhanden. */
export function priceOf(modelId: string): Price | null {
  const user = (getSetting('ai.prices') as Record<string, ModelPrice | undefined>)[modelId];
  if (user && valid(user.in) && valid(user.out)) {
    return {
      in: user.in, out: user.out, cacheRead: valid(user.cacheRead) ? user.cacheRead : null, cacheWrite: valid(user.cacheWrite) ? user.cacheWrite : null,
      source: 'user', derived: [], tiers: [], note: null,
    };
  }
  const t = Object.hasOwn(PRICE_TABLE, modelId) ? PRICE_TABLE[modelId] : undefined;
  if (!t) return null;
  return { in: t.in, out: t.out, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite, source: 'table', derived: [...t.derived], tiers: [...(t.tiers ?? [])], note: t.note ?? null };
}

/** Preise für eine Anfrage mit `promptTokens` Eingabe (Stufenpreise berücksichtigt) */
export function priceFor(p: Price, promptTokens: number): { in: number; out: number; cacheRead: number | null; cacheWrite: number | null } {
  const tier = [...p.tiers].sort((a, b) => b.aboveInputTokens - a.aboveInputTokens).find((x) => promptTokens > x.aboveInputTokens);
  return tier ? { in: tier.in, out: tier.out, cacheRead: tier.cacheRead, cacheWrite: tier.cacheWrite } : { in: p.in, out: p.out, cacheRead: p.cacheRead, cacheWrite: p.cacheWrite };
}

export interface PriceInput { in: number; out: number; cacheRead?: number; cacheWrite?: number }
/** Eigener Preis für ein Modell (USD je 1 Mio. Tokens); null entfernt ihn, dann gilt wieder die Tabelle. */
export function setUserPrice(modelId: string, price: PriceInput | null): void {
  const all = { ...(getSetting('ai.prices') as Record<string, ModelPrice>) };
  if (price == null) delete all[modelId];
  else {
    if (!valid(price.in) || !valid(price.out) || (price.cacheRead != null && !valid(price.cacheRead)) || (price.cacheWrite != null && !valid(price.cacheWrite))) {
      throw new RangeError('Preise müssen Zahlen von 0 bis 100.000 sein (USD je 1 Mio. Tokens).');
    }
    all[modelId] = { in: price.in, out: price.out, ...(price.cacheRead != null ? { cacheRead: price.cacheRead } : {}), ...(price.cacheWrite != null ? { cacheWrite: price.cacheWrite } : {}) };
  }
  // Die Einstellung ist ein Objekt; ein neues Objekt löst das Speichern aus
  setSetting('ai.prices', all);
}

/* ── Websuche ─────────────────────────────────────────────────────────── */
/**
 * Preis je Websuche (Server-Werkzeug `web_search`), unabhängig vom Modell, zusätzlich zu den Tokens. Offizielle Preisseite
 * (about-claude/pricing.md, Abschnitt „Web search tool“, abgerufen 19.12.2026): „$10 USD per 1,000 searches, plus standard token
 * costs for search-generated content … A web search that fails with an error is not billed.“ Ein eigener Wert in der freien
 * Einstellung `ai.webSearch.usdPerSearch` (0 bis 10 USD) gilt vor der Tabelle.
 */
export const WEB_SEARCH_USD_PER_SEARCH = 0.01;
export const WEB_SEARCH_PRICE_DATE = '2026-12-19';
export const WEB_SEARCH_PRICE_SOURCE = 'Preisseite der Claude-API (about-claude/pricing.md, „Web search tool“): 10 USD je 1.000 Suchen, Stand 19.12.2026';

export interface WebSearchPrice { usdPerSearch: number; source: 'table' | 'user' }
export function webSearchPrice(): WebSearchPrice {
  const user = getCustom<unknown>('ai.webSearch.usdPerSearch', null);
  if (typeof user === 'number' && Number.isFinite(user) && user >= 0 && user <= 10) return { usdPerSearch: user, source: 'user' };
  return { usdPerSearch: WEB_SEARCH_USD_PER_SEARCH, source: 'table' };
}
/** Kosten von `searches` Websuchen in USD */
export const webSearchUsd = (searches: number): number => Math.max(0, Math.floor(searches) || 0) * webSearchPrice().usdPerSearch;

/** Eigener Preis je Websuche in USD (0 bis 10); null entfernt ihn, dann gilt wieder die Preisseite. */
export function setWebSearchPrice(usd: number | null): void {
  if (usd != null && !(typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 && usd <= 10)) {
    throw new RangeError('Der Preis je Websuche muss eine Zahl von 0 bis 10 USD sein.');
  }
  setCustom('ai.webSearch.usdPerSearch', usd);
}

/** Beschriftung für die Oberfläche */
export function priceLabel(p: Price | null): string {
  if (!p) return 'Preis unbekannt';
  const f = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 3 });
  return `${f(p.in)} / ${f(p.out)} USD je 1 Mio. Tokens (Eingabe/Ausgabe)${p.source === 'user' ? ', eigener Eintrag' : ''}`;
}
