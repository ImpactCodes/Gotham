/** Discord-Status: Die Hülle hört nur dann etwas, wenn der Nutzer den Schalter umlegt (standardmäßig aus, OPSEC). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { shellCall } = vi.hoisted(() => ({ shellCall: vi.fn() }));
vi.mock('./rpc', async (original) => ({ ...(await original<typeof import('./rpc')>()), shellCall, IN_TAURI: true }));

import { startDiscordPresence } from './discord';
import { DEFAULTS, useSettings } from './settings';

const set = (on: boolean) => useSettings.setState((s) => ({ values: { ...s.values, 'discord.presence': on } }));
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  shellCall.mockReset();
  shellCall.mockResolvedValue(null);
  useSettings.setState({ values: { ...DEFAULTS }, loaded: true });
});

describe('startDiscordPresence', () => {
  it('ist standardmäßig aus und meldet dann nichts an die Hülle', async () => {
    expect(DEFAULTS['discord.presence']).toBe(false);
    const stop = startDiscordPresence();
    set(false);
    await flush();
    expect(shellCall).not.toHaveBeenCalled();
    stop();
    await flush();
    expect(shellCall).not.toHaveBeenCalled();
  });

  it('folgt dem Schalter in der richtigen Reihenfolge und schaltet beim Beenden ab', async () => {
    set(true);
    const stop = startDiscordPresence();
    set(false);
    set(true);
    set(true);
    await flush();
    await flush();
    expect(shellCall.mock.calls).toEqual([
      ['discord_presence', { enabled: true }],
      ['discord_presence', { enabled: false }],
      ['discord_presence', { enabled: true }],
    ]);
    stop();
    await flush();
    expect(shellCall.mock.calls.at(-1)).toEqual(['discord_presence', { enabled: false }]);
  });

  it('ein Fehler der Hülle hält spätere Meldungen nicht auf', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    shellCall.mockRejectedValueOnce(new Error('kaputt'));
    const stop = startDiscordPresence();
    set(true);
    set(false);
    await flush();
    await flush();
    expect(shellCall).toHaveBeenCalledTimes(2);
    stop();
  });
});
