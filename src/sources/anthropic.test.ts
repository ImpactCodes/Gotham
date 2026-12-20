/** Der Verbindungstest der Claude-API meldet die Fehlerarten der Quellenverwaltung, nicht die von GOTHAM AI (LIVE, Befund an den Kern). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const result = vi.hoisted(() => ({ value: { ok: true, message: 'ok' } as { ok: boolean; message: string; count?: number; kind?: string } }));
vi.mock('@/modules/ai/logic/models', () => ({ testConnection: async () => result.value }));

import sources from './anthropic.source';

const test = () => sources[0].test() as Promise<{ ok: boolean; message: string; count?: number; kind?: string }>;

beforeEach(() => { result.value = { ok: true, message: 'ok' }; });

describe('Anthropic: Verbindungstest', () => {
  it('fehlender Schlüssel heißt missing_secret wie bei jeder anderen Quelle', async () => {
    result.value = { ok: false, kind: 'missing_key', message: 'Es ist kein Anthropic-API-Schlüssel hinterlegt.' };
    expect(await test()).toEqual({ ok: false, kind: 'missing_secret', message: 'Es ist kein Anthropic-API-Schlüssel hinterlegt.' });
  });
  it('übersetzt die übrigen Fehlerarten und lässt Erfolg unverändert', async () => {
    for (const [ai, kind] of [['network', 'offline'], ['timeout', 'timeout'], ['rate_limited', 'rate_limited'], ['auth', 'http'], ['disabled', 'disabled'], ['bad_response', 'bad_payload']]) {
      result.value = { ok: false, kind: ai, message: ai };
      expect((await test()).kind, ai).toBe(kind);
    }
    result.value = { ok: true, count: 7, message: 'Verbunden: 7 Modelle verfügbar.' };
    expect(await test()).toEqual({ ok: true, count: 7, message: 'Verbunden: 7 Modelle verfügbar.' });
  });
  it('verbunden, aber ohne Modell: Antwort nicht verwertbar', async () => {
    result.value = { ok: false, kind: 'empty', message: 'Verbunden, aber die API nennt kein Modell für diesen Schlüssel.' };
    expect(await test()).toMatchObject({ ok: false, kind: 'bad_payload' });
  });
});
