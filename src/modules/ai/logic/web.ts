/**
 * Websuche für GOTHAM AI über das Server-Werkzeug `web_search` der Claude-API (Version `web_search_20260318`).
 * Quellen: Claude-API-Referenz (`shared/tool-use-concepts.md`, „Server-Side Tools: Web Search and Web Fetch“, „Stop reasons for
 * server-side tools“; `typescript/claude-api/tool-use.md`) und die offiziellen Seiten
 * `agents-and-tools/tool-use/web-search-tool.md` und `agents-and-tools/tool-use/server-tools.md` (abgerufen 19.12.2026).
 *
 * Regeln dieser Datei:
 *  - Die Websuche steht nur in einer Anfrage, die der Nutzer dafür freigegeben hat (`SendRequest.webSearch`, Standard aus).
 *  - `max_uses` begrenzt die Suchen je Frage (Einstellung `ai.webSearch.maxUses`, Standard 5). Gesperrte Domains als
 *    Einstellung (`ai.webSearch.blockedDomains`); erlaubte Domains erzwingt die Anwendung nicht.
 *  - `allowed_callers: ['direct']`: keine dynamische Filterung über Codeausführung. Begründung aus der Doku: Nur bei direkten
 *    Aufrufen zählen Suchen früherer Anfragen derselben Runde (nach `pause_turn` oder Werkzeugergebnissen) gegen `max_uses`;
 *    nur so ist `max_uses × Preis` eine echte Obergrenze je Frage. Außerdem entsteht kein Container, dessen Kennung über
 *    `pause_turn` weitergereicht werden müsste, und die Antwort enthält nur `server_tool_use` und `web_search_tool_result`.
 *    Preis dafür: Suchergebnisse gehen ungefiltert als Eingabe-Tokens in den Kontext.
 *  - Ergebnisse und Zitate (`web_search_result_location`) sind Daten. Sie werden immer als Webquelle gekennzeichnet
 *    (URL, Titel, Abrufzeit) und gelangen nie direkt in Akten: Übernahmen laufen über `proposeFromWeb` (`proposals.ts`) als
 *    Vorschlag mit URL als Beleg, den der Nutzer einzeln bestätigt.
 *  - Fehler des Server-Werkzeugs kommen als HTTP 200 mit Fehlerobjekt im Ergebnisblock; sie sind ein eigener Zustand
 *    (`status: 'error'`), getrennt von „keine Treffer“ (`status: 'empty'`).
 */
import type { WebSearchTool20260318, WebSearchToolResultErrorCode } from '@anthropic-ai/sdk/resources/messages';
import { tr } from '@/core/i18n';
import { getCustom, setCustom } from '@/core/settings';
import type { Bi } from '@/core/types';
import { AiError, scrub } from './errors';
import { cleanMeta } from './prompt';

export const WEB_SEARCH_TOOL_TYPE = 'web_search_20260318' as const;
export const WEB_SEARCH_TOOL_NAME = 'web_search' as const;

/** Standard und Grenzen für `max_uses` je Frage (freie Einstellung `ai.webSearch.maxUses`) */
export const DEFAULT_WEB_MAX_USES = 5;
export const MAX_WEB_MAX_USES = 20;
/** Höchstzahl gesperrter Domains; eine lange Liste macht die Suchanfrage zu groß (`request_too_large`) */
export const MAX_BLOCKED_DOMAINS = 100;
/**
 * Fortsetzungen nach `pause_turn` je Frage. Die API pausiert die serverseitige Schleife nach 10 Durchläufen je Anfrage; mit
 * höchstens 20 Suchen genügen wenige Fortsetzungen. Jede ist ein eigener Aufruf mit eigener Budgetprüfung.
 */
export const MAX_PAUSE_RESUMES = 3;

/**
 * Eingabe-Tokens, die ein Suchergebnis dem Kontext hinzufügt (mit Suchaufruf und Denken davor). Die Doku nennt keine Größe
 * („Search results count as input tokens“). Gemessen im Live-Test vom 19.12.2026 (docs/TESTPROTOKOLL-KI.md, „Websuche“): eine
 * Suche mit 9 Treffern, Haiku 5.5, 10.060 Tokens. 12.000 liegt rund 20 % darüber.
 */
export const WEB_RESULT_TOKENS_PER_SEARCH = 12_000;

/** Rücklage der Websuche eines Aufrufs, aufgeteilt nach der Art, wie die Tokens abgerechnet werden können */
export interface WebReserve {
  /** zusätzliche Eingabe-Tokens insgesamt: `reread + results` */
  tokens: number;
  /**
   * Erneutes Lesen dessen, was der vorige Durchlauf der serverseitigen Schleife schon gelesen hat (Anfrage und frühere
   * Suchergebnisse): `n × Basis + R × n(n−1)/2`. Mit Prompt Caching (automatische Marke für den Verlauf) zum Cache-Lesepreis
   * bewertet, sonst zum Eingabepreis (`worstCaseUsd`).
   */
  reread: number;
  /** neu hinzukommende Suchergebnisse samt Suchaufruf und Denken, je Suche einmal: `R × n`; zum höchsten Eingabepreis */
  results: number;
}

/**
 * Rücklage an Eingabe-Tokens für `searches` mögliche Suchen eines Aufrufs mit `baseInputTokens` Eingabe. Gemessen am selben
 * Live-Test: Die serverseitige Schleife liest nach jeder Suche die ganze bisherige Anfrage erneut, und `usage` summiert alle
 * Durchläufe (Durchlauf 1: 4 + 12.923 Tokens Cache schreiben; Durchlauf 2: 2 + 12.923 aus dem Cache gelesen + 10.060 neu in den
 * Cache geschrieben; gemeldet 6 / 12.923 / 22.983). Im ungünstigsten Fall läuft jede Suche in einem eigenen Durchlauf:
 * zusätzlich `n × Basis + R × n(n+1)/2` Tokens. Davon ist im Durchlauf nach der k-ten Suche nur deren Ergebnis neu (R); Basis
 * und die k−1 früheren Ergebnisse hat der vorige Durchlauf schon gelesen und mit der automatischen Cache-Marke in den Cache
 * geschrieben. Daraus die Aufteilung `reread = n × Basis + R × n(n−1)/2`, `results = R × n`.
 * Entscheidung des Nutzers vom 19.12.2026: Das erneute Lesen wird zum Cache-Lesepreis gerechnet (live beobachtet, üblich, aber
 * nicht garantiert); neue Ergebnisse bleiben beim höchsten Eingabepreis.
 */
export function webReserve(searches: number, baseInputTokens: number): WebReserve {
  const n = Math.max(0, Math.floor(Number.isFinite(searches) ? searches : 0));
  const base = Math.max(0, Math.ceil(Number.isFinite(baseInputTokens) ? baseInputTokens : 0));
  const results = WEB_RESULT_TOKENS_PER_SEARCH * n;
  const reread = n * base + WEB_RESULT_TOKENS_PER_SEARCH * (n * (n - 1)) / 2;
  return { tokens: reread + results, reread, results };
}

/** Rücklage insgesamt (`webReserve(...).tokens`): `n × Basis + R × n(n+1)/2` */
export const webReserveTokens = (searches: number, baseInputTokens: number): number => webReserve(searches, baseInputTokens).tokens;

const SETTING_MAX_USES = 'ai.webSearch.maxUses';
const SETTING_BLOCKED = 'ai.webSearch.blockedDomains';

/* ── Einstellungen ────────────────────────────────────────────────────── */
export interface WebSearchSettings {
  /** `max_uses` je Frage */
  maxUses: number;
  /** gültige gesperrte Domains in der Form der API (ohne Schema) */
  blockedDomains: string[];
  /** gespeicherte Einträge, die die Prüfung nicht bestehen (werden nicht gesendet) */
  invalidDomains: { entry: string; reason: string }[];
}

/**
 * Prüft einen Domaineintrag nach den Regeln der API (`server-tools.md`, „Domain filtering“): ohne `http(s)://`, Platzhalter `*`
 * nur im Pfad, nur ASCII (Schutz vor verwechselbaren Zeichen wie kyrillischem „а“). Schema und abschließender Schrägstrich
 * werden entfernt, Groß- und Kleinschreibung der Domain angeglichen.
 */
export function normalizeDomain(raw: unknown): { ok: true; value: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string') return { ok: false, reason: tr('kein Text', 'not text') };
  let s = raw.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!s) return { ok: false, reason: tr('leer', 'empty') };
  if (/[^\x21-\x7e]/.test(s)) return { ok: false, reason: tr('nur ASCII-Zeichen ohne Leerzeichen (Schutz vor verwechselbaren Zeichen; Umlautdomains in Punycode „xn--…“ eintragen)', 'ASCII only, no spaces (protection against look-alike characters; enter IDN domains as punycode "xn--…")') };
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return { ok: false, reason: tr('ohne Schema angeben, z. B. example.com', 'enter without a scheme, e.g. example.com') };
  const slash = s.indexOf('/');
  const host = (slash < 0 ? s : s.slice(0, slash)).toLowerCase();
  const path = slash < 0 ? '' : s.slice(slash);
  if (host.includes('*')) return { ok: false, reason: tr('Platzhalter * nur im Pfad, nicht in der Domain', 'wildcard * only in the path, not in the domain') };
  if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(host)) {
    return { ok: false, reason: tr('keine gültige Domain', 'not a valid domain') };
  }
  if (path && (path.length > 200 || !/^\/[A-Za-z0-9._~!$&'()+,;=:@%/*-]*$/.test(path))) return { ok: false, reason: tr('ungültiger Pfad', 'invalid path') };
  s = host + path;
  return { ok: true, value: s };
}

const clampUses = (n: unknown): number => {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.floor(n) : DEFAULT_WEB_MAX_USES;
  return Math.max(1, Math.min(MAX_WEB_MAX_USES, v));
};

/** Aktuelle Einstellungen der Websuche; ungültige gespeicherte Domains werden genannt, aber nicht gesendet. */
export function webSearchSettings(): WebSearchSettings {
  const stored = getCustom<unknown>(SETTING_BLOCKED, []);
  const list = Array.isArray(stored) ? stored : [];
  const blockedDomains: string[] = [];
  const invalidDomains: WebSearchSettings['invalidDomains'] = [];
  for (const entry of list.slice(0, MAX_BLOCKED_DOMAINS * 2)) {
    const r = normalizeDomain(entry);
    if (!r.ok) invalidDomains.push({ entry: cleanMeta(entry, 120), reason: r.reason });
    else if (!blockedDomains.includes(r.value) && blockedDomains.length < MAX_BLOCKED_DOMAINS) blockedDomains.push(r.value);
  }
  return { maxUses: clampUses(getCustom<unknown>(SETTING_MAX_USES, DEFAULT_WEB_MAX_USES)), blockedDomains, invalidDomains };
}

/**
 * Speichert Einstellungen der Websuche. `maxUses` 1 bis 20; `blockedDomains` wird geprüft und nur vollständig gültig
 * übernommen (sonst `invalid_input` mit den beanstandeten Einträgen, nichts gespeichert).
 */
export function setWebSearchSettings(p: { maxUses?: number; blockedDomains?: string[] }): WebSearchSettings {
  if (p.maxUses !== undefined) {
    if (!Number.isInteger(p.maxUses) || p.maxUses < 1 || p.maxUses > MAX_WEB_MAX_USES) {
      throw new AiError('invalid_input', tr(`Höchstzahl der Suchen: ganze Zahl von 1 bis ${MAX_WEB_MAX_USES}.`, `Maximum searches: whole number from 1 to ${MAX_WEB_MAX_USES}.`));
    }
  }
  let blocked: string[] | undefined;
  if (p.blockedDomains !== undefined) {
    if (!Array.isArray(p.blockedDomains)) throw new AiError('invalid_input', tr('Gesperrte Domains: Liste erwartet.', 'Blocked domains: list expected.'));
    const bad: string[] = [];
    blocked = [];
    for (const entry of p.blockedDomains) {
      if (typeof entry === 'string' && !entry.trim()) continue;
      const r = normalizeDomain(entry);
      if (!r.ok) bad.push(`${cleanMeta(entry, 80)}: ${r.reason}`);
      else if (!blocked.includes(r.value)) blocked.push(r.value);
    }
    if (bad.length) throw new AiError('invalid_input', tr(`Ungültige Domains: ${bad.join('; ')}`, `Invalid domains: ${bad.join('; ')}`), { detail: { invalid: bad } });
    if (blocked.length > MAX_BLOCKED_DOMAINS) throw new AiError('invalid_input', tr(`Höchstens ${MAX_BLOCKED_DOMAINS} gesperrte Domains.`, `At most ${MAX_BLOCKED_DOMAINS} blocked domains.`));
  }
  if (p.maxUses !== undefined) setCustom(SETTING_MAX_USES, p.maxUses);
  if (blocked !== undefined) setCustom(SETTING_BLOCKED, blocked);
  return webSearchSettings();
}

/**
 * Werkzeugdefinition für die Anfrage. Nur aus Einstellungen gebaut, nie aus Daten; für dieselben Einstellungen immer gleich
 * (fester Präfix für den Prompt-Cache, gleiche Werkzeugliste über alle Runden einer Frage, wie die API es nach `pause_turn`
 * und bei offenen Server-Aufrufen verlangt).
 */
export function webSearchTool(s: WebSearchSettings = webSearchSettings()): WebSearchTool20260318 {
  return {
    type: WEB_SEARCH_TOOL_TYPE, name: WEB_SEARCH_TOOL_NAME, max_uses: s.maxUses, allowed_callers: ['direct'],
    ...(s.blockedDomains.length ? { blocked_domains: [...s.blockedDomains] } : {}),
  };
}

/* ── Ergebnisse ───────────────────────────────────────────────────────── */
export type WebSearchErrorCode = WebSearchToolResultErrorCode;
const ERROR_TEXT: Record<WebSearchErrorCode, Bi> = {
  too_many_requests: { de: 'Die Websuche ist gerade begrenzt (Abruflimit beim Anbieter).', en: 'Web search is currently limited (provider rate limit).' },
  invalid_tool_input: { de: 'Die Suchanfrage war ungültig.', en: 'The search query was invalid.' },
  max_uses_exceeded: { de: 'Die Höchstzahl an Suchen für diese Frage ist erreicht.', en: 'The maximum number of searches for this question was reached.' },
  query_too_long: { de: 'Die Suchanfrage war zu lang.', en: 'The search query was too long.' },
  request_too_large: { de: 'Die Suchanfrage war zu groß, meist wegen einer langen Liste gesperrter Domains.', en: 'The search request was too large, usually because of a long list of blocked domains.' },
  unavailable: { de: 'Die Websuche ist beim Anbieter gerade nicht verfügbar.', en: 'Web search is currently unavailable at the provider.' },
};
/** Meldung zu einem Fehlercode des Server-Werkzeugs; unbekannte Codes werden genannt, nicht umgedeutet */
export const webErrorText = (code: string): string => {
  const t = (ERROR_TEXT as Record<string, Bi | undefined>)[code];
  return t ? tr(t.de, t.en) : tr(`Die Websuche meldet einen Fehler (${cleanMeta(code, 60)}).`, `Web search reports an error (${cleanMeta(code, 60)}).`);
};

/** Adresse eines Ergebnisses: nur `http(s)` gilt als Link; alles andere wird nicht verlinkt. */
export function safeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 4000) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}
const domainOf = (url: string | null): string | null => {
  if (!url) return null;
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
};

export interface WebResult {
  /** geprüfte Adresse (`http`/`https`); null = nicht verlinkbar */
  url: string | null;
  /** Adresse wie geliefert (gekürzt), nur zur Anzeige */
  rawUrl: string;
  domain: string | null;
  title: string;
  /** Angabe der Suche, wann die Seite zuletzt geändert wurde (Text des Anbieters, z. B. „April 30, 2025“) */
  pageAge: string | null;
  /** Abrufzeit: Ankunft des Ergebnisblocks in der Anwendung (Epoch-ms) */
  retrievedAt: number;
}

export interface WebSearchCall {
  /** Kennung des Server-Aufrufs (`srvtoolu_…`) */
  id: string;
  query: string | null;
  /** done: Treffer · empty: Suche gelungen, keine Treffer · error: Fehlerobjekt des Werkzeugs · pending: Ergebnis steht aus */
  status: 'done' | 'empty' | 'error' | 'pending';
  errorCode: string | null;
  errorText: string | null;
  results: WebResult[];
  retrievedAt: number | null;
}

/** Eine Webquelle, auf die sich die Antwort stützt (Zitat `web_search_result_location`) */
export interface WebSource {
  /** laufende Nummer in der Antwort, ab 1 (eigene Zählung, getrennt von den Dokumentquellen) */
  n: number;
  kind: 'web';
  url: string | null;
  rawUrl: string;
  domain: string | null;
  title: string;
  /** zitierter Wortlaut laut Suche (höchstens 150 Zeichen nach API) */
  citedText: string;
  retrievedAt: number | null;
  pageAge: string | null;
  /** Suchanfrage, die die Seite geliefert hat, soweit zuordenbar */
  query: string | null;
}

type LooseBlock = { type: string; [k: string]: unknown };
const asBlocks = (content: unknown): LooseBlock[] => (Array.isArray(content) ? content.filter((b): b is LooseBlock => !!b && typeof b === 'object' && typeof (b as LooseBlock).type === 'string') : []);

const queryOf = (input: unknown): string | null => {
  const q = (input as { query?: unknown } | null)?.query;
  return typeof q === 'string' ? scrub(cleanMeta(q, 400)) : null;
};

const resultOf = (r: LooseBlock, at: number): WebResult => {
  const rawUrl = typeof r.url === 'string' ? r.url : '';
  const url = safeUrl(rawUrl);
  return {
    url, rawUrl: scrub(cleanMeta(rawUrl, 400)), domain: domainOf(url), title: scrub(cleanMeta(r.title ?? '', 300)) || (domainOf(url) ?? ''),
    pageAge: typeof r.page_age === 'string' ? cleanMeta(r.page_age, 60) : null, retrievedAt: at,
  };
};

/**
 * Suchen einer Antwort aus ihren Inhaltsblöcken (Antwortform des SDK oder gespeicherte Param-Form). `times` nennt je
 * Aufruf die Ankunftszeit des Ergebnisblocks (aus dem Strom); fehlt sie, gilt `fallbackAt`. `earlier`: Aufrufe früherer
 * Antworten derselben Frage, deren Ergebnis erst jetzt kommt (gemischte Runde mit eigenen Werkzeugen).
 */
export function webSearchesOf(content: unknown, times: ReadonlyMap<string, number> = new Map(), fallbackAt = Date.now(), earlier: readonly WebSearchCall[] = []): WebSearchCall[] {
  const calls: WebSearchCall[] = [];
  const byId = new Map<string, WebSearchCall>();
  for (const b of asBlocks(content)) {
    if (b.type === 'server_tool_use' && b.name === WEB_SEARCH_TOOL_NAME && typeof b.id === 'string') {
      const call: WebSearchCall = { id: b.id, query: queryOf(b.input), status: 'pending', errorCode: null, errorText: null, results: [], retrievedAt: null };
      calls.push(call);
      byId.set(call.id, call);
    } else if (b.type === 'web_search_tool_result' && typeof b.tool_use_id === 'string') {
      let call = byId.get(b.tool_use_id);
      if (!call) {
        const before = earlier.find((c) => c.id === b.tool_use_id);
        call = { id: b.tool_use_id, query: before?.query ?? null, status: 'pending', errorCode: null, errorText: null, results: [], retrievedAt: null };
        calls.push(call);
        byId.set(call.id, call);
      }
      const at = times.get(b.tool_use_id) ?? fallbackAt;
      call.retrievedAt = at;
      if (Array.isArray(b.content)) {
        call.results = asBlocks(b.content).filter((r) => r.type === 'web_search_result').map((r) => resultOf(r, at));
        call.status = call.results.length ? 'done' : 'empty';
      } else {
        const code = typeof (b.content as { error_code?: unknown } | null)?.error_code === 'string' ? String((b.content as { error_code: string }).error_code) : 'unavailable';
        call.status = 'error';
        call.errorCode = cleanMeta(code, 60);
        call.errorText = webErrorText(code);
      }
    }
  }
  return calls;
}

/** Enthält die Antwort Suchergebnisse (fremde Inhalte aus dem Web)? */
export const hasWebResults = (content: unknown): boolean => asBlocks(content).some((b) => b.type === 'web_search_tool_result');

/** Erfolgreiche Suchen einer Antwort (nur sie werden berechnet; Fehler kosten nichts) */
export const billableSearches = (calls: readonly WebSearchCall[]): number => calls.filter((c) => c.status === 'done' || c.status === 'empty').length;

/** Zitat einer Webquelle zur Anzeige; `calls`: Suchen der laufenden Frage (für Abrufzeit, Seitenalter, Suchanfrage) */
export function webSourceOf(c: { url?: unknown; title?: unknown; cited_text?: unknown }, n: number, calls: readonly WebSearchCall[]): WebSource {
  const rawUrl = typeof c.url === 'string' ? c.url : '';
  const url = safeUrl(rawUrl);
  let hit: { call: WebSearchCall; result: WebResult } | null = null;
  for (const call of calls) {
    const result = call.results.find((r) => r.rawUrl === scrub(cleanMeta(rawUrl, 400)) || (!!url && r.url === url));
    if (result) { hit = { call, result }; break; }
  }
  return {
    n, kind: 'web', url, rawUrl: scrub(cleanMeta(rawUrl, 400)), domain: domainOf(url),
    title: scrub(cleanMeta(c.title ?? '', 300)) || hit?.result.title || (domainOf(url) ?? ''),
    citedText: scrub(cleanMeta(c.cited_text ?? '', 600)),
    retrievedAt: hit?.result.retrievedAt ?? hit?.call.retrievedAt ?? null, pageAge: hit?.result.pageAge ?? null, query: hit?.call.query ?? null,
  };
}
