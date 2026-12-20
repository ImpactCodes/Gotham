/** Anfrageform nach der Referenz, Fehlerarten, Wiederholungen, Abbruch und Sperren: alles gegen nachgebildete SSE-Antworten. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ABORT_OUTPUT_ALLOWANCE, estimateTokens, resetReservations, usageHistory } from './budget';
import { countTokens, rateLimitPausedUntil, requestChars, resetClientState, runMessage, runStructured, setSleep } from './client';
import { resetModels } from './models';
import { systemBlocks } from './prompt';
import { optionalParamCount, STRICT_OPTIONAL_PARAMS_LIMIT, toolDefinitions } from './tools';
import { resetClient, SECRET_PLACEHOLDER } from './transport';
import { mockCore, reply, type MockCore } from './test-util';

let core: MockCore;
const user = (text: string) => [{ role: 'user' as const, content: text }];
const run = (extra: Partial<Parameters<typeof runMessage>[0]> = {}) => runMessage({ mode: 'fast', purpose: 'test', system: systemBlocks(), messages: user('Hallo'), ...extra });

beforeEach(() => {
  resetModels(); resetClientState(); resetReservations(); resetClient();
  setSleep(async () => {});
  core = mockCore();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Anfrageform', () => {
  it('streamt über den Kern mit Platzhalter, fester Cache-Marke und ohne verbotene Parameter', async () => {
    core.streams.push(reply.text('Antwort'));
    const r = await run({ tools: toolDefinitions(), cacheConversation: true });
    expect(r.message.content).toMatchObject([{ type: 'text', text: 'Antwort' }]);
    expect(core.streamed).toHaveLength(1);
    const { req, body } = core.streamed[0];
    expect(req.url).toBe('https://api.anthropic.com/v1/messages');
    expect(req.headers?.authorization).toBe(`Bearer ${SECRET_PLACEHOLDER}`);
    expect(Object.keys(req.headers ?? {})).not.toContain('x-api-key');
    expect(body.stream).toBe(true);
    expect(body.model).toBe('claude-haiku-5-5');
    // adaptives Denken ist Standard: kein thinking, kein budget_tokens, keine Sampling-Parameter, kein erzwungenes tool_choice
    for (const k of ['thinking', 'temperature', 'top_p', 'top_k', 'tool_choice']) expect(body).not.toHaveProperty(k);
    expect(JSON.stringify(body)).not.toContain('budget_tokens');
    expect(body.output_config).toEqual({ effort: 'low' });
    expect(body.system.at(-1).cache_control).toEqual({ type: 'ephemeral' });
    expect(body.cache_control).toEqual({ type: 'ephemeral' });
    // höchstens 4 Cache-Marken
    expect(JSON.stringify(body).match(/"cache_control"/g)!.length).toBeLessThanOrEqual(4);
    expect(body.tools.every((t: any) => t.eager_input_streaming === true)).toBe(true);
    // strict nur bis zur Grenze der API (Befund 1 des Live-Tests): Summe der optionalen Parameter strenger Werkzeuge ≤ 24
    const strict = body.tools.filter((t: any) => t.strict === true);
    expect(strict.length).toBeGreaterThan(0);
    expect(strict.reduce((n: number, t: any) => n + optionalParamCount(t.input_schema), 0)).toBeLessThanOrEqual(STRICT_OPTIONAL_PARAMS_LIMIT);
    // Verbrauch verbucht
    expect(core.db.rows('ai_usage')).toHaveLength(1);
    expect(core.db.rows('ai_usage')[0]).toMatchObject({ model: 'claude-haiku-5-5', input_tokens: 1000, output_tokens: 50, price_known: 1 });
  });

  it('sendet effort nur, wenn die Modellliste die Stufe nennt', async () => {
    core.models = core.models.map((m: any) => ({ ...m, capabilities: { ...m.capabilities, effort: { supported: false } } }));
    core.streams.push(reply.text('x'));
    await run();
    expect(core.streamed[0].body).not.toHaveProperty('output_config');
  });

  it('strukturierte Ausgabe: Schema in API-Form, Ergebnis lokal streng geprüft', async () => {
    const schema = { type: 'object' as const, additionalProperties: false as const, required: ['n'], properties: { n: { type: 'integer' as const, minimum: 1, maximum: 3 } } };
    core.streams.push(reply.json({ n: 2 }), reply.json({ n: 7 }), reply.text('kein json'), reply.json({ n: 1 }, { stop_reason: 'max_tokens' }));
    expect((await runStructured<{ n: number }>({ mode: 'fast', purpose: 't', system: systemBlocks(), messages: user('x'), outputSchema: schema })).data).toEqual({ n: 2 });
    const format = core.streamed[0].body.output_config.format;
    expect(format.type).toBe('json_schema');
    expect(format.schema.properties.n).not.toHaveProperty('minimum');   // Grenze steht in der Beschreibung
    await expect(runStructured({ mode: 'fast', purpose: 't', system: systemBlocks(), messages: user('x'), outputSchema: schema })).rejects.toMatchObject({ kind: 'bad_response' });
    await expect(runStructured({ mode: 'fast', purpose: 't', system: systemBlocks(), messages: user('x'), outputSchema: schema })).rejects.toMatchObject({ kind: 'bad_response' });
    await expect(runStructured({ mode: 'fast', purpose: 't', system: systemBlocks(), messages: user('x'), outputSchema: schema })).rejects.toMatchObject({ kind: 'truncated' });
  });

  it('Ablehnung (refusal) wird bei strukturierter Ausgabe zur Fehlerart refused mit Kategorie', async () => {
    core.streams.push(reply.message({ blocks: [], stop_reason: 'refusal', stop_details: { category: 'cyber', explanation: 'nicht erlaubt' } }));
    const schema = { type: 'object' as const, additionalProperties: false as const, properties: {} };
    await expect(runStructured({ mode: 'fast', purpose: 't', system: systemBlocks(), messages: user('x'), outputSchema: schema })).rejects.toMatchObject({ kind: 'refused', detail: { category: 'cyber' } });
  });

  it('Bilder und Dateien gehen nie hinaus', async () => {
    const messages = [{ role: 'user' as const, content: [{ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: 'AAAA' } }] }];
    await expect(run({ messages })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(core.streamed).toHaveLength(0);
  });

  it('Tokenzählung über count_tokens mit derselben Anfrageform', async () => {
    core.countTokens = 4321;
    expect(await countTokens({ mode: 'fast', system: systemBlocks(), messages: user('x') })).toBe(4321);
    const req = core.fetched.find((f) => f.url.endsWith('/v1/messages/count_tokens'))!;
    expect(req.method).toBe('POST');
    expect(JSON.parse(req.body!)).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'low' } });
  });
});

describe('Fehler und Wiederholungen', () => {
  it('401 wird zu auth und nicht wiederholt', async () => {
    core.streams.push(reply.error(401, 'authentication_error'));
    await expect(run()).rejects.toMatchObject({ kind: 'auth', status: 401 });
    expect(core.streamed).toHaveLength(1);
  });

  it('400 wird zu bad_request und nicht wiederholt; abgelehnte Anfragen kosten nichts und werden nicht verbucht', async () => {
    core.streams.push(reply.error(400, 'invalid_request_error', { message: 'x' }));
    await expect(run()).rejects.toMatchObject({ kind: 'bad_request' });
    expect(core.streamed).toHaveLength(1);
    expect(core.db.rows('ai_usage')).toHaveLength(0);
  });

  it('429 mit kurzer Wartezeit wird wiederholt, Wartezeit sichtbar', async () => {
    const waits: number[] = [];
    setSleep(async (ms) => { waits.push(ms); });
    const retries: string[] = [];
    core.streams.push(reply.error(429, 'rate_limit_error', { headers: { 'retry-after': '2' } }), reply.text('ok'));
    const r = await run({ onRetry: (i) => retries.push(i.kind) });
    expect(r.attempts).toBe(2);
    expect(retries).toEqual(['rate_limited']);
    expect(waits[0]).toBeGreaterThan(1000);
    expect(waits[0]).toBeLessThanOrEqual(2000);
  });

  it('429 mit langer Wartezeit: nicht wiederholt, danach lokale Pause ohne Anfrage', async () => {
    core.streams.push(reply.error(429, 'rate_limit_error', { headers: { 'retry-after': '120' } }));
    await expect(run()).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(rateLimitPausedUntil()).toBeGreaterThan(Date.now() + 100_000);
    await expect(run()).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(core.streamed).toHaveLength(1);
  });

  it('Ausgabengrenze des Kontos (enforced_spend_limit_reached) wird nicht wiederholt', async () => {
    core.streams.push(reply.error(429, 'rate_limit_error', { code: 'enforced_spend_limit_reached' }));
    await expect(run()).rejects.toMatchObject({ kind: 'spend_limit' });
    expect(core.streamed).toHaveLength(1);
  });

  it('529 wird begrenzt wiederholt', async () => {
    for (let i = 0; i < 5; i++) core.streams.push(reply.error(529, 'overloaded_error'));
    await expect(run()).rejects.toMatchObject({ kind: 'overloaded' });
    expect(core.streamed).toHaveLength(4);   // erster Versuch und drei Wiederholungen
  });

  it('Fehlerereignis mitten im Strom wird wiederholt', async () => {
    const broken = 'event: message_start\ndata: {"type":"message_start","message":{"id":"m","type":"message","role":"assistant","model":"claude-haiku-5-5","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":10,"output_tokens":1}}}\n\n'
      + 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n';
    core.streams.push({ kind: 'sse', body: broken }, reply.text('zweiter Versuch'));
    const r = await run();
    expect(r.attempts).toBe(2);
    // der abgebrochene Versuch hat Eingabe verbraucht und ist verbucht; ohne Endwert ist die Ausgabe geschätzt (eher zu hoch)
    expect(core.db.rows('ai_usage').map((u) => u.purpose)).toEqual(['test (fehlgeschlagen, geschätzt)', 'test']);
    expect(core.db.rows('ai_usage')[0]).toMatchObject({ input_tokens: 10, output_tokens: 1 + ABORT_OUTPUT_ALLOWANCE });
  });

  it('Fehler des Kerns vor der Antwort wird zu network', async () => {
    for (let i = 0; i < 4; i++) core.streams.push({ kind: 'bridge', code: 'network', message: 'dns' });
    await expect(run()).rejects.toMatchObject({ kind: 'network' });
  });

  it('fehlender Schlüssel: keine Anfrage', async () => {
    core.keyPresent = false;
    await expect(run()).rejects.toMatchObject({ kind: 'missing_key' });
    expect(core.streamed).toHaveLength(0);
    expect(core.fetched).toHaveLength(0);
  });

  it('unbekanntes Modell: model_required, nie ein Ersatzmodell', async () => {
    core.models = core.models.filter((m: any) => m.id !== 'claude-haiku-5-5');
    await expect(run()).rejects.toMatchObject({ kind: 'model_required', detail: { modelId: 'claude-haiku-5-5' } });
    expect(core.streamed).toHaveLength(0);
  });
});

describe('Abbruch', () => {
  const START = 'event: message_start\ndata: {"type":"message_start","message":{"id":"m","type":"message","role":"assistant","model":"claude-haiku-5-5","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":500,"output_tokens":1,"cache_read_input_tokens":300,"cache_creation_input_tokens":20}}}\n\n';
  const TEXT = (text: string) => 'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n'
    + `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}\n\n`;
  const tick = () => new Promise((r) => setTimeout(r, 20));

  it('bricht den laufenden Strom ab und verbucht den Teilverbrauch: Eingabe gemeldet, Ausgabe geschätzt und gekennzeichnet', async () => {
    core.streams.push({ kind: 'hang', body: START + TEXT('Teil') });
    const ctrl = new AbortController();
    const seen: string[] = [];
    const p = run({ signal: ctrl.signal, onText: (_d, snap) => { seen.push(snap); if (snap === 'Teil') ctrl.abort(); } });
    await expect(p).rejects.toMatchObject({ kind: 'aborted' });
    expect(seen).toContain('Teil');
    // Ausgabe: 1 aus message_start + 4 Zeichen (3 Tokens geschätzt) + Pauschale; Eingabe und Cache genau wie gemeldet
    expect(core.db.rows('ai_usage')).toMatchObject([{ purpose: 'test (abgebrochen, geschätzt)', input_tokens: 500, cache_read_tokens: 300, cache_write_tokens: 20, output_tokens: 1 + estimateTokens(4) + ABORT_OUTPUT_ALLOWANCE }]);
    expect((await usageHistory())[0]).toMatchObject({ estimated: true });
    expect(core.streamed).toHaveLength(1);
  });

  it('Abbruch nach message_delta: der gemeldete Endwert gilt, nichts ist geschätzt', async () => {
    const delta = 'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n'
      + 'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":42}}\n\n';
    core.streams.push({ kind: 'hang', body: START + TEXT('Antwort') + delta });
    const ctrl = new AbortController();
    const seen: string[] = [];
    const p = run({ signal: ctrl.signal, onText: (_d, snap) => seen.push(snap) });
    await vi.waitFor(() => expect(seen).toContain('Antwort'));
    await tick();
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ kind: 'aborted' });
    expect(core.db.rows('ai_usage')).toMatchObject([{ purpose: 'test (abgebrochen)', input_tokens: 500, output_tokens: 42 }]);
    expect((await usageHistory())[0]).toMatchObject({ estimated: false });
  });

  it('Abbruch nach Annahme, aber vor message_start: Eingabe nach der Schätzung, Pauschale für die Ausgabe', async () => {
    core.streams.push({ kind: 'hang', body: '' });
    const ctrl = new AbortController();
    const p = run({ signal: ctrl.signal });
    await vi.waitFor(() => expect(core.streamed).toHaveLength(1));
    await tick();
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ kind: 'aborted' });
    const input = estimateTokens(requestChars({ system: systemBlocks(), messages: user('Hallo') }));
    expect(core.db.rows('ai_usage')).toMatchObject([{ purpose: 'test (abgebrochen, geschätzt)', input_tokens: input, output_tokens: ABORT_OUTPUT_ALLOWANCE }]);
  });

  it('bereits abgebrochenes Signal sendet nichts', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(run({ signal: ctrl.signal })).rejects.toMatchObject({ kind: 'aborted' });
    expect(core.streamed).toHaveLength(0);
  });
});
