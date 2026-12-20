/** Preise, Kosten und die harte Budgetsperre vor dem Senden. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ABORT_OUTPUT_ALLOWANCE, assertBudget, budget, CHARS_PER_TOKEN, costOf, estimateTokens, partialUsage, purposeParts, recordUsage, releaseReservation,
  resetReservations, sumUsage, usageHistory, usagePurpose, worstCaseUsd,
} from './budget';
import { resetClientState, runMessage, setSleep } from './client';
import { estimate, HISTORY_TOKENS, resetChats, send } from './chat';
import { DEFAULT_CONTRADICTION_TOKENS } from './contradictions';
import { DEFAULT_EXTRACT_TOKENS } from './extract';
import { DEFAULT_CONTEXT_TOKENS } from './rag';
import { DEFAULT_SUMMARY_TOKENS } from './summary';
import { resetModels } from './models';
import { PRICE_TABLE, priceFor, priceOf } from './prices';
import { systemBlocks } from './prompt';
import { resetClient } from './transport';
import { mockCore, reply, type MockCore } from './test-util';

let core: MockCore;
const NOW = Date.now();
const spent = (usd: number, at = NOW - 1000) => ({ id: `u${usd}-${at}`, at, model: 'claude-haiku-5-5', purpose: 'chat', conversation_id: null, input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: usd, price_known: 1 });

beforeEach(() => {
  resetModels(); resetClientState(); resetReservations(); resetClient(); resetChats();
  setSleep(async () => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Preise', () => {
  it('Tabelle nach der Referenz, eigener Eintrag hat Vorrang, unbekanntes Modell ohne Preis', () => {
    core = mockCore({ settings: { 'ai.prices': { 'claude-opus-5-5': { in: 3, out: 15 } } } });
    expect(priceOf('claude-fable-5-2')).toMatchObject({ in: 8, out: 40, cacheRead: 0.2, cacheWrite: 10, source: 'table', derived: [] });
    expect(priceOf('claude-sonnet-5-5')).toMatchObject({ in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5, derived: ['cacheWrite'] });
    expect(priceOf('claude-opus-5-5')).toMatchObject({ in: 3, out: 15, source: 'user', cacheRead: null });
    expect(priceOf('claude-haiku-4-5')).toBeNull();
    expect(Object.keys(PRICE_TABLE)).toContain('claude-haiku-5-5');
  });

  it('Stufenpreis von Haiku 5.5 ab 100.000 Eingabe-Tokens', () => {
    core = mockCore();
    const p = priceOf('claude-haiku-5-5')!;
    expect(priceFor(p, 100_000)).toMatchObject({ in: 0.1, out: 0.5 });
    expect(priceFor(p, 100_001)).toMatchObject({ in: 0.5, out: 2.5 });
    expect(costOf({ input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }, p).usd).toBeCloseTo(0.5);
  });

  it('Kosten mit Cache-Anteilen; ohne Preis unbekannt', () => {
    core = mockCore();
    const p = priceOf('claude-opus-5-5')!;
    expect(costOf({ input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 }, p)).toEqual({ usd: 4 + 20 + 0.2 + 5, known: true });
    expect(costOf({ input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, null)).toEqual({ usd: 0, known: false });
    // Obergrenze rechnet jede Eingabe zum Cache-Schreibpreis
    expect(worstCaseUsd(p, 1_000_000, 0, true)).toBeCloseTo(5);
    expect(worstCaseUsd(p, 1_000_000, 0, false)).toBeCloseTo(4);
    // Ausnahme Websuche: erneut gelesene Tokens mit Prompt Caching zum Cache-Lesepreis, ohne Prompt Caching zum Eingabepreis
    expect(worstCaseUsd(p, 1_000_000, 1_000, true, 400_000)).toBeCloseTo(0.6 * 5 + 0.4 * 0.2 + 0.02, 10);
    expect(worstCaseUsd(p, 1_000_000, 1_000, false, 400_000)).toBeCloseTo(4 + 0.02, 10);
    expect(worstCaseUsd(p, 1_000_000, 0, true, 5_000_000)).toBeCloseTo(0.2, 10);   // höchstens die ganze Eingabe
    expect(worstCaseUsd(p, 1_000_000, 0, true, -5)).toBeCloseTo(5, 10);
  });

  it('erneutes Lesen ohne bekannten Cache-Lesepreis: kein Rabatt; Stufenpreis nach der ganzen Eingabe', () => {
    core = mockCore({ settings: { 'ai.prices': { 'claude-opus-5-5': { in: 3, out: 15 } } } });
    expect(worstCaseUsd(priceOf('claude-opus-5-5')!, 1_000_000, 0, true, 400_000)).toBeCloseTo(3.75, 10);
    // Haiku 5.5 über 100.000 Tokens: Cache lesen 0,05, Cache schreiben 0,625 USD je Mio.
    expect(worstCaseUsd(priceOf('claude-haiku-5-5')!, 200_000, 0, true, 100_000)).toBeCloseTo((100_000 * 0.625 + 100_000 * 0.05) / 1e6, 10);
  });

  it('assertBudget reserviert das erneute Lesen zum Cache-Lesepreis, nur soweit es in der Rücklage steckt', async () => {
    core = mockCore({ settings: { 'ai.budgetDailyUsd': 10 } });
    // Opus 5.5: 100.000 Eingabe, Rücklage 300.000, davon 200.000 erneut gelesen, 1.000 Ausgabe, Suchen 0,05 USD
    const a = await assertBudget('claude-opus-5-5', 100_000, 1_000, Date.now(), { usd: 0.05, inputTokens: 300_000, rereadTokens: 200_000 });
    expect(a.reservedUsd).toBeCloseTo((200_000 * 5 + 200_000 * 0.2 + 1_000 * 20) / 1e6 + 0.05, 10);
    releaseReservation(a.reservationId);
    const capped = await assertBudget('claude-opus-5-5', 100_000, 1_000, Date.now(), { inputTokens: 300_000, rereadTokens: 900_000 });
    expect(capped.reservedUsd).toBeCloseTo((100_000 * 5 + 300_000 * 0.2 + 1_000 * 20) / 1e6, 10);
  });
});

describe('Harte Sperre', () => {
  it('Tagesbudget erreicht: gesperrt, auch wenn das Monatsbudget reicht', async () => {
    core = mockCore({ seed: { ai_usage: [spent(2)] }, settings: { 'ai.budgetDailyUsd': 2, 'ai.budgetMonthlyUsd': 20 } });
    await expect(assertBudget('claude-haiku-5-5', 100, 1000)).rejects.toMatchObject({ kind: 'budget', detail: { reason: 'day' } });
  });

  it('Monatsbudget erreicht: gesperrt', async () => {
    const lastWeek = NOW - 3 * 86_400_000;
    const sameMonth = new Date(lastWeek).getMonth() === new Date(NOW).getMonth() ? lastWeek : NOW - 1000;
    core = mockCore({ seed: { ai_usage: [spent(20, sameMonth)] }, settings: { 'ai.budgetDailyUsd': 50, 'ai.budgetMonthlyUsd': 20 } });
    await expect(assertBudget('claude-haiku-5-5', 100, 1000)).rejects.toMatchObject({ kind: 'budget', detail: { reason: 'month' } });
  });

  it('kürzt max_tokens auf den bezahlbaren Rest und sperrt unter dem Minimum', async () => {
    // Opus 5.5: Ausgabe 20 USD je Mio. Rest 0,01 USD → höchstens 500 Ausgabe-Tokens abzüglich Eingabe
    core = mockCore({ settings: { 'ai.budgetDailyUsd': 0.01, 'ai.budgetMonthlyUsd': 20, 'ai.promptCaching': false } });
    const a = await assertBudget('claude-opus-5-5', 0, 8000);
    expect(a.maxOutputTokens).toBe(500);
    releaseReservation(a.reservationId);
    await expect(assertBudget('claude-opus-5-5', 2400, 8000)).rejects.toMatchObject({ kind: 'budget', detail: { reason: 'request_too_expensive' } });
  });

  it('Preis unbekannt sperrt ohne ausdrückliche Freigabe; mit Freigabe gilt das Token-Budget', async () => {
    core = mockCore();
    await expect(assertBudget('claude-haiku-4-5', 10, 100)).rejects.toMatchObject({ kind: 'budget', detail: { reason: 'price_unknown' } });
    core = mockCore({ settings: { 'ai.allowUnknownPrice': true, 'ai.budgetDailyTokens': 1000 } });
    const a = await assertBudget('claude-haiku-4-5', 300, 2000);
    expect(a).toMatchObject({ basis: 'tokens', maxOutputTokens: 700 });
  });

  it('gleichzeitige Anfragen teilen sich den Rest (Reservierung)', async () => {
    core = mockCore({ settings: { 'ai.budgetDailyUsd': 0.02, 'ai.promptCaching': false } });
    const first = await assertBudget('claude-opus-5-5', 0, 1000);     // 0,02 USD reserviert
    expect(first.maxOutputTokens).toBe(1000);
    expect((await budget()).day.remainingUsd).toBeCloseTo(0);
    await expect(assertBudget('claude-opus-5-5', 0, 1000)).rejects.toMatchObject({ kind: 'budget' });
    releaseReservation(first.reservationId);
    await expect(assertBudget('claude-opus-5-5', 0, 1000)).resolves.toMatchObject({ maxOutputTokens: 1000 });
  });

  it('ein Aufruf über dem Budget geht nicht hinaus; die Schätzung nennt die Sperre', async () => {
    core = mockCore({ seed: { ai_usage: [spent(5)] }, settings: { 'ai.budgetDailyUsd': 5 } });
    core.streams.push(reply.text('nie'));
    await expect(runMessage({ mode: 'fast', purpose: 't', system: systemBlocks(), messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({ kind: 'budget' });
    const est = await estimate({ prompt: 'Lage?', mode: 'fast' });
    expect(est.blocked).toMatchObject({ kind: 'budget' });
    const r = await send({ prompt: 'Lage?', mode: 'fast', confirm: est.scopeHash });
    expect(r).toMatchObject({ status: 'error', error: { kind: 'budget' } });
    expect(core.streamed).toHaveLength(0);
  });

  it('die Schätzung vor dem Senden rechnet mit der kalibrierten Größe und sagt das', async () => {
    core = mockCore();
    const est = await estimate({ prompt: 'Hallo', mode: 'fast', toolAccess: 'none' });
    expect(est.inputTokens).toBe(estimateTokens(est.chars));
    expect(est.notes.join(' ')).toContain('1,6 Zeichen');
  });

  it('die Reservierung wird nach dem Aufruf freigegeben und der echte Verbrauch zählt', async () => {
    core = mockCore({ settings: { 'ai.budgetDailyUsd': 1 } });
    core.streams.push(reply.text('ok', { usage: { input_tokens: 1_000_000, output_tokens: 0 } }));
    await runMessage({ mode: 'fast', purpose: 't', system: systemBlocks(), messages: [{ role: 'user', content: 'x' }] });
    const b = await budget();
    expect(b.reservedUsd).toBe(0);
    expect(b.day.spentUsd).toBeCloseTo(0.5);   // Haiku 5.5 über 100.000 Tokens: 0,50 USD je Mio.
  });
});

/**
 * Befund 2 des Live-Tests vom 18.12.2026 (docs/TESTPROTOKOLL-KI.md): Die alte Schätzung ceil(Zeichen / 3) lag rund ein Drittel
 * unter dem echten Wert. Die Zeichenzahl der damaligen Anfragen ist nur über die alte Schätzung bekannt; gerechnet wird mit der
 * kleinsten Zeichenzahl, die zu ihr passt (ungünstigster Fall für die neue Schätzung).
 */
describe('Kalibrierung der lokalen Token-Schätzung', () => {
  const CASES = [
    { name: 'Chat „Hallo“, System und 14 strenge Werkzeuge (count_tokens)', oldEstimate: 6_271, real: 9_290 },
    { name: 'Chat ohne strict (höchste echte Eingabe 9.083–9.107)', oldEstimate: 6_054, real: 9_107 },
    { name: 'Extraktion FAST, Haiku 5.5 (645 + 2.173)', oldEstimate: 1_690, real: 2_818 },
    { name: 'Widersprüche STANDARD, Sonnet 5.5 (1.136 + 1.911)', oldEstimate: 1_833, real: 3_047 },
  ];

  it('liegt in allen belegten Fällen über dem echten Wert, mit mindestens 10 % Abstand', () => {
    expect(CHARS_PER_TOKEN).toBe(1.6);
    for (const c of CASES) {
      const chars = 3 * c.oldEstimate - 2;
      expect(Math.ceil(chars / 3), c.name).toBe(c.oldEstimate);
      expect(c.oldEstimate, `${c.name}: alte Schätzung zu niedrig`).toBeLessThan(c.real);
      expect(estimateTokens(chars), c.name).toBeGreaterThan(c.real);
      expect(estimateTokens(chars) / c.real, c.name).toBeGreaterThan(1.1);
    }
  });

  it('Textbudgets bleiben in Zeichen gleich: nur die angezeigte Tokenzahl ändert sich', () => {
    expect(DEFAULT_CONTEXT_TOKENS * CHARS_PER_TOKEN).toBe(18_000);
    expect(DEFAULT_EXTRACT_TOKENS * CHARS_PER_TOKEN).toBe(36_000);
    expect(DEFAULT_SUMMARY_TOKENS * CHARS_PER_TOKEN).toBe(36_000);
    expect(DEFAULT_CONTRADICTION_TOKENS * CHARS_PER_TOKEN).toBe(48_000);
    expect(HISTORY_TOKENS * CHARS_PER_TOKEN).toBe(90_000);
  });
});

/** Befund 4 des Live-Tests (Abbruch): ohne `message_delta` fehlt der Endwert der Ausgabe; lieber zu viel verbuchen und kennzeichnen. */
describe('Verbrauch nach Abbruch', () => {
  const started = { input_tokens: 4, output_tokens: 8, cache_read_input_tokens: 9_003, cache_creation_input_tokens: 134 };

  it('mit message_delta genau, ohne geschätzt: gemeldet + empfangene Zeichen + Pauschale, höchstens max_tokens', () => {
    expect(partialUsage({ connected: true, reported: { ...started, output_tokens: 57 }, final: true, outputChars: 999, inputTokens: 1, maxOutputTokens: 4096 }))
      .toEqual({ usage: { input: 4, output: 57, cacheRead: 9_003, cacheWrite: 134 }, estimated: false });
    // Live-Test Schritt 11: message_start mit 8 Ausgabe-Tokens, danach etwa 40 Zeichen Text
    const live = partialUsage({ connected: true, reported: started, final: false, outputChars: 40, inputTokens: 1, maxOutputTokens: 4096 })!;
    expect(live).toEqual({ usage: { input: 4, output: 8 + 25 + ABORT_OUTPUT_ALLOWANCE, cacheRead: 9_003, cacheWrite: 134 }, estimated: true });
    expect(live.usage.output).toBeGreaterThan(8);
    expect(partialUsage({ connected: true, reported: started, final: false, outputChars: 100_000, inputTokens: 1, maxOutputTokens: 300 })!.usage.output).toBe(300);
  });

  it('vor message_start nur, wenn der Anbieter die Anfrage angenommen hat', () => {
    expect(partialUsage({ connected: false, reported: null, final: false, outputChars: 0, inputTokens: 5000, maxOutputTokens: 4096 })).toBeNull();
    expect(partialUsage({ connected: true, reported: null, final: false, outputChars: 0, inputTokens: 5000, maxOutputTokens: 4096 }))
      .toEqual({ usage: { input: 5000, output: ABORT_OUTPUT_ALLOWANCE, cacheRead: 0, cacheWrite: 0 }, estimated: true });
  });

  it('Kennzeichnung im Zweck und in der Verbrauchshistorie', async () => {
    core = mockCore();
    expect(usagePurpose('chat', 'aborted', true)).toBe('chat (abgebrochen, geschätzt)');
    expect(usagePurpose('chat', 'aborted')).toBe('chat (abgebrochen)');
    expect(usagePurpose('extract', 'failed', true)).toBe('extract (fehlgeschlagen, geschätzt)');
    expect(usagePurpose('chat', 'done')).toBe('chat');
    expect(purposeParts('chat (abgebrochen, geschätzt)')).toEqual({ base: 'chat', outcome: 'aborted', estimated: true, webSearches: 0 });
    expect(purposeParts('chat (Live-Test DEEP)')).toEqual({ base: 'chat (Live-Test DEEP)', outcome: 'done', estimated: false, webSearches: 0 });
    // Websuchen stehen mit ihrer Zahl im Zweck (die Tabelle hat keine eigene Spalte)
    expect(usagePurpose('chat', 'done', false, 2)).toBe('chat (2 Websuchen)');
    expect(usagePurpose('chat', 'aborted', true, 1)).toBe('chat (abgebrochen, geschätzt, 1 Websuche)');
    expect(purposeParts('chat (abgebrochen, geschätzt, 1 Websuche)')).toEqual({ base: 'chat', outcome: 'aborted', estimated: true, webSearches: 1 });
    expect(purposeParts('chat (3 Websuchen)')).toEqual({ base: 'chat', outcome: 'done', estimated: false, webSearches: 3 });
    await recordUsage({ model: 'claude-haiku-5-5', purpose: usagePurpose('chat', 'aborted', true), usage: { input: 4, output: 289, cacheRead: 9_003, cacheWrite: 134 } });
    await recordUsage({ model: 'claude-haiku-5-5', purpose: 'chat', usage: { input: 4, output: 29, cacheRead: 9_079, cacheWrite: 412 } });
    const rows = await usageHistory();
    expect(rows.map((r) => r.estimated).sort()).toEqual([false, true]);
    expect(sumUsage(rows).estimatedRequests).toBe(1);
  });
});
