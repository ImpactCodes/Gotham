/** Unterhaltung: Verlauf nur anhängen, fester Präfix, genaue Zählung erst nach Freigabe, Werkzeugrunde, Abbruch, Briefing. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as actions from '@/core/actions';
import { estimateTokens, resetReservations } from './budget';
import { abort, apiMessages, estimate, historyCut, resetChats, send, useChats, type ChatMessage } from './chat';
import { resetClientState, setSleep } from './client';
import { resetModels } from './models';
import { briefingHandler } from './service';
import { resetClient } from './transport';
import { bodies, mockCore, reply, type MockCore } from './test-util';

let core: MockCore;
beforeEach(() => {
  resetModels(); resetClientState(); resetReservations(); resetClient(); resetChats();
  setSleep(async () => {});
  core = mockCore();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function ask(prompt: string, extra: Record<string, unknown> = {}) {
  const req = { prompt, toolAccess: 'public' as const, ...extra };
  const est = await estimate(req);
  return send({ ...req, confirm: est.scopeHash });
}

describe('Verlauf', () => {
  it('zweite Frage sendet den ersten Austausch unverändert mit Denkblock, gleichen Systemtext und gleiche Werkzeuge', async () => {
    core.streams.push(reply.message({ blocks: [{ type: 'thinking', thinking: '', signature: 'sig-1' }, { type: 'text', text: 'Erste Antwort' }] }), reply.text('Zweite Antwort'));
    const first = await ask('Erste Frage');
    expect(first.status).toBe('done');
    const second = await ask('Zweite Frage', { convId: first.convId });
    expect(second.status).toBe('done');
    const [b1, b2] = bodies(core);
    expect(b2.system).toEqual(b1.system);
    expect(b2.tools).toEqual(b1.tools);
    expect(b2.messages.slice(0, 1)).toEqual(b1.messages);
    expect(b2.messages[1]).toEqual({ role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'sig-1' }, { type: 'text', text: 'Erste Antwort' }] });
    expect(b2.messages).toHaveLength(3);
    expect(core.db.rows('ai_conversations')).toHaveLength(1);
    expect(core.db.rows('ai_messages').map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('zu langer Verlauf: älteste Runden fallen weg, Denkblöcke nur vor der laufenden Frage', () => {
    const msg = (seq: number, role: 'user' | 'assistant', kind: ChatMessage['kind'], text: string, thinking = false): ChatMessage => ({
      id: `m${seq}`, seq, at: seq, role, kind, text,
      content: [...(thinking ? [{ type: 'thinking' as const, thinking: '', signature: `s${seq}` }] : []), { type: 'text' as const, text }],
    });
    const big = 'x'.repeat(30_000);
    const all = [msg(1, 'user', 'prompt', big), msg(2, 'assistant', 'answer', 'a1', true), msg(3, 'user', 'prompt', big), msg(4, 'assistant', 'answer', 'a2', true), msg(5, 'user', 'prompt', 'neu'), msg(6, 'assistant', 'answer', 'a3', true)];
    expect(historyCut(all.slice(0, 2))).toEqual({ fromSeq: 0, dropped: 0, stripThinkingBefore: 0 });
    // Budget von 36.000 Zeichen: eine große Frage passt hinein, zwei nicht
    const cut = historyCut(all, estimateTokens(36_000));
    expect(cut).toEqual({ fromSeq: 3, dropped: 2, stripThinkingBefore: 5 });
    const { messages } = apiMessages(all, cut);
    expect(messages[0].role).toBe('user');
    expect(JSON.stringify(messages[1])).not.toContain('thinking');
    expect(JSON.stringify(messages.at(-1))).toContain('s6');
  });
});

describe('Schätzung', () => {
  it('lokal ohne Netz; genaue Zählung erst nach Bestätigung des Umfangs', async () => {
    const req = { prompt: 'Wie ist die Lage?', toolAccess: 'public' as const };
    const est = await estimate(req);
    expect(est).toMatchObject({ tokenMethod: 'local', needsConfirmation: true, blocked: null, cost: { priceKnown: true, priceSource: 'table' } });
    expect(est.sections.map((s) => s.kind)).toEqual(['system', 'tools', 'prompt']);
    expect(core.fetched.filter((f) => f.url.includes('count_tokens'))).toHaveLength(0);
    await expect(estimate(req, { exact: true })).rejects.toMatchObject({ kind: 'consent_required' });
    core.countTokens = 2222;
    const exact = await estimate({ ...req, confirm: est.scopeHash }, { exact: true });
    expect(exact).toMatchObject({ tokenMethod: 'api', inputTokens: 2222, scopeHash: est.scopeHash });
    core.streams.push(reply.text('Antwort'));
    expect((await send({ ...req, confirm: est.scopeHash })).status).toBe('done');
  });
});

describe('Werkzeugrunde', () => {
  it('lesendes Werkzeug läuft direkt, Ergebnis geht als Daten zurück', async () => {
    const now = Date.now();
    core.db.rows('news_articles').push(
      { id: 'n1', feed_id: 'f', publisher: 'NDR', title: 'Sturmflut an der Ostsee', summary: 'Warnung', url: 'https://example.org/1', published_at: now - 3_600_000, scope: 'DE', category: 'weather', priority: 1, cluster_id: 'c1' },
      { id: 'n2', feed_id: 'f', publisher: 'KN', title: 'Sturmflut an der Ostsee erwartet', summary: 'Warnung', url: 'https://example.org/2', published_at: now - 3_000_000, scope: 'DE', category: 'weather', priority: 0, cluster_id: 'c1' },
    );
    core.streams.push(reply.message({ blocks: [{ type: 'tool_use', id: 'toolu_n', name: 'search_public_events', input: { scope: 'DE', sinceHours: 6 } }] }), reply.text('Eine Meldung, zwei Redaktionen.'));
    const r = await ask('Was ist in Deutschland los?');
    expect(r.status).toBe('done');
    const results = (bodies(core)[1].messages.at(-1).content as any[]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_n' });
    expect(results[0].is_error).toBeUndefined();
    const data = JSON.parse(results[0].content);
    expect(data.daten).toMatchObject({ articles: 2, reports: 1, hits: [{ id: 'n1', publishers: 2 }] });
    // die zweite Runde hat denselben festen Präfix
    expect(bodies(core)[1].system).toEqual(bodies(core)[0].system);
  });

  it('Abbruch während einer offenen Bestätigung: Aufruf verfällt, nichts läuft', async () => {
    core.streams.push(reply.message({ blocks: [{ type: 'tool_use', id: 'toolu_g', name: 'generate_report', input: { caseId: 'c1', format: 'pdf' } }] }));
    const r = await ask('Bericht bitte');
    expect(r.status).toBe('awaiting_confirmation');
    abort(r.convId);
    const st = useChats.getState().byId[r.convId];
    expect(st.status).toBe('idle');
    expect(st.messages.at(-1)!.toolCalls![0]).toMatchObject({ status: 'expired' });
    expect(core.db.rows('reports')).toHaveLength(0);
  });
});

describe('Watchlist-Briefing', () => {
  const brief = { watchlist: { id: 'w1' } as never, alerts: [], prompt: 'Briefing zur Watchlist', context: [] };

  it('ohne Hintergrund-Freigabe passiert nichts; mit Bestätigungspflicht nur Vorbereitung im Panel', async () => {
    const asked = vi.spyOn(actions, 'askAi').mockImplementation(() => {});
    await briefingHandler(brief);
    expect(asked).not.toHaveBeenCalled();
    core = mockCore({ settings: { 'ai.background': true } });
    await briefingHandler(brief);
    expect(asked).toHaveBeenCalledWith('Briefing zur Watchlist', []);
    expect(core.streamed).toHaveLength(0);
  });

  it('mit Freigabe und ohne Bestätigungspflicht: FAST ohne Werkzeuge', async () => {
    core = mockCore({ settings: { 'ai.background': true, 'ai.confirmBeforeSend': false } });
    core.streams.push(reply.text('Lage ruhig.'));
    await briefingHandler(brief);
    expect(core.streamed).toHaveLength(1);
    expect(core.streamed[0].body).toMatchObject({ model: 'claude-haiku-5-5', tool_choice: { type: 'none' } });
  });
});
