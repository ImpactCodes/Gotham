/**
 * Websuche (Paket L-AI-Web): Freigabe je Frage, Werkzeugform, Kosten und Budgetsperre, Ergebnisse und Webzitate mit Abrufzeit,
 * Fehlerzustand des Server-Werkzeugs, `pause_turn`, Verlauf, Bindung der Denkblöcke, Vorschläge mit URL als Beleg.
 * Alle Antworten sind nachgebildete SSE-Ströme in der Form der Referenz; es gibt keinen Netzzugriff.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { budget, costOf, resetReservations, sumUsage, usageHistory, worstCaseUsd } from './budget';
import { estimate, resetChats, retry, send, useChats, type SendRequest } from './chat';
import { resetClientState, runMessage, setSleep } from './client';
import { modeDef, resetModels } from './models';
import { priceOf, setWebSearchPrice, WEB_SEARCH_USD_PER_SEARCH, webSearchPrice } from './prices';
import { acceptProposal, listProposals, proposeFromWeb } from './proposals';
import { systemBlocks, WEB_ONLY_NOTICE } from './prompt';
import { optionalParamCount } from './tools';
import { resetClient } from './transport';
import { bodies, messageEvents, mockCore, modelInfo, reply, sse, webCitation, webResult, type MockCore } from './test-util';
import { normalizeDomain, setWebSearchSettings, WEB_RESULT_TOKENS_PER_SEARCH, webReserve, webReserveTokens, webSearchSettings, webSearchTool } from './web';

let core: MockCore;
beforeEach(() => {
  resetModels(); resetClientState(); resetReservations(); resetClient(); resetChats();
  setSleep(async () => {});
  core = mockCore();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function ask(prompt: string, extra: Partial<SendRequest> = {}) {
  const req: SendRequest = { prompt, mode: 'fast', toolAccess: 'public', ...extra };
  const est = await estimate(req);
  return send({ ...req, confirm: est.scopeHash });
}

const DB_URL = 'https://www.deutschebahn.com/de/konzern/vorstand';
const WIKI_URL = 'https://de.wikipedia.org/wiki/Deutsche_Bahn';
/** Antwort mit einer Suche, zwei Treffern und einem Webzitat */
const searchReply = (extra: { usage?: Record<string, unknown> } = {}) => reply.message({
  blocks: [
    { type: 'text', text: 'Ich suche nach dem aktuellen Stand. ' },
    { type: 'server_tool_use', id: 'srvtoolu_a', input: { query: 'Deutsche Bahn Vorstandsvorsitz' } },
    { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_a', content: [webResult(DB_URL, 'Vorstand | Deutsche Bahn'), webResult(WIKI_URL, 'Deutsche Bahn – Wikipedia', { page_age: null })] },
    { type: 'text', text: 'Den Vorsitz des Vorstands hat laut Konzernseite die genannte Person inne.', citations: [webCitation(DB_URL, 'Vorstand | Deutsche Bahn', 'Vorsitzende des Vorstands der Deutschen Bahn AG')] },
  ],
  usage: { input_tokens: 20_000, output_tokens: 300, server_tool_use: { web_search_requests: 1 }, ...extra.usage },
});

describe('Freigabe und Form der Anfrage', () => {
  it('ohne Freigabe keine Websuche; mit Freigabe das Server-Werkzeug hinter den eigenen Werkzeugen, ohne strict', async () => {
    core.streams.push(reply.text('a'), reply.text('b'));
    expect((await ask('Erste Frage')).status).toBe('done');
    expect((await ask('Zweite Frage', { webSearch: true })).status).toBe('done');
    const [off, on] = bodies(core);
    expect(off.tools.some((t: any) => t.type?.startsWith('web_search'))).toBe(false);
    expect(on.tools.at(-1)).toEqual({ type: 'web_search_20260318', name: 'web_search', max_uses: 5, allowed_callers: ['direct'] });
    expect(on.tools.slice(0, -1)).toEqual(off.tools);
    // das Server-Werkzeug hat kein Schema und keine optionalen Parameter: die strict-Grenze bleibt dieselbe
    const strictSum = (tools: any[]) => tools.filter((t) => t.strict === true).reduce((n, t) => n + optionalParamCount(t.input_schema), 0);
    expect(strictSum(on.tools)).toBe(strictSum(off.tools));
    expect(strictSum(on.tools)).toBeLessThanOrEqual(24);
    // `tool_choice` bleibt `auto` (sonst könnte nicht gesucht werden)
    expect(on.tool_choice).toBeUndefined();
  });

  it('Einstellungen: Höchstzahl und gesperrte Domains in der Werkzeugdefinition', async () => {
    core = mockCore({ settings: { 'ai.webSearch.maxUses': 3, 'ai.webSearch.blockedDomains': ['https://Example.com/', 'pinterest.com/*/pins', '*.bad.example', 'аmazon.com'] } });
    const s = webSearchSettings();
    expect(s.maxUses).toBe(3);
    expect(s.blockedDomains).toEqual(['example.com', 'pinterest.com/*/pins']);
    expect(s.invalidDomains.map((d) => d.entry)).toEqual(['*.bad.example', 'аmazon.com']);
    expect(webSearchTool(s)).toEqual({ type: 'web_search_20260318', name: 'web_search', max_uses: 3, allowed_callers: ['direct'], blocked_domains: ['example.com', 'pinterest.com/*/pins'] });
    const est = await estimate({ prompt: 'x', mode: 'fast', webSearch: true });
    expect(est.notes.join(' ')).toMatch(/Ungültige gesperrte Domains.*\*\.bad\.example/);
    expect(est.sections.find((x) => x.kind === 'tools')!.detail).toContain('example.com');
  });

  it('Domains werden nach den Regeln der API geprüft; ungültige Einstellungen werden nicht gespeichert', () => {
    expect(normalizeDomain('https://Docs.Example.com/blog/')).toEqual({ ok: true, value: 'docs.example.com/blog' });
    expect(normalizeDomain('example.com/*/articles')).toEqual({ ok: true, value: 'example.com/*/articles' });
    expect(normalizeDomain('xn--mnchen-3ya.de')).toEqual({ ok: true, value: 'xn--mnchen-3ya.de' });
    for (const bad of ['', '*.example.com', 'ex*.com', 'münchen.de', 'ftp://example.com', 'localhost', 'example .com']) expect(normalizeDomain(bad).ok, bad).toBe(false);
    expect(() => setWebSearchSettings({ maxUses: 0 })).toThrow(/1 bis 20/);
    expect(() => setWebSearchSettings({ maxUses: 21 })).toThrow();
    expect(() => setWebSearchSettings({ blockedDomains: ['example.com', '*.x.de'] })).toThrow(/Ungültige Domains/);
    expect(webSearchSettings()).toMatchObject({ maxUses: 5, blockedDomains: [] });
    expect(setWebSearchSettings({ maxUses: 2, blockedDomains: ['Example.org', 'example.org', ' '] })).toMatchObject({ maxUses: 2, blockedDomains: ['example.org'] });
  });
});

describe('Kosten und Budget', () => {
  it('Schätzung: max_uses × Preis und Rücklage für Ergebnisse in der Obergrenze, Bestätigung nötig, eigener Umfang', async () => {
    core = mockCore({ settings: { 'ai.confirmBeforeSend': false } });
    const req: SendRequest = { prompt: 'Wer leitet die Deutsche Bahn?', mode: 'fast', toolAccess: 'public' };
    const off = await estimate(req);
    const on = await estimate({ ...req, webSearch: true });
    expect(off.needsConfirmation).toBe(false);
    expect(on.needsConfirmation).toBe(true);
    expect(on.scopeHash).not.toBe(off.scopeHash);
    expect(off.webSearch).toMatchObject({ enabled: false, maxSearchUsd: 0, reserveTokens: 0, rereadTokens: 0, rereadAtCacheRead: false, maxUsdWithoutCache: null });
    // Rücklage: je Suche ein Durchlauf, der die Anfrage erneut liest, plus die Ergebnisse (gemessen am Live-Test vom 19.12.);
    // neu ist je Durchlauf nur das Ergebnis der jüngsten Suche, der Rest wird erneut gelesen
    expect(on.webSearch).toMatchObject({
      enabled: true, supported: null, maxUses: 5, usdPerSearch: WEB_SEARCH_USD_PER_SEARCH, priceSource: 'table',
      reserveTokens: 5 * on.inputTokens + 15 * WEB_RESULT_TOKENS_PER_SEARCH, rereadTokens: 5 * on.inputTokens + 10 * WEB_RESULT_TOKENS_PER_SEARCH, rereadAtCacheRead: true,
    });
    expect(webReserveTokens(1, 12_927)).toBeGreaterThanOrEqual(22_985);   // gemessen: Durchlauf 2 mit 2 + 12.923 + 10.060 Tokens
    expect(on.webSearch.maxSearchUsd).toBeCloseTo(0.05);
    const price = priceOf('claude-haiku-5-5')!;
    const total = on.inputTokens + on.webSearch.reserveTokens;
    expect(on.cost.maxUsd).toBeCloseTo(worstCaseUsd(price, total, on.maxOutputTokens, true, on.webSearch.rereadTokens) + 0.05, 10);
    expect(on.webSearch.maxUsdWithoutCache).toBeCloseTo(worstCaseUsd(price, total, on.maxOutputTokens, true) + 0.05, 10);
    expect(on.webSearch.maxUsdWithoutCache!).toBeGreaterThan(on.cost.maxUsd!);
    expect(on.cost.maxUsd!).toBeGreaterThan(off.cost.maxUsd! + 0.05);
    expect(on.notes.join(' ')).toContain('Websuche freigegeben: höchstens 5 Suchen');
    expect(on.notes.join(' ')).toContain('Keine Suchen über Privatpersonen');
    // ehrlicher Hinweis: erneutes Lesen zum Cache-Lesepreis, üblich, aber nicht garantiert
    expect(on.notes.join(' ')).toMatch(/zum Cache-Lesepreis \(0,05 statt 0,625 USD je 1 Mio\. Tokens\)/);
    expect(on.notes.join(' ')).toContain('üblich, aber nicht garantiert: Eine einzelne Anfrage kann daher etwas teurer werden als angezeigt');
    expect(on.cost.note).toContain('Websuche bis');
    expect(on.cost.note).toContain('zum Cache-Lesepreis (üblich, nicht garantiert');
    // eigener Preis je Suche hat Vorrang
    core = mockCore({ settings: { 'ai.webSearch.usdPerSearch': 0.02 } });
    expect((await estimate({ ...req, webSearch: true })).webSearch).toMatchObject({ usdPerSearch: 0.02, priceSource: 'user', maxSearchUsd: 0.1 });
    expect(() => setWebSearchPrice(-1)).toThrow(RangeError);
    setWebSearchPrice(null);
    expect(webSearchPrice()).toEqual({ usdPerSearch: 0.01, source: 'table' });
  });

  it('die Budgetsperre greift mit der Obergrenze der Websuche, vor dem Senden und im Aufruf selbst', async () => {
    core = mockCore({ settings: { 'ai.budgetDailyUsd': 0.04 } });
    const req: SendRequest = { prompt: 'Lage?', mode: 'fast', toolAccess: 'public' };
    expect((await estimate(req)).blocked).toBeNull();
    const est = await estimate({ ...req, webSearch: true });
    expect(est.blocked).toMatchObject({ kind: 'budget', detail: { reason: 'request_too_expensive', webSearchUsd: 0.05 } });
    expect(await send({ ...req, webSearch: true, confirm: est.scopeHash })).toMatchObject({ status: 'error', error: { kind: 'budget' } });
    await expect(runMessage({ mode: 'fast', purpose: 't', system: systemBlocks(), messages: [{ role: 'user', content: 'x' }], webSearch: webSearchTool() }))
      .rejects.toMatchObject({ kind: 'budget', detail: { reason: 'request_too_expensive', webSearchUsd: 0.05 } });
    expect(core.streamed).toHaveLength(0);
  });
});

/**
 * Entscheidung des Nutzers vom 19.12.2026, ca. 01:20 Uhr: 5 Suchen je Frage bleiben, die Schätzung wird milder. Das erneute
 * Lesen der schon gelesenen Anfrage zählt mit Prompt Caching zum Cache-Lesepreis, neue Suchergebnisse, Suchgebühr und volle
 * Ausgabe bleiben beim höchsten Preis. Nach dem Senden zählt unverändert der echte Verbrauch.
 */
describe('Mildere Obergrenze der Websuche', () => {
  const R = WEB_RESULT_TOKENS_PER_SEARCH;
  /** typische Chatfrage: Live-Test 19.12., Schritt 13, 12.929 echte Eingabe-Tokens (System, 14 Werkzeuge, Frage), aufgerundet */
  const TYPICAL = 13_000;

  it('Aufteilung der Rücklage: je Durchlauf ist nur das Ergebnis der jüngsten Suche neu, der Rest wird erneut gelesen', () => {
    expect(webReserve(0, TYPICAL)).toEqual({ tokens: 0, reread: 0, results: 0 });
    // gemessen: Durchlauf 2 las 12.923 (+2) Tokens aus dem Cache und schrieb 10.060 neu in den Cache
    expect(webReserve(1, 12_927)).toEqual({ tokens: 12_927 + R, reread: 12_927, results: R });
    expect(webReserve(1, 12_927).results).toBeGreaterThanOrEqual(10_060);
    // 5 Suchen: die Durchläufe 2 bis 6 lesen B, B+R, …, B+4R erneut und bekommen je R neu
    expect(webReserve(5, TYPICAL)).toEqual({ tokens: 245_000, reread: 5 * TYPICAL + 10 * R, results: 5 * R });
    for (let n = 1; n <= 20; n++) {
      const r = webReserve(n, TYPICAL);
      expect(r.tokens).toBe(webReserveTokens(n, TYPICAL));
      expect(r.tokens).toBe(n * TYPICAL + R * n * (n + 1) / 2);
      expect(r.reread + r.results).toBe(r.tokens);
      expect(r.results).toBe(n * R);
    }
  });

  it('Zahlen mit 5 Suchen und einer typischen Chatfrage, vorher (alles zum Cache-Schreibpreis) und nachher', () => {
    core = mockCore();
    const r = webReserve(5, TYPICAL);
    const bound = (mode: 'standard' | 'deep', mild: boolean) => {
      const model = { standard: 'claude-sonnet-5-5', deep: 'claude-opus-5-5' }[mode];
      return worstCaseUsd(priceOf(model)!, TYPICAL + r.tokens, modeDef(mode).maxOutputTokens, true, mild ? r.reread : 0) + 5 * WEB_SEARCH_USD_PER_SEARCH;
    };
    // STANDARD, Sonnet 5.5 (Eingabe 2, Cache schreiben 2,50, Cache lesen 0,10, Ausgabe 10 USD je Mio.), 8.192 Ausgabe-Tokens:
    // vorher 258.000 × 2,50 + 8.192 × 10 + 0,05 = 0,77692 USD; nachher 73.000 × 2,50 + 185.000 × 0,10 + 0,08192 + 0,05 = 0,33292 USD
    expect(bound('standard', false)).toBeCloseTo(0.77692, 8);
    expect(bound('standard', true)).toBeCloseTo(0.33292, 8);
    // DEEP, Opus 5.5 (Eingabe 4, Cache schreiben 5, Cache lesen 0,20, Ausgabe 20 USD je Mio.), 16.000 Ausgabe-Tokens:
    // vorher 258.000 × 5 + 16.000 × 20 + 0,05 = 1,66 USD; nachher 73.000 × 5 + 185.000 × 0,20 + 0,32 + 0,05 = 0,772 USD
    expect(bound('deep', false)).toBeCloseTo(1.66, 8);
    expect(bound('deep', true)).toBeCloseTo(0.772, 8);
  });

  it('die Schätzung rechnet für STANDARD und DEEP genauso: erneutes Lesen zum Cache-Lesepreis, Rest unverändert', async () => {
    core = mockCore();
    for (const [mode, model] of [['standard', 'claude-sonnet-5-5'], ['deep', 'claude-opus-5-5']] as const) {
      const est = await estimate({ prompt: 'Wer leitet die Deutsche Bahn und seit wann?', mode, toolAccess: 'public', webSearch: true });
      const p = priceOf(model)!;
      const r = webReserve(5, est.inputTokens);
      expect(est.webSearch).toMatchObject({ reserveTokens: r.tokens, rereadTokens: r.reread, rereadAtCacheRead: true });
      const write = (est.inputTokens + r.results) * p.cacheWrite! / 1e6;
      const read = r.reread * p.cacheRead! / 1e6;
      const out = modeDef(mode).maxOutputTokens * p.out / 1e6;
      expect(est.cost.maxUsd!).toBeCloseTo(write + read + out + 0.05, 10);
      expect(est.webSearch.maxUsdWithoutCache!).toBeCloseTo((est.inputTokens + r.tokens) * p.cacheWrite! / 1e6 + out + 0.05, 10);
      expect(est.webSearch.maxUsdWithoutCache! / est.cost.maxUsd!).toBeGreaterThan(1.8);
      expect(est.notes.join(' ')).toContain(mode === 'standard' ? 'zum Cache-Lesepreis (0,10 statt 2,50 USD je 1 Mio. Tokens)' : 'zum Cache-Lesepreis (0,20 statt 5,00 USD je 1 Mio. Tokens)');
      expect(est.notes.join(' ')).toContain('Abgerechnet und auf Tages- und Monatsbudget angerechnet wird immer der echte Verbrauch.');
    }
  });

  it('ohne Prompt Caching wie bisher: alles zum Eingabepreis, Hinweis nennt den Grund', async () => {
    core = mockCore({ settings: { 'ai.promptCaching': false } });
    const est = await estimate({ prompt: 'Lage?', mode: 'standard', toolAccess: 'public', webSearch: true });
    const p = priceOf('claude-sonnet-5-5')!;
    expect(est.webSearch.rereadAtCacheRead).toBe(false);
    expect(est.cost.maxUsd!).toBeCloseTo((est.inputTokens + est.webSearch.reserveTokens) * p.in / 1e6 + est.maxOutputTokens * p.out / 1e6 + 0.05, 10);
    expect(est.cost.maxUsd!).toBeCloseTo(est.webSearch.maxUsdWithoutCache!, 10);
    expect(est.notes.join(' ')).toContain('alle zum höchsten Eingabepreis (Prompt Caching ist aus)');
    // eigener Preis ohne Cache-Lesepreis: kein Rabatt
    core = mockCore({ settings: { 'ai.prices': { 'claude-sonnet-5-5': { in: 2, out: 10 } } } });
    const own = await estimate({ prompt: 'Lage?', mode: 'standard', toolAccess: 'public', webSearch: true });
    expect(own.webSearch.rereadAtCacheRead).toBe(false);
    expect(own.cost.maxUsd!).toBeCloseTo(own.webSearch.maxUsdWithoutCache!, 10);
    expect(own.notes.join(' ')).toContain('kein Cache-Lesepreis bekannt');
  });

  it('die Budgetsperre vor dem Senden nutzt die mildere Obergrenze; danach zählt der echte Verbrauch hart', async () => {
    core = mockCore({ settings: { 'ai.budgetDailyUsd': 0.5 } });
    const req: SendRequest = { prompt: 'Wer leitet die Deutsche Bahn?', mode: 'standard', toolAccess: 'public', webSearch: true };
    const est = await estimate(req);
    expect(est.cost.maxUsd!).toBeLessThan(0.5);
    expect(est.webSearch.maxUsdWithoutCache!).toBeGreaterThan(0.5);   // nach der strengen Rechnung wäre die Frage gesperrt
    expect(est.blocked).toBeNull();
    // ohne Prompt Caching gilt die strenge Rechnung und sperrt
    core = mockCore({ settings: { 'ai.budgetDailyUsd': 0.5, 'ai.promptCaching': false } });
    expect((await estimate(req)).blocked).toMatchObject({ kind: 'budget', detail: { reason: 'request_too_expensive' } });

    // Die Antwort kostet mehr als angezeigt (kein Cache-Treffer): verbucht wird der echte Verbrauch, danach sperrt das Tagesbudget
    core = mockCore({ settings: { 'ai.budgetDailyUsd': 0.5 } });
    core.streams.push(searchReply({ usage: { input_tokens: 2, cache_creation_input_tokens: 200_000, output_tokens: 8_000, server_tool_use: { web_search_requests: 5 } } }));
    const r = await send({ ...req, confirm: (await estimate(req)).scopeHash });
    expect(r.status).toBe('done');
    expect(bodies(core)[0].max_tokens).toBe(modeDef('standard').maxOutputTokens);
    const [row] = await usageHistory();
    const p = priceOf('claude-sonnet-5-5')!;
    expect(row.costUsd).toBeCloseTo((2 * p.in + 200_000 * p.cacheWrite! + 8_000 * p.out) / 1e6 + 0.05, 10);
    expect(row.costUsd).toBeGreaterThan(0.5);
    const b = await budget();
    expect(b).toMatchObject({ blocked: 'day', reservedUsd: 0 });
    expect((await estimate({ ...req, webSearch: false })).blocked).toMatchObject({ kind: 'budget', detail: { reason: 'day' } });
  });

  it('im Aufruf selbst: Cache-Lesepreis nur mit automatischer Cache-Marke für den Verlauf', async () => {
    core = mockCore({ settings: { 'ai.budgetDailyUsd': 0.5 } });
    const base = { mode: 'standard' as const, purpose: 't', system: systemBlocks(), messages: [{ role: 'user' as const, content: 'x' }], webSearch: webSearchTool(), inputTokens: TYPICAL };
    // Einzelaufruf ohne Marke: erneutes Lesen zum vollen Preis, 0,78 USD Obergrenze > 0,5 USD Budget
    await expect(runMessage(base)).rejects.toMatchObject({ kind: 'budget', detail: { reason: 'request_too_expensive', webSearchUsd: 0.05 } });
    expect(core.streamed).toHaveLength(0);
    // mit Marke (wie im Chat): 0,33 USD Obergrenze, volle Ausgabe bezahlbar
    core.streams.push(reply.text('ok', { model: 'claude-sonnet-5-5' }));
    await expect(runMessage({ ...base, cacheConversation: true })).resolves.toMatchObject({ maxTokens: modeDef('standard').maxOutputTokens });
    expect(core.streamed).toHaveLength(1);
  });
});

describe('Ergebnisse, Webzitate, Verbrauch', () => {
  it('Suche mit Treffern: Webquellen mit URL, Titel und Abrufzeit, eigene Zählung, Kosten je Suche in ai_usage', async () => {
    core.streams.push(searchReply());
    const queries: (string | null)[] = [];
    const unsub = useChats.subscribe((s) => { for (const c of Object.values(s.byId)) if (c.streaming?.web?.query) queries.push(c.streaming.web.query); });
    const t0 = Date.now();
    const r = await ask('Wer ist Vorstandsvorsitzender der Deutschen Bahn und seit wann?', { toolAccess: 'none', webSearch: true });
    unsub();
    expect(r.status).toBe('done');
    if (r.status !== 'done') return;
    const m = r.message;
    expect(queries).toContain('Deutsche Bahn Vorstandsvorsitz');
    expect(m.webSearches).toHaveLength(1);
    const call = m.webSearches![0];
    expect(call).toMatchObject({ id: 'srvtoolu_a', query: 'Deutsche Bahn Vorstandsvorsitz', status: 'done', errorCode: null });
    expect(call.results.map((x) => [x.url, x.domain, x.title, x.pageAge])).toEqual([
      [DB_URL, 'deutschebahn.com', 'Vorstand | Deutsche Bahn', 'December 18, 2026'],
      [WIKI_URL, 'de.wikipedia.org', 'Deutsche Bahn – Wikipedia', null],
    ]);
    expect(call.retrievedAt).toBeGreaterThanOrEqual(t0);
    expect(m.webSources).toEqual([{
      n: 1, kind: 'web', url: DB_URL, rawUrl: DB_URL, domain: 'deutschebahn.com', title: 'Vorstand | Deutsche Bahn', citedText: 'Vorsitzende des Vorstands der Deutschen Bahn AG',
      retrievedAt: call.retrievedAt, pageAge: 'December 18, 2026', query: 'Deutsche Bahn Vorstandsvorsitz',
    }]);
    // Webzitate sind keine Dokumentquellen: eigene Zählung, nichts „unbelegt“
    expect(m.sources).toEqual([]);
    expect(m.segments!.find((s) => s.webRefs)).toMatchObject({ refs: [], webRefs: [1] });
    expect(m.foreign).toBe(true);
    expect(m.usage).toMatchObject({ webSearches: 1 });
    const [row] = await usageHistory();
    expect(row).toMatchObject({ purpose: 'chat (1 Websuche)', webSearches: 1, priceKnown: true });
    const tokens = costOf({ input: 20_000, output: 300, cacheRead: 0, cacheWrite: 0 }, priceOf('claude-haiku-5-5')).usd;
    expect(row.costUsd).toBeCloseTo(tokens + 0.01, 10);
    expect(sumUsage([row]).webSearches).toBe(1);
    expect(useChats.getState().byId[r.convId].totals.webSearches).toBe(1);
    // nur Websuche freigegeben: fester Hinweis vor der Frage, `tool_choice` nicht `none`
    const sent = bodies(core)[0];
    expect(sent.tool_choice).toBeUndefined();
    const texts = (sent.messages.at(-1).content as any[]).map((b) => b.text);
    expect(texts.slice(-2)).toEqual([WEB_ONLY_NOTICE, 'Wer ist Vorstandsvorsitzender der Deutschen Bahn und seit wann?']);
  });

  it('Folgefrage: Suchaufruf, Ergebnisse (encrypted_content) und Webzitat (encrypted_index) gehen unverändert zurück', async () => {
    core.streams.push(searchReply(), reply.text('Seit 2025.'));
    const first = await ask('Wer leitet die DB?', { webSearch: true });
    await ask('Und seit wann?', { convId: first.convId, webSearch: true });
    const sent = bodies(core)[1].messages[1].content as any[];
    expect(sent.find((b) => b.type === 'server_tool_use')).toEqual({ type: 'server_tool_use', id: 'srvtoolu_a', name: 'web_search', input: { query: 'Deutsche Bahn Vorstandsvorsitz' }, caller: { type: 'direct' } });
    expect(sent.find((b) => b.type === 'web_search_tool_result')).toEqual({
      type: 'web_search_tool_result', tool_use_id: 'srvtoolu_a', caller: { type: 'direct' },
      content: [webResult(DB_URL, 'Vorstand | Deutsche Bahn'), webResult(WIKI_URL, 'Deutsche Bahn – Wikipedia', { page_age: null })],
    });
    expect(sent.find((b) => b.type === 'text' && b.citations)).toMatchObject({ citations: [webCitation(DB_URL, 'Vorstand | Deutsche Bahn', 'Vorsitzende des Vorstands der Deutschen Bahn AG')] });
  });

  it('Fehler des Server-Werkzeugs (HTTP 200 mit Fehlerobjekt) und „keine Treffer“ sind getrennte Zustände; Fehler kosten nichts', async () => {
    core.streams.push(reply.message({
      blocks: [
        { type: 'server_tool_use', id: 'srvtoolu_e', input: { query: 'a' } },
        { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_e', content: { type: 'web_search_tool_result_error', error_code: 'too_many_requests' } },
        { type: 'server_tool_use', id: 'srvtoolu_0', input: { query: 'b' } },
        { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_0', content: [] },
        { type: 'text', text: 'Die Suche war nicht erfolgreich.' },
      ],
      usage: { server_tool_use: { web_search_requests: 1 } },
    }));
    const r = await ask('Suche', { webSearch: true });
    if (r.status !== 'done') throw new Error(r.status);
    expect(r.message.webSearches!.map((c) => [c.id, c.status, c.errorCode, c.results.length])).toEqual([['srvtoolu_e', 'error', 'too_many_requests', 0], ['srvtoolu_0', 'empty', null, 0]]);
    expect(r.message.webSearches![0].errorText).toMatch(/begrenzt/);
    expect(r.message.error).toBeUndefined();
    expect((await usageHistory())[0]).toMatchObject({ purpose: 'chat (1 Websuche)', webSearches: 1 });
  });

  it('Abbruch nach angekommenem Suchergebnis: die Suche wird mitverbucht (geschätzt gekennzeichnet)', async () => {
    const events = messageEvents({ blocks: [
      { type: 'server_tool_use', id: 'srvtoolu_x', input: { query: 'x' } },
      { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_x', content: [webResult(DB_URL, 'DB')] },
      { type: 'text', text: 'Teil' },
    ] });
    core.streams.push({ kind: 'hang', body: sse(events.slice(0, -2)) });
    const unsub = useChats.subscribe((s) => { for (const c of Object.values(s.byId)) if (c.streaming?.web?.done) { unsub(); import('./chat').then((m) => m.abort(c.convId)); } });
    const r = await ask('Suche', { webSearch: true });
    expect(r).toMatchObject({ status: 'error', error: { kind: 'aborted' } });
    const [row] = await usageHistory();
    expect(row.purpose).toBe('chat (abgebrochen, geschätzt, 1 Websuche)');
    expect(row.webSearches).toBe(1);
    expect(row.costUsd).toBeGreaterThan(0.01);
  });
});

describe('pause_turn', () => {
  const paused = (id: string) => reply.message({
    blocks: [{ type: 'server_tool_use', id, input: { query: id } }, { type: 'web_search_tool_result', tool_use_id: id, content: [webResult(`https://example.org/${id}`, id)] }, { type: 'text', text: `Zwischenstand ${id}. ` }],
    stop_reason: 'pause_turn', usage: { server_tool_use: { web_search_requests: 1 } },
  });

  it('wird fortgesetzt: Antwort unverändert anhängen, ohne neue Nutzernachricht, mit denselben Werkzeugen', async () => {
    core.streams.push(paused('srvtoolu_p1'), reply.text('Fertig.'));
    const r = await ask('Lange Recherche', { webSearch: true });
    expect(r.status).toBe('done');
    const [b1, b2] = bodies(core);
    expect(core.streamed).toHaveLength(2);
    expect(b2.tools).toEqual(b1.tools);
    expect(b2.messages).toHaveLength(b1.messages.length + 1);
    expect(b2.messages.at(-1).role).toBe('assistant');
    expect(b2.messages.at(-1).content.map((b: any) => b.type)).toEqual(['server_tool_use', 'web_search_tool_result', 'text']);
    const msgs = useChats.getState().byId[r.convId].messages;
    expect(msgs.map((m) => [m.kind, m.stopReason ?? null, m.error?.kind ?? null])).toEqual([['prompt', null, null], ['answer', 'pause_turn', null], ['answer', 'end_turn', null]]);
  });

  it('höchstens drei Fortsetzungen je Frage, danach Hinweis; „Erneut versuchen“ setzt fort', async () => {
    core.streams.push(paused('srvtoolu_1'), paused('srvtoolu_2'), paused('srvtoolu_3'), paused('srvtoolu_4'));
    const r = await ask('Sehr lange Recherche', { webSearch: true });
    expect(r.status).toBe('done');
    expect(core.streamed).toHaveLength(4);
    if (r.status === 'done') expect(r.message).toMatchObject({ stopReason: 'pause_turn', error: { kind: 'truncated' } });
    core.streams.push(reply.text('Endlich fertig.'));
    const again = await retry(r.convId);
    expect(again.status).toBe('done');
    expect(core.streamed).toHaveLength(5);
    expect(bodies(core)[4].messages.at(-1).role).toBe('assistant');
    // vier Suchen dieser Frage zählen gegen `max_uses`: Die Budgetrücklage des fünften Aufrufs gilt nur noch für eine Suche
    expect(useChats.getState().byId[r.convId].totals.webSearches).toBe(4);
  });
});

describe('Werkzeuge und Verlauf', () => {
  it('nur Websuche freigegeben: ein trotzdem gerufenes Anwendungswerkzeug wird abgelehnt, danach tool_choice none', async () => {
    core.streams.push(reply.message({ blocks: [{ type: 'tool_use', id: 'toolu_n', name: 'search_public_events', input: { scope: 'DE' } }] }), reply.text('Nur Web.'));
    const r = await ask('Was ist los?', { toolAccess: 'none', webSearch: true });
    expect(r.status).toBe('done');
    const [b1, b2] = bodies(core);
    expect(b1.tool_choice).toBeUndefined();
    expect(b2.tool_choice).toEqual({ type: 'none' });
    const result = (b2.messages.at(-1).content as any[])[0];
    expect(result).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_n', is_error: true });
    expect(result.content).toMatch(/nur die Websuche/);
    expect(core.calls.filter((c) => c.cmd === 'repo.list' && c.args.table === 'news_articles')).toHaveLength(0);
  });

  it('wartet ein Suchaufruf auf sein Ergebnis (gemischte Runde), sperrt die letzte Runde die Werkzeuge nicht', async () => {
    core = mockCore({ settings: { 'ai.maxToolRounds': 1 } });
    core.streams.push(
      reply.message({ blocks: [{ type: 'server_tool_use', id: 'srvtoolu_m', input: { query: 'Sturmflut Kiel' } }, { type: 'tool_use', id: 'toolu_m', name: 'search_public_events', input: { scope: 'DE' } }] }),
      reply.message({ blocks: [{ type: 'web_search_tool_result', tool_use_id: 'srvtoolu_m', content: [webResult('https://example.org/flut', 'Flut')] }, { type: 'text', text: 'Ergebnis.' }], usage: { server_tool_use: { web_search_requests: 1 } } }),
    );
    const r = await ask('Sturmflut?', { webSearch: true });
    expect(r.status).toBe('done');
    expect(bodies(core)[1].tool_choice).toBeUndefined();
    if (r.status === 'done') expect(r.message.webSearches).toMatchObject([{ id: 'srvtoolu_m', query: 'Sturmflut Kiel', status: 'done' }]);
  });

  it('Denkblöcke aus Fragen vor einem Wechsel der Werkzeugliste entfallen, danach gelten sie wieder', async () => {
    core.streams.push(
      reply.message({ blocks: [{ type: 'thinking', thinking: '', signature: 'sig-1' }, { type: 'text', text: 'eins' }] }),
      reply.message({ blocks: [{ type: 'thinking', thinking: '', signature: 'sig-2' }, { type: 'text', text: 'zwei' }] }),
      reply.text('drei'),
    );
    const a = await ask('Frage eins');
    await ask('Frage zwei', { convId: a.convId, webSearch: true });
    await ask('Frage drei', { convId: a.convId, webSearch: true });
    const [, b2, b3] = bodies(core).map((b) => JSON.stringify(b.messages));
    expect(b2).not.toContain('sig-1');
    expect(b2).toContain('eins');
    expect(b3).not.toContain('sig-1');
    expect(b3).toContain('sig-2');
  });

  it('Modell ohne Websuche laut Modellliste: nichts wird gesendet, Hinweis zur Modellwahl', async () => {
    core.models = [modelInfo('claude-haiku-5-5', { webSearch: false }), modelInfo('claude-sonnet-5-5'), modelInfo('claude-opus-5-5')];
    core.streams.push(reply.text('nie'));
    const r = await ask('x', { webSearch: true });
    expect(r).toMatchObject({ status: 'error', error: { kind: 'model_required', detail: { reason: 'web_search_unsupported' } } });
    expect(core.streamed).toHaveLength(0);
    expect((await estimate({ prompt: 'x', mode: 'fast', webSearch: true })).blocked).toMatchObject({ kind: 'model_required' });
  });

  it('nie im Hintergrund', async () => {
    const est = await estimate({ prompt: 'x', mode: 'fast', webSearch: true, background: true });
    expect(est.blocked).toMatchObject({ kind: 'disabled' });
  });
});

describe('Vorschläge aus Webquellen', () => {
  async function webAnswer() {
    core.streams.push(searchReply());
    const r = await ask('Wer leitet die DB?', { webSearch: true });
    if (r.status !== 'done') throw new Error(r.status);
    return r;
  }

  it('nichts gelangt von selbst in Akten; der Nutzer legt einen Vorschlag mit URL an und übernimmt ihn einzeln', async () => {
    const r = await webAnswer();
    expect(core.db.rows('ai_proposals')).toHaveLength(0);
    expect(core.db.rows('claims')).toHaveLength(0);
    const p = await proposeFromWeb({ convId: r.convId, messageId: r.message.id, source: 1, kind: 'fact', value: 'Die DB wird von einer Vorstandsvorsitzenden geleitet.' });
    expect(p).toMatchObject({
      kind: 'fact', status: 'pending', origin: 'web', verified: false, quote: 'Vorsitzende des Vorstands der Deutschen Bahn AG', documentId: null,
      web: { url: DB_URL, title: 'Vorstand | Deutsche Bahn', domain: 'deutschebahn.com', conversationId: r.convId, messageId: r.message.id },
    });
    expect(p.rationale).toMatch(/Aus der Websuche übernommen/);
    expect((await listProposals({ status: 'pending' })).map((x) => x.origin)).toEqual(['web']);
    const d = await acceptProposal(p.id);
    expect(d).toMatchObject({ status: 'accepted', unsupported: false, webSource: true });
    expect(core.db.rows('claims')).toHaveLength(1);
    expect(core.db.rows('evidence')).toEqual([expect.objectContaining({ url: DB_URL, quote: 'Vorsitzende des Vorstands der Deutschen Bahn AG', document_id: null })]);
  });

  it('Objekt aus der Webquelle: gleichnamige Objekte verlangen eine Auswahl', async () => {
    const r = await webAnswer();
    core.db.rows('entities').push({ id: 'e-db', type: 'company', name: 'Deutsche Bahn AG', norm_name: 'deutsche bahn ag', merged_into: null, created_at: 1, updated_at: 1 });
    const p = await proposeFromWeb({ convId: r.convId, messageId: r.message.id, source: 1, kind: 'entity', name: 'Deutsche Bahn AG', entityType: 'company' });
    expect(await acceptProposal(p.id)).toMatchObject({ status: 'needs_decision', reason: 'possible_duplicate' });
    expect(await acceptProposal(p.id, { entityId: 'e-db' })).toMatchObject({ status: 'accepted', webSource: true });
    expect(core.db.rows('evidence')).toEqual([expect.objectContaining({ entity_id: 'e-db', url: DB_URL })]);
  });

  it('ungültige Angaben werden abgewiesen', async () => {
    const r = await webAnswer();
    const base = { convId: r.convId, messageId: r.message.id, source: 1 };
    await expect(proposeFromWeb({ ...base, source: 9, kind: 'fact', value: 'x' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(proposeFromWeb({ ...base, kind: 'contradiction' as never, value: 'x' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(proposeFromWeb({ ...base, convId: 'andere', kind: 'fact', value: 'x' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(proposeFromWeb({ ...base, kind: 'entity', name: 'X', entityType: 'person' })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(proposeFromWeb({ ...base, kind: 'fact', value: '   ' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(core.db.rows('ai_proposals')).toHaveLength(0);
  });
});
